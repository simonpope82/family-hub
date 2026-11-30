// Family Hub frontend — plain JS, no build step. Each tab is a render function.
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (path, opts = {}) => {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.hash); throw new Error('Not signed in'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
};
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const mondayOf = d => addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate()), -((d.getDay() + 6) % 7));
const WD = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WD_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const fmtDay = d => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const isExample = t => /^EXAMPLE:/i.test(t || '');
const WD_NO = ['man', 'tir', 'ons', 'tor', 'fre', 'lør', 'søn'];
const WD_NO_LONG = ['Mandag', 'Tirsdag', 'Onsdag', 'Torsdag', 'Fredag', 'Lørdag', 'Søndag'];
const MON_NO = ['jan', 'feb', 'mar', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'des'];
const FACES = { simon: '😊', nina: '😉', scott: '😐', sophia: '☺️', jamie: '😄' };
function fmtDayNo(d) { return `${WD_NO_LONG[(d.getDay() + 6) % 7]} ${d.getDate()}. ${MON_NO[d.getMonth()]}`; }
function isoWeek(d) {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7));
  const week1 = new Date(t.getFullYear(), 0, 4);
  const week = 1 + Math.round(((t - week1) / 86400000 - 3 + ((week1.getDay() + 6) % 7)) / 7);
  return { year: t.getFullYear(), week };
}
// Weekly dinner plan. Mon/Fri/Sat are fixed. Tue-Thu come from Godtlevert that week.
const GODTLEVERT = {
  50: { tue: 'Butter chicken med ris', wed: 'Pepperonipizza med sopp', thu: "Shepherd's pie" },
  51: { tue: 'Krydderstekt kyllingbryst med hvitløksbakte poteter og béarnaise', wed: 'Rød currygryte med lyr', thu: null },
};
function dinnerFor(d) {
  const wd = d.getDay();
  const { year, week } = isoWeek(d);
  const link = `https://www.godtlevert.no/app/min-matkasse/uke/${week}/${year}`;
  if (wd === 1) return { title: 'Kyllingkarri', kind: 'regular', icon: '🍛', week, year };
  if (wd === 5) return { title: 'Taco', kind: 'regular', icon: '🌮', week, year };
  if (wd === 6) return { title: 'Pizza', kind: 'regular', icon: '🍕', week, year };
  if (wd === 0) return { title: null, kind: 'none', icon: '😶', week, year };
  const slot = { 2: 'tue', 3: 'wed', 4: 'thu' }[wd];
  const known = Object.prototype.hasOwnProperty.call(GODTLEVERT, week);
  const item = known ? GODTLEVERT[week][slot] : undefined;
  if (!known) return { title: 'Godtlevert', kind: 'godtlevert', icon: '🥘', week, year, link, placeholder: true };
  if (item == null) return { title: 'Velg i Godtlevert', kind: 'godtlevert', icon: '🛒', week, year, link, choose: true };
  const icons = { 'Butter chicken med ris': '🍛', 'Pepperonipizza med sopp': '🍕', "Shepherd's pie": '🥧', 'Krydderstekt kyllingbryst med hvitløksbakte poteter og béarnaise': '🍗', 'Rød currygryte med lyr': '🍲' };
  return { title: item, kind: 'godtlevert', icon: icons[item] || '🥘', week, year, link };
}
function dinnerTitle(ds, d) {
  const saved = S.meals[ds];
  if (saved && saved.dinner && !isExample(saved.dinner)) return saved.dinner;
  return dinnerFor(d).title;
}
// Godtlevert dinners are ordered and delivered on Mondays, so they show as bought
// unless this slot is still "Velg i Godtlevert". A manual Ja/Ikke kjøpt tap still wins.
function dinnerBought(ds, d) {
  const plan = dinnerFor(d);
  const saved = S.meals[ds];
  if (saved && typeof saved.bought === 'boolean') return !!saved.bought;
  return plan.kind === 'godtlevert' && !plan.choose;
}
const MON_NO_LONG = ['januar', 'februar', 'mars', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'desember'];
function dinnerPhoto(plan) {
  const title = (plan && plan.title) || '';
  if (!plan || plan.kind === 'none') return null;
  if (title === 'Kyllingkarri') return '/images/dinner-kyllingkarri.jpg';
  if (title === 'Taco') return '/images/dinner-taco.jpg';
  if (title === 'Pizza' || title === 'Pepperonipizza med sopp') return '/images/dinner-pizza.jpg';
  if (title === "Shepherd's pie") return '/images/dinner-shepherds-pie.jpg';
  if (title.indexOf('Krydderstekt') === 0) return '/images/dinner-roast-chicken.jpg';
  if (title.indexOf('Rød curry') === 0) return '/images/dinner-red-curry.jpg';
  if (title === 'Butter chicken med ris') return '/images/dinner-butter-chicken.jpg';
  return '/images/dinner-godtlevert.jpg';
}


let S = null;                // state from server
const hashName = () => { const h = location.hash.replace(/^#/, ''); return h.startsWith('myday') ? 'myday' : (h || 'home'); };
let tab = hashName();
let weekStart = mondayOf(new Date());
let schoolWeek = mondayOf(new Date());
let schoolKid = null;
let mealWeek = mondayOf(new Date());

const member = id => S.members.find(m => m.id === id);
const memberName = id => id === 'family' ? 'Everyone' : (member(id)?.name || id);
const memberOptions = (sel, withFamily = true) => (withFamily ? `<option value="family" ${sel === 'family' ? 'selected' : ''}>Everyone</option>` : '') + S.members.map(m => `<option value="${m.id}" ${m.id === sel ? 'selected' : ''}>${esc(m.name)}</option>`).join('');

async function load() { S = await api('/api/state'); }
function closeMore() {
  const m = $('#moreMenu'), b = $('#moreBtn');
  if (m) m.hidden = true;
  if (b) b.setAttribute('aria-expanded', 'false');
}
function applyWideLayout() {
  const wide = window.innerWidth >= 768;
  document.documentElement.classList.toggle('wide', wide);
}
window.addEventListener('resize', applyWideLayout);
applyWideLayout();

async function render() {
  applyWideLayout();
  document.querySelectorAll('#tabs button, #moreMenu [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.body.dataset.tab = tab;
  document.body.classList.toggle('on-myday', tab === 'myday');
  closeMore();
  const v = $('#view');
  try { await ({ home, week, school, meals, calendars, settings, myday }[tab] || home)(v); }
  catch (e) { v.innerHTML = `<div class="card">Something went wrong: ${esc(e.message)}</div>`; console.error(e); }
}
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-tab]');
  if (btn && btn.dataset.tab) {
    e.preventDefault();
    tab = btn.dataset.tab;
    location.hash = tab;
    render();
    return;
  }
  if (e.target.closest('#moreBtn')) {
    const m = $('#moreMenu'), b = $('#moreBtn');
    const open = m.hidden;
    m.hidden = !open;
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
    return;
  }
  if (!e.target.closest('#moreMenu')) closeMore();
});
async function myday(v) {
  if (typeof window.mountMyDay !== 'function') {
    v.innerHTML = '<div class="card">My Day could not load.</div>';
    return;
  }
  if (v.querySelector('#myday-root')) return;
  window.mountMyDay(v);
}
window.addEventListener('hashchange', () => {
  const next = hashName();
  if (next === tab) return;
  tab = next;
  render();
});

function eventOwners(e) {
  return (e.memberIds && e.memberIds.length ? e.memberIds : [e.memberId]).filter(Boolean);
}
function colorDots(e) {
  const cols = (e.colors && e.colors.length ? e.colors : [e.color]).filter(Boolean);
  if (cols.length <= 1) return `<div class="bar" style="background:${cols[0] || '#8a94a6'}"></div>`;
  return `<div class="color-dots">${cols.map(c => `<i style="background:${esc(c)}"></i>`).join('')}</div>`;
}
function ownersLabel(e) {
  const ids = eventOwners(e);
  const bits = ids.map(id => {
    const m = member(id);
    if (!m) return esc(memberName(id));
    return `${avatarHtml(m, 22)}${m.away ? ' (away)' : ''}`;
  });
  return bits.join(' ');
}
function eventRow(e) {
  const time = e.allDay || !e.start ? 'All day' : `${e.start}${e.end ? '–' + e.end : ''}`;
  const src = e.source === 'school' ? '<span class="tag">school</span>' : (e.calendars && e.calendars.length > 1) ? '' : (e.source === 'ics' && e.calendar ? `<span class="tag">${esc(e.calendar)}</span>` : '');
  const ex = e.example || isExample(e.title) ? '<span class="tag example">example</span>' : '';
  const del = e.source === 'manual' && eventOwners(e).length <= 1 ? `<button class="btn sm danger" data-del-event="${e.id}" title="Delete">✕</button>` : '';
  const away = eventOwners(e).every(id => member(id)?.away);
  return `<div class="event ${away ? 'away' : ''}">${colorDots(e)}<div class="time">${time}</div>
    <div style="flex:1"><div class="title">${esc(e.title.replace(/^EXAMPLE:\s*/i, ''))}${src}${ex}</div>
    <div class="small muted">${ownersLabel(e)}${e.location ? ' · ' + esc(e.location) : ''}</div></div>${del}</div>`;
}
function bindEventDeletes(root) {
  root.querySelectorAll('[data-del-event]').forEach(b => b.onclick = async () => { if (!confirm('Delete this event?')) return; await api('/api/events/' + b.dataset.delEvent, { method: 'DELETE' }); render(); });
}
function addEventForm(defaultDate) {
  return `<div class="card"><h2>➕ Add an event</h2><form id="addEvent" class="row">
    <input type="date" name="date" value="${defaultDate}" required>
    <input type="time" name="start"> <span class="muted">to</span> <input type="time" name="end">
    <input name="title" placeholder="What? e.g. Flight to London" required style="flex:1;min-width:180px">
    <input name="location" placeholder="Where? (optional)">
    <select name="memberId">${memberOptions('family')}</select>
    <button class="btn primary">Add</button></form>
    <p class="small muted">Tip: words like "flight", "airport" or a country/city (e.g. England, London) trigger a passport reminder.</p></div>`;
}
function bindAddEvent(root) {
  const f = $('#addEvent', root); if (!f) return;
  f.onsubmit = async e => { e.preventDefault(); await api('/api/events', { method: 'POST', body: Object.fromEntries(new FormData(f)) }); render(); };
}
function weatherCard(w) {
  if (!w || w.error) return `<div class="card"><h2>🌦️ Weather</h2><p class="muted">Weather unavailable${w?.error ? ': ' + esc(w.error) : ''}</p></div>`;
  const d = w.days[0];
  const kid = member(S.settings.tipsForMemberId);
  return `<div class="card"><h2>🌦️ Weather in ${esc(w.location.name)} — now ${w.current.icon} ${w.current.temp}°</h2>
  ${w.location.isDefault ? '<p class="small muted">Using Oslo as default — set your town in Settings.</p>' : ''}
  <div class="weather-parts">${d.parts.map(p => `<div class="wpart"><div class="muted small">${p.label}</div><div class="big">${p.icon} ${p.tempMin === p.tempMax ? p.tempMax : p.tempMin + '–' + p.tempMax}°</div>
  <div class="small muted">${esc(p.summary)} · rain ${p.precipProb}% · wind ${p.windMax} m/s</div>
  <ul class="small">${p.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>`).join('')}</div>
  ${kid ? `<p class="small muted">Clothing tips are written for ${esc(kid.name)} (change in Settings).</p>` : ''}</div>`;
}
function remindersHtml(list) {
  if (!list.length) return '<p class="muted">Nothing to remember right now 🎉</p>';
  return list.map(r => `<div class="reminder ${r.type}"><span>${r.icon}</span><span>${esc(r.text)}</span></div>`).join('');
}
function birthdaysHtml(list) {
  if (!list.length) return '<p class="muted">No birthdays in the next couple of months. Add birthdays in Settings.</p>';
  return list.map(b => `<div class="event"><div class="bar" style="background:${b.color}"></div><div class="time">${fmtDay(parseYmd(b.date))}</div>
   <div><div class="title">🎂 ${esc(b.name)}${b.turns ? ' turns ' + b.turns : ''}</div><div class="small muted">${b.inDays === 0 ? 'Today!' : b.inDays === 1 ? 'Tomorrow' : 'in ' + b.inDays + ' days'}</div></div></div>`).join('');
}
function awayToggles() {
  return `<div class="row">${S.members.map(m => `<button class="btn sm" data-away="${m.id}" title="Toggle home/away" style="border-color:${m.color}">
   ${avatarHtml(m, 24, 'initial')} ${m.avatar ? '' : esc(m.name)}${m.ageNow != null ? ` (${m.ageNow})` : ''} · ${m.away ? '🚪 Away' : '🏠 Home'}</button>`).join('')}</div>
   <p class="small muted">Tap a name to mark them away/home. Away people are ${S.settings.hideAwayOnKitchen ? 'hidden on' : 'greyed out on'} the kitchen screen.</p>`;
}
function bindAway(root) {
  root.querySelectorAll('[data-away]').forEach(b => b.onclick = async () => { await api(`/api/members/${b.dataset.away}/away`, { method: 'POST', body: {} }); await load(); render(); });
}



function vsReady(vs) { return !!(vs && vs.configured && !vs.needsMfa && !vs.error); }
function vsTemp(n) {
  if (n == null || n === '') return '';
  const x = Number(n);
  if (!Number.isFinite(x)) return '';
  const s = Math.abs(x - Math.round(x)) < 0.05 ? String(Math.round(x)) : String(Math.round(x * 10) / 10);
  return s + '°';
}
function vsHum(n) {
  if (n == null || n === '') return '';
  const x = Number(n);
  return Number.isFinite(x) ? Math.round(x) + '%' : '';
}
function vsClimateLine(info) {
  if (!info) return '';
  const a = vsTemp(info.temp), b = vsHum(info.humidity);
  if (!a && !b) return '';
  return `<span class="p-climate">${esc([a, b].filter(Boolean).join(' '))}</span>`;
}
function vsEveningCard(vs) {
  if (!vsReady(vs) || !vs.evening || !vs.evening.show) return '';
  const ok = !!vs.evening.ok;
  return `<section class="vs-evening ${ok ? 'ok' : 'warn'}"><strong>${ok ? 'Alt klart' : esc(vs.evening.text)}</strong></section>`;
}
function vsHomeCard(vs) {
  if (!vsReady(vs)) return '';
  const sov = vs.soverom;
  const sovLine = sov ? `<div class="vs-line"><span class="vs-label">${esc(sov.area || 'Soverom')}</span><span>${esc([vsTemp(sov.temp), vsHum(sov.humidity)].filter(Boolean).join(' '))}</span></div>` : '';
  const alarm = vs.alarm ? `<div class="vs-line">${esc(vs.alarm.text)}</div>` : '';
  const lock = vs.lock ? `<div class="vs-line">${esc(vs.lock.text)}</div>` : '';
  const rooms = (vs.rooms || []).filter(r => (r.temp != null || r.humidity != null) && !(sov && r.area === sov.area));
  const roomHtml = rooms.length ? `<div class="vs-rooms">${rooms.map(r => `<span class="vs-chip">${esc(r.area)} ${esc([vsTemp(r.temp), vsHum(r.humidity)].filter(Boolean).join(' '))}</span>`).join('')}</div>` : '';
  const plugs = vs.plugs || [];
  const plugHtml = plugs.length ? `<div class="vs-plugs">${plugs.map(p => `<div class="vs-plug ${p.offline ? 'offline' : (p.on ? 'on' : '')}"><span class="vs-plug-name">${esc(p.name)}</span><span class="vs-plug-state">${esc(p.text)}</span>${p.offline ? '<span class="vs-offline">Ingen kontakt</span>' : ''}</div>`).join('')}</div>` : '';
  return `<section class="vs-card">
    <div class="vs-kicker">Hjem</div>
    ${sovLine}${alarm}${lock}
    ${roomHtml}
    ${plugHtml}
  </section>`;
}

function localCard(local) {
  if (!local) return '';
  const news = local.news || [];
  const transit = local.transit || [];
  const traffic = local.traffic || [];
  if (!news.length && !transit.length && !traffic.length) return '';
  const trains = transit.filter(x => x.kind === 'train');
  const buses = transit.filter(x => x.kind !== 'train');
  const ico = {
    news: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h11v14H5z"/><path d="M16 8h3v11h-3"/><path d="M8 9h5M8 13h5M8 17h3"/></svg>',
    train: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4" width="12" height="13" rx="2"/><path d="M6 12h12M9 17l-1.5 3M15 17l1.5 3M9 15.5h.01M15 15.5h.01"/></svg>',
    bus: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="4" width="14" height="13" rx="2"/><path d="M5 11h14M8 17v2M16 17v2M8 14h.01M16 14h.01"/></svg>',
    road: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 21 10 3h4l2 18"/><path d="M12 7v3M12 13v2"/></svg>',
  };
  const links = (items) => items.map(n => `<a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}${n.source ? `<span class="src">${esc(n.source)}</span>` : ''}</a>`).join('');
  const block = (key, label, items) => items.length ? `<div class="local-block"><div class="local-kicker">${ico[key] || ''}<span>${label}</span></div>${links(items)}</div>` : '';
  return `<section class="local-card" aria-label="Nytt og trafikk">${block('news', 'Nytt', news)}${block('train', 'Tog', trains)}${block('bus', 'Buss', buses)}${block('road', 'Vei', traffic)}</section>`;
}

// ---------- Home ----------
async function home(v) {
  const today = S.today;
  const day = parseYmd(today);
  const [events, reminders, weather, bdays, local, vs] = await Promise.all([
    api(`/api/events?start=${today}&days=2`), api('/api/reminders'), api('/api/weather').catch(e => ({ error: e.message })), api('/api/birthdays'), api('/api/local').catch(() => ({})), api('/api/verisure').catch(() => ({ configured: false })),
  ]);
  const tdy = events.filter(e => e.date === today), tmr = events.filter(e => e.date !== today);
  const plan = dinnerFor(day);
  const saved = S.meals[today];
  const title = dinnerTitle(today, day);
  const bought = dinnerBought(today, day);
  const photo = dinnerPhoto({ ...plan, title });
  const loc = (weather && weather.location && weather.location.name) || (S.settings.location && S.settings.location.name) || '';
  const wIcon = weather && !weather.error && weather.current ? (weather.current.icon || '') : '';
  const wTemp = weather && !weather.error && weather.current && weather.current.temp != null ? weather.current.temp : '';
  const monthLine = `${day.getDate()}. ${MON_NO_LONG[day.getMonth()]}${loc ? ' · ' + loc : ''}`.toUpperCase();
  const schoolRem = (reminders || []).find(r => r.type === 'note' || /gym|gymtøy|skole|leirskole/i.test(r.text || ''))
    || tmr.find(e => e.source === 'school')
    || tdy.find(e => e.source === 'school');
  const schoolName = schoolRem ? (memberName(schoolRem.memberId) === 'Everyone' ? 'Skole' : memberName(schoolRem.memberId)) : 'Jamie';
  const schoolText = schoolRem ? (schoolRem.text || schoolRem.title || '').replace(/^[^:]+:\s*/, '') : 'Åpne ukeplan';
  const vsPeople = (vs && vs.people) || {};
  const people = S.members.map(m => {
    const init = esc((m.name || '?').trim().charAt(0).toUpperCase());
    const key = String(m.name || m.id || '').toLowerCase();
    const info = vsPeople[key] || vsPeople[m.id] || {};
    const open = info.windowOpen ? `<span class="p-open">vindu åpent</span>` : '';
    const climate = vsClimateLine(info);
    return `<button class="person ${m.away ? 'is-away' : ''} ${info.windowOpen ? 'is-open' : ''}" data-away="${m.id}" type="button" title="Hjem eller borte">
      <span class="ring" style="color:${esc(m.color || '#7A7268')}">${init}</span>
      <span class="pname">${esc(m.name)}</span>
      <span class="pstate">${m.away ? 'Borte' : 'Hjem'}</span>
      ${climate}${open}
    </button>`;
  }).join('');
  const dinnerClass = photo ? 'dinner-photo' : 'dinner-photo no-photo';
  const dinnerStyle = photo ? ` style="background-image:url('${esc(photo)}')"` : '';
  const dinnerInner = title
    ? `<div class="dinner-copy"><div class="when">I kveld</div><h2>${esc(title)}</h2>${boughtToggle(today, bought)}</div>`
    : `<div class="dinner-copy"><div class="when">I kveld</div><h2>Ingen plan</h2></div>`;
  v.innerHTML = `
  ${S.settings.location.isDefault ? `<div class="banner">Været viser <b>Oslo</b>. <a href="#settings">Sett stedet i Innstillinger</a>.</div>` : ''}
  <h1 class="hero-date">${esc(WD_NO_LONG[(day.getDay() + 6) % 7])}</h1>
  <div class="hero-meta">
    <div class="hero-sub">${esc(monthLine)}</div>
    <div class="hero-weather">${wTemp !== '' ? `${wIcon} ${esc(String(wTemp))}°` : ''}</div>
  </div>
  ${vsEveningCard(vs)}
  <div class="home-top">
  <div class="people">${people}</div>
  <a class="dinner-photo ${photo ? '' : 'no-photo'}" href="#meals"${dinnerStyle}>${dinnerInner}</a>
  </div>
  <div class="home-cards">
  ${vsHomeCard(vs)}
  <hr class="home-rule">
  <button type="button" class="school-line" data-tab="school">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.5V18c2 1.2 10 1.2 12 0V9.5"/><path d="M4 8.5 12 5l8 3.5-8 3.5-8-3.5z"/><path d="M12 12v3"/></svg>
    <span>Skole · ${esc(schoolName)} · ${esc(schoolText)}</span>
  </button>
  <button type="button" class="myday-pill" data-tab="myday">
    <span class="pill-label">Min dag</span>
    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="11" width="12" height="10" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/></svg>
  </button>
  ${localCard(local)}
  <div class="more-today">
    <details>
      <summary>I dag og i morgen</summary>
      <div class="card"><h2>I dag</h2>${tdy.map(eventRow).join('') || '<p class="muted">Ingenting planlagt i dag.</p>'}</div>
      <div class="card"><h2>I morgen</h2>${tmr.map(eventRow).join('') || '<p class="muted">Ingenting planlagt i morgen.</p>'}</div>
      <div class="card"><h2>Huskeliste</h2>${remindersHtml(reminders)}</div>
      <div class="card"><h2>Bursdager</h2>${birthdaysHtml(bdays)}</div>
    </details>
  </div>
  ${weather && !weather.error ? `<details class="more-today"><summary>Vær gjennom dagen</summary>${weatherCard(weather)}</details>` : ''}
  </div>
  ${addEventForm(today)}`;
  bindEventDeletes(v); bindAddEvent(v); bindAway(v); bindBought(v);
  v.querySelectorAll('a[href="#settings"]').forEach(a => a.onclick = e => { e.preventDefault(); tab = 'settings'; location.hash = 'settings'; render(); });
  v.querySelectorAll('a.dinner-photo').forEach(a => a.onclick = e => { if (e.target.closest('[data-meal]')) return; e.preventDefault(); tab = 'meals'; location.hash = 'meals'; render(); });
}

function boughtToggle(date, bought) {
  return `<span class="bought-tag ${bought ? 'on' : ''}" data-meal="${date}"><button type="button" data-b="${bought ? '0' : '1'}">${bought ? 'Mat kjøpt' : 'Ikke kjøpt'}</button></span>`;
}
function bindBought(root) {
  root.querySelectorAll('[data-meal]').forEach(t => t.querySelectorAll('button').forEach(b => b.onclick = async ev => {
    ev.preventDefault(); ev.stopPropagation();
    const ds = t.dataset.meal;
    const plan = dinnerFor(parseYmd(ds));
    const cur = S.meals[ds] || {};
    const dinner = (cur.dinner && !isExample(cur.dinner) ? cur.dinner : null) || plan.title || '';
    await api('/api/meals/' + ds, { method: 'PUT', body: { dinner, bought: b.dataset.b === '1' } });
    await load(); render();
  }));
}

// ---------- Week ----------
async function week(v) {
  const events = await api(`/api/events?start=${ymd(weekStart)}&days=7`);
  const days = [...Array(7)].map((_, i) => addDays(weekStart, i));
  v.innerHTML = `<div class="card row"><button class="btn" id="prev">◀</button><h1 class="page-title" style="font-size:32px;margin:0">Uke</h1><b class="muted">${fmtDay(weekStart)}</b><button class="btn" id="next">▶</button><button class="btn" id="thisw">This week</button>
    <span class="row" style="margin-left:auto">${S.members.map(m => `${m.avatar ? avatarHtml(m, 28) : `<span class="chip" style="background:${m.color}">${esc(m.name)}</span>`}`).join('')}<span class="chip" style="background:#8a94a6">Everyone</span></span></div>
  <div class="week">${days.map(d => {
    const ds = ymd(d), ev = events.filter(e => e.date === ds), meal = S.meals[ds];
    return `<div class="day ${ds === S.today ? 'today' : ''}"><h3>${fmtDay(d)}</h3>
      ${ev.map(e => `<div class="ev" style="border-color:${e.color}" title="${esc(memberName(e.memberId))}">${e.start ? `<b>${e.start}</b> ` : ''}${esc(e.title.replace(/^EXAMPLE:\s*/i, ''))}<div class="small muted">${(e.memberIds && e.memberIds.length ? e.memberIds : [e.memberId]).map(id => member(id) ? avatarHtml(member(id), 20) : esc(memberName(id))).join(' ')}</div></div>`).join('') || '<div class="small muted">—</div>'}
      ${(() => { const title = dinnerTitle(ds, d); return title ? `<div class="small" style="margin-top:6px">🍽️ ${esc(title)} ${dinnerBought(ds, d) ? "✅" : "🛒"}</div>` : ""; })()}</div>`;
  }).join('')}</div>
  ${Object.entries(S.schoolNotes?.[ymd(weekStart)] || {}).map(([mid, t]) => `<div class="card" style="margin-top:16px"><h2>📝 ${esc(memberName(mid))} — school notes & homework</h2><div style="white-space:pre-wrap">${esc(t)}</div></div>`).join('')}
  <div class="card" style="margin-top:16px"><h2>Manual events this week</h2>${events.filter(e => e.source === 'manual').map(eventRow).join('') || '<p class="muted">None.</p>'}</div>
  ${addEventForm(S.today)}`;
  $('#prev').onclick = () => { weekStart = addDays(weekStart, -7); render(); };
  $('#next').onclick = () => { weekStart = addDays(weekStart, 7); render(); };
  $('#thisw').onclick = () => { weekStart = mondayOf(new Date()); render(); };
  bindEventDeletes(v); bindAddEvent(v);
}

// ---------- School ----------
async function school(v) {
  const kids = S.members.filter(m => !/dad|mum|mom/i.test(m.role));
  if (!schoolKid) schoolKid = (kids.find(k => k.id === S.settings.tipsForMemberId) || kids[0] || S.members[0]).id;
  const wk = ymd(schoolWeek);
  const data = JSON.parse(JSON.stringify(S.school[wk] || {}));
  const kidData = data[schoolKid] || {};
  v.innerHTML = `<div class="card"><h2>🏫 Weekly school calendar</h2>
    <div class="row"><button class="btn" id="prev">◀</button><b>Week of ${fmtDay(schoolWeek)}</b><button class="btn" id="next">▶</button>
    <button class="btn" id="copy">📋 Copy last week</button><button class="btn danger" id="clear">Clear this week</button></div>
    <div class="row" style="margin-top:12px">${S.members.map(m => `<button class="btn ${m.id === schoolKid ? 'primary' : ''}" data-kid="${m.id}" title="${esc(m.name)}">${avatarHtml(m, 26)}</button>`).join('')}</div>
    <p class="small muted">Enter times and subject/activity for each day. Saved for this week only — use “Copy last week” next Monday and adjust.</p></div>
    ${await schoolImportCard(wk)}
    <div class="card"><h2>📝 Notes & homework — ${esc(memberName(schoolKid))}, week of ${fmtDay(schoolWeek)}</h2>
      <textarea id="schoolNotes" style="min-height:140px" placeholder="Homework, things to bring, messages from school…">${esc(S.schoolNotes?.[wk]?.[schoolKid] || '')}</textarea>
      <div class="row" style="margin-top:6px"><button class="btn" id="saveNotes">💾 Save notes</button><span id="notesMsg" class="muted"></span></div></div>
    ${remindersCard(schoolKid)}
    <form id="schoolForm">${WD.slice(0, 5).concat(['sat', 'sun']).map((d, i) => `
      <div class="card" data-day="${d}"><h2>${WD_LONG[i]} <span class="muted small">${fmtDay(addDays(schoolWeek, i))}</span></h2>
      <div class="lessons">${(kidData[d] || []).map(l => lessonRow(l)).join('')}</div>
      <button type="button" class="btn sm" data-add="${d}">+ Add lesson/activity</button></div>`).join('')}
    <div class="row"><button class="btn primary">💾 Save week</button><span id="saved" class="muted"></span></div></form>`;
  v.querySelectorAll('[data-kid]').forEach(b => b.onclick = () => { schoolKid = b.dataset.kid; render(); });
  v.querySelectorAll('[data-add]').forEach(b => b.onclick = () => { b.previousElementSibling.insertAdjacentHTML('beforeend', lessonRow({})); bindLessonDel(v); });
  bindLessonDel(v);
  $('#prev').onclick = () => { schoolWeek = addDays(schoolWeek, -7); render(); };
  $('#next').onclick = () => { schoolWeek = addDays(schoolWeek, 7); render(); };
  $('#copy').onclick = async () => {
    if (S.school[wk] && !confirm('Replace this week (all kids) with a copy of last week?')) return;
    try { await api(`/api/school/${wk}/copy-last-week`, { method: 'POST' }); await load(); render(); } catch (e) { alert(e.message); }
  };
  $('#clear').onclick = async () => { if (!confirm(`Clear ${memberName(schoolKid)}'s schedule for this week?`)) return; delete data[schoolKid]; await api(`/api/school/${wk}`, { method: 'PUT', body: data }); await load(); render(); };
  $('#saveNotes').onclick = async () => { await api(`/api/school-notes/${wk}/${schoolKid}`, { method: 'PUT', body: { text: $('#schoolNotes').value } }); await load(); $('#notesMsg').textContent = '✓ Saved'; };
  const ap = $('#applyImport'); if (ap) ap.onclick = async () => {
    const body = { file: $('#impFile').value, memberId: schoolKid, classId: $('#impClass').value || null, group: $('#impGroup').value || null };
    if (!confirm(`Replace ${memberName(schoolKid)}'s school schedule for that week with the imported plan${body.classId ? ' (class ' + body.classId + ')' : ' (common info only)'}?`)) return;
    try { const r = await api('/api/school-import/apply', { method: 'POST', body }); schoolWeek = parseYmd(r.week); await load(); render(); } catch (e) { alert(e.message); }
  };
  bindNoteDeletes(v);
  $('#schoolForm').onsubmit = async e => {
    e.preventDefault();
    const byDay = {};
    v.querySelectorAll('[data-day]').forEach(card => {
      const rows = [...card.querySelectorAll('.lesson')].map(r => ({ start: r.querySelector('[name=start]').value, end: r.querySelector('[name=end]').value, title: r.querySelector('[name=title]').value.trim() })).filter(l => l.title);
      if (rows.length) byDay[card.dataset.day] = rows;
    });
    data[schoolKid] = byDay;
    await api(`/api/school/${wk}`, { method: 'PUT', body: data }); await load();
    $('#saved').textContent = '✓ Saved';
  };
}
async function schoolImportCard(wk) {
  const plans = await api('/api/school-import');
  if (!plans.length) return '';
  const meta = S.schoolMeta?.[wk]?.[schoolKid];
  const cur = plans.find(p => p.weekStart === wk) || plans[plans.length - 1];
  return `<div class="card"><h2>📥 Import from school weekly plan</h2>
    ${meta ? `<p class="small">This week was imported from <b>${esc(meta.file)}</b> — class <b>${esc(meta.classId || 'not set')}</b>, group <b>${esc(meta.group || 'not set')}</b>.</p>` : ''}
    <div class="row"><select id="impFile">${plans.map(p => `<option value="${esc(p.file)}" ${p === cur ? 'selected' : ''}>${esc(p.title)} (week of ${esc(p.weekStart)})</option>`).join('')}</select>
    <select id="impClass"><option value="">Class: not known (common info only)</option>${cur.classes.map(c => `<option ${(meta ? meta.classId : member(schoolKid)?.schoolClass) === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
    <select id="impGroup"><option value="">Gym group: not known</option>${cur.groups.map(g => `<option value="${esc(g)}" ${(meta ? meta.group : member(schoolKid)?.schoolGroup) === g ? 'selected' : ''}>Group ${esc(g)}</option>`).join('')}</select>
    <button class="btn primary" id="applyImport">Apply to ${esc(memberName(schoolKid))}</button></div>
    <p class="small muted">Applies the timetable, homework notes, events and reminders from the plan. Re-applying (e.g. once you know the class) replaces it — no duplicates.</p></div>`;
}
function remindersCard(memberId) {
  const list = (S.reminders || []).filter(r => r.memberId === memberId).sort((a, b) => a.date.localeCompare(b.date));
  return `<div class="card"><h2>📌 Reminders for ${esc(memberName(memberId))}</h2>
    ${list.map(r => `<div class="event"><div class="time">${fmtDay(parseYmd(r.date))}${r.until ? '–' + fmtDay(parseYmd(r.until)) : ''}</div><div style="flex:1">${esc(r.text)}<div class="small muted">shown from ${r.daysBefore} day(s) before</div></div><button class="btn sm danger" data-del-note="${r.id}">✕</button></div>`).join('') || '<p class="muted">None.</p>'}
    <form id="addNote" class="row" style="margin-top:8px"><input type="date" name="date" required><input name="text" placeholder="e.g. Bring gym clothes" required style="flex:1;min-width:180px">
    <label class="small">show <input type="number" name="daysBefore" value="1" min="0" style="width:60px"> days before</label><button class="btn">Add</button></form></div>`;
}
function bindNoteDeletes(v) {
  v.querySelectorAll('[data-del-note]').forEach(b => b.onclick = async () => { await api('/api/notes/' + b.dataset.delNote, { method: 'DELETE' }); await load(); render(); });
  const f = $('#addNote', v); if (f) f.onsubmit = async e => { e.preventDefault(); await api('/api/notes', { method: 'POST', body: { ...Object.fromEntries(new FormData(f)), memberId: schoolKid } }); await load(); render(); };
}
const lessonRow = l => `<div class="lesson"><input type="time" name="start" value="${esc(l.start || '')}"><input type="time" name="end" value="${esc(l.end || '')}">
  <input name="title" placeholder="Subject / activity (e.g. PE — bring gym clothes)" value="${esc(l.title || '')}"><button type="button" class="btn sm danger" data-rm>✕</button></div>`;
function bindLessonDel(v) { v.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => b.parentElement.remove()); }

// ---------- Meals ----------
async function meals(v) {
  const days = [...Array(7)].map((_, i) => addDays(mealWeek, i));
  const { week, year } = isoWeek(mealWeek);
  v.innerHTML = `
  <div class="meals-head">
    <button class="btn" id="prev" type="button">◀</button>
    <h1>Mat</h1>
    <button class="btn" id="next" type="button">▶</button>
  </div>
  <p class="page-kicker">Uke ${week} · ${fmtDayNo(mealWeek)}</p>
  <p class="small muted">Kyllingkarri mandag, taco fredag, pizza lørdag. Tirsdag til torsdag er Godtlevert.</p>
  <a class="gl-btn" href="https://www.godtlevert.no/app/min-konto" target="_blank" rel="noopener">Godtlevert</a>
  ${days.map(d => {
    const ds = ymd(d);
    const plan = dinnerFor(d);
    const saved = S.meals[ds];
    const title = dinnerTitle(ds, d);
    const bought = dinnerBought(ds, d);
    const isToday = ds === S.today;
    const dow = `${WD_NO_LONG[(d.getDay() + 6) % 7]}${isToday ? ' · i dag' : ''}`;
    const photo = dinnerPhoto({ ...plan, title });
    if (plan.kind === 'none') {
      return `<div class="meal-day ${isToday ? 'today' : ''}"><div class="food emoji">—</div><div><div class="dow">${dow}</div><div class="none">Ingen plan</div></div></div>`;
    }
    const link = plan.link ? `<div><a class="gl-link" href="${esc(plan.link)}" target="_blank" rel="noopener">Åpne i Godtlevert</a></div>` : '';
    const food = photo ? `<div class="food" style="background-image:url('${esc(photo)}')"></div>` : `<div class="food emoji">${plan.icon}</div>`;
    return `<div class="meal-day ${isToday ? 'today' : ''}">
      ${food}
      <div style="min-width:0">
        <div class="dow">${dow}</div>
        <h3>${esc(title)}</h3>
        ${link}
        <div style="margin-top:8px">${boughtToggle(ds, bought)}</div>
      </div>
    </div>`;
  }).join('')}`;
  $('#prev').onclick = () => { mealWeek = addDays(mealWeek, -7); render(); };
  $('#next').onclick = () => { mealWeek = addDays(mealWeek, 7); render(); };
  bindBought(v);
}

// ---------- Calendars ----------
async function calendars(v) {
  const st = S.calendarStatus || {};
  v.innerHTML = `<div class="card"><h2>🔗 Linked calendars</h2>
  ${S.calendars.length ? `<table>${S.calendars.map(c => `<tr><td><span class="dot" style="background:${c.color || member(c.memberId)?.color || '#8a94a6'}"></span> <b>${esc(c.name)}</b><div class="small muted">${esc(c.urlHint || '')}</div>
    ${st[c.id]?.error ? `<div class="small" style="color:var(--bad)">⚠ ${esc(st[c.id].error)}</div>` : st[c.id] ? `<div class="small muted">${st[c.id].count} events loaded</div>` : ''}</td>
    <td><select data-cal-member="${c.id}">${memberOptions(c.memberId)}</select></td>
    <td><input type="color" data-cal-color="${c.id}" value="${c.color || member(c.memberId)?.color || '#8a94a6'}"></td>
    <td><button class="btn sm danger" data-cal-del="${c.id}">Remove</button></td></tr>`).join('')}</table>
    <button class="btn" id="refresh" style="margin-top:8px">↻ Refresh all now</button>` : '<p class="muted">No calendars linked yet.</p>'}</div>
  <div class="card"><h2>➕ Add a calendar (ICS / iCal link)</h2><form id="addCal" class="row">
    <input name="name" placeholder="Name, e.g. Mum's work" required>
    <input name="url" placeholder="https://… or webcal://… .ics link" required style="flex:1;min-width:260px">
    <select name="memberId">${memberOptions('family')}</select>
    <button class="btn primary">Add</button></form><p id="calMsg" class="small"></p>
    <details><summary>Where do I find the link?</summary><ul class="small">
      <li><b>Google Calendar</b> (on a computer): Settings ⚙ → click the calendar under “Settings for my calendars” → “Integrate calendar” → copy <b>Secret address in iCal format</b>.</li>
      <li><b>iCloud</b>: Calendar app on iPhone → Calendars → ⓘ next to the calendar → turn on <b>Public Calendar</b> → Share Link (webcal://… works).</li>
      <li><b>Outlook.com / Microsoft 365</b>: Settings → Calendar → Shared calendars → <b>Publish a calendar</b> → choose calendar, “Can view all details” → copy the <b>ICS</b> link.</li>
      <li>School/club calendars (Spond, Vigilo etc.) often have an “export/subscribe” .ics link too.</li></ul>
      <p class="small muted">Calendars refresh automatically every 15 minutes. Changes in Google/iCloud can take a while to appear in their ICS feed.</p></details></div>`;
  $('#addCal').onsubmit = async e => {
    e.preventDefault(); const f = e.target; $('#calMsg').textContent = 'Loading calendar…';
    try { const c = await api('/api/calendars', { method: 'POST', body: Object.fromEntries(new FormData(f)) }); $('#calMsg').textContent = `✓ Added — ${c.count} events found`; await load(); setTimeout(render, 900); }
    catch (err) { $('#calMsg').textContent = '⚠ ' + err.message; }
  };
  v.querySelectorAll('[data-cal-del]').forEach(b => b.onclick = async () => { if (!confirm('Remove this calendar?')) return; await api('/api/calendars/' + b.dataset.calDel, { method: 'DELETE' }); await load(); render(); });
  v.querySelectorAll('[data-cal-member]').forEach(s => s.onchange = async () => { await api('/api/calendars/' + s.dataset.calMember, { method: 'PUT', body: { memberId: s.value } }); await load(); render(); });
  v.querySelectorAll('[data-cal-color]').forEach(s => s.onchange = async () => { await api('/api/calendars/' + s.dataset.calColor, { method: 'PUT', body: { color: s.value } }); await load(); });
  const r = $('#refresh'); if (r) r.onclick = async () => { r.textContent = 'Refreshing…'; await api('/api/calendars/refresh', { method: 'POST' }); await load(); render(); };
}

// ---------- Settings ----------
async function settings(v) {
  const travel = await api('/api/travel-config');
  const loc = S.settings.location;
  v.innerHTML = `
  <div class="card"><h2>📍 Weather location</h2>
   ${loc.isDefault ? `<div class="banner">👉 <b>Set your town</b> — weather is currently showing the default (Oslo). Type your town below and pick it from the list.</div>` : ''}
   <p>Current: <b>${esc(loc.name)}</b>${loc.country ? ', ' + esc(loc.country) : ''} <span class="small muted">(${loc.latitude.toFixed(3)}, ${loc.longitude.toFixed(3)})</span></p>
   <form id="geo" class="row"><input name="q" placeholder="Town, e.g. Bærum, Drammen, Bergen" required><button class="btn primary">Search</button></form><div id="geoRes"></div></div>

  <div class="card"><h2>👨‍👩‍👧‍👦 Family</h2>
   <p class="small muted">Ages are calculated from birthdays. Birthday reminders appear ${S.settings.birthdayReminderDays} days ahead.</p>
   <form id="fam">${S.members.map(m => `<div class="member-row" data-id="${m.id}">
     <input type="color" name="color" value="${m.color}"><input name="name" value="${esc(m.name)}" placeholder="Name"><input name="role" value="${esc(m.role)}" placeholder="Role">
     <input type="date" name="birthday" value="${esc(m.birthday)}" title="Birthday"><span class="small muted">${m.ageNow != null ? 'age ' + m.ageNow : ''}</span>
     <label class="small"><input type="checkbox" name="away" ${m.away ? 'checked' : ''}> Away</label>
     ${avatarHtml(m, 32, 'initial')}<label class="btn sm" title="Temporary: resets when the server restarts. Use private/add-avatar.py for a permanent photo.">📷 Photo<input type="file" accept="image/*" data-avatar="${m.id}" hidden></label>${m.avatar ? `<button type="button" class="btn sm" data-avatar-del="${m.id}">✕</button>` : ''}</div>`).join('')}
   <div class="row" style="margin-top:8px"><label>Clothing tips for <select name="tipsFor">${memberOptions(S.settings.tipsForMemberId, false)}</select></label>
     <label><input type="checkbox" name="hideAway" ${S.settings.hideAwayOnKitchen ? 'checked' : ''}> Hide away people completely on the kitchen screen</label>
     <label>Birthday reminder <input type="number" name="bdays" min="0" max="60" value="${S.settings.birthdayReminderDays}" style="width:70px"> days ahead</label></div>
   <div class="row" style="margin-top:8px"><button class="btn primary">💾 Save family</button><span id="famMsg" class="muted"></span></div></form></div>

  <div class="card"><h2>✈️ Travel reminders</h2><p class="small muted">Events whose title or location contain these words trigger a packing reminder. Comma-separated. Also stored in <code>config/travel.json</code>.</p>
   <form id="trav"><label>Flight words<textarea name="flightKeywords">${esc(travel.flightKeywords.join(', '))}</textarea></label>
   <label>Trip words<textarea name="travelKeywords">${esc(travel.travelKeywords.join(', '))}</textarea></label>
   <label>Destinations abroad<textarea name="destinations">${esc(travel.destinations.join(', '))}</textarea></label>
   <label>Remember to bring<textarea name="checklist" style="min-height:50px">${esc(travel.checklist.join(', '))}</textarea></label>
   <label>Extra for flights<textarea name="flightChecklist" style="min-height:50px">${esc((travel.flightChecklist || []).join(', '))}</textarea></label>
   <button class="btn primary">💾 Save travel words</button> <span id="travMsg" class="muted"></span></form></div>

  <div class="card"><h2>🧹 Example data</h2><p>Items marked <span class="tag example">example</span> were added so the app isn't empty (sample school week, meals incl. Tacos on Friday, a sample flight to England, football practice).</p>
   <button class="btn danger" id="clearEx">Remove all example data</button></div>`;

  $('#geo').onsubmit = async e => {
    e.preventDefault();
    const res = await api('/api/geocode?q=' + encodeURIComponent(new FormData(e.target).get('q')));
    $('#geoRes').innerHTML = res.length ? res.map((r, i) => `<button class="btn sm" data-i="${i}" style="margin:4px 4px 0 0">${esc(r.name)}${r.admin1 ? ', ' + esc(r.admin1) : ''}, ${esc(r.country || '')}</button>`).join('') : '<p class="muted">No places found.</p>';
    $('#geoRes').querySelectorAll('[data-i]').forEach(b => b.onclick = async () => { const r = res[b.dataset.i]; await api('/api/settings', { method: 'PUT', body: { location: { name: r.name, country: r.country, latitude: r.latitude, longitude: r.longitude, isDefault: false } } }); await load(); render(); });
  };
  v.querySelectorAll('[data-avatar]').forEach(i => i.onchange = async () => { if (!i.files[0]) return; const avatar = await fileToAvatar(i.files[0]); await api(`/api/members/${i.dataset.avatar}/avatar`, { method: 'POST', body: { avatar } }); location.reload(); });
  v.querySelectorAll('[data-avatar-del]').forEach(b => b.onclick = async () => { await api(`/api/members/${b.dataset.avatarDel}/avatar`, { method: 'POST', body: { avatar: '' } }); location.reload(); });
  $('#fam').onsubmit = async e => {
    e.preventDefault();
    const members = [...v.querySelectorAll('.member-row')].map(r => { const old = member(r.dataset.id); return { ...old, name: r.querySelector('[name=name]').value, role: r.querySelector('[name=role]').value, color: r.querySelector('[name=color]').value, birthday: r.querySelector('[name=birthday]').value, away: r.querySelector('[name=away]').checked }; });
    await api('/api/members', { method: 'PUT', body: members });
    const f = e.target;
    await api('/api/settings', { method: 'PUT', body: { tipsForMemberId: f.tipsFor.value, hideAwayOnKitchen: f.hideAway.checked, birthdayReminderDays: Number(f.bdays.value) } });
    await load(); render();
  };
  $('#trav').onsubmit = async e => {
    e.preventDefault(); const f = e.target; const list = n => f[n].value.split(',').map(s => s.trim()).filter(Boolean);
    await api('/api/travel-config', { method: 'PUT', body: { ...travel, flightKeywords: list('flightKeywords'), travelKeywords: list('travelKeywords'), destinations: list('destinations'), checklist: list('checklist'), flightChecklist: list('flightChecklist') } });
    $('#travMsg').textContent = '✓ Saved';
  };
  $('#clearEx').onclick = async () => { if (!confirm('Remove all example events, school lessons and meals?')) return; await api('/api/clear-examples', { method: 'POST' }); await load(); render(); };
}

load().then(render);
setInterval(async () => { if (tab === 'home' && !document.querySelector('input:focus')) { await load(); render(); } }, 5 * 60 * 1000);
