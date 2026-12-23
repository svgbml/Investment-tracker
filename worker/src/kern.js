// Investeringstracker – gedeelde basis: instellingen, database, sleutels, bronstatus, tijd en opslag in kv.
import { budgetInfo } from './beheer.js';
import { getSettings } from './instellingen.js';
import { DISCORD_RE } from './kanalen.js';
import { alertOnce, pushSubs } from './meldingen.js';
import { auditLog } from './toegang.js';

const TZ = 'Europe/Amsterdam';
const LIVE_WEEKDAYS = [1, 2, 3, 4, 5];
// Handelsuren (Europa en VS): daarbuiten haalt de Worker naast het meten ook orders en marktgegevens op
const MARKET_START = '08:00';
const MARKET_END = '22:30';
const KEEP_INTRADAY_MS = 3 * 864e5;
const HOUR_MS = 3600e3;
const TOTAL = 'TOTAAL';
const EVENTS_CRON = '17 5 * * *';

// ---------- Verbruik per bron: elk extern verzoek telt mee (zie /api/status) ----------
// Deze functie overschaduwt de globale fetch in elke module die hem uit kern.js importeert (doe dat altijd, anders telt het verzoek niet mee); de echte staat in globalThis.fetch.
const CALL_COUNTS = new Map();
// Live koersen in het geheugen (zie liveQuotes)
const QUOTES_MS = 2000;
const QUOTES = { t: 0, out: null };
const CALL_HOSTS = [
  [/financialmodelingprep/, 'fmp'], [/finnhub/, 'finnhub'], [/alphavantage/, 'alphavantage'], [/twelvedata/, 'twelvedata'],
  [/tiingo\.com/, 'tiingo'], [/massive\.com|polygon\.io/, 'polygon'], [/marketaux\.com/, 'marketaux'], [/openfigi\.com/, 'openfigi'], [/gdeltproject\.org/, 'gdelt'],
  [/sec\.gov/, 'sec'], [/stlouisfed/, 'fred'], [/frankfurter|ecb\.europa/, 'ecb'], [/eurostat/, 'eurostat'], [/trading212/, 't212'],
  [/ishares|blackrock/, 'ishares'], [/resend/, 'resend'], [/house\.gov/, 'house'], [/senate\.gov/, 'senate'],
];
function fetch(input, init) {
  try {
    const u = typeof input === 'string' ? input : (input && input.url) || '';
    const hit = CALL_HOSTS.find((h) => h[0].test(u));
    if (hit) CALL_COUNTS.set(hit[1], (CALL_COUNTS.get(hit[1]) || 0) + 1);
  } catch (e) { /* tellen is bijzaak */ }
  return globalThis.fetch(input, init);
}
// Wie schrijft er (idee 271): de tabel, en bij kv de soort sleutel (zonder stuknummer, ticker of datum)
function schrijver(sql, args) {
  const m = /\b(?:INTO|UPDATE|DELETE FROM)\s+(\w+)/i.exec(sql), t = m ? m[1] : 'overig';
  return t === 'kv' ? 'kv:' + String((args && args[0]) || '').replace(/#.*$/, '').replace(/^(rs|fin|val|peil|dagwijz)_.*$/, '$1_') : t;
}
// D1 telt voor de daglimiet (gratis: 5 miljoen gelezen en 100.000 geschreven rijen per UTC-dag) elke rij die een
// query doorloopt. Elk antwoord van D1 noemt die aantallen in meta; deze laag telt ze op, zodat de site kan
// laten zien hoe dicht je bij de limiet zit. first() loopt via all(), want alleen all() en run() geven meta terug.
function countingDb(db) {
  if (!db || db.__counted) return db;
  const add = (meta, st) => {
    if (!meta) return;
    const r = Number(meta.rows_read) || 0, w = Number(meta.rows_written) || 0;
    if (r) CALL_COUNTS.set('d1_read', (CALL_COUNTS.get('d1_read') || 0) + r);
    if (!w) return;
    CALL_COUNTS.set('d1_write', (CALL_COUNTS.get('d1_write') || 0) + w);
    const k = 'w|' + schrijver(st.__sql, st.__args);
    CALL_COUNTS.set(k, (CALL_COUNTS.get(k) || 0) + w);
  };
  const wrap = (st, sql, args) => ({
    __inner: st, __sql: sql, __args: args,
    bind: (...a) => wrap(st.bind(...a), sql, a),
    async first(col) {
      const r = await st.all();
      add(r && r.meta, this);
      const row = r && r.results && r.results[0];
      return row === undefined ? null : col ? (row[col] === undefined ? null : row[col]) : row;
    },
    async all() { const r = await st.all(); add(r && r.meta, this); return r; },
    async run() { const r = await st.run(); add(r && r.meta, this); return r; },
  });
  return {
    __counted: true,
    __raw: db,
    prepare: (sql) => wrap(db.prepare(sql), sql),
    async batch(list) { const r = await db.batch(list.map((x) => (x && x.__inner) || x)); (r || []).forEach((x, i) => add(x && x.meta, list[i] || {})); return r; },
    exec: (q) => db.exec(q),
  };
}
function countedEnv(env) {
  if (!env || !env.DB || env.DB.__counted) return env;
  const e = Object.create(env);
  e.DB = countingDb(env.DB);
  return e;
}
// Cloudflare-tellingen per UTC-dag (daar rekent Cloudflare de gratis limieten mee)
const CF_KEYS = ['d1_read', 'd1_write', 'worker_req'];
// Daggrenzen per Cloudflare-plan; welk plan geldt, zegt de schakelaar 'betaald' (Instellingen > Koppelingen).
// Gratis zijn dit de harde limieten van Cloudflare. Het betaalde plan heeft geen daglimiet maar een inbegrepen aantal per
// maand (25 miljard gelezen en 50 miljoen geschreven rijen, 10 miljoen verzoeken). De grenzen daar zijn van de tracker
// zelf en blijven daar ruim onder, zodat een fout in de tracker geen extra kosten geeft. hist: zie histRoom.
const CF_PLANS = {
  gratis: { d1_read: 5e6, d1_write: 1e5, worker_req: 1e5, hist: 30000 },
  betaald: { d1_read: 1e8, d1_write: 1e6, worker_req: 3e5, hist: 3e5 },
};
async function cfPlan(env) { return (await featureFlags(env)).betaald ? 'betaald' : 'gratis'; }
async function cfLimits(env) { return CF_PLANS[await cfPlan(env)]; }
const CF_HIST_DAYS = 14;
// Trend van de gelezen rijen: groei per dag (rechte lijn door de laatste 7 volle dagen) en wanneer je bij deze groei
// aan de daglimiet zit. Null als er te weinig dagen zijn of het gebruik niet groeit.
function cfTrend(c, L = CF_PLANS.gratis) {
  const hist = (c && c.hist) || {};
  const days = Object.keys(hist).sort().map((d) => ({ day: d, d1_read: Number(hist[d].d1_read) || 0, d1_write: Number(hist[d].d1_write) || 0, worker_req: Number(hist[d].worker_req) || 0 }));
  const last7 = days.slice(-7);
  let growth = null, daysToLimit = null, avg = null;
  if (last7.length) avg = last7.reduce((a, x) => a + x.d1_read, 0) / last7.length;
  if (last7.length >= 4) {
    const n = last7.length, xs = last7.map((_, i) => i), ys = last7.map((x) => x.d1_read);
    const mx = (n - 1) / 2, my = ys.reduce((a, y) => a + y, 0) / n;
    let sxy = 0, sxx = 0;
    xs.forEach((x, i) => { sxy += (x - mx) * (ys[i] - my); sxx += (x - mx) ** 2; });
    growth = sxx ? sxy / sxx : 0;
    const lastFit = my + growth * (n - 1 - mx);
    if (growth > 0) daysToLimit = Math.max(0, Math.ceil((L.d1_read - lastFit) / growth));
  }
  return { days, avg, growth, daysToLimit, limit: L.d1_read };
}
const D1_WARN_AT = 0.7, D1_SAVE_AT = 0.85;
const SAVE_BUILD_MS = 30 * 60e3;   // in de spaarstand het overzicht hoogstens eens per half uur opbouwen
// Hoe ver de database vandaag (UTC) is: het hoogste van gelezen en geschreven rijen tegenover hun limiet
function cfShare(c, L = CF_PLANS.gratis) { return Math.max((Number(c.d1_read) || 0) / L.d1_read, (Number(c.d1_write) || 0) / L.d1_write); }
async function cfToday(env) {
  try { const c = JSON.parse((await getKv(env, 'cf_usage')) || '{}'); return c.day === new Date().toISOString().slice(0, 10) ? c : {}; } catch (e) { return {}; }
}
// Spaarstand: vanaf 85% van de daglimiet tot middernacht UTC. Metingen gaan door; opbouwen gaat langzamer,
// marktgegevens wachten en de site ververst minder vaak.
async function saveMode(env) {
  const c = await cfToday(env);
  // De gratis grenzen zijn het laagst: zit je daaronder, dan hoeft het plan niet gelezen te worden
  return cfShare(c) >= D1_SAVE_AT && cfShare(c, await cfLimits(env)) >= D1_SAVE_AT;
}
// Dagbudget voor koershistorie. Een nieuw aandeel krijgt een jaar aan slotkoersen: hoogstens 300 dagen, en elke dag telt
// voor drie geschreven rijen (de tabel en twee indexen). Veel nieuwe aandelen tegelijk (volglijst, pies, vergelijkbare
// bedrijven) vulden zo 's ochtends al de daglimiet, en dan worden metingen niet meer bewaard. Geeft het aantal aandelen dat
// vandaag (UTC) nog past; vanaf HIST_STOP_AT van de daglimiet geen enkel, wie er ook schreef.
const HIST_SYM_ROWS = 900, HIST_STOP_AT = 0.5;
async function histRoom(env) {
  const c = await cfToday(env), L = await cfLimits(env), nu = (k) => CALL_COUNTS.get(k) || 0;   // nu: deze aanroep, nog niet weggeschreven
  const px = (Number((c.w || {}).ext_prices) || 0) + nu('w|ext_prices'), all = (Number(c.d1_write) || 0) + nu('d1_write');
  return Math.max(0, Math.floor(Math.min(L.hist - px, L.d1_write * HIST_STOP_AT - all) / HIST_SYM_ROWS));
}

const grootste = (w) => Object.entries(w || {}).sort((a, b) => b[1] - a[1]);
// Schrijf de tellingen van deze aanroep weg (één schrijfactie), per dag, 14 dagen bewaard
async function flushCalls(env) {
  if (!CALL_COUNTS.size) return;
  const all = Object.fromEntries(CALL_COUNTS);
  CALL_COUNTS.clear();
  const cf = {}, add = {}, wie = {};
  Object.entries(all).forEach(([k, n]) => { if (k.startsWith('w|')) wie[k.slice(2)] = n; else if (CF_KEYS.includes(k)) cf[k] = n; else add[k] = n; });
  if (Object.keys(cf).length) {
    try {
      const day = new Date().toISOString().slice(0, 10);
      let c = {};
      try { c = JSON.parse((await getKv(env, 'cf_usage')) || '{}'); } catch (e) { c = {}; }
      if (c.day !== day) {
        const hist = Object.assign({}, c.hist || {});
        if (c.day) hist[c.day] = { d1_read: c.d1_read || 0, d1_write: c.d1_write || 0, worker_req: c.worker_req || 0, w: Object.fromEntries(grootste(c.w).slice(0, 5)) };
        Object.keys(hist).sort().slice(0, -CF_HIST_DAYS).forEach((k) => { delete hist[k]; });
        c = { day, hist };
      }
      CF_KEYS.forEach((k) => { if (cf[k]) c[k] = (c[k] || 0) + cf[k]; });
      c.w = c.w || {};
      Object.entries(wie).forEach(([k, n]) => { c.w[k] = (c.w[k] || 0) + n; });   // zelfde regel, dus geen extra schrijfactie
      // Eén keer per dag melden bij 70% en bij het ingaan van de spaarstand (85%)
      const plan = cfShare(c) >= D1_WARN_AT ? await cfPlan(env) : 'gratis', L = CF_PLANS[plan], share = cfShare(c, L);
      const step = share >= D1_SAVE_AT ? 'save' : share >= D1_WARN_AT ? 'warn' : null;
      const fresh = step && c.noted !== step && !(c.noted === 'save' && step === 'warn');
      if (fresh) c.noted = step;
      await setKv(env, 'cf_usage', JSON.stringify(c));
      if (fresh && (await pushSubs(env)).length) {
        const pct = Math.round(share * 100), soort = (c.d1_write || 0) / L.d1_write >= (c.d1_read || 0) / L.d1_read ? 'schrijf' : 'lees';
        const grens = plan === 'betaald' ? 'eigen ' + soort + 'grens per dag' : 'gratis ' + soort + 'limiet per dag';
        await alertOnce(env, 'd1|' + step + '|' + day, step === 'save'
          ? { title: 'Spaarstand: database bijna vol voor vandaag', body: 'De database van je tracker heeft ' + pct + '% van zijn ' + grens + ' gebruikt. Tot middernacht UTC meet hij gewoon door, maar ververst hij minder vaak en wachten de marktgegevens.', url: '#status', tag: 'd1' }
          : { title: 'Database op ' + pct + '% van de daglimiet', body: 'De database van je tracker heeft vandaag ' + pct + '% van zijn ' + grens + ' gebruikt. Bij 85% gaat hij vanzelf in de spaarstand.', url: '#status', tag: 'd1' });
      }
    } catch (e) { /* niet erg */ }
  }
  if (!Object.keys(add).length) return;
  try {
    const day = parts(new Date()).day;
    let u = {};
    try { u = JSON.parse((await getKv(env, 'api_calls')) || '{}'); } catch (e) { u = {}; }
    const d = u[day] || {};
    Object.entries(add).forEach(([k, n]) => { d[k] = (d[k] || 0) + n; });
    u[day] = d;
    Object.keys(u).sort().slice(0, -14).forEach((k) => { delete u[k]; });
    await setKv(env, 'api_calls', JSON.stringify(u));
  } catch (e) { /* niet erg */ }
}
const FMP_BASE = 'https://financialmodelingprep.com/stable';
const ETF_RE = /\b(ETF|UCITS|iShares|Vanguard|SPDR|Xtrackers|Amundi|Invesco|WisdomTree|Lyxor)\b|\((Acc|Dist)\)/i;
// Trading 212-ticker -> beurssymbool bij FMP, waar die afwijken
const SYMBOL_MAP = { FB: 'META' };


// ---------- Opzet: tabellen, sleutels en functies ----------
const SCHEMA_SQL = `-- Database voor de Investeringstracker (Cloudflare D1)
CREATE TABLE IF NOT EXISTS intraday (
  ts INTEGER NOT NULL,          -- tijdstip in ms sinds 1970 (UTC)
  ticker TEXT NOT NULL,
  name TEXT,
  value REAL,                   -- waarde van de positie in EUR
  unrealized REAL,              -- ongerealiseerd resultaat in EUR
  price REAL,                   -- koers in de valuta van het instrument
  qty REAL,
  PRIMARY KEY (ts, ticker)
);
CREATE TABLE IF NOT EXISTS hours (
  hour INTEGER NOT NULL,        -- begin van het uur in ms sinds 1970 (UTC)
  ticker TEXT NOT NULL,
  name TEXT,
  open REAL, close REAL, low REAL, high REAL, avg REAL,
  n INTEGER,
  close_price REAL,
  PRIMARY KEY (hour, ticker)
);
CREATE TABLE IF NOT EXISTS days (
  day TEXT NOT NULL,            -- datum in Amsterdamse tijd, JJJJ-MM-DD
  ticker TEXT NOT NULL,
  name TEXT,
  open REAL, close REAL, low REAL, high REAL, avg REAL,
  range REAL, range_pct REAL,
  n INTEGER,
  close_price REAL,
  PRIMARY KEY (day, ticker)
);
CREATE TABLE IF NOT EXISTS weeks (
  date TEXT PRIMARY KEY,        -- datum van de snapshot, JJJJ-MM-DD
  account_value REAL,
  net_deposits REAL,
  cash REAL,
  cost_basis REAL,
  source TEXT
);
CREATE TABLE IF NOT EXISTS positions (
  date TEXT NOT NULL,
  ticker TEXT NOT NULL,
  name TEXT,
  value REAL,
  unrealized REAL,
  qty REAL,
  PRIMARY KEY (date, ticker)
);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE INDEX IF NOT EXISTS idx_intraday_ticker ON intraday (ticker, ts);
CREATE INDEX IF NOT EXISTS idx_hours_ticker ON hours (ticker, hour);
CREATE INDEX IF NOT EXISTS idx_days_ticker ON days (ticker, day);
CREATE INDEX IF NOT EXISTS idx_intraday_ts ON intraday (ts);
CREATE INDEX IF NOT EXISTS idx_hours_hour ON hours (hour);
CREATE INDEX IF NOT EXISTS idx_days_day ON days (day);
`;
// Indexen die later zijn bijgekomen: ook in een bestaande database aanmaken (één keer, onthouden in kv)
const INDEX_VERSION = '2';
const LATE_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_intraday_ts ON intraday (ts)',
  'CREATE INDEX IF NOT EXISTS idx_hours_hour ON hours (hour)',
  'CREATE INDEX IF NOT EXISTS idx_days_day ON days (day)',
];
let schemaOk = false;

async function ensureSchema(env) {
  if (schemaOk) return;
  let exists = false;
  try { await env.DB.prepare('SELECT 1 FROM kv LIMIT 1').first(); exists = true; } catch (e) { /* nog geen tabellen */ }
  if (!exists) {
    const stmts = SCHEMA_SQL.split(';').map((x) => x.replace(/--[^\n]*/g, '').trim()).filter(Boolean);
    await env.DB.batch(stmts.map((x) => env.DB.prepare(x)));
  }
  await ensureIndexes(env);
  schemaOk = true;
}
async function ensureIndexes(env) {
  try {
    if ((await getKv(env, 'index_v')) === INDEX_VERSION) return;
    const stmts = LATE_INDEXES.slice();
    if ((await getKv(env, 'market_schema')) === '1') stmts.push('CREATE INDEX IF NOT EXISTS idx_ext_prices_day ON ext_prices (day)');
    await env.DB.batch(stmts.map((x) => env.DB.prepare(x)));
    await setKv(env, 'index_v', INDEX_VERSION);
  } catch (e) { console.error('indexen', e); /* volgende keer opnieuw (bijvoorbeeld als de daglimiet bereikt is) */ }
}

// Sleutels die via de website zijn ingevuld; een geheim bij Cloudflare gaat altijd voor
const KEY_NAMES = ['DISCORD_WEBHOOK', 'T212_KEY', 'T212_SECRET', 'FMP_KEY', 'FINNHUB_KEY', 'SEC_CONTACT', 'FRED_KEY', 'ALPHAVANTAGE_KEY', 'RESEND_KEY', 'MAIL_TO', 'MAIL_FROM', 'TWELVEDATA_KEY',
  'TIINGO_KEY', 'POLYGON_KEY', 'MARKETAUX_KEY', 'OPENFIGI_KEY'];

async function withKeys(env) {
  let stored = {};
  try { stored = JSON.parse((await getKv(env, 'keys')) || '{}'); } catch (e) { stored = {}; }
  const e = Object.create(env);
  // Een sleutel die via de site is opgeslagen gaat voor een geheim bij Cloudflare (zo kun je hem vervangen
  // zonder het Cloudflare-dashboard); wis je hem op de site, dan geldt het geheim weer
  KEY_NAMES.forEach((k) => { if (stored[k]) e[k] = stored[k]; });
  return e;
}

async function saveKey(env, name, value) {
  if (!KEY_NAMES.includes(name)) throw new Error('Onbekende sleutel.');
  const v = typeof value === 'string' ? value.trim() : '';
  if (v.length > 300) throw new Error('Deze waarde is te lang.');
  if (name === 'SEC_CONTACT' && v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new Error('Vul een e-mailadres in; de SEC vraagt dat als contact.');
  if (name === 'DISCORD_WEBHOOK' && v && !DISCORD_RE.test(v)) throw new Error('Dit is geen webhook van Discord. Het adres begint met https://discord.com/api/webhooks/.');
  let stored = {};
  try { stored = JSON.parse((await getKv(env, 'keys')) || '{}'); } catch (e) { stored = {}; }
  if (v) stored[name] = v; else delete stored[name];
  await setKv(env, 'keys', JSON.stringify(stored));
  await auditLog(env, 'sleutel', (v ? 'ingevuld of vervangen: ' : 'gewist: ') + name);
  // Nieuwe sleutel: de externe gegevens van vandaag opnieuw plannen
  await setKv(env, 'mkt_planned', '');
}

// weeklyMail staat standaard uit: het weekoverzicht per e-mail is optioneel. betaald: het Workers Paid-plan (CF_PLANS)
const FEATURE_DEFAULTS = { fx: true, inflation: true, sec: true, etfAuto: true, indices: true, weeklyMail: false, trading: false, openfigi: true, gdelt: true, congress: true, bedrijf: true, betaald: false };
async function featureFlags(env) {
  const s = await getSettings(env);
  return Object.assign({}, FEATURE_DEFAULTS, (s && s.features) || {});
}

async function featureStatus(env, raw) {
  const f = await featureFlags(env);
  let stored = {};
  try { stored = JSON.parse((await getKv(env, 'keys')) || '{}'); } catch (e) { stored = {}; }
  const where = (k) => (stored[k] ? (raw[k] ? 'override' : 'site') : raw[k] ? 'cloudflare' : null);
  const errs = JSON.parse((await getKv(env, 'ext_errors')) || '{}');
  return {
    keys: Object.fromEntries(KEY_NAMES.map((k) => [k, where(k)])),
    flags: f,
    lastCron: await getKv(env, 'last_cron'),
    lastError: await getKv(env, 'last_error'),
    errors: errs,
    health: await srcState(env),
    budgets: await budgetInfo(env).catch(() => null),
  };
}

// ---------- Bronstatus: na herhaalde fouten of een limiet tijdelijk naar een reservebron ----------
// kv 'src_health' = { bron: { fails, until (ms), msg, at, backup, backupAt } }
// kv 'src_hist'   = { bron: { days: { 'JJJJ-MM-DD': [in orde, limiet, fout] }, lastOk, lastLimit: {at,msg}, lastErr: {at,msg} } }
const SRC_HIST_DAYS = 30;
// Oplopende pauze per bron (idee 147): de eerste fout nog niet, daarna 15 minuten, 1 uur, 4 uur, 12 uur en
// ten hoogste 24 uur. Een geweigerde bron wordt dus nooit in een lus opnieuw gevraagd.
const SRC_BACKOFF_MIN = [15, 60, 240, 720, 1440];
function srcPause(fails) {
  if (!(fails >= 2)) return 0;
  return SRC_BACKOFF_MIN[Math.min(fails - 2, SRC_BACKOFF_MIN.length - 1)] * 60e3;
}
async function srcState(env) { try { return JSON.parse((await getKv(env, 'src_health')) || '{}'); } catch (e) { return {}; } }
async function srcDown(env, src) { const o = (await srcState(env))[src]; return !!(o && o.until && o.until > Date.now()); }
async function srcHistState(env) { try { return JSON.parse((await getKv(env, 'src_hist')) || '{}'); } catch (e) { return {}; } }
// Een goede dag wordt per bron één keer per aanroep van de Worker vastgelegd: de statuspagina toont
// dagen in orde, geen aantallen, en zo kost het hoogstens één schrijfactie per bron.
const SRC_OK_SEEN = new Set();
async function srcNote(env, src, kind, msg) {
  const day = parts(new Date()).day;
  if (kind === 'ok') {
    if (SRC_OK_SEEN.has(src + '|' + day)) return;
    SRC_OK_SEEN.add(src + '|' + day);
  }
  const st = await srcHistState(env);
  const o = st[src] || { days: {} };
  o.days = o.days || {};
  const d = o.days[day] || [0, 0, 0];
  d[kind === 'ok' ? 0 : kind === 'limit' ? 1 : 2]++;
  o.days[day] = d;
  const at = isoLocal(Date.now());
  const text = String(msg || '').slice(0, 160);
  if (kind === 'ok') o.lastOk = at;
  else if (kind === 'limit') o.lastLimit = { at, msg: text };
  else o.lastErr = { at, msg: text };
  Object.keys(o.days).sort().slice(0, -SRC_HIST_DAYS).forEach((k) => { delete o.days[k]; });
  st[src] = o;
  await setKv(env, 'src_hist', JSON.stringify(st));
}
// Bronnen met een limiet per minuut: na een limiet even wachten, niet de hele dag
const MINUTE_LIMIT_PAUSE = { finnhub: 10 * 60e3, fred: 10 * 60e3, sec: 5 * 60e3, polygon: 10 * 60e3, openfigi: 10 * 60e3, gdelt: 10 * 60e3 };
const MINUTE_LIMIT_DAY_AFTER = 3;
// Een daglimiet: tot net na middernacht (UTC) uit; een minuutlimiet: kort (na drie keer op rij ook tot middernacht);
// andere fouten: een oplopende pauze
async function srcFail(env, src, msg, limit) {
  const st = await srcState(env);
  const o = st[src] || { fails: 0 };
  o.fails = (o.fails || 0) + 1; o.msg = String(msg || '').slice(0, 160); o.at = isoLocal(Date.now());
  if (limit && MINUTE_LIMIT_PAUSE[src] && o.fails < MINUTE_LIMIT_DAY_AFTER) { o.until = Date.now() + MINUTE_LIMIT_PAUSE[src]; o.minute = true; }
  else if (limit) { const d = new Date(); d.setUTCHours(24, 5, 0, 0); o.until = d.getTime(); o.minute = false; }
  else { const pause = srcPause(o.fails); if (pause) o.until = Date.now() + pause; }
  o.next = o.until ? isoLocal(o.until) : null;
  st[src] = o;
  await setKv(env, 'src_health', JSON.stringify(st));
  await srcNote(env, src, limit ? 'limit' : 'err', msg);
}
async function srcOk(env, src) {
  await srcNote(env, src, 'ok');
  const st = await srcState(env);
  if (!st[src]) return;
  delete st[src];
  await setKv(env, 'src_health', JSON.stringify(st));
}
// Noteer welke reservebron het werk deed (voor de site, bij Koppelingen)
async function srcBackup(env, src, backup) {
  const st = await srcState(env);
  const o = st[src] || { fails: 0 };
  o.backup = backup; o.backupAt = isoLocal(Date.now());
  st[src] = o;
  await setKv(env, 'src_health', JSON.stringify(st));
}

async function noteExtError(env, source, msg) {
  let errs = {};
  try { errs = JSON.parse((await getKv(env, 'ext_errors')) || '{}'); } catch (e) { errs = {}; }
  if (msg) errs[source] = { at: isoLocal(Date.now()), msg: String(msg).slice(0, 200) }; else delete errs[source];
  await setKv(env, 'ext_errors', JSON.stringify(errs));
}

// ---------- Tijd ----------

const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false,
});

function parts(d) {
  const o = {};
  partsFmt.formatToParts(d).forEach((p) => { o[p.type] = p.value; });
  if (o.hour === '24') o.hour = '00';
  return {
    day: `${o.year}-${o.month}-${o.day}`,
    hm: `${o.hour}:${o.minute}`,
    hour: Number(o.hour),
    minute: Number(o.minute),
    weekday: { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[o.weekday],
  };
}

const dayOf = (ms) => parts(new Date(ms)).day;
const hourStart = (ms) => Math.floor(ms / HOUR_MS) * HOUR_MS; // Amsterdam wijkt hele uren af van UTC

// ---------- Handelsdag (idee 154) ----------
// Eén plek die bepaalt bij welke dag een tijdstip hoort. dayOf geeft de Amsterdamse kalenderdag
// (zomer- en wintertijd komen uit de tijdzone zelf, niet uit een eigen berekening); tradingDay geeft
// de handelsdag: in het weekend de vrijdag ervoor. De site rekent met dezelfde regels (js/15-bronnen.js).
function shiftDay(day, n) {
  const d = new Date(String(day).slice(0, 10) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekdayOf(day) {
  const n = new Date(String(day).slice(0, 10) + 'T12:00:00Z').getUTCDay();
  return n === 0 ? 7 : n;
}
function tradingDay(ms) {
  const day = dayOf(ms);
  const wd = weekdayOf(day);
  return wd <= 5 ? day : shiftDay(day, wd === 6 ? -1 : -2);
}
// Laatste afgesloten Amerikaanse handelsdag: voor 22:30 Amsterdamse tijd is de beurs van vandaag nog open
function usTradingDay(ms) {
  const p = parts(new Date(ms));
  let day = p.hm < '22:30' ? shiftDay(p.day, -1) : p.day;
  while (weekdayOf(day) > 5) day = shiftDay(day, -1);
  return day;
}

function isLive(d) {
  return LIVE_WEEKDAYS.includes(parts(d).weekday);
}
function marketHours(d) {
  const p = parts(d);
  return isLive(d) && p.hm >= MARKET_START && p.hm <= MARKET_END;
}

function isoLocal(ms) {
  const d = new Date(ms);
  const f = new Intl.DateTimeFormat('sv-SE', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(d);
  return f.replace(' ', 'T');
}

// ---------- Opslag van instellingen ----------

// Voorwaardelijk ophalen: met de ETag en Last-Modified van de vorige keer antwoordt een bron 304 als er niets veranderde.
// Alleen bij bronnen die ze meesturen (ECB, iShares); de SEC en de dagelijkse Frankfurter-reeks (adres verandert elke dag) niet.
function condHeaders(prev, h = {}) {
  if (prev && prev.etag) h['If-None-Match'] = prev.etag;
  if (prev && prev.lm) h['If-Modified-Since'] = prev.lm;
  return h;
}
const condOf = (res) => ({ etag: res.headers.get('ETag') || null, lm: res.headers.get('Last-Modified') || null });

// Sessies en sleutels leest elk verzoek (live koersen elke paar seconden): 30 seconden in het geheugen van deze isolate.
// shortcut: een andere isolate ziet een wijziging (zoals een ingetrokken apparaat) pas na hoogstens 30 s; KV_MEMO_MS korter maken als dat te lang is.
const KV_MEMO_MS = 30e3, KV_MEMO_KEYS = new Set(['keys', 'sessions']);
let kvMemo = new WeakMap();
function kvMemoClear() { kvMemo = new WeakMap(); }
const kvMemoOf = (env) => { const db = env.DB.__raw || env.DB; let m = kvMemo.get(db); if (!m) kvMemo.set(db, (m = new Map())); return m; };

async function getKv(env, key) {
  const memo = KV_MEMO_KEYS.has(key) ? kvMemoOf(env) : null, hit = memo && memo.get(key);
  if (hit && Date.now() - hit.t < KV_MEMO_MS) return hit.v;
  const row = await env.DB.prepare('SELECT value FROM kv WHERE key = ?').bind(key).first();
  const v = row ? row.value : null;
  if (memo) memo.set(key, { v, t: Date.now() });
  return v;
}

async function setKv(env, key, value) {
  await env.DB.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').bind(key, value).run();
  if (KV_MEMO_KEYS.has(key)) kvMemoOf(env).set(key, { v: value, t: Date.now() });
}
// Grote waarden (het overzicht, de deel-link, caches) in stukken opslaan: D1 staat hoogstens 2 MB per rij toe,
// en met jaren aan dagen per positie of veel gevolgde aandelen wordt één rij te groot. Een waarde van één stuk
// staat gewoon onder zijn eigen sleutel; anders staat daar een verwijzing ('~stukken:N') en volgen
// sleutel#1 … sleutel#N. 900.000 tekens per stuk blijft ook bij veel speciale tekens (tot 2 bytes) onder de grens.
// De verwijzing begon eerst met een NUL-teken; sommige SQLite-koppelingen kappen tekst daar af (de verwijzing
// wordt dan leeg), dus nu een gewoon teken. Een JSON-waarde begint nooit met '~'. De oude vorm lezen we nog.
const KV_PART = 900000;
const KV_PART_MARK = '~stukken:';
const KV_PART_MARK_OLD = '\u0000stukken:';
function bigStmts(env, key, value) {
  const v = String(value == null ? '' : value);
  const put = (k, x) => env.DB.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').bind(k, x);
  if (v.length <= KV_PART) return [put(key, v), env.DB.prepare("DELETE FROM kv WHERE key > ? AND key < ?").bind(key + '#', key + '#~')];
  const n = Math.ceil(v.length / KV_PART);
  const out = [put(key, KV_PART_MARK + n)];
  for (let i = 0; i < n; i++) out.push(put(key + '#' + (i + 1), v.slice(i * KV_PART, (i + 1) * KV_PART)));
  // Stukken van een eerdere, langere waarde opruimen (sleutel#N+1 en verder)
  out.push(env.DB.prepare("DELETE FROM kv WHERE key > ? AND key < ? AND key NOT IN (" + Array.from({ length: n }, () => '?').join(',') + ')')
    .bind(key + '#', key + '#~', ...Array.from({ length: n }, (_, i) => key + '#' + (i + 1))));
  return out;
}
async function setBig(env, key, value) { await env.DB.batch(bigStmts(env, key, value)); }
async function getBig(env, key) {
  const v = await getKv(env, key);
  const mark = v && (v.startsWith(KV_PART_MARK) ? KV_PART_MARK : v.startsWith(KV_PART_MARK_OLD) ? KV_PART_MARK_OLD : null);
  if (!mark) return v;
  const n = Number(v.slice(mark.length)) || 0;
  const keys = Array.from({ length: n }, (_, i) => key + '#' + (i + 1));
  const { results } = await env.DB.prepare('SELECT key, value FROM kv WHERE key IN (' + keys.map(() => '?').join(',') + ')').bind(...keys).all();
  const map = new Map(results.map((r) => [r.key, r.value]));
  if (keys.some((k) => !map.has(k))) return null;   // onvolledig: de lezer bouwt opnieuw op
  return keys.map((k) => map.get(k)).join('');
}

export {
  CALL_COUNTS, D1_SAVE_AT, ETF_RE, EVENTS_CRON, FEATURE_DEFAULTS, FMP_BASE, HOUR_MS, KEEP_INTRADAY_MS, KEY_NAMES, QUOTES,
  QUOTES_MS, SAVE_BUILD_MS, SRC_BACKOFF_MIN, SYMBOL_MAP, TOTAL, TZ, bigStmts, cfLimits, cfPlan, cfShare, cfTrend, condHeaders, condOf,
  countedEnv, countingDb, dayOf, ensureIndexes, ensureSchema, featureFlags, featureStatus, fetch, flushCalls, getBig,
  getKv, histRoom, hourStart, isLive, isoLocal, kvMemoClear, kvMemoOf, marketHours, noteExtError, parts, saveKey, saveMode, setBig,
  setKv, shiftDay, srcBackup, srcDown, srcFail, srcHistState, srcOk, srcPause, srcState, tradingDay, usTradingDay,
  weekdayOf, withKeys,
};
