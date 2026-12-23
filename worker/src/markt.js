// Investeringstracker – marktgegevens plannen en ophalen, en bedrijven zoeken.
import { EXTRA_COMPANIES } from './bedrijven.js';
import { fmp } from './agenda.js';
import {
  FINNHUB_BASE, NEWS_KEEP_DAYS, altKeys, avNeeds, eodBackup, eodBackupKeys, externalTask, figiDue, figiSyms, getJson,
  profileFromFinnhub, profileFromPolygon, ymdUTC } from './bronnen.js';
import { finStale, reportDates } from './cijfers.js';
import { buildData, invalidateSeries } from './gegevens.js';
import { getSettings } from './instellingen.js';
import {
  ETF_RE, HOUR_MS, SYMBOL_MAP, TOTAL, featureFlags, fetch, getBig, getKv, histRoom, hourStart, isoLocal, noteExtError, parts,
  setBig, setKv, srcBackup, srcDown, srcFail, srcOk, srcState, usTradingDay } from './kern.js';
import { batchChunks, num, sleep, t212 } from './meten.js';
import { senateWanted } from './politici.js';
import { saveDataCache } from './toegang.js';

// ---------- Markt: sector, branche en vergelijkbare bedrijven (FMP) ----------
// Gratis bij FMP: bedrijfsprofielen (sector, branche, beurswaarde, beta, jaarbereik, koers), vergelijkbare
// bedrijven, en per dag de gemiddelde koersverandering per sector en branche. Koershistorie alleen voor een
// beperkte lijst grote namen. De Worker werkt een wachtrij af buiten de meetvensters, binnen een dagbudget.
const FMP_DAY_BUDGET = 230;
const MARKET_STEP_CALLS = 30;
const PEERS_PER_STOCK = 5;
const PERF_BACKFILL_DAYS = 20;

// Teller van FMP-verzoeken per dag; één keer gelezen en aan het eind weggeschreven (scheelt databasevragen)
async function countFmp(env) {
  const day = parts(new Date()).day;
  if (!env._fmp || env._fmp.day !== day) {
    let c = {};
    try { c = JSON.parse((await getKv(env, 'fmp_calls')) || '{}'); } catch (e) { c = {}; }
    env._fmp = { day, n: c.day === day ? c.n : 0 };
  }
  if (env._fmp.n >= FMP_DAY_BUDGET) throw new Error('FMP-limiet bereikt (dagbudget)');
  env._fmp.n++;
}

async function flushFmp(env) {
  if (env._fmp) await setKv(env, 'fmp_calls', JSON.stringify({ day: env._fmp.day, n: env._fmp.n }));
}

async function ensureMarketTables(env) {
  if ((await getKv(env, 'market_schema')) === '1') return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS ext_profile (symbol TEXT PRIMARY KEY, data TEXT, updated TEXT)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS ext_peers (symbol TEXT PRIMARY KEY, peers TEXT, updated TEXT)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS ext_prices (symbol TEXT NOT NULL, day TEXT NOT NULL, price REAL, PRIMARY KEY (symbol, day))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS ext_perf (day TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, exchange TEXT NOT NULL, change REAL, PRIMARY KEY (day, kind, name, exchange))'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_ext_prices_day ON ext_prices (day)'),
  ]);
  await setKv(env, 'market_schema', '1');
}

// Laatste afgesloten Amerikaanse handelsdag (feestdagen niet meegerekend); zie usTradingDay
function lastUsDay(now) {
  return usTradingDay(now.getTime());
}

function prevWeekdays(day, n) {
  const out = [];
  const d = new Date(day + 'T12:00:00Z');
  while (out.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

// Laatste regel per positie (idee 45). Een meting schrijft alleen wat veranderde, maar de eerste meting van elk uur
// schrijft alles: elke positie staat dus in het uur van de laatste meting. Een positie die dit uur verkocht is, telt
// tot het volgende uur nog mee. Met before: de laatste meting vóór dat tijdstip.
async function lastRows(env, before) {
  const last = before ? await env.DB.prepare('SELECT MAX(ts) AS ts FROM intraday WHERE ts < ?').bind(before).first()
    : await env.DB.prepare('SELECT MAX(ts) AS ts FROM intraday').first();
  if (!last || !last.ts) return null;
  const { results } = await env.DB.prepare('SELECT ts, ticker, name, value, qty FROM intraday WHERE ts >= ? AND ts <= ? AND ticker != ? ORDER BY ts')
    .bind(hourStart(last.ts), last.ts, TOTAL).all();
  const m = new Map();
  results.forEach((r) => m.set(r.ticker, r));
  return [...m.values()];
}

async function heldStocks(env) {
  let results = await lastRows(env);
  if (!results) {
    ({ results } = await env.DB.prepare('SELECT ticker, name FROM positions WHERE date = (SELECT MAX(date) FROM positions)').all());
  }
  // Fondsen overslaan: op naam, en volgens OpenFIGI (ETF of ETP) als die het weet
  const fs = await figiSyms(env);
  return results.filter((r) => !ETF_RE.test(r.name || '') && !(fs[r.ticker] && fs[r.ticker].fund)).map((r) => ({ ticker: r.ticker, symbol: SYMBOL_MAP[r.ticker] || r.ticker }));
}

// Symbolen uit de eigen pies van de site (hoogstens PIE_SYM_MAX, in de volgorde van de pies)
const PIE_SYM_MAX = 40;
function piePrefSyms(s) {
  const pies = s && s.prefs && Array.isArray(s.prefs.pies) ? s.prefs.pies : [];
  const out = [];
  pies.forEach((p) => (Array.isArray(p && p.slices) ? p.slices : []).forEach((x) => {
    const sym = String((x && x.s) || '').toUpperCase();
    if (/^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(sym) && !out.includes(sym)) out.push(sym);
  }));
  return out.slice(0, PIE_SYM_MAX);
}
// Volglijst: aandelen die je niet hebt maar wel wilt volgen (ticker = beurssymbool)
async function watchStocks(env) {
  const s = await getSettings(env);
  return ((s && s.watchlist) || []).map((sym) => ({ ticker: sym, symbol: sym, watch: true }));
}
// Volglijst plus de gekozen maatstaf: voor koersgeschiedenis en profielen, niet voor meldingen
async function extraStocks(env) {
  const s = await getSettings(env);
  const list = await watchStocks(env);
  // Aandelen in je eigen pies (settings.prefs.pies) die je niet hebt: koersen voor de backtest en de orders
  piePrefSyms(s).forEach((sym) => { if (!list.some((w) => w.symbol === sym)) list.push({ ticker: sym, symbol: sym, watch: true, pie: true }); });
  if (s && s.benchmark && !list.some((w) => w.symbol === s.benchmark)) list.push({ ticker: s.benchmark, symbol: s.benchmark, watch: true, bench: true });
  // Stijl van je portefeuille (site, Analyse): vier indexfondsen, alleen als je dat aanzette (prefs.stijl)
  if (s && s.prefs && s.prefs.stijl === true) STYLE_SYMS.forEach((sym) => { if (!list.some((w) => w.symbol === sym)) list.push({ ticker: sym, symbol: sym, watch: true, bench: true }); });
  return list;
}
const STYLE_SYMS = ['SPY', 'IWF', 'IWD', 'IWM'];

// ---------- Slimmer plannen (idee 146) ----------
// Aandelen die je bezit krijgen elke ronde onderzoek; de volglijst hoogstens één keer per twee dagen,
// want die kost hetzelfde budget zonder dat er een positie aan hangt. Rond kwartaalcijfers (van twee dagen
// ervoor tot vijf dagen erna) gaat een aandeel vooraan in de rij, ook als het op de volglijst staat.
const WATCH_EVERY_DAYS = 2;
// Hoeveel aandelen er op de volglijst mogen. Elk aandeel krijgt hoogstens eens per twee dagen onderzoek en een
// dagkoers; bij een vol dagbudget (FMP) schuift de rij gewoon door naar de volgende dag.
const WATCH_MAX = 100;
const EARN_BEFORE = 5, EARN_AFTER = 2;
const dayGap = (a, b) => Math.round((Date.parse(String(a).slice(0, 10) + 'T12:00:00Z') - Date.parse(String(b).slice(0, 10) + 'T12:00:00Z')) / 864e5);
function planResearch(held, watch, rsMap, events, today) {
  const near = new Set();
  const ok = (d) => /^\d{4}-\d{2}-\d{2}/.test(String(d || ''));
  ((events && events.earnings) || []).forEach((e) => {
    if (!ok(e.date)) return;
    const g = dayGap(e.date, today);
    if (g >= 0 && g <= EARN_BEFORE) near.add(e.ticker);
  });
  ((events && events.lastEarnings) || []).forEach((e) => {
    if (!ok(e.date)) return;
    const g = dayGap(today, e.date);
    if (g >= 0 && g <= EARN_AFTER) near.add(e.ticker);
  });
  const age = (tk) => {
    const u = ((rsMap && rsMap.get(tk)) || {}).updated || '';
    return u ? Math.max(0, dayGap(today, u)) : 99;
  };
  const first = [], rest = [], skipped = [];
  held.forEach((h) => (near.has(h.ticker) ? first : rest).push(h.ticker));
  (watch || []).forEach((w) => {
    if (near.has(w.ticker)) first.push(w.ticker);
    else if (age(w.ticker) >= WATCH_EVERY_DAYS) rest.push(w.ticker);
    else skipped.push(w.ticker);
  });
  return { order: [...new Set(first.concat(rest))], near: [...near], skipped };
}

// Dezelfde taak hoeft nooit twee keer in de rij te staan (idee 155)
const uniqTasks = (list) => [...new Set(list)];

// Zet de taken voor vandaag klaar (1x per dag na de agenda, of handmatig)
async function planMarket(env) {
  // Telt de hele koerstabel: hooguit één keer per planning
  let pcCache = null;
  const priceCounts = async () => {
    if (!pcCache) pcCache = await env.DB.prepare('SELECT symbol, COUNT(*) AS n FROM ext_prices GROUP BY symbol').all();
    return pcCache;
  };
  await ensureMarketTables(env);
  const now = new Date();
  const usDay = lastUsDay(now);
  const held = await heldStocks(env);
  const watch = (await extraStocks(env)).filter((w) => !held.some((h) => h.symbol === w.symbol));
  const all = held.concat(watch);
  const tasks = [];
  const flags = await featureFlags(env);
  env._gdelt = !!flags.gdelt;
  // Eerst welk beurssymbool bij elke ISIN hoort (OpenFIGI), zodat de bronnen hierna het juiste effect krijgen
  if (flags.openfigi && (await figiDue(env))) tasks.push('figi');
  // Bronnen zonder sleutel eerst: wisselkoersen, inflatie en indexen (1x per dag, klein)
  if (flags.fx) tasks.push('fx');
  if (flags.inflation) tasks.push('hicp');
  if (flags.indices) tasks.push('idx');
  // Onderzoek: wat je bezit elke ronde, de volglijst minder vaak, en alles rond kwartaalcijfers vooraan (idee 146)
  let rsMap = new Map();
  try {
    const { results: rs } = await env.DB.prepare("SELECT key, value FROM kv WHERE key LIKE 'rs\\_%' ESCAPE '\\'").all();
    rsMap = new Map(rs.map((r) => { try { return [r.key.slice(3), JSON.parse(r.value)]; } catch (e) { return [r.key.slice(3), {}]; } }));
  } catch (e) { rsMap = new Map(); }
  let evts = null;
  try { evts = JSON.parse((await getKv(env, 'events')) || 'null'); } catch (e) { evts = null; }
  const research = planResearch(held, watch, rsMap, evts, parts(now).day);
  // Marktnieuws: met Finnhub, en anders via de reserves (Polygon, Marketaux, Alpha Vantage) (idee 153)
  if (env.FINNHUB_KEY || env.POLYGON_KEY || env.MARKETAUX_KEY || env._gdelt || env.ALPHAVANTAGE_KEY) tasks.push('fhnews');
  if (env.FINNHUB_KEY) {
    research.order.forEach((tk) => tasks.push('fh:' + tk));
    // Nieuwsarchief: per ronde voor hoogstens 12 aandelen een maand ouder nieuws, tot een jaar terug; oude berichten opruimen
    let cur = {};
    try { cur = JSON.parse((await getKv(env, 'news_hist_cur')) || '{}'); } catch (e) { cur = {}; }
    all.filter((h) => cur[h.ticker] !== 'klaar').slice(0, 12).forEach((h) => tasks.push('fhhist:' + h.ticker));
    if ((await getKv(env, 'news_schema')) === '1') await env.DB.prepare('DELETE FROM news_hist WHERE t < ?').bind(Date.now() - NEWS_KEEP_DAYS * 864e5).run();
  }
  if (altKeys(env)) {
    // Reserve met ruime limieten (Polygon, Marketaux, SEC, FMP): aandelen waar Finnhub iets mist, langst niet aangevuld eerst
    const today = parts(now).day;
    all.filter((h) => research.order.includes(h.ticker)).map((h) => ({ tk: h.ticker, prev: rsMap.get(h.ticker) || {} }))
      .filter((x) => (x.prev.altAt || '').slice(0, 10) < today && avNeeds(x.prev, !!env.FINNHUB_KEY).length)
      .sort((a, b) => (a.prev.altAt || '').localeCompare(b.prev.altAt || ''))
      .forEach((x) => tasks.push('alt:' + x.tk));
  }
  if (env.ALPHAVANTAGE_KEY) {
    // Laatste reserve: Alpha Vantage, voor wat de andere bronnen niet gaven; het dagbudget bepaalt hoeveel er lukken
    const today = parts(now).day;
    all.filter((h) => research.order.includes(h.ticker)).map((h) => ({ tk: h.ticker, prev: rsMap.get(h.ticker) || {} }))
      .filter((x) => (x.prev.avAt || '').slice(0, 10) < today && avNeeds(x.prev, !!env.FINNHUB_KEY).length)
      .sort((a, b) => (a.prev.avAt || '').localeCompare(b.prev.avAt || ''))
      .forEach((x) => tasks.push('av:' + x.tk));
  }
  if (env.SEC_CONTACT) {
    let cm = null; try { cm = JSON.parse((await getKv(env, 'companies_meta')) || 'null'); } catch (e) { cm = null; }
    if (!cm || cm.updated < new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)) tasks.push('companies');
  }
  // Deponeringen bij de SEC (dagelijks) en de 13F-lijsten van grote beleggers (wekelijks)
  if (env.SEC_CONTACT) {
    tasks.push('filings');
    let f13 = null;
    try { f13 = JSON.parse((await getKv(env, 'f13')) || 'null'); } catch (e) { f13 = null; }
    if (!f13 || (f13.updated || '') < new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)) tasks.push('f13');
  }
  // Transactiemeldingen van leden van het Amerikaanse Huis (geen sleutel), één keer per dag
  if ((await featureFlags(env)).congress) {
    let cg = null; try { cg = JSON.parse((await getKv(env, 'congress')) || 'null'); } catch (e) { cg = null; }
    if (!cg || (cg.checked || '') < parts(new Date()).day) tasks.push('congress');
    // PDF's van gevolgde mensen die nog niet zijn uitgelezen
    else if (cg && (cg.people || []).some((P) => (P.items || []).some((it) => !it.tx))) tasks.push('congresspdf');
    // Senaat: alleen met je verklaring (Politici volgen, op Nieuws)
    if (senateWanted(await getSettings(env))) {
      let se = null; try { se = JSON.parse((await getKv(env, 'senate')) || 'null'); } catch (e) { se = null; }
      if (!se || (se.checked || '') < parts(new Date()).day) tasks.push('senate');
    }
  }
  // Economische agenda (FRED, met sleutel) en Trading 212-pies, één keer per dag
  if (env.FRED_KEY) tasks.push('econ');
  if (env.T212_KEY && env.T212_SECRET) tasks.push('pies');
  if (env.T212_KEY && env.T212_SECRET) {
    // Instrumentenlijst (handelen en zoeken voor de volglijst): één keer per week, alleen de kleine metaregel lezen
    let ins = null;
    try { ins = JSON.parse((await getKv(env, 'instruments_meta')) || 'null'); } catch (e) { ins = null; }
    if (!ins || (ins.updated || '') < new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)) tasks.push('instr');
  }
  if (eodBackupKeys(env)) {
    // Symbolen waarvoor FMP geen koershistorie geeft (gratis abonnement): via Twelve Data, Tiingo, Polygon of Alpha Vantage
    await ensureMarketTables(env);
    const nh = JSON.parse((await getKv(env, 'eod_unavailable')) || '[]');
    const { results: hn2 } = await priceCounts();
    const n2 = new Map(hn2.map((r) => [r.symbol, r.n]));
    const wl = new Set(watch.map((w) => w.symbol));
    nh.filter((sym) => (n2.get(sym) || 0) < 20).sort((a, b) => (wl.has(b) ? 1 : 0) - (wl.has(a) ? 1 : 0)).forEach((sym) => tasks.push('eod2:' + sym));
  }
  if (flags.sec && env.SEC_CONTACT) {
    const { results: fins } = await env.DB.prepare("SELECT key, value FROM kv WHERE key LIKE 'fin\\_%' ESCAPE '\\'").all();
    const age = new Map(fins.map((r) => { try { return [r.key.slice(4), JSON.parse(r.value)]; } catch (e) { return [r.key.slice(4), null]; } }));
    const reports = await reportDates(env);
    const weekAgo2 = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
    all.forEach((h) => { if (finStale(age.get(h.ticker), reports.get(h.symbol), weekAgo2)) tasks.push('sec:' + h.ticker); });
  }
  if (!env.FMP_KEY) {
    // Zonder FMP: profielen (koers, branche, beta) via Finnhub of Polygon en koersgeschiedenis via de reserves, als die sleutels er zijn
    if (env.FINNHUB_KEY || env.POLYGON_KEY || eodBackupKeys(env)) {
      await ensureMarketTables(env);
      const { results: fr } = await env.DB.prepare('SELECT symbol FROM ext_profile WHERE updated = ?').bind(usDay).all();
      const freshP = new Set(fr.map((r) => r.symbol));
      const { results: hn } = await priceCounts();
      const nMap = new Map(hn.map((r) => [r.symbol, r.n]));
      all.forEach((h) => {
        if ((env.FINNHUB_KEY || env.POLYGON_KEY) && !freshP.has(h.symbol)) tasks.push('profile:' + h.symbol);
        if (eodBackupKeys(env) && (nMap.get(h.symbol) || 0) < 20) tasks.push('eod:' + h.symbol);
      });
    }
    const q1 = uniqTasks(tasks);
    await setKv(env, 'mkt_queue', JSON.stringify(q1));
    await setKv(env, 'mkt_planned', usDay);
    await bumpMarket(env);
    return `Extern: ${q1.length} taken klaargezet (zonder FMP).`;
  }
  const { results: peerRows } = await env.DB.prepare('SELECT symbol, peers, updated FROM ext_peers').all();
  const peerMap = new Map(peerRows.map((r) => [r.symbol, r]));
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const symbols = new Set();
  const later = [];
  watch.forEach((w) => symbols.add(w.symbol));
  for (const h of held) {
    symbols.add(h.symbol);
    const pr = peerMap.get(h.symbol);
    if (!pr || pr.updated < weekAgo) tasks.push('peers:' + h.symbol);
    else JSON.parse(pr.peers || '[]').forEach((x) => symbols.add(x));
  }
  const { results: hist } = await priceCounts();
  const histN = new Map(hist.map((r) => [r.symbol, r.n]));
  const noHist = JSON.parse((await getKv(env, 'eod_unavailable')) || '[]');
  const { results: fresh } = await env.DB.prepare('SELECT symbol FROM ext_profile WHERE updated = ?').bind(usDay).all();
  const freshSet = new Set(fresh.map((r) => r.symbol));
  // Volgaandelen eerst: anders staan nieuwe symbolen achter ruim honderd andere taken en blijven ze uren leeg
  const watchSet = new Set(watch.map((w) => w.symbol)), heldSet = new Set(held.map((h) => h.symbol));
  const first = [];
  for (const sym of symbols) {
    const isWatch = watchSet.has(sym);
    if (!freshSet.has(sym)) (isWatch ? first : tasks).push('profile:' + sym);
    if ((histN.get(sym) || 0) < 20 && !noHist.includes(sym)) (isWatch || heldSet.has(sym) ? first : later).push('eod:' + sym);
  }
  // Het dagbudget gaat eerst naar aandelen die je hebt, dan de volglijst, en als laatste vergelijkbare bedrijven
  const rang = (t) => (t.startsWith('profile:') ? 0 : heldSet.has(t.slice(4)) ? 1 : 2);
  first.sort((a, b) => rang(a) - rang(b));
  tasks.unshift(...first);
  // Waardering (koers-winstverhouding, dividendrendement): per aandeel één keer per week, sectorgemiddelden één keer per dag
  const { results: vals } = await env.DB.prepare("SELECT key, value FROM kv WHERE key LIKE 'val\\_%' ESCAPE '\\'").all();
  const valAge = new Map(vals.map((r) => { try { return [r.key.slice(4), JSON.parse(r.value).updated || '']; } catch (e) { return [r.key.slice(4), '']; } }));
  if ((await getKv(env, 'val_denied')) !== '1') {
    held.concat(watch).forEach((h) => { if ((valAge.get(h.symbol) || '') < weekAgo) later.push('ratios:' + h.symbol); });
    let spe = null; try { spe = JSON.parse((await getKv(env, 'sector_pe')) || 'null'); } catch (e) { spe = null; }
    if (!spe || spe.date < usDay) later.push('secpe:' + usDay);
  }
  const { results: have } = await env.DB.prepare("SELECT DISTINCT day FROM ext_perf WHERE kind = 'sector'").all();
  const haveDays = new Set(have.map((r) => r.day));
  for (const d of prevWeekdays(usDay, PERF_BACKFILL_DAYS)) {
    if (!haveDays.has(d)) tasks.push('perf:' + d);
  }
  tasks.push(...later);
  const queue = uniqTasks(tasks);
  await setKv(env, 'mkt_queue', JSON.stringify(queue));
  await setKv(env, 'mkt_planned', usDay);
  return `Markt: ${queue.length} taken klaargezet.`;
}

async function marketStep(env) {
  let queue = [];
  try { queue = JSON.parse((await getKv(env, 'mkt_queue')) || '[]'); } catch (e) { queue = []; }
  if (!queue.length) return 'Markt: niets te doen.';
  // Koershistorie binnen het dagbudget (histRoom); wat niet past, blijft in de rij tot na middernacht UTC
  const isHist = (t) => /^eod2?:/.test(t);
  let room = await histRoom(env);
  if (!room && queue.every(isHist)) return `Markt: koershistorie van ${queue.length} aandelen wacht op het dagbudget.`;
  await ensureMarketTables(env);
  const usDay = lastUsDay(new Date());
  let calls = 0, done = 0, stop = false;
  const writes = [];
  const pxDirty = new Set();   // symbolen met nieuwe koersen (zie bumpMarket)
  const errors = [];
  const noHist = JSON.parse((await getKv(env, 'eod_unavailable')) || '[]');
  const deferred = [];
  // Per stap: hoeveel de reserves voor koershistorie al deden (Twelve Data hoogstens 6, Alpha Vantage één aandeel)
  const bst = { td: 0, calls: 0, av: false };
  let unknown = [];
  try { unknown = JSON.parse((await getKv(env, 'mkt_unknown')) || '[]'); } catch (e) { unknown = []; }
  // FMP aan zijn limiet of stuk: profielen via Finnhub of Polygon, koersgeschiedenis via de reserves, de rest later
  let fmpDown = !!env.FMP_KEY && (await srcDown(env, 'fmp'));
  env._gdelt = !!(await featureFlags(env)).gdelt;
  const putProfile = (sym, keep) => {
    writes.push(env.DB.prepare('INSERT OR REPLACE INTO ext_profile (symbol, data, updated) VALUES (?,?,?)').bind(sym, JSON.stringify(keep), usDay));
    const pn = parts(new Date());
    const inSession = pn.weekday <= 5 && pn.hm >= '15:30' && pn.hm < '22:30';
    if (keep.price != null && !inSession) { writes.push(env.DB.prepare('INSERT OR REPLACE INTO ext_prices (symbol, day, price) VALUES (?,?,?)').bind(sym, usDay, keep.price)); pxDirty.add(sym); }
  };
  // Profiel als FMP niets geeft: Finnhub (3 verzoeken), anders Polygon (1 verzoek, zonder koers en beta)
  const backupProfile = async (sym) => {
    let keep = null;
    if (env.FINNHUB_KEY && !(await srcDown(env, 'finnhub'))) {
      calls += 3;
      try { keep = await profileFromFinnhub(env, sym); } catch (e) { if (!/limiet/.test(e.message) || !env.POLYGON_KEY) throw e; keep = null; }
      if (keep) { putProfile(sym, keep); await srcBackup(env, 'fmp', 'Finnhub'); return keep; }
    }
    if (env.POLYGON_KEY) {
      keep = await profileFromPolygon(env, sym);
      if (keep && keep.busy) return { busy: true };
      if (keep) { calls++; putProfile(sym, keep); await srcBackup(env, 'fmp', 'Polygon (profiel)'); }
    }
    return keep;
  };
  const putRows = (sym, rows) => {
    const st = env.DB.prepare('INSERT OR REPLACE INTO ext_prices (symbol, day, price) VALUES (?,?,?)');
    rows.forEach(([d, v]) => writes.push(st.bind(sym, d, v)));
    if (rows.length) pxDirty.add(sym);
  };
  // Reserve-taken voor het onderzoek van één aandeel, in volgorde: eerst de ruime bronnen, dan Alpha Vantage
  const backupResearch = (tk) => [altKeys(env) ? 'alt:' + tk : null, env.ALPHAVANTAGE_KEY ? 'av:' + tk : null].filter(Boolean);
  while (queue.length && calls < MARKET_STEP_CALLS && !stop) {
    const task = queue.shift();
    if (isHist(task) && !room) { deferred.push(task); continue; }
    // Alpha Vantage staat 5 verzoeken per minuut toe: één aandeel per stap
    if (task.startsWith('av:') && bst.av) { deferred.push(task); continue; }
    if (task.startsWith('av:')) bst.av = true;
    const ci = task.indexOf(':');
    const kind = ci < 0 ? task : task.slice(0, ci), arg = ci < 0 ? '' : task.slice(ci + 1);
    try {
      if (kind === 'fx' || kind === 'hicp' || kind === 'idx' || kind === 'fh' || kind === 'fhhist' || kind === 'fhnews' || kind === 'sec' || kind === 'av' || kind === 'alt' || kind === 'companies' || kind === 'filings' || kind === 'f13' || kind === 'congress' || kind === 'congresspdf' || kind === 'senate' || kind === 'econ' || kind === 'pies' || kind === 'instr' || kind === 'figi') {
        calls += await externalTask(env, kind, arg);
      } else if (kind === 'eod2' || (kind === 'eod' && (!env.FMP_KEY || fmpDown))) {
        // Reserve voor koershistorie: Twelve Data (hoogstens 6 per stap), Tiingo, Polygon, en als laatste Alpha Vantage
        const before = bst.calls;
        const r = await eodBackup(env, arg, bst);
        calls += bst.calls - before;
        if (r.rows) { room--; putRows(arg, r.rows); await srcBackup(env, 'fmp', r.src + ' (koershistorie)'); }
        else if (r.wait || (kind === 'eod' && fmpDown)) { deferred.push(task); continue; }
      } else if (kind === 'profile' && (!env.FMP_KEY || fmpDown)) {
        const p = await backupProfile(arg);
        if (p && p.busy) { deferred.push(task); continue; }
      } else if (kind === 'peers' && fmpDown && env.FINNHUB_KEY && !(await srcDown(env, 'finnhub'))) {
        // Reserve voor FMP: vergelijkbare bedrijven van Finnhub (zelfde sector en branche)
        calls++;
        const r = await getJson(FINNHUB_BASE + '/stock/peers?symbol=' + encodeURIComponent(arg) + '&token=' + encodeURIComponent(env.FINNHUB_KEY));
        if (r.status === 429) { await srcFail(env, 'finnhub', 'Finnhub-limiet (vergelijkbare bedrijven)', true); deferred.push(task); continue; }
        const other = (x) => x && !x.startsWith(arg) && !arg.startsWith(x);
        const pick = (Array.isArray(r.body) ? r.body : []).filter((x) => other(x) && !x.includes('.')).slice(0, PEERS_PER_STOCK);
        if (pick.length) {
          writes.push(env.DB.prepare('INSERT OR REPLACE INTO ext_peers (symbol, peers, updated) VALUES (?,?,?)').bind(arg, JSON.stringify(pick), parts(new Date()).day));
          pick.forEach((sym) => { if (!queue.includes('profile:' + sym)) queue.unshift('profile:' + sym); });
          await srcBackup(env, 'fmp', 'Finnhub (vergelijkbare bedrijven)');
        } else deferred.push(task);
      } else if (!env.FMP_KEY || fmpDown) {
        // FMP-taak zonder sleutel overslaan; met sleutel maar FMP tijdelijk uit: later opnieuw
        if (fmpDown) deferred.push(task);
      } else if (kind === 'peers') {
        calls++;
        const list = await fmp(env, '/stock-peers?symbol=' + encodeURIComponent(arg));
        // Voorkeur voor Amerikaanse noteringen (zonder beurs-achtervoegsel), grootste eerst
        // Andere aandelenklasse van hetzelfde bedrijf (GOOG bij GOOGL) telt niet als vergelijkbaar
        const other = (x) => x.symbol && !x.symbol.startsWith(arg) && !arg.startsWith(x.symbol);
        const us = list.filter((x) => other(x) && !x.symbol.includes('.'));
        const pick = (us.length >= 3 ? us : list.filter(other))
          .sort((a, b) => num(b.mktCap) - num(a.mktCap)).slice(0, PEERS_PER_STOCK).map((x) => x.symbol);
        writes.push(env.DB.prepare('INSERT OR REPLACE INTO ext_peers (symbol, peers, updated) VALUES (?,?,?)').bind(arg, JSON.stringify(pick), parts(new Date()).day));
        pick.forEach((sym) => {
          if (!queue.includes('profile:' + sym)) queue.unshift('profile:' + sym);
          if (!noHist.includes(sym) && !queue.includes('eod:' + sym)) queue.push('eod:' + sym);
        });
      } else if (kind === 'profile') {
        calls++;
        let p;
        try { p = (await fmp(env, '/profile?symbol=' + encodeURIComponent(arg)))[0]; }
        catch (e) {
          // Limiet of storing bij FMP: dit profiel (en bij een limiet ook de volgende) via Finnhub of Polygon
          if (!/limiet|402|401|403|FMP gaf 5/.test(e.message) || !(env.FINNHUB_KEY || env.POLYGON_KEY)) throw e;
          await srcFail(env, 'fmp', e.message, /limiet/.test(e.message));
          fmpDown = /limiet/.test(e.message) || (await srcDown(env, 'fmp'));
          const bp = await backupProfile(arg);
          if (bp && bp.busy) deferred.push(task);
          done++;
          continue;
        }
        if (!p && !unknown.includes(arg)) unknown.push(arg);
        if (p && unknown.includes(arg)) unknown.splice(unknown.indexOf(arg), 1);
        if (p) {
          const keep = {
            symbol: p.symbol, name: p.companyName, price: numOrNull(p.price), currency: p.currency, marketCap: numOrNull(p.marketCap),
            beta: numOrNull(p.beta), lastDividend: numOrNull(p.lastDividend), range: p.range || null, change: numOrNull(p.changePercentage),
            sector: p.sector || null, industry: p.industry || null, exchange: p.exchange || null, country: p.country || null,
            employees: numOrNull(p.fullTimeEmployees), ipoDate: p.ipoDate || null, isEtf: !!p.isEtf, website: p.website || null, cik: p.cik || null,
          };
          writes.push(env.DB.prepare('INSERT OR REPLACE INTO ext_profile (symbol, data, updated) VALUES (?,?,?)').bind(arg, JSON.stringify(keep), usDay));
          // Alleen als slotkoers bewaren buiten de Amerikaanse handelsuren (15:30–22:30 Amsterdamse tijd)
          const pn = parts(new Date());
          const inSession = pn.weekday <= 5 && pn.hm >= '15:30' && pn.hm < '22:30';
          if (keep.price != null && !inSession) { writes.push(env.DB.prepare('INSERT OR REPLACE INTO ext_prices (symbol, day, price) VALUES (?,?,?)').bind(arg, usDay, keep.price)); pxDirty.add(arg); }
        }
      } else if (kind === 'eod') {
        calls++;
        await srcOk(env, 'fmp');
        const from = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
        try {
          const rows = await fmp(env, '/historical-price-eod/light?symbol=' + encodeURIComponent(arg) + '&from=' + from);
          const st = env.DB.prepare('INSERT OR REPLACE INTO ext_prices (symbol, day, price) VALUES (?,?,?)');
          rows.filter((r) => r.date && isFinite(Number(r.price))).forEach((r) => writes.push(st.bind(arg, r.date, Number(r.price))));
          pxDirty.add(arg);
          room--;
        } catch (e) {
          if (/402/.test(e.message)) { if (!noHist.includes(arg)) noHist.push(arg); if (eodBackupKeys(env) && !queue.includes('eod2:' + arg)) queue.push('eod2:' + arg); } else throw e;
        }
      } else if (kind === 'ratios') {
        // Koers-winstverhouding en dividendrendement: nu (TTM) en per boekjaar
        calls += 2;
        const pick = (o, keys) => { for (const k of keys) { const v = numOrNull(o && o[k]); if (v != null) return v; } return null; };
        let ttm = null, hist = [];
        try {
          ttm = (await fmp(env, '/ratios-ttm?symbol=' + encodeURIComponent(arg)))[0] || null;
          hist = await fmp(env, '/ratios?symbol=' + encodeURIComponent(arg) + '&limit=5');
        } catch (e) {
          if (/402/.test(e.message)) { await setKv(env, 'val_denied', '1'); queue = queue.filter((t) => !/^(ratios|secpe):/.test(t)); throw new Error('waardering zit niet in het FMP-abonnement'); }
          throw e;
        }
        const out = {
          updated: parts(new Date()).day,
          pe: ttm ? pick(ttm, ['priceToEarningsRatioTTM', 'peRatioTTM']) : null,
          dy: ttm ? pick(ttm, ['dividendYieldTTM', 'dividendYielTTM']) : null,
          hist: hist.map((r) => [String(r.fiscalYear || r.calendarYear || String(r.date || '').slice(0, 4)), pick(r, ['priceToEarningsRatio', 'priceEarningsRatio']), pick(r, ['dividendYield'])])
            .filter((r) => /^\d{4}$/.test(r[0])).sort((a, b) => a[0].localeCompare(b[0])),
        };
        writes.push(env.DB.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').bind('val_' + arg, JSON.stringify(out)));
      } else if (kind === 'secpe') {
        calls++;
        let rows = [];
        try { rows = await fmp(env, '/sector-pe-snapshot?date=' + arg); }
        catch (e) { if (/402/.test(e.message)) { rows = []; } else throw e; }
        const acc = {};
        rows.forEach((r) => { const pe = numOrNull(r.pe); if (r.sector && pe != null && pe > 0) (acc[r.sector] = acc[r.sector] || []).push(pe); });
        const avg = Object.fromEntries(Object.entries(acc).map(([k, a]) => [k, Math.round(a.reduce((s, x) => s + x, 0) / a.length * 10) / 10]));
        writes.push(env.DB.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').bind('sector_pe', JSON.stringify({ date: arg, sectors: avg })));
      } else if (kind === 'perf') {
        calls += 2;
        const sec = await fmp(env, '/sector-performance-snapshot?date=' + arg);
        const ind = await fmp(env, '/industry-performance-snapshot?date=' + arg);
        const st = env.DB.prepare('INSERT OR REPLACE INTO ext_perf (day, kind, name, exchange, change) VALUES (?,?,?,?,?)');
        sec.forEach((r) => writes.push(st.bind(arg, 'sector', r.sector, r.exchange || '', numOrNull(r.averageChange))));
        ind.forEach((r) => writes.push(st.bind(arg, 'industry', r.industry, r.exchange || '', numOrNull(r.averageChange))));
        // Lege dag (feestdag): markeer zodat hij niet opnieuw wordt opgehaald
        if (!sec.length) writes.push(st.bind(arg, 'sector', '-', '', null));
      }
      done++;
    } catch (e) {
      errors.push(task + ': ' + e.message);
      if (/(Polygon|GDELT): stap vol/.test(e.message)) {
        // Polygon staat 5 verzoeken per minuut toe, GDELT één per 5 seconden: deze aanvulling in een volgende stap
        deferred.push(task);
      } else if (/Alpha Vantage-limiet/.test(e.message)) {
        // Morgen verder: de av-taken blijven staan, achteraan
        deferred.push(task, ...queue.filter((t) => t.startsWith('av:')));
        queue = queue.filter((t) => !t.startsWith('av:'));
        if (/dagbudget|limiet bereikt$/.test(e.message)) await noteExtError(env, 'alphavantage', 'Daglimiet van Alpha Vantage bereikt; morgen verder.');
      } else if (/Finnhub-limiet/.test(e.message)) {
        // Finnhub zit aan zijn limiet: Finnhub-taken naar achteren, de rest (zoals FMP-koersen) gaat door
        const fh = [task].concat(queue.filter((t) => t.startsWith('fh:') || t === 'fhnews'));
        queue = queue.filter((t) => !(t.startsWith('fh:') || t === 'fhnews'));
        const st = (await srcState(env)).finnhub || {};
        if ((altKeys(env) || env.ALPHAVANTAGE_KEY) && st.minute === false) {
          // De hele dag uit: de reserves nemen je posities over (eerst Polygon, Marketaux, SEC en FMP, dan Alpha
          // Vantage met zijn kleine budget voor wat nog ontbreekt); de volglijst wacht
          const heldSet = new Set((await heldStocks(env)).map((h) => h.ticker));
          fh.forEach((t) => {
            const tk = t.slice(3);
            if (t.startsWith('fh:') && heldSet.has(tk)) backupResearch(tk).forEach((b) => { if (!queue.includes(b)) queue.push(b); });
            else deferred.push(t);
          });
          if (!altKeys(env)) await srcBackup(env, 'finnhub', 'Alpha Vantage (nieuws en analisten)');
        } else deferred.push(...fh);
      } else if (/limiet|subrequests/i.test(e.message)) { queue.unshift(task); stop = true; }
      else if (/ongeldig/i.test(e.message) && /^fh:/.test(task)) {
        // Finnhub-sleutel werkt niet: de reserves nemen het over als die sleutels er zijn
        const fhTasks = [task].concat(queue.filter((t) => t.startsWith('fh:')));
        queue = queue.filter((t) => !t.startsWith('fh:'));
        fhTasks.forEach((t) => backupResearch(t.slice(3)).forEach((b) => { if (!queue.includes(b)) queue.push(b); }));
      }
    }
  }
  queue.push(...deferred);
  for (let i = 0; i < writes.length; i += 100) await env.DB.batch(writes.slice(i, i + 100));
  await flushFmp(env);
  await setKv(env, 'mkt_queue', JSON.stringify(queue));
  await setKv(env, 'eod_unavailable', JSON.stringify(noHist));
  await setKv(env, 'mkt_unknown', JSON.stringify(unknown));
  if (errors.length) await setKv(env, 'mkt_errors', JSON.stringify(errors.slice(-20)));
  if (done || writes.length) await bumpMarket(env, [...pxDirty]);
  if (done) await saveDataCache(env, await buildData(env));
  return `Markt: ${done} taken gedaan, ${queue.length} over${errors.length ? ', ' + errors.length + ' fouten' : ''}.`;
}

// De koershistorie van alle gevolgde aandelen is verreweg de grootste lezer: duizenden rijen per opbouw, en de
// opbouw gebeurt elke 10 minuten. Die gegevens veranderen alleen als marketStep of planMarket iets schrijft
// (dan wordt mkt_ver opgehoogd) of als posities, volglijst of maatstaf anders zijn (dan verandert de vingerafdruk).
const MARKET_CACHE_MS = 12 * 3600e3;
// syms: alleen de koersen van deze symbolen zijn veranderd (de marktstap); dan leest de volgende opbouw van de
// marktgegevens alleen hun koersen opnieuw (kv 'mkt_px_dirty'). Zonder syms: alles opnieuw.
async function bumpMarket(env, syms) {
  try {
    let cur = 'all';
    if (syms) { try { cur = JSON.parse((await getKv(env, 'mkt_px_dirty')) || '[]'); } catch (e) { cur = 'all'; } }
    const next = Array.isArray(cur) ? [...new Set(cur.concat(syms))] : 'all';
    await setKv(env, 'mkt_px_dirty', JSON.stringify(Array.isArray(next) && next.length > 300 ? 'all' : next));
    await setKv(env, 'mkt_ver', String(Date.now()));
  } catch (e) { /* niet erg */ }
}
async function marketDataCached(env) {
  if ((await getKv(env, 'market_schema')) !== '1') return null;
  const held = await heldStocks(env);
  const watch = await extraStocks(env);
  const sig = JSON.stringify([(await getKv(env, 'mkt_ver')) || '', held.map((h) => h.ticker + '=' + h.symbol).sort(), watch.map((w) => w.symbol).sort()]);
  let c = null;
  try { c = JSON.parse((await getBig(env, 'market_cache')) || 'null'); } catch (e) { c = null; }
  if (c && c.sig === sig && Date.now() - c.at < MARKET_CACHE_MS) return c.data;
  // Alleen nieuwe koersen van een paar symbolen: de rest van de koersen uit de vorige versie (scheelt tienduizenden
  // gelezen rijen per marktstap). Eens per MARKET_CACHE_MS, en na andere wijzigingen, alles opnieuw.
  let dirty = 'all';
  try { dirty = JSON.parse((await getKv(env, 'mkt_px_dirty')) || '"all"'); } catch (e) { dirty = 'all'; }
  const fresh = c && c.data && c.data.prices && Array.isArray(dirty) && Date.now() - (c.full || 0) < MARKET_CACHE_MS;
  const data = await marketData(env, fresh ? { prices: c.data.prices, dirty } : null);
  try { await setBig(env, 'market_cache', JSON.stringify({ sig, at: Date.now(), full: fresh ? c.full : Date.now(), data })); } catch (e) { console.error('marktcache', e); }
  await setKv(env, 'mkt_px_dirty', '[]');
  return data;
}

async function marketData(env, inc) {
  if ((await getKv(env, 'market_schema')) !== '1') return null;
  const held = await heldStocks(env);
  const { results: peerRows } = await env.DB.prepare('SELECT symbol, peers FROM ext_peers').all();
  const peers = {};
  const want = new Set();
  const heldSyms = new Map(held.map((h) => [h.symbol, h.ticker]));
  peerRows.forEach((r) => {
    if (!heldSyms.has(r.symbol)) return;
    const list = JSON.parse(r.peers || '[]').filter((x) => !x.startsWith(r.symbol) && !r.symbol.startsWith(x));
    peers[heldSyms.get(r.symbol)] = list;
    list.forEach((x) => want.add(x));
  });
  held.forEach((h) => want.add(h.symbol));
  const watch = await extraStocks(env);
  watch.forEach((w) => want.add(w.symbol));
  const { results: profRows } = await env.DB.prepare('SELECT symbol, data FROM ext_profile').all();
  const profiles = {};
  profRows.forEach((r) => { if (want.has(r.symbol)) profiles[r.symbol] = JSON.parse(r.data); });
  const since = new Date(Date.now() - 380 * 864e5).toISOString().slice(0, 10);
  const prices = {};
  let pr = [];
  if (inc) {
    // Koersen van de vorige versie houden; alleen gewijzigde of nog ontbrekende symbolen lezen (via de primaire sleutel)
    const need = [...want].filter((x) => inc.dirty.includes(x) || !inc.prices[x]);
    want.forEach((x) => { if (!need.includes(x) && inc.prices[x]) prices[x] = inc.prices[x].filter((r) => r[0] >= since); });
    for (let i = 0; i < need.length; i += 50) {
      const part = need.slice(i, i + 50);
      pr = pr.concat((await env.DB.prepare('SELECT symbol, day, price FROM ext_prices WHERE symbol IN (' + part.map(() => '?').join(',') + ') AND day >= ? ORDER BY day').bind(...part, since).all()).results);
    }
  } else pr = (await env.DB.prepare('SELECT symbol, day, price FROM ext_prices WHERE day >= ? ORDER BY day').bind(since).all()).results;
  pr.forEach((r) => { if (!want.has(r.symbol)) return; (prices[r.symbol] = prices[r.symbol] || []).push([r.day, r.price]); });
  const industries = new Set(Object.values(profiles).map((p) => p.industry).filter(Boolean));
  const { results: perf } = await env.DB.prepare("SELECT day, kind, name, exchange, change FROM ext_perf WHERE name != '-' ORDER BY day").all();
  const sectors = {}, inds = {};
  perf.forEach((r) => {
    if (r.change == null) return;
    const tgt = r.kind === 'sector' ? sectors : industries.has(r.name) ? inds : null;
    if (!tgt) return;
    ((tgt[r.name] = tgt[r.name] || {})[r.exchange] = tgt[r.name][r.exchange] || []).push([r.day, r.change]);
  });
  const { results: valRows } = await env.DB.prepare("SELECT key, value FROM kv WHERE key LIKE 'val\\_%' ESCAPE '\\'").all();
  const valuation = {};
  valRows.forEach((r) => { const sym = r.key.slice(4); if (!want.has(sym)) return; try { valuation[sym] = JSON.parse(r.value); } catch (e) { /* overslaan */ } });
  let sectorPe = null;
  try { sectorPe = JSON.parse((await getKv(env, 'sector_pe')) || 'null'); } catch (e) { sectorPe = null; }
  return {
    symbols: Object.fromEntries(held.map((h) => [h.ticker, h.symbol])),
    watch: watch.map((w) => w.symbol),
    // Symbolen waarvoor FMP geen bedrijf kent (bijvoorbeeld een index of een tikfout)
    unknown: await (async () => { try { return JSON.parse((await getKv(env, 'mkt_unknown')) || '[]'); } catch (e) { return []; } })(),
    peers, profiles, prices, sectors, industries: inds, valuation, sectorPe,
    valDenied: (await getKv(env, 'val_denied')) === '1',
    updated: await getKv(env, 'mkt_planned'),
  };
}

const numOrNull = (x) => (x === null || x === undefined || x === '' || !isFinite(Number(x)) ? null : Number(x));

async function importFromSheet(env, url, token) {
  await invalidateSeries(env);
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url || '')) {
    throw new Error('Geef het adres van de Apps Script web-app (…/exec).');
  }
  const res = await fetch(url + '?token=' + encodeURIComponent(token || ''), { redirect: 'follow' });
  const data = await res.json();
  if (!data.ok) throw new Error('De sheet gaf: ' + (data.error || 'onbekende fout'));

  const toMs = (s) => Date.parse(s + '+01:00') - (isDst(s) ? HOUR_MS : 0);
  const stmts = [];
  const w = env.DB.prepare('INSERT OR REPLACE INTO weeks (date, account_value, net_deposits, cash, cost_basis, source) VALUES (?,?,?,?,?,?)');
  (data.weeks || []).forEach((x) => {
    if (x.accountValue == null) return;
    stmts.push(w.bind(x.date.slice(0, 10), x.accountValue, x.netDeposits, x.cash, x.costBasis, x.source || 'Sheet'));
  });
  const it = env.DB.prepare('INSERT OR REPLACE INTO intraday (ts, ticker, name, value, unrealized, price, qty) VALUES (?,?,?,?,?,?,?)');
  (data.intraday && data.intraday.rows || []).forEach((r) => stmts.push(it.bind(toMs(r[0]), r[1], null, r[2], null, null, null)));
  const h = env.DB.prepare('INSERT OR REPLACE INTO hours (hour, ticker, name, open, close, low, high, avg, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?)');
  (data.hours && data.hours.rows || []).forEach((r) => stmts.push(h.bind(toMs(r[0]), r[1], null, r[2], r[3], r[4], r[5], r[6], null, null)));
  const d = env.DB.prepare('INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  (data.days && data.days.rows || []).forEach((r) => stmts.push(d.bind(r[0].slice(0, 10), r[1], null, r[2], r[3], r[4], r[5], r[6], r[7], r[8], null, null)));
  await batchChunks(env, stmts);

  const lastH = (data.hours && data.hours.rows || []).reduce((m, r) => Math.max(m, toMs(r[0])), 0);
  if (lastH) await setKv(env, 'last_hour', String(lastH));
  const lastD = (data.days && data.days.rows || []).reduce((m, r) => (r[0].slice(0, 10) > m ? r[0].slice(0, 10) : m), '');
  if (lastD) await setKv(env, 'last_day', lastD);
  await saveDataCache(env, await buildData(env));
  return {
    weeks: (data.weeks || []).length,
    intraday: (data.intraday && data.intraday.rows || []).length,
    hours: (data.hours && data.hours.rows || []).length,
    days: (data.days && data.days.rows || []).length,
  };
}

// Zomertijd in Amsterdam: laatste zondag van maart 01:00 UTC t/m laatste zondag van oktober 01:00 UTC.
function isDst(localIso) {
  const y = Number(localIso.slice(0, 4));
  const lastSunday = (m) => { const d = new Date(Date.UTC(y, m + 1, 0)); d.setUTCDate(d.getUTCDate() - d.getUTCDay()); return d; };
  const start = lastSunday(2), end = lastSunday(9);
  const t = Date.parse(localIso + 'Z');
  return t >= start.getTime() + 2 * HOUR_MS && t < end.getTime() + 3 * HOUR_MS;
}

// =====================================================================
// ---------- Bedrijvenlijst om te zoeken (SEC, ruim 10.000 Amerikaanse bedrijven) ----------
// Eén keer per week; daarnaast zoekt de Worker live bij Finnhub (ook andere beurzen) als die sleutel er is.
async function refreshCompanies(env) {
  if (!env.SEC_CONTACT) return 0;
  const r = await getJson('https://www.sec.gov/files/company_tickers.json', { 'User-Agent': 'investment-tracker (' + env.SEC_CONTACT + ')', Accept: 'application/json' });
  if (!r.ok || !r.body) { await noteExtError(env, 'sec', 'Bedrijvenlijst: SEC gaf ' + r.status); return 1; }
  const list = Object.values(r.body).filter((x) => x && x.ticker && x.title).map((x) => [String(x.ticker).toUpperCase().replace('-', '.'), String(x.title).slice(0, 70), Number(x.cik_str) || 0]);
  await setBig(env, 'companies', JSON.stringify(list));   // ruim 10.000 regels: in stukken (max 2 MB per rij)
  await setKv(env, 'companies_meta', JSON.stringify({ n: list.length, updated: parts(new Date()).day, source: 'SEC' }));
  return 1;
}
async function searchCompanies(env, q, url) {
  const query = String(q || '').trim().slice(0, 40);
  if (!query) return [];
  const Q = query.toUpperCase();
  const seen = new Map();
  const add = (sym, name, ex, src) => { const k = String(sym || '').toUpperCase(); if (!k || seen.has(k) || !/^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(k)) return; seen.set(k, { sym: k, name: name || '', exchange: ex || '', src }); };
  let list = [];
  try { list = JSON.parse((await getBig(env, 'companies')) || '[]'); } catch (e) { list = []; }
  // Ook de bedrijven uit je fondsen en de profielen die de Worker al heeft
  try {
    const { results } = await env.DB.prepare("SELECT key, value FROM kv WHERE key IN ('etf_SP500', 'etf_NDX')").all();
    results.forEach((r) => { try { JSON.parse(r.value).rows.forEach((x) => list.push([String(x[0]).toUpperCase(), String(x[1] || '')])); } catch (e) { /* leeg */ } });
  } catch (e) { /* geen fondsen */ }
  list = list.concat(EXTRA_COMPANIES);
  const exact = list.filter((x) => x[0] === Q || x[0].split('.')[0] === Q), starts = list.filter((x) => !exact.includes(x) && x[0].startsWith(Q)), named = list.filter((x) => !exact.includes(x) && !x[0].startsWith(Q) && String(x[1]).toUpperCase().includes(Q));
  exact.concat(starts.slice(0, 15), named.slice(0, 20)).forEach((x) => add(x[0], x[1], typeof x[2] === 'string' ? x[2] : 'VS', 'lijst'));
  // Weinig gevonden: ook in alles wat Trading 212 aanbiedt (alleen lezen als het nodig is, de lijst is groot)
  if (seen.size < 8) {
    let t = [];
    try { t = JSON.parse((await getBig(env, 'companies_t212')) || '[]'); } catch (e) { t = []; }
    const tx = t.filter((x) => x[0] === Q || x[0].split('.')[0] === Q), ts = t.filter((x) => !tx.includes(x) && x[0].startsWith(Q)), tn = t.filter((x) => !tx.includes(x) && !x[0].startsWith(Q) && String(x[1]).toUpperCase().includes(Q));
    tx.concat(ts.slice(0, 10), tn.slice(0, 15)).forEach((x) => add(x[0], x[1], x[2], 'Trading 212'));
  }
  if (seen.size < 8 && env.FINNHUB_KEY && !(await srcDown(env, 'finnhub'))) {
    const r = await getJson(FINNHUB_BASE + '/search?q=' + encodeURIComponent(query) + '&token=' + encodeURIComponent(env.FINNHUB_KEY));
    if (r.ok && r.body && Array.isArray(r.body.result)) r.body.result.filter((x) => /Common Stock|ADR|ETP|ETF/i.test(x.type || '')).slice(0, 20).forEach((x) => add(x.symbol, x.description, x.displaySymbol !== x.symbol ? x.displaySymbol : '', 'Finnhub'));
    else if (r.status === 429) await srcFail(env, 'finnhub', 'Finnhub-limiet', true);
  }
  if (seen.size < 8 && env.TWELVEDATA_KEY && (!env.FINNHUB_KEY || (await srcDown(env, 'finnhub'))) && !(await srcDown(env, 'twelvedata'))) {
    // Reserve voor Finnhub: zoeken bij Twelve Data (alleen Amerikaanse en Europese aandelen en fondsen)
    const r = await getJson('https://api.twelvedata.com/symbol_search?symbol=' + encodeURIComponent(query) + '&outputsize=20&apikey=' + encodeURIComponent(env.TWELVEDATA_KEY));
    const data = r.ok && r.body && Array.isArray(r.body.data) ? r.body.data : [];
    data.filter((x) => /Common Stock|ETF|Depositary/i.test(x.instrument_type || '')).forEach((x) => add(x.symbol, x.instrument_name, x.exchange !== 'NASDAQ' && x.exchange !== 'NYSE' ? x.exchange : '', 'Twelve Data'));
    if (data.length) await srcBackup(env, 'finnhub', 'Twelve Data (zoeken)');
    else if (r.status === 429) await srcFail(env, 'twelvedata', 'Twelve Data-limiet', true);
  }
  return [...seen.values()].slice(0, 30);
}

// ---------- Koersgeschiedenis van Twelve Data (gratis sleutel: 800 verzoeken per dag, 8 per minuut) ----------
async function twelveDaily(env, sym) {
  if (!env.TWELVEDATA_KEY) return null;
  const r = await getJson('https://api.twelvedata.com/time_series?symbol=' + encodeURIComponent(sym) + '&interval=1day&outputsize=300&apikey=' + encodeURIComponent(env.TWELVEDATA_KEY));
  const b = r.body || {};
  if (r.status === 429 || b.code === 429) { await srcFail(env, 'twelvedata', 'Twelve Data-limiet', true); throw new Error('Twelve Data-limiet bereikt'); }
  if (!r.ok || b.status === 'error' || !Array.isArray(b.values)) { await srcFail(env, 'twelvedata', 'Twelve Data: ' + (b.message || r.status)); return []; }
  await srcOk(env, 'twelvedata');
  return b.values.map((v) => [String(v.datetime).slice(0, 10), numOrNull(v.close)]).filter((x) => x[1] != null).sort((a, c) => a[0].localeCompare(c[0]));
}

// ---------- Economische agenda: publicatiedata van inflatie, banen en bbp (FRED, met sleutel) ----------
const ECON_RE = /^(Consumer Price Index|Employment Situation|Gross Domestic Product|Personal Income and Outlays|Producer Price Index)/i;
async function econCalendar(env) {
  if (!env.FRED_KEY) return 0;
  const from = ymdUTC(Date.now()), to = ymdUTC(Date.now() + 75 * 864e5);
  const r = await getJson('https://api.stlouisfed.org/fred/releases/dates?file_type=json&include_release_dates_with_no_data=true&sort_order=asc&limit=1000&realtime_start=' + from + '&realtime_end=' + to + '&api_key=' + encodeURIComponent(env.FRED_KEY));
  if (!r.ok || !r.body) { await noteExtError(env, 'indices', 'Economische agenda: FRED gaf ' + r.status); return 1; }
  const items = (r.body.release_dates || []).filter((x) => ECON_RE.test(x.release_name || '') && x.date >= from)
    .map((x) => ({ date: x.date, name: x.release_name, id: x.release_id })).slice(0, 40);
  await setKv(env, 'econ', JSON.stringify({ updated: isoLocal(Date.now()), source: 'FRED', items }));
  return 1;
}

// ---------- Trading 212-pies: rendement per pie ----------
// De lijst geeft geen namen; die komen per pie (hoogstens 1 per 5 seconden), dus per keer 4 pies en de namen bewaren.
async function fetchPies(env) {
  let list;
  try { list = await t212(env, '/api/v0/equity/pies'); } catch (e) { await noteExtError(env, 'pies', String(e && e.message || e).slice(0, 120)); return 1; }
  let prev = {};
  try { prev = JSON.parse((await getKv(env, 'pies')) || '{}'); } catch (e) { prev = {}; }
  const old = new Map((prev.list || []).map((x) => [x.id, x]));
  const pies = (Array.isArray(list) ? list : []).slice(0, 20).map((p) => {
    const r = p.result || {};
    const o = old.get(p.id) || {};
    return { id: p.id, name: o.name || null, invested: numOrNull(r.priceAvgInvestedValue), value: numOrNull(r.priceAvgValue), result: numOrNull(r.priceAvgResult), resultPct: numOrNull(r.priceAvgResultCoef),
      cash: numOrNull(p.cash), divGained: numOrNull(p.dividendDetails && p.dividendDetails.gained), progress: numOrNull(p.progress), status: p.status || null,
      goal: o.goal || null, instruments: o.instruments || [], detailAt: o.detailAt || '' };
  });
  let used = 1;
  const todo = pies.slice().sort((a, b) => (a.detailAt || '').localeCompare(b.detailAt || '')).slice(0, 4);
  for (const p of todo) {
    try {
      await sleep(PIE_WAIT_MS);
      const d = await t212(env, '/api/v0/equity/pies/' + p.id); used++;
      p.name = (d.settings && d.settings.name) || p.name;
      p.goal = numOrNull(d.settings && d.settings.goal);
      p.instruments = (d.instruments || []).slice(0, 50).map((x) => ({ tk: String(x.ticker || '').split('_')[0], target: numOrNull(x.expectedShare), share: numOrNull(x.currentShare),
        value: numOrNull(x.result && x.result.priceAvgValue), result: numOrNull(x.result && x.result.priceAvgResult) }));
      p.detailAt = isoLocal(Date.now());
    } catch (e) { break; }
  }
  await setKv(env, 'pies', JSON.stringify({ updated: isoLocal(Date.now()), list: pies }));
  return used;
}
let PIE_WAIT_MS = 5200;
export function _setPieWait(ms) { PIE_WAIT_MS = ms; }

export {
  FMP_DAY_BUDGET, WATCH_MAX, bumpMarket, countFmp, dayGap, econCalendar, ensureMarketTables, extraStocks, fetchPies,
  flushFmp, heldStocks, importFromSheet, isDst, lastRows, marketData, marketDataCached, marketStep, numOrNull,
  piePrefSyms, planMarket, planResearch, refreshCompanies, searchCompanies, twelveDaily, uniqTasks, watchStocks,
};
