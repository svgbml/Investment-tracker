// Tests voor de Worker: een D1-stand-in op SQLite in het geheugen en nep-antwoorden voor alle externe bronnen.
// Draaien: node worker/test/run.mjs   (Node 22.13 of nieuwer; zonder node:sqlite worden de tests overgeslagen)
import assert from 'node:assert/strict';

let DatabaseSync;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch (e) {
  console.log('node:sqlite ontbreekt in deze Node-versie (' + process.version + '); Worker-tests overgeslagen.');
  process.exit(0);
}
const WM = await import('../src/index.js');
const W = WM.default;

// ---------- D1-stand-in ----------
const MEASURE = { on: false };
function measureMeta(st, n) {
  if (!MEASURE.on) return {};
  let read = 0;
  try {
    const plan = st.db.prepare('EXPLAIN QUERY PLAN ' + st.sql).all(...st.args);
    for (const p of plan) {
      const m = /^(SCAN|SEARCH) (\w+)/.exec(p.detail || '');
      if (!m) continue;
      if (m[1] === 'SCAN') read += Number(st.db.prepare('SELECT COUNT(*) AS n FROM ' + m[2]).get().n) || 0;
      else read += Math.max(1, n);
    }
  } catch (e) { /* geen plan (bijvoorbeeld CREATE) */ }
  if (MEASURE.log) MEASURE.log.push([read, st.sql.replace(/\s+/g, ' ').slice(0, 90)]);
  return { rows_read: read, rows_written: /^\s*(INSERT|UPDATE|DELETE|REPLACE)/i.test(st.sql) ? n : 0 };
}
class Stmt {
  constructor(db, sql, args) { this.db = db; this.sql = sql; this.args = args || []; }
  bind(...a) { return new Stmt(this.db, this.sql, a.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v))); }
  async first(col) { const r = this.db.prepare(this.sql).get(...this.args); return r === undefined ? null : col ? r[col] : { ...r }; }
  async all() { const results = this.db.prepare(this.sql).all(...this.args).map((r) => ({ ...r })); return { success: true, results, meta: measureMeta(this, results.length) }; }
  async run() { const r = this.db.prepare(this.sql).run(...this.args); return { success: true, meta: Object.assign({ changes: Number(r.changes) }, measureMeta(this, Number(r.changes))) }; }
}
class D1 {
  constructor() { this.db = new DatabaseSync(':memory:'); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(list) { const out = []; for (const s of list) out.push(await s.run()); return out; }
  async exec(sql) { this.db.exec(sql); return { count: 1 }; }
}
const DB = new D1();
const kv = (k) => { const r = DB.db.prepare('SELECT value FROM kv WHERE key = ?').get(k); return r ? r.value : null; };
// Schrijft buiten de Worker om: daarom ook zijn geheugen van sessies en sleutels leegmaken
const setKv = (k, v) => { DB.db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(k, typeof v === 'string' ? v : JSON.stringify(v)); WM._test.kvMemoClear(); };

// ---------- Nep-fetch: per test een lijst [patroon, antwoord] ----------
let routes = [], calls = [];
const reply = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
globalThis.fetch = async (url, init) => {
  const u = String(url instanceof Request ? url.url : url);
  calls.push({ url: u, init });
  for (const [re, fn] of routes) if (re.test(u)) return typeof fn === 'function' ? fn(u, init) : fn.clone();
  return reply({ error: 'geen nep-antwoord voor ' + u }, 599);
};

const TOKEN = 'test-web-token-1234567890';
const env = {
  DB, WEB_TOKEN: TOKEN, T212_KEY: 'k-1234567890', T212_SECRET: 's-1234567890', T212_BASE: 'https://t212.test',
  ALLOWED_ORIGIN: 'https://site.test',
};
const req = (path, opts = {}) => W.fetch(new Request('https://worker.test' + path, Object.assign({
  headers: Object.assign({ Authorization: 'Bearer ' + TOKEN, Origin: 'https://site.test', 'Content-Type': 'application/json' }, opts.headers || {}),
}, opts.method ? { method: opts.method } : {}, opts.body ? { body: JSON.stringify(opts.body) } : {})), opts.env || env);
const jsonOf = async (r) => JSON.parse(await r.text());

// Een cron-ronde draaien en wachten tot alles wat de Worker via waitUntil op de achtergrond doet klaar is
// (een vaste pauze is op een tragere buildmachine, zoals die van Cloudflare, te kort).
async function cronRun(event, e = env) {
  const pending = [];
  await W.scheduled(event, e, { waitUntil: (x) => { pending.push(x); } });
  while (pending.length) await Promise.allSettled(pending.splice(0));
}

let failed = 0, passed = 0;
async function test(name, fn) {
  routes = []; calls = []; WM._test.kvMemoClear();
  try { await fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { failed++; console.log('  FOUT ' + name + '\n       ' + (e && e.stack || e).toString().split('\n').slice(0, 4).join('\n       ')); }
}

// Basis: posities en een paar dagen geschiedenis
const T212_POS = [
  { instrument: { ticker: 'AAPL_US_EQ', name: 'Apple', currency: 'USD', isin: 'US0378331005' }, quantity: 2, currentPrice: 230, averagePricePaid: 200, createdAt: '2026-01-02T10:00:00Z', walletImpact: { currentValue: 400, unrealizedProfitLoss: 50, totalCost: 350, fxImpact: -3 } },
  { instrument: { ticker: 'VUAGl_EQ', name: 'Vanguard S&P 500 UCITS ETF (Acc)', currency: 'GBX', isin: 'IE00BFMXXD54' }, quantity: 5, currentPrice: 9000, averagePricePaid: 8500, createdAt: '2026-01-02T10:00:00Z', walletImpact: { currentValue: 520, unrealizedProfitLoss: 20, totalCost: 500, fxImpact: 1 } },
];
const t212Routes = () => [
  [/t212\.test\/api\/v0\/equity\/positions/, reply(T212_POS)],
  [/t212\.test\/api\/v0\/equity\/account\/summary/, reply({ currency: 'EUR', cash: { availableToTrade: 80, inPies: 0, reservedForOrders: 0 } })],
  [/t212\.test\/api\/v0\/equity\/history\/transactions/, reply({ items: [{ type: 'DEPOSIT', amount: 900 }], nextPagePath: null })],
  [/t212\.test\/api\/v0\/equity\/history\/orders/, reply({ items: [], nextPagePath: null })],
  [/t212\.test\/api\/v0\/equity\/history\/dividends/, reply({ items: [], nextPagePath: null })],
];

console.log('Worker-tests');

await test('meting via /api/run en gegevens in twee delen met ETag', async () => {
  routes = t212Routes();
  const r = await req('/api/run', { method: 'POST' });
  assert.equal(r.status, 200, await r.clone().text());
  const core = await req('/api/data?part=core');
  assert.equal(core.status, 200);
  const tag = core.headers.get('ETag');
  assert.ok(tag, 'ETag ontbreekt');
  const c = await jsonOf(core);
  assert.equal(c.part, 'core');
  assert.equal(c.cashNow && c.cashNow.cash, 80, 'vrij saldo bij elke meting');
  assert.ok(Array.isArray(c.cashNow.hist) && c.cashNow.hist.length >= 1 && c.cashNow.hist[c.cashNow.hist.length - 1][1] === 80, 'verloop van het vrije saldo: ' + JSON.stringify(c.cashNow.hist));
  assert.ok(c.positions.length === 2 && !('market' in c));
  const again = await req('/api/data?part=core', { headers: { 'If-None-Match': tag } });
  assert.equal(again.status, 304);
  const extra = await jsonOf(await req('/api/data?part=extra'));
  assert.equal(extra.part, 'extra');
  const full = await jsonOf(await req('/api/data'));
  assert.ok(full.positions && 'research' in full, 'zonder part beide delen samen');
  const cors = (await req('/api/data?part=core')).headers.get('Access-Control-Expose-Headers');
  assert.match(cors, /ETag/);
});

await test('zonder toegangscode geen gegevens; token in de kop werkt', async () => {
  const r = await W.fetch(new Request('https://worker.test/api/data?part=core'), env);
  assert.equal(r.status, 401);
});

await test('inloggen met de Trading 212-sleutel, met limiet per verbinding', async () => {
  const login = (key, ip) => W.fetch(new Request('https://worker.test/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip }, body: JSON.stringify({ key, secret: env.T212_SECRET }) }), env);
  let r = await login(env.T212_KEY, '1.1.1.1');
  assert.equal(r.status, 200);
  const tok = (await jsonOf(r)).token;
  assert.ok(tok && tok !== TOKEN, 'een eigen code, nooit de toegangscode zelf');
  for (let i = 0; i < 10; i++) await login('fout-1234567890', '2.2.2.2');
  assert.equal((await login(env.T212_KEY, '2.2.2.2')).status, 429, 'dit adres is geblokkeerd');
  assert.equal((await login(env.T212_KEY, '3.3.3.3')).status, 200, 'een ander adres niet');
});

await test('instellingen: meldingsregels, notities en rekeningen', async () => {
  const r = await jsonOf(await req('/api/settings', { method: 'POST', body: { alerts: { move: 4, earnings: true, insider: false, drift: 6 }, mailAmounts: false, notes: { 'AAPL|1767348000000': 'Waarom' }, accounts: [{ name: 'Broker', cash: 10, holdings: [{ name: 'X', value: 5 }] }] } }));
  assert.deepEqual(r.settings.alerts, { move: 4, earnings: true, insider: false, drift: 6, quietFrom: 0, quietTo: 0, digest: false, digestHour: 18, ratings: true, news: 'all', ma: 200, maWatch: true, breakeven: true,
    dip: 15, top: true, rsi: false, trail: 0, gain: 0, conc: 0, cashIdle: 0, pieDrift: 5, pieBuy: true, pieSrc: true, pfDip: 10, divChange: true, corp: true, ath: true, week: false, rek: 25 });
  assert.equal(r.settings.mailAmounts, false);
  assert.equal(r.settings.accounts[0].holdings[0].value, 5);
});

await test('deel-link: alleen lezen, geschaalde bedragen, zonder notities', async () => {
  const on = await jsonOf(await req('/api/share', { method: 'POST', body: { action: 'on', amounts: false } }));
  assert.ok(on.token && on.on);
  const pub = await W.fetch(new Request('https://worker.test/share/' + on.token, { headers: { Origin: 'https://site.test' } }), env);
  assert.equal(pub.status, 200);
  const d = await jsonOf(pub);
  assert.equal(d.shared.amounts, false);
  assert.ok(!d.settings.notes && !d.settings.accounts, 'geen notities of rekeningen');
  const tot = d.positions.reduce((s, p) => s + p.value, 0);
  assert.ok(Math.abs(tot - 920 * 10000 / (d.weeks.length ? d.weeks[d.weeks.length - 1].accountValue : 920)) < 1 || tot > 0, 'bedragen geschaald');
  assert.notEqual(Math.round(tot), 920, 'echte bedragen zijn niet te zien');
  assert.equal((await W.fetch(new Request('https://worker.test/share/' + 'x'.repeat(32)), env)).status, 404);
  await req('/api/share', { method: 'POST', body: { action: 'off' } });
  assert.equal((await W.fetch(new Request('https://worker.test/share/' + on.token), env)).status, 404, 'uitgezet');
});

await test('CSV-import: orders zonder dubbelen, dividend met bronbelasting', async () => {
  DB.db.exec('CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, ts INTEGER, ticker TEXT, name TEXT, side TEXT, qty REAL, price REAL, currency TEXT, fx_rate REAL, net REAL, realised REAL, fee_fx REAL, fee_other REAL, kind TEXT)');
  DB.db.prepare('INSERT OR REPLACE INTO orders (id, ts, ticker, name, side, qty, price, currency, fx_rate, net, realised, fee_fx, fee_other, kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('api1', 1767348000000, 'AAPL', 'Apple', 'BUY', 1, 200, 'USD', 1.1, 181.8, 0, 0.27, 0, 'TRADE');
  setKv('events', { received: [{ ticker: 'AAPL', date: '2026-02-14', amount: 0.35, perShare: 0.25, qty: 2 }], earnings: [], dividends: [], lastEarnings: [] });
  const r = await jsonOf(await req('/api/import-csv', { method: 'POST', body: {
    orders: [{ id: 'EOF1', ts: 1767348060000, tk: 'AAPL', side: 'BUY', qty: 1, price: 200, cur: 'USD', net: 181.8 },
      { id: 'EOF2', ts: 1767000000000, tk: 'MSFT', side: 'BUY', qty: 0.5, price: 400, cur: 'USD', net: 182, feeFx: 0.27 }],
    dividends: [{ tk: 'AAPL', date: '2026-02-14', amount: 0.35, wht: 0.08, whtCur: 'USD' }, { tk: 'KO', date: '2025-12-01', amount: 0.4, wht: 0.07 }],
  } }));
  assert.equal(r.orders, 1, 'de AAPL-order bestond al via de API');
  assert.equal(r.skipped, 1);
  assert.equal(r.dividends, 2);
  const ev = JSON.parse(kv('events'));
  const a = ev.received.find((d) => d.ticker === 'AAPL');
  assert.equal(a.wht, 0.08);
  assert.ok(ev.received.some((d) => d.ticker === 'KO' && d.src === 'csv'));
});

await test('wisselkoersen: Frankfurter stuk, dan de ECB', async () => {
  routes = [
    [/frankfurter/, reply('kapot', 500)],
    [/data-api\.ecb\.europa\.eu\/service\/data\/EXR/, reply('KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE\nEXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-11-13,1.0812\nEXR.D.GBP.EUR.SP00.A,D,GBP,EUR,SP00,A,2026-11-13,0.8401\nEXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-11-12,1.0790\n')],
    [/data-api\.ecb\.europa\.eu\/service\/data\/HICP/, reply('', 503)],
    [/eurostat/, reply({ dimension: { time: { category: { index: { '2026-08': 0, '2026-09': 1 } } } }, value: { 0: 129.1, 1: 129.6 } })],
    [/fred|stlouisfed/, reply('', 403)],
  ];
  setKv('mkt_queue', '[]');
  await req('/api/market?plan=1', { method: 'POST' });
  const fx = JSON.parse(kv('fx'));
  assert.match(fx.source, /ECB Data Portal/);
  assert.deepEqual(fx.rates.USD[0], ['2026-11-12', 1.079]);
  const h = JSON.parse(kv('hicp'));
  assert.match(h.source, /Eurostat/);
  assert.equal(h.series.NL[1][1], 129.6);
  const health = JSON.parse(kv('src_health'));
  assert.equal(health.frankfurter.backup, 'ECB Data Portal');
  const f = await jsonOf(await req('/api/features'));
  assert.ok(f.features.health.frankfurter, 'status zichtbaar voor de site');
});

await test('voorwaardelijk ophalen: HICP en fondslijst met 304 houden de vorige stand en schrijven niets', async () => {
  // Eerste keer: de ECB stuurt Last-Modified mee, die gaat met de reeks mee in kv
  const csv = ['KEY,FREQ,TIME_PERIOD,OBS_VALUE', 'HICP,M,2026-09,130.1', 'HICP,M,2026-10,130.4', ''].join('\n');
  routes = [[/data-api\.ecb\.europa\.eu\/service\/data\/HICP/, () => reply(csv, 200, { 'Last-Modified': 'Mon, 16 Nov 2026 10:00:00 GMT' })]];
  setKv('mkt_queue', ['hicp']);
  await req('/api/market', { method: 'POST' });
  const h1 = JSON.parse(kv('hicp'));
  assert.equal(h1.series.NL[1][1], 130.4);
  assert.equal(h1.cond.NL.lm, 'Mon, 16 Nov 2026 10:00:00 GMT');
  // Tweede keer: If-Modified-Since mee, de ECB zegt 304; de rij blijft letterlijk dezelfde
  routes = [[/data-api\.ecb\.europa\.eu\/service\/data\/HICP/, () => new Response(null, { status: 304 })]];
  setKv('mkt_queue', ['hicp']);
  calls = [];
  await req('/api/market', { method: 'POST' });
  const asked = calls.filter((c) => /HICP/.test(c.url));
  assert.equal(asked.length, 2, asked.map((c) => c.url).join(' '));
  assert.ok(asked.every((c) => c.init.headers['If-Modified-Since'] === 'Mon, 16 Nov 2026 10:00:00 GMT'));
  assert.equal(kv('hicp'), JSON.stringify(h1), 'niets opnieuw geschreven');
  // Fondslijst van iShares: met ETag, de tweede keer 304
  const hold = ['Fund Holdings as of,"Nov 20, 2026"', '', 'Ticker,Name,Sector,Asset Class,Weight (%)', 'AAPL,APPLE INC,Information Technology,Equity,7.01', 'MSFT,MICROSOFT CORP,Information Technology,Equity,6.50', ''].join('\n');
  routes = [[/ishares\.com/, () => reply(hold, 200, { ETag: '"v1"' })]];
  await req('/api/etf', { method: 'POST' });
  const e1 = kv('etf_SP500');
  assert.ok(e1 && JSON.parse(e1).cond.etag === '"v1"', String(e1).slice(0, 200));
  routes = [[/ishares\.com/, (u, init) => init.headers['If-None-Match'] === '"v1"' ? new Response(null, { status: 304 }) : reply('', 500)]];
  const r = await jsonOf(await req('/api/etf', { method: 'POST' }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(kv('etf_SP500'), e1);
});

await test('sessies en sleutels: binnen 30 seconden niet opnieuw uit D1', async () => {
  WM._test.QUOTES.t = Date.now(); WM._test.QUOTES.out = { at: 1, positions: [], total: 0 };
  routes = [];
  MEASURE.on = true; MEASURE.log = [];
  await req('/api/quotes'); await req('/api/quotes'); await req('/api/quotes');
  const reads = MEASURE.log.filter(([, sql]) => /FROM kv WHERE key = \?/.test(sql)).length;
  MEASURE.on = false; MEASURE.log = null;
  assert.ok(reads <= 1, 'kv-rijen gelezen voor 3 verzoeken: ' + reads);
  WM._test.QUOTES.t = 0; WM._test.QUOTES.out = null;
});

await test('profielen: FMP aan zijn limiet, dan Finnhub', async () => {
  const e2 = Object.assign({}, env, { FMP_KEY: 'fmp', FINNHUB_KEY: 'fh' });
  setKv('src_health', {});
  setKv('mkt_queue', ['profile:AAPL', 'profile:MSFT']);
  setKv('market_schema', '');
  routes = [
    [/financialmodelingprep/, reply({ 'Error Message': 'Limit Reach' }, 429)],
    [/finnhub\.io\/api\/v1\/stock\/profile2/, (u) => reply({ name: u.includes('AAPL') ? 'Apple Inc' : 'Microsoft', currency: 'USD', finnhubIndustry: 'Technology', marketCapitalization: 3500000, exchange: 'NASDAQ' })],
    [/finnhub\.io\/api\/v1\/quote/, reply({ c: 231.5, dp: 1.2 })],
    [/finnhub\.io\/api\/v1\/stock\/metric/, reply({ metric: { beta: 1.21, '52WeekHigh': 260, '52WeekLow': 165 } })],
  ];
  const r = await req('/api/market', { method: 'POST', env: e2 });
  assert.equal(r.status, 200, await r.clone().text());
  const p = JSON.parse(DB.db.prepare('SELECT data FROM ext_profile WHERE symbol = ?').get('AAPL').data);
  assert.equal(p.source, 'Finnhub');
  assert.equal(p.sector, 'Technology');
  assert.equal(p.range, '165-260');
  assert.ok(DB.db.prepare('SELECT data FROM ext_profile WHERE symbol = ?').get('MSFT'), 'ook de volgende via Finnhub');
  assert.equal(calls.filter((c) => /financialmodelingprep/.test(c.url)).length, 1, 'na de limiet niet opnieuw bij FMP');
  assert.equal(JSON.parse(kv('src_health')).fmp.backup, 'Finnhub');
});

// ---------- Meldingen: versleuteling controleren door als ontvanger te ontsleutelen ----------
const sub = { kp: await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']), auth: crypto.getRandomValues(new Uint8Array(16)) };
const b64u = (b) => Buffer.from(b).toString('base64url');
const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', sub.kp.publicKey));
async function hmac(key, data) { const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return new Uint8Array(await crypto.subtle.sign('HMAC', k, data)); }
const cat = (...a) => Buffer.concat(a.map((x) => Buffer.from(x)));
async function decryptPush(body) {
  const b = new Uint8Array(body);
  const salt = b.slice(0, 16), idlen = b[20], asPub = b.slice(21, 21 + idlen), ct = b.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, sub.kp.privateKey, 256));
  const te = new TextEncoder();
  const ikm = (await hmac(await hmac(sub.auth, shared), cat(te.encode('WebPush: info\0'), pubRaw, asPub, [1]))).slice(0, 32);
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(te.encode('Content-Encoding: aes128gcm\0'), [1]))).slice(0, 16);
  const nonce = (await hmac(prk, cat(te.encode('Content-Encoding: nonce\0'), [1]))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ct));
  assert.equal(pt[pt.length - 1], 2, 'laatste record');
  return JSON.parse(new TextDecoder().decode(pt.slice(0, -1)));
}

await test('meldingen: aanmelden, testmelding versleuteld en ondertekend', async () => {
  const k = await jsonOf(await req('/api/push/key'));
  assert.equal(Buffer.from(k.key, 'base64url').length, 65);
  const s = await jsonOf(await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/abc', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } }));
  assert.equal(s.devices, 1);
  let got = null;
  routes = [[/push\.test/, (u, init) => { got = init; return reply('', 201); }]];
  const t = await jsonOf(await req('/api/push/test', { method: 'POST' }));
  assert.equal(t.sent, 1);
  assert.equal(got.headers['Content-Encoding'], 'aes128gcm');
  assert.match(got.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
  const jwt = got.headers.Authorization.slice(8).split(',')[0].split('.');
  const pub = await crypto.subtle.importKey('raw', Buffer.from(k.key, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, Buffer.from(jwt[2], 'base64url'), new TextEncoder().encode(jwt[0] + '.' + jwt[1])), 'handtekening klopt');
  assert.equal(JSON.parse(Buffer.from(jwt[1], 'base64url')).aud, 'https://push.test');
  const msg = await decryptPush(got.body);
  assert.equal(msg.title, 'Testmelding');
  routes = [[/push\.test/, reply('', 410)]];
  await req('/api/push/test', { method: 'POST' });
  assert.equal((await jsonOf(await req('/api/push/key'))).devices, 0, 'verlopen abonnement opgeruimd');
});

await test('melding bij een grote koersbeweging, één keer per dag', async () => {
  await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/abc', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } });
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5 } } });
  // Gisteren sloot AAPL op 360, nu 400: +11%
  const now = new Date('2026-11-17T14:00:00Z');
  const y = '2026-11-16';
  DB.db.prepare("INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(y, 'AAPL', 'Apple', 360, 360, 355, 362, 359, 7, 0.02, 80, 200);
  DB.db.prepare("INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(y, 'VUAG', 'Vanguard', 518, 518, 515, 520, 517, 5, 0.01, 80, 9000);
  const pushes = [];
  routes = t212Routes().concat([[/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]]);
  await cronRun({ cron: '*/10 * * * *', scheduledTime: now.getTime() });
  await new Promise((r) => setTimeout(r, 50));
  await cronRun({ cron: '*/10 * * * *', scheduledTime: now.getTime() + 600000 });
  await new Promise((r) => setTimeout(r, 50));
  const aapl = pushes.filter((p) => /AAPL/.test(p.title));
  assert.equal(aapl.length, 1, 'één melding voor AAPL: ' + JSON.stringify(pushes));
  assert.match(aapl[0].title, /\+11,1%/);
  assert.ok(!pushes.some((p) => /VUAG/.test(p.title)), 'VUAG bewoog minder dan 5%');
});

await test('bijkopen is geen koersbeweging: geen melding, en het aantal stuks gaat mee naar de site', async () => {
  await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/abc', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } });
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5 } } });
  // Gisteravond: 1,8 AAPL voor € 360 (€ 200 per stuk). Vandaag 2 stuks voor € 400: bijgekocht, de koers is gelijk
  const now = new Date('2026-11-18T14:00:00Z');
  DB.db.prepare("INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run('2026-11-17', 'AAPL', 'Apple', 360, 360, 355, 362, 359, 7, 0.02, 80, 200);
  DB.db.prepare("INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run('2026-11-17', 'VUAG', 'Vanguard', 518, 518, 515, 520, 517, 5, 0.01, 80, 9000);
  const yTs = Date.parse('2026-11-17T20:00:00Z');
  const ins = DB.db.prepare('INSERT OR REPLACE INTO intraday (ts, ticker, name, value, unrealized, price, qty) VALUES (?,?,?,?,?,?,?)');
  ins.run(yTs, 'AAPL', 'Apple', 360, 0, 230, 1.8);
  ins.run(yTs, 'VUAG', 'Vanguard', 518, 0, 9000, 5);
  ins.run(yTs, 'TOTAAL', 'Totaal', 878, 0, null, null);
  const pushes = [];
  routes = t212Routes().concat([[/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]]);
  await cronRun({ cron: '*/10 * * * *', scheduledTime: now.getTime() });
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!pushes.some((p) => /AAPL/.test(p.title)), 'bijkopen gaf toch een melding: ' + JSON.stringify(pushes));
  assert.ok(!pushes.some((p) => /portefeuille/i.test(p.title)), 'ook het totaal telt de aankoop niet: ' + JSON.stringify(pushes));
  // De site krijgt per meting het aantal stuks (volledig en als aanvulling)
  // Deze meting ligt vóór een latere meting van een eerdere test; in het echt kan dat niet, dus de bewaarde
  // volledige reeksen hier vergeten (zoals op een nieuw apparaat na een nieuwe meting)
  setKv('data_etags', Object.assign(JSON.parse(kv('data_etags') || '{}'), { seriesStamp: '' }));
  const s = await jsonOf(await req('/api/data?part=series'));
  assert.deepEqual(s.intraday.columns, ['time', 'ticker', 'value', 'qty']);
  const row = s.intraday.rows.find((r) => r[1] === 'AAPL' && r[0].startsWith('2026-11-18'));
  assert.ok(row && row[3] === 2, 'aantal stuks in de meting: ' + JSON.stringify(row));
  const d = await jsonOf(await req('/api/data?part=series&since=' + (now.getTime() - 60000)));
  assert.ok(d.delta && d.intraday.rows.some((r) => r[1] === 'AAPL' && r[3] === 2), 'ook in de aanvulling');
});

await test('weekmail staat standaard uit; test via Resend; bij een fout als melding', async () => {
  const e2 = Object.assign({}, env, { RESEND_KEY: 're_test', MAIL_TO: 'iemand@example.com' });
  DB.db.prepare("INSERT OR REPLACE INTO weeks (date, account_value, net_deposits, cash, cost_basis, source) VALUES (?,?,?,?,?,?)").run('2026-11-07', 900, 850, 50, 800, 'API');
  DB.db.prepare("INSERT OR REPLACE INTO weeks (date, account_value, net_deposits, cash, cost_basis, source) VALUES (?,?,?,?,?,?)").run('2026-11-14', 1000, 900, 80, 850, 'API');
  const f = await jsonOf(await req('/api/features', { env: e2 }));
  assert.equal(f.features.flags.weeklyMail, false, 'standaard uit');
  let sent = null;
  routes = [[/api\.resend\.com/, (u, init) => { sent = JSON.parse(init.body); return reply({ id: 'x' }); }]];
  const r = await jsonOf(await req('/api/mail/test', { method: 'POST', env: e2 }));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(sent.to, ['iemand@example.com']);
  assert.match(sent.subject, /Weekoverzicht 2026-11-14: \+5,6%/);
  const pushes = [];
  routes = [[/api\.resend\.com/, reply({ message: 'kapot' }, 500)], [/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]];
  const bad = await req('/api/mail/test', { method: 'POST', env: e2 });
  assert.equal(bad.status, 500);
  assert.equal(pushes.length, 1, 'reserve: als melding');
  assert.match(pushes[0].title, /Weekoverzicht/);
});

await test('dagelijkse opruiming: uurregels ouder dan 60 dagen weg, recente blijven', async () => {
  const old = Date.now() - 61 * 864e5, recent = Date.now() - 40 * 864e5;
  const ins = DB.db.prepare('INSERT OR REPLACE INTO hours (hour, ticker, name, open, close, low, high, avg, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?)');
  ins.run(old, 'AAPL', 'Apple', 1, 1, 1, 1, 1, 6, 1);
  ins.run(recent, 'AAPL', 'Apple', 1, 1, 1, 1, 1, 6, 1);
  setKv('cleanup_day', '');
  routes = t212Routes();
  await cronRun({ cron: '17 5 * * *', scheduledTime: Date.now() });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(DB.db.prepare('SELECT COUNT(*) AS n FROM hours WHERE hour = ?').get(old).n, 0);
  assert.equal(DB.db.prepare('SELECT COUNT(*) AS n FROM hours WHERE hour = ?').get(recent).n, 1, '40 dagen oud blijft staan');
  DB.db.prepare('DELETE FROM hours WHERE hour = ?').run(recent);
});

await test('reeksen los: core zonder reeksen, oude core met reeksen, alleen nieuwe regels', async () => {
  routes = t212Routes();
  await req('/api/run', { method: 'POST' });
  const split = await jsonOf(await req('/api/data?part=core&split=1'));
  assert.ok(!('intraday' in split) && split.positions, 'core zonder reeksen');
  const legacy = await jsonOf(await req('/api/data?part=core'));
  assert.equal(legacy.part, 'core');
  assert.ok(legacy.intraday && legacy.intraday.rows.length, 'oude site krijgt reeksen mee');
  const ser = await req('/api/data?part=series');
  const s = await jsonOf(ser.clone());
  assert.ok(s.seriesTs > 0 && s.intraday.rows.length);
  assert.equal((await req('/api/data?part=series', { headers: { 'If-None-Match': ser.headers.get('ETag') } })).status, 304);
  const d0 = await jsonOf(await req('/api/data?part=series&since=' + s.seriesTs));
  assert.ok(d0.delta && d0.intraday.rows.length === 0, 'niets nieuws');
  const d1 = await jsonOf(await req('/api/data?part=series&since=' + (s.seriesTs - 1)));
  assert.ok(d1.intraday.rows.length >= 3, 'de laatste meting (3 regels)');
});

await test('status', async () => {
  const st = (await jsonOf(await req('/api/status'))).status;
  assert.ok(st.lastMeasurement && st.rows.intraday > 0 && 'tickFails' in st && st.keys.T212_KEY === true);
  assert.ok(!JSON.stringify(st).includes(env.T212_KEY), 'geen sleutels in de status');
});

await test('reservekopie en terugzetten, zonder sleutels', async () => {
  await req('/api/keys', { method: 'POST', body: { name: 'FINNHUB_KEY', value: 'geheim-finnhub-123' } });
  const man = await jsonOf(await req('/api/backup'));
  assert.equal(man.format, 'investeringstracker-backup');
  assert.ok(man.tables.weeks >= 2);
  const parts = {};
  for (const t of Object.keys(man.tables)) parts[t] = (await jsonOf(await req('/api/backup?table=' + t))).rows;
  const all = JSON.stringify(parts);
  assert.ok(!all.includes('geheim-finnhub-123') && !all.includes('vapid') && !all.includes(TOKEN), 'geen sleutels of codes in de kopie');
  assert.ok(parts.kv.some((r) => r[0] === 'settings'));
  DB.db.prepare('DELETE FROM weeks').run();
  const r = await jsonOf(await req('/api/restore', { method: 'POST', body: { table: 'weeks', rows: parts.weeks, done: true } }));
  assert.equal(r.restored, parts.weeks.length);
  assert.equal(DB.db.prepare('SELECT COUNT(*) AS n FROM weeks').get().n, parts.weeks.length);
  const bad = await jsonOf(await req('/api/restore', { method: 'POST', body: { table: 'kv', rows: [['keys', '{"T212_KEY":"x"}'], ['settings', '{}']] } }));
  assert.equal(bad.skipped, 1, 'sleutels terugzetten mag niet');
});

await test('waakhond: melding na drie mislukte metingen tijdens de meettijden', async () => {
  const pushes = [];
  routes = [[/t212\.test/, reply({ code: 'x' }, 401)], [/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]];
  const at = new Date('2026-11-18T10:00:00Z').getTime();
  for (let i = 0; i < 3; i++) { await cronRun({ cron: '*/10 * * * *', scheduledTime: at + i * 600000 }); await new Promise((r) => setTimeout(r, 30)); }
  assert.equal(pushes.length, 1, JSON.stringify(pushes));
  assert.match(pushes[0].body, /Trading 212-sleutel/);
  routes = t212Routes();
  await cronRun({ cron: '*/10 * * * *', scheduledTime: at + 4 * 600000 });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(kv('tick_fail'), '0', 'weer goed');
});

await test('koersalarm gaat af en zet zichzelf uit', async () => {
  await req('/api/settings', { method: 'POST', body: { priceAlerts: [{ sym: 'AAPL', op: 'above', price: 220, on: true }, { sym: 'AAPL', op: 'below', price: 100, on: true }] } });
  const pushes = [];
  routes = t212Routes().concat([[/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]]);
  await cronRun({ cron: '*/10 * * * *', scheduledTime: new Date('2026-11-19T10:00:00Z').getTime() });
  await new Promise((r) => setTimeout(r, 30));
  const pa = pushes.filter((p) => /boven 220/.test(p.title));
  assert.equal(pa.length, 1, JSON.stringify(pushes));
  const s = JSON.parse(kv('settings'));
  assert.equal(s.priceAlerts.find((a) => a.op === 'above').on, false);
  assert.equal(s.priceAlerts.find((a) => a.op === 'below').on, true);
});

await test('zoeken: bedrijvenlijst van de SEC en Finnhub', async () => {
  const e2 = Object.assign({}, env, { SEC_CONTACT: 'iemand@example.com', FINNHUB_KEY: 'fh' });
  setKv('src_health', {});
  setKv('companies_meta', '');
  setKv('mkt_queue', ['companies']);
  routes = [[/sec\.gov\/files\/company_tickers/, (u, init) => { assert.match(init.headers['User-Agent'], /iemand@example\.com/); return reply({ 0: { cik_str: 1, ticker: 'NOC', title: 'NORTHROP GRUMMAN CORP' }, 1: { cik_str: 2, ticker: 'NVDA', title: 'NVIDIA CORP' }, 2: { cik_str: 3, ticker: 'BRK-B', title: 'BERKSHIRE HATHAWAY INC' } }); }],
    [/finnhub\.io\/api\/v1\/search/, reply({ result: [{ symbol: 'ASML.AS', displaySymbol: 'ASML.AS', description: 'ASML HOLDING NV', type: 'Common Stock' }, { symbol: 'XYZ', description: 'warrant', type: 'Warrant' }] })]];
  await req('/api/market', { method: 'POST', env: e2 });
  assert.equal(JSON.parse(kv('companies_meta')).n, 3);
  const r1 = (await jsonOf(await req('/api/search?q=northrop', { env: e2 }))).results;
  assert.equal(r1[0].sym, 'NOC');
  const r2 = (await jsonOf(await req('/api/search?q=BRK', { env: e2 }))).results;
  assert.ok(r2.some((x) => x.sym === 'BRK.B'));
  const r3 = (await jsonOf(await req('/api/search?q=asml', { env: e2 }))).results;
  assert.ok(r3.some((x) => x.sym === 'ASML.AS') && !r3.some((x) => x.sym === 'XYZ'), JSON.stringify(r3));
});

await test('zoeken: vaste Europese lijst, ook zonder Finnhub en SEC', async () => {
  routes = [];
  const r1 = (await jsonOf(await req('/api/search?q=heineken'))).results;
  assert.ok(r1.some((x) => x.sym === 'HEIA.AS' && x.exchange === 'Amsterdam'), JSON.stringify(r1));
  const r2 = (await jsonOf(await req('/api/search?q=NOVO'))).results;
  assert.ok(r2.some((x) => x.sym === 'NOVO-B.CO'), JSON.stringify(r2));
  const r3 = (await jsonOf(await req('/api/search?q=AD'))).results;
  assert.ok(r3.some((x) => x.sym === 'AD.AS'), JSON.stringify(r3));
});

await test('zoeken: ruime vaste lijst buiten de VS (Toronto, Tokio, Londen)', async () => {
  routes = [];
  const r1 = (await jsonOf(await req('/api/search?q=shopify'))).results;
  assert.ok(r1.some((x) => x.sym === 'SHOP.TO' && x.exchange === 'Toronto'), JSON.stringify(r1));
  const r2 = (await jsonOf(await req('/api/search?q=nintendo'))).results;
  assert.ok(r2.some((x) => x.sym === '7974.T'), JSON.stringify(r2));
  const r3 = (await jsonOf(await req('/api/search?q=greggs'))).results;
  assert.ok(r3.some((x) => x.sym === 'GRG.L'), JSON.stringify(r3));
  const { EXTRA_COMPANIES } = await import('../src/bedrijven.js');
  assert.ok(EXTRA_COMPANIES.length > 1000, 'ruim duizend bedrijven');
  const syms = EXTRA_COMPANIES.map((x) => x[0]);
  assert.equal(new Set(syms).size, syms.length, 'geen symbool dubbel');
  assert.ok(syms.every((x) => /^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(x)), 'elk symbool past op de volglijst');
});

await test('zoeken: alles wat Trading 212 aanbiedt, ook zonder handelsfunctie, in stukken bewaard', async () => {
  const T = WM._test;
  assert.deepEqual(T.t212Symbol('AAPL_US_EQ'), { sym: 'AAPL', ex: 'VS' });
  assert.deepEqual(T.t212Symbol('RRl_EQ'), { sym: 'RR.L', ex: 'Londen' });
  assert.deepEqual(T.t212Symbol('SAPd_EQ'), { sym: 'SAP.DE', ex: 'Xetra' });
  assert.equal(T.t212Symbol('ABCm_EQ'), null, 'onbekende beursletter: niet gokken');
  // Eigen kopie van env: planMarket onthoudt gegevens op het env-object (figiSyms)
  const ev = Object.assign({}, env);
  setKv('instruments_meta', '');
  setKv('settings', Object.assign(JSON.parse(kv('settings') || '{}'), { features: { trading: false } }));
  // Veel instrumenten, zodat de lijst groter is dan één rij mag zijn
  const many = Array.from({ length: 30000 }, (_, i) => ({ ticker: 'Q' + i + '_US_EQ', shortName: 'Q' + i, name: 'Voorbeeldbedrijf met een lange naam nummer ' + i, currencyCode: 'USD', type: 'STOCK' }));
  many.push({ ticker: 'ZQXWl_EQ', shortName: 'ZQXW', name: 'Zeldzame Britse Onderneming', currencyCode: 'GBX', type: 'STOCK' });
  many.push({ ticker: 'VUAGl_EQ', shortName: 'VUAG', name: 'Vanguard S&P 500 (Acc)', currencyCode: 'GBP', type: 'ETF' });
  routes = [[/t212\.test\/api\/v0\/equity\/metadata\/instruments/, reply(many)]];
  await T.fetchInstruments(ev);
  const meta = JSON.parse(kv('instruments_meta'));
  assert.equal(meta.n, 30002);
  assert.equal(meta.companies, 30001, 'het fonds telt niet mee als bedrijf');
  assert.ok(String(kv('companies_t212')).startsWith('~stukken:'), 'grote lijst in stukken');
  const big = DB.db.prepare("SELECT MAX(LENGTH(value)) AS n FROM kv").get().n;
  assert.ok(big < 2e6, 'geen rij van 2 MB of meer');
  routes = [];
  const r1 = (await jsonOf(await req('/api/search?q=zeldzame'))).results;
  assert.ok(r1.some((x) => x.sym === 'ZQXW.L' && x.exchange === 'Londen' && x.src === 'Trading 212'), JSON.stringify(r1));
  // De wekelijkse taak: alleen de kleine metaregel bepaalt of de lijst opnieuw moet
  setKv('mkt_planned', '');
  await T.planMarket(Object.assign({}, env));
  assert.ok(!JSON.parse(kv('mkt_queue')).includes('instr'), 'lijst is vers');
  setKv('instruments_meta', { updated: '2020-01-01' });
  setKv('mkt_planned', '');
  await T.planMarket(Object.assign({}, env));
  assert.ok(JSON.parse(kv('mkt_queue')).includes('instr'), 'oude lijst: opnieuw ophalen, ook zonder handelsfunctie');
  setKv('mkt_queue', '[]');
  ['instruments', 'companies_t212', 'instruments_meta'].forEach((k) => DB.db.prepare("DELETE FROM kv WHERE key = ? OR (key > ? AND key < ?)").run(k, k + '#', k + '#~'));
});

await test('politici volgen: jaarindex van de griffie (zip), filter op naam, 403 zonder herhaling', async () => {
  const zlib = await import('node:zlib');
  // Een kleine zip bouwen zoals het jaarbestand van de griffie: <jaar>FD.txt (tabs), met deflate
  const zipOf = (name, text) => {
    const raw = Buffer.from(text, 'utf8'), data = zlib.deflateRawSync(raw), nm = Buffer.from(name);
    const loc = Buffer.alloc(30); loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(8, 8); loc.writeUInt32LE(data.length, 18); loc.writeUInt32LE(raw.length, 22); loc.writeUInt16LE(nm.length, 26);
    const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(raw.length, 24); cen.writeUInt16LE(nm.length, 28); cen.writeUInt32LE(0, 42);
    const cdStart = loc.length + nm.length + data.length, cdLen = cen.length + nm.length;
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(cdLen, 12); end.writeUInt32LE(cdStart, 16);
    return Buffer.concat([loc, nm, data, cen, nm, end]);
  };
  const y = new Date().getUTCFullYear();
  const d = (n) => { const x = new Date(Date.now() - n * 864e5); return (x.getUTCMonth() + 1) + '/' + x.getUTCDate() + '/' + x.getUTCFullYear(); };
  const txt = (extra) => ['Prefix\tLast\tFirst\tSuffix\tFilingType\tStateDst\tYear\tFilingDate\tDocID',
    'Hon.\tPelosi\tNancy\t\tP\tCA11\t' + y + '\t' + d(10) + '\t20030001',
    'Hon.\tPelosi\tNancy\t\tO\tCA11\t' + y + '\t' + d(40) + '\t10060001',
    'Hon.\tGreene\tMarjorie Taylor\t\tP\tGA14\t' + y + '\t' + d(3) + '\t20030002',
    'Hon.\tKhanna\tRo\t\tP\tCA17\t' + y + '\t' + d(5) + '\t20030003'].concat(extra || []).join('\r\n');
  let zip = zipOf(y + 'FD.txt', txt()), asked = 0;
  setKv('src_health', {});
  setKv('congress', '');
  setKv('congress_all', '');
  await req('/api/settings', { method: 'POST', body: { prefs: { volgPersonen: ['pelosi', 'Ro Khanna'] } } });
  routes = [[/disclosures-clerk\.house\.gov\/public_disc\/financial-pdfs\/(\d{4})FD\.zip/, (u) => { asked++; return new Response(u.includes(y + 'FD') ? zip : zipOf((y - 1) + 'FD.txt', txt().split('\r\n')[0]), { status: 200 }); }]];
  setKv('mkt_queue', ['congress']);
  await req('/api/market', { method: 'POST' });
  const C = JSON.parse(kv('congress'));
  assert.ok(asked >= 1);
  assert.equal(C.people.length, 2);
  assert.equal(C.people[0].name, 'Nancy Pelosi');
  assert.deepEqual(C.people[0].names, ['Nancy Pelosi']);
  assert.equal(C.people[0].items.length, 1, 'alleen transactiemeldingen (P), geen jaaropgave');
  assert.equal(C.people[0].items[0].url, 'https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/' + y + '/20030001.pdf');
  assert.equal(C.people[1].items[0].state, 'CA17');
  assert.equal(C.latest[0].name, 'Marjorie Taylor Greene', 'nieuwste eerst');
  // Andere namen volgen: opnieuw gefilterd zonder iets op te halen
  asked = 0;
  await req('/api/settings', { method: 'POST', body: { prefs: { volgPersonen: ['Greene'] } } });
  const C2 = JSON.parse(kv('congress'));
  assert.equal(asked, 0);
  assert.equal(C2.people[0].name, 'Marjorie Taylor Greene');
  // Het zit in de gegevens voor de site
  const extra = await jsonOf(await req('/api/data?part=extra'));
  assert.equal(extra.ext2.congress.people[0].items.length, 1);
  // XML-variant van de index
  const xml = '<FinancialDisclosure><Member><Prefix>Hon.</Prefix><Last>Pelosi</Last><First>Nancy</First><Suffix /><FilingType>P</FilingType><StateDst>CA11</StateDst><Year>2026</Year><FilingDate>11/20/2026</FilingDate><DocID>20031234</DocID></Member></FinancialDisclosure>';
  assert.deepEqual(WM._test.congressParse(xml).map((x) => x.date + ' ' + x.docId), ['2026-11-20 20031234']);
  assert.equal(WM._test.congressParse('iets anders'), null);
  // Geweigerd (403): melding onder Koppelingen, vorige stand blijft, en vandaag niet nog eens
  setKv('congress', JSON.stringify(Object.assign({}, C2, { checked: '2000-01-01' })));
  routes = [[/disclosures-clerk/, () => { asked++; return reply('nee', 403); }]];
  asked = 0;
  setKv('mkt_queue', ['congress']);
  await req('/api/market', { method: 'POST' });
  assert.equal(asked, 1, 'één poging, geen herhaling');
  assert.match(JSON.parse(kv('ext_errors')).house.msg, /403/);
  assert.equal(JSON.parse(kv('congress')).people[0].name, 'Marjorie Taylor Greene');
  await req('/api/market', { method: 'POST' });
  assert.equal(asked, 1, 'bron staat in de pauze');
  setKv('src_health', {});
});

await test('politici volgen: transacties uit de PDF (tekst), en een scan zonder tekst', async () => {
  const fs = await import('node:fs');
  const pdf = fs.readFileSync(new URL('./fixtures/ptr-voorbeeld.pdf', import.meta.url));
  const scan = '%PDF-1.4\n1 0 obj << /Type /Page /Contents 2 0 R >> endobj\n2 0 obj << /Length 0 >>\nstream\n\nendstream\nendobj\n%%EOF';
  const y = new Date().getUTCFullYear(), dt = new Date().toISOString().slice(0, 10);
  const it = (id, name) => ({ name, state: 'CA11', date: dt, docId: id, url: 'https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/' + y + '/' + id + '.pdf' });
  setKv('congress', JSON.stringify({ checked: dt, people: [{ q: 'voorbeeld', name: 'Anna Voorbeeld', names: ['Anna Voorbeeld'], count: 2, items: [it('20039001', 'Anna Voorbeeld'), it('80039002', 'Anna Voorbeeld')] }], latest: [] }));
  setKv('congress_tx', '');
  setKv('congress_all', JSON.stringify([{ first: 'Anna', last: 'Voorbeeld', state: 'CA11', date: dt, year: String(y), docId: '20039001' }, { first: 'Anna', last: 'Voorbeeld', state: 'CA11', date: dt, year: String(y), docId: '80039002' }]));
  await req('/api/settings', { method: 'POST', body: { prefs: { volgPersonen: ['voorbeeld'] } } });
  let asked = 0;
  routes = [[/ptr-pdfs\/\d{4}\/(\d+)\.pdf/, (u) => { asked++; return new Response(u.includes('20039001') ? pdf : scan, { status: 200 }); }]];
  setKv('mkt_queue', ['congresspdf']);
  await req('/api/market', { method: 'POST' });
  assert.equal(asked, 2);
  const C = JSON.parse(kv('congress'));
  const a = C.people[0].items.find((x) => x.docId === '20039001'), b = C.people[0].items.find((x) => x.docId === '80039002');
  assert.deepEqual(a.tx.map((r) => r.tk + ' ' + r.type + ' ' + r.date + ' ' + r.amount), ['NVDA P 2026-11-03 $1,000,001 - $5,000,000', 'AAPL S (partial) 2026-10-28 $250,001 - $500,000', 'MSFT P 2026-10-15 $15,001 - $50,000']);
  assert.equal(a.tx[0].owner, 'SP');
  assert.equal(a.tx[0].asset, 'Voorbeeld Chips Corp - Common Stock');
  assert.equal(a.tx[1].what, 'deels verkocht');
  assert.equal(b.tx.length, 0);
  assert.match(b.why, /papier/);
  // Al uitgelezen: niet nog eens ophalen
  asked = 0;
  setKv('mkt_queue', ['congresspdf']);
  await req('/api/market', { method: 'POST' });
  assert.equal(asked, 0);
});

await test('politici volgen: Senaat alleen met verklaring, robots.txt gerespecteerd, transacties uit de tabel', async () => {
  const dt = new Date(Date.now() - 2 * 864e5), mdY = String(dt.getUTCMonth() + 1).padStart(2, '0') + '/' + String(dt.getUTCDate()).padStart(2, '0') + '/' + dt.getUTCFullYear();
  const uuid = '1a2b3c4d-0000-4000-8000-00000000abcd';
  const calls2 = [];
  let robots = 'User-agent: *\nDisallow: /admin/\n';
  const ptr = '<table><thead><tr><th>#</th><th>Transaction Date</th><th>Owner</th><th>Ticker</th><th>Asset Name</th><th>Asset Type</th><th>Type</th><th>Amount</th><th>Comment</th></tr></thead><tbody>' +
    '<tr><td>1</td><td>11/20/2026</td><td>Spouse</td><td><a href="https://finance.yahoo.com/q?s=NVDA">NVDA</a></td><td>Voorbeeld Chips Corp</td><td>Stock</td><td>Purchase</td><td>$15,001 - $50,000</td><td>--</td></tr>' +
    '<tr><td>2</td><td>11/18/2026</td><td>Self</td><td>--</td><td>Voorbeeld Obligatie 2030</td><td>Corporate Bond</td><td>Sale (Partial)</td><td>$1,001 - $15,000</td><td>--</td></tr></tbody></table>';
  routes = [
    [/efdsearch\.senate\.gov\/robots\.txt/, () => { calls2.push('robots'); return reply(robots); }],
    [/efdsearch\.senate\.gov\/search\/home\//, (u, init) => {
      if (init && init.method === 'POST') { calls2.push('akkoord:' + /prohibition_agreement=1/.test(init.body) + ':' + /csrftoken=abc/.test(init.headers.Cookie)); return new Response('', { status: 302, headers: { 'Set-Cookie': 'sessionid=s1; Path=/', Location: '/search/' } }); }
      calls2.push('home'); return new Response('<form><input type="hidden" name="csrfmiddlewaretoken" value="tok1"><input type="checkbox" name="prohibition_agreement"></form>', { status: 200, headers: { 'Set-Cookie': 'csrftoken=abc; Path=/' } });
    }],
    [/efdsearch\.senate\.gov\/search\/report\/data\//, (u, init) => { calls2.push('zoek:' + init.headers['X-CSRFToken'] + ':' + /sessionid=s1/.test(init.headers.Cookie) + ':' + /report_types=%5B11%5D/.test(init.body));
      return reply({ data: [['Bea', 'Voorbeeldsenator', 'Voorbeeldsenator, Bea (Senator)', '<a href="/search/view/ptr/' + uuid + '/" target="_blank">Periodic Transaction Report for ' + mdY + '</a>', mdY],
        ['Cees', 'Papier', 'Papier, Cees (Senator)', '<a href="/search/view/paper/9f8e7d6c-0000-4000-8000-000000000001/">Periodic Transaction Report</a>', mdY]] }); }],
    [/efdsearch\.senate\.gov\/search\/view\/ptr\//, () => { calls2.push('ptr'); return reply(ptr); }],
  ];
  setKv('src_health', {}); setKv('senate', ''); setKv('senate_all', ''); setKv('efd_robots', ''); setKv('congress_tx', '');
  // Zonder verklaring: niets bij de Senaat
  await req('/api/settings', { method: 'POST', body: { prefs: { volgPersonen: ['Voorbeeldsenator', 'Papier'] } } });
  setKv('mkt_queue', ['senate']);
  await req('/api/market', { method: 'POST' });
  assert.deepEqual(calls2, []);
  // Met verklaring
  await req('/api/settings', { method: 'POST', body: { prefs: { volgPersonen: ['Voorbeeldsenator', 'Papier'], senaatAkkoord: true } } });
  setKv('mkt_queue', ['senate']);
  await req('/api/market', { method: 'POST' });
  assert.deepEqual(calls2, ['robots', 'home', 'akkoord:true:true', 'zoek:abc:true:true']);
  let C = JSON.parse(kv('congress'));
  assert.equal(C.senate.on, true);
  assert.equal(C.people[0].name, 'Bea Voorbeeldsenator');
  assert.equal(C.people[0].items[0].chamber, 'S');
  assert.match(C.people[0].items[0].url, /\/search\/view\/ptr\//);
  // Transacties uit de tabel; de scan krijgt alleen de reden
  setKv('mkt_queue', ['congresspdf']);
  await req('/api/market', { method: 'POST' });
  C = JSON.parse(kv('congress'));
  const tx = C.people[0].items[0].tx;
  assert.deepEqual(tx.map((r) => [r.tk, r.type, r.what, r.owner, r.date, r.amount].join(' ')), ['NVDA P koop SP 2026-11-20 $15,001 - $50,000', ' S (partial) deels verkocht  2026-11-18 $1,001 - $15,000']);
  assert.match(C.people[1].items[0].why, /papier/);
  assert.equal(calls2.filter((x) => x === 'ptr').length, 1);
  // robots.txt verbiedt het zoeken: de volgende dag niets meer bij de Senaat
  robots = 'User-agent: *\nDisallow: /search/\n';
  setKv('efd_robots', ''); setKv('senate', JSON.stringify({ checked: '2000-01-01' }));
  calls2.length = 0;
  setKv('mkt_queue', ['senate']);
  await req('/api/market', { method: 'POST' });
  assert.deepEqual(calls2, ['robots']);
  assert.match(JSON.parse(kv('congress')).senate.why, /robots\.txt/);
  assert.equal(WM._test.robotsAllows('User-agent: *\nDisallow: /search/\nAllow: /search/home/', ['/search/home/']), true);
  assert.equal(WM._test.robotsAllows('User-agent: Googlebot\nDisallow: /\n', ['/search/home/']), true);
  await req('/api/settings', { method: 'POST', body: { prefs: {} } });
  setKv('src_health', {});
});

await test('koershistorie: FMP geeft 402, dan Twelve Data', async () => {
  const e2 = Object.assign({}, env, { FMP_KEY: 'fmp', TWELVEDATA_KEY: 'td' });
  setKv('src_health', {});
  setKv('eod_unavailable', []);
  setKv('mkt_queue', ['eod:NOC']);
  routes = [[/financialmodelingprep/, reply({ 'Error Message': 'Premium' }, 402)],
    [/api\.twelvedata\.com\/time_series/, reply({ status: 'ok', values: [{ datetime: '2026-11-14', close: '545.65' }, { datetime: '2026-11-13', close: '550.10' }] })]];
  await req('/api/market', { method: 'POST', env: e2 });
  const rows = DB.db.prepare('SELECT day, price FROM ext_prices WHERE symbol = ? ORDER BY day').all('NOC');
  assert.equal(rows.length, 2, JSON.stringify(rows));
  assert.equal(rows[1].price, 545.65);
  assert.match(JSON.parse(kv('src_health')).fmp.backup, /Twelve Data/);
});

await test('doelen en herinnering inleg in de instellingen', async () => {
  const r = await jsonOf(await req('/api/settings', { method: 'POST', body: { goals: [{ name: 'Huis', target: 30000, share: 60, date: '2030-06' }, { name: 'x', target: -1 }], depositReminder: false } }));
  assert.equal(r.settings.goals.length, 1);
  assert.equal(r.settings.goals[0].share, 60);
  assert.equal(r.settings.depositReminder, false);
});

await test('voorkeuren en maatstaf in de instellingen', async () => {
  const r = await jsonOf(await req('/api/settings', { method: 'POST', body: { benchmark: ' urth ', prefs: { watchMeta: { NVDA: { tags: ['chips'], note: 'kopen onder 100' } }, morningPush: true } } }));
  assert.equal(r.settings.benchmark, 'URTH');
  assert.deepEqual(r.settings.prefs.watchMeta.NVDA.tags, ['chips']);
  const big = await jsonOf(await req('/api/settings', { method: 'POST', body: { benchmark: 'x y', prefs: { blob: 'a'.repeat(50000) } } }));
  assert.equal(big.settings.benchmark, '');
  assert.equal(big.settings.prefs.morningPush, true, 'te groot: vorige voorkeuren blijven');
});

await test('deponeringen bij de SEC en 13F van grote beleggers', async () => {
  const e2 = Object.assign({}, env, { SEC_CONTACT: 'iemand@example.com' });
  setKv('companies', [['AAPL', 'APPLE INC', 320193], ['VUAG', 'x', 0]]);
  setKv('filings', {}); setKv('f13', {});
  setKv('mkt_queue', ['filings', 'f13']);
  const recent = { form: ['4', '10-Q', '8-K'], accessionNumber: ['0001-26-000001', '0000320193-26-000010', '0000320193-26-000011'], filingDate: ['2026-11-01', '2026-10-31', '2026-10-30'],
    primaryDocument: ['x.xml', 'aapl-10q.htm', 'aapl-8k.htm'], primaryDocDescription: ['', '10-Q', '8-K'], items: ['', '', '2.02'] };
  const fund = { form: ['13F-HR'], accessionNumber: ['0000950123-26-000999'], filingDate: ['2026-11-14'], reportDate: ['2026-09-30'] };
  routes = [[/submissions\/CIK0000320193/, reply({ filings: { recent } })],
    [/submissions\/CIK/, reply({ filings: { recent: fund } })],
    [/index\.json$/, reply({ directory: { item: [{ name: 'primary_doc.xml' }, { name: 'infotable.xml' }] } })],
    [/infotable\.xml$/, reply('<informationTable><infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><value>600</value><shrsOrPrnAmt><sshPrnamt>10</sshPrnamt></shrsOrPrnAmt></infoTable>' +
      '<infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><value>400</value><shrsOrPrnAmt><sshPrnamt>5</sshPrnamt></shrsOrPrnAmt></infoTable>' +
      '<infoTable><nameOfIssuer>COCA COLA CO</nameOfIssuer><value>500</value><shrsOrPrnAmt><sshPrnamt>50</sshPrnamt></shrsOrPrnAmt><putCall>Put</putCall></infoTable></informationTable>')]];
  await req('/api/market', { method: 'POST', env: e2 });
  const f = JSON.parse(kv('filings'));
  assert.equal(f.per.AAPL.list.length, 2, JSON.stringify(f));
  assert.match(f.per.AAPL.list[0].url, /edgar\/data\/320193\/000032019326000010\/aapl-10q\.htm$/);
  const g = JSON.parse(kv('f13'));
  assert.equal(g.funds.length, 4);
  assert.equal(g.funds[0].top[0].name, 'APPLE INC');
  assert.equal(g.funds[0].top[0].value, 1000);
  assert.equal(g.funds[0].n, 1, 'opties tellen niet mee');
  const d = await jsonOf(await req('/api/data?part=extra', { env: e2 }));
  assert.ok(d.ext2 && d.ext2.filings && d.ext2.f13, 'in de gegevens voor de site');
  const st = (await jsonOf(await req('/api/status', { env: e2 }))).status;
  assert.ok(Object.values(st.usage).some((u) => u.sec >= 6), JSON.stringify(st.usage));
});

await test('economische agenda via FRED', async () => {
  const e2 = Object.assign({}, env, { FRED_KEY: 'fred' });
  setKv('mkt_queue', ['econ']);
  routes = [[/fred\/releases\/dates/, reply({ release_dates: [{ release_id: 10, release_name: 'Consumer Price Index', date: '2099-12-10' }, { release_id: 9, release_name: 'Advance Monthly Sales', date: '2099-12-11' }] })]];
  await req('/api/market', { method: 'POST', env: e2 });
  const e = JSON.parse(kv('econ'));
  assert.equal(e.items.length, 1);
  assert.equal(e.items[0].name, 'Consumer Price Index');
});

await test('Trading 212-pies met namen', async () => {
  WM._setPieWait(0);
  setKv('mkt_queue', ['pies']); setKv('pies', {});
  routes = [[/equity\/pies\/77$/, reply({ settings: { name: 'Dividend', goal: 5000 }, instruments: [{ ticker: 'KO_US_EQ', expectedShare: 0.5, currentShare: 0.55, result: { priceAvgValue: 110, priceAvgResult: 10 } }] })],
    [/equity\/pies$/, reply([{ id: 77, cash: 1.5, progress: 0.2, status: 'AHEAD', result: { priceAvgInvestedValue: 200, priceAvgValue: 220, priceAvgResult: 20, priceAvgResultCoef: 0.1 }, dividendDetails: { gained: 3 } }])]];
  await req('/api/market', { method: 'POST' });
  const p = JSON.parse(kv('pies'));
  assert.equal(p.list[0].name, 'Dividend');
  assert.equal(p.list[0].resultPct, 0.1);
  assert.equal(p.list[0].instruments[0].tk, 'KO');
});

await test('foutmeldingen van de site op de statuspagina', async () => {
  for (let i = 0; i < 2; i++) await req('/api/log', { method: 'POST', body: { msg: 'TypeError: x is undefined', src: 'js/16-analyse.js', line: 12, ver: 'v41' } });
  const st = (await jsonOf(await req('/api/status'))).status;
  assert.equal(st.siteErrors.length, 1);
  assert.equal(st.siteErrors[0].n, 2);
  const noTok = await W.fetch(new Request('https://worker.test/api/log', { method: 'POST', body: '{}' }), env);
  assert.equal(noTok.status, 401);
});

await test('kopen en verkopen: uit, grenzen, dubbel, verkopen, sleutelrecht, annuleren', async () => {
  // Uit: niets naar Trading 212
  setKv('settings', {});
  routes = [];
  let r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'AAPL_US_EQ', quantity: 1, estEur: 200, clientId: 'abcdefgh-1' } }));
  assert.equal(r.ok, false); assert.match(r.error, /staat uit/);
  assert.equal(calls.length, 0);
  await req('/api/features', { method: 'POST', body: { features: { trading: true } } });
  await req('/api/settings', { method: 'POST', body: { tradeLimits: { perOrder: 300, perDay: 400 } } });
  setKv('pos_extra', { AAPL: { t212: 'AAPL_US_EQ', cur: 'USD', price: 230 } });
  setKv('trade_day', {}); setKv('trade_ids', {}); setKv('trade_log', []);
  const sent = [];
  routes = [[/t212\.test\/api\/v0\/equity\/orders\/market/, async (u, init) => { sent.push(JSON.parse(init.body)); return reply({ id: 9001, status: 'NEW', ticker: 'AAPL_US_EQ' }); }],
    [/t212\.test\/api\/v0\/equity\/orders\/limit/, async (u, init) => { sent.push(JSON.parse(init.body)); return reply({ id: 9002, status: 'NEW' }); }],
    [/t212\.test\/api\/v0\/equity\/orders\/9002$/, (u, init) => { assert.equal(init.method, 'DELETE'); return reply('', 200); }],
    [/t212\.test\/api\/v0\/equity\/orders$/, reply([{ id: 9002, ticker: 'AAPL_US_EQ', type: 'LIMIT', status: 'NEW', quantity: 1, filledQuantity: 0.25, limitPrice: 200, creationTime: '2026-11-18T10:00:00Z' }])]];
  // Boven de grens per order
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'AAPL_US_EQ', quantity: 2, estEur: 350, clientId: 'abcdefgh-2' } }));
  assert.equal(r.ok, false); assert.match(r.error, /grens per order/);
  // Goed: koop
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'AAPL_US_EQ', quantity: 1, estEur: 200, clientId: 'abcdefgh-3' } }));
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.order.id, 9001);
  assert.deepEqual(sent[0], { ticker: 'AAPL_US_EQ', quantity: 1 });
  // Hetzelfde id nog eens: geweigerd zonder te versturen
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'AAPL_US_EQ', quantity: 1, estEur: 200, clientId: 'abcdefgh-3' } }));
  assert.equal(r.ok, false); assert.match(r.error, /al verstuurd/); assert.equal(sent.length, 1);
  // Boven de grens per dag (200 al gebruikt, grens 400)
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'AAPL_US_EQ', quantity: 1, estEur: 250, clientId: 'abcdefgh-4' } }));
  assert.equal(r.ok, false); assert.match(r.error, /per dag/);
  // Verkopen: meer dan je hebt, en een limietorder (negatief aantal)
  const held = DB.db.prepare("SELECT qty FROM intraday WHERE ticker = 'AAPL' ORDER BY ts DESC LIMIT 1").get();
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'SELL', type: 'market', ticker: 'AAPL_US_EQ', quantity: (held ? held.qty : 0) + 5, estEur: 50, clientId: 'abcdefgh-5' } }));
  assert.equal(r.ok, false); assert.match(r.error, /maar|niet/);
  setKv('trade_day', {});
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'SELL', type: 'limit', ticker: 'AAPL_US_EQ', quantity: 0.5, limitPrice: 250, validity: 'GTC', estEur: 100, clientId: 'abcdefgh-6' } }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(sent[1], { ticker: 'AAPL_US_EQ', quantity: -0.5, limitPrice: 250, timeValidity: 'GOOD_TILL_CANCEL' });
  // Openstaande orders en annuleren
  const o = await jsonOf(await req('/api/trade/orders'));
  assert.equal(o.open[0].id, 9002); assert.ok(o.log.length >= 2);
  // De lijst met openstaande orders geeft ook door wat er al uitgevoerd is en wanneer de order is ingelegd
  assert.equal(o.open[0].filled, 0.25);
  assert.equal(o.open[0].created, '2026-11-18T10:00:00Z');
  assert.equal(o.open[0].limitPrice, 200);
  r = await jsonOf(await req('/api/trade/cancel', { method: 'POST', body: { id: 9002 } }));
  assert.equal(r.ok, true, JSON.stringify(r));
  // Sleutel zonder orderrecht: duidelijke uitleg
  routes = [[/t212\.test\/api\/v0\/equity\/orders\/market/, reply({ code: 'Forbidden' }, 403)]];
  setKv('trade_day', {});
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'AAPL_US_EQ', quantity: 0.1, estEur: 20, clientId: 'abcdefgh-7' } }));
  assert.equal(r.ok, false); assert.match(r.error, /recht om orders/);
  // Instrumenten zoeken
  routes = [[/t212\.test\/api\/v0\/equity\/metadata\/instruments/, reply([{ ticker: 'NVDA_US_EQ', shortName: 'NVDA', name: 'Nvidia', currencyCode: 'USD', type: 'STOCK' }, { ticker: 'VUAGl_EQ', shortName: 'VUAG', name: 'Vanguard S&P 500 (Acc)', currencyCode: 'GBP', type: 'ETF' }])]];
  setKv('instruments', 'null');
  const f = await jsonOf(await req('/api/trade/instruments?q=nvda'));
  assert.equal(f.results[0].ticker, 'NVDA_US_EQ');
  await req('/api/features', { method: 'POST', body: { features: { trading: false } } });
});

await test('nu controleren en verkopen naar de stand van dit moment (deel of vast bedrag)', async () => {
  await req('/api/features', { method: 'POST', body: { features: { trading: true } } });
  await req('/api/settings', { method: 'POST', body: { tradeLimits: { perOrder: 5000, perDay: 10000 } } });
  setKv('pos_extra', { AAPL: { t212: 'AAPL_US_EQ', cur: 'USD', price: 230 } });
  setKv('trade_day', {}); setKv('trade_ids', {}); setKv('trade_log', []);
  // Trading 212 zegt nu: 3 stuks, € 660 (de meting kan iets anders zeggen)
  const LIVE = [{ instrument: { ticker: 'AAPL_US_EQ', name: 'Apple', currency: 'USD' }, quantity: 3, quantityAvailableForTrading: 3, currentPrice: 240, walletImpact: { currentValue: 660 } }];
  const sent = [];
  routes = [[/t212\.test\/api\/v0\/equity\/positions/, () => reply(LIVE)],
    [/t212\.test\/api\/v0\/equity\/account\/summary/, () => reply({ currency: 'EUR', cash: { availableToTrade: 125.44, inPies: 0, reservedForOrders: 0 } })],
    [/t212\.test\/api\/v0\/equity\/orders\/market/, async (u, init) => { sent.push(JSON.parse(init.body)); return reply({ id: 9100 + sent.length, status: 'NEW' }); }]];
  // Nu controleren: positie op korte of volledige ticker, en het vrije saldo
  let r = await jsonOf(await req('/api/live?tk=AAPL'));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.position.qty, 3); assert.equal(r.position.value, 660); assert.equal(r.cash, 125.44);
  r = await jsonOf(await req('/api/live'));
  assert.equal(r.position, null); assert.equal(r.cash, 125.44);
  r = await jsonOf(await req('/api/live?tk=MSFT'));
  assert.equal(r.position, null); assert.equal(r.held, false);
  assert.equal((await req('/api/live?tk=%3Cx%3E')).status, 400);
  // Deel van je positie: 100% verkoopt alles wat je nu echt hebt, ook als de site minder dacht
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'SELL', type: 'market', ticker: 'AAPL_US_EQ', quantity: 2, fraction: 1, estEur: 400, clientId: 'live-sell-1' } }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(sent[0], { ticker: 'AAPL_US_EQ', quantity: -3 });
  assert.equal(r.basis, 'live');
  assert.equal(r.entry.estEur, 660, 'het bedrag komt uit de stand van dit moment');
  // Half: de helft van de echte positie
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'SELL', type: 'market', ticker: 'AAPL_US_EQ', quantity: 1, fraction: 0.5, estEur: 200, clientId: 'live-sell-2' } }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(sent[1].quantity, -1.5);
  // Vast bedrag: € 110 bij € 220 per stuk is 0,5 stuks, wat de site ook dacht
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'SELL', type: 'market', ticker: 'AAPL_US_EQ', quantity: 0.6, valueEur: 110, estEur: 110, clientId: 'live-sell-3' } }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(sent[2].quantity, -0.5);
  // Vast bedrag groter dan wat je hebt: nooit meer dan je hebt
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'SELL', type: 'market', ticker: 'AAPL_US_EQ', quantity: 3, valueEur: 2000, estEur: 2000, clientId: 'live-sell-4' } }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(sent[3].quantity, -3);
  // Ongeldig deel
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'SELL', type: 'market', ticker: 'AAPL_US_EQ', quantity: 1, fraction: 1.5, estEur: 200, clientId: 'live-sell-5' } }));
  assert.equal(r.ok, false); assert.match(r.error, /deel/);
  // Trading 212 meldt de positie niet meer: verkopen kan niet
  LIVE.length = 0;
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'SELL', type: 'market', ticker: 'AAPL_US_EQ', quantity: 1, fraction: 1, estEur: 200, clientId: 'live-sell-6' } }));
  assert.equal(r.ok, false); assert.match(r.error, /niet/);
  assert.equal(sent.length, 4);
  await req('/api/features', { method: 'POST', body: { features: { trading: false } } });
});

await test('live koersen: alle posities nu, kort in het geheugen, Finnhub alleen voor Amerikaanse aandelen', async () => {
  WM._test.QUOTES.t = 0; WM._test.QUOTES.out = null;
  const savedKeys = kv('keys');   // een eerdere test bewaarde een Finnhub-sleutel via de site
  DB.db.prepare("DELETE FROM kv WHERE key = 'keys'").run(); WM._test.kvMemoClear();
  let n = 0;
  routes = [[/t212\.test\/api\/v0\/equity\/positions/, () => { n++; return reply(T212_POS); }]];
  let r = await jsonOf(await req('/api/quotes'));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.total, 920); assert.equal(r.positions.length, 2);
  assert.deepEqual(r.positions[0], { tk: 'AAPL', t212: 'AAPL_US_EQ', cur: 'USD', price: 230, qty: 2, value: 400 }, JSON.stringify(r.positions[0]));
  assert.equal(r.fast, undefined, 'zonder fast geen sleutel');
  // Binnen twee seconden: uit het geheugen, geen tweede verzoek bij Trading 212
  await req('/api/quotes'); assert.equal(n, 1);
  // Snelle modus: sleutel en symbool alleen voor een dollaraandeel op een Amerikaanse beurs
  const fenv = Object.assign({}, env, { FINNHUB_KEY: 'fh-test-key' });
  r = await jsonOf(await req('/api/quotes?fast=AAPL', { env: fenv }));
  assert.deepEqual(r.fast, { sym: 'AAPL', key: 'fh-test-key', held: true }, JSON.stringify(r.fast));
  r = await jsonOf(await req('/api/quotes?fast=VUAG', { env: fenv }));
  assert.deepEqual(r.fast, { sym: null, key: null, held: true }, JSON.stringify(r.fast));
  // Live via Finnhub: sleutel en symbolen van alle Amerikaanse posities in één keer
  r = await jsonOf(await req('/api/quotes?us=1', { env: fenv }));
  assert.deepEqual(r.us, { key: 'fh-test-key', syms: { AAPL: 'AAPL' } }, JSON.stringify(r.us));
  r = await jsonOf(await req('/api/quotes?us=1'));
  assert.equal(r.us, undefined, 'zonder Finnhub-sleutel niets');
  r = await jsonOf(await req('/api/quotes?fast=AAPL'));
  assert.deepEqual(r.fast, { sym: 'AAPL', key: null, held: true }, 'zonder Finnhub-sleutel geen sleutel: ' + JSON.stringify(r.fast));
  assert.equal((await req('/api/quotes?fast=%3Cx%3E')).status, 400);
  // Volglijst: geen positie, wel een Amerikaans symbool voor Finnhub; een Europese notering ("ASML.AS") niet
  const savedSettings = kv('settings');
  setKv('settings', Object.assign(JSON.parse(savedSettings || '{}'), { watchlist: ['LMT', 'ASML.AS'] }));
  r = await jsonOf(await req('/api/quotes?fast=LMT', { env: fenv }));
  assert.deepEqual(r.fast, { sym: 'LMT', key: 'fh-test-key', held: false, watch: true }, JSON.stringify(r.fast));
  r = await jsonOf(await req('/api/quotes?fast=ASML.AS', { env: fenv }));
  assert.deepEqual(r.fast, { sym: null, key: null, held: false, watch: true }, JSON.stringify(r.fast));
  r = await jsonOf(await req('/api/quotes?fast=LMT'));
  assert.deepEqual(r.fast, { sym: 'LMT', key: null, held: false, watch: true }, 'zonder Finnhub-sleutel geen sleutel: ' + JSON.stringify(r.fast));
  r = await jsonOf(await req('/api/quotes?fast=MSFT', { env: fenv }));
  assert.deepEqual(r.fast, { sym: null, key: null, held: false }, 'niet op de volglijst: geen sleutel ' + JSON.stringify(r.fast));
  if (savedSettings == null) DB.db.prepare("DELETE FROM kv WHERE key = 'settings'").run(); else setKv('settings', savedSettings);
  WM._test.kvMemoClear();
  // Limiet bij Trading 212: de vorige stand, gemarkeerd als oud
  WM._test.QUOTES.t = 0;
  routes = [[/t212\.test\/api\/v0\/equity\/positions/, () => reply({ code: 'TooManyRequests' }, 429)]];
  r = await jsonOf(await req('/api/quotes'));
  assert.equal(r.ok, true); assert.equal(r.stale, true); assert.equal(r.total, 920);
  // Zonder eerdere stand: een duidelijke fout, geen herhaalpogingen
  WM._test.QUOTES.out = null; calls = [];
  r = await jsonOf(await req('/api/quotes'));
  assert.equal(r.ok, false); assert.match(r.error, /wachten/); assert.equal(calls.length, 1);
  // Tellingen van live koersen hoogstens eens per minuut wegschrijven
  WM._test.QUOTES.out = { at: 1, positions: [], total: 0 }; WM._test.QUOTES.t = Date.now();
  let flushes = 0;
  const ctx = { waitUntil: () => { flushes++; } };
  const hdr = { headers: { Authorization: 'Bearer ' + TOKEN, Origin: 'https://site.test' } };
  await W.fetch(new Request('https://worker.test/api/quotes', hdr), env, ctx);
  await W.fetch(new Request('https://worker.test/api/quotes', hdr), env, ctx);
  assert.equal(flushes, 1);
  WM._test.QUOTES.t = 0; WM._test.QUOTES.out = null;
  if (savedKeys != null) setKv('keys', savedKeys);
});

await test('volglijst: tot 100 aandelen, dubbele en ongeldige symbolen eruit', async () => {
  const before = kv('settings');
  const list = Array.from({ length: 120 }, (_, i) => 'W' + i).concat(['W1', 'geen symbool!']);
  await req('/api/settings', { method: 'POST', body: { watchlist: list } });
  const saved = JSON.parse(kv('settings')).watchlist;
  assert.equal(saved.length, 100);
  assert.equal(saved[0], 'W0'); assert.equal(saved[99], 'W99');
  if (before != null) setKv('settings', before);
});

await test('order met te veel decimalen: met minder decimalen opnieuw, en de reden van Trading 212 in de melding', async () => {
  await req('/api/features', { method: 'POST', body: { features: { trading: true } } });
  await req('/api/settings', { method: 'POST', body: { tradeLimits: { perOrder: 5000, perDay: 10000 } } });
  setKv('trade_day', {}); setKv('trade_ids', {}); setKv('trade_log', []);
  // Trading 212 staat voor dit instrument hoogstens 2 decimalen toe
  const sent = [];
  const PREC = { type: '/api-errors/quantity-precision-mismatch', title: 'Quantity precision mismatch', detail: 'invalid quantity precision 4', status: 400 };
  routes = [[/t212\.test\/api\/v0\/equity\/orders\/market/, async (u, init) => {
    const q = JSON.parse(init.body).quantity; sent.push(q);
    return String(Math.abs(q)).split('.')[1] && String(Math.abs(q)).split('.')[1].length > 2 ? reply(PREC, 400) : reply({ id: 9300, status: 'NEW' });
  }]];
  let r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'VUAGl_EQ', quantity: 1.6168, estEur: 209.53, clientId: 'prec-buy-1' } }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(sent, [1.6168, 1.616, 1.61], 'telkens één decimaal minder, nooit naar boven');
  assert.equal(r.qty, 1.61); assert.equal(r.rounded, true);
  assert.ok(Math.abs(r.entry.estEur - 209.53 * 1.61 / 1.6168) < 0.02, 'bedrag naar het verstuurde aantal');
  // Een andere weigering: niet opnieuw proberen, wel de reden tonen
  sent.length = 0;
  routes = [[/t212\.test\/api\/v0\/equity\/orders\/market/, async (u, init) => { sent.push(JSON.parse(init.body).quantity); return reply({ type: '/api-errors/insufficient-funds', detail: 'Not enough free funds' }, 400); }]];
  r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'VUAGl_EQ', quantity: 1.5, estEur: 200, clientId: 'prec-buy-2' } }));
  assert.equal(r.ok, false);
  assert.equal(sent.length, 1, 'geen tweede poging bij een andere fout');
  assert.match(r.error, /Not enough free funds/); assert.match(r.error, /vrij saldo/);
  await req('/api/features', { method: 'POST', body: { features: { trading: false } } });
});

await test('Trading 212-sleutel vervangen terwijl hij als Cloudflare-geheim staat', async () => {
  setKv('keys', {}); setKv('login_fail', {});
  // env heeft T212_KEY en T212_SECRET als 'geheim'; via de site een nieuwe sleutel opslaan
  let r = await jsonOf(await req('/api/keys', { method: 'POST', body: { name: 'T212_KEY', value: 'nieuwe-sleutel-123456' } }));
  assert.equal(r.ok, true, JSON.stringify(r));
  r = await jsonOf(await req('/api/keys', { method: 'POST', body: { name: 'T212_SECRET', value: 'nieuw-secret-1234567' } }));
  assert.equal(r.features.keys.T212_KEY, 'override');
  // Inloggen werkt nu met de nieuwe sleutel, niet meer met de oude
  const login = (key, secret) => W.fetch(new Request('https://worker.test/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.9.9.9' }, body: JSON.stringify({ key, secret }) }), env);
  assert.equal((await jsonOf(await login('nieuwe-sleutel-123456', 'nieuw-secret-1234567'))).ok, true);
  assert.equal((await jsonOf(await login(env.T212_KEY, env.T212_SECRET))).ok, false);
  // De metingen gebruiken de nieuwe sleutel
  const seen = [];
  routes = t212Routes().map(([re, fn]) => [re, (u, init) => { seen.push(init && init.headers && init.headers.Authorization); return typeof fn === 'function' ? fn(u, init) : fn.clone(); }]);
  await req('/api/run', { method: 'POST' });
  assert.ok(seen.length && seen.every((a) => a === 'Basic ' + btoa('nieuwe-sleutel-123456:nieuw-secret-1234567')), JSON.stringify(seen.slice(0, 2)));
  // Wissen: terug naar het geheim
  await req('/api/keys', { method: 'POST', body: { name: 'T212_KEY', value: '' } });
  r = await jsonOf(await req('/api/keys', { method: 'POST', body: { name: 'T212_SECRET', value: '' } }));
  assert.equal(r.features.keys.T212_KEY, 'cloudflare');
  setKv('login_fail', {});
});

await test('nieuwsarchief: ouder nieuws aanvullen en per blok ophalen', async () => {
  const day = 864e5;
  const mk = (tk, n, from) => Array.from({ length: n }, (_, i) => ({ datetime: Math.floor((from - i * day / 3) / 1000), headline: tk + ' bericht ' + i, source: 'Test', url: 'https://nieuws.test/' + tk + '/' + from + '/' + i, summary: 'samenvatting' }));
  routes = [[/finnhub\.io\/api\/v1\/company-news/, (u) => reply(mk('AAPL', 40, Date.parse(new URL(u).searchParams.get('to') + 'T12:00:00Z')))]];
  const e = Object.assign(Object.create(env), { FINNHUB_KEY: 'fh-test' });
  for (let i = 0; i < 14; i++) await WM._test.newsHistTask(e, 'AAPL');
  const cur = JSON.parse(kv('news_hist_cur'));
  assert.equal(cur.AAPL, 'klaar', 'na een jaar klaar');
  const n = DB.db.prepare("SELECT COUNT(*) AS n FROM news_hist WHERE tk = 'AAPL'").get().n;
  assert.ok(n >= 12 * 40, 'berichten bewaard: ' + n);
  let r = await jsonOf(await req('/api/news?tk=AAPL&limit=30'));
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 30);
  assert.equal(r.more, true);
  assert.ok(r.items[0].t >= r.items[29].t, 'nieuwste eerst');
  const r2 = await jsonOf(await req('/api/news?tk=AAPL&limit=30&before=' + r.items[29].t));
  assert.ok(r2.items.every((x) => x.t < r.items[29].t), 'volgende blok is ouder');
  // Zonder sleutel: niets ophalen
  assert.equal(await WM._test.newsHistTask(Object.assign(Object.create(env), { FINNHUB_KEY: '' }), 'MSFT'), 0);
  routes = [];
});

await test('mening van analisten: alleen een regel bij een verandering', async () => {
  const f = WM._test.noteOpinionDay;
  const rec = (b) => [{ period: '2026-11-01', sb: 5, b, h: 4, s: 1, ss: 0 }];
  let prev = {}, out = { rec: rec(10), target: { mean: 200 } };
  f(prev, out, '2026-11-10');
  assert.deepEqual(out.recHist, [['2026-11-10', 5, 10, 4, 1, 0, 200]]);
  prev = out; out = { rec: rec(10), target: { mean: 200 } }; f(prev, out, '2026-11-11');
  assert.equal(out.recHist.length, 1, 'zelfde mening: geen nieuwe regel');
  prev = out; out = { rec: rec(11), target: { mean: 205 } }; f(prev, out, '2026-11-12');
  assert.equal(out.recHist.length, 2);
  assert.deepEqual(out.recHist[1], ['2026-11-12', 5, 11, 4, 1, 0, 205]);
  // Twee keer op dezelfde dag: de regel van vandaag wordt vervangen
  prev = out; out = { rec: rec(12), target: { mean: 205 } }; f(prev, out, '2026-11-12');
  assert.equal(out.recHist.length, 2);
  assert.equal(out.recHist[1][2], 12);
  // Geen gegevens meer: geschiedenis blijft staan
  prev = out; out = {}; f(prev, out, '2026-11-13');
  assert.equal(out.recHist.length, 2);
});

await test('verloop van het vrije saldo: alleen bij een verandering, niet ouder dan 400 dagen', async () => {
  const T = WM._test;
  const t0 = Date.parse('2026-11-24T09:00:00Z');
  let h = T.cashHistNext(null, t0, 100);
  assert.deepEqual(h, [[t0, 100]]);
  h = T.cashHistNext({ hist: h }, t0 + 6e5, 100.4);
  assert.equal(h.length, 1, 'klein verschil tussen twee opvragingen telt niet');
  h = T.cashHistNext({ hist: h }, t0 + 12e5, 20);
  assert.deepEqual(h[h.length - 1], [t0 + 12e5, 20], 'aankoop: nieuw punt');
  h = T.cashHistNext({ hist: [[t0 - 401 * 864e5, 5]].concat(h) }, t0 + 18e5, 20);
  assert.equal(h[0][0], t0, 'ouder dan 400 dagen valt weg');
  h = T.cashHistNext({ hist: 'kapot' }, t0, 7);
  assert.deepEqual(h, [[t0, 7]]);
});

await test('stortingen met tijdstip: storting plus, opname min, samenvoegen zonder dubbele (idee 1)', async () => {
  const T = WM._test;
  const rows = T.depositRows([
    { type: 'DEPOSIT', amount: 100, dateTime: '2026-11-20T10:00:00Z' },
    { type: 'WITHDRAW', amount: 30, dateTime: '2026-11-21T10:00:00Z' },
    { type: 'WITHDRAW', amount: -20, dateTime: '2026-11-22T10:00:00Z' },
    { type: 'TRANSFER', amount: -5.5, dateTime: '2026-11-23T10:00:00Z' },
    { type: 'FEE', amount: 1, dateTime: '2026-11-23T10:00:00Z' },
    { type: 'DEPOSIT', amount: 10, dateTime: 'geen datum' },
    null,
  ]);
  assert.deepEqual(rows.map((r) => r[1]), [100, -30, -20, -5.5]);
  assert.equal(rows[0][0], Date.parse('2026-11-20T10:00:00Z'));
  await DB.db.prepare("DELETE FROM kv WHERE key = 'deposits'").run();
  assert.equal(await T.saveDeposits(env, rows), 4);
  const kv = JSON.parse(DB.db.prepare("SELECT value FROM kv WHERE key = 'deposits'").get().value);
  assert.deepEqual(kv[kv.length - 1], rows[3]);
  // De volledige lijst uit netDepositsNow vervangt alles (een teruggedraaide storting verdwijnt dan ook)
  assert.equal(await T.saveDeposits(env, rows.slice(0, 2)), 2);
});

await test('stijl van je portefeuille: vier indexfondsen alleen als prefs.stijl aanstaat (idee 17)', async () => {
  const T = WM._test;
  const keep = DB.db.prepare("SELECT value FROM kv WHERE key = 'settings'").get();
  const put = (o) => DB.db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('settings', ?)").run(JSON.stringify(o));
  put({ watchlist: ['ASML'], prefs: {} });
  assert.deepEqual((await T.extraStocks(env)).map((x) => x.symbol), ['ASML']);
  put({ watchlist: ['ASML', 'SPY'], prefs: { stijl: true } });
  assert.deepEqual((await T.extraStocks(env)).map((x) => x.symbol), ['ASML', 'SPY', 'IWF', 'IWD', 'IWM'], 'geen dubbele SPY');
  if (keep) put(JSON.parse(keep.value)); else DB.db.prepare("DELETE FROM kv WHERE key = 'settings'").run();
  if (T.kvMemoClear) T.kvMemoClear();
});

// ---------- Bronnen, controle en reservekopieën (ideeën 61, 62, 145–155) ----------

await test('handelsdag: zomer- en wintertijd, weekend en de Amerikaanse beurs (idee 154)', async () => {
  const T = WM._test;
  // Winter: 00:30 UTC is 01:30 in Amsterdam, dus dezelfde dag
  assert.equal(T.dayOf(Date.parse('2026-01-05T00:30:00Z')), '2026-01-05');
  // Winter: 23:30 UTC is 00:30 de volgende dag in Amsterdam
  assert.equal(T.dayOf(Date.parse('2026-01-05T23:30:00Z')), '2026-01-06');
  // Zomertijd begint zondag 29 maart 2026 om 01:00 UTC: 22:30 UTC op 28 maart is al 29 maart (23:30 CET)
  assert.equal(T.dayOf(Date.parse('2026-03-28T22:30:00Z')), '2026-03-28');
  assert.equal(T.dayOf(Date.parse('2026-03-28T23:30:00Z')), '2026-03-29');
  assert.equal(T.dayOf(Date.parse('2026-03-29T01:30:00Z')), '2026-03-29'); // 03:30 CEST
  // Zomertijd eindigt zondag 25 oktober 2026 om 01:00 UTC
  assert.equal(T.dayOf(Date.parse('2026-10-24T22:30:00Z')), '2026-10-25'); // 00:30 CEST
  assert.equal(T.dayOf(Date.parse('2026-10-25T22:30:00Z')), '2026-10-25'); // 23:30 CET
  assert.equal(T.isDst('2026-03-29T03:30:00'), true);
  assert.equal(T.isDst('2026-10-25T04:30:00'), false, '04:30 na de overgang is wintertijd');
  // Meten: werkdagen de hele dag; orders en marktgegevens alleen buiten de handelsuren (08:00–22:30)
  assert.equal(T.isLive(new Date('2026-11-24T05:00:00Z')), true, 'dinsdag 06:00 wordt gemeten');
  assert.equal(T.marketHours(new Date('2026-11-24T05:00:00Z')), false);
  assert.equal(T.marketHours(new Date('2026-11-24T12:00:00Z')), true);
  assert.equal(T.isLive(new Date('2026-11-22T12:00:00Z')), false, 'zondag niet');
  // Handelsdag: in het weekend de vrijdag ervoor
  assert.equal(T.tradingDay(Date.parse('2026-11-18T12:00:00Z')), '2026-11-18'); // woensdag
  assert.equal(T.tradingDay(Date.parse('2026-11-21T12:00:00Z')), '2026-11-20'); // zaterdag -> vrijdag
  assert.equal(T.tradingDay(Date.parse('2026-11-22T12:00:00Z')), '2026-11-20'); // zondag -> vrijdag
  // Amerikaanse beurs: voor 22:30 Amsterdamse tijd is vandaag nog niet afgesloten
  assert.equal(T.usTradingDay(Date.parse('2026-11-18T20:00:00Z')), '2026-11-17'); // 21:00 in Amsterdam
  assert.equal(T.usTradingDay(Date.parse('2026-11-18T22:00:00Z')), '2026-11-18'); // 23:00 in Amsterdam
  assert.equal(T.usTradingDay(Date.parse('2026-11-23T08:00:00Z')), '2026-11-20'); // maandagochtend -> vrijdag
  assert.equal(T.shiftDay('2026-03-29', -1), '2026-03-28');
  assert.equal(T.weekdayOf('2026-11-22'), 7);
});

await test('bronstatus: oplopende pauze, geschiedenis van 30 dagen en /api/health (ideeën 61, 145, 147)', async () => {
  const T = WM._test;
  assert.equal(T.srcPause(1), 0, 'eerste fout geeft nog geen pauze');
  assert.equal(T.srcPause(2), 15 * 60e3);
  assert.equal(T.srcPause(3), 60 * 60e3);
  assert.equal(T.srcPause(9), 24 * 3600e3, 'ten hoogste 24 uur');
  setKv('src_health', '{}');
  setKv('src_hist', '{}');
  await T.srcFail(env, 'finnhub', 'Finnhub gaf 500');
  let st = await T.srcState(env);
  assert.equal(st.finnhub.fails, 1);
  assert.ok(!st.finnhub.until, 'na één fout nog geen pauze');
  await T.srcFail(env, 'finnhub', 'Finnhub gaf 500');
  st = await T.srcState(env);
  assert.ok(st.finnhub.until > Date.now() && st.finnhub.until <= Date.now() + 16 * 60e3, 'nu 15 minuten uit');
  assert.ok(st.finnhub.next, 'volgende poging staat erbij');
  await T.srcFail(env, 'fmp', 'FMP-limiet bereikt', true);
  const h = (await jsonOf(await req('/api/health'))).health;
  assert.equal(h.hist.finnhub.days[h.day][2], 2, 'twee fouten vandaag');
  assert.equal(h.hist.fmp.days[h.day][1], 1, 'één limiet vandaag');
  assert.match(h.hist.finnhub.lastErr.msg, /500/);
  assert.ok(h.sources.fmp.until > Date.now(), 'limiet: tot na middernacht uit');
  assert.deepEqual(h.backoff, [15, 60, 240, 720, 1440]);
  // Weer in orde: de bron valt uit de lijst, de goede dag staat in de geschiedenis
  await T.srcOk(env, 'finnhub');
  const h2 = (await jsonOf(await req('/api/health'))).health;
  assert.ok(!h2.sources.finnhub, 'bron weer in orde');
  assert.ok(h2.hist.finnhub.days[h2.day][0] >= 1, 'dag in orde geteld');
  // Oude dagen vallen weg (hoogstens 30)
  const hist = await T.srcHistState(env);
  hist.finnhub.days = {};
  for (let i = 0; i < 40; i++) hist.finnhub.days['2026-0' + (1 + Math.floor(i / 28)) + '-' + String((i % 28) + 1).padStart(2, '0')] = [1, 0, 0];
  setKv('src_hist', JSON.stringify(hist));
  await T.srcFail(env, 'finnhub', 'nog een fout');
  const days = Object.keys((await T.srcHistState(env)).finnhub.days);
  assert.ok(days.length <= 30, '30 dagen bewaard, nu ' + days.length);
  setKv('src_health', '{}');
});

await test('sleutel testen zonder opslaan en zonder hem te laten zien (idee 62)', async () => {
  routes = [[/finnhub\.io\/api\/v1\/quote/, (u) => (/goed-geheim/.test(u) ? reply({ c: 190 }) : reply({ error: 'bad' }, 401))]];
  const keysBefore = kv('keys');
  let r = await jsonOf(await req('/api/keytest', { method: 'POST', body: { name: 'FINNHUB_KEY', value: 'goed-geheim' } }));
  assert.equal(r.ok, true);
  assert.equal(r.result.state, 'ok', JSON.stringify(r.result));
  assert.ok(!JSON.stringify(r).includes('goed-geheim'), 'de sleutel staat niet in het antwoord');
  assert.equal(kv('keys'), keysBefore, 'testen slaat niets op');
  r = await jsonOf(await req('/api/keytest', { method: 'POST', body: { name: 'FINNHUB_KEY', value: 'fout-geheim' } }));
  assert.equal(r.result.state, 'fout');
  assert.ok(!JSON.stringify(r).includes('fout-geheim'));
  // Zonder waarde en zonder opgeslagen sleutel: leeg
  r = await jsonOf(await req('/api/keytest', { method: 'POST', body: { name: 'ALPHAVANTAGE_KEY' } }));
  assert.equal(r.result.state, 'leeg');
  // Trading 212: de sleutel in de Worker werkt
  routes = [[/t212\.test\/api\/v0\/equity\/account\/summary/, reply({ currency: 'EUR', cash: { availableToTrade: 1 } })]];
  r = await jsonOf(await req('/api/keytest', { method: 'POST', body: { name: 'T212_KEY' } }));
  assert.equal(r.result.state, 'ok');
  assert.match(r.result.message, /EUR/);
  // Een onbekende naam wordt geweigerd
  const bad = await req('/api/keytest', { method: 'POST', body: { name: 'WEB_TOKEN', value: 'x' } });
  assert.equal(bad.status, 400);
  routes = [];
});

await test('onmogelijke waarden worden geweigerd en vastgelegd (idee 148)', async () => {
  const T = WM._test;
  const prev = { AAA: { price: 100, qty: 1 }, BBB: { price: 10, qty: 2 } };
  const chk = T.checkPositions([
    { ticker: 'AAA', price: 101, qty: 1, value: 101 },
    { ticker: 'CCC', price: 5, qty: -3, value: 15 },
    { ticker: 'DDD', price: 1000, qty: 1, value: 1000 },
    { ticker: 'BBB', price: 0, qty: 2, value: 20 },
  ], Object.assign({}, prev, { DDD: { price: 100, qty: 1 } }));
  assert.deepEqual(chk.rows.map((r) => r.ticker), ['AAA', 'BBB'], 'zonder koers blijft de waarde bewaard');
  assert.equal(chk.rows[1].price, null, 'de onbruikbare koers wordt niet bewaard');
  assert.equal(chk.bad.length, 3);
  assert.match(chk.bad[0].why, /aantal -3/);
  assert.equal(chk.bad[0].kept, false);
  assert.match(chk.bad[1].why, /koerssprong/);
  assert.match(chk.bad[2].why, /koers 0/);
  assert.equal(chk.bad[2].kept, true);
  // Via een meting: de goede positie wordt bewaard, de rare niet, en de vorige gegevens blijven staan
  setKv('pos_extra', JSON.stringify({ GOED: { price: 50, qty: 2, isin: 'NL0000GOED1' }, RAAR: { price: 10, qty: 5, isin: 'NL0000RAAR1' } }));
  setKv('data_rejects', '[]');
  const rt = t212Routes();
  rt[0] = [/t212\.test\/api\/v0\/equity\/positions/, reply([
    { instrument: { ticker: 'GOED_EQ', name: 'Goede nv', currency: 'EUR', isin: 'NL0000GOED1' }, quantity: 2, currentPrice: 51, averagePricePaid: 40, walletImpact: { currentValue: 102, unrealizedProfitLoss: 22, totalCost: 80, fxImpact: 0 } },
    { instrument: { ticker: 'RAAR_EQ', name: 'Rare nv', currency: 'EUR', isin: 'NL0000RAAR1' }, quantity: 5, currentPrice: 90, averagePricePaid: 10, walletImpact: { currentValue: 450, unrealizedProfitLoss: 400, totalCost: 50, fxImpact: 0 } },
  ])];
  routes = rt;
  const r = await jsonOf(await req('/api/run', { method: 'POST' }));
  assert.match(r.message, /1 afwijkende waarde\(n\) tegengehouden/);
  assert.equal(DB.db.prepare("SELECT COUNT(*) AS n FROM intraday WHERE ticker = 'GOED'").get().n, 1, 'de goede positie is bewaard');
  assert.equal(DB.db.prepare("SELECT COUNT(*) AS n FROM intraday WHERE ticker = 'RAAR'").get().n, 0, 'de rare koers is niet bewaard');
  const extra = JSON.parse(kv('pos_extra'));
  assert.equal(extra.RAAR.price, 10, 'de vorige koers blijft de maatstaf');
  const rejects = JSON.parse(kv('data_rejects'));
  assert.equal(rejects[rejects.length - 1].ticker, 'RAAR');
  const health = (await jsonOf(await req('/api/health'))).health;
  assert.equal(health.rejects[0].ticker, 'RAAR');
  routes = [];
});

await test('echte koerssprong: na een uur met dezelfde nieuwe koers telt de positie weer mee', async () => {
  const T = WM._test, MIN = 60e3, t0 = Date.parse('2026-12-10T09:00:00Z');
  const rij = (price) => [{ ticker: 'BIO', name: 'Bio nv', price, qty: 10, value: price * 10 }];
  // Zoals tick(): een geweigerde positie houdt zijn vorige gegevens, plus de koers waarover getwijfeld wordt
  const reeks = (prijzen, stap) => {
    let prev = { BIO: { price: 100, qty: 10 } };
    return prijzen.map((px, i) => {
      const chk = T.checkPositions(rij(px), prev, t0 + i * stap);
      prev = chk.rows.length ? { BIO: { price: px, qty: 10 } } : T.keepRejected({}, prev, chk.bad);
      return chk.rows.length;
    });
  };
  assert.deepEqual(reeks([15, 15, 16, 15, 14, 15, 15, 15], 10 * MIN), [0, 0, 0, 0, 0, 0, 1, 1], 'na een uur aanvaard');
  assert.deepEqual(reeks([15, 100, 101], 10 * MIN), [0, 1, 1], 'een losse uitschieter blijft geweigerd');
  assert.deepEqual(reeks([15, 900, 15, 900, 15, 900, 15, 900], 10 * MIN), [0, 0, 0, 0, 0, 0, 0, 0], 'een koers die alle kanten op gaat blijft geweigerd');
  assert.deepEqual(reeks([15, 15, 15, 15], MIN), [0, 0, 0, 0], 'een paar keer snel achter elkaar meten is geen bevestiging');
  assert.deepEqual(reeks([15, 15], 3 * 24 * 60 * MIN), [0, 0], 'twee metingen zijn te weinig, ook met dagen ertussen');
  // Via echte metingen: het totaal klopt weer
  const bio = { instrument: { ticker: 'BIO_US_EQ', name: 'Bio', currency: 'USD', isin: 'US000000BIO1' }, quantity: 10, currentPrice: 15, averagePricePaid: 90, walletImpact: { currentValue: 150, unrealizedProfitLoss: -750, totalCost: 900, fxImpact: 0 } };
  const rt = t212Routes();
  rt[0] = [/t212\.test\/api\/v0\/equity\/positions/, () => reply([bio])];
  const oud = kv('pos_extra');
  setKv('pos_extra', { BIO: { price: 100, qty: 10, isin: 'US000000BIO1' } });
  routes = rt;
  assert.match((await jsonOf(await req('/api/run', { method: 'POST' }))).message, /afwijkende waarde/);
  const pe = JSON.parse(kv('pos_extra'));
  assert.equal(pe.BIO.price, 100, 'de oude koers blijft de maatstaf');
  assert.equal(pe.BIO.twijfel.p, 15);
  pe.BIO.twijfel.n = 5; pe.BIO.twijfel.since -= 60 * MIN;
  setKv('pos_extra', pe);
  assert.match((await jsonOf(await req('/api/run', { method: 'POST' }))).message, /1 posities gemeten \(totaal €150\.00\)/);
  const na = JSON.parse(kv('pos_extra'));
  assert.equal(na.BIO.price, 15); assert.equal(na.BIO.twijfel, undefined);
  DB.db.exec("DELETE FROM intraday WHERE ticker = 'BIO'");
  setKv('pos_extra', oud || '{}');
  routes = [];
});

await test('splitsing en nieuwe ticker: geschiedenis mee aangepast, en niet twee keer (ideeën 149, 155)', async () => {
  const T = WM._test;
  assert.equal(T.splitRatio(10, 100, 20, 50), 2, '2:1');
  assert.equal(T.splitRatio(10, 10, 1, 100), 0.1, '1:10');
  assert.equal(T.splitRatio(10, 100, 20, 100), null, 'bijkoop is geen splitsing');
  assert.equal(T.splitRatio(10, 100, 10, 50), null, 'alleen koers gehalveerd is geen splitsing');
  assert.equal(T.splitRatio(0.16195461, 133.4, 0.18635759, 133.48), null, '15% bijkopen is geen splitsing');
  assert.equal(T.splitRatio(0.2356, 69, 0.2184, 69.2), null, '7% verkopen ook niet');
  assert.equal(T.splitRatio(10, 100, 12.5, 100), null, '25% bijkopen ook niet');
  assert.equal(T.splitRatio(10, 100, 15, 64), 1.5, '3:2, met een koers die intussen 4% daalde');
  const ts0 = Math.floor((Date.now() - 2 * 3600e3) / 60000) * 60000;
  DB.db.prepare('INSERT OR REPLACE INTO intraday (ts, ticker, name, value, unrealized, price, qty) VALUES (?,?,?,?,?,?,?)').run(ts0, 'SPLT', 'Splitser', 1000, 0, 100, 10);
  DB.db.prepare('INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run('2026-11-02', 'SPLT', 'Splitser', 1000, 1000, 1000, 1000, 1000, 0, 0, 1, 100);
  DB.db.prepare('INSERT OR REPLACE INTO positions (date, ticker, name, value, unrealized, qty) VALUES (?,?,?,?,?,?)').run('2026-11-02', 'SPLT', 'Splitser', 1000, 0, 10);
  const before = JSON.stringify({ SPLT: { price: 100, qty: 10, avg: 90, isin: 'NL0000SPLT1' }, OLDT: { price: 20, qty: 5, avg: 18, isin: 'NL0000NAAM1' } });
  setKv('pos_extra', before);
  setKv('corp_actions', '[]');
  const payload = [
    { instrument: { ticker: 'SPLT_EQ', name: 'Splitser', currency: 'EUR', isin: 'NL0000SPLT1' }, quantity: 20, currentPrice: 50, averagePricePaid: 45, walletImpact: { currentValue: 1000, unrealizedProfitLoss: 100, totalCost: 900, fxImpact: 0 } },
    { instrument: { ticker: 'NEWT_EQ', name: 'Nieuwe naam nv', currency: 'EUR', isin: 'NL0000NAAM1' }, quantity: 5, currentPrice: 21, averagePricePaid: 18, walletImpact: { currentValue: 105, unrealizedProfitLoss: 15, totalCost: 90, fxImpact: 0 } },
  ];
  const rt = t212Routes();
  rt[0] = [/t212\.test\/api\/v0\/equity\/positions/, reply(payload)];
  routes = rt;
  // Geschiedenis van de oude ticker, om de verhuizing te kunnen zien
  DB.db.prepare('INSERT OR REPLACE INTO intraday (ts, ticker, name, value, unrealized, price, qty) VALUES (?,?,?,?,?,?,?)').run(ts0, 'OLDT', 'Oude naam nv', 100, 0, 20, 5);
  setKv('rs_OLDT', JSON.stringify({ symbol: 'OLDT', updated: '2026-11-01T10:00:00' }));
  const r = await jsonOf(await req('/api/run', { method: 'POST' }));
  assert.match(r.message, /Splitsing SPLT 2:1/);
  assert.match(r.message, /OLDT heet nu NEWT/);
  const row = DB.db.prepare('SELECT price, qty FROM intraday WHERE ts = ? AND ticker = ?').get(ts0, 'SPLT');
  assert.equal(row.price, 50, 'oude koers gehalveerd');
  assert.equal(row.qty, 20, 'oud aantal verdubbeld');
  assert.equal(DB.db.prepare("SELECT close_price AS p FROM days WHERE ticker = 'SPLT'").get().p, 50);
  assert.equal(DB.db.prepare("SELECT qty AS q FROM positions WHERE ticker = 'SPLT' AND date = '2026-11-02'").get().q, 20);
  assert.equal(DB.db.prepare("SELECT COUNT(*) AS n FROM intraday WHERE ticker = 'OLDT'").get().n, 0, 'oude ticker weg');
  assert.ok(DB.db.prepare("SELECT COUNT(*) AS n FROM intraday WHERE ticker = 'NEWT'").get().n > 0, 'onder de nieuwe ticker');
  assert.ok(kv('rs_NEWT') && !kv('rs_OLDT'), 'onderzoek mee verhuisd');
  assert.equal(JSON.parse(kv('ticker_map')).OLDT.to, 'NEWT');
  // Nog een keer met dezelfde beginstand: niets wordt opnieuw aangepast
  setKv('pos_extra', before);
  const r2 = await jsonOf(await req('/api/run', { method: 'POST' }));
  assert.ok(!/Splitsing/.test(r2.message), 'splitsing niet twee keer: ' + r2.message);
  assert.equal(DB.db.prepare('SELECT price FROM intraday WHERE ts = ? AND ticker = ?').get(ts0, 'SPLT').price, 50, 'koers niet nog eens gehalveerd');
  routes = [];
});

await test('kleine bijkoop die eerder als splitsing gold: geschiedenis wordt één keer hersteld', async () => {
  const T = WM._test;
  await T.ensureMarketTables(env);
  // Gisteren, op een meetmoment: metingen ouder dan 3 dagen ruimt de ronde zelf op, dus geen vaste datum
  const slot = Math.floor((Date.now() - 864e5) / 6e5) * 6e5, dag = T.dayOf(slot), at = T.isoLocal(slot + 51e3);
  const i = DB.db.prepare('INSERT OR REPLACE INTO intraday (ts, ticker, name, value, unrealized, price, qty) VALUES (?,?,?,?,?,?,?)');
  i.run(slot - 6e5, 'FOUT', 'Fout', 20, 0, 100, 1.15); i.run(slot, 'FOUT', 'Fout', 20, 0, 115, 1.15);
  const p = DB.db.prepare('INSERT OR REPLACE INTO ext_prices (symbol, day, price) VALUES (?,?,?)');
  p.run('FOUT', T.dayOf(slot - 864e5), 100); p.run('FOUT', dag, 115);
  setKv('corp_actions', JSON.stringify([{ key: 'a', kind: 'split', ticker: 'FOUT', ratio: 1.15, day: dag, at },
    { key: 'b', kind: 'split', ticker: 'ECHT', ratio: 2, day: dag, at }]));
  routes = t212Routes();
  await req('/api/run', { method: 'POST' });
  await req('/api/run', { method: 'POST' });
  const prijs = (t) => Math.round(DB.db.prepare("SELECT price AS p FROM intraday WHERE ticker = 'FOUT' AND ts = ?").get(t).p * 100) / 100;
  assert.equal(prijs(slot - 6e5), 115, 'van vóór de fout: hersteld');
  assert.equal(prijs(slot), 115, 'van erna: niet aangeraakt');
  const ext = DB.db.prepare("SELECT price AS p FROM ext_prices WHERE symbol = 'FOUT' ORDER BY day").all().map((x) => Math.round(x.p * 100) / 100);
  assert.deepEqual(ext, [115, 115]);
  assert.deepEqual(JSON.parse(kv('corp_actions')).map((x) => x.ticker), ['ECHT'], 'een echte splitsing blijft staan');
  DB.db.exec("DELETE FROM intraday WHERE ticker = 'FOUT'; DELETE FROM ext_prices WHERE symbol = 'FOUT'");
  setKv('corp_actions', '[]');
  routes = [];
});

await test('agenda met 60 aandelen: in porties onder de grens van 50 verzoeken, daarna is alles aan de beurt geweest', async () => {
  const T = WM._test;
  const e2 = Object.assign({}, env, { FMP_KEY: 'fmp', FINNHUB_KEY: 'fh' });
  const pos = Array.from({ length: 60 }, (_, k) => ({ instrument: { ticker: 'P' + k + '_US_EQ', name: 'Bedrijf ' + k, currency: 'USD' }, quantity: 1, currentPrice: 10, averagePricePaid: 9, walletImpact: { currentValue: 9, unrealizedProfitLoss: 0, totalCost: 9, fxImpact: 0 } }));
  const later = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
  const oud = kv('events');
  setKv('events', 'null'); setKv('events_meer', ''); setKv('src_state', '{}');
  routes = [[/equity[/]positions/, () => reply(pos)], [/history[/]dividends/, () => reply({ items: [], nextPagePath: null })],
    // De helft zit niet in het gratis abonnement van FMP
    [/earnings[?]symbol=P[0-9]*[13579]&/, () => reply({}, 402)],
    [/financialmodelingprep.*earnings[?]/, () => reply([{ date: later, epsEstimated: 1 }])], [/financialmodelingprep/, () => reply([])],
    [/calendar[/]earnings/, () => reply({ earningsCalendar: [{ date: later, epsEstimate: 2 }] })]];
  let rondes = 0, most = 0;
  do {
    calls = [];
    await req('/api/events', { method: 'POST', env: e2 });
    most = Math.max(most, calls.length); rondes++;
  } while (kv('events_meer') === '1' && rondes < 12);
  const ev = JSON.parse(kv('events'));
  console.log('       ' + rondes + ' rondes, hoogstens ' + most + ' verzoeken');
  assert.ok(most <= 34, 'hoogstens ' + most + ' verzoeken per ronde');
  assert.equal(new Set(ev.earnings.map((x) => x.ticker)).size, pos.length, 'alle aandelen hebben een datum');
  assert.deepEqual(ev.errors, []);
  if (oud) setKv('events', oud); setKv('events_meer', '');
  routes = [];
});

await test('slimmer plannen: bezit vaker dan de volglijst, cijferdagen vooraan (idee 146)', async () => {
  const T = WM._test;
  const held = [{ ticker: 'AAPL', symbol: 'AAPL' }, { ticker: 'ASML', symbol: 'ASML' }];
  const watch = [{ ticker: 'MSFT', symbol: 'MSFT' }, { ticker: 'NVDA', symbol: 'NVDA' }];
  const rs = new Map([['MSFT', { updated: '2026-11-17T09:00:00' }], ['NVDA', { updated: '2026-11-10T09:00:00' }]]);
  const events = { earnings: [{ ticker: 'ASML', date: '2026-11-20' }, { ticker: 'MSFT', date: '2026-11-19' }], lastEarnings: [{ ticker: 'AAPL', date: '2026-11-01' }] };
  const p = T.planResearch(held, watch, rs, events, '2026-11-18');
  assert.deepEqual(p.order.slice(0, 2).sort(), ['ASML', 'MSFT'], 'cijfers binnenkort gaan voor');
  assert.ok(p.order.includes('NVDA'), 'volglijst die lang niet is bijgewerkt gaat mee');
  assert.deepEqual(p.skipped, [], 'MSFT staat vooraan, dus niet overgeslagen');
  assert.deepEqual(p.order.length, 4);
  // Zonder cijfers in de buurt: een volgaandeel van gisteren wordt overgeslagen
  const p2 = T.planResearch(held, watch, rs, { earnings: [], lastEarnings: [] }, '2026-11-18');
  assert.deepEqual(p2.skipped, ['MSFT']);
  assert.deepEqual(p2.order, ['AAPL', 'ASML', 'NVDA']);
  // Net na de cijfers blijft een aandeel vooraan
  const p3 = T.planResearch(held, [], new Map(), { lastEarnings: [{ ticker: 'ASML', date: '2026-11-17' }] }, '2026-11-18');
  assert.deepEqual(p3.order, ['ASML', 'AAPL']);
  assert.deepEqual(T.uniqTasks(['a', 'b', 'a']), ['a', 'b']);
});

await test('marktnieuws: Finnhub aan zijn limiet, dan Alpha Vantage (idee 153)', async () => {
  setKv('src_health', '{}');
  setKv('av_calls', '{}');
  setKv('mkt_queue', JSON.stringify(['fhnews']));
  routes = [
    [/finnhub\.io\/api\/v1\/news/, reply({ error: 'limit' }, 429)],
    [/alphavantage\.co\/query/, (u) => {
      assert.match(u, /function=NEWS_SENTIMENT/);
      return reply({ feed: [{ title: 'Beurzen hoger', url: 'https://nieuws.test/1', time_published: '20261118T090000', source: 'AV', summary: 'Kort', ticker_sentiment: [{ ticker: 'AAPL' }] }] });
    }],
  ];
  const e = Object.assign(Object.create(env), { FINNHUB_KEY: 'fh', ALPHAVANTAGE_KEY: 'av' });
  const r = await jsonOf(await req('/api/market', { method: 'POST', env: e }));
  assert.equal(r.ok, true, JSON.stringify(r));
  const news = JSON.parse(kv('market_news'));
  assert.match(news.source, /Alpha Vantage/);
  assert.equal(news.items[0].headline, 'Beurzen hoger');
  assert.equal(news.items[0].related, 'AAPL');
  const hp = (await jsonOf(await req('/api/health'))).health;
  assert.match(hp.sources.finnhub.backup, /Alpha Vantage/);
  // Zonder reserve-sleutel blijft het bij een uitleg bij de bron
  setKv('mkt_queue', JSON.stringify(['fhnews']));
  setKv('src_health', '{}');
  await req('/api/market', { method: 'POST', env: Object.assign(Object.create(env), { FINNHUB_KEY: 'fh' }) });
  assert.match(JSON.parse(kv('ext_errors')).marketnews.msg, /Polygon|Marketaux/);
  routes = [];
  setKv('mkt_queue', '[]');
});

await test('marktnieuws: Finnhub aan zijn limiet, dan Polygon, dan Marketaux; Alpha Vantage blijft over', async () => {
  setKv('src_health', '{}');
  setKv('av_calls', '{}');
  setKv('mx_calls', '{}');
  setKv('mkt_queue', ['fhnews']);
  const d1 = new Date(Date.now() - 864e5).toISOString().slice(0, 19) + 'Z';
  routes = [
    [/finnhub\.io\/api\/v1\/news/, reply({ error: 'limit' }, 429)],
    [/api\.massive\.com\/v2\/reference\/news/, (u, init) => {
      assert.equal(init.headers.Authorization, 'Bearer pg', 'sleutel in de kop, niet in het adres');
      assert.ok(!/apiKey=/.test(u));
      return reply({ status: 'OK', results: [{ title: 'Markt stijgt', article_url: 'https://nieuws.test/p1', published_utc: d1, publisher: { name: 'Polygon-bron' }, description: 'Kort', tickers: ['AAPL', 'MSFT'] }] });
    }],
  ];
  const e = Object.assign(Object.create(env), { FINNHUB_KEY: 'fh', POLYGON_KEY: 'pg', MARKETAUX_KEY: 'mx', ALPHAVANTAGE_KEY: 'av' });
  await req('/api/market', { method: 'POST', env: e });
  let news = JSON.parse(kv('market_news'));
  assert.match(news.source, /Polygon/);
  assert.equal(news.items[0].related, 'AAPL,MSFT');
  assert.equal(news.items[0].source, 'Polygon-bron');
  assert.ok(!calls.some((c) => /alphavantage|marketaux/.test(c.url)), 'de volgende reserves zijn niet nodig');
  assert.match(JSON.parse(kv('src_health')).finnhub.backup, /Polygon/);
  // Polygon ook stuk: Marketaux (3 berichten per verzoek, binnen het eigen dagbudget)
  setKv('src_health', '{}');
  setKv('mkt_queue', ['fhnews']);
  routes = [
    [/finnhub\.io\/api\/v1\/news/, reply({ error: 'limit' }, 429)],
    [/api\.massive\.com/, reply({ status: 'ERROR' }, 500)],
    [/api\.marketaux\.com\/v1\/news\/all/, (u) => {
      assert.match(u, /countries=us/);
      return reply({ meta: { found: 1, returned: 1 }, data: [{ title: 'Rente daalt', url: 'https://nieuws.test/m1', published_at: d1, source: 'nieuws.test', description: 'Kort', entities: [{ symbol: 'JPM', sentiment_score: 0.4 }] }] });
    }],
  ];
  await req('/api/market', { method: 'POST', env: e });
  news = JSON.parse(kv('market_news'));
  assert.match(news.source, /Marketaux/);
  assert.equal(news.items[0].related, 'JPM');
  assert.equal(JSON.parse(kv('mx_calls')).n, 1);
  assert.ok(!calls.some((c) => /alphavantage/.test(c.url)));
  routes = [];
  setKv('mkt_queue', '[]');
  setKv('src_health', '{}');
});

await test('koershistorie: Twelve Data uit, dan Tiingo; anders Polygon; Europese symbolen niet', async () => {
  const e2 = Object.assign({}, env, { FMP_KEY: 'fmp', TWELVEDATA_KEY: 'td', TIINGO_KEY: 'ti', POLYGON_KEY: 'pg', ALPHAVANTAGE_KEY: 'av' });
  setKv('src_health', { twelvedata: { fails: 3, until: Date.now() + 3600e3 } });
  setKv('eod_unavailable', []);
  setKv('tiingo_calls', '{}');
  setKv('mkt_queue', ['eod:LMT']);
  routes = [[/financialmodelingprep/, reply({ 'Error Message': 'Premium' }, 402)],
    [/api\.tiingo\.com\/tiingo\/daily\/lmt\/prices/, (u, init) => {
      assert.equal(init.headers.Authorization, 'Token ti');
      assert.match(u, /startDate=\d{4}-\d{2}-\d{2}/);
      return reply([{ date: '2026-11-13T00:00:00.000Z', close: 470, adjClose: 469.5 }, { date: '2026-11-14T00:00:00.000Z', close: 472, adjClose: 472 }]);
    }]];
  await req('/api/market', { method: 'POST', env: e2 });
  const rows = DB.db.prepare('SELECT day, price FROM ext_prices WHERE symbol = ? ORDER BY day').all('LMT');
  assert.equal(rows.length, 2, JSON.stringify(rows));
  assert.equal(rows[0].price, 469.5, 'gecorrigeerde slotkoers');
  assert.match(JSON.parse(kv('src_health')).fmp.backup, /Tiingo/);
  assert.ok(!calls.some((c) => /twelvedata|alphavantage|massive/.test(c.url)), 'Twelve Data staat uit, de rest is niet nodig');
  assert.equal(JSON.parse(kv('tiingo_calls')).n, 1);
  // Alleen Polygon: de aandelenklasse gaat met een punt (BRK.B)
  setKv('src_health', {});
  setKv('mkt_queue', ['eod2:BRK-B']);
  routes = [[/api\.massive\.com\/v2\/aggs\/ticker\/BRK\.B\/range\/1\/day\//, reply({ status: 'OK', results: [{ t: Date.UTC(2026, 10, 13, 5), c: 480.5 }, { t: Date.UTC(2026, 10, 14, 5), c: 482 }] })]];
  const e3 = Object.assign({}, env, { POLYGON_KEY: 'pg' });
  await req('/api/market', { method: 'POST', env: e3 });
  const r2 = DB.db.prepare('SELECT day, price FROM ext_prices WHERE symbol = ? ORDER BY day').all('BRK-B');
  assert.deepEqual(r2.map((r) => r.day), ['2026-11-13', '2026-11-14']);
  assert.match(JSON.parse(kv('src_health')).fmp.backup, /Polygon/);
  // Een Europees symbool kennen Tiingo en Polygon niet: dan geen verzoek
  setKv('mkt_queue', ['eod2:ASML.AS']);
  calls = [];
  routes = [];
  await req('/api/market', { method: 'POST', env: Object.assign({}, e3, { TIINGO_KEY: 'ti' }) });
  assert.ok(!calls.some((c) => /massive|tiingo/.test(c.url)), JSON.stringify(calls.map((c) => c.url)));
  assert.equal(JSON.parse(kv('mkt_queue')).length, 0, 'taak afgerond, niet eindeloos opnieuw');
  setKv('src_health', {});
});

await test('aanvulling zonder Alpha Vantage: nieuws van Polygon, kwartaalwinst en Form 4 van de SEC, analisten van FMP', async () => {
  const e2 = Object.assign({}, env, { POLYGON_KEY: 'pg', SEC_CONTACT: 'iemand@example.com', FMP_KEY: 'fmp', ALPHAVANTAGE_KEY: 'av' });
  setKv('src_health', {});
  setKv('fmp_opinion_denied', '');
  setKv('av_calls', '{}');
  setKv('rs_NOC', {});
  setKv('sec_cik', { NOC: '0001133421' });
  setKv('mkt_queue', ['alt:NOC', 'av:NOC']);
  const d1 = new Date(Date.now() - 864e5).toISOString().slice(0, 19) + 'Z', day1 = d1.slice(0, 10);
  const art = (n, s) => ({ title: 'NOC bericht ' + n, article_url: 'https://nieuws.test/noc' + n, published_utc: d1, publisher: { name: 'Bron' }, tickers: ['NOC'], insights: [{ ticker: 'NOC', sentiment: s }] });
  const f4 = '<?xml version="1.0"?><ownershipDocument><reportingOwner><reportingOwnerId><rptOwnerCik>1</rptOwnerCik><rptOwnerName>Doe Jane</rptOwnerName></reportingOwnerId></reportingOwner>' +
    '<nonDerivativeTable><nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle><transactionDate><value>' + day1 + '</value></transactionDate>' +
    '<transactionCoding><transactionFormType>4</transactionFormType><transactionCode>P</transactionCode></transactionCoding><transactionAmounts><transactionShares><value>100</value></transactionShares>' +
    '<transactionPricePerShare><value>500.25</value></transactionPricePerShare><transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>' +
    '<postTransactionAmounts><sharesOwnedFollowingTransaction><value>1100</value></sharesOwnedFollowingTransaction></postTransactionAmounts></nonDerivativeTransaction></nonDerivativeTable></ownershipDocument>';
  routes = [
    [/api\.massive\.com\/v2\/reference\/news\?ticker=NOC/, reply({ status: 'OK', results: [art(1, 'positive'), art(2, 'negative'), art(3, 'positive')] })],
    [/companyconcept\/CIK0001133421\/us-gaap\/EarningsPerShareDiluted/, (u, init) => {
      assert.match(init.headers['User-Agent'], /iemand@example\.com/);
      return reply({ units: { 'USD/shares': [{ end: '2026-06-30', val: 6.1, frame: 'CY2026Q2' }, { end: '2026-09-30', val: 7, frame: 'CY2026Q3' }, { end: '2025-12-31', val: 25, frame: 'CY2025', fp: 'FY' }] } });
    }],
    [/submissions\/CIK0001133421\.json/, reply({ filings: { recent: { form: ['4', '10-Q', '4'], filingDate: [day1, day1, '2020-01-01'], accessionNumber: ['0001-26-000001', '0001-26-000002', '0001-20-000003'], primaryDocument: ['xslF345X05/form4.xml', 'q.htm', 'old.xml'] } } })],
    [/Archives\/edgar\/data\/1133421\/000126000001\/form4\.xml/, reply(f4)],
    [/financialmodelingprep.*grades-consensus/, reply([{ symbol: 'NOC', strongBuy: 2, buy: 8, hold: 6, sell: 1, strongSell: 0 }])],
    [/financialmodelingprep.*price-target-consensus/, reply([{ symbol: 'NOC', targetHigh: 700, targetLow: 450, targetConsensus: 610, targetMedian: 600 }])],
  ];
  const r = await jsonOf(await req('/api/market', { method: 'POST', env: e2 }));
  assert.equal(r.ok, true, JSON.stringify(r));
  const R = JSON.parse(kv('rs_NOC'));
  assert.deepEqual(R.src, { news: 'polygon', sent: 'polygon', eps: 'sec', insider: 'sec', rec: 'fmp', target: 'fmp' }, JSON.stringify(R.src));
  assert.equal(R.news.length, 3);
  assert.ok(Math.abs(R.sent.bull - 2 / 3) < 1e-9);
  assert.deepEqual(R.eps.map((x) => [x.period, x.actual, x.estimate]), [['2026-09-30', 7, null], ['2026-06-30', 6.1, null]]);
  assert.deepEqual(R.insider[0], { name: 'Doe Jane', date: day1, code: 'P', change: 100, price: 500.25, shares: 1100 });
  assert.equal(R.insider.length, 1, 'oude meldingen niet opgehaald');
  assert.equal(R.rec[0].b, 8);
  assert.equal(R.target.mean, 610);
  assert.equal(R.target.low, 450);
  assert.ok(!calls.some((c) => /alphavantage/.test(c.url)), 'Alpha Vantage hoeft niets meer');
  assert.ok(!calls.some((c) => /old\.xml/.test(c.url)), 'meldingen ouder dan een half jaar niet');
  // Nogmaals vandaag: niets meer te doen, en FMP pas over een week weer
  calls = [];
  setKv('mkt_queue', ['alt:NOC']);
  await req('/api/market', { method: 'POST', env: e2 });
  assert.equal(calls.filter((c) => !/t212/.test(c.url)).length, 0, JSON.stringify(calls.map((c) => c.url)));
  routes = [];
  setKv('mkt_queue', '[]');
});

await test('profiel en planning zonder FMP en Finnhub: Polygon, met de reserves in de rij', async () => {
  setKv('src_health', {});
  setKv('mkt_queue', ['profile:NOC']);
  routes = [[/api\.massive\.com\/v3\/reference\/tickers\/NOC/, reply({ status: 'OK', results: { name: 'Northrop Grumman', market_cap: 7e10, sic_code: '3812', sic_description: 'Search, detection and navigation systems', primary_exchange: 'XNYS', currency_name: 'usd', locale: 'us', type: 'CS', cik: '0001133421', total_employees: 100000, list_date: '1981-01-01' } })]];
  const e2 = Object.assign({}, env, { POLYGON_KEY: 'pg' });
  await req('/api/market', { method: 'POST', env: e2 });
  const p = JSON.parse(DB.db.prepare('SELECT data FROM ext_profile WHERE symbol = ?').get('NOC').data);
  assert.equal(p.source, 'Polygon');
  assert.equal(p.sector, 'Industrials');
  assert.equal(p.currency, 'USD');
  assert.equal(p.marketCap, 7e10);
  const T = WM._test;
  assert.equal(T.usSym('BRK-B'), true);
  assert.equal(T.usSym('AAPL'), true);
  assert.equal(T.usSym('ASML.AS'), false);
  assert.equal(T.usSym('VOD.L'), false);
  assert.equal(T.sicSector(7372), 'Technology');
  assert.equal(T.sicSector(2834), 'Healthcare');
  assert.equal(T.sicSector(9999), null);
  // Planning: zonder FMP en Finnhub komen profiel, koershistorie, marktnieuws en de aanvulling via de reserves
  const e3 = Object.assign({}, env, { POLYGON_KEY: 'pg', TIINGO_KEY: 'ti', MARKETAUX_KEY: 'mx' });
  setKv('mkt_planned', '');
  await T.planMarket(e3);
  const q = JSON.parse(kv('mkt_queue'));
  assert.ok(q.includes('fhnews'), JSON.stringify(q));
  assert.ok(q.includes('profile:GOED') && q.includes('eod:AAPL') && q.includes('alt:AAPL'), JSON.stringify(q));
  assert.ok(!q.some((t) => t.startsWith('av:')), 'zonder Alpha Vantage-sleutel geen av-taken');
  routes = [];
  setKv('mkt_queue', '[]');
  setKv('src_health', {});
});

await test('sleutels van Tiingo, Polygon en Marketaux testen zonder ze te laten zien', async () => {
  routes = [
    [/api\.tiingo\.com\/tiingo\/daily\/aapl/, (u, init) => (init.headers.Authorization === 'Token goed-ti' ? reply({ ticker: 'AAPL', name: 'Apple' }) : reply({ detail: 'Invalid token.' }, 401))],
    [/api\.massive\.com\/v2\/aggs\/ticker\/AAPL\/prev/, (u, init) => (init.headers.Authorization === 'Bearer goed-pg' ? reply({ status: 'OK', results: [{ c: 230 }] }) : reply({ status: 'ERROR' }, 401))],
    [/api\.marketaux\.com/, (u) => (/goed-mx/.test(u) ? reply({ meta: {}, data: [] }) : reply({ error: { code: 'invalid_api_token' } }, 401))],
  ];
  for (const [name, good] of [['TIINGO_KEY', 'goed-ti'], ['POLYGON_KEY', 'goed-pg'], ['MARKETAUX_KEY', 'goed-mx']]) {
    let r = await jsonOf(await req('/api/keytest', { method: 'POST', body: { name, value: good } }));
    assert.equal(r.result.state, 'ok', name + ': ' + JSON.stringify(r.result));
    assert.ok(!JSON.stringify(r).includes(good));
    r = await jsonOf(await req('/api/keytest', { method: 'POST', body: { name, value: 'fout-' + name } }));
    assert.equal(r.result.state, 'fout', name + ': ' + JSON.stringify(r.result));
  }
  // De Worker telt Tiingo en Marketaux tegen hun eigen dagbudget
  const day = WM._test.parts(new Date()).day;
  setKv('tiingo_calls', { day, n: 450, hour: 'x', h: 0 });
  setKv('mx_calls', { day, n: 90 });
  const b = await WM._test.budgetInfo(env);
  const byId = Object.fromEntries(b.sources.map((x) => [x.src, x]));
  assert.equal(byId.tiingo.used, 450);
  assert.equal(byId.tiingo.pct, 0.5);
  assert.equal(byId.marketaux.pct, 1);
  assert.equal(byId.polygon.per, 'minuut');
  routes = [];
});

await test('OpenFIGI: ISIN naar beurzen; Amerikaanse bronnen alleen voor effecten die in de VS noteren', async () => {
  const T = WM._test;
  setKv('src_health', {});
  setKv('figi', {});
  setKv('pos_extra', { AAPL: { isin: 'US0378331005', t212: 'AAPL_US_EQ' }, RAND: { isin: 'NL0000379121', t212: 'RANDa_EQ' }, VUAG: { isin: 'IE00BFMXXD54', t212: 'VUAGl_EQ' }, ONB: { isin: 'XS0000000001' } });
  setKv('mkt_queue', ['figi']);
  routes = [[/api\.openfigi\.com\/v3\/mapping/, (u, init) => {
    assert.equal(init.method, 'POST');
    assert.ok(!init.headers['X-OPENFIGI-APIKEY'], 'zonder sleutel geen sleutelkop');
    const jobs = JSON.parse(init.body);
    assert.ok(jobs.every((j) => j.idType === 'ID_ISIN'));
    return reply(jobs.map((j) => ({
      US0378331005: { data: [{ figi: 'BBG000B9XRY4', name: 'APPLE INC', ticker: 'AAPL', exchCode: 'US', securityType: 'Common Stock', securityType2: 'Common Stock' }, { ticker: 'APC', exchCode: 'GY', name: 'APPLE INC', securityType: 'Common Stock' }] },
      NL0000379121: { data: [{ name: 'RANDSTAD NV', ticker: 'RAND', exchCode: 'NA', securityType: 'Common Stock', securityType2: 'Common Stock' }] },
      IE00BFMXXD54: { data: [{ name: 'VANGUARD S&P 500 UCITS ETF', ticker: 'VUAG', exchCode: 'LN', securityType: 'ETP', securityType2: 'Mutual Fund' }] },
      XS0000000001: { warning: 'No identifier found.' },
    })[j.idValue]));
  }]];
  await req('/api/market', { method: 'POST' });
  const map = JSON.parse(kv('figi'));
  assert.equal(map.US0378331005.us, 'AAPL');
  assert.deepEqual(map.US0378331005.ex, [['US', 'AAPL'], ['GY', 'APC']]);
  assert.equal(map.US0378331005.de, 'APC', 'Duitse ticker (ook die van gettex)');
  assert.equal(map.NL0000379121.de, null);
  assert.equal(map.NL0000379121.us, null, 'Randstad noteert niet in de VS');
  assert.equal(map.IE00BFMXXD54.fund, true, 'ETP is een fonds');
  assert.equal(map.XS0000000001.none, true);
  const fs = JSON.parse(kv('figi_sym'));
  assert.equal(fs.RAND.us, null);
  assert.equal(fs.VUAG.fund, true);
  assert.deepEqual(fs.AAPL.ex, ['US', 'GY']);
  assert.equal(fs.AAPL.de, 'APC');
  const e2 = Object.create(env);
  assert.equal(await T.usTicker(e2, 'AAPL'), 'AAPL');
  assert.equal(await T.usTicker(e2, 'RAND'), null, 'geen Amerikaanse bron voor Randstad');
  assert.equal(await T.usTicker(e2, 'ONB'), 'ONB', 'onbekend bij OpenFIGI: de oude regel');
  assert.equal(await T.usTicker(e2, 'WATCH'), 'WATCH', 'volglijst zonder ISIN: de oude regel');
  // Tiingo vraagt niet naar Randstad (anders kreeg je een Amerikaans bedrijf met dezelfde letters)
  calls = [];
  routes = [];
  setKv('mkt_queue', ['eod2:RAND']);
  await req('/api/market', { method: 'POST', env: Object.assign({}, env, { TIINGO_KEY: 'ti', POLYGON_KEY: 'pg' }) });
  assert.ok(!calls.some((c) => /tiingo|massive/.test(c.url)), JSON.stringify(calls.map((c) => c.url)));
  // Een tweede keer vandaag: niets te doen
  calls = [];
  setKv('mkt_queue', ['figi']);
  await req('/api/market', { method: 'POST' });
  assert.ok(!calls.some((c) => /openfigi/.test(c.url)), 'binnen 30 dagen niet opnieuw');
  // Een regel van voor de Duitse ticker wordt meteen opnieuw gevraagd
  const old = JSON.parse(kv('figi'));
  delete old.US0378331005.de;
  setKv('figi', old);
  calls = [];
  routes = [[/api\.openfigi\.com\/v3\/mapping/, (u, init) => reply(JSON.parse(init.body).map(() => ({ data: [{ name: 'APPLE INC', ticker: 'AAPL', exchCode: 'US', securityType: 'Common Stock' }, { ticker: 'APC', exchCode: 'GR' }] })))]];
  setKv('mkt_queue', ['figi']);
  await req('/api/market', { method: 'POST' });
  assert.equal(calls.filter((c) => /openfigi/.test(c.url)).length, 1, 'oude regel zonder Duitse ticker: opnieuw');
  assert.equal(JSON.parse(kv('figi')).US0378331005.de, 'APC', 'GR gaat voor');
  // Te veel verzoeken: korte pauze, niets overschreven
  setKv('figi', {});
  setKv('mkt_queue', ['figi']);
  routes = [[/api\.openfigi\.com/, reply({ error: 'Too many requests' }, 429)]];
  await req('/api/market', { method: 'POST' });
  const h = JSON.parse(kv('src_health')).openfigi;
  assert.ok(h && h.minute === true && h.until > Date.now(), JSON.stringify(h));
  assert.equal(JSON.parse(kv('figi_sym')).RAND.us, null, 'de vorige korte vorm blijft staan');
  // Met sleutel: grotere partij en de sleutel in de kop
  setKv('src_health', {});
  setKv('mkt_queue', ['figi']);
  routes = [[/api\.openfigi\.com/, (u, init) => { assert.equal(init.headers['X-OPENFIGI-APIKEY'], 'of'); return reply(JSON.parse(init.body).map(() => ({ warning: 'No identifier found.' }))); }]];
  await req('/api/market', { method: 'POST', env: Object.assign({}, env, { OPENFIGI_KEY: 'of' }) });
  assert.ok(calls.some((c) => /openfigi/.test(c.url)));
  routes = [];
  setKv('figi', {}); setKv('figi_sym', {}); setKv('pos_extra', {}); setKv('src_health', {}); setKv('mkt_queue', '[]');
});

await test('GDELT: nieuws per aandeel op bedrijfsnaam en marktnieuws, zonder sleutel; uit te zetten', async () => {
  const T = WM._test;
  assert.equal(T.gdeltName('Randstad N.V.'), 'Randstad');
  assert.equal(T.gdeltName('Apple Inc.'), 'Apple');
  assert.equal(T.gdeltName('The Coca-Cola Company'), 'Coca-Cola');
  assert.equal(T.gdeltName('Co'), null, 'te kort: geen zoekvraag');
  await T.ensureMarketTables(env);
  DB.db.prepare('INSERT OR REPLACE INTO ext_profile (symbol, data, updated) VALUES (?,?,?)').run('RAND', JSON.stringify({ name: 'Randstad N.V.' }), '2026-01-01');
  setKv('figi_sym', { RAND: { us: null, fund: false, ex: ['NA'] } });
  setKv('src_health', {});
  setKv('settings', {});
  setKv('rs_RAND', {});
  const seen = (d) => new Date(Date.now() - d * 864e5).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  routes = [[/api\.gdeltproject\.org\/api\/v2\/doc\/doc/, (u) => {
    const q = decodeURIComponent(new URL(u).searchParams.get('query'));
    assert.match(q, /"Randstad"/);
    assert.match(u, /mode=ArtList/);
    assert.match(u, /format=json/);
    return reply({ articles: [
      { url: 'https://nieuws.test/r1', title: 'Randstad ziet minder vraag naar uitzendkrachten', seendate: seen(1), domain: 'nieuws.test', language: 'Dutch', sourcecountry: 'Netherlands' },
      { url: 'http://onveilig.test/r2', title: 'Zonder https', seendate: seen(1), domain: 'onveilig.test' },
      { url: 'https://nieuws.test/r3', title: 'Randstad koopt bureau', seendate: seen(3), domain: 'nieuws.test' },
    ] });
  }]];
  setKv('mkt_queue', ['alt:RAND']);
  await req('/api/market', { method: 'POST', env: Object.assign({}, env, { POLYGON_KEY: 'pg' }) });
  const R = JSON.parse(kv('rs_RAND'));
  assert.equal(R.src.news, 'gdelt');
  assert.equal(R.news.length, 2, 'alleen https-links');
  assert.equal(R.news[0].headline, 'Randstad ziet minder vraag naar uitzendkrachten');
  assert.equal(R.news[0].source, 'nieuws.test');
  assert.ok(!R.sent, 'GDELT geeft geen stemming per aandeel');
  assert.ok(!calls.some((c) => /massive/.test(c.url)), 'Polygon niet gevraagd: Randstad noteert niet in de VS');
  // Marktnieuws: Finnhub aan zijn limiet, geen andere sleutels: GDELT met het thema aandelenmarkt
  setKv('mkt_queue', ['fhnews']);
  routes = [
    [/finnhub\.io\/api\/v1\/news/, reply({ error: 'limit' }, 429)],
    [/api\.gdeltproject\.org/, (u) => { assert.match(decodeURIComponent(u), /theme:ECON_STOCKMARKET/); return reply({ articles: [{ url: 'https://nieuws.test/m1', title: 'Beurzen hoger', seendate: seen(0.2), domain: 'nieuws.test' }] }); }],
  ];
  await req('/api/market', { method: 'POST', env: Object.assign({}, env, { FINNHUB_KEY: 'fh' }) });
  const mn = JSON.parse(kv('market_news'));
  assert.match(mn.source, /GDELT/);
  assert.equal(mn.items[0].headline, 'Beurzen hoger');
  assert.match(JSON.parse(kv('src_health')).finnhub.backup, /GDELT/);
  // GDELT vraagt om rustiger aan te doen (platte tekst): korte pauze, geen fout op de site
  setKv('src_health', {});
  setKv('mkt_queue', ['fhnews']);
  routes = [[/api\.gdeltproject\.org/, reply('Please limit requests to one every 5 seconds.')]];
  await req('/api/market', { method: 'POST' });
  assert.equal(JSON.parse(kv('src_health')).gdelt.minute, true);
  // Uitgezet in de instellingen: geen verzoek naar GDELT
  setKv('src_health', {});
  setKv('settings', { features: { gdelt: false } });
  setKv('rs_RAND', {});
  setKv('mkt_queue', ['alt:RAND', 'fhnews']);
  calls = [];
  routes = [];
  await req('/api/market', { method: 'POST' });
  assert.ok(!calls.some((c) => /gdeltproject/.test(c.url)), JSON.stringify(calls.map((c) => c.url)));
  setKv('settings', {}); setKv('figi_sym', {}); setKv('src_health', {}); setKv('mkt_queue', '[]');
  routes = [];
});

await test('sleutel van OpenFIGI testen', async () => {
  routes = [[/api\.openfigi\.com/, (u, init) => (init.headers['X-OPENFIGI-APIKEY'] === 'goed-of' ? reply([{ data: [{ ticker: 'AAPL', exchCode: 'US' }] }]) : reply({ error: 'Invalid API key.' }, 401))]];
  let r = await jsonOf(await req('/api/keytest', { method: 'POST', body: { name: 'OPENFIGI_KEY', value: 'goed-of' } }));
  assert.equal(r.result.state, 'ok', JSON.stringify(r));
  r = await jsonOf(await req('/api/keytest', { method: 'POST', body: { name: 'OPENFIGI_KEY', value: 'fout-of' } }));
  assert.equal(r.result.state, 'fout');
  routes = [];
});

await test('budget per bron en databasegrootte (ideeën 151, 152)', async () => {
  const T = WM._test;
  const day = T.parts(new Date()).day;
  setKv('api_calls', JSON.stringify({ [day]: { finnhub: 42, sec: 3 } }));
  setKv('fmp_calls', JSON.stringify({ day, n: 200 }));
  setKv('av_calls', JSON.stringify({ day, n: 25 }));
  const b = await T.budgetInfo(env);
  const byId = Object.fromEntries(b.sources.map((x) => [x.src, x]));
  assert.equal(byId.fmp.used, 200);
  assert.equal(byId.fmp.limit, 250);
  assert.ok(byId.fmp.pct > 0.8 && byId.fmp.pct <= 1);
  assert.equal(byId.alphavantage.used, 25);
  assert.equal(byId.alphavantage.pct, 1);
  assert.equal(byId.finnhub.used, 42);
  assert.equal(byId.finnhub.pct, null, 'per minuut: geen dagdeel');
  // Databasegrootte: schatting plus opruimen van oud nieuws
  DB.db.prepare('INSERT OR IGNORE INTO news_hist (tk, t, headline, source, url, summary) VALUES (?,?,?,?,?,?)')
    .run('OUDX', Date.now() - 500 * 864e5, 'Heel oud bericht', 'Test', 'https://nieuws.test/oud', 'oud');
  const before = DB.db.prepare("SELECT COUNT(*) AS n FROM news_hist WHERE tk = 'OUDX'").get().n;
  assert.equal(before, 1);
  const d = await T.dbWatch(env, true);
  assert.ok(d.bytes > 0 && d.limit === 500e6 && d.pct >= 0);
  assert.ok(d.tables.intraday.rows > 0);
  assert.equal(DB.db.prepare("SELECT COUNT(*) AS n FROM news_hist WHERE tk = 'OUDX'").get().n, 0, 'nieuws ouder dan 400 dagen is opgeruimd');
  assert.match(d.cleaned, /nieuwsregels/);
  const st = (await jsonOf(await req('/api/status'))).status;
  assert.ok(st.db.bytes > 0, 'statuspagina kent de grootte');
  assert.ok(st.budgets.sources.length >= 5);
});

await test('reservekopie in R2: dag en week, bewaartermijn en voorbeeld (idee 150)', async () => {
  const T = WM._test;
  const store = new Map();
  const R2 = {
    put: async (k, v) => { store.set(k, { body: String(v), size: String(v).length, uploaded: new Date() }); },
    get: async (k) => (store.has(k) ? { text: async () => store.get(k).body } : null),
    delete: async (k) => { store.delete(k); },
    list: async (o) => ({ objects: [...store.keys()].filter((k) => k.startsWith((o && o.prefix) || '')).sort().map((k) => ({ key: k, size: store.get(k).size, uploaded: store.get(k).uploaded })) }),
  };
  // Zonder binding gebeurt er niets
  assert.equal(await T.r2Backup(env, new Date('2026-11-18T05:17:00Z')), null);
  assert.equal((await T.r2Info(env)).on, false);
  const e = Object.assign(Object.create(env), { BACKUP: R2 });
  setKv('r2_last', '');
  // Een zondag: dag- én weekkopie
  assert.equal(await T.r2Backup(e, new Date('2026-11-22T05:17:00Z')), '2026-11-22');
  assert.ok(store.has('dag/2026-11-22.json') && store.has('week/2026-11-22.json'));
  // Dezelfde dag nog eens: niets nieuws
  assert.equal(await T.r2Backup(e, new Date('2026-11-22T06:17:00Z')), null);
  assert.equal(store.size, 2);
  // Tien dagen achter elkaar: 7 dagkopieën blijven over
  for (let i = 1; i <= 10; i++) { setKv('r2_last', ''); await T.r2Backup(e, new Date('2026-12-' + String(i).padStart(2, '0') + 'T05:17:00Z')); }
  const info = await T.r2Info(e);
  assert.equal(info.on, true);
  assert.equal(info.copies.filter((c) => c.kind === 'dag').length, 7, 'zeven dagkopieën');
  assert.ok(info.copies.filter((c) => c.kind === 'week').length <= 4);
  // Voorbeeld: wat zit erin, zonder iets terug te zetten
  const key = info.copies.find((c) => c.kind === 'dag').key;
  const weeksNow = DB.db.prepare('SELECT COUNT(*) AS n FROM weeks').get().n;
  const pv = (await T.r2Preview(e, key)).preview;
  assert.equal(pv.key, key);
  assert.ok(pv.bytes > 10);
  const wk = pv.tables.find((t) => t.table === 'weeks');
  assert.equal(wk.inDatabase, weeksNow);
  assert.equal(wk.diff, wk.inBackup - weeksNow);
  assert.equal(DB.db.prepare('SELECT COUNT(*) AS n FROM weeks').get().n, weeksNow, 'een voorbeeld verandert niets');
  await assert.rejects(() => T.r2Preview(e, 'dag/../geheim.json'), /Onbekende reservekopie/);
  await assert.rejects(() => T.r2Preview(e, 'dag/2001-01-01.json'), /niet \(meer\)/);
  // Via de API, met en zonder bucket
  const r = await jsonOf(await req('/api/r2', { env: e }));
  assert.equal(r.on, true);
  const r0 = await jsonOf(await req('/api/r2'));
  assert.equal(r0.on, false);
});

await test('taken kunnen twee keer draaien zonder schade (idee 155)', async () => {
  const snap = () => JSON.stringify({
    prices: DB.db.prepare('SELECT symbol, day, price FROM ext_prices ORDER BY symbol, day').all(),
    profiles: DB.db.prepare('SELECT symbol, data FROM ext_profile ORDER BY symbol').all(),
    perf: DB.db.prepare('SELECT day, kind, name, change FROM ext_perf ORDER BY day, kind, name').all(),
    news: DB.db.prepare('SELECT COUNT(*) AS n FROM news_hist').get(),
  });
  routes = [
    [/financialmodelingprep.*\/profile/, reply([{ symbol: 'AAPL', companyName: 'Apple', price: 230, currency: 'USD', sector: 'Technology', industry: 'Consumer Electronics', exchange: 'NASDAQ' }])],
    [/financialmodelingprep.*historical-price-eod/, reply([{ date: '2026-11-17', price: 229 }, { date: '2026-11-16', price: 228 }])],
    [/financialmodelingprep.*sector-performance-snapshot/, reply([{ sector: 'Technology', exchange: 'NASDAQ', averageChange: 0.4 }])],
    [/financialmodelingprep.*industry-performance-snapshot/, reply([{ industry: 'Consumer Electronics', exchange: 'NASDAQ', averageChange: 0.2 }])],
    [/finnhub\.io\/api\/v1\/company-news/, reply([{ datetime: Math.floor(Date.parse('2026-11-17T10:00:00Z') / 1000), headline: 'Apple bericht', source: 'Test', url: 'https://nieuws.test/idem/1', summary: 's' }])],
  ];
  const queue = ['profile:AAPL', 'eod:AAPL', 'perf:2026-11-17', 'fh:AAPL'];
  const e = Object.assign(Object.create(env), { FMP_KEY: 'fmp', FINNHUB_KEY: 'fh' });
  setKv('fmp_calls', '{}');
  setKv('src_health', '{}');
  setKv('mkt_queue', JSON.stringify(queue));
  await req('/api/market', { method: 'POST', env: e });
  const a = snap();
  setKv('mkt_queue', JSON.stringify(queue));
  await req('/api/market', { method: 'POST', env: e });
  assert.equal(snap(), a, 'tweede keer dezelfde taken geeft dezelfde gegevens');
  // Dezelfde taak staat nooit twee keer in de rij
  setKv('settings', JSON.stringify(Object.assign(JSON.parse(kv('settings') || '{}'), { watchlist: ['AAPL', 'AAPL', 'MSFT'] })));
  await req('/api/market?plan=1', { method: 'POST', env: e });
  const q = JSON.parse(kv('mkt_queue'));
  assert.equal(q.length, new Set(q).size, 'geen dubbele taken: ' + q.join(', '));
  routes = [];
  setKv('mkt_queue', '[]');
});

await test('meldingen over analisten, insiders en 13F: alleen voor je eigen posities', async () => {
  const e2 = Object.assign({}, env, { FINNHUB_KEY: 'fh', SEC_CONTACT: 'iemand@example.com' });
  await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/abc', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } });
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 0, earnings: false, insider: true, drift: 0, ratings: true } } });
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  // Tien dagen geschiedenis: toen zeiden 13 van de 18 analisten kopen
  const hist = [[day(-10), 5, 8, 4, 1, 0, 200]];
  setKv('rs_AAPL', { recHist: hist });
  setKv('rs_NVDA', { recHist: hist });
  const fh = (sym) => [
    [/finnhub\.io\/api\/v1\/company-news/, reply([])],
    [/finnhub\.io\/api\/v1\/stock\/recommendation/, reply([{ period: day(0), strongBuy: 5, buy: 11, hold: 4, sell: 1, strongSell: 0 }])],
    [/finnhub\.io\/api\/v1\/stock\/earnings/, reply([{ period: day(-20), actual: 2.1, estimate: 2, surprisePercent: 5 }])],
    [/finnhub\.io\/api\/v1\/stock\/insider-transactions/, reply({ data: [{ name: 'Voorbeeld, A.', transactionDate: day(-2), transactionCode: 'P', change: 900, transactionPrice: 210, share: 5000 }] })],
    [/finnhub\.io\/api\/v1\/stock\/price-target/, reply({ targetMean: 230, targetMedian: 232, targetHigh: 280, targetLow: 190, lastUpdated: day(0) })],
    [/finnhub\.io\/api\/v1\/news-sentiment/, reply({ sentiment: { bullishPercent: 0.6, bearishPercent: 0.4 }, companyNewsScore: 0.7, buzz: { articlesInLastWeek: 20, buzz: 1 } })],
  ];
  let pushes = [];
  const catchPush = [[/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]];
  // AAPL zit in de portefeuille: melding over de analisten en over de bestuurder die koopt
  setKv('mkt_queue', ['fh:AAPL']);
  routes = fh('AAPL').concat(catchPush);
  await req('/api/market', { method: 'POST', env: e2 });
  const rat = pushes.filter((p) => /analist/.test(p.title));
  assert.equal(rat.length, 1, JSON.stringify(pushes));
  assert.match(rat[0].title, /AAPL: 3 analisten meer positief deze week/);
  assert.match(rat[0].body, /16 van de 21 analisten kopen/);
  assert.equal(pushes.filter((p) => /bestuurder koopt/.test(p.title)).length, 1, JSON.stringify(pushes));
  // Tweede ronde dezelfde week: geen tweede melding
  pushes = [];
  setKv('mkt_queue', ['fh:AAPL']);
  routes = fh('AAPL').concat(catchPush);
  await req('/api/market', { method: 'POST', env: e2 });
  assert.equal(pushes.length, 0, 'één melding per week per aandeel: ' + JSON.stringify(pushes));
  // NVDA staat alleen op de volglijst: geen meldingen over insiders of analisten
  pushes = [];
  setKv('mkt_queue', ['fh:NVDA']);
  routes = fh('NVDA').concat(catchPush);
  await req('/api/market', { method: 'POST', env: e2 });
  assert.equal(pushes.length, 0, 'volglijst geeft geen meldingen: ' + JSON.stringify(pushes));
  assert.ok(JSON.parse(kv('rs_NVDA')).recHist.length >= 2, 'de geschiedenis wordt wel bijgehouden');
  // 13F: een grote belegger koopt bij in een aandeel dat je hebt
  pushes = [];
  setKv('mkt_queue', ['f13']);
  const fund = { form: ['13F-HR'], accessionNumber: ['0000950123-26-001234'], filingDate: [day(-1)], reportDate: [day(-40)] };
  routes = [[/submissions\/CIK/, reply({ filings: { recent: fund } })],
    [/index\.json$/, reply({ directory: { item: [{ name: 'primary_doc.xml' }, { name: 'infotable.xml' }] } })],
    [/infotable\.xml$/, reply('<informationTable><infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><value>900</value><shrsOrPrnAmt><sshPrnamt>40</sshPrnamt></shrsOrPrnAmt></infoTable></informationTable>')]].concat(catchPush);
  await req('/api/market', { method: 'POST', env: e2 });
  const f13 = pushes.filter((p) => /AAPL/.test(p.title));
  assert.ok(f13.length >= 1, 'melding over de 13F: ' + JSON.stringify(pushes));
  assert.match(f13[0].title, /Berkshire Hathaway/);
  assert.match(f13[0].body, /kwartaalopgave bij de SEC/);
});

await test('stille uren: melding in de wachtrij, daarna gebundeld verstuurd', async () => {
  ['alerts_sent', 'alert_queue', 'alert_log', 'digest_day'].forEach((k) => setKv(k, k === 'alert_queue' || k === 'alert_log' ? '[]' : '{}'));
  await req('/api/settings', { method: 'POST', body: { priceAlerts: [] } });
  await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/abc', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } });
  // Stil van 14 tot 17 uur (Amsterdamse tijd); 14:00 UTC is 15:00 plaatselijk
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5, quietFrom: 14, quietTo: 17, pfDip: 0 } } });
  const y = '2026-11-16';
  DB.db.prepare("INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(y, 'AAPL', 'Apple', 360, 360, 355, 362, 359, 7, 0.02, 80, 200);
  const pushes = [];
  routes = t212Routes().concat([[/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]]);
  await cronRun({ cron: '*/10 * * * *', scheduledTime: Date.parse('2026-11-17T14:00:00Z') });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushes.length, 0, 'tijdens de stille uren gaat er niets uit: ' + JSON.stringify(pushes));
  const a1 = await jsonOf(await req('/api/alerts'));
  assert.equal(a1.queue.length, 1, 'melding staat in de wachtrij');
  assert.equal(a1.log[0].mode, 'stille uren');
  assert.match(a1.log[0].title, /AAPL/);
  // Na de stille uren (17:30 UTC = 18:30 plaatselijk) gaat de wachtrij in één melding
  await cronRun({ cron: '*/10 * * * *', scheduledTime: Date.parse('2026-11-17T17:30:00Z') });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushes.length, 1, 'één gebundelde melding: ' + JSON.stringify(pushes));
  assert.match(pushes[0].title, /AAPL/);
  assert.equal((await jsonOf(await req('/api/alerts'))).queue.length, 0, 'wachtrij is leeg');
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5 } } });
  setKv('alerts_sent', '{}');
  setKv('alert_log', '[]');
});

await test('dagbundel: alles samen, één keer per dag vanaf het gekozen uur', async () => {
  ['alerts_sent', 'alert_queue', 'alert_log', 'digest_day'].forEach((k) => setKv(k, k === 'alert_queue' || k === 'alert_log' ? '[]' : '{}'));
  await req('/api/settings', { method: 'POST', body: { priceAlerts: [] } });
  await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/abc', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } });
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5, digest: true, digestHour: 20, pfDip: 0 } } });
  const y = '2026-11-18';
  DB.db.prepare("INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(y, 'AAPL', 'Apple', 360, 360, 355, 362, 359, 7, 0.02, 80, 200);
  // Laatste meting van gisteren: dezelfde 2 stuks voor € 360, dus vandaag (€ 400) is echt een koersstijging
  DB.db.prepare('INSERT OR REPLACE INTO intraday (ts, ticker, name, value, unrealized, price, qty) VALUES (?,?,?,?,?,?,?)').run(Date.parse('2026-11-18T20:00:00Z'), 'AAPL', 'Apple', 360, 0, 207, 2);
  const pushes = [];
  routes = t212Routes().concat([[/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]]);
  // 14:00 UTC = 15:00 plaatselijk: nog voor het bundeluur
  await cronRun({ cron: '*/10 * * * *', scheduledTime: Date.parse('2026-11-19T14:00:00Z') });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushes.length, 0, 'voor het bundeluur gaat er niets uit: ' + JSON.stringify(pushes));
  assert.equal((await jsonOf(await req('/api/alerts'))).queue.length, 1);
  // 19:10 UTC = 20:10 plaatselijk
  await cronRun({ cron: '*/10 * * * *', scheduledTime: Date.parse('2026-11-19T19:10:00Z') });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushes.length, 1, 'de dagbundel gaat één keer uit');
  // Nog een melding op dezelfde dag wacht tot morgen
  setKv('alerts_sent', '{}');
  await cronRun({ cron: '*/10 * * * *', scheduledTime: Date.parse('2026-11-19T19:40:00Z') });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushes.length, 1, 'niet twee bundels op één dag');
  assert.equal((await jsonOf(await req('/api/alerts'))).queue.length, 1, 'de nieuwe melding wacht');
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5 } } });
  setKv('alert_queue', '[]');
  setKv('alerts_sent', '{}');
});

await test('bekende pies: CUSIP uit de 13F naar een ticker via OpenFIGI, en pie-aandelen krijgen koersen', async () => {
  const T = WM._test;
  // parse13F bewaart de CUSIP
  const rows = WM.parse13F('<informationTable><infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><cusip>037833100</cusip><value>900</value><shrsOrPrnAmt><sshPrnamt>40</sshPrnamt></shrsOrPrnAmt></infoTable></informationTable>');
  assert.equal(rows[0].cusip, '037833100');
  setKv('src_health', {});
  setKv('figi', {});
  setKv('pos_extra', {});
  const f13Before = kv('f13');
  setKv('f13', { updated: '2026-11-20', funds: [{ cik: 1067983, label: 'Berkshire Hathaway (Warren Buffett)', top: [{ name: 'APPLE INC', pct: 0.6, cusip: '037833100' }, { name: 'ONBEKEND', pct: 0.4, cusip: '000000000' }] }] });
  let jobs = null;
  routes = [[/api\.openfigi\.com\/v3\/mapping/, (u, init) => {
    jobs = JSON.parse(init.body);
    return reply(jobs.map((j) => (j.idValue === '037833100' ? { data: [{ name: 'APPLE INC', ticker: 'AAPL', exchCode: 'US', securityType: 'Common Stock' }] } : { warning: 'No identifier found.' })));
  }]];
  await T.figiTask(env);
  assert.ok(jobs && jobs.every((j) => j.idType === 'ID_CUSIP'), JSON.stringify(jobs));
  const f = JSON.parse(kv('f13'));
  assert.equal(f.funds[0].top[0].tk, 'AAPL', 'ticker bij de positie');
  assert.equal(f.funds[0].top[1].tk, undefined, 'onbekende CUSIP blijft zonder ticker');
  // Aandelen uit de eigen pies (settings.prefs.pies) gaan mee voor koersen en profielen
  assert.deepEqual(T.piePrefSyms({ prefs: { pies: [{ slices: [{ s: 'nvda', w: 50 }, { s: 'AAPL', w: 50 }] }, { slices: [{ s: 'AAPL' }, { s: 'bad sym!' }] }] } }), ['NVDA', 'AAPL']);
  assert.deepEqual(T.piePrefSyms({}), []);
  if (f13Before) setKv('f13', f13Before);
  routes = [];
});

await test('break-even: melding als een positie weer boven de inleg komt, één keer', async () => {
  ['alerts_sent', 'alert_queue', 'alert_log', 'digest_day'].forEach((k) => setKv(k, k === 'alert_queue' || k === 'alert_log' ? '[]' : '{}'));
  await req('/api/settings', { method: 'POST', body: { priceAlerts: [] } });
  await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/abc', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } });
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 0, earnings: true, insider: true, drift: 5, breakeven: true, ma: 0 } } });
  const pushes = [];
  const catchP = [[/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]];
  // AAPL stond eerder minstens 2% onder de inleg (be_state); nu € 50 erboven: één melding
  setKv('be_state', { AAPL: 1 });
  routes = t212Routes().concat(catchP);
  await cronRun({ cron: '*/10 * * * *', scheduledTime: Date.parse('2026-11-24T14:00:00Z') });
  await new Promise((r) => setTimeout(r, 50));
  const be = pushes.filter((p) => /boven je aankoopprijs/.test(p.title));
  assert.equal(be.length, 1, 'één break-evenmelding: ' + JSON.stringify(pushes));
  assert.match(be[0].title, /^AAPL/);
  assert.deepEqual(JSON.parse(kv('be_state')), {}, 'daarna niet meer gewapend');
  // Volgende meting: geen nieuwe melding
  await cronRun({ cron: '*/10 * * * *', scheduledTime: Date.parse('2026-11-24T14:10:00Z') });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushes.filter((p) => /boven je aankoopprijs/.test(p.title)).length, 1, 'niet twee keer');
  // Een positie die nooit onder de inleg stond, geeft niets (VUAG staat € 20 boven)
  assert.ok(!pushes.some((p) => /VUAG/.test(p.title)), 'geen melding zonder eerdere daling');
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5 } } });
  setKv('alerts_sent', '{}'); setKv('alert_log', '[]'); setKv('be_state', '{}');
});

await test('voortschrijdend gemiddelde: kruising op de laatste dag', async () => {
  const { maCross } = WM._test;
  const days = (vals) => vals.map((v, i) => ['2026-10-' + String(i + 1).padStart(2, '0'), v]);
  // Vijf dagen rond 100, dan onder het gemiddelde, en op de laatste dag erboven
  assert.equal(maCross(days([100, 100, 100, 100, 100, 95, 110]), 5).dir, 'up');
  assert.equal(maCross(days([100, 100, 100, 100, 100, 105, 90]), 5).dir, 'down');
  assert.equal(maCross(days([100, 101, 102, 103, 104, 105, 106]), 5), null, 'geen kruising');
  assert.equal(maCross(days([100, 100, 100]), 5), null, 'te weinig dagen');
  assert.equal(maCross(days([100, 100, 100, 100, 100, 95, 110]), 5).day, '2026-10-07');
});

await test('meldingen na een meting: winstdoel, trailing stop, concentratie, stilstaand geld en pies', async () => {
  const T = WM._test;
  ['alerts_sent', 'alert_queue', 'alert_log', 'digest_day', 'hold_state'].forEach((k) => setKv(k, k === 'alert_queue' || k === 'alert_log' ? '[]' : '{}'));
  await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/abc', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } });
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 0, gain: 10, trail: 15, conc: 50, cashIdle: 3, pieDrift: 5, pieBuy: true },
    prefs: { inlegDag: 1, pies: [{ id: 'p1', name: 'Test-pie', auto: { eur: 50 }, slices: [{ s: 'AAPL', w: 50, q: 2 }, { s: 'VUAG', w: 50, q: 0 }] }] } } });
  const pushes = [];
  routes = [[/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]];
  // AAPL stond eerder op 300 per stuk; nu 230: meer dan 15% eraf
  setKv('hold_state', { gain: {}, trail: { AAPL: { hi: 300, done: false } } });
  setKv('cash_now', { cash: 250, at: '2026-11-20T10:00', idle: { since: '2026-11-20T10:00', low: 240 } });
  const rows = [{ ticker: 'AAPL', name: 'Apple', value: 400, unrealized: 50, price: 230, qty: 2 }, { ticker: 'VUAG', name: 'Vanguard', value: 520, unrealized: 20, price: 9000, qty: 5 }, { ticker: 'TOTAAL', value: 920 }];
  const now = new Date('2026-11-24T14:00:00Z');
  await T.alertHoldings(env, rows, now);
  await new Promise((r) => setTimeout(r, 50));
  const t = pushes.map((p) => p.title);
  assert.ok(t.some((x) => /^AAPL 14,3% boven je inleg/.test(x)), 'winstdoel: ' + JSON.stringify(t));
  assert.ok(t.some((x) => /^AAPL 23,3% onder het hoogste punt sinds aankoop/.test(x)), 'trailing stop');
  assert.ok(t.some((x) => /^VUAG is 56,5% van je beleggingen/.test(x)), 'concentratie');
  assert.ok(!t.some((x) => /^AAPL is/.test(x)), 'AAPL onder de grens');
  assert.ok(t.some((x) => /geld stil/.test(x)), 'stilstaand geld');
  assert.ok(t.some((x) => /^Test-pie: € 50,00 inleggen\?/.test(x)), 'inleggen in de pie');
  assert.ok(t.some((x) => /^Test-pie wijkt af/.test(x)), 'pie wijkt af');
  assert.equal(pushes.find((p) => /inleggen/.test(p.title)).url, '#plannen/pie/p1/koop');
  const st = JSON.parse(kv('hold_state'));
  assert.equal(st.trail.AAPL.done, true, 'trailing stop meldt één keer per daling');
  assert.equal(st.gain.AAPL, 1);
  // Een tweede ronde: niets nieuws
  const before = pushes.length;
  await T.alertHoldings(env, rows, new Date('2026-11-24T14:10:00Z'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushes.length, before, 'niet opnieuw: ' + JSON.stringify(pushes.slice(before).map((p) => p.title)));
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5 }, prefs: {} } });
  ['alerts_sent', 'alert_log', 'hold_state'].forEach((k) => setKv(k, k === 'alert_log' ? '[]' : '{}'));
  routes = [];
});

await test('daling van de hele portefeuille: stortingen tellen niet, late storting verlaagt de top, herstel (idee 5)', async () => {
  const T = WM._test;
  const t0 = Date.parse('2026-11-02T10:00:00Z'), H = 36e5;
  let st = T.ddNext(null, 1000, [[t0 - 10 * H, 1000]], t0);
  assert.equal(st.dd.peak, 0); assert.equal(st.pct, 0);
  st = T.ddNext(st.dd, 1200, [[t0 - 10 * H, 1000]], t0 + H);
  assert.equal(st.dd.peak, 200, 'nieuwe top'); assert.equal(st.dd.pv, 1200);
  // Storting van 500 staat er: geen daling en geen stijging
  st = T.ddNext(st.dd, 1700, [[t0 - 10 * H, 1000], [t0 + 1.5 * H, 500]], t0 + 2 * H);
  assert.equal(st.dd.peak, 200); assert.equal(st.pct, 0);
  assert.equal(st.dd.pv, 1700, 'gelijk aan de top: de top schuift op naar nu');
  // Koers zakt: 1700 -> 1500 is 200 onder de top, 200/1700 = 11,8%
  st = T.ddNext(st.dd, 1500, [[t0 - 10 * H, 1000], [t0 + 1.5 * H, 500]], t0 + 3 * H);
  assert.ok(Math.abs(st.pct - 11.765) < 0.01, String(st.pct)); assert.equal(st.eur, 200);
  // Storting die het saldo al liet zien voordat hij in 'deposits' stond: de top gaat mee omlaag
  let s2 = T.ddNext(null, 1000, [], t0);
  s2 = T.ddNext(s2.dd, 1300, [], t0 + H); // +300 waarvan 250 een storting om t0 + 0,5 uur
  assert.equal(s2.dd.peak, 1300);
  s2 = T.ddNext(s2.dd, 1300, [[t0 + 0.5 * H, 250]], t0 + 2 * H);
  assert.equal(s2.dd.peak, 1050, 'top min de late storting'); assert.equal(s2.pct, 0, 'geen schijndaling');
  // Melding en herstel
  ['alerts_sent', 'alert_queue', 'alert_log', 'digest_day'].forEach((k) => setKv(k, k === 'alert_queue' || k === 'alert_log' ? '[]' : '{}'));
  await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/abc', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } });
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 0, pfDip: 10 } } });
  const pushes = [];
  routes = [[/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]];
  const now = new Date('2026-11-24T14:00:00Z');
  await T.alertDrawdown(env, st, now);
  assert.equal(st.dd.hit, true);
  await T.alertDrawdown(env, T.ddNext(st.dd, 1450, [[t0 - 10 * H, 1000], [t0 + 1.5 * H, 500]], t0 + 4 * H), now);
  const rec = T.ddNext(st.dd, 1800, [[t0 - 10 * H, 1000], [t0 + 1.5 * H, 500]], t0 + 5 * H);
  assert.ok(rec.rec, 'herstel na een melding'); assert.equal(rec.dd.hit, false);
  await T.alertDrawdown(env, rec, now);
  await new Promise((r) => setTimeout(r, 50));
  const t = pushes.map((p) => p.title);
  assert.deepEqual(t, ['Portefeuille 11,8% onder de top', 'Portefeuille weer op de top'], JSON.stringify(t));
  // 0 is uit; onder de grens niets
  pushes.length = 0; setKv('alerts_sent', '{}');
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 0, pfDip: 0 } } });
  const s3 = T.ddNext(st.dd, 1500, [[t0 - 10 * H, 1000], [t0 + 1.5 * H, 500]], t0 + 3 * H); s3.dd.hit = false;
  await T.alertDrawdown(env, s3, now);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushes.length, 0);
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5 }, prefs: {} } });
  setKv('alerts_sent', '{}'); setKv('alert_log', '[]');
  routes = [];
});

await test('dividend verhoogd of verlaagd, aangekondigde splitsing en overnamebod (ideeën 12 en 13)', async () => {
  const T = WM._test;
  assert.equal(T.splitText({ num: 4, den: 1 }), '4 nieuwe aandelen voor elk aandeel');
  assert.equal(T.splitText({ num: 1, den: 10 }), '1 nieuw aandeel voor elke 10 (omgekeerde splitsing)');
  assert.equal(T.splitText({ num: 3, den: 2 }), '1,5 nieuwe aandelen voor elk aandeel');
  ['alerts_sent', 'alert_queue', 'alert_log', 'digest_day'].forEach((k) => setKv(k, k === 'alert_queue' || k === 'alert_log' ? '[]' : '{}'));
  await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/abc', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } });
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 0 } } });
  const pushes = [];
  routes = [[/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]];
  const out = {
    dividends: [
      { ticker: 'PG', exDate: '2026-12-20', perShare: 1.06, prevPerShare: 1.0, chgPct: 6, chgEur: 0.04, announced: true },
      { ticker: 'XYZ', exDate: '2026-12-21', perShare: 0.5, prevPerShare: 1.0, chgPct: -50, chgEur: -1.2, announced: true },
      { ticker: 'WCH', exDate: '2026-12-22', perShare: 2, prevPerShare: 1, chgPct: 100, announced: true, watch: true },
      { ticker: 'JPM', exDate: '2026-12-23', perShare: 1.5, announced: true },
    ],
    splits: [{ ticker: 'NVDA', symbol: 'NVDA', date: '2026-12-10', num: 10, den: 1 }],
  };
  await T.alertEvents(env, out);
  await T.alertEvents(env, out);
  await new Promise((r) => setTimeout(r, 50));
  const t = pushes.map((p) => p.title);
  assert.deepEqual(t, ['PG: dividend verhoogd met 6,0%', 'XYZ: dividend verlaagd met 50,0%', 'NVDA: aandelensplitsing op 10 december'], JSON.stringify(t));
  assert.ok(/−€ 1,20 per uitkering/.test(pushes[1].body), pushes[1].body);
  assert.ok(/10 nieuwe aandelen voor elk aandeel/.test(pushes[2].body));
  // Uitgezet
  pushes.length = 0; setKv('alerts_sent', '{}');
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 0, divChange: false, corp: false } } });
  await T.alertEvents(env, out);
  await T.alertTenders(env, [{ sym: 'AAPL', form: 'SC TO-T', date: '2026-11-20', url: 'https://www.sec.gov/x' }]);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushes.length, 0);
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 0 } } });
  await T.alertTenders(env, [{ sym: 'AAPL', form: 'SC TO-T', date: '2026-11-20', url: 'https://www.sec.gov/x' }]);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pushes.length, 1); assert.ok(/overnamebod/.test(pushes[0].title), pushes[0].title);
  assert.ok(pushes[0].url.startsWith('#bedrijf/'), 'link binnen de site');
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5 }, prefs: {} } });
  setKv('alerts_sent', '{}'); setKv('alert_log', '[]');
  routes = [];
});

await test('koerssignalen: RSI, jaarbereik, weeknummer en eigen fondsen', async () => {
  const { rsiLast, yearRange, isoWeek, f13Extra } = WM._test;
  const day = (i) => '2026-' + String(1 + Math.floor(i / 28)).padStart(2, '0') + '-' + String(1 + (i % 28)).padStart(2, '0');
  const up = Array.from({ length: 40 }, (_, i) => [day(i), 100 + i]);
  assert.ok(rsiLast(up, 14).now > 70, 'alleen stijgen: hoge RSI');
  const down = Array.from({ length: 40 }, (_, i) => [day(i), 200 - i * 2]);
  assert.ok(rsiLast(down, 14).now < 30, 'alleen dalen: lage RSI');
  assert.equal(rsiLast(up.slice(0, 10), 14), null, 'te weinig dagen');
  const yr = yearRange(Array.from({ length: 100 }, (_, i) => [day(i), i < 50 ? 100 + i : 149 - (i - 50)]));
  assert.equal(yr.hi, 149);
  assert.ok(yr.fromHi < -0.3 && yr.fromHi > -0.4, String(yr.fromHi));
  assert.equal(isoWeek(new Date('2026-01-01T12:00:00Z')), '2026-W1');
  assert.equal(isoWeek(new Date('2026-12-31T12:00:00Z')), '2026-W53');
  assert.deepEqual(f13Extra({ prefs: { fondsen: [{ cik: '1697748', label: 'ARK' }, { cik: 1067983 }, { cik: 'x' }, { cik: 1536411 }, { cik: 1 }, { cik: 2 }] } }),
    [[1697748, 'ARK'], [1536411, ''], [1, '']], 'hoogstens 3, geen dubbele met de vaste lijst, alleen getallen');
});

await test('apparaatcodes: eigen code per apparaat, en uitloggen op alle apparaten', async () => {
  setKv('sessions', '[]');
  const made = await jsonOf(await req('/api/sessions', { method: 'POST', body: { label: 'Testtelefoon' } }));
  assert.ok(made.session && made.session.length > 20, 'er komt een code terug');
  assert.notEqual(made.session, TOKEN, 'niet dezelfde code als de toegangscode');
  // De code zelf staat niet in de Worker, alleen de SHA-256
  assert.ok(!String(kv('sessions')).includes(made.session), 'alleen de versleutelde vorm wordt bewaard');
  const asDevice = (path, opts = {}) => req(path, Object.assign({}, opts, { headers: { Authorization: 'Bearer ' + made.session } }));
  assert.equal((await asDevice('/api/status')).status, 200, 'de apparaatcode geeft toegang');
  const list = await jsonOf(await asDevice('/api/sessions'));
  assert.equal(list.devices.length, 1);
  assert.equal(list.devices[0].label, 'Testtelefoon');
  assert.equal(list.current, list.devices[0].id, 'dit apparaat is te herkennen');
  assert.equal(list.master, false);
  assert.equal((await jsonOf(await req('/api/sessions'))).master, true, 'met de toegangscode zelf');
  // Uitloggen op alle apparaten: de apparaatcode werkt niet meer, de toegangscode wel
  const rev = await jsonOf(await req('/api/revoke', { method: 'POST', body: { devices: true } }));
  assert.equal(rev.devices, 1);
  assert.equal((await asDevice('/api/status')).status, 401, 'ingetrokken code geeft geen toegang');
  assert.equal((await req('/api/status')).status, 200);
  // Een verlopen code werkt niet
  const kort = await jsonOf(await req('/api/sessions', { method: 'POST', body: { label: 'Kort', days: 1 } }));
  const ses = JSON.parse(kv('sessions'));
  ses[0].until = '2020-01-01T00:00:00';
  setKv('sessions', ses);
  assert.equal((await req('/api/status', { headers: { Authorization: 'Bearer ' + kort.session } })).status, 401, 'verlopen');
  setKv('sessions', '[]');
});

await test('deel-link met einddatum, en alle links intrekken', async () => {
  const on = await jsonOf(await req('/api/share', { method: 'POST', body: { action: 'on', amounts: false, days: 7 } }));
  assert.ok(on.until && on.until > '2026-', 'einddatum ingesteld: ' + on.until);
  assert.equal((await W.fetch(new Request('https://worker.test/share/' + on.token), env)).status, 200);
  // Verlopen: de link geeft 410 met uitleg
  const c = JSON.parse(kv('share'));
  c.until = '2020-01-01T00:00:00';
  setKv('share', c);
  const gone = await W.fetch(new Request('https://worker.test/share/' + on.token), env);
  assert.equal(gone.status, 410);
  assert.match((await jsonOf(gone)).error, /verlopen/);
  // Einddatum weghalen en daarna alles intrekken (deel-link én agenda-link)
  await req('/api/share', { method: 'POST', body: { action: 'update', days: 0 } });
  assert.equal(JSON.parse(kv('share')).until, null);
  await req('/api/calendar', { method: 'POST', body: {} });
  assert.ok(kv('cal_token'), 'agenda-link bestaat');
  const rev = await jsonOf(await req('/api/revoke', { method: 'POST', body: { links: true } }));
  assert.deepEqual(rev.links, ['deel-link', 'agenda-link']);
  assert.equal((await W.fetch(new Request('https://worker.test/share/' + on.token), env)).status, 404);
  assert.equal((await W.fetch(new Request('https://worker.test/cal/' + 'x'.repeat(24) + '.ics'), env)).status, 404);
});

await test('gedeelde weergave laat niets persoonlijks zien', async () => {
  routes = t212Routes();
  await req('/api/keys', { method: 'POST', body: { name: 'SEC_CONTACT', value: 'prive@voorbeeld.nl' } });
  await req('/api/settings', { method: 'POST', body: {
    notes: { 'AAPL|1767348000000': 'Geheime notitie' },
    accounts: [{ name: 'Pensioenrekening', cash: 10, holdings: [{ name: 'IWDA', value: 5 }] }],
    prefs: { watchMeta: { AAPL: { note: 'Prive gedachte' } } },
    priceAlerts: [{ id: 'a1', sym: 'AAPL', op: 'above', price: 999 }],
  } });
  const on = await jsonOf(await req('/api/share', { method: 'POST', body: { action: 'on', amounts: false } }));
  const pub = await W.fetch(new Request('https://worker.test/share/' + on.token), env);
  const text = await pub.clone().text();
  const d = await jsonOf(pub);
  ['Geheime notitie', 'Pensioenrekening', 'Prive gedachte', 'prive@voorbeeld.nl', TOKEN, env.T212_KEY, env.T212_SECRET, on.token]
    .forEach((x) => assert.ok(!text.includes(x), 'staat niet in de gedeelde kopie: ' + x));
  ['notes', 'accounts', 'prefs', 'priceAlerts', 'alerts', 'goals', 'tradeLimits'].forEach((k) => assert.ok(!(k in d.settings), 'settings.' + k + ' gaat niet mee'));
  assert.ok(!('keys' in d.features), 'geen sleutelstatus');
  assert.ok(!('pies' in (d.ext2 || {})), 'geen pies met eigen namen');
  assert.ok(!('audit' in d) && !('log' in d) && !('status' in d) && !('sessions' in d), 'geen logboeken');
  // Bedragen zijn geschaald: het vrije saldo van 80 euro is niet te zien
  assert.ok(!d.cashNow || Math.round(d.cashNow.cash) !== 80, 'vrij saldo geschaald: ' + JSON.stringify(d.cashNow));
  // Ook het aantal stuks (Apple: 2), anders volgt de echte waarde uit aantal × koers
  assert.ok(d.posExtra.AAPL && d.posExtra.AAPL.qty !== 2, 'aantal in posExtra geschaald: ' + JSON.stringify(d.posExtra.AAPL));
  const aaplRows = d.intraday.rows.filter((x) => x[1] === 'AAPL' && x[3] != null);
  assert.ok(aaplRows.length && aaplRows.every((x) => x[3] !== 2), 'aantal in de metingen geschaald');
  // Wat de gedeelde weergave wel nodig heeft, zit er nog in
  ['weeks', 'positions', 'today', 'orders', 'intraday', 'days'].forEach((k) => assert.ok(d[k], k + ' hoort er wel in te zitten'));
  await req('/api/share', { method: 'POST', body: { action: 'off' } });
  await req('/api/keys', { method: 'POST', body: { name: 'SEC_CONTACT', value: '' } });
});

await test('vergelijken met een gedeelde link: alleen percentages', async () => {
  const weeks = [
    { date: '2026-01-02T00:00:00', accountValue: 8000, netDeposits: 8000, weekResultPct: 0, totalResultPct: 0 },
    { date: '2026-10-30T00:00:00', accountValue: 9500, netDeposits: 8500, weekResultPct: 0.004, totalResultPct: 0.1176 },
    { date: '2026-11-13T00:00:00', accountValue: 12345.67, netDeposits: 9000, weekResultPct: 0.0123, totalResultPct: 0.3717 },
  ];
  routes = [[/vriend\.test\/share\//, reply({ ok: true, generated: '2026-11-17T12:00:00', weeks, shared: { amounts: true, since: '2026-02-01T00:00:00' } })]];
  const r = await jsonOf(await req('/api/friend', { method: 'POST', body: { url: 'https://vriend.test/share/' + 'a'.repeat(24) } }));
  assert.equal(r.pct.week, 0.0123);
  assert.equal(r.pct.total, 0.3717);
  assert.ok(r.pct.ytd > 0.4 && r.pct.ytd < 0.5, 'dit jaar: ' + r.pct.ytd);
  assert.ok(!JSON.stringify(r).includes('12345'), 'geen bedragen in het antwoord');
  const bad = await req('/api/friend', { method: 'POST', body: { url: 'https://vriend.test/api/data' } });
  assert.equal(bad.status, 400);
  assert.match((await jsonOf(bad)).error, /deel-link/);
  routes = [[/vriend\.test/, reply({ ok: false }, 404)]];
  assert.equal((await req('/api/friend', { method: 'POST', body: { url: 'https://vriend.test/share/' + 'b'.repeat(24) } })).status, 400);
});

await test('logboek: sleutels, inloggen, orders en links, zonder waarden', async () => {
  setKv('audit', '[]');
  routes = t212Routes();
  await req('/api/keys', { method: 'POST', body: { name: 'FMP_KEY', value: 'geheim-fmp-1234' } });
  await req('/api/login', { method: 'POST', body: { key: 'fout-fout-fout', secret: 'fout-fout-fout' } });
  await req('/api/share', { method: 'POST', body: { action: 'on', amounts: false } });
  await req('/api/share', { method: 'POST', body: { action: 'off' } });
  const log = (await jsonOf(await req('/api/audit'))).log;
  const kinds = log.map((x) => x.kind);
  ['sleutel', 'inloggen', 'link'].forEach((k) => assert.ok(kinds.includes(k), 'logboek bevat ' + k + ': ' + JSON.stringify(kinds)));
  assert.ok(!JSON.stringify(log).includes('geheim-fmp-1234'), 'de sleutel zelf staat niet in het logboek');
  assert.ok(log[0].at && log[0].msg, 'tijd en beschrijving');
  await req('/api/keys', { method: 'POST', body: { name: 'FMP_KEY', value: '' } });
});

await test('inloggen geeft dit apparaat zijn eigen code', async () => {
  setKv('sessions', '[]');
  routes = t212Routes();
  const r = await jsonOf(await req('/api/login', { method: 'POST', body: { key: env.T212_KEY, secret: env.T212_SECRET, label: 'Mac' } }));
  assert.ok(r.session && r.session !== TOKEN, 'een eigen code voor dit apparaat');
  assert.equal(r.token, r.session, 'oude versies van de site krijgen dezelfde code, niet de toegangscode');
  assert.ok(!JSON.stringify(r).includes(TOKEN), 'de toegangscode staat nergens in het antwoord');
  assert.equal((await req('/api/data?part=core', { headers: { Authorization: 'Bearer ' + r.token } })).status, 200, 'ook een oude site kan ermee verder');
  assert.equal(r.device.label, 'Mac');
  assert.equal((await req('/api/status', { headers: { Authorization: 'Bearer ' + r.session } })).status, 200);
  setKv('sessions', '[]');
});

await test('onderzoek per aandeel: part=research&tk= geeft alleen dat aandeel, met ETag', async () => {
  routes = t212Routes();
  setKv('rs_AAPL', { prof: { name: 'Apple', sector: 'Technology' }, target: { mean: 260 } });
  setKv('fin_AAPL', { pe: 30 });
  setKv('rs_MSFT', { prof: { name: 'Microsoft' }, target: { mean: 500 } });
  await req('/api/run', { method: 'POST' });
  const r = await req('/api/data?part=research&tk=AAPL');
  assert.equal(r.status, 200);
  const tag = r.headers.get('ETag');
  assert.ok(tag, 'ETag ontbreekt');
  const j = await jsonOf(r.clone());
  assert.equal(j.part, 'research');
  assert.equal(j.tk, 'AAPL');
  assert.equal(j.research.target.mean, 260);
  assert.equal(j.fin.pe, 30);
  assert.ok(!JSON.stringify(j).includes('Microsoft'), 'alleen het gevraagde aandeel');
  const whole = await (await req('/api/data?part=extra')).text();
  const one = await r.text();
  assert.ok(one.length < whole.length, 'kleiner dan het hele extra-deel');
  // Onveranderd: 304
  const again = await req('/api/data?part=research&tk=AAPL', { headers: { 'If-None-Match': tag } });
  assert.equal(again.status, 304);
  // Onbekend aandeel: leeg, geen fout
  const none = await jsonOf(await req('/api/data?part=research&tk=TSLA'));
  assert.equal(none.ok, true);
  assert.equal(none.research, null);
  // Zonder of met een onmogelijke ticker: nette fout
  assert.equal((await req('/api/data?part=research')).status, 400);
  assert.equal((await req('/api/data?part=research&tk=' + encodeURIComponent('a b'))).status, 400);
});

await test('agenda, orders en peildatum zitten in het extra-deel, niet in core', async () => {
  routes = t212Routes();
  setKv('events', { updated: '2026-11-18T10:00:00', earnings: [{ tk: 'AAPL', date: '2026-12-01' }], dividends: [], received: [], lastEarnings: [], errors: [] });
  setKv('peil_2026', { date: '2026-01-01', total: 1000, investments: 900, cash: 100, positions: [] });
  await req('/api/run', { method: 'POST' });
  const core = await jsonOf(await req('/api/data?part=core&split=1'));
  const extra = await jsonOf(await req('/api/data?part=extra'));
  assert.equal(core.events, undefined, 'events hoort niet meer in core');
  assert.equal(core.orders, undefined, 'orders hoort niet meer in core');
  assert.equal(core.peil, undefined, 'peil hoort niet meer in core');
  assert.ok(extra.events && extra.events.earnings.length === 1, 'events in extra');
  assert.ok(extra.orders && Array.isArray(extra.orders.rows), 'orders in extra');
  // Op 1 januari legt de meting zelf ook een peildatum vast, dus alleen naar die van 2026 kijken
  assert.ok(extra.peil && extra.peil.some((p) => p.date === '2026-01-01' && p.total === 1000), 'peil in extra');
  // De site plakt de delen aan elkaar; samen is alles er nog
  const all = Object.assign({}, extra, core);
  assert.ok(all.events && all.positions && all.weeks, 'samengevoegd is alles aanwezig');
  // Zonder part (oude versies van de site) blijft alles in één antwoord komen
  const whole = await jsonOf(await req('/api/data'));
  assert.ok(whole.events && whole.orders && whole.positions, 'alles samen zonder part');
});

await test('database: indexen op de tijdkolommen en de marktgegevens niet bij elke opbouw opnieuw lezen', async () => {
  const T = WM._test;
  await T.ensureMarketTables(env);
  setKv('index_v', '');
  await T.ensureIndexes(env);   // bij elk nieuw Worker-proces via ensureSchema, ook in een bestaande database
  const idx = DB.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
  ['idx_intraday_ts', 'idx_hours_hour', 'idx_days_day', 'idx_ext_prices_day'].forEach((n) => assert.ok(idx.includes(n), 'index ' + n));
  assert.equal(kv('index_v'), '2');
  // MAX(ts) en tijdvensters gebruiken de index in plaats van de hele tabel te lezen
  const plan = DB.db.prepare('EXPLAIN QUERY PLAN SELECT MAX(ts) AS ts FROM intraday').all().map((r) => r.detail).join(' ');
  assert.match(plan, /idx_intraday_ts|COVERING INDEX/i, plan);
  const plan2 = DB.db.prepare('EXPLAIN QUERY PLAN SELECT hour FROM hours WHERE hour >= ?').all(0).map((r) => r.detail).join(' ');
  assert.match(plan2, /idx_hours_hour/, plan2);
  // Opbouw met een teller op de SQL: de tweede keer wordt ext_prices niet gelezen, na nieuwe koersen wel
  const seen = [];
  const e = Object.create(env);
  e.DB = { prepare: (sql) => { seen.push(sql); return DB.prepare(sql); }, batch: (l) => DB.batch(l), exec: (x) => DB.exec(x) };
  setKv('market_cache', '');
  const reads = () => seen.filter((q) => /FROM ext_prices/.test(q)).length;
  await T.buildData(e);
  assert.ok(reads() >= 1, 'eerste opbouw leest de koersen');
  seen.length = 0;
  await T.buildData(e);
  assert.equal(reads(), 0, 'tweede opbouw gebruikt de bewaarde marktgegevens');
  assert.equal(seen.filter((q) => /FROM days GROUP BY/.test(q)).length, 0, 'geen GROUP BY over de hele dagtabel');
  assert.ok(seen.filter((q) => /FROM days/.test(q)).length <= 1, 'dagtabel hooguit één keer');
  await T.bumpMarket(env);
  seen.length = 0;
  await T.buildData(e);
  assert.ok(reads() >= 1, 'na nieuwe koersen opnieuw opbouwen');
  // Status: de tellingen per tabel komen uit de bewaarde telling, niet uit COUNT(*) per bezoek
  await T.dbWatch(env, false, true);
  seen.length = 0;
  await T.dbWatch(e, false);
  assert.equal(seen.filter((q) => /COUNT\(\*\)/.test(q)).length, 0, 'statuspagina telt niet opnieuw');
});

await test('Cloudflare-limieten: gelezen en geschreven D1-rijen tellen mee in het budget', async () => {
  const T = WM._test;
  setKv('cf_usage', '');
  const stmt = { bind() { return stmt; }, all: async () => ({ results: [{ n: 4 }], meta: { rows_read: 7, rows_written: 0 } }), run: async () => ({ meta: { rows_read: 1, rows_written: 2 } }) };
  const fake = { prepare: () => stmt, batch: async (l) => l.map(() => ({ meta: { rows_read: 3, rows_written: 1 } })) };
  const c = T.countingDb(fake);
  assert.equal(await c.prepare('SELECT n').first('n'), 4, 'first() geeft dezelfde waarde terug');
  assert.deepEqual(await c.prepare('SELECT n').first(), { n: 4 });
  await c.prepare('INSERT').bind(1).run();
  await c.batch([c.prepare('a'), c.prepare('b')]);
  await T.flushCalls(env);
  const u = JSON.parse(kv('cf_usage'));
  assert.equal(u.d1_read, 7 + 7 + 1 + 6);
  assert.equal(u.d1_write, 2 + 2);
  const b = await T.budgetInfo(env);
  const r = b.cloudflare.find((x) => x.src === 'd1_read');
  assert.equal(r.used, 21);
  assert.equal(r.limit, 5e6);
  assert.ok(r.pct > 0 && r.pct < 0.001);
  // De instellingen krijgen het budget mee
  const f = await jsonOf(await req('/api/features', { method: 'GET' }));
  assert.ok(f.features.budgets && Array.isArray(f.features.budgets.cloudflare), 'budget in /api/features');
});

await test('reserves bij een limiet: minuutlimiet kort, vergelijkbare bedrijven en zoeken via een andere bron', async () => {
  const T = WM._test;
  // Finnhub: limiet per minuut -> 10 minuten pauze; na drie keer op rij tot middernacht
  setKv('src_health', {});
  await T.srcFail(env, 'finnhub', 'Finnhub-limiet', true);
  let st = JSON.parse(kv('src_health')).finnhub;
  assert.equal(st.minute, true);
  assert.ok(st.until - Date.now() <= 10 * 60e3 + 1000 && st.until > Date.now(), 'korte pauze');
  await T.srcFail(env, 'finnhub', 'Finnhub-limiet', true);
  await T.srcFail(env, 'finnhub', 'Finnhub-limiet', true);
  st = JSON.parse(kv('src_health')).finnhub;
  assert.equal(st.minute, false, 'derde keer: rest van de dag');
  assert.ok(st.until - Date.now() > 10 * 60e3 || new Date().getUTCHours() === 23, 'tot middernacht');
  // Een daglimiet (FMP) gaat meteen tot middernacht
  await T.srcFail(env, 'fmp', 'FMP-limiet', true);
  assert.notEqual(JSON.parse(kv('src_health')).fmp.minute, true);

  // Vergelijkbare bedrijven: FMP aan zijn limiet -> Finnhub stock/peers
  setKv('src_health', { fmp: { fails: 1, until: Date.now() + 3600e3, minute: false } });
  setKv('mkt_queue', ['peers:AAPL']);
  setKv('market_schema', '');
  routes = [[/finnhub\.io\/api\/v1\/stock\/peers/, reply(['AAPL', 'MSFT', 'GOOGL', 'DELL', 'HPQ.DE'])], [/./, reply({}, 404)]];
  const e2 = Object.assign(Object.create(env), { FMP_KEY: 'fmp', FINNHUB_KEY: 'fh' });
  await req('/api/market', { method: 'POST', env: e2 });
  const pr = DB.db.prepare('SELECT peers FROM ext_peers WHERE symbol = ?').get('AAPL');
  assert.ok(pr, 'peers bewaard');
  assert.deepEqual(JSON.parse(pr.peers), ['MSFT', 'GOOGL', 'DELL'], 'zonder zichzelf en zonder buitenlandse notering');
  assert.match(JSON.parse(kv('src_health')).fmp.backup, /Finnhub/);

  // Zoeken: geen Finnhub -> Twelve Data
  setKv('companies', []);
  routes = [[/api\.twelvedata\.com\/symbol_search/, reply({ data: [{ symbol: 'ZEDX', instrument_name: 'Zed Corp', exchange: 'NASDAQ', instrument_type: 'Common Stock' }, { symbol: 'ZEDW', instrument_name: 'Zed Warrant', exchange: 'NASDAQ', instrument_type: 'Warrant' }] })]];
  const e3 = Object.assign(Object.create(env), { TWELVEDATA_KEY: 'td' });
  const found = await T.searchCompanies(e3, 'zed');
  assert.ok(found.some((x) => x.sym === 'ZEDX' && x.src === 'Twelve Data'), JSON.stringify(found));
  assert.ok(!found.some((x) => x.sym === 'ZEDW'), 'geen warrants');
  routes = [];
  setKv('src_health', {});
});

await test('koershistorie: een dagbudget houdt schrijfruimte over voor metingen', async () => {
  const day = new Date().toISOString().slice(0, 10), oud = kv('cf_usage'), oudeRij = kv('mkt_queue');
  const e = Object.assign({}, env, { TIINGO_KEY: 'ti' });
  const syms = ['BUDA', 'BUDB', 'BUDC'];
  const n = (s) => DB.db.prepare('SELECT COUNT(*) AS n FROM ext_prices WHERE symbol = ?').get(s).n;
  const rij = () => JSON.parse(kv('mkt_queue'));
  const haal = () => { calls = []; routes = [[/api\.tiingo\.com\/tiingo\/daily\//, () => reply([{ date: '2026-11-13T00:00:00.000Z', close: 10, adjClose: 10 }])]]; return req('/api/market', { method: 'POST', env: e }).then(jsonOf); };
  const klaar = (gebruik, q) => { setKv('src_health', {}); setKv('tiingo_calls', {}); setKv('cf_usage', Object.assign({ day }, gebruik)); setKv('mkt_queue', q); };
  try {
    // Ruimte voor precies één aandeel: de rest blijft in de rij, ander werk gaat door
    klaar({ d1_write: 28500, w: { ext_prices: 28500 } }, [...syms.map((s) => 'eod2:' + s), 'onbekend']);
    await haal();
    assert.deepEqual(syms.map(n), [1, 0, 0]);
    assert.deepEqual(rij(), ['eod2:BUDB', 'eod2:BUDC']);
    // Budget op en alleen nog historie in de rij: geen verzoek en niets geschreven
    klaar({ d1_write: 30000, w: { ext_prices: 30000 } }, ['eod2:BUDB', 'eod2:BUDC']);
    const r = await haal();
    assert.match(r.message, /2 aandelen wacht op het dagbudget/);
    assert.ok(!calls.some((c) => /tiingo/.test(c.url)));
    assert.equal(rij().length, 2);
    // Ook als iets anders de helft van de daglimiet al opmaakte
    klaar({ d1_write: 50000, w: { hours: 50000 } }, ['eod2:BUDB']);
    await haal();
    assert.equal(n('BUDB'), 0);
    // De telling van gisteren telt niet: na middernacht UTC gaat de rij verder
    klaar({ day: '2000-01-01', d1_write: 99000, w: { ext_prices: 90000 } }, ['eod2:BUDB', 'eod2:BUDC']);
    await haal();
    assert.deepEqual(syms.map(n), [1, 1, 1]);
    assert.deepEqual(rij(), []);
  } finally {
    syms.forEach((s) => DB.db.prepare('DELETE FROM ext_prices WHERE symbol = ?').run(s));
    setKv('src_health', {}); setKv('tiingo_calls', {}); setKv('cf_usage', oud || '{}'); setKv('mkt_queue', oudeRij || '[]');
  }
});

await test('betaald plan: ruimere grenzen, standaard uit en zonder gevolgen voor andere schakelaars', async () => {
  const T = WM._test, day = new Date().toISOString().slice(0, 10), oud = kv('settings'), cf = kv('cf_usage'), rij = kv('mkt_queue');
  const zet = (features) => req('/api/features', { method: 'POST', body: { features } }).then(jsonOf).then((j) => { T.kvMemoClear(); return j.features; });
  const fake = { prepare: () => ({ bind() { return this; }, all: async () => ({ results: [], meta: { rows_read: 1 } }), run: async () => ({ meta: {} }) }), batch: async () => [] };
  const schrijf = (f, src) => f.budgets.cloudflare.find((x) => x.src === src).limit;
  try {
    setKv('settings', { features: { fx: false } });
    setKv('cf_usage', { day, d1_write: 97590, w: { ext_prices: 90000 } });
    assert.equal(await T.saveMode(env), true, 'gratis: 98% is spaarstand');
    let f = await zet({ betaald: true });
    assert.equal(f.flags.fx, false, 'andere schakelaars blijven staan');
    assert.equal(f.budgets.plan, 'betaald');
    assert.equal(f.budgets.saveMode, false);
    assert.deepEqual([schrijf(f, 'd1_write'), schrijf(f, 'd1_read'), f.budgets.trend.limit], [1e6, 1e8, 1e8]);
    assert.equal(await T.saveMode(env), false, 'dezelfde stand is op het betaalde plan geen spaarstand');
    // Ook geen melding, en koershistorie gaat verder
    await T.countingDb(fake).prepare('x').all(); await T.flushCalls(env);
    assert.equal(JSON.parse(kv('cf_usage')).noted, undefined);
    setKv('src_health', {}); setKv('tiingo_calls', {}); setKv('mkt_queue', ['eod2:PAIDA']);
    routes = [[/api\.tiingo\.com\/tiingo\/daily\//, () => reply([{ date: '2026-11-13T00:00:00.000Z', close: 10, adjClose: 10 }])]];
    await req('/api/market', { method: 'POST', env: Object.assign({}, env, { TIINGO_KEY: 'ti' }) });
    assert.equal(DB.db.prepare("SELECT COUNT(*) AS n FROM ext_prices WHERE symbol = 'PAIDA'").get().n, 1);
    // De eigen grens werkt wel: vanaf 85% van een miljoen
    setKv('cf_usage', { day, d1_write: 860000 });
    assert.equal(await T.saveMode(env), true);
    // Terug naar gratis
    setKv('cf_usage', { day, d1_write: 97590 });
    f = await zet({ betaald: false });
    assert.deepEqual([f.budgets.plan, schrijf(f, 'd1_write'), f.budgets.saveMode], ['gratis', 1e5, true]);
  } finally {
    DB.db.prepare("DELETE FROM ext_prices WHERE symbol = 'PAIDA'").run();
    setKv('settings', oud || '{}'); setKv('cf_usage', cf || '{}'); setKv('mkt_queue', rij || '[]'); setKv('src_health', {}); setKv('tiingo_calls', {});
  }
});

await test('spaarstand bij de D1-daglimiet en antwoorden zonder de gegevens te lezen', async () => {
  const T = WM._test;
  const day = new Date().toISOString().slice(0, 10);
  // Waarschuwing bij 70%: één keer per dag genoteerd
  setKv('cf_usage', { day, d1_read: 3.6e6 });
  const fake = { prepare: () => ({ bind() { return this; }, all: async () => ({ results: [], meta: { rows_read: 1 } }), run: async () => ({ meta: {} }) }), batch: async () => [] };
  await T.countingDb(fake).prepare('x').all();
  await T.flushCalls(env);
  assert.equal(JSON.parse(kv('cf_usage')).noted, 'warn');
  assert.equal(await T.saveMode(env), false, 'bij 72% nog geen spaarstand');
  // Spaarstand vanaf 85%: opbouwen hoogstens eens per half uur
  setKv('cf_usage', { day, d1_read: 4.4e6 });
  assert.equal(await T.saveMode(env), true);
  const tags = JSON.parse(kv('data_etags') || '{}');
  setKv('data_etags', Object.assign({}, tags, { at: Date.now() - 10 * 60e3 }));
  assert.equal(await T.buildAllowed(env), false, '10 minuten na de vorige opbouw: wachten');
  setKv('data_etags', Object.assign({}, tags, { at: Date.now() - 31 * 60e3 }));
  assert.equal(await T.buildAllowed(env), true, 'na een half uur wel');
  // Een cf_usage van gisteren telt niet
  setKv('cf_usage', { day: '2000-01-01', d1_read: 4.9e6 });
  assert.equal(await T.saveMode(env), false);

  // /api/data met If-None-Match: 304 zonder data_core, data_extra en data_series te lezen
  setKv('cf_usage', { day, d1_read: 4.4e6 });
  const r1 = await req('/api/data?part=core&split=1');
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('X-Tracker-Save'), '1', 'site hoort van de spaarstand');
  const tag = r1.headers.get('ETag');
  assert.ok(tag, 'ETag');
  const seen = [];
  const e = Object.create(env);
  e.DB = { prepare: (sql) => { seen.push(sql); return DB.prepare(sql); }, batch: (l) => DB.batch(l), exec: (x) => DB.exec(x) };
  const r2 = await req('/api/data?part=core&split=1', { headers: { 'If-None-Match': tag }, env: e });
  assert.equal(r2.status, 304);
  const dataReads = seen.filter((q) => /SELECT value FROM kv/.test(q)).length;
  assert.ok(dataReads <= 4, 'hooguit vingerafdrukken, spaarstand, het plan (alleen boven 85% van de gratis limiet) en schema gelezen (' + dataReads + ')');
  setKv('cf_usage', {});
});

await test('trend van het D1-gebruik: 14 dagen bewaard, groei en dagen tot de limiet', async () => {
  const T = WM._test;
  const hist = {};
  for (let i = 0; i < 7; i++) hist['2026-11-0' + (i + 1)] = { d1_read: 1e6 + i * 5e5, d1_write: 100, worker_req: 50 };
  const t = T.cfTrend({ hist });
  assert.equal(t.days.length, 7);
  assert.equal(Math.round(t.growth), 5e5, 'groei per dag');
  assert.equal(t.daysToLimit, 2, '4 miljoen nu, 500.000 erbij per dag: over 2 dagen aan de 5 miljoen');
  const flat = T.cfTrend({ hist: Object.fromEntries(Object.keys(hist).map((k) => [k, { d1_read: 2e6 }])) });
  assert.equal(flat.daysToLimit, null, 'geen groei, geen voorspelling');
  // Een nieuwe UTC-dag: de vorige dag schuift in de geschiedenis, hoogstens 14 dagen
  const old = {}; for (let i = 1; i <= 20; i++) old['2026-10-' + String(i).padStart(2, '0')] = { d1_read: i };
  setKv('cf_usage', { day: '2026-10-21', d1_read: 777, hist: old });
  const fake = { prepare: () => ({ bind() { return this; }, all: async () => ({ results: [], meta: { rows_read: 1 } }), run: async () => ({ meta: {} }) }), batch: async () => [] };
  await T.countingDb(fake).prepare('x').all();
  await T.flushCalls(env);
  const u = JSON.parse(kv('cf_usage'));
  assert.equal(u.day, new Date().toISOString().slice(0, 10));
  assert.equal(u.hist['2026-10-21'].d1_read, 777, 'vorige dag bewaard');
  assert.equal(Object.keys(u.hist).length, 14, 'hoogstens 14 dagen');
  const b = await T.budgetInfo(env);
  assert.ok(b.trend && b.trend.days.length === 14, 'trend in het budget voor de site');
  setKv('cf_usage', {});
});

// ---------- Volle tabelscans (D1 telt elke doorlopen rij mee voor de daglimiet) ----------
// Elke vaste query in de Worker gaat door de query-planner van SQLite. Leest hij een hele groeiende tabel, dan
// faalt deze test, tenzij de query hieronder staat met de reden waarom dat geen kwaad kan (zelden, of een kleine tabel).
const BIG_TABLES = ['intraday', 'hours', 'days', 'ext_prices', 'ext_perf', 'news_hist'];
const SCAN_OK = {
  'SELECT day, ticker, open, close, low, high, avg, range, range_pct FROM days ORDER BY day': 'reekscache: hooguit eens per uur opnieuw (seriesRows)',
  'SELECT symbol, COUNT(*) AS n FROM ext_prices GROUP BY symbol': 'planMarket: eens per dag, en maar één keer per planning',
  "SELECT DISTINCT day FROM ext_perf WHERE kind = 'sector'": 'planMarket: eens per dag; ext_perf heeft een tiental rijen per dag',
  "SELECT day, kind, name, exchange, change FROM ext_perf WHERE name != '-' ORDER BY day": 'marketData: alleen bij nieuwe marktgegevens (marketDataCached)',
  'SELECT COUNT(*) AS n FROM news_hist': 'dbWatch: eens per dag (de status- en bronnenpagina gebruiken de bewaarde telling)',
  "SELECT SUM(LENGTH(tk) + LENGTH(headline) + LENGTH(IFNULL(source, '')) + LENGTH(url) + LENGTH(IFNULL(summary, '')) + 24) AS n FROM news_hist": 'dbWatch: eens per dag',
  'DELETE FROM news_hist WHERE t < (SELECT t FROM news_hist ORDER BY t DESC LIMIT 1 OFFSET ?)': 'dbWatch: eens per dag, alleen boven het maximum',
};
await test('geen volle tabelscans op groeiende tabellen (behalve de bekende, zeldzame)', async () => {
  const fs = await import('node:fs'), dir = new URL('../src/', import.meta.url);
  const src = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(new URL(f, dir), 'utf8')).join(' ');
  const sqls = new Set();
  // Elke tekst in de broncode die met SELECT, DELETE of UPDATE begint (ook als hij via een hulpfunctie naar prepare gaat)
  for (const m of src.matchAll(/(['"`])((?:SELECT|DELETE|UPDATE) (?:\\.|(?!\1)[^\n])*?)\1/g)) {
    const q = m[2].replace(/\\\\/g, '\\').replace(/\\'/g, "'");
    if (!q.includes('${') && /\b(FROM|SET)\b/.test(q)) sqls.add(q.replace(/\s+/g, ' ').trim());
  }
  assert.ok(sqls.size > 40, 'genoeg queries gevonden: ' + sqls.size);
  const bad = [], skipped = [];
  for (const q of sqls) {
    const args = (q.match(/\?/g) || []).map(() => null);
    let plan;
    try { plan = DB.db.prepare('EXPLAIN QUERY PLAN ' + q).all(...args); } catch (e) { skipped.push(q.slice(0, 60) + ' (' + e.message + ')'); continue; }
    const scans = plan.map((p) => /^SCAN (\w+)/.exec(p.detail || '')).filter(Boolean).map((m) => m[1]).filter((t) => BIG_TABLES.includes(t));
    if (scans.length && !SCAN_OK[q]) bad.push('[' + scans.join(', ') + '] ' + q);
  }
  // De testhulp toont maar vier regels van een fout: de volledige lijst daarom hier
  if (bad.length) console.log('       volle scans:\n         ' + bad.join('\n         '));
  if (process.env.SCAN_DEBUG) console.log('       queries: ' + sqls.size + ', overgeslagen: ' + skipped.length);
  if (skipped.length && process.env.SCAN_DEBUG) console.log('       overgeslagen:\n         ' + skipped.join('\n         '));
  assert.equal(bad.length, 0, 'volle tabelscan(s); voeg een index toe of zet de query met een reden in SCAN_OK:\n         ' + bad.join('\n         '));
});

// ---------- Vijf jaar aan gegevens: hoeveel rijen leest de Worker per ronde, en past alles in een D1-rij? ----------
// Met een bijna lege database valt een dure query niet op. Deze test vult de database zoals na vijf jaar met 30
// posities (met echte, lange namen) en 1500 orders, en meet (via rows_read, zoals D1 telt) wat een gewone ronde, een
// ronde met samenvatten en een ververs-vraag kosten. Ook mag geen enkele kv-regel groter zijn dan D1 toestaat (2 MB).
const ROUND_MAX = 3000;          // gewone ronde van 10 minuten (vijf jaar, 30 posities)
const HOURLY_MAX = 5000;         // ronde waarin het afgelopen uur wordt samengevat (de opbouw leest geen geschiedenis meer)
const RARE_MAX = 150000;         // zelden: alle jaren dagen opnieuw (splitsing, import, jaarwisseling)
const DAY_BUDGET = 4e5;          // geschat per dag: 8% van de gratis 5 miljoen
const FULL_MAX = 80000;          // een nieuw apparaat haalt één keer alle reeksen op
await test('vijf jaar, 30 posities: een ronde blijft ruim binnen de D1-daglimiet en elke kv-regel past', async () => {
  const T = WM._test;
  const HOUR = 3600e3, DAYMS = 864e5, YEARS = 5;
  const now = Date.now();
  const tks = Array.from({ length: 30 }, (_, i) => 'TK' + i);
  const NAMES = ['Taiwan Semiconductor Manufacturing Company Limited (ADR)', 'Alphabet Inc. Class A Common Stock', 'Vanguard S&P 500 UCITS ETF (USD) Accumulating',
    'iShares Core MSCI World UCITS ETF USD (Acc)', 'Berkshire Hathaway Inc. Class B', 'Novo Nordisk A/S (Sponsored ADR)'];
  const nameOf = (tk) => NAMES[Number(tk.slice(2)) % NAMES.length] + ' ' + tk;
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  DB.db.exec('BEGIN');
  const dIns = DB.db.prepare('INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct) VALUES (?,?,?,?,?,?,?,?,?,?)');
  for (let d = 1; d <= YEARS * 365; d++) { const t = now - d * DAYMS; const wd = new Date(t).getUTCDay(); if (wd === 0 || wd === 6) continue; tks.forEach((tk) => dIns.run(day(t), tk, nameOf(tk), 100, 101, 99, 102, 100, 3, 0.03)); }
  const hIns = DB.db.prepare('INSERT OR REPLACE INTO hours (hour, ticker, name, open, close, low, high, avg, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?)');
  for (let d = 1; d <= 60; d++) for (let h = 8; h <= 21; h++) { const t = Math.floor((now - d * DAYMS) / HOUR) * HOUR - (new Date(now).getUTCHours() - h) * HOUR; tks.forEach((tk) => hIns.run(t, tk, nameOf(tk), 1, 1, 1, 1, 1, 6, 1)); }
  const iIns = DB.db.prepare('INSERT OR REPLACE INTO intraday (ts, ticker, name, value, unrealized, price, qty) VALUES (?,?,?,?,?,?,?)');
  for (let k = 1; k <= 3 * 144; k++) { const t = Math.floor((now - k * 10 * 60e3) / 60000) * 60000; tks.forEach((tk) => iIns.run(t, tk, nameOf(tk), 100, 1, 10, 10)); }
  await T.ensureMarketTables(env);
  const pIns = DB.db.prepare('INSERT OR REPLACE INTO ext_prices (symbol, day, price) VALUES (?,?,?)');
  for (let n = 0; n < 120; n++) for (let d = 1; d <= 390; d++) pIns.run('SYM' + n, day(now - d * DAYMS), 50);
  const fIns = DB.db.prepare('INSERT OR REPLACE INTO ext_perf (day, kind, name, exchange, change) VALUES (?,?,?,?,?)');
  for (let d = 1; d <= 380; d++) for (let n = 0; n < 11; n++) fIns.run(day(now - d * DAYMS), 'sector', 'Sector ' + n, 'NYSE', 0.1);
  try {
    const nIns = DB.db.prepare('INSERT OR IGNORE INTO news_hist (tk, t, headline, source, url, summary) VALUES (?,?,?,?,?,?)');
    for (let k = 0; k < 20000; k++) nIns.run(tks[k % 15], now - k * 1200e3, 'Kop ' + k, 'Test', 'https://nieuws.test/' + k, '');
  } catch (e) { /* geen nieuwsarchief in deze database */ }
  // 1500 orders verspreid over vijf jaar
  try {
    const oIns = DB.db.prepare('INSERT OR REPLACE INTO orders (id, ts, ticker, name, side, qty, price, currency, fx_rate, net, realised, fee_fx, fee_other, kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (let k = 0; k < 1500; k++) oIns.run('load-' + k, now - k * DAYMS * YEARS * 365 / 1500, tks[k % 30], nameOf(tks[k % 30]), k % 3 ? 'BUY' : 'SELL', 1.5, 100, 'USD', 1.08, 150, 0, 0.15, 0, 'TRADE');
  } catch (e) { /* geen orderstabel in deze database */ }
  DB.db.exec('COMMIT');
  setKv('orders_schema', '1');
  // Zoals in productie: de dagen t/m gisteren zijn al samengevat. Anders blijft last_day van een eerdere test
  // (een vaste datum) staan en leest de ronde met samenvatten elke dag meer uurregels.
  setKv('last_day', day(now - DAYMS));
  await T.invalidateOrders(env);
  await T.invalidateSeries(env);

  const measure = async (fn) => {
    setKv('cf_usage', {});
    MEASURE.on = true;
    try { await fn(); } finally { MEASURE.on = false; }
    await WM._test.flushCalls(env);
    const u = JSON.parse(kv('cf_usage') || '{}');
    WRITES.push(Number(u.d1_write) || 0);
    return Number(u.d1_read) || 0;
  };
  const WRITES = [];
  // Een tijdstip binnen de meettijden, zo dicht mogelijk bij nu
  let at = Math.floor(now / 600e3) * 600e3;
  // (met ruimte voor de rondes erna: alle vier binnen de meettijden)
  for (let i = 0; i < 1000 && !(T.isLive(new Date(at)) && T.isLive(new Date(at + 5 * 60e3))); i++) at -= 600e3;
  assert.ok(T.isLive(new Date(at)), 'meettijd gevonden');
  // Dagtaken zijn al klaar; anders hangt de uitkomst af van het uur waarop je de test draait
  const dag = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' }).format(new Date(at));
  setKv('dagtaken', dag); setKv('orders_synced', dag); setKv('events_meer', ''); setKv('mkt_queue', '[]'); setKv('mkt_planned', T.lastUsDay ? T.lastUsDay(new Date(at)) : dag);
  const round = async (t, hourly) => {
    setKv('hk_hour', hourly ? '' : String(T.hourStart(t)));
    const pending = [];
    await W.scheduled({ cron: '*/10 * * * *', scheduledTime: t }, env, { waitUntil: (p) => { pending.push(p); } });
    await Promise.all(pending);
  };
  routes = t212Routes();
  await round(at, false);                                   // eerste ronde: vult de caches
  const normal = await measure(() => round(at + 60e3, false));
  // Ronde waarin uren worden samengevat en de reekscache van dit jaar opnieuw wordt opgebouwd (eens per uur)
  const hourly = await measure(async () => { setKv('series_cache', ''); await round(at + 120e3, true); });
  // Zeldzaam: ook de dagen van eerdere jaren opnieuw (splitsing, naamswijziging, import, herstel, jaarwisseling)
  const rare = await measure(async () => { await WM._test.invalidateSeries(env); await round(at + 150e3, true); });
  if (process.env.LOAD_DEBUG) { MEASURE.log = []; MEASURE.on = true; await WM._test.invalidateSeries(env); await round(at + 180e3, true); MEASURE.on = false; console.log(MEASURE.log.sort((a, b) => b[0] - a[0]).slice(0, 15).map((x) => '         ' + x[0] + '  ' + x[1]).join('\n')); MEASURE.log = null; }
  // Ververs-vraag van de site: niets veranderd (If-None-Match) en "wat is er nieuw sinds"
  const r1 = await req('/api/data?part=core&split=1');
  const tag = r1.headers.get('ETag');
  const ser = await jsonOf(await req('/api/data?part=series'));
  const poll = await measure(async () => {
    await req('/api/data?part=core&split=1', { headers: { 'If-None-Match': tag } });
    await req('/api/data?part=series&since=' + ser.seriesTs);
  });
  // Een nieuw apparaat (of een gewist apparaat) haalt één keer alle reeksen op; een tweede apparaat daarna leest ze uit de cache
  await WM._test.invalidateSeries(env);
  const full1 = await measure(() => req('/api/data?part=series'));
  const full2 = await measure(() => req('/api/data?part=series'));
  console.log('       nieuw apparaat: alle reeksen ' + full1 + ' rijen, nog een apparaat ' + full2);
  assert.ok(full1 <= FULL_MAX, 'alle reeksen lazen ' + full1 + ' rijen (grens ' + FULL_MAX + ')');
  assert.ok(full2 <= 50, 'tweede keer uit de cache: ' + full2);
  // Per dag: 144 rondes, waarvan 24 met samenvatten, plus twee apparaten die elke 5 minuten verversen
  const perDay = 120 * normal + 24 * hourly + 2 * 288 * poll;
  console.log('       geschreven rijen: gewone ronde ' + WRITES[0] + ', met samenvatten ' + WRITES[1] + ', zelden ' + WRITES[2] + ', ververs-vraag ' + WRITES[3]);
  console.log('       gelezen rijen: gewone ronde ' + normal + ', met samenvatten ' + hourly + ', zelden (alle jaren) ' + rare + ', ververs-vraag ' + poll + '; geschat per dag ' + Math.round(perDay));
  assert.ok(rare <= RARE_MAX, 'ronde met alle jaren opnieuw las ' + rare + ' rijen (grens ' + RARE_MAX + ')');
  // Idee 45: een ronde waarin geen positie veranderde, schrijft alleen de totaalregel (was 14 rijen, nu 9)
  assert.ok(WRITES[0] <= 10, 'gewone ronde zonder veranderingen schreef ' + WRITES[0] + ' rijen (grens 10)');
  assert.ok(normal <= ROUND_MAX, 'gewone ronde las ' + normal + ' rijen (grens ' + ROUND_MAX + ')');
  assert.ok(hourly <= HOURLY_MAX, 'ronde met samenvatten las ' + hourly + ' rijen (grens ' + HOURLY_MAX + ')');
  assert.ok(perDay <= DAY_BUDGET, 'geschat per dag ' + Math.round(perDay) + ' rijen (grens ' + DAY_BUDGET + ')');
  // Geen enkele kv-regel groter dan D1 toestaat (2 MB per rij); grote waarden staan in stukken (setBig)
  const big = DB.db.prepare('SELECT key, LENGTH(CAST(value AS BLOB)) AS b FROM kv ORDER BY b DESC LIMIT 3').all();
  console.log('       grootste kv-regels: ' + big.map((r) => r.key + ' ' + Math.round(r.b / 1000) + ' kB').join(', '));
  assert.ok(big[0].b < 2e6, 'kv-regel ' + big[0].key + ' is ' + big[0].b + ' bytes (D1: hoogstens 2 MB per rij)');
  // Het overzicht voor de site komt heel terug, ook als het in stukken staat
  const full = await jsonOf(await req('/api/data?part=series'));
  assert.ok(full.days && full.days.rows.length >= YEARS * 250 * 30 * 0.9, 'alle dagen terug: ' + (full.days && full.days.rows.length));
  routes = [];
  setKv('cf_usage', {});
});

await test('grote waarde in stukken: de verwijzing bevat geen NUL-teken en komt heel terug', async () => {
  const T = WM._test;
  const v = JSON.stringify({ x: 'é'.repeat(2e6) });
  await T.setBig(env, 'test_groot', v);
  const mark = kv('test_groot');
  assert.match(mark, /^~stukken:\d+$/, 'de verwijzing overleeft elke SQLite-koppeling: ' + JSON.stringify(String(mark).slice(0, 20)));
  assert.equal(await T.getBig(env, 'test_groot'), v);
  await T.setBig(env, 'test_groot', '{"klein":1}');
  assert.equal(await T.getBig(env, 'test_groot'), '{"klein":1}');
  assert.equal(DB.db.prepare("SELECT COUNT(*) AS n FROM kv WHERE key LIKE 'test_groot#%'").get().n, 0, 'oude stukken opgeruimd');
  DB.db.prepare("DELETE FROM kv WHERE key = 'test_groot'").run();
});

await test('vandaag per positie: bijgehouden met alleen nieuwe metingen, ook als een meting vervangen wordt of de dag wisselt', async () => {
  const T = WM._test;
  const base = Date.UTC(2031, 0, 7, 10, 0);   // een dinsdag, na alle andere metingen in deze tests
  const ins = DB.db.prepare('INSERT OR REPLACE INTO intraday (ts, ticker, name, value, unrealized, price, qty) VALUES (?,?,?,?,?,?,?)');
  const put = (ts, v) => { ins.run(ts, 'ZZZ', 'Test', v, 1, v / 2, 2); ins.run(ts, 'TOTAAL', 'Totaal', v, 1, null, null); };
  setKv('today_state', '');
  put(base, 100);
  let st = await T.todayState(env);
  assert.equal(st.t.ZZZ.o, 100); assert.equal(st.pos.length, 1); assert.equal(st.pos[0].ticker, 'ZZZ');
  put(base + 600e3, 120);
  put(base + 1200e3, 110);
  st = await T.todayState(env);
  assert.deepEqual([st.t.ZZZ.o, st.t.ZZZ.l, st.t.ZZZ.h, st.t.ZZZ.c, st.t.ZZZ.n], [100, 100, 120, 110, 3]);
  assert.equal(st.t.ZZZ.s / st.t.ZZZ.n, 110, 'gemiddelde');
  // Dezelfde meting opnieuw (zelfde tijdstip, andere waarde): vervangen, niet dubbel geteld
  put(base + 1200e3, 80);
  st = await T.todayState(env);
  assert.deepEqual([st.t.ZZZ.l, st.t.ZZZ.c, st.t.ZZZ.n], [80, 80, 3]);
  assert.equal(st.t.ZZZ.s, 300);
  assert.equal(st.pos[0].value, 80, 'positie van de laatste meting');
  // Niets nieuw: niets schrijven
  const before = kv('today_state');
  await T.todayState(env);
  assert.equal(kv('today_state'), before);
  // Een nieuwe dag begint opnieuw
  put(base + 864e5, 90);
  st = await T.todayState(env);
  assert.deepEqual([st.t.ZZZ.o, st.t.ZZZ.l, st.t.ZZZ.h, st.t.ZZZ.n], [90, 90, 90, 1]);
  // Hetzelfde in het overzicht voor de site
  const data = await T.buildData(env);
  const z = data.today.find((r) => r.ticker === 'ZZZ');
  assert.equal(z.current, 90); assert.equal(z.open, 90);
  assert.equal(data.intraday, undefined, 'het overzicht heeft geen reeksen meer');
  // Na een splitsing of import (invalidateSeries) begint hij opnieuw
  await T.invalidateSeries(env);
  assert.equal(kv('today_state'), '');
  DB.db.prepare('DELETE FROM intraday WHERE ts >= ?').run(base);
  setKv('today_state', '');
});

await test('marktgegevens: na een marktstap alleen de koersen van de gewijzigde symbolen opnieuw lezen', async () => {
  const T = WM._test;
  await T.ensureMarketTables(env);
  setKv('market_schema', '1');
  const before = kv('settings');
  setKv('settings', Object.assign(JSON.parse(before || '{}'), { watchlist: ['MKA', 'MKB'] }));
  const ins = DB.db.prepare('INSERT OR REPLACE INTO ext_prices (symbol, day, price) VALUES (?,?,?)');
  const day = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
  for (let d = 1; d <= 300; d++) { ins.run('MKA', day(d), 10); ins.run('MKB', day(d), 20); }
  const ce = Object.create(env); ce.DB = T.countingDb(DB);   // telt de gelezen rijen zoals de Worker zelf
  const reads = async (fn) => { setKv('cf_usage', {}); MEASURE.on = true; let out; try { out = await fn(); } finally { MEASURE.on = false; } await T.flushCalls(env); return [out, Number(JSON.parse(kv('cf_usage') || '{}').d1_read) || 0]; };
  await T.bumpMarket(env);
  const [full, rFull] = await reads(() => T.marketDataCached(ce));
  assert.equal(full.prices.MKA.length, 300); assert.equal(full.prices.MKB.length, 300);
  // Een marktstap gaf MKA een nieuwe slotkoers
  ins.run('MKA', day(0), 11);
  await T.bumpMarket(env, ['MKA']);
  const [inc, rInc] = await reads(() => T.marketDataCached(ce));
  assert.equal(inc.prices.MKA.length, 301); assert.equal(inc.prices.MKA[300][1], 11, 'nieuwe koers van MKA');
  assert.equal(inc.prices.MKB.length, 300, 'MKB uit de vorige versie');
  console.log('       marktgegevens: alles ' + rFull + ' rijen, na een marktstap ' + rInc);
  assert.ok(rInc < rFull - 250, 'de koersen van MKB niet opnieuw gelezen (' + rInc + ' tegen ' + rFull + ')');
  // Een andere wijziging (zonder symbolen): alles opnieuw
  await T.bumpMarket(env);
  assert.equal(kv('mkt_px_dirty'), '"all"');
  const [, rAll] = await reads(() => T.marketDataCached(ce));
  assert.ok(rAll >= rFull - 5, 'alles opnieuw: ' + rAll);
  DB.db.prepare("DELETE FROM ext_prices WHERE symbol IN ('MKA', 'MKB')").run();
  if (before != null) setKv('settings', before);
  setKv('market_cache', '');
  setKv('cf_usage', {});
});

await test('officieel, geruchten en belangrijk nieuws: herkennen, bewaren en één melding per bericht', async () => {
  const T = WM._test;
  // Herkennen
  assert.equal(T.newsKind({ source: 'Business Wire', headline: 'Acme announces third quarter results' }), 'official');
  assert.equal(T.newsKind({ source: 'GlobeNewswire', headline: 'Acme to present at conference' }), 'official');
  assert.equal(T.newsKind({ source: 'Reuters', headline: 'Acme in talks to buy Beta, people familiar with the matter say' }), 'rumour');
  assert.equal(T.newsKind({ source: 'Bloomberg', headline: 'Acme reportedly weighs sale of cloud unit' }), 'rumour');
  assert.equal(T.newsKind({ source: 'Reuters', headline: 'Acme shares rise after strong demand' }), null);
  assert.equal(T.newsBreaking({ headline: 'Nvidia reinstated Jensen Huang as CEO after board review' }), true);
  assert.equal(T.newsBreaking({ headline: 'Acme files for Chapter 11 bankruptcy' }), true);
  assert.equal(T.newsBreaking({ headline: 'Acme shares rise after strong demand' }), false);
  // Streng: alleen een gebeurtenis, geen kop die een woord noemt; geen claimadvocaten, lijstjes of vragen
  ['Apple CEO Tim Cook says AI is the future', 'Rosen Law Firm Encourages Acme Investors to Inquire About Securities Class Action Investigation',
    'Is Nvidia stock a buy after its acquisition of Run:ai?', 'Microsoft guidance beats estimates', 'Alphabet faces antitrust probe in EU', '3 Stocks to Buy Before the Fed Meets',
    'Apple could acquire Perplexity, analyst says', 'Shareholder alert: lawsuit filed against Acme'].forEach((h) => assert.equal(T.newsBreaking({ headline: h, source: 'Reuters' }), false, h));
  ['Pfizer to acquire Seagen in $43 billion deal', 'Intel slashes full-year guidance as demand falls', 'Boeing CFO steps down', 'Broadcom announces 10-for-1 stock split',
    'Walgreens cuts dividend by half', 'Meta to cut 10,000 jobs'].forEach((h) => assert.equal(T.newsBreaking({ headline: h, source: 'Reuters' }), true, h));
  assert.equal(T.newsBreaking({ headline: 'Pfizer to acquire Seagen', source: 'Motley Fool' }), false, 'beschouwende bron');
  // Oude markeringen opnieuw beoordeeld, en per aandeel hoogstens één breaking per etmaal
  const fb = T.flashBreakingNow([
    { t: 2e8 + 36e5, tk: 'PFE', headline: 'Pfizer to acquire Seagen, sources', breaking: true },
    { t: 2e8, tk: 'PFE', headline: 'Pfizer to acquire Seagen in $43 billion deal', breaking: true },
    { t: 1e8, tk: 'AAPL', headline: 'Apple CEO Tim Cook says AI is the future', breaking: true },
  ]);
  assert.deepEqual(fb.map((x) => !!x.breaking), [false, true, false]);
  // Elke ronde een paar aandelen; alleen officieel, gerucht of belangrijk komt in de lijst
  const at = Date.parse('2026-11-23T15:20:00Z'), sec = (ms) => Math.floor(ms / 1000);
  const NEWS = [
    { datetime: sec(at - 20 * 60e3), headline: 'Apple reinstates chief executive after board review', source: 'Reuters', url: 'https://n.test/1', summary: '' },
    { datetime: sec(at - 50 * 60e3), headline: 'Apple reportedly in talks to buy a chip designer', source: 'Bloomberg', url: 'https://n.test/2', summary: '' },
    { datetime: sec(at - 30 * 60e3), headline: 'Apple to present at investor conference', source: 'Business Wire', url: 'https://n.test/3', summary: '' },
    { datetime: sec(at - 40 * 60e3), headline: 'Apple shares edge higher', source: 'Reuters', url: 'https://n.test/4', summary: '' },
    { datetime: sec(at - 26 * 3600e3), headline: 'Apple CEO resigns', source: 'Reuters', url: 'https://n.test/5', summary: '' },
  ];
  const pushes = [];
  let asked = 0;
  routes = t212Routes().concat([[/finnhub\.io\/api\/v1\/company-news/, () => { asked++; return reply(NEWS); }],
    [/push\.test/, async (u, init) => { pushes.push(await decryptPush(init.body)); return reply('', 201); }]]);
  await req('/api/push/subscribe', { method: 'POST', body: { sub: { endpoint: 'https://push.test/news', keys: { p256dh: b64u(pubRaw), auth: b64u(sub.auth) } } } });
  setKv('news_flash', '');
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5, news: 'all' } } });
  const fenv = Object.assign(Object.create(env), { FINNHUB_KEY: 'fh-test' });
  const calls = await T.newsWatch(fenv, at);
  assert.ok(calls >= 1 && asked === calls, 'Finnhub gevraagd: ' + asked);
  const fl = JSON.parse(kv('news_flash'));
  const urls = fl.items.map((x) => x.url).sort();
  assert.deepEqual(urls, ['https://n.test/1', 'https://n.test/2', 'https://n.test/3', 'https://n.test/5'], 'gewoon nieuws niet in de lijst');
  assert.equal(fl.items.find((x) => x.url === 'https://n.test/2').kind, 'rumour');
  assert.equal(fl.items.find((x) => x.url === 'https://n.test/3').kind, 'official');
  assert.equal(fl.items.find((x) => x.url === 'https://n.test/1').breaking, true);
  // Eén melding: het verse belangrijke bericht; het oude (26 uur) en de niet-belangrijke niet
  // (Elk aangemeld testapparaat krijgt dezelfde melding: tel unieke berichten)
  const uniq = () => [...new Map(pushes.filter((p) => /^news-/.test(p.tag || '')).map((p) => [p.body, p])).values()];
  const news = uniq();
  assert.equal(news.length, 1, JSON.stringify(pushes));
  assert.match(news[0].title, /belangrijk nieuws/);
  assert.match(news[0].body, /reinstates/);
  // Nog een ronde: dezelfde berichten geven geen tweede melding
  await T.newsWatch(fenv, at + 600e3);
  assert.equal(uniq().length, 1);
  // Alleen officieel: een vers belangrijk gerucht geeft geen melding
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5, news: 'official' } } });
  NEWS.push({ datetime: sec(at), headline: 'Apple reportedly plans takeover of a streaming firm', source: 'Bloomberg', url: 'https://n.test/6', summary: '' });
  await T.newsWatch(fenv, at + 1200e3);
  assert.equal(uniq().length, 1, 'gerucht niet gemeld bij "alleen officieel"');
  assert.ok(JSON.parse(kv('news_flash')).items.some((x) => x.url === 'https://n.test/6'), 'wel in de lijst');
  // De site krijgt de lijst mee
  const data = await T.buildData(env);
  assert.ok(Array.isArray(data.newsFlash) && data.newsFlash.length >= 5);
  await req('/api/settings', { method: 'POST', body: { alerts: { move: 5, earnings: true, insider: true, drift: 5, news: 'all' } } });
  setKv('news_flash', '');
  routes = [];
});

// Nagebootste klok: new Date() zonder argument en Date.now() geven het gekozen tijdstip (idee 59)
async function withClock(iso, fn) {
  const Real = globalThis.Date, at = Real.parse(iso);
  globalThis.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [at])); } static now() { return at; } };
  try { return await fn(); } finally { globalThis.Date = Real; }
}

await test('jaarwisseling: eerdere jaren één keer opnieuw gelezen, daarna uit de cache, en geen dag dubbel (idee 59)', async () => {
  const T = WM._test;
  const ins = DB.db.prepare('INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct) VALUES (?,?,?,?,?,?,?,?,?,?)');
  ['2030-12-30', '2030-12-31', '2031-01-02'].forEach((d, i) => ins.run(d, 'JWX', 'Jaarwissel', 100 + i, 101 + i, 99, 102, 100, 3, 0.03));
  await T.invalidateSeries(env);
  // Hoe vaak de dagen van eerdere jaren (series_old) uit D1 komen
  const rows = async (iso) => {
    MEASURE.log = []; MEASURE.on = true;
    let r;
    try { r = await T.seriesRows(env, Date.parse(iso)); } finally { MEASURE.on = false; }
    const n = MEASURE.log.filter(([, sql]) => /FROM days WHERE day < \?/.test(sql)).length;
    MEASURE.log = null;
    return { r, n };
  };
  try {
    assert.equal((await rows('2030-12-31T12:00:00Z')).n, 1, 'eerste keer: eerdere jaren gelezen');
    assert.equal((await rows('2030-12-31T15:00:00Z')).n, 0, 'zelfde jaar: uit de cache');
    const nieuw = await rows('2031-01-02T12:00:00Z');
    assert.equal(nieuw.n, 1, 'nieuw jaar: eerdere jaren één keer opnieuw');
    assert.equal((await rows('2031-01-02T15:00:00Z')).n, 0, 'daarna weer uit de cache');
    assert.deepEqual(nieuw.r.dys.filter((r) => r.ticker === 'JWX').map((r) => r.day), ['2030-12-30', '2030-12-31', '2031-01-02']);
  } finally {
    DB.db.prepare("DELETE FROM days WHERE ticker = 'JWX'").run();
    await T.invalidateSeries(env);
  }
});

await test('schrikkeldag en een Amerikaanse feestdag: lege sectordag gemarkeerd en niet opnieuw opgehaald (idee 59)', async () => {
  const T = WM._test;
  assert.equal(T.dayOf(Date.parse('2028-02-29T12:00:00Z')), '2028-02-29');
  assert.equal(T.shiftDay('2028-03-01', -1), '2028-02-29');
  assert.equal(T.shiftDay('2027-03-01', -1), '2027-02-28');
  assert.equal(T.tradingDay(Date.parse('2028-02-29T12:00:00Z')), '2028-02-29'); // dinsdag
  assert.equal(T.tradingDay(Date.parse('2032-02-29T12:00:00Z')), '2032-02-27'); // zondag -> vrijdag
  // Thanksgiving (donderdag 26 november 2026): de Amerikaanse beurs is dicht, FMP geeft een lege lijst
  const HOLIDAY = '2026-11-26';
  const e = Object.assign({}, env, { FMP_KEY: 'fmp' });
  DB.db.prepare("DELETE FROM ext_perf WHERE day = ?").run(HOLIDAY);
  await withClock('2026-11-27T12:00:00Z', async () => {
    setKv('mkt_planned', '');
    await T.planMarket(e);
    assert.ok(JSON.parse(kv('mkt_queue')).includes('perf:' + HOLIDAY), 'feestdag eerst ingepland');
    routes = [[/financialmodelingprep\.com\/stable\/(sector|industry)-performance-snapshot/, reply([])]];
    setKv('mkt_queue', ['perf:' + HOLIDAY]);
    await req('/api/market', { method: 'POST', env: e });
    assert.equal(DB.db.prepare("SELECT COUNT(*) AS n FROM ext_perf WHERE day = ? AND name = '-'").get(HOLIDAY).n, 1, 'lege dag gemarkeerd');
    setKv('mkt_planned', '');
    await T.planMarket(e);
    assert.ok(!JSON.parse(kv('mkt_queue')).includes('perf:' + HOLIDAY), 'gemarkeerde feestdag niet opnieuw');
  });
  routes = [];
  setKv('mkt_queue', '[]');
  setKv('mkt_planned', '');
});

await test('zomer- en wintertijd: 23 en 25 uurregels, elke meting in precies één dag, en een tweede ronde schrijft niets (idee 59)', async () => {
  const T = WM._test;
  // Eigen lege database met hetzelfde schema, zodat de gedeelde testgegevens onaangeroerd blijven
  const D2 = new D1();
  for (const { sql } of DB.db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC").all()) D2.db.exec(sql);
  const e2 = Object.assign({}, env, { DB: D2 });
  const count = (sql, ...a) => D2.db.prepare(sql).get(...a).n;
  for (const [day, uren] of [['2026-03-29', 23], ['2026-10-25', 25]]) {
    for (const t of ['intraday', 'hours', 'days', 'kv']) D2.db.exec('DELETE FROM ' + t);
    // Elke 10 minuten een meting, van de middag ervoor tot de middag erna (UTC); de waarde telt op
    const ins = D2.db.prepare('INSERT INTO intraday (ts, ticker, name, value, price) VALUES (?,?,?,?,?)');
    const from = Date.parse(T.shiftDay(day, -1) + 'T12:00:00Z'), to = Date.parse(T.shiftDay(day, 1) + 'T12:00:00Z');
    const pts = [];
    for (let ts = from, i = 0; ts < to; ts += 600e3, i++) { ins.run(ts, 'DST', 'Tijdwissel', i, 10); pts.push({ ts, v: i, d: T.dayOf(ts) }); }
    const now = new Date(Date.parse(T.shiftDay(day, 3) + 'T12:00:00Z'));
    await T.housekeeping(e2, now);
    // Uurregels van de dag zelf: 23 in maart (02:00 bestaat niet), 25 in oktober (02:00 komt twee keer)
    const hrs = D2.db.prepare('SELECT hour, n FROM hours WHERE ticker = ?').all('DST').filter((h) => T.dayOf(h.hour) === day);
    assert.equal(hrs.length, uren, day + ': uurregels');
    assert.equal(new Set(hrs.map((h) => h.hour)).size, uren, day + ': geen uur dubbel');
    // Dagregel: alle metingen van de Amsterdamse dag, open en slot op de grens van middernacht
    const own = pts.filter((p) => p.d === day);
    assert.equal(own.length, uren * 6);
    const d = D2.db.prepare('SELECT * FROM days WHERE day = ? AND ticker = ?').get(day, 'DST');
    assert.equal(d.n, uren * 6, day + ': metingen in de dagregel');
    assert.equal(d.open, own[0].v, day + ': open is de eerste meting na middernacht');
    assert.equal(d.close, own[own.length - 1].v, day + ': slot is de laatste meting voor middernacht');
    // Elke meting van de afgeronde dagen in precies één dagregel
    const done = pts.filter((p) => p.d < T.dayOf(now.getTime()));
    assert.equal(count('SELECT SUM(n) AS n FROM days WHERE ticker = ?', 'DST'), done.length, day + ': som van de dagregels');
    // Tweede ronde op hetzelfde moment: niets nieuws, dus niets geschreven
    const before = count('SELECT COUNT(*) AS n FROM hours') + count('SELECT COUNT(*) AS n FROM days');
    const msg = await T.housekeeping(e2, now);
    assert.ok(!/uurregels|dagregels/.test(msg), day + ': tweede ronde schreef: ' + msg);
    assert.equal(count('SELECT COUNT(*) AS n FROM hours') + count('SELECT COUNT(*) AS n FROM days'), before);
  }
});

// De echte uitvoer van /api/data tegen het contract in docs/js/types.d.ts, met TypeScript (idee 61).
// TypeScript: de versie in TSC (pad naar tsc), anders via npx typescript@5.6.3, net als tools/check-types.mjs.
// Kan TypeScript niet starten (geen verbinding), dan slaat de test zich over, behalve in GitHub Actions.
await test('gegevens van /api/data volgen het contract in types.d.ts (idee 61)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  routes = t212Routes();
  await req('/api/run', { method: 'POST' });
  const core = await jsonOf(await req('/api/data?part=core&split=1'));
  const extra = await jsonOf(await req('/api/data?part=extra'));
  const series = await jsonOf(await req('/api/data?part=series'));
  const delta = await jsonOf(await req('/api/data?part=series&since=' + (series.seriesTs - 1)));
  for (const [naam, d] of [['extra', extra], ['series', series]]) {
    ['orders', 'intraday', 'hours', 'days'].filter((k) => d[k]).forEach((k) => assert.ok(d[k].rows.length, naam + '.' + k + ' is leeg; dan zegt de controle weinig'));
  }
  // Lange tabellen inkorten: het gaat om de vorm, niet om elke regel
  const kort = (d) => JSON.stringify(d, (k, v) => (k === 'rows' && Array.isArray(v) ? v.slice(0, 5) : v));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-'));
  fs.writeFileSync(path.join(dir, 'contract.ts'), [
    'const core: ContractCore = ' + kort(core) + ';',
    'const extra: ContractExtra = ' + kort(extra) + ';',
    'const series: ContractSeries = ' + kort(series) + ';',
    'const delta: ContractSeries = ' + kort(delta) + ';',
    'export { core, extra, series, delta };', ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, target: 'es2022', lib: ['es2022', 'dom'], types: [], skipLibCheck: true },
    files: [fileURLToPath(new URL('../../docs/js/types.d.ts', import.meta.url)), 'contract.ts'],
  }));
  const cmd = process.env.TSC ? [process.env.TSC, ['-p', '.']] : ['npx', ['--yes', '-p', 'typescript@5.6.3', 'tsc', '-p', '.']];
  const r = spawnSync(cmd[0], cmd[1], { cwd: dir, encoding: 'utf8', shell: process.platform === 'win32', timeout: 180000 });
  const out = ((r.stdout || '') + (r.stderr || '')).trim();
  fs.rmSync(dir, { recursive: true, force: true });
  if ((r.error || (r.status !== 0 && !/error TS\d+/.test(out))) && !process.env.GITHUB_ACTIONS) {
    console.log('       TypeScript kon niet starten; contract niet gecontroleerd. ' + (r.error ? r.error.message : out.slice(0, 200)));
    return;
  }
  const fouten = out.split(/\r?\n/).filter((l) => /error TS\d+/.test(l)).map((l) => l.replace(/^.*contract\.ts/, 'contract.ts').slice(0, 300));
  assert.equal(r.status, 0, 'de uitvoer wijkt af van het contract in docs/js/types.d.ts:\n         ' + (fouten.slice(0, 8).join('\n         ') || out.slice(0, 500)));
});

await test('nieuws: alleen https-links worden bewaard, geen javascript: of data:', async () => {
  const fl = { items: [] };
  const at = Date.now();
  const fresh = WM._test.flashMerge(fl, 'AAPL', [
    { headline: 'Press release: Goed bericht', url: 'https://voorbeeld.nl/1', datetime: Math.floor(at / 1000), source: 'Test' },
    { headline: 'Press release: Kwaad bericht', url: 'javascript:alert(1)', datetime: Math.floor(at / 1000), source: 'Test' },
    { headline: 'Press release: Ook kwaad', url: 'data:text/html,x', datetime: Math.floor(at / 1000), source: 'Test' },
  ], at);
  assert.deepEqual(fresh.map((x) => x.url), ['https://voorbeeld.nl/1']);
});

await test('volglijst vaker: koers van Finnhub, een minuut in het geheugen, alleen symbolen van de volglijst', async () => {
  const e = Object.assign({}, env, { FINNHUB_KEY: 'fh-test' });
  await req('/api/settings', { method: 'POST', body: { watchlist: ['ASML', 'LMT', 'KO'] } });
  WM._test.wqClear();
  let n = 0;
  routes = [[/finnhub\.io\/api\/v1\/quote\?symbol=(\w+)/, (u) => { n++; const sym = /symbol=(\w+)/.exec(u)[1]; return reply(sym === 'ASML' ? { c: 0, dp: null, t: 0 } : { c: 100 + n, dp: 1.5, t: 1795557240 }); }]];
  const a = await jsonOf(await req('/api/watchquotes?syms=LMT,KO,ASML,NVDA,LMT,../x', { env: e }));
  assert.ok(a.ok);
  assert.deepEqual(Object.keys(a.quotes).sort(), ['ASML', 'KO', 'LMT'], 'alleen de volglijst, zonder dubbele');
  assert.equal(n, 3, 'één verzoek per symbool');
  assert.equal(a.quotes.LMT.dp, 1.5);
  assert.equal(a.quotes.ASML.c, 0, 'onbekend bij Finnhub: koers 0, de site slaat het daarna over');
  await req('/api/watchquotes?syms=LMT,KO', { env: e });
  assert.equal(n, 3, 'binnen een minuut uit het geheugen');
  // Limiet: stoppen en de bron op pauze, de rest uit het geheugen
  WM._test.wqClear();
  routes = [[/finnhub\.io/, reply({ error: 'limit' }, 429)]];
  calls = [];
  const b = await jsonOf(await req('/api/watchquotes?syms=LMT,KO', { env: e }));
  assert.ok(b.limited && !Object.keys(b.quotes).length);
  assert.equal(calls.filter((c) => /finnhub/.test(c.url)).length, 1, 'na een 429 geen verzoeken meer');
  // Zonder sleutel: niets ophalen, wel uitleg
  const c = await jsonOf(await req('/api/watchquotes?syms=LMT'));
  assert.ok(c.why && !Object.keys(c.quotes).length);
  setKv('src_health', '{}');
  routes = [];
});

await test('geen dubbele metingen: onveranderd alleen het totaal, elk uur alles, en een verkochte positie valt weg (idee 45)', async () => {
  const T = WM._test;
  const round = async (t, list) => {
    routes = [[/t212\.test\/api\/v0\/equity\/positions/, reply(list)], [/t212\.test\/api\/v0\/equity\/account\/summary/, reply({ currency: 'EUR', cash: { availableToTrade: 80, inPies: 0, reservedForOrders: 0 } })]];
    setKv('hk_hour', String(T.hourStart(t)));   // geen opruimronde in deze test
    const pending = [];
    await W.scheduled({ cron: '*/10 * * * *', scheduledTime: t }, env, { waitUntil: (p) => { pending.push(p); } });
    await Promise.all(pending);
  };
  const n = (t) => DB.db.prepare('SELECT COUNT(*) AS n FROM intraday WHERE ts = ?').get(t).n;
  const total = (t) => DB.db.prepare('SELECT price FROM intraday WHERE ts = ? AND ticker = ?').get(t, 'TOTAAL');
  const t1 = Date.parse('2031-03-04T10:00:00Z'), t2 = t1 + 600e3, t3 = t1 + 1200e3, t4 = t1 + 3600e3, t5 = t4 + 600e3;
  const changed = [Object.assign({}, T212_POS[0], { currentPrice: 235, walletImpact: Object.assign({}, T212_POS[0].walletImpact, { currentValue: 410 }) }), T212_POS[1]];
  try {
    await round(t1, T212_POS);
    assert.equal(n(t1), 3, 'eerste meting: alle posities en het totaal');
    assert.equal(total(t1).price, 2, 'totaalregel draagt het aantal posities');
    await round(t2, T212_POS);
    assert.equal(n(t2), 1, 'niets veranderd: alleen het totaal');
    let st = await T.todayState(env);
    assert.deepEqual(st.pos.map((p) => p.ticker).sort(), ['AAPL', 'VUAG'], 'posities blijven bekend');
    await round(t3, changed);
    assert.equal(n(t3), 2, 'één positie veranderd: die en het totaal');
    await round(t4, changed);
    assert.equal(n(t4), 3, 'nieuw uur: weer alles');
    assert.deepEqual(((await T.lastRows(env)) || []).map((r) => r.ticker).sort(), ['AAPL', 'VUAG']);
    await round(t5, [changed[0]]);
    assert.equal(n(t5), 2, 'een positie minder: volledige meting');
    st = await T.todayState(env);
    assert.deepEqual(st.pos.map((p) => p.ticker), ['AAPL'], 'de verkochte positie valt weg');
    assert.equal(st.pos[0].value, 410);
    const d = await jsonOf(await req('/api/data?part=core&split=1'));
    assert.deepEqual(d.positions.map((p) => p.ticker), ['AAPL'], 'de site krijgt de posities van de laatste meting');
  } finally {
    DB.db.prepare('DELETE FROM intraday WHERE ts >= ?').run(t1);
    setKv('meas_last', '');
    await T.invalidateSeries(env);
    routes = [];
  }
});

await test('vrij saldo: het totaal van Trading 212 is leidend, geld in een pie met lopende orders telt niet dubbel', async () => {
  const T = WM._test;
  const round = async (t, summary) => {
    routes = [[/t212\.test\/api\/v0\/equity\/positions/, reply(T212_POS)], [/t212\.test\/api\/v0\/equity\/account\/summary/, reply(summary)]];
    setKv('hk_hour', String(T.hourStart(t)));
    const pending = [];
    await W.scheduled({ cron: '*/10 * * * *', scheduledTime: t }, env, { waitUntil: (p) => { pending.push(p); } });
    await Promise.all(pending);
    return JSON.parse(kv('cash_now'));
  };
  const t1 = Date.parse('2031-03-06T10:00:00Z');
  try {
    // Posities samen 920; 101 net gestort en in een pie gezet: staat zowel in pies als gereserveerd voor de orders
    let c = await round(t1, { currency: 'EUR', cash: { availableToTrade: 20, inPies: 101, reservedForOrders: 101 }, totalValue: 1041 });
    assert.equal(c.cash, 121, 'vrij saldo = totaal van Trading 212 min de posities');
    assert.equal(c.t212, 1041);
    assert.deepEqual(c.parts, { free: 20, pies: 101, orders: 101 }, 'de onderdelen gaan mee voor de uitleg');
    // Zonder totaal in het antwoord: de som zoals voorheen
    c = await round(t1 + 600e3, { currency: 'EUR', cash: { availableToTrade: 20, inPies: 5, reservedForOrders: 10 } });
    assert.equal(c.cash, 35);
    assert.ok(!('t212' in c));
    // Totaal lager dan de posities (andere momentopname): nooit een negatief saldo
    c = await round(t1 + 1200e3, { currency: 'EUR', cash: { availableToTrade: 0 }, totalValue: 900 });
    assert.equal(c.cash, 0);
  } finally {
    DB.db.prepare('DELETE FROM intraday WHERE ts >= ?').run(t1);
    setKv('meas_last', '');
    setKv('cash_now', JSON.stringify({ cash: 80, at: '2026-11-18T12:00:00' }));
    await T.invalidateSeries(env);
    routes = [];
  }
});

await test('geld dat stilstaat: sinds wanneer minstens 100 euro vrij staat en de laagste stand (idee 6)', async () => {
  const T = WM._test;
  const round = async (t, cash) => {
    routes = [[/t212\.test\/api\/v0\/equity\/positions/, reply(T212_POS)], [/t212\.test\/api\/v0\/equity\/account\/summary/, reply({ currency: 'EUR', cash: { availableToTrade: cash, inPies: 0, reservedForOrders: 0 } })]];
    setKv('hk_hour', String(T.hourStart(t)));
    const pending = [];
    await W.scheduled({ cron: '*/10 * * * *', scheduledTime: t }, env, { waitUntil: (p) => { pending.push(p); } });
    await Promise.all(pending);
    return JSON.parse(kv('cash_now'));
  };
  const t1 = Date.parse('2031-03-05T10:00:00Z');
  try {
    let c = await round(t1, 80);
    assert.equal(c.cash, 80);
    assert.ok(!c.idle, 'onder 100 euro: niets');
    c = await round(t1 + 600e3, 150);
    assert.ok(c.idle && c.idle.low === 150, 'boven 100 euro: begin van de periode');
    const since = c.idle.since;
    c = await round(t1 + 1200e3, 120);
    assert.equal(c.idle.since, since, 'zelfde periode');
    assert.equal(c.idle.low, 120, 'laagste stand sindsdien');
    c = await round(t1 + 1800e3, 300);
    assert.equal(c.idle.low, 120);
    c = await round(t1 + 2400e3, 40);
    assert.ok(!c.idle, 'weer onder 100 euro: periode voorbij');
    const d = await jsonOf(await req('/api/data?part=core&split=1'));
    assert.equal(d.cashNow.cash, 40);
  } finally {
    DB.db.prepare('DELETE FROM intraday WHERE ts >= ?').run(t1);
    setKv('meas_last', '');
    setKv('cash_now', JSON.stringify({ cash: 80, at: '2026-11-18T12:00:00' }));
    await T.invalidateSeries(env);
    routes = [];
  }
});

await test('boekhouding nakijken: aantallen uit de orders tegen de laatste meting, met splitsing, naamswijziging en ontbrekende orders (idee 47)', async () => {
  const T = WM._test;
  const D2 = new D1();
  for (const { sql } of DB.db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC").all()) D2.db.exec(sql);
  const e2 = Object.assign({}, env, { DB: D2 });
  const ts = Date.parse('2026-11-20T10:00:00Z');
  const ins = D2.db.prepare('INSERT INTO intraday (ts, ticker, name, value, unrealized, price, qty) VALUES (?,?,?,?,?,?,?)');
  [['AAPL', 2], ['VUAG', 5], ['NVDA', 1.5], ['META', 1], ['KO', 3]].forEach(([tk, q]) => ins.run(ts, tk, tk, 100, 0, 10, q));
  ins.run(ts, 'TOTAAL', 'Totaal', 500, 0, 5, null);
  const o = D2.db.prepare('INSERT INTO orders (id, ts, ticker, name, side, qty, price, currency, fx_rate, net, realised, fee_fx, fee_other, kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const ord = (id, day, tk, side, q) => o.run(id, Date.parse(day + 'T12:00:00Z'), tk, tk, side, q, 10, 'USD', 1, 10, null, 0, 0, 'TRADE');
  ord('a1', '2026-01-05', 'AAPL', 'BUY', 1.2); ord('a2', '2026-02-05', 'AAPL', 'BUY', 1); ord('a3', '2026-03-05', 'AAPL', 'SELL', 0.2);
  ord('v1', '2025-06-01', 'VUAG', 'BUY', 3);              // positie sinds januari 2025: oudere orders ontbreken
  ord('n1', '2026-01-05', 'NVDA', 'BUY', 0.15);           // daarna 10 op 1 gesplitst
  ord('f1', '2026-01-05', 'FB', 'BUY', 1);                // heet nu META
  ord('k1', '2026-01-05', 'KO', 'BUY', 2.5);              // echt verschil
  ord('m1', '2026-01-05', 'MSFT', 'BUY', 1);              // volgens de orders in bezit, niet gemeten
  D2.db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run('pos_extra', JSON.stringify({ VUAG: { since: '2025-01-10T09:00:00Z' }, KO: { since: '2026-01-05T09:00:00Z' } }));
  D2.db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run('corp_actions', JSON.stringify([
    { kind: 'split', ticker: 'NVDA', ratio: 10, day: '2026-06-10' }, { kind: 'naam', from: 'FB', to: 'META', day: '2026-03-01' }]));
  WM._test.kvMemoClear();
  const msg = await T.ledgerCheck(e2, true);
  assert.match(msg, /3 van 5 posities/);
  const L = JSON.parse(D2.db.prepare("SELECT value FROM kv WHERE key = 'ledger_check'").get().value);
  const by = Object.fromEntries(L.items.map((x) => [x.tk, x]));
  assert.deepEqual(Object.keys(by).sort(), ['KO', 'MSFT', 'VUAG']);
  assert.equal(by.VUAG.why, 'orders_missing');
  assert.equal(by.KO.why, 'diff');
  assert.equal(by.KO.diff, 0.5);
  assert.equal(by.MSFT.why, 'not_held');
  assert.equal(L.csv, false);
  // Binnen een week niet opnieuw
  assert.equal(await T.ledgerCheck(e2, false), '');
  WM._test.kvMemoClear();
});

await test('uurregels bewaren in R2: per maand samengevoegd vóór het opruimen, terug te halen via /api/uren (idee 49)', async () => {
  const T = WM._test;
  const D2 = new D1();
  for (const { sql } of DB.db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC").all()) D2.db.exec(sql);
  const store = new Map();
  let failPut = false;
  const bucket = {
    get: async (k) => (store.has(k) ? { text: async () => store.get(k) } : null),
    put: async (k, v) => { if (failPut) throw new Error('R2 weigert'); store.set(k, String(v)); },
    list: async () => ({ objects: [] }), delete: async (k) => { store.delete(k); },
  };
  const e2 = Object.assign({}, env, { DB: D2, BACKUP: bucket });
  const now = new Date('2026-11-24T05:00:00Z');
  const ins = D2.db.prepare('INSERT OR REPLACE INTO hours (hour, ticker, name, open, close, low, high, avg, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?)');
  const h = (iso, tk, v) => ins.run(Date.parse(iso), tk, tk, v, v, v, v, v, 6, null);
  h('2026-08-30T10:00:00Z', 'TOTAAL', 100); h('2026-08-30T10:00:00Z', 'AAPL', 40); h('2026-09-02T10:00:00Z', 'TOTAAL', 101);
  h('2026-11-20T10:00:00Z', 'TOTAAL', 150);   // recent: blijft in D1
  const hours = () => D2.db.prepare('SELECT COUNT(*) AS n FROM hours').get().n;
  const clean = async () => { D2.db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('cleanup_day', '')").run(); WM._test.kvMemoClear(); return T.cleanupOld(e2, now); };
  // Lukt het schrijven naar R2 niet, dan blijven de uurregels staan
  failPut = true;
  await clean();
  assert.equal(hours(), 4, 'niets weggehaald zonder kopie in R2');
  failPut = false;
  await clean();
  assert.equal(hours(), 1, 'na de kopie weggehaald');
  assert.deepEqual([...store.keys()].sort(), ['uren/2026-08.json', 'uren/2026-09.json']);
  // Volgende ronde: samenvoegen met wat er al staat
  h('2026-09-03T10:00:00Z', 'TOTAAL', 102);
  await clean();
  assert.equal(JSON.parse(store.get('uren/2026-09.json')).rows.length, 2, 'samengevoegd');
  // Terughalen: alleen het totaal, en een ongeldige maand geweigerd
  const r = await jsonOf(await req('/api/uren?maand=2026-08&tk=TOTAAL', { env: e2 }));
  assert.ok(r.on && r.rows.length === 1 && r.rows[0][1] === 'TOTAAL' && r.rows[0][3] === 100);
  assert.equal((await req('/api/uren?maand=../x', { env: e2 })).status, 400);
  assert.equal((await jsonOf(await req('/api/uren?maand=2025-01', { env: e2 }))).rows.length, 0, 'lege maand');
  // Zonder R2: uit, en het opruimen werkt zoals vroeger
  const off = await jsonOf(await req('/api/uren?maand=2026-08'));
  assert.equal(off.on, false);
  WM._test.kvMemoClear();
});

// Tests van losse onderdelen: elk bestand in test/extra/ exporteert async (hulp) => …
const extraDir = new URL('./extra/', import.meta.url);
const hulp = { test, assert, req, jsonOf, kv, setKv, DB, D1, env, WM, W, reply, cronRun, calls: () => calls, nep: (r) => { routes = r; calls = []; } };
for (const f of (await import('node:fs')).readdirSync(extraDir).sort()) if (f.endsWith('.mjs')) await (await import(new URL(f, extraDir))).default(hulp);

console.log((failed ? failed + ' fout, ' : '') + passed + ' geslaagd');
process.exit(failed ? 1 : 0);
