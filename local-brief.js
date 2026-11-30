// Local news + public-transport and road disruptions for Ås / Follo.
// Cached 10 minutes. Each source fails independently; empty lists are fine.
'use strict';

const CACHE_MS = 10 * 60 * 1000;
const AS = { lat: 59.6634, lon: 10.7942 };
const ET_CLIENT = 'pope-familyhub';
const UA = 'FamilyHub/1.0 (https://family-pope.onrender.com)';
const AS_STOP = 'NSR:StopPlace:58869';
const LINE_IDS = [
  'VYG:Line:R21', 'VYG:Line:RE20', 'VYG:Line:R23x',
  'RUT:Line:522', 'RUT:Line:524', 'RUT:Line:535', 'RUT:Line:2535', 'RUT:Line:536',
];
const RAIL_CODES = new Set(['R21', 'RE20', 'R23x', 'R23', 'L2', 'L21']);
const NEWS_FEEDS = [
  { source: 'Ås Avis', url: 'https://www.aasavis.no/service/rss' },
  { source: 'Amta', url: 'https://www.amta.no/service/rss' },
];
const NEWS_FALLBACK = { source: 'NRK Stor-Oslo', url: 'https://www.nrk.no/ostlandssendingen/siste.rss' };
const ENTUR_QUERY = `query Local($stopId: String!, $lineIds: [ID]!) {
  stopPlace(id: $stopId) {
    id name
    situations { ...Sit }
    quays(filterByInUse: true) { situations { ...Sit } }
  }
  lines(ids: $lineIds) {
    id publicCode name transportMode
    situations { ...Sit }
  }
}
fragment Sit on PtSituationElement {
  id situationNumber severity reportType participant
  summary { value language }
  description { value language }
  infoLinks { uri label }
  validityPeriods { startTime endTime }
}`;

let cache = null;

async function fetchText(url, headers, ms = 10000) {
  const res = await fetch(url, {
    headers: Object.assign({ 'User-Agent': UA, Accept: 'application/xml, text/xml, */*' }, headers || {}),
    signal: AbortSignal.timeout(ms),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

async function fetchJson(url, headers, ms = 15000) {
  const res = await fetch(url, {
    headers: Object.assign({ 'User-Agent': UA, Accept: 'application/json' }, headers || {}),
    signal: AbortSignal.timeout(ms),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tagText(block, tag) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? decodeEntities(m[1]) : '';
}

function parseRss(xml, source) {
  const items = [];
  const re = /<item\b[\s\S]*?<\/item>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[0];
    const title = tagText(block, 'title');
    const url = tagText(block, 'link') || tagText(block, 'guid');
    const pub = tagText(block, 'pubDate') || tagText(block, 'dc:date');
    if (!title || !url || !/^https?:/i.test(url)) continue;
    items.push({ title, url, source, at: Date.parse(pub) || 0 });
  }
  return items;
}

async function fetchNews() {
  const lists = await Promise.all(NEWS_FEEDS.map(async (f) => {
    try { return parseRss(await fetchText(f.url), f.source); }
    catch { return []; }
  }));
  let all = lists.flat();
  if (!all.length) {
    try { all = parseRss(await fetchText(NEWS_FALLBACK.url), NEWS_FALLBACK.source); }
    catch { all = []; }
  }
  all.sort((a, b) => {
    const local = (t) => /ås|follo|vestby|ski |drøbak|vinterbro|kolbotn/i.test(t) ? 0 : 1;
    return local(a.title) - local(b.title) || (b.at - a.at);
  });
  // Prefer a mix: latest overall, but keep Ås Avis in the top 3 when present.
  const seen = new Set();
  const out = [];
  const take = (item) => {
    const key = item.title.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key) || out.length >= 3) return;
    seen.add(key);
    out.push({ title: item.title, url: item.url, source: item.source });
  };
  const avis = all.filter((x) => x.source === 'Ås Avis');
  if (avis[0]) take(avis[0]);
  for (const item of all) take(item);
  return out.slice(0, 3);
}

function pickLang(arr) {
  const list = arr || [];
  const no = list.find((x) => /^nb|^no|^nn/i.test(x.language || ''));
  return decodeEntities((no || list[0] || {}).value || '');
}

function short(s, n = 110) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  return t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…';
}

function isCurrentOrSoon(periods, now = Date.now()) {
  if (!periods || !periods.length) return true;
  const soon = now + 12 * 3600 * 1000;
  return periods.some((p) => {
    const start = p.startTime ? Date.parse(p.startTime) : 0;
    const end = p.endTime ? Date.parse(p.endTime) : Infinity;
    return end >= now && start <= soon;
  });
}

async function fetchTransit() {
  const body = JSON.stringify({
    query: ENTUR_QUERY,
    variables: { stopId: AS_STOP, lineIds: LINE_IDS },
  });
  const res = await fetch('https://api.entur.io/journey-planner/v3/graphql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'ET-Client-Name': ET_CLIENT,
      'User-Agent': UA,
    },
    body,
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`entur ${res.status}`);
  const data = (await res.json()).data || {};
  const rows = [];
  const seen = new Set();
  const add = (sit, kind, line) => {
    if (!sit) return;
    const id = sit.situationNumber || sit.id;
    if (id && seen.has(id)) return;
    if (!isCurrentOrSoon(sit.validityPeriods)) return;
    const title = pickLang(sit.summary) || pickLang(sit.description);
    if (!title) return;
    if (id) seen.add(id);
    const link = ((sit.infoLinks || [])[0] || {}).uri || 'https://entur.no';
    const code = line && line.publicCode;
    const label = code ? `${code} · ${title}` : title;
    rows.push({
      kind: kind || (RAIL_CODES.has(code) || (line && line.transportMode) === 'rail' ? 'train' : 'bus'),
      title: short(label),
      url: link,
    });
  };
  const stop = data.stopPlace || {};
  for (const s of stop.situations || []) add(s, 'train');
  for (const q of stop.quays || []) for (const s of q.situations || []) add(s, 'train');
  for (const line of data.lines || []) {
    const kind = line.transportMode === 'rail' || RAIL_CODES.has(line.publicCode) ? 'train' : 'bus';
    for (const s of line.situations || []) add(s, kind, line);
  }
  return rows.slice(0, 4);
}

function kmToAs(geometry) {
  const pts = [];
  const walk = (g) => {
    if (!g) return;
    const t = g.type, c = g.coordinates;
    if (t === 'Point' && c) pts.push(c);
    else if (t === 'LineString') pts.push(...(c || []));
    else if (t === 'MultiLineString' || t === 'MultiPoint') (c || []).forEach((x) => pts.push(...(Array.isArray(x[0]) ? x : [x])));
    else if (t === 'GeometryCollection') (g.geometries || []).forEach(walk);
    else if (t === 'Polygon') pts.push(...((c && c[0]) || []));
  };
  walk(geometry);
  let best = Infinity;
  const cos = Math.cos(AS.lat * Math.PI / 180);
  for (const p of pts) {
    if (!p || p.length < 2) continue;
    const dlat = p[1] - AS.lat, dlon = p[0] - AS.lon;
    const d = Math.sqrt((dlat * 111) ** 2 + (dlon * 111 * cos) ** 2);
    if (d < best) best = d;
  }
  return best;
}

function roadNumbers(props) {
  return ((props.location && props.location.roads) || []).map((r) => r.number).filter(Boolean);
}

function munis(props) {
  return ((props.location && props.location.municipalities) || []).map((m) => m.name);
}

function impactRank(props) {
  const imp = { very_large: 0, large: 1, small: 2, none: 3, unknown: 4 }[props.trafficImpact] ?? 4;
  const closed = props.trafficStatus === 'RoadClosed' ? -1 : 0;
  return imp + closed;
}

function hm(d) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function trafficWhen(props) {
  if (props.isActiveNow) return '';
  const start = props.startTime ? new Date(props.startTime) : null;
  if (!start || Number.isNaN(+start)) return '';
  const end = props.estimatedEndTime ? new Date(props.estimatedEndTime) : null;
  const night = start.getHours() >= 20 || start.getHours() < 6;
  const window = end && !Number.isNaN(+end) ? `${hm(start)}–${hm(end)}` : hm(start);
  return night ? `i natt ${window}` : `fra ${window}`;
}

function shortLoc(loc) {
  return short(String(loc || '')
    .replace(/\s*,\s*(Akershus|Østfold|Oslo|Viken).*$/i, '')
    .replace(/\s+i retning mot.*$/i, '')
    .replace(/\s*\[[^\]]+\]/g, ''), 70);
}

async function fetchTraffic() {
  // Official DATEX GetSituation needs registration (401). This is the same
  // open JSON the Vegvesen traffic site uses; X-System-ID is an app name, not a key.
  const data = await fetchJson(
    'https://traffic-info.atlas.vegvesen.no/traffic-information/messages',
    { 'X-System-ID': ET_CLIENT, Accept: 'application/vnd.svv.v1+geo+json' },
    18000,
  );
  const now = Date.now();
  const soon = now + 12 * 3600 * 1000;
  const rows = [];
  for (const f of data.features || []) {
    const props = f.properties || {};
    const dist = kmToAs(f.geometry);
    if (dist > 20) continue;
    const roads = roadNumbers(props);
    const localMuni = munis(props).some((n) => /^(Ås|Vestby|Nordre Follo|Frogn)$/i.test(n));
    const trunk = roads.some((r) => r === 'E6' || r === 'E18');
    const loc = props.descriptionOfLocation || '';
    const localText = /Ås(?!er|nes|veien)|Vestby|Nordre Follo|Frogn|Vinterbro|Follotunnel|Nordbytunnel|Korsegård/i.test(loc);
    if (!(localMuni || localText || (trunk && dist <= 18) || dist <= 10)) continue;
    const start = props.startTime ? Date.parse(props.startTime) : 0;
    const end = props.estimatedEndTime ? Date.parse(props.estimatedEndTime) : Infinity;
    const active = !!props.isActiveNow || (start <= now && end >= now);
    const upcoming = !active && start > now && start <= soon;
    if (!active && !upcoming) continue;
    const msgFull = props.descriptionOfTrafficMessage || '';
    const closed = /stengt|closed/i.test(msgFull) || props.trafficStatus === 'RoadClosed';
    const severe = props.trafficImpact === 'large' || props.trafficImpact === 'very_large' || closed;
    if (!active && !(trunk && severe)) continue;
    const msg = msgFull.split('|')[0].trim().replace(/^Vegarbeid, vegen er stengt\.?/i, 'Stengt').replace(/^Vegarbeid,\s*/i, '');
    if (!msg) continue;
    const when = trafficWhen(props);
    const place = shortLoc(loc);
    const title = short([place, msg.replace(/,\s*gyldig mellom.*$/i, ''), when].filter(Boolean).join(' · '));
    const lonlat = (f.geometry && f.geometry.type === 'Point' && f.geometry.coordinates) || [AS.lon, AS.lat];
    rows.push({
      title,
      url: `https://www.vegvesen.no/trafikk?lat=${lonlat[1]}&lon=${lonlat[0]}`,
      dist,
      active,
      rank: impactRank(props)
        + (trunk ? -0.5 : 0)
        + (localMuni || localText ? -0.8 : 0)
        + (closed ? -0.4 : 0)
        + (active ? 0 : 0.15)
        + dist / 60,
    });
  }
  rows.sort((a, b) => a.rank - b.rank || a.dist - b.dist);
  const seen = new Set();
  const out = [];
  const take = (r) => {
    const key = r.title.replace(/· (fra|i natt) .*$/, '').toLowerCase();
    if (seen.has(key) || out.length >= 3) return;
    seen.add(key);
    out.push({ title: r.title, url: r.url });
  };
  // Keep a live incident if there is one, then fill with nearby closures.
  const live = /stanset|ulykke|kø|berging|innstilt/i;
  const nowHit = rows.find((r) => r.active && live.test(r.title));
  if (nowHit) take(nowHit);
  for (const r of rows) take(r);
  return out;
}

async function getLocalBrief(force = false) {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.data;
  const [news, transit, traffic] = await Promise.all([
    fetchNews().catch(() => []),
    fetchTransit().catch(() => []),
    fetchTraffic().catch(() => []),
  ]);
  const data = { news, transit, traffic, fetchedAt: new Date().toISOString() };
  cache = { at: Date.now(), data };
  return data;
}

module.exports = { getLocalBrief };
