// Read-only Verisure status for the Family app.
// This module may only call login, MFA, trust, token refresh, and read queries.
// It must never call control operations (alarm, door, or plug changes).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const nodeHttp = require('http');
const nodeHttps = require('https');
const zlib = require('zlib');
const { promisify } = require('util');
const gunzip = promisify(zlib.gunzip);
const inflate = promisify(zlib.inflate);
const brotliDecompress = promisify(zlib.brotliDecompress);

const CACHE_MS = 5 * 60 * 1000;
const INSTALLATION_NAME = process.env.VERISURE_INSTALLATION || 'Liaveien';
// Look like the My Pages web client. A custom UA that advertised this
// Render hostname was a likely Incapsula fingerprint on /auth/mfa/validate.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MYPAGES_ORIGIN = 'https://mypages.verisure.com';

// Prefer api02: the working browser login on 30 Nov 2026 used mypages-api02.
// All three of our 503s on /auth/mfa/validate were on api01.
const HOSTS = [
  { origin: 'https://mypages-api02.verisure.com', failoverOrigin: 'https://mypages-api01.verisure.com', appAuth: 'MyPages_Login', appGql: 'MyPages_Main', gqlPath: '/graphql/mypages', tokenMethod: 'POST' },
  { origin: 'https://mypages-api01.verisure.com', failoverOrigin: 'https://mypages-api02.verisure.com', appAuth: 'MyPages_Login', appGql: 'MyPages_Main', gqlPath: '/graphql/mypages', tokenMethod: 'POST' },
  { origin: 'https://m-api02.verisure.com', failoverOrigin: 'https://m-api01.verisure.com', appAuth: 'PS_PYTHON', appGql: 'PS_PYTHON', gqlPath: '/graphql', tokenMethod: 'POST' },
  { origin: 'https://m-api01.verisure.com', failoverOrigin: 'https://m-api02.verisure.com', appAuth: 'PS_PYTHON', appGql: 'PS_PYTHON', gqlPath: '/graphql', tokenMethod: 'POST' },
  { origin: 'https://automation02.verisure.com', failoverOrigin: 'https://automation01.verisure.com', appAuth: 'PS_PYTHON', appGql: 'PS_PYTHON', gqlPath: '/graphql', tokenMethod: 'GET' },
  { origin: 'https://automation01.verisure.com', failoverOrigin: 'https://automation02.verisure.com', appAuth: 'PS_PYTHON', appGql: 'PS_PYTHON', gqlPath: '/graphql', tokenMethod: 'GET' },
];

const ALLOWED_PATHS = new Set([
  '/auth/login',
  '/auth/mfa',
  '/auth/mfa/validate',
  '/auth/trust',
  '/auth/token',
  '/graphql',
  '/graphql/mypages',
]);

// Block any request that looks like a control operation, by path or operation name.
const FORBIDDEN = /\b(armAway|armHome|ArmAway|ArmHome|disarm|Disarm|doorUnlock|DoorUnlock|doorLock\b|DoorLock\b|setSmart[Pp]lug|SetSmartPlug|lockDoor|unlockDoor)\b/;

const Q_INSTALLATIONS = 'query fetchAllInstallations($email: String!) { account(email: $email) { installations { giid alias } } }';

const Q_STATUS = `query HouseStatus($giid: String!) {
  installation(giid: $giid) {
    armState { statusType date name }
    climates {
      device { deviceLabel area gui { label } }
      humidityEnabled humidityValue temperatureValue temperatureTimestamp
    }
    doorWindows {
      device { deviceLabel }
      type area state reportTime
    }
    smartLocks {
      lockStatus doorState eventTime
      device { deviceLabel area }
    }
    smartplugs {
      device { deviceLabel area }
      currentState icon
    }
  }
}`;


const Q_ALARM = 'query AlarmStatus($giid: String!) { installation(giid: $giid) { armState { statusType date name } } }';
const Q_CLIMATE = 'query Climate($giid: String!) { installation(giid: $giid) { climates { device { deviceLabel area gui { label } } humidityEnabled humidityValue temperatureValue temperatureTimestamp } } }';
const Q_DOORS = 'query DoorWindow($giid: String!) { installation(giid: $giid) { doorWindows { device { deviceLabel } type area state reportTime } } }';
const Q_LOCKS = 'query SmartLock($giid: String!) { installation(giid: $giid) { smartLocks { lockStatus doorState eventTime device { deviceLabel area } } } }';
const Q_PLUGS = 'query SmartPlug($giid: String!) { installation(giid: $giid) { smartplugs { device { deviceLabel area } currentState icon } } }';

let cache = null;
let mem = {
  cookies: {},
  giid: null,
  host: null,
  pendingMfa: false,
};

function dataDir() {
  return process.env.DATA_DIR || path.join(__dirname, 'data');
}

function sessionPath() {
  return path.join(dataDir(), 'verisure-session.json');
}

function email() { return String(process.env.VERISURE_EMAIL || '').trim(); }
function password() { return String(process.env.VERISURE_PASSWORD || ''); }

function isConfigured() {
  return !!(email() && password());
}

function adminOk(req) {
  const token = String(process.env.VERISURE_ADMIN_TOKEN || '');
  if (token.length < 8) return false;
  const hdr = String(req.headers.authorization || '');
  const got = (hdr.match(/^Bearer\s+(.+)$/i) || [])[1] || String(req.headers['x-verisure-admin'] || '');
  const a = Buffer.from(got);
  const b = Buffer.from(token);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function logInfo(msg) {
  console.log('verisure:', msg);
}

function setCookieLines(res) {
  if (!res || !res.headers) return [];
  if (typeof res.headers.getSetCookie === 'function') {
    const lines = res.headers.getSetCookie();
    if (Array.isArray(lines) && lines.length) return lines;
  }
  if (typeof res.headers.raw === 'function') {
    const raw = res.headers.raw();
    if (raw && raw['set-cookie']) return [].concat(raw['set-cookie']);
  }
  const single = typeof res.headers.get === 'function' ? res.headers.get('set-cookie') : null;
  return single ? [single] : [];
}

function parseCookies(res, into) {
  // Keep the full jar (python-verisure does this). Filtering to vs-* names
  // drops load-balancer stickiness cookies, which can make verify hit a
  // different backend than the one that issued the SMS.
  const out = Object.assign({}, into || {});
  for (const line of setCookieLines(res)) {
    const m = String(line || '').match(/^([^="\s]+)=([^;]*)/);
    if (!m) continue;
    const name = m[1];
    let value = m[2];
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    const lower = String(line).toLowerCase();
    const cleared = value === '' || /;\s*max-age=0\b/.test(lower) || /expires=thu, 01 jan 1970/i.test(line);
    if (cleared) delete out[name];
    else out[name] = value;
  }
  return out;
}

function cookieNames(jar) {
  return Object.keys(jar || {}).sort().join(',') || '(none)';
}

function hasStepUp(jar) {
  return Object.keys(jar || {}).some((k) => /stepup|step-up/i.test(k));
}

function adoptStepUpToken(body) {
  if (!body || typeof body !== 'object') return;
  const token = body.stepUpToken || body.stepupToken || (typeof body.stepUp === 'string' ? body.stepUp : '');
  if (!token || typeof token !== 'string') return;
  if (hasStepUp(mem.cookies)) return;
  mem.cookies['vs-stepup'] = token;
}

function hostFromOrigin(origin) {
  return HOSTS.find((h) => h.origin === origin) || null;
}

function cookieHeader(jar, filter) {
  const parts = [];
  for (const [k, v] of Object.entries(jar || {})) {
    if (!v) continue;
    if (filter && !filter(k)) continue;
    parts.push(`${k}=${v}`);
  }
  return parts.join('; ');
}

function loadPersisted() {
  let raw = process.env.VERISURE_SESSION || '';
  if (raw) {
    try {
      const text = raw.trim().startsWith('{') ? raw.trim() : Buffer.from(raw.trim(), 'base64').toString('utf8');
      return JSON.parse(text);
    } catch {
      logInfo('stored session in env could not be read');
    }
  }
  try {
    const p = sessionPath();
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    logInfo('stored session file could not be read');
  }
  return null;
}

function savePersisted() {
  const payload = {
    cookies: mem.cookies,
    giid: mem.giid,
    host: mem.host,
    pendingMfa: !!mem.pendingMfa,
    savedAt: new Date().toISOString(),
  };
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    const tmp = sessionPath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
    fs.renameSync(tmp, sessionPath());
  } catch (err) {
    logInfo('could not write session file (disk may be ephemeral)');
  }
  return payload;
}

function sessionForEnv(payload) {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

function assertSafe(urlPath, body) {
  const u = String(urlPath || '').split('?')[0];
  if (!ALLOWED_PATHS.has(u)) throw new Error('Blocked a non-read Verisure path');
  if (FORBIDDEN.test(u) || FORBIDDEN.test(String(body || ''))) {
    throw new Error('Blocked a Verisure control operation');
  }
}

function traceHeaders() {
  // My Pages web client (index-C0RzrD5Y.js) adds these on every r7() call via Ep().
  const id = crypto.randomBytes(8).toString('hex');
  return { LOGTRACE_ID: id, 'X-B3-TraceId': id, 'X-B3-SpanId': id };
}

function pageHeaders(host) {
  const origin = /mypages/i.test((host && host.origin) || '') ? MYPAGES_ORIGIN : (host && host.origin) || MYPAGES_ORIGIN;
  return Object.assign({
    Accept: 'application/json',
    'Accept-Language': 'nb-NO,nb;q=0.9,en-US;q=0.8,en;q=0.7',
    'Accept-Encoding': 'gzip, deflate, br',
    'User-Agent': UA,
    Origin: origin,
    Referer: origin + '/',
    'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-site',
  }, traceHeaders());
}

function siblingHost(host) {
  if (host && host.failoverOrigin) {
    const named = HOSTS.find((h) => h.origin === host.failoverOrigin);
    return named || Object.assign({}, host, { origin: host.failoverOrigin, failoverOrigin: host.origin });
  }
  const origin = host && host.origin;
  const m = String(origin || '').match(/^(https?:\/\/[a-z0-9.-]+?)(0[12])(\.verisure\.com)?$/i);
  if (!m) return null;
  const other = m[1] + (m[2] === '01' ? '02' : '01') + (m[3] || '');
  if (other === origin) return null;
  return HOSTS.find((h) => h.origin === other) || Object.assign({}, host, { origin: other, failoverOrigin: origin });
}

const SAFE_HEADER_LOG = /^(content-type|server|cache-control|retry-after|x-iinfo|x-cdn|cf-ray|x-cache|x-request-id|x-amzn-requestid|x-amz-apigw-id|via|alt-svc)$/i;

let lastHttpDebug = null;

function getLastHttpDebug() {
  return lastHttpDebug;
}

function redactText(text, max) {
  let s = String(text || '');
  s = s.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig, '[email]');
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._\-]+/ig, '$1[redacted]');
  s = s.replace(/("(?:token|accessToken|refreshToken|session|cookie|password|stepUpToken|authorization)"\s*:\s*")[^"]+"/ig, '$1[redacted]"');
  s = s.replace(/\b[A-Fa-f0-9]{32,}\b/g, '[hex]');
  if (max && s.length > max) s = s.slice(0, max) + '…';
  return s.replace(/\s+/g, ' ').trim();
}

function recordHttpDebug(entry) {
  lastHttpDebug = entry;
  logInfo(entry);
}

function logHttpError(host, urlPath, status, headers, text) {
  const names = [];
  const safe = [];
  const raw = headers || {};
  const entries = typeof raw.entries === 'function' ? [...raw.entries()] : Object.entries(raw);
  for (const [k, v] of entries) {
    names.push(k);
    if (SAFE_HEADER_LOG.test(k)) {
      const val = Array.isArray(v) ? v.join(',') : String(v);
      safe.push(k + '=' + val.slice(0, 80));
    }
  }
  recordHttpDebug(
    'http ' + String(status) + ' ' + (host && host.origin || '') + ' ' + String(urlPath || '').split('?')[0]
    + ' reqHeaders=' + (lastHttpDebug && lastHttpDebug.startsWith('http-try') ? '' : '')
    + ' headers=[' + names.sort().join(',') + ']'
    + (safe.length ? ' ' + safe.join(' ') : '')
    + ' body=' + (redactText(text, 500) || '(empty)')
  );
}

function headerVal(headers, name) {
  if (!headers) return '';
  const want = name.toLowerCase();
  if (typeof headers.get === 'function') return String(headers.get(name) || headers.get(want) || '');
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === want) return Array.isArray(v) ? v.join(', ') : String(v || '');
  }
  return '';
}

async function decodeHttpBody(headers, buf) {
  const enc = headerVal(headers, 'content-encoding').toLowerCase();
  let out = buf;
  try {
    if (enc.includes('br')) out = await brotliDecompress(buf);
    else if (enc.includes('gzip')) out = await gunzip(buf);
    else if (enc.includes('deflate')) out = await inflate(buf);
  } catch {
    out = buf;
  }
  return out.toString('utf8');
}

function describeHttpError(text, status, prefix, headers) {
  const base = safeApiError(text, status, prefix);
  if (jsonOrNull(text)) return base;
  const title = ((text || '').match(/<title>([^<]{1,80})/i) || [])[1];
  const server = headerVal(headers, 'server');
  const ct = headerVal(headers, 'content-type').split(';')[0];
  const waf = /incapsula|imperva|incap/i.test(text || '') || /incapsula|imperva/i.test(server);
  const bits = [base];
  if (title) bits.push('title=' + title.trim().replace(/\s+/g, ' '));
  if (waf) bits.push('incapsula');
  if (ct) bits.push(ct);
  if (server && !waf) bits.push('server=' + server.slice(0, 40));
  return bits.join(' ');
}

function requestHeaderNames(headers) {
  return Object.keys(headers || {}).sort();
}

function rawRequest(url, method, headers, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? nodeHttp : nodeHttps;
    const req = lib.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search,
      method,
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ res, raw: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs || 20000, () => {
      req.destroy(new Error('Verisure request timed out'));
    });
    req.on('error', reject);
    if (body !== undefined && body !== null && method !== 'GET') req.write(body);
    req.end();
  });
}

function statusFromErr(err) {
  const n = err && (err.status || err.statusCode || (err.response && err.response.status));
  if (Number.isFinite(n)) return n;
  const m = String(err && err.message || err).match(/status(?:\s*code)?\s*[:=]?\s*(\d{3})/i);
  return m ? Number(m[1]) : 0;
}

function errorBody(err) {
  const r = err && err.response;
  if (!r) return '';
  if (typeof r.data === 'string') return r.data;
  if (Buffer.isBuffer(r.data)) return r.data.toString('utf8');
  if (typeof r.body === 'string') return r.body;
  return '';
}

async function http(host, urlPath, opts) {
  assertSafe(urlPath, opts && opts.body);
  const method = (opts && opts.method) || 'POST';
  const body = opts && opts.body !== undefined ? opts.body : undefined;
  const headers = Object.assign(pageHeaders(host), (opts && opts.headers) || {});
  // Never send a leftover Authorization header on MFA validate / trust.
  const pathOnly = String(urlPath || '').split('?')[0];
  if (pathOnly === '/auth/mfa/validate' || pathOnly === '/auth/trust' || pathOnly === '/auth/mfa') {
    delete headers.Authorization;
    delete headers.authorization;
  }
  if (typeof body === 'string' && method !== 'GET') {
    if (!headers['Content-Length'] && !headers['content-length']) {
      headers['Content-Length'] = Buffer.byteLength(body);
    }
  }
  recordHttpDebug(
    'http-try ' + method + ' ' + (host && host.origin || '') + ' ' + pathOnly
    + ' reqHeaders=[' + requestHeaderNames(headers).join(',') + ']'
    + ' bodyLen=' + (typeof body === 'string' ? Buffer.byteLength(body) : 0)
  );
  let result;
  try {
    result = await rawRequest(host.origin + urlPath, method, headers, body, (opts && opts.timeout) || 20000);
  } catch (err) {
    const status = statusFromErr(err) || 'throw';
    const text = errorBody(err);
    logHttpError(host, urlPath, status, (err && err.response && err.response.headers) || {}, text || String(err && err.message || err));
    const wrap = new Error('verisure-http ' + String(err && err.message || err).replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig, '[email]').slice(0, 180));
    wrap.status = typeof status === 'number' ? status : undefined;
    wrap.cause = err;
    throw wrap;
  }
  const text = await decodeHttpBody(result.res.headers, result.raw);
  const status = result.res.statusCode;
  if (status >= 400) logHttpError(host, urlPath, status, result.res.headers, text);
  const res = {
    status,
    headers: {
      getSetCookie: () => result.res.headers['set-cookie'] || [],
      get: (name) => headerVal(result.res.headers, name),
      raw: () => result.res.headers,
    },
  };
  return { res, text, status, host, headers: result.res.headers };
}

function shouldFailover(result, err) {
  if (err) {
    const st = statusFromErr(err);
    if ([404, 502, 503, 504].includes(st)) return true;
    if (/status(?:\s*code)?\s*[:=]?\s*50[234]/i.test(String(err.message || err))) return true;
    if (/timed out|ECONNRESET|ECONNREFUSED|ENOTFOUND|network|socket/i.test(String(err.message || err))) return true;
    return false;
  }
  return [404, 502, 503, 504].includes(result && result.status);
}

// Official My Pages client (nxe) retries 404/502/503/504 on the paired failover host.
// Also retry when the transport layer throws a 503 (some proxies surface 503 as an error,
// which previously skipped both logging and failover — validate never reached api02).
async function httpOrFailover(host, urlPath, opts) {
  let first;
  let firstErr;
  try {
    first = await http(host, urlPath, opts);
  } catch (err) {
    firstErr = err;
    first = { status: statusFromErr(err), text: errorBody(err), headers: {}, host, error: err };
  }
  if (!shouldFailover(first, firstErr)) {
    if (firstErr) throw firstErr;
    return first;
  }
  const sib = siblingHost(host);
  if (!sib) {
    if (firstErr) throw firstErr;
    return first;
  }
  logInfo('failover after ' + (first.status || 'error') + ' from ' + host.origin + ' to ' + sib.origin + ' ' + String(urlPath).split('?')[0]);
  try {
    const second = await http(sib, urlPath, opts);
    if (second.status < 400) mem.host = sib.origin;
    return second;
  } catch (err) {
    logInfo('failover request failed ' + sib.origin + ' ' + String(err && err.message || err).slice(0, 180));
    if (firstErr) throw firstErr;
    return first;
  }
}

function useHostsForTest(list) {
  HOSTS.splice(0, HOSTS.length, ...list);
}

function validateBody(token) {
  return JSON.stringify({ token: String(token) });
}

function validateHeaders(host, cookies) {
  const headers = Object.assign(pageHeaders(host), {
    APPLICATION_ID: host.appAuth,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  });
  delete headers.Authorization;
  delete headers.authorization;
  if (cookies) headers.Cookie = typeof cookies === 'string' ? cookies : cookieHeader(cookies);
  return headers;
}

function passwordForLogin() {
  const raw = password();
  // My Pages (NO/SE/DK/DE) only stores the first 30 characters of a password
  // typed on the website. Sending a longer value returns AUT_00001.
  if (raw.length > 30) {
    logInfo('password longer than 30 chars; using the first 30, as My Pages does');
    return raw.slice(0, 30);
  }
  return raw;
}

function basicAuth() {
  return 'Basic ' + Buffer.from(`${email()}:${passwordForLogin()}`, 'utf8').toString('base64');
}

function safeApiError(text, status, prefix) {
  const body = jsonOrNull(text) || {};
  const code = String(body.errorCode || body.errorGroup || '').trim();
  let msg = String(body.errorMessage || body.message || '').trim();
  msg = msg.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig, '[email]');
  if (msg.length > 180) msg = msg.slice(0, 180);
  const bits = [prefix || 'error', String(status)];
  if (code) bits.push(code);
  if (msg) bits.push(msg);
  if (body.tooManyStepUpTokens) bits.push('tooManyStepUpTokens');
  return bits.join(' ');
}

async function tryHosts(fn) {
  const preferred = mem.host ? HOSTS.filter((h) => h.origin === mem.host).concat(HOSTS.filter((h) => h.origin !== mem.host)) : HOSTS.slice();
  let lastErr = new Error('No Verisure host answered');
  for (const host of preferred) {
    try {
      const result = await fn(host);
      mem.host = host.origin;
      return result;
    } catch (err) {
      lastErr = err;
      if (err && err.noFailover) {
        mem.host = host.origin;
        throw err;
      }
      const msg = String(err && err.message || err);
      const creds = /AUT_00001|ACC_00002|AUT_00021|tooManyStepUpTokens|Username\/password/i.test(msg);
      if (creds) throw err;
      // MFA required is success-shaped; keep bubbling it.
      if (/needs-mfa|stepUpToken/i.test(msg) && !/login \d+/.test(msg)) throw err;
    }
  }
  throw lastErr;
}

function jsonOrNull(text) {
  try { return JSON.parse(text); } catch { return null; }
}

async function graphql(host, operations) {
  const list = Array.isArray(operations) ? operations : [operations];
  for (const op of list) {
    if (op && FORBIDDEN.test(op.operationName || '') || FORBIDDEN.test(op.query || '')) {
      throw new Error('Blocked a Verisure control operation');
    }
  }
  const body = JSON.stringify(list.length === 1 ? list[0] : list);
  const { res, text, status } = await http(host, host.gqlPath, {
    headers: {
      APPLICATION_ID: host.appGql,
      'Content-Type': 'application/json',
      Cookie: cookieHeader(mem.cookies),
    },
    body,
  });
  mem.cookies = parseCookies(res, mem.cookies);
  if (status >= 400) throw new Error(`graphql ${status}`);
  const data = jsonOrNull(text);
  if (!data) throw new Error('graphql: bad json');
  if (data.errors && data.errors.length) {
    const msg = data.errors.map((e) => e.message || 'error').join('; ');
    throw new Error(msg);
  }
  return data;
}

function unwrapInstallations(data) {
  if (Array.isArray(data)) {
    for (const row of data) {
      const inst = row && row.data && row.data.account && row.data.account.installations;
      if (inst) return inst;
    }
  }
  return (data && data.data && data.data.account && data.data.account.installations) || [];
}

function unwrapInstallation(data) {
  if (Array.isArray(data)) {
    const merged = {};
    for (const row of data) {
      const inst = row && row.data && row.data.installation;
      if (inst && typeof inst === 'object') Object.assign(merged, inst);
    }
    return merged;
  }
  if (Array.isArray(data && data.data)) {
    const merged = {};
    for (const row of data.data) {
      const inst = row && row.installation;
      if (inst && typeof inst === 'object') Object.assign(merged, inst);
    }
    if (Object.keys(merged).length) return merged;
  }
  return (data && data.data && data.data.installation) || {};
}

async function loginStep(host, withTrust) {
  const headers = {
    APPLICATION_ID: host.appAuth,
    Authorization: basicAuth(),
  };
  const cookie = withTrust
    ? cookieHeader(mem.cookies, (k) => /vs-trust/i.test(k))
    : '';
  if (cookie) headers.Cookie = cookie;
  // The My Pages login app calls POST /auth/login?mode=short for a normal email/password sign-in.
  const { res, text, status } = await httpOrFailover(host, '/auth/login?mode=short', {
    headers: Object.assign({ Accept: 'application/json' }, headers),
    body: undefined,
  });
  mem.cookies = parseCookies(res, mem.cookies);
  if (status >= 400) throw new Error(safeApiError(text, status, 'login'));
  const body = jsonOrNull(text) || {};
  adoptStepUpToken(body);
  // Only a fresh step-up on this response means MFA is required. A leftover
  // vs-stepup from a finished browser login must not force a new SMS.
  const fresh = parseCookies(res, {});
  const needsMfa = !!(body.stepUpToken || body.stepUp || /stepUpToken/i.test(text) || hasStepUp(fresh));
  return { needsMfa, body };
}

async function refreshToken(host) {
  const hasRefresh = Object.keys(mem.cookies).some((k) => /vid|vs-refresh/i.test(k));
  if (!hasRefresh) return false;
  const { res, status } = await http(host, '/auth/token', {
    method: host.tokenMethod || 'POST',
    headers: {
      APPLICATION_ID: host.appAuth,
      Cookie: cookieHeader(mem.cookies, (k) => /vid|vs-refresh/i.test(k)),
      'Content-Length': '0',
    },
    body: host.tokenMethod === 'GET' ? undefined : '',
  });
  mem.cookies = parseCookies(res, mem.cookies);
  return status < 400;
}

async function pickInstallation(host) {
  const data = await graphql(host, {
    operationName: 'fetchAllInstallations',
    variables: { email: email() },
    query: Q_INSTALLATIONS,
  });
  const list = unwrapInstallations(data);
  if (!list.length) throw new Error('No installation found');
  const want = INSTALLATION_NAME.toLowerCase();
  const hit = list.find((i) => String(i.alias || '').toLowerCase() === want)
    || list.find((i) => String(i.alias || '').toLowerCase().includes(want))
    || list[0];
  mem.giid = hit.giid;
  return hit;
}

async function ensureSession() {
  if (!isConfigured()) return { ok: false, reason: 'not-configured' };
  const stored = loadPersisted();
  if (stored && stored.cookies) {
    mem.cookies = Object.assign({}, stored.cookies, mem.cookies);
    if (stored.giid && !mem.giid) mem.giid = stored.giid;
    if (stored.host && !mem.host) mem.host = stored.host;
  }
  const hasTrust = Object.keys(mem.cookies).some((k) => /vs-trust/i.test(k));
  const hasRefresh = Object.keys(mem.cookies).some((k) => /vid|vs-refresh/i.test(k));
  if (!hasTrust && !hasRefresh) return { ok: false, reason: 'needs-mfa' };

  try {
    await tryHosts(async (host) => {
      let ready = false;
      if (hasRefresh) {
        try {
          const refreshed = await refreshToken(host);
          if (refreshed) {
            try {
              if (!mem.giid) await pickInstallation(host);
              else {
                await graphql(host, {
                  operationName: 'fetchAllInstallations',
                  variables: { email: email() },
                  query: Q_INSTALLATIONS,
                });
              }
              ready = true;
            } catch { /* trust-cookie login next */ }
          }
        } catch { /* try trust login next */ }
      }
      if (!ready) {
        if (hasTrust) {
          const step = await loginStep(host, true);
          if (step.needsMfa) throw new Error('needs-mfa');
        }
        if (!mem.giid) await pickInstallation(host);
        else {
          // Confirm the session can read.
          await graphql(host, {
            operationName: 'fetchAllInstallations',
            variables: { email: email() },
            query: Q_INSTALLATIONS,
          });
        }
      }
      return true;
    });
    // A leftover vs-stepup from a completed web login is not a pending MFA.
    if (!mem.pendingMfa) {
      for (const k of Object.keys(mem.cookies || {})) {
        if (/stepup|step-up/i.test(k)) delete mem.cookies[k];
      }
    }
    savePersisted();
    return { ok: true };
  } catch (err) {
    const msg = String(err && err.message || err);
    if (/needs-mfa|stepUp|MFA/i.test(msg)) return { ok: false, reason: 'needs-mfa' };
    if (/401|403|Invalid|auth/i.test(msg)) return { ok: false, reason: 'needs-mfa' };
    logInfo('session check failed');
    return { ok: false, reason: 'error', error: 'Could not reach Verisure' };
  }
}

function restorePendingMfa() {
  if (mem.host && Object.keys(mem.cookies).length) return true;
  const stored = loadPersisted();
  if (!stored) return false;
  if (stored.cookies) mem.cookies = Object.assign({}, stored.cookies, mem.cookies);
  if (stored.host && !mem.host) mem.host = stored.host;
  if (stored.giid && !mem.giid) mem.giid = stored.giid;
  if (stored.pendingMfa) mem.pendingMfa = true;
  return !!(mem.host && Object.keys(mem.cookies).length);
}

async function startMfa() {
  if (!isConfigured()) throw Object.assign(new Error('Verisure is not configured'), { status: 503 });
  // Fresh login for a new code. Do not mix a previous jar into this step-up.
  mem.pendingMfa = false;
  mem.cookies = {};
  mem.host = null;
  let via = null;
  let already = false;
  await tryHosts(async (host) => {
    const step = await loginStep(host, false);
    if (!step.needsMfa) {
      // Already trusted or MFA is off; still try to finish session.
      await pickInstallation(host);
      mem.pendingMfa = false;
      savePersisted();
      already = true;
      return { already: true };
    }
    // The SMS is bound to this host's step-up cookie. Do not fail over after this.
    mem.host = host.origin;
    let sent = false;
    let lastMfaErr = '';
    for (const type of ['phone', 'email']) {
      try {
        const { res, text, status } = await httpOrFailover(host, `/auth/mfa?type=${type}`, {
          headers: {
            APPLICATION_ID: host.appAuth,
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
            Cookie: cookieHeader(mem.cookies),
          },
          body: '',
        });
        mem.cookies = parseCookies(res, mem.cookies);
        if (status < 400) { sent = true; via = type; break; }
        lastMfaErr = safeApiError(text, status, 'mfa-request');
        logInfo(lastMfaErr + ' type=' + type);
      } catch (err) {
        lastMfaErr = String(err && err.message || err);
        logInfo('mfa-request failed type=' + type + ' ' + lastMfaErr);
      }
    }
    if (!sent) {
      const err = new Error(lastMfaErr || 'Could not send the SMS code');
      err.noFailover = true;
      err.status = 502;
      throw err;
    }
    mem.pendingMfa = true;
    mem.host = host.origin;
    savePersisted();
    logInfo('mfa start host=' + host.origin + ' via=' + via + ' cookies=' + cookieNames(mem.cookies) + ' stepup=' + hasStepUp(mem.cookies));
    return { sent: true, via };
  });
  if (already) {
    return { ok: true, already: true, host: mem.host, message: 'Already signed in. No code needed.' };
  }
  return { ok: true, host: mem.host, via, message: 'A 6-character code was sent by SMS (or email). Call verify next.' };
}

async function verifyMfa(code) {
  if (!isConfigured()) throw Object.assign(new Error('Verisure is not configured'), { status: 503 });
  // Same format as python-verisure validate_mfa: JSON {"token": "<6 chars>"}.
  // Trim only; do not change case. The code is not logged.
  const token = String(code || '').trim();
  if (!/^[A-Za-z0-9]{6}$/.test(token)) throw Object.assign(new Error('The code must be 6 characters'), { status: 400 });

  restorePendingMfa();
  const host = hostFromOrigin(mem.host);
  if (!host || !Object.keys(mem.cookies).length) {
    throw Object.assign(new Error('No pending MFA login on this server. Call start first.'), { status: 409 });
  }
  // The SMS is bound to this host and cookie jar. Never fail over to m-api / automation.
  logInfo('mfa verify host=' + host.origin + ' cookies=' + cookieNames(mem.cookies) + ' stepup=' + hasStepUp(mem.cookies));

  const validated = await httpOrFailover(host, '/auth/mfa/validate', {
    headers: validateHeaders(host, mem.cookies),
    body: validateBody(token),
  });
  const { res, text, status, headers } = validated;
  mem.cookies = parseCookies(res, mem.cookies);
  if (status >= 400) {
    const detail = describeHttpError(text, status, 'mfa-validate', headers);
    logInfo(detail);
    throw Object.assign(new Error(detail), { status: 502 });
  }
  const used = validated.host || hostFromOrigin(mem.host) || host;
  mem.host = used.origin;

  // Official client then POSTs /auth/trust with JSON content-type and no body.
  const trust = await httpOrFailover(used, '/auth/trust', {
    headers: {
      APPLICATION_ID: used.appAuth,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Cookie: cookieHeader(mem.cookies),
    },
    body: undefined,
  });
  mem.cookies = parseCookies(trust.res, mem.cookies);
  if (trust.status >= 400) {
    const detail = describeHttpError(trust.text, trust.status, 'mfa-trust', trust.headers);
    logInfo(detail);
    throw Object.assign(new Error(detail), { status: 502 });
  }
  const sessionCookies = ['vid', 'vs-access', 'vs-refresh', 'vs-trust'];
  const have = sessionCookies.filter((k) => Object.keys(mem.cookies).some((n) => n.toLowerCase() === k));
  logInfo('mfa trust ok host=' + used.origin + ' sessionCookies=' + have.join(',') + ' all=' + cookieNames(mem.cookies));
  await pickInstallation(used);

  mem.pendingMfa = false;
  const payload = savePersisted();
  cache = null;
  const statusOut = await readStatus();
  cache = { at: Date.now(), data: statusOut };
  return {
    ok: true,
    installation: statusOut.installation || INSTALLATION_NAME,
    persist: {
      env: 'VERISURE_SESSION',
      note: 'Paste this session value into the Render env var VERISURE_SESSION so login survives deploys. Do not share it.',
      session: sessionForEnv(payload),
    },
  };
}

function normState(s) {
  return String(s || '').trim().toUpperCase();
}

function isOpen(state) {
  const s = normState(state);
  return s === 'OPEN' || s === 'OPENED';
}

function isLocked(state) {
  const s = normState(state);
  return s === 'LOCKED' || s === 'LOCK' || s === 'CLOSED_LOCKED';
}

function isOfflinePlug(plug) {
  const s = normState(plug.currentState);
  return !s || /OFFLINE|UNAVAILABLE|UNKNOWN|LOST|DISCONNECT/.test(s);
}

function isOnPlug(plug) {
  const s = normState(plug.currentState);
  return s === 'ON' || s === 'TRUE' || s === '1';
}

function noText() {
  return {
    alarmAway: 'Alarm på (borte)',
    alarmHome: 'Alarm på (hjemme)',
    alarmOff: 'Alarm av',
    doorLocked: 'Dør låst',
    doorUnlocked: 'Dør ulåst',
    windowOpen: 'vindu åpent',
    allClear: 'Alt klart',
    offline: 'Ingen kontakt',
    on: 'På',
    off: 'Av',
  };
}

function alarmLabelNo(statusType) {
  const t = noText();
  const s = normState(statusType);
  if (s === 'ARMED_AWAY' || s === 'ARMED') return { code: 'away', text: t.alarmAway };
  if (s === 'ARMED_HOME' || s === 'ARMED_NIGHT') return { code: 'home', text: t.alarmHome };
  if (s === 'DISARMED' || !s) return { code: 'off', text: t.alarmOff };
  return { code: 'other', text: 'Alarm ' + String(statusType || '').toLowerCase() };
}

function lockLabelNo(status) {
  const t = noText();
  return isLocked(status)
    ? { code: 'locked', text: t.doorLocked }
    : { code: 'unlocked', text: t.doorUnlocked };
}

function fold(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}

function areaOfClimate(c) {
  return (c.device && (c.device.area || (c.device.gui && c.device.gui.label))) || '';
}

function kindOfClimate(c) {
  const label = fold(c.device && c.device.gui && c.device.gui.label);
  if (/smoke/.test(label)) return 'smoke';
  if (/voice|homepad|humidity|climate/.test(label)) return 'central';
  return label || 'climate';
}

const PEOPLE = [
  { key: 'jamie', names: ['jamie'] },
  { key: 'sophia', names: ['sophia', 'sofie'] },
  { key: 'scott', names: ['scott'] },
  { key: 'nina', names: ['nina'] },
  { key: 'simon', names: ['simon'] },
];

function personKeysForArea(area) {
  const a = fold(area);
  const kids = PEOPLE.filter((p) => ['jamie', 'sophia', 'scott'].includes(p.key) && p.names.some((n) => a.includes(n)));
  if (kids.length) return kids.map((p) => p.key);
  const nina = /nina/.test(a);
  const simon = /simon/.test(a);
  if (nina && !simon) return ['nina'];
  if (simon && !nina) return ['simon'];
  if (nina && simon) return ['nina', 'simon'];
  if (/(soverom|foreldre|master|hovedsoverom|parents|hovedsov)/.test(a) && !kids.length) {
    return ['nina', 'simon'];
  }
  return [];
}

function contactPerson(area) {
  const a = fold(area);
  if (/hoveddor|hoveddoer|main door|entre|entrance/.test(a)) return null;
  if (/terrassedor|terrasse|balkong|patio/.test(a)) return null;
  for (const p of PEOPLE) {
    if (p.names.some((n) => a === n || a.startsWith(n + ' ') || a.includes(' ' + n))) return p.key;
  }
  return null;
}

function num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function osloHour(d = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  return Number((parts.find((p) => p.type === 'hour') || {}).value);
}

function buildPublic(raw, installationAlias) {
  const t = noText();
  const inst = raw || {};
  const alarm = alarmLabelNo(inst.armState && inst.armState.statusType);
  const locks = inst.smartLocks || [];
  const mainLock = locks.find((l) => /main door|hoveddor|hoveddoer|entre/i.test(fold((l.device && l.device.area) || ''))) || locks[0] || null;
  const lock = mainLock ? lockLabelNo(mainLock.lockStatus) : { code: 'unknown', text: 'Dør ukjent' };

  const contacts = (inst.doorWindows || []).map((d) => {
    const area = d.area || (d.device && d.device.area) || 'Ukjent';
    const open = isOpen(d.state) || normState(d.state) === 'OPEN';
    return {
      area,
      open,
      state: open ? 'open' : 'closed',
      person: contactPerson(area),
      text: open ? 'åpen' : 'lukket',
    };
  });

  const climates = (inst.climates || []).map((c) => {
    const area = areaOfClimate(c) || 'Ukjent';
    const temp = num(c.temperatureValue);
    const humidity = c.humidityEnabled === false ? null : num(c.humidityValue);
    return {
      area,
      kind: kindOfClimate(c),
      temp,
      humidity,
      people: personKeysForArea(area),
    };
  }).filter((c) => c.temp != null || c.humidity != null);

  const soverom = climates.find((c) => c.kind === 'central' && /soverom/.test(fold(c.area)))
    || climates.find((c) => /soverom/.test(fold(c.area)) && c.humidity != null)
    || climates.find((c) => c.kind === 'central')
    || climates.find((c) => c.humidity != null)
    || null;

  const plugs = (inst.smartplugs || []).map((p) => {
    const name = (p.device && (p.device.area || p.device.deviceLabel)) || 'Plugg';
    const offline = isOfflinePlug(p);
    const on = !offline && isOnPlug(p);
    return {
      name,
      on,
      offline,
      text: offline ? t.offline : (on ? t.on : t.off),
    };
  });

  const people = {};
  for (const c of contacts) {
    if (!c.person) continue;
    people[c.person] = people[c.person] || {};
    if (c.open) people[c.person].windowOpen = true;
  }
  for (const c of climates) {
    for (const key of c.people) {
      people[key] = people[key] || {};
      // Prefer a reading that matches the person name if several exist.
      if (people[key].temp == null || fold(c.area).includes(key)) {
        people[key].temp = c.temp;
        people[key].humidity = c.humidity;
        people[key].room = c.area;
      }
    }
  }

  const issues = [];
  if (lock.code !== 'locked') issues.push(lock.text);
  for (const c of contacts) {
    if (c.open) issues.push(`${c.area} ${c.text}`);
  }
  const hour = osloHour();
  const showEvening = hour >= 23 || hour < 5;

  return {
    configured: true,
    needsMfa: false,
    installation: installationAlias || INSTALLATION_NAME,
    alarm,
    lock,
    soverom: soverom ? { area: soverom.area, temp: soverom.temp, humidity: soverom.humidity } : null,
    rooms: climates.map((c) => ({ area: c.area, temp: c.temp, humidity: c.humidity, kind: c.kind })),
    contacts,
    plugs,
    people,
    evening: {
      show: showEvening,
      ok: issues.length === 0,
      text: issues.length === 0 ? t.allClear : issues.join('. '),
      issues,
    },
    fetchedAt: new Date().toISOString(),
  };
}

async function readInstallation(host) {
  if (!mem.giid) await pickInstallation(host);
  const vars = { giid: mem.giid };
  try {
    const data = await graphql(host, { operationName: 'HouseStatus', variables: vars, query: Q_STATUS });
    const inst = unwrapInstallation(data);
    if (inst && (inst.climates || inst.doorWindows || inst.armState || inst.smartplugs || inst.smartLocks)) return inst;
  } catch {
    logInfo('combined status query failed, trying split reads');
  }
  const parts = await Promise.all([
    graphql(host, { operationName: 'AlarmStatus', variables: vars, query: Q_ALARM }).catch(() => null),
    graphql(host, { operationName: 'Climate', variables: vars, query: Q_CLIMATE }).catch(() => null),
    graphql(host, { operationName: 'DoorWindow', variables: vars, query: Q_DOORS }).catch(() => null),
    graphql(host, { operationName: 'SmartLock', variables: vars, query: Q_LOCKS }).catch(() => null),
    graphql(host, { operationName: 'SmartPlug', variables: vars, query: Q_PLUGS }).catch(() => null),
  ]);
  const merged = {};
  for (const p of parts) Object.assign(merged, unwrapInstallation(p || {}));
  if (!Object.keys(merged).length) throw new Error('No status data');
  return merged;
}

async function readStatus() {
  const inst = await tryHosts((host) => readInstallation(host));
  return buildPublic(inst, INSTALLATION_NAME);
}

async function getStatus(force) {
  if (!isConfigured()) return { configured: false };
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.data;
  const sess = await ensureSession();
  if (!sess.ok) {
    if (sess.reason === 'needs-mfa') {
      return { configured: true, needsMfa: true };
    }
    return { configured: true, needsMfa: false, error: sess.error || 'Verisure er utilgjengelig' };
  }
  try {
    const data = await readStatus();
    cache = { at: Date.now(), data };
    return data;
  } catch (err) {
    logInfo('status read failed');
    if (cache && cache.data) return cache.data;
    return { configured: true, needsMfa: false, error: 'Verisure er utilgjengelig' };
  }
}

module.exports = {
  getStatus,
  startMfa,
  verifyMfa,
  isConfigured,
  adminOk,
  buildPublic,
  sessionForEnv,
  getLastHttpDebug,
  useHostsForTest,
  pageHeaders,
  validateHeaders,
  validateBody,
  http,
  httpOrFailover,
};
