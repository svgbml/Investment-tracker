// Investeringstracker – importeren, status, reservekopieën en de bronnenpagina.
import {
  AV_BASE, AV_DAY_BUDGET, FINNHUB_BASE, MARKETAUX_BASE, MX_DAY_BUDGET, NEWS_KEEP_DAYS, POLYGON_BASE, TIINGO_BASE,
  TIINGO_DAY_BUDGET, figiMap, getJson } from './bronnen.js';
import { controleStatus, rekOpnieuw } from './controle.js';
import { buildData, invalidateOrders, invalidateSeries } from './gegevens.js';
import {
  D1_SAVE_AT, FMP_BASE, HOUR_MS, KEY_NAMES, SRC_BACKOFF_MIN, cfLimits, cfPlan, cfShare, cfTrend, fetch, getBig, getKv, isLive, isoLocal,
  kvMemoOf, parts, setKv, srcHistState, srcState, tradingDay, usTradingDay } from './kern.js';
import { FMP_DAY_BUDGET } from './markt.js';
import { alertOnce, pushDevices, pushSubs } from './meldingen.js';
import { batchChunks, r2 } from './meten.js';
import { ensureOrdersTable } from './orders.js';
import { saveDataCache } from './toegang.js';

// =====================================================================
// ---------- Geschiedenis inlezen uit een Trading 212-export (CSV) ----------
// De site leest het bestand en stuurt orders en dividenden. Orders die al via de API binnenkwamen
// (zelfde aandeel, kant en aantal binnen 5 minuten) worden overgeslagen.
async function importCsv(env, body) {
  await ensureOrdersTable(env);
  const n = (x) => { const v = Number(x); return isFinite(v) ? v : null; };
  const str = (x, len) => String(x == null ? '' : x).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, len);
  const orders = (Array.isArray(body && body.orders) ? body.orders : []).slice(0, 5000)
    .map((o) => ({ id: 'csv:' + str(o.id, 60), ts: n(o.ts), tk: str(o.tk, 20).toUpperCase(), name: str(o.name, 80), side: o.side === 'SELL' ? 'SELL' : 'BUY',
      qty: Math.abs(n(o.qty) || 0), price: n(o.price), cur: str(o.cur, 5) || null, fx: n(o.fx), net: Math.abs(n(o.net) || 0), realised: n(o.realised), feeFx: Math.abs(n(o.feeFx) || 0), feeOther: Math.abs(n(o.feeOther) || 0) }))
    .filter((o) => o.ts && o.tk && o.qty > 0 && o.id.length > 4);
  const { results: have } = await env.DB.prepare('SELECT id, ts, ticker, side, qty FROM orders').all();
  const ids = new Set(have.map((h) => h.id));
  const byTk = new Map();
  have.forEach((h) => { if (!byTk.has(h.ticker)) byTk.set(h.ticker, []); byTk.get(h.ticker).push(h); });
  const dup = (o) => ids.has(o.id) || (byTk.get(o.tk) || []).some((h) => h.side === o.side && Math.abs(h.ts - o.ts) < 5 * 60000 && Math.abs((h.qty || 0) - o.qty) <= 1e-4 * Math.max(1, o.qty));
  const st = env.DB.prepare('INSERT OR IGNORE INTO orders (id, ts, ticker, name, side, qty, price, currency, fx_rate, net, realised, fee_fx, fee_other, kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const fresh = orders.filter((o) => !dup(o));
  await batchChunks(env, fresh.map((o) => st.bind(o.id, o.ts, o.tk, o.name || null, o.side, o.qty, o.price, o.cur, o.fx, r2(o.net), o.realised, r2(o.feeFx), r2(o.feeOther), 'TRADE')));
  if (fresh.length) await invalidateOrders(env);

  // Dividenden: bewaard in kv 'div_csv' en samengevoegd met wat Trading 212 via de API geeft (met echte bronbelasting)
  let divCsv = [];
  try { divCsv = JSON.parse((await getKv(env, 'div_csv')) || '[]'); } catch (e) { divCsv = []; }
  const dkey = (d) => d.ticker + '|' + d.date + '|' + Number(d.amount).toFixed(2);
  const known = new Set(divCsv.map(dkey));
  let newDiv = 0;
  (Array.isArray(body && body.dividends) ? body.dividends : []).slice(0, 5000).forEach((d) => {
    const x = { ticker: str(d.tk, 20).toUpperCase(), date: str(d.date, 10), amount: n(d.amount), perShare: n(d.perShare), qty: n(d.qty), wht: n(d.wht), whtCur: str(d.whtCur, 5) || null };
    if (!x.ticker || !/^\d{4}-\d{2}-\d{2}$/.test(x.date) || x.amount == null) return;
    if (known.has(dkey(x))) return;
    known.add(dkey(x)); divCsv.push(x); newDiv++;
  });
  divCsv.sort((a, b) => a.date.localeCompare(b.date));
  await setKv(env, 'div_csv', JSON.stringify(divCsv));
  // Rente over je vrije saldo (alleen in de CSV, niet in de API)
  let interest = [];
  try { interest = JSON.parse((await getKv(env, 'interest_csv')) || '[]'); } catch (e) { interest = []; }
  const ikey = (d) => d.date + '|' + Number(d.amount).toFixed(2);
  const iknown = new Set(interest.map(ikey));
  let newInt = 0;
  (Array.isArray(body && body.interest) ? body.interest : []).slice(0, 5000).forEach((d) => {
    const x = { date: str(d.date, 10), amount: n(d.amount) };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x.date) || x.amount == null || iknown.has(ikey(x))) return;
    iknown.add(ikey(x)); interest.push(x); newInt++;
  });
  if (newInt) { interest.sort((a, b) => a.date.localeCompare(b.date)); await setKv(env, 'interest_csv', JSON.stringify(interest)); }
  let ev = null;
  try { ev = JSON.parse((await getKv(env, 'events')) || 'null'); } catch (e) { ev = null; }
  if (ev) { ev.received = mergeCsvDividends(ev.received || [], divCsv); await setKv(env, 'events', JSON.stringify(ev)); }
  if (fresh.length || newDiv || newInt) await rekOpnieuw(env);
  await saveDataCache(env, await buildData(env));
  return { orders: fresh.length, skipped: orders.length - fresh.length, dividends: newDiv, interest: newInt };
}

// Voeg dividenden uit de CSV toe aan die van de API (zelfde aandeel, datum binnen 3 dagen en bedrag binnen 2 cent = dezelfde)
function mergeCsvDividends(received, divCsv) {
  const out = received.map((d) => Object.assign({}, d));
  divCsv.forEach((c) => {
    const ct = Date.parse(c.date);
    const m = out.find((d) => d.ticker === c.ticker && Math.abs(Date.parse(d.date) - ct) <= 3 * 864e5 && Math.abs((d.amount || 0) - c.amount) <= 0.02);
    if (m) { if (c.wht != null) { m.wht = c.wht; m.whtCur = c.whtCur; } if (m.perShare == null && c.perShare != null) m.perShare = c.perShare; if (m.qty == null && c.qty != null) m.qty = c.qty; }
    else out.push({ ticker: c.ticker, date: c.date, amount: c.amount, perShare: c.perShare, qty: c.qty, wht: c.wht, whtCur: c.whtCur, src: 'csv' });
  });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}


// =====================================================================
// ---------- Reeksen (metingen, uren, dagen) los, met alleen-nieuwe-regels ----------
// De site haalt 'series' één keer helemaal en daarna met ?since=<ms> alleen wat erbij kwam.
const SERIES_KEYS = ['intraday', 'hours', 'days'];
async function seriesDelta(env, since) {
  const s = Number(since);
  if (!isFinite(s) || s <= 0) return null;
  const dayOf = (ms) => parts(new Date(ms)).day;
  const { results: intra } = await env.DB.prepare('SELECT ts, ticker, value, qty FROM intraday WHERE ts > ? ORDER BY ts').bind(s).all();
  const { results: hrs } = await env.DB.prepare('SELECT hour, ticker, open, close, low, high, avg FROM hours WHERE hour >= ? ORDER BY hour').bind(s - 2 * HOUR_MS).all();
  const { results: dys } = await env.DB.prepare('SELECT day, ticker, open, close, low, high, avg, range, range_pct FROM days WHERE day >= ? ORDER BY day').bind(dayOf(s - 864e5)).all();
  const last = await env.DB.prepare('SELECT MAX(ts) AS ts FROM intraday').first();
  return {
    ok: true, part: 'series', delta: true, since: s, seriesTs: (last && last.ts) || s,
    intraday: { rows: intra.map((r) => [isoLocal(r.ts), r.ticker, r.value, r.qty == null ? null : r.qty]) },
    hours: { rows: hrs.map((r) => [isoLocal(r.hour), r.ticker, r.open, r.close, r.low, r.high, r.avg]) },
    days: { rows: dys.map((r) => [r.day + 'T00:00:00', r.ticker, r.open, r.close, r.low, r.high, r.avg, r.range, r.range_pct]) },
  };
}

// =====================================================================
// ---------- Status van de tracker ----------
async function statusInfo(env, raw) {
  const one = async (sql) => { try { const r = await env.DB.prepare(sql).first(); return r ? r.n : null; } catch (e) { return null; } };
  const last = await env.DB.prepare('SELECT MAX(ts) AS ts FROM intraday').first().catch(() => null);
  let fmpCalls = null, avCalls = null, q = [];
  try { fmpCalls = JSON.parse((await getKv(env, 'fmp_calls')) || 'null'); } catch (e) { /* leeg */ }
  try { avCalls = JSON.parse((await getKv(env, 'av_calls')) || 'null'); } catch (e) { /* leeg */ }
  try { q = JSON.parse((await getKv(env, 'mkt_queue')) || '[]'); } catch (e) { q = []; }
  const sizes = {};
  for (const k of ['data_core', 'data_extra', 'data_series']) sizes[k] = ((await getBig(env, k)) || '').length;
  return {
    now: isoLocal(Date.now()), lastMeasurement: last && last.ts ? isoLocal(last.ts) : null, live: isLive(new Date()),
    lastCron: await getKv(env, 'last_cron'), lastError: await getKv(env, 'last_error'), tickFails: Number((await getKv(env, 'tick_fail')) || 0),
    lastWeek: await getKv(env, 'last_week_snapshot'), ordersSynced: await getKv(env, 'orders_synced'), marketPlanned: await getKv(env, 'mkt_planned'),
    ledger: await (async () => { try { return JSON.parse((await getKv(env, 'ledger_check')) || 'null'); } catch (e) { return null; } })(),
    queue: q.length, fmpCalls, avCalls, errors: JSON.parse((await getKv(env, 'ext_errors')) || '{}'), health: await srcState(env),
    rows: await (async () => { const d = await dbWatch(env, false); const t = (d && d.tables) || {}; const n = (k) => (t[k] ? t[k].rows : null);
      return { intraday: n('intraday'), hours: n('hours'), days: n('days'), weeks: n('weeks'), orders: n('orders') }; })(),
    sizes, devices: (await pushDevices(env)).length, companies: ((await getKv(env, 'companies_meta')) || '').slice(0, 200) || null,
    usage: JSON.parse((await getKv(env, 'api_calls')) || '{}'), siteErrors: JSON.parse((await getKv(env, 'site_errors')) || '[]'),
    tickHist: JSON.parse((await getKv(env, 'tick_hist')) || '{}'), r2: !!env.BACKUP, r2Last: await getKv(env, 'r2_last'),
    r2Proef: JSON.parse((await getKv(env, 'r2_proef')) || 'null'),
    hist: await srcHistState(env), budgets: await budgetInfo(env), db: await dbWatch(env, false), controle: await controleStatus(env),
    keys: Object.fromEntries(KEY_NAMES.map((k) => [k, !!(raw[k] || env[k])])),
  };
}

// =====================================================================
// ---------- Reservekopie en terugzetten (per tabel, in porties) ----------
// Geen sleutels, toegangscodes of interne vlaggen: alleen je eigen gegevens.
const BACKUP_TABLES = {
  weeks: ['date', 'account_value', 'net_deposits', 'cash', 'cost_basis', 'source'],
  positions: ['date', 'ticker', 'name', 'value', 'unrealized', 'qty'],
  days: ['day', 'ticker', 'name', 'open', 'close', 'low', 'high', 'avg', 'range', 'range_pct', 'n', 'close_price'],
  hours: ['hour', 'ticker', 'name', 'open', 'close', 'low', 'high', 'avg', 'n', 'close_price'],
  orders: ['id', 'ts', 'ticker', 'name', 'side', 'qty', 'price', 'currency', 'fx_rate', 'net', 'realised', 'fee_fx', 'fee_other', 'kind'],
  kv: ['key', 'value'],
};
const BACKUP_KV = /^(settings|events|div_csv|interest_csv|pos_extra|peil_\d{4}|etf_(SP500|NDX)|dag_log|dagwijz_\w+(#\d+)?)$/;
const BACKUP_PAGE = 2000;
async function backupPart(env, table, offset) {
  if (table === 'orders') await ensureOrdersTable(env);
  if (!table) {
    const counts = {};
    for (const t of Object.keys(BACKUP_TABLES)) {
      try {
        const r = t === 'kv' ? await env.DB.prepare('SELECT key FROM kv').all() : null;
        counts[t] = t === 'kv' ? r.results.filter((x) => BACKUP_KV.test(x.key)).length : ((await env.DB.prepare('SELECT COUNT(*) AS n FROM ' + t).first()) || {}).n || 0;
      } catch (e) { counts[t] = 0; }
    }
    return { format: 'investeringstracker-backup', version: 1, created: isoLocal(Date.now()), page: BACKUP_PAGE, tables: counts };
  }
  const cols = BACKUP_TABLES[table];
  if (!cols) throw new Error('Onbekende tabel.');
  const off = Math.max(0, Number(offset) || 0);
  let rows;
  if (table === 'kv') rows = (await env.DB.prepare('SELECT key, value FROM kv ORDER BY key').all()).results.filter((x) => BACKUP_KV.test(x.key)).slice(off, off + BACKUP_PAGE);
  else rows = (await env.DB.prepare('SELECT ' + cols.join(', ') + ' FROM ' + table + ' ORDER BY rowid LIMIT ? OFFSET ?').bind(BACKUP_PAGE, off).all()).results;
  return { table, offset: off, rows: rows.map((r) => cols.map((c) => r[c])) };
}
async function restorePart(env, body) {
  const table = body && body.table, cols = BACKUP_TABLES[table];
  if (!cols) throw new Error('Onbekende tabel.');
  if (table === 'orders') await ensureOrdersTable(env);
  const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, BACKUP_PAGE).filter((r) => Array.isArray(r) && r.length === cols.length);
  const ok = table === 'kv' ? rows.filter((r) => BACKUP_KV.test(String(r[0])) && typeof r[1] === 'string' && r[1].length < 3e6) : rows;
  const st = env.DB.prepare('INSERT OR REPLACE INTO ' + table + ' (' + cols.join(', ') + ') VALUES (' + cols.map(() => '?').join(',') + ')');
  await batchChunks(env, ok.map((r) => st.bind(...r.map((v) => (v === undefined ? null : v)))));
  if (table === 'kv') kvMemoOf(env).clear();
  if (['intraday', 'hours', 'days'].includes(table)) await invalidateSeries(env);
  if (table === 'orders') await invalidateOrders(env);
  if (body.done) await saveDataCache(env, await buildData(env));
  return { table, restored: ok.length, skipped: rows.length - ok.length };
}

// =====================================================================
// ---------- Waakhond: melding als de tracker niet meer meet ----------
async function tickFailed(env, at, err) {
  await tickHist(env, false);
  const n = Number((await getKv(env, 'tick_fail')) || 0) + 1;
  await setKv(env, 'tick_fail', String(n));
  if (n >= 3 && isLive(at)) {
    const msg = String(err && err.message || err).slice(0, 160);
    await alertOnce(env, 'watchdog|' + parts(at).day, { title: 'Je tracker meet niet meer', body: 'Al ' + n + ' metingen op rij mislukt: ' + msg + (/401|403|sleutel/i.test(msg) ? ' Controleer je Trading 212-sleutel bij Koppelingen.' : ''), url: '#status', tag: 'watchdog', urgent: true }, at);
  }
}
async function tickOk(env) { if ((await getKv(env, 'tick_fail')) !== '0') await setKv(env, 'tick_fail', '0'); await tickHist(env, true); }
// Per dag: gelukte en mislukte metingen (30 dagen), voor de grafiek op de statuspagina
async function tickHist(env, ok) {
  try {
    const day = parts(new Date()).day;
    let h = {};
    try { h = JSON.parse((await getKv(env, 'tick_hist')) || '{}'); } catch (e) { h = {}; }
    const d = h[day] || [0, 0];
    d[ok ? 0 : 1]++;
    h[day] = d;
    Object.keys(h).sort().slice(0, -30).forEach((k) => { delete h[k]; });
    await setKv(env, 'tick_hist', JSON.stringify(h));
  } catch (e) { /* niet erg */ }
}

// =====================================================================
// ---------- Foutmeldingen van de website (voor de statuspagina) ----------
async function logSiteError(env, b) {
  const clip = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
  const e = { t: isoLocal(Date.now()), msg: clip(b && b.msg, 300), src: clip(b && b.src, 120), line: Number(b && b.line) || 0, ver: clip(b && b.ver, 12), page: clip(b && b.page, 30), n: 1 };
  if (!e.msg) return 0;
  let list = [];
  try { list = JSON.parse((await getKv(env, 'site_errors')) || '[]'); } catch (x) { list = []; }
  const same = list.find((x) => x.msg === e.msg && x.src === e.src);
  if (same) { same.n = (same.n || 1) + 1; same.t = e.t; same.ver = e.ver; } else list.push(e);
  list = list.sort((a, c) => a.t.localeCompare(c.t)).slice(-30);
  await setKv(env, 'site_errors', JSON.stringify(list));
  return list.length;
}

// ---------- Reservekopie naar Cloudflare R2 (optioneel, elke dag) (idee 150) ----------
// Zet in wrangler.toml een R2-binding met de naam BACKUP (zie worker/README.md). Zonder binding gebeurt er niets:
// de rest van de Worker merkt er niets van. Bewaartermijn: 7 dagkopieën en 4 weekkopieën (zondag).
const R2_KEEP_DAILY = 7, R2_KEEP_WEEKLY = 4;
const R2_KEY_RE = /^(dag|week)\/\d{4}-\d{2}-\d{2}\.json$/;
async function r2Dump(env) {
  const out = await backupPart(env, null, 0);
  out.data = {};
  for (const t of Object.keys(BACKUP_TABLES)) {
    out.data[t] = [];
    for (let off = 0; off < 200000; off += BACKUP_PAGE) {
      const part = await backupPart(env, t, off);
      out.data[t].push(...part.rows);
      if (part.rows.length < BACKUP_PAGE) break;
    }
  }
  return out;
}
async function r2Backup(env, at, force) {
  if (!env.BACKUP) return null;
  const day = parts(at).day;
  // Eén kopie per dag; dezelfde dag nog eens overschrijft dezelfde sleutel (idee 155)
  if (!force && (await getKv(env, 'r2_last')) === day) return null;
  const body = JSON.stringify(await r2Dump(env));
  const meta = { httpMetadata: { contentType: 'application/json' } };
  await env.BACKUP.put('dag/' + day + '.json', body, meta);
  if (parts(at).weekday === 7) await env.BACKUP.put('week/' + day + '.json', body, meta);
  await r2Prune(env);
  await setKv(env, 'r2_last', day);
  return day;
}
// Te veel kopieën weghalen; 'backup-' is de oude naamgeving (wekelijks), die wordt opgeruimd
async function r2Prune(env) {
  for (const [prefix, keep] of [['dag/', R2_KEEP_DAILY], ['week/', R2_KEEP_WEEKLY], ['backup-', 0]]) {
    const listed = await env.BACKUP.list({ prefix });
    const keys = ((listed && listed.objects) || []).map((o) => o.key).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - keep))) await env.BACKUP.delete(k);
  }
}
async function r2Info(env) {
  if (!env.BACKUP) return { on: false, copies: [], keep: { daily: R2_KEEP_DAILY, weekly: R2_KEEP_WEEKLY } };
  const copies = [];
  for (const prefix of ['dag/', 'week/']) {
    const listed = await env.BACKUP.list({ prefix });
    ((listed && listed.objects) || []).forEach((o) => copies.push({ key: o.key, kind: prefix === 'dag/' ? 'dag' : 'week', bytes: o.size || null, at: o.uploaded ? new Date(o.uploaded).toISOString() : null }));
  }
  copies.sort((a, b) => b.key.localeCompare(a.key));
  return { on: true, copies, keep: { daily: R2_KEEP_DAILY, weekly: R2_KEEP_WEEKLY }, last: await getKv(env, 'r2_last') };
}
// Voorbeeld vóór terugzetten: wat zit erin en wat verandert er tegenover wat er nu in de database staat.
// Deze functie zet niets terug; terugzetten gaat via /api/restore met de regels uit de kopie.
async function r2Preview(env, key) {
  if (!env.BACKUP) throw new Error('Er is geen R2-bucket gekoppeld (binding BACKUP).');
  if (!R2_KEY_RE.test(String(key || ''))) throw new Error('Onbekende reservekopie.');
  const obj = await env.BACKUP.get(key);
  if (!obj) throw new Error('Deze reservekopie staat er niet (meer).');
  const txt = await obj.text();
  let j = null;
  try { j = JSON.parse(txt); } catch (e) { throw new Error('Deze reservekopie is onleesbaar.'); }
  const data = (j && j.data) || {};
  const nowCounts = (await backupPart(env, null, 0)).tables || {};
  const tables = Object.keys(BACKUP_TABLES).map((t) => {
    const n = Array.isArray(data[t]) ? data[t].length : 0;
    return { table: t, inBackup: n, inDatabase: Number(nowCounts[t] || 0), diff: n - Number(nowCounts[t] || 0) };
  });
  const wk = Array.isArray(data.weeks) ? data.weeks.map((r) => String(r[0])).sort() : [];
  return { preview: { key, created: (j && j.created) || null, bytes: txt.length, tables, weeksFrom: wk[0] || null, weeksTo: wk[wk.length - 1] || null } };
}

// =====================================================================
// ---------- Bronnen: budgetten, databasegrootte, sleuteltests en de bronnenpagina ----------

// ---------- Budget per bron (idee 152) ----------
// 'own' is wat de Worker zelf per dag aanhoudt (lager dan de grens van de bron, als buffer).
// Cloudflare zelf (per UTC-dag); de grenzen staan per plan in CF_PLANS en de Worker telt mee via countingDb en fetch
const CF_BUDGETS = {
  d1_read: { name: 'Database (D1): gelezen rijen', note: 'Daarboven weigert de database tot middernacht UTC; de site toont dan de laatst bewaarde stand.' },
  d1_write: { name: 'Database (D1): geschreven rijen', note: 'Daarboven worden metingen pas na middernacht UTC weer bewaard.' },
  worker_req: { name: 'Worker: verzoeken van de site', note: 'Verzoeken van je apparaten; de metingen om de 10 minuten tellen hier niet mee.' },
};
const CF_PAID_NOTE = 'Dit is een eigen grens van de tracker, ruim onder wat maandelijks in het betaalde plan zit. Cloudflare weigert hier niets, maar boven het inbegrepen verbruik betaal je extra.';
// Een functie: de getallen komen uit andere modules en bestaan pas na het laden
const srcBudgets = () => ({
  fmp: { name: 'Financial Modeling Prep', limit: 250, per: 'dag', own: FMP_DAY_BUDGET },
  alphavantage: { name: 'Alpha Vantage', limit: 25, per: 'dag', own: AV_DAY_BUDGET },
  twelvedata: { name: 'Twelve Data', limit: 800, per: 'dag' },
  tiingo: { name: 'Tiingo', limit: 1000, per: 'dag', own: TIINGO_DAY_BUDGET },
  marketaux: { name: 'Marketaux', limit: 100, per: 'dag', own: MX_DAY_BUDGET },
  polygon: { name: 'Polygon (Massive)', limit: 5, per: 'minuut' },
  finnhub: { name: 'Finnhub', limit: 60, per: 'minuut' },
  fred: { name: 'FRED', limit: 120, per: 'minuut' },
  sec: { name: 'SEC EDGAR', limit: 10, per: 'seconde' },
  openfigi: { name: 'OpenFIGI', limit: 25, per: 'minuut' },
  gdelt: { name: 'GDELT', limit: 12, per: 'minuut' },
});
async function budgetInfo(env) {
  const day = parts(new Date()).day;
  let usage = {}, fmpC = null, avC = null;
  try { usage = JSON.parse((await getKv(env, 'api_calls')) || '{}'); } catch (e) { usage = {}; }
  try { fmpC = JSON.parse((await getKv(env, 'fmp_calls')) || 'null'); } catch (e) { fmpC = null; }
  try { avC = JSON.parse((await getKv(env, 'av_calls')) || 'null'); } catch (e) { avC = null; }
  const own = {};
  for (const [src, key] of [['tiingo', 'tiingo_calls'], ['marketaux', 'mx_calls']]) {
    try { own[src] = JSON.parse((await getKv(env, key)) || 'null'); } catch (e) { own[src] = null; }
  }
  const today = usage[day] || {};
  let cf = {};
  try { cf = JSON.parse((await getKv(env, 'cf_usage')) || '{}'); } catch (e) { cf = {}; }
  const cfDay = new Date().toISOString().slice(0, 10);
  const cfNow = cf.day === cfDay ? cf : {};
  const plan = await cfPlan(env), L = await cfLimits(env);
  const cloud = Object.entries(CF_BUDGETS).map(([src, b]) => {
    const used = Number(cfNow[src] || 0);
    return { src, name: b.name, used, limit: L[src], per: 'dag', utc: true, cloudflare: true, pct: Math.min(1, used / L[src]), note: plan === 'betaald' ? CF_PAID_NOTE : b.note };
  });
  return { day, cfDay, cloudflare: cloud, plan, saveMode: cfShare(cfNow, L) >= D1_SAVE_AT, trend: cfTrend(cf, L), sources: Object.entries(srcBudgets()).map(([src, b]) => {
    let used = Number(today[src] || 0);
    // De eigen teller is de waarheid voor de dagbudgetten: die telt ook verzoeken van vóór vandaag mee als de dag gelijk is
    if (src === 'fmp' && fmpC && fmpC.day === day) used = Math.max(used, Number(fmpC.n) || 0);
    if (src === 'alphavantage' && avC && avC.day === day) used = Math.max(used, Number(avC.n) || 0);
    if (own[src] && own[src].day === day) used = Math.max(used, Number(own[src].n) || 0);
    const cap = b.own || b.limit;
    return { src, name: b.name, used, limit: b.limit, per: b.per, own: b.own || null, pct: b.per === 'dag' ? Math.min(1, used / cap) : null };
  }) };
}

// ---------- Databasegrootte in de gaten houden (idee 151) ----------
// D1 geeft geen grootte terug, dus de Worker schat: aantal regels maal een gemiddelde regel, plus de
// werkelijke lengte van de kv- en nieuwsregels. Bij meer dan 70% ruimt hij het nieuwsarchief op, bij 85%
// komt er een melding. De grens is die van het gratis plan (500 MB per database).
const DB_LIMIT_BYTES = 500e6;
const DB_CLEAN_AT = 0.7, DB_WARN_AT = 0.85;
const NEWS_MAX_ROWS = 40000;
const ROW_BYTES = { intraday: 70, hours: 110, days: 130, weeks: 70, positions: 70, orders: 150 };
async function dbWatch(env, clean, fresh) {
  if (!clean && !fresh) {
    try {
      const c = JSON.parse((await getKv(env, 'db_watch')) || 'null');
      if (c && c.tables && Date.now() - Date.parse(c.checkedAt || 0) < 26 * 3600e3) return c;
    } catch (e) { /* opnieuw tellen */ }
  }
  const one = async (sql) => { try { const r = await env.DB.prepare(sql).first(); return r ? Number(r.n) || 0 : 0; } catch (e) { return 0; } };
  const tables = {};
  let bytes = 0;
  for (const [t, b] of Object.entries(ROW_BYTES)) {
    const n = await one('SELECT COUNT(*) AS n FROM ' + t);
    tables[t] = { rows: n, bytes: n * b };
    bytes += n * b;
  }
  const kvBytes = await one('SELECT SUM(LENGTH(key) + LENGTH(value)) AS n FROM kv');
  tables.kv = { rows: await one('SELECT COUNT(*) AS n FROM kv'), bytes: kvBytes };
  bytes += kvBytes;
  const newsRows = await one('SELECT COUNT(*) AS n FROM news_hist');
  const newsBytes = await one("SELECT SUM(LENGTH(tk) + LENGTH(headline) + LENGTH(IFNULL(source, '')) + LENGTH(url) + LENGTH(IFNULL(summary, '')) + 24) AS n FROM news_hist");
  tables.news_hist = { rows: newsRows, bytes: newsBytes };
  bytes += newsBytes;
  const out = { checked: isoLocal(Date.now()), bytes, limit: DB_LIMIT_BYTES, pct: bytes / DB_LIMIT_BYTES, tables, newsKeep: NEWS_MAX_ROWS };
  if (!clean) return out;
  // Opruimen: eerst oud nieuws, dan het nieuwsarchief terug naar het maximum aantal regels
  const removed = [];
  const run = async (sql, arg, what) => {
    try { const r = await env.DB.prepare(sql).bind(arg).run(); const n = r.meta && r.meta.changes; if (n) removed.push(n + ' ' + what); } catch (e) { /* tabel bestaat (nog) niet */ }
  };
  await run('DELETE FROM news_hist WHERE t < ?', Date.now() - NEWS_KEEP_DAYS * 864e5, 'oude nieuwsregels');
  if (newsRows > NEWS_MAX_ROWS || out.pct > DB_CLEAN_AT) {
    await run('DELETE FROM news_hist WHERE t < (SELECT t FROM news_hist ORDER BY t DESC LIMIT 1 OFFSET ?)', NEWS_MAX_ROWS, 'nieuwsregels boven het maximum');
  }
  out.cleaned = removed.join(', ') || null;
  if (removed.length) {
    const after = await dbWatch(env, false, true);
    out.bytes = after.bytes; out.pct = after.pct; out.tables = after.tables;
  }
  if (out.pct > DB_WARN_AT && (await pushSubs(env)).length) {
    await alertOnce(env, 'db|' + parts(new Date()).day.slice(0, 7), { title: 'Database raakt vol',
      body: 'De database van je tracker is naar schatting ' + Math.round(out.pct * 100) + '% van 500 MB. Op de bronnenpagina staat waar de ruimte zit.', url: '#status', tag: 'db' });
  }
  out.checkedAt = new Date().toISOString();
  await setKv(env, 'db_watch', JSON.stringify(Object.assign({ at: out.checked }, out)));
  return out;
}

// ---------- Sleutel testen zonder hem op te slaan (idee 62) ----------
// De site stuurt de ingevulde sleutel (of niets, dan test de Worker de sleutel die er al staat). De Worker doet
// één klein verzoek en geeft alleen een uitslag terug: de sleutel wordt niet bewaard en niet teruggestuurd.
const KEY_TESTABLE = ['T212_KEY', 'T212_SECRET', 'FMP_KEY', 'FINNHUB_KEY', 'ALPHAVANTAGE_KEY', 'TWELVEDATA_KEY', 'TIINGO_KEY', 'POLYGON_KEY', 'MARKETAUX_KEY', 'OPENFIGI_KEY', 'FRED_KEY', 'SEC_CONTACT', 'RESEND_KEY'];
async function testKey(env, name, value) {
  if (!KEY_TESTABLE.includes(name)) throw new Error('Deze sleutel kan de Worker niet testen.');
  const given = typeof value === 'string' ? value.trim() : '';
  if (given.length > 300) throw new Error('Deze waarde is te lang.');
  const e = Object.create(env);
  if (given) e[name] = given;
  const key = String(e[name] || '');
  if (!key) return { state: 'leeg', message: 'Er is nog geen waarde ingevuld of opgeslagen.' };
  // Nooit de sleutel zelf in de uitslag
  const hide = (t) => String(t || '').split(key).join('…').slice(0, 200);
  const nope = (status) => (status === 401 || status === 403 ? { state: 'fout', message: 'De bron weigert deze sleutel (' + status + ').' }
    : status === 429 ? { state: 'limiet', message: 'De sleutel werkt, maar de bron zit aan zijn limiet (429).' }
      : { state: 'onbekend', message: 'De bron gaf ' + status + '; dat zegt niets over de sleutel. Probeer het later nog eens.' });
  try {
    if (name === 'T212_KEY' || name === 'T212_SECRET') {
      if (!e.T212_KEY || !e.T212_SECRET) return { state: 'leeg', message: 'Vul eerst beide in: de sleutel én het secret.' };
      const res = await fetch((e.T212_BASE || 'https://live.trading212.com') + '/api/v0/equity/account/summary', { headers: { Authorization: 'Basic ' + btoa(e.T212_KEY + ':' + e.T212_SECRET) } });
      if (res.status === 200) { const j = await res.json().catch(() => null); return { state: 'ok', message: 'Werkt' + (j && j.currency ? ' (rekening in ' + j.currency + ')' : '') + '.' }; }
      if (res.status === 401) return { state: 'fout', message: 'Trading 212 weigert deze combinatie (401). Controleer sleutel en secret.' };
      if (res.status === 403) return { state: 'fout', message: 'De sleutel mist het leesrecht voor je rekening (403).' };
      return nope(res.status);
    }
    if (name === 'FMP_KEY') {
      const res = await fetch(FMP_BASE + '/profile?symbol=AAPL&apikey=' + encodeURIComponent(key));
      if (res.status === 200) {
        const j = await res.json().catch(() => null);
        if (Array.isArray(j) && j.length) return { state: 'ok', message: 'Werkt (proefvraag voor Apple gaf een profiel terug).' };
        const msg = j && (j['Error Message'] || j.message);
        if (msg && /limit/i.test(String(msg))) return { state: 'limiet', message: 'De sleutel werkt, maar het dagbudget is op.' };
        return { state: 'fout', message: 'FMP gaf geen gegevens terug: ' + hide(msg || 'onbekende reden') };
      }
      return nope(res.status);
    }
    if (name === 'FINNHUB_KEY') {
      const r = await getJson(FINNHUB_BASE + '/quote?symbol=AAPL&token=' + encodeURIComponent(key));
      if (r.ok && r.body && Number(r.body.c) > 0) return { state: 'ok', message: 'Werkt (koers van Apple ontvangen).' };
      if (r.ok) return { state: 'fout', message: 'Finnhub antwoordde wel, maar zonder koers. Controleer de sleutel.' };
      return nope(r.status);
    }
    if (name === 'ALPHAVANTAGE_KEY') {
      const r = await getJson(AV_BASE + '?function=GLOBAL_QUOTE&symbol=AAPL&apikey=' + encodeURIComponent(key));
      const b = (r.ok && r.body) || {};
      const msg = b.Information || b.Note || b['Error Message'];
      if (b['Global Quote'] && Object.keys(b['Global Quote']).length) return { state: 'ok', message: 'Werkt (koers van Apple ontvangen).' };
      if (msg && /rate limit|requests per/i.test(String(msg))) return { state: 'limiet', message: 'De sleutel werkt, maar het budget van vandaag (25 verzoeken) is op.' };
      if (msg) return { state: 'fout', message: 'Alpha Vantage zegt: ' + hide(msg) };
      return r.ok ? { state: 'onbekend', message: 'Alpha Vantage gaf een leeg antwoord.' } : nope(r.status);
    }
    if (name === 'TWELVEDATA_KEY') {
      const r = await getJson('https://api.twelvedata.com/quote?symbol=AAPL&apikey=' + encodeURIComponent(key));
      const b = (r.ok && r.body) || {};
      if (b.close != null || b.symbol) return { state: 'ok', message: 'Werkt (koers van Apple ontvangen).' };
      if (Number(b.code) === 429) return { state: 'limiet', message: 'De sleutel werkt, maar de limiet is bereikt.' };
      if (b.message) return { state: 'fout', message: 'Twelve Data zegt: ' + hide(b.message) };
      return nope(r.status);
    }
    if (name === 'TIINGO_KEY') {
      const r = await getJson(TIINGO_BASE + '/tiingo/daily/aapl', { Authorization: 'Token ' + key, Accept: 'application/json' });
      if (r.ok && r.body && r.body.ticker) return { state: 'ok', message: 'Werkt (gegevens van Apple ontvangen).' };
      const d = String((r.body && r.body.detail) || '');
      if (r.status === 429 || /limit|exceeded/i.test(d)) return { state: 'limiet', message: 'De sleutel werkt, maar de limiet (50 per uur, 1000 per dag) is bereikt.' };
      if (/token|auth|not found/i.test(d) && r.ok) return { state: 'fout', message: 'Tiingo zegt: ' + hide(d) };
      return nope(r.status);
    }
    if (name === 'POLYGON_KEY') {
      const r = await getJson(POLYGON_BASE + '/v2/aggs/ticker/AAPL/prev', { Authorization: 'Bearer ' + key, Accept: 'application/json' });
      if (r.ok && r.body && (Array.isArray(r.body.results) || r.body.status === 'OK' || r.body.status === 'DELAYED')) return { state: 'ok', message: 'Werkt (slotkoers van Apple ontvangen).' };
      if (r.status === 429) return { state: 'limiet', message: 'De sleutel werkt, maar de limiet (5 verzoeken per minuut) is even bereikt.' };
      return nope(r.status);
    }
    if (name === 'OPENFIGI_KEY') {
      const r = await figiMap(key, [{ idType: 'ID_ISIN', idValue: 'US0378331005' }]);
      if (r.ok && Array.isArray(r.body) && r.body[0] && Array.isArray(r.body[0].data)) return { state: 'ok', message: 'Werkt (ISIN van Apple gevonden).' };
      return nope(r.status);
    }
    if (name === 'MARKETAUX_KEY') {
      const r = await getJson(MARKETAUX_BASE + '/news/all?symbols=AAPL&filter_entities=true&language=en&limit=1&api_token=' + encodeURIComponent(key));
      if (r.ok && r.body && Array.isArray(r.body.data)) return { state: 'ok', message: 'Werkt (nieuws over Apple ontvangen).' };
      if (r.status === 402) return { state: 'limiet', message: 'De sleutel werkt, maar het dagbudget (100 verzoeken) is op.' };
      if (r.status === 429) return { state: 'limiet', message: 'De sleutel werkt, maar er waren net te veel verzoeken; probeer het zo nog eens.' };
      return nope(r.status);
    }
    if (name === 'FRED_KEY') {
      const r = await getJson('https://api.stlouisfed.org/fred/series?series_id=SP500&file_type=json&api_key=' + encodeURIComponent(key));
      if (r.ok && r.body && r.body.seriess) return { state: 'ok', message: 'Werkt (reeks S&P 500 gevonden).' };
      if (r.status === 400) return { state: 'fout', message: 'FRED weigert deze sleutel (400). Een FRED-sleutel is 32 tekens.' };
      return nope(r.status);
    }
    if (name === 'SEC_CONTACT') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key)) return { state: 'fout', message: 'Dit is geen e-mailadres; de SEC vraagt een contactadres.' };
      const res = await fetch('https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/us-gaap/Revenues.json', { headers: { 'User-Agent': 'investment-tracker (' + key + ')', Accept: 'application/json' } });
      if (res.status === 200) return { state: 'ok', message: 'Werkt (de SEC antwoordt met dit contactadres).' };
      if (res.status === 403) return { state: 'fout', message: 'De SEC weigert het verzoek (403). Vul een echt e-mailadres in.' };
      if (res.status === 404) return { state: 'ok', message: 'De SEC antwoordt met dit contactadres (de proefvraag bestaat niet meer, dat is hier geen probleem).' };
      return nope(res.status);
    }
    if (name === 'RESEND_KEY') {
      const r = await getJson('https://api.resend.com/domains', { Authorization: 'Bearer ' + key });
      if (r.ok) return { state: 'ok', message: 'Werkt (Resend accepteert de sleutel).' };
      return nope(r.status);
    }
  } catch (err) {
    return { state: 'onbekend', message: 'De proefvraag lukte niet: ' + hide(err && err.message || err) };
  }
  return { state: 'onbekend', message: 'Geen proef beschikbaar.' };
}

// ---------- Alles voor de bronnenpagina (ideeën 61, 145, 147, 148, 149, 150, 151, 152) ----------
async function healthInfo(env) {
  let rejects = [], actions = [], map = {};
  try { rejects = JSON.parse((await getKv(env, 'data_rejects')) || '[]'); } catch (e) { rejects = []; }
  try { actions = JSON.parse((await getKv(env, 'corp_actions')) || '[]'); } catch (e) { actions = []; }
  try { map = JSON.parse((await getKv(env, 'ticker_map')) || '{}'); } catch (e) { map = {}; }
  return {
    now: isoLocal(Date.now()), day: parts(new Date()).day, tradingDay: tradingDay(Date.now()), usDay: usTradingDay(Date.now()),
    sources: await srcState(env), hist: await srcHistState(env), errors: JSON.parse((await getKv(env, 'ext_errors')) || '{}'),
    budgets: await budgetInfo(env), db: await dbWatch(env, false), rejects: rejects.slice(-20).reverse(), actions: actions.slice(-10).reverse(), tickerMap: map,
    r2: await r2Info(env), backoff: SRC_BACKOFF_MIN, keys: Object.fromEntries(KEY_TESTABLE.map((k) => [k, !!env[k]])),
  };
}

export {
  BACKUP_TABLES, SERIES_KEYS, backupPart, budgetInfo, dbWatch, healthInfo, importCsv, logSiteError, mergeCsvDividends, r2Backup, r2Info,
  r2Preview, restorePart, seriesDelta, statusInfo, testKey, tickFailed, tickOk,
};
