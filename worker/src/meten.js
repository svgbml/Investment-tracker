// Investeringstracker – metingen elke 10 minuten, samenvatten, opruimen en de weekmeting.
import { alertBreakEven, alertHoldings, checkPriceAlerts, depositReminder } from './alarmen.js';
import { buildData, invalidateOrders, invalidateRecent, invalidateSeries } from './gegevens.js';
import {
  HOUR_MS, KEEP_INTRADAY_MS, SAVE_BUILD_MS, SYMBOL_MAP, TOTAL, TZ, dayOf, fetch, getKv, hourStart, isLive, isoLocal,
  noteExtError, parts, saveMode, setKv } from './kern.js';
import { bumpMarket, numOrNull } from './markt.js';
import { alertDrift, alertMoves, alertOnce, alertRules, flushAlerts, pushSubs, weeklyMail } from './meldingen.js';
import { saveDataCache } from './toegang.js';

// ---------- Trading 212 API ----------

async function t212(env, path) {
  if (!env.T212_KEY || !env.T212_SECRET) throw new Error('De Trading 212-sleutel is nog niet ingesteld. Vul hem in op de website bij Instellingen > Koppelingen.');
  const url = path.startsWith('http') ? path : (env.T212_BASE || 'https://live.trading212.com') + path;
  const auth = 'Basic ' + btoa(env.T212_KEY + ':' + env.T212_SECRET);
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { headers: { Authorization: auth } });
    if (res.status === 200) return res.json();
    if (res.status === 429) {
      const reset = Number(res.headers.get('x-ratelimit-reset') || 0) * 1000;
      await sleep(Math.min(Math.max(reset - Date.now(), 3000), 60000));
      continue;
    }
    if (res.status === 401) throw new Error('Trading 212-sleutel ongeldig (401).');
    if (res.status === 403) throw new Error('Trading 212-sleutel mist een recht (403) voor ' + path.split('?')[0] + '.');
    throw new Error('Trading 212 gaf ' + res.status + ' voor ' + path.split('?')[0]);
  }
  throw new Error('Rate limit bleef geraakt voor ' + path.split('?')[0]);
}

async function t212All(env, firstPath) {
  const out = [];
  let path = firstPath, pages = 0;
  while (path) {
    if (pages > 0) await sleep(3100); // geschiedenis: 20 verzoeken per minuut
    const res = await t212(env, path);
    (res.items || []).forEach((x) => out.push(x));
    path = res.nextPagePath || null;
    if (++pages > 100) break;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (x) => (typeof x === 'number' ? x : Number(x || 0));
const r2 = (x) => Math.round(x * 100) / 100;

// "AAPL_US_EQ" -> "AAPL", "VUAGl_EQ" -> "VUAG"
function shortTicker(t) {
  const base = String(t).split('_')[0];
  return base.replace(/[a-z]+$/, '') || base;
}

// ---------- Elke 10 minuten ----------

async function tick(env, now, force) {
  const msgs = [];
  if (!env.T212_KEY || !env.T212_SECRET) {
    if (force) throw new Error('De Trading 212-sleutel is nog niet ingesteld. Vul hem in op de website bij Instellingen > Koppelingen.');
    return '';
  }
  if (force || isLive(now)) {
    const positions = await t212(env, '/api/v0/equity/positions');
    const ts = Math.floor(now.getTime() / 60000) * 60000;
    let prevExtra = {};
    try { prevExtra = JSON.parse((await getKv(env, 'pos_extra')) || '{}'); } catch (e) { prevExtra = {}; }
    // Splitsingen en nieuwe tickers (idee 149): eerst de geschiedenis bijwerken, daarna de controle
    let acts = { splits: [], renames: [] };
    try { acts = await corporateActions(env, positions, prevExtra); } catch (e) { console.error('splitsing', e); }
    if (acts.renames.length) prevExtra = renamedExtra(prevExtra, acts.renames);
    if (acts.splits.length) prevExtra = splitExtra(prevExtra, acts.splits);
    const actText = actionsText(acts);
    if (actText) msgs.push(actText);
    const measured = positions.map((p) => ({
      ticker: shortTicker(p.instrument.ticker), name: p.instrument.name,
      value: r2(num(p.walletImpact.currentValue)), unrealized: r2(num(p.walletImpact.unrealizedProfitLoss)),
      price: num(p.currentPrice), qty: num(p.quantity),
    }));
    // Onmogelijke waarden weigeren en vastleggen (idee 148)
    const chk = checkPositions(measured, prevExtra, ts);
    if (chk.bad.length) { await logRejects(env, chk.bad); msgs.push(chk.bad.length + ' afwijkende waarde(n) tegengehouden.'); }
    const rows = chk.rows;
    if (!rows.length && positions.length) {
      msgs.push('Geen bruikbare koersen ontvangen; deze meting is overgeslagen.');
      // De twijfel over een koerssprong wel bewaren, anders komt een account met één positie hier nooit uit
      await setKv(env, 'pos_extra', JSON.stringify(keepRejected(Object.assign({}, prevExtra), prevExtra, chk.bad)));
    } else {
      const total = rows.reduce((s, r) => s + r.value, 0);
      const totalUnreal = rows.reduce((s, r) => s + r.unrealized, 0);
      // Geen dubbele metingen (idee 45): een positie die sinds de vorige meting niet veranderde, krijgt geen nieuwe regel.
      // De totaalregel komt er altijd, en alle posities bij de eerste meting van elk uur en als er een positie bij komt
      // of verdwijnt. Zo heeft elk uur per positie minstens één regel (uur- en dagregels hoeven niets door te zetten) en
      // staat elke positie in het uur van de laatste meting (lastRows). De totaalregel bewaart in price het aantal
      // posities, zodat todayState een volledige meting herkent; die kolom wordt verder nergens gebruikt.
      let measLast = null;
      try { measLast = JSON.parse((await getKv(env, 'meas_last')) || 'null'); } catch (e) { measLast = null; }
      const hr = hourStart(ts), sig = (r) => [r.value, r.unrealized, r.price, r.qty].join('|');
      const sNext = Object.fromEntries(rows.map((r) => [r.ticker, sig(r)]));
      const sameSet = !!(measLast && measLast.h === hr && measLast.s && Object.keys(measLast.s).length === rows.length && rows.every((r) => r.ticker in measLast.s));
      const toWrite = sameSet ? rows.filter((r) => measLast.s[r.ticker] !== sNext[r.ticker]) : rows.slice();
      const nPos = rows.length;
      rows.push({ ticker: TOTAL, name: 'Totaal beleggingen', value: r2(total), unrealized: r2(totalUnreal), price: null, qty: null });
      const stmt = env.DB.prepare('INSERT OR REPLACE INTO intraday (ts, ticker, name, value, unrealized, price, qty) VALUES (?,?,?,?,?,?,?)');
      await env.DB.batch(toWrite.map((r) => stmt.bind(ts, r.ticker, r.name, r.value, r.unrealized, r.price, r.qty))
        .concat([stmt.bind(ts, TOTAL, 'Totaal beleggingen', r2(total), r2(totalUnreal), nPos, null)]));
      // Iets gekocht of verkocht: de orders bij deze ronde ophalen, anders telt de aankoop de hele dag als winst
      const aantal = (s) => JSON.stringify(Object.entries(s || {}).map(([k, v]) => [k, v.split('|')[3]]).sort());
      if (measLast && aantal(measLast.s) !== aantal(sNext)) await setKv(env, 'orders_synced', '');
      if (!sameSet || toWrite.length) await setKv(env, 'meas_last', JSON.stringify({ h: hr, s: sNext }));
      // Een geweigerde positie houdt zijn vorige gegevens, zodat een foute koers geen nieuwe maatstaf wordt
      const extra = posExtra(positions);
      keepRejected(extra, prevExtra, chk.bad);
      await setKv(env, 'pos_extra', JSON.stringify(extra));
      msgs.push(`${rows.length - 1} posities gemeten (totaal €${total.toFixed(2)}).`);
      // Vóór het saldo: de daling van de portefeuille rekent met de stortingen
      try { await checkDeposits(env); } catch (e) { console.error('stortingen', e); }
      // Vrij saldo bij elke meting (anders alleen in de weeksnapshot, en dan klopt de accountwaarde niet na een aankoop)
      try {
        const sum = await t212(env, '/api/v0/equity/account/summary');
        const cs = cashOf(sum, positions.reduce((t, x) => t + num(x.walletImpact && x.walletImpact.currentValue), 0)), cash = cs.cash;
        // Geld dat stilstaat (idee 6): sinds wanneer staat er minstens CASH_IDLE_MIN vrij, en wat was de laagste stand
        // sindsdien (dat bedrag stond de hele tijd stil). Gaat mee in dezelfde kv-regel, dus geen extra schrijfactie.
        const prevCash = await cashNowOf(env), c = r2(cash);
        const was = prevCash && prevCash.idle && prevCash.idle.since ? prevCash.idle : null;
        const idle = c >= CASH_IDLE_MIN ? (was ? { since: was.since, low: Math.min(Number(was.low) || c, c) } : { since: isoLocal(ts), low: c }) : null;
        const hist = cashHistNext(prevCash, ts, c);
        // Daling van de hele portefeuille (idee 5): de stand gaat mee in dezelfde kv-regel
        let dd = null;
        try {
          let deps = [];
          try { deps = JSON.parse((await getKv(env, 'deposits')) || '[]'); } catch (e) { deps = []; }
          const st = ddNext(prevCash && prevCash.dd, r2(total) + c, Array.isArray(deps) ? deps : [], ts);
          dd = st.dd;
          const m = await alertDrawdown(env, st, now);
          if (m) msgs.push(m);
        } catch (e) { console.error('daling', e); }
        await setKv(env, 'cash_now', JSON.stringify(Object.assign({ cash: c, at: isoLocal(ts), parts: cs.parts }, cs.t212 != null ? { t212: cs.t212 } : {}, idle ? { idle } : {}, { hist }, dd ? { dd } : {})));
      } catch (e) { console.error('saldo', e); }
      try { const m = await alertMoves(env, rows, now); if (m) msgs.push(m); } catch (e) { console.error('meldingen', e); }
      try { const m = await checkPriceAlerts(env, rows, now); if (m) msgs.push(m); } catch (e) { console.error('koersalarm', e); }
      try { const m = await alertBreakEven(env, rows, now); if (m) msgs.push(m); } catch (e) { console.error('break-even', e); }
      try { const m = await alertHoldings(env, rows, now); if (m) msgs.push(m); } catch (e) { console.error('posities', e); }
      try { const m = await depositReminder(env, now); if (m) msgs.push(m); } catch (e) { console.error('inleg', e); }
    }
  }

  const p = parts(now);
  // Peildatum 1 januari (vermogen voor de belastingaangifte): één keer op nieuwjaarsdag
  if (p.day.endsWith('-01-01')) {
    const year = p.day.slice(0, 4);
    if (!(await getKv(env, 'peil_' + year))) msgs.push(await takePeildatum(env, year));
  }
  try { const m = await flushAlerts(env, now); if (m) msgs.push(m); } catch (e) { console.error('wachtrij', e); }

  const lastHk = await getKv(env, 'hk_hour');
  const curHour = String(hourStart(now.getTime()));
  if (force || lastHk !== curHour) {
    msgs.push(await housekeeping(env, now));
    await setKv(env, 'hk_hour', curHour);
  }

  if (p.weekday === 6 && p.hour === 9) {
    const last = await getKv(env, 'last_week_snapshot');
    if (last !== p.day) {
      msgs.push(await weeklySnapshot(env, now, false));
      try { msgs.push(await alertDrift(env, p.day)); } catch (e) { console.error('meldingen', e); }
      try { msgs.push(await weeklyMail(env, false)); } catch (e) { console.error('weekmail', e); }
    }
  }
  const text = msgs.filter(Boolean).join(' ');
  if (text && (await buildAllowed(env, now))) await saveDataCache(env, await buildData(env));
  return text;
}
// Mag het overzicht nu opnieuw worden opgebouwd? Altijd, behalve in de spaarstand: dan hoogstens eens per half uur.
async function buildAllowed(env, now) {
  if (!(await saveMode(env))) return true;
  let at = 0;
  try { at = Number(JSON.parse((await getKv(env, 'data_etags')) || '{}').at) || 0; } catch (e) { at = 0; }
  return (now ? new Date(now).getTime() : Date.now()) - at >= SAVE_BUILD_MS;
}

// Extra per positie: gemiddelde aankoopprijs, valuta en valuta-effect (fxImpact) van Trading 212
function posExtra(positions) {
  const out = {};
  positions.forEach((p) => {
    out[shortTicker(p.instrument.ticker)] = {
      avg: numOrNull(p.averagePricePaid), price: numOrNull(p.currentPrice), qty: numOrNull(p.quantity), cur: p.instrument.currency || null,
      fx: numOrNull(p.walletImpact && p.walletImpact.fxImpact), cost: numOrNull(p.walletImpact && p.walletImpact.totalCost),
      isin: p.instrument.isin || null, since: p.createdAt || null, t212: p.instrument.ticker || null,
    };
  });
  return out;
}

// ---------- Controle op onmogelijke waarden (idee 148) ----------
// Een koers van 0, een negatief aantal of een koerssprong van meer dan 80% zonder splitsing is bijna
// altijd een fout van de bron. Zulke regels gaan niet de database in; ze komen in kv 'data_rejects'
// en op de bronnenpagina te staan. De vorige waarde blijft dan staan.
// Een echte koerssprong bestaat ook (een mislukt medicijn, een faillissement). Blijft de nieuwe koers minstens een uur
// en JUMP_MIN_N metingen lang ongeveer gelijk, dan is het geen uitschieter en telt de positie weer mee. Tot die tijd
// staat de koers waarover getwijfeld wordt bij de vorige gegevens: twijfel { p koers, since eerste keer, n aantal }.
const MAX_JUMP = 0.8;
const JUMP_SAME = 0.2, JUMP_MIN_N = 3, JUMP_MIN_MS = 3600e3;
function jumpDoubt(p, price, ts) {
  const w = p && p.twijfel;
  return w && w.p > 0 && Math.abs(price / w.p - 1) <= JUMP_SAME ? { p: w.p, since: w.since, n: w.n + 1 } : { p: price, since: ts, n: 1 };
}
function keepRejected(extra, prev, bad) {
  bad.forEach((b) => {
    if (prev[b.ticker]) extra[b.ticker] = Object.assign({}, prev[b.ticker], b.twijfel ? { twijfel: b.twijfel } : {});
    else delete extra[b.ticker];
  });
  return extra;
}
function checkPositions(rows, prev, ts = Date.now()) {
  const bad = [], ok = [];
  const note = (r, why, kept, twijfel) => bad.push({ ticker: r.ticker, name: r.name || '', why, kept: !!kept, ...(twijfel ? { twijfel } : {}) });
  rows.forEach((r) => {
    const p = prev && prev[r.ticker];
    const pp = p ? numOrNull(p.price) : null;
    if (!(r.qty >= 0) || !(r.value >= 0)) { note(r, 'aantal ' + r.qty + ' en waarde ' + r.value + ' kunnen niet'); return; }
    if (r.price > 0 && pp > 0 && Math.abs(r.price / pp - 1) > MAX_JUMP) {
      const w = jumpDoubt(p, r.price, ts);
      if (w.n >= JUMP_MIN_N && ts - w.since >= JUMP_MIN_MS) { ok.push(r); return; }
      note(r, 'koerssprong van ' + pp + ' naar ' + r.price + ' (' + Math.round((r.price / pp - 1) * 100) + '%) zonder splitsing', false, w);
      return;
    }
    // Alleen de koers ontbreekt: de waarde in euro's is er wel, die bewaren we (zonder koers)
    if (!(r.price > 0)) { note(r, 'koers ' + (r.price == null ? 'ontbreekt' : r.price) + '; alleen de waarde is bewaard', true); ok.push(Object.assign({}, r, { price: null })); return; }
    ok.push(r);
  });
  return { rows: ok, bad };
}
const REJECT_KEEP = 40;
async function logRejects(env, bad) {
  let list = [];
  try { list = JSON.parse((await getKv(env, 'data_rejects')) || '[]'); } catch (e) { list = []; }
  const at = isoLocal(Date.now());
  bad.forEach((b) => list.push({ at, ticker: b.ticker, name: String(b.name || '').slice(0, 60), why: String(b.why).slice(0, 160), kept: !!b.kept }));
  await setKv(env, 'data_rejects', JSON.stringify(list.slice(-REJECT_KEEP)));
  return list.length;
}

// ---------- Splitsingen en nieuwe tickers (idee 149) ----------
// Splitsing: het aantal stukken verandert terwijl de koers omgekeerd meebeweegt (2:1 -> twee keer zo veel
// stukken voor de halve koers). Bij een aankoop blijft de koers gelijk, dus die wordt niet als splitsing gezien.
const SPLIT_TOL = 0.2, SPLIT_MIN = 1.2;
const isSplit = (r) => Math.max(r, 1 / r) >= SPLIT_MIN - 0.001;
function splitRatio(prevQty, prevPrice, qty, price) {
  if (!(prevQty > 0 && qty > 0 && prevPrice > 0 && price > 0)) return null;
  const q = qty / prevQty, inv = prevPrice / price;
  // De kleinste gewone splitsing is 6:5, en de koers moet meebewegen; anders is het een (kleine) aan- of verkoop
  if (!isSplit(q) || Math.abs(Math.log(inv / q)) > Math.abs(Math.log(inv)) / 2) return null;
  if (Math.abs(inv / q - 1) > SPLIT_TOL) return null;
  // Op een ronde verhouding afronden (2:1, 3:1, 1:10); past die niet, dan is het geen splitsing
  const r = q >= 1 ? Math.round(q * 20) / 20 : 1 / (Math.round((1 / q) * 20) / 20);
  if (!(r > 0) || Math.abs(r / q - 1) > 0.05) return null;
  return r;
}
// Koersen in de geschiedenis door de verhouding delen en de aantallen ermee vermenigvuldigen,
// zodat grafieken doorlopen. De waarde in euro's verandert niet door een splitsing.
async function applySplit(env, ticker, ratio) {
  await invalidateSeries(env);
  await env.DB.batch([
    env.DB.prepare('UPDATE intraday SET price = price / ?, qty = qty * ? WHERE ticker = ? AND price IS NOT NULL').bind(ratio, ratio, ticker),
    env.DB.prepare('UPDATE hours SET close_price = close_price / ? WHERE ticker = ? AND close_price IS NOT NULL').bind(ratio, ticker),
    env.DB.prepare('UPDATE days SET close_price = close_price / ? WHERE ticker = ? AND close_price IS NOT NULL').bind(ratio, ticker),
    env.DB.prepare('UPDATE positions SET qty = qty * ? WHERE ticker = ?').bind(ratio, ticker),
  ]);
  await bumpMarket(env, [SYMBOL_MAP[ticker] || ticker]);
  try { await env.DB.prepare('UPDATE ext_prices SET price = price / ? WHERE symbol = ?').bind(ratio, SYMBOL_MAP[ticker] || ticker).run(); } catch (e) { /* tabel bestaat nog niet */ }
}
// Tot v119 ging een kleine bijkoop soms door voor een splitsing (1,15:1). Zo'n fout terugdraaien: alleen in de rijen die
// er toen al waren. Koersen van andere bronnen worden daarna per dag aangevuld, dus ook daar telt de dag.
async function undoSplit(env, a) {
  const utc = Date.parse(a.at + 'Z'), at = 2 * utc - Date.parse(isoLocal(utc) + 'Z'), r = a.ratio;
  await env.DB.batch([
    env.DB.prepare('UPDATE intraday SET price = price * ?, qty = qty / ? WHERE ticker = ? AND ts < ? AND price IS NOT NULL').bind(r, r, a.ticker, Math.floor(at / 6e5) * 6e5),
    env.DB.prepare('UPDATE hours SET close_price = close_price * ? WHERE ticker = ? AND hour < ? AND close_price IS NOT NULL').bind(r, a.ticker, hourStart(at)),
    env.DB.prepare('UPDATE days SET close_price = close_price * ? WHERE ticker = ? AND day < ? AND close_price IS NOT NULL').bind(r, a.ticker, a.day),
    env.DB.prepare('UPDATE positions SET qty = qty / ? WHERE ticker = ? AND date < ?').bind(r, a.ticker, a.day),
  ]);
  const sym = SYMBOL_MAP[a.ticker] || a.ticker;
  try { await env.DB.prepare('UPDATE ext_prices SET price = price * ? WHERE symbol = ? AND day < ?').bind(r, sym, a.day).run(); } catch (e) { /* tabel bestaat nog niet */ }
  await bumpMarket(env, [sym]);
}
// Naamswijziging: hetzelfde ISIN onder een nieuwe ticker, terwijl de oude ticker weg is
async function renameTicker(env, from, to) {
  await invalidateSeries(env);
  const u = (sql) => env.DB.prepare(sql).bind(to, from);
  await env.DB.batch([
    u('UPDATE OR REPLACE intraday SET ticker = ? WHERE ticker = ?'),
    u('UPDATE OR REPLACE hours SET ticker = ? WHERE ticker = ?'),
    u('UPDATE OR REPLACE days SET ticker = ? WHERE ticker = ?'),
    u('UPDATE OR REPLACE positions SET ticker = ? WHERE ticker = ?'),
  ]);
  try { await u('UPDATE OR REPLACE orders SET ticker = ? WHERE ticker = ?').run(); await invalidateOrders(env); } catch (e) { /* geen orders */ }
  try { await u('UPDATE OR REPLACE news_hist SET tk = ? WHERE tk = ?').run(); } catch (e) { /* geen nieuwsarchief */ }
  // Onderzoek, cijfers en waardering mee verhuizen
  for (const pre of ['rs_', 'fin_', 'val_']) {
    const v = await getKv(env, pre + from);
    if (v == null) continue;
    await setKv(env, pre + to, v);
    await env.DB.prepare('DELETE FROM kv WHERE key = ?').bind(pre + from).run();
  }
  let map = {};
  try { map = JSON.parse((await getKv(env, 'ticker_map')) || '{}'); } catch (e) { map = {}; }
  map[from] = { to, at: isoLocal(Date.now()) };
  await setKv(env, 'ticker_map', JSON.stringify(map));
}
const ACTION_KEEP = 200;
// Eén keer uitvoeren: elke splitsing en naamswijziging staat met dag en verhouding in kv 'corp_actions',
// dus een tweede meting met dezelfde gegevens past niets opnieuw aan (idee 155).
async function corporateActions(env, positions, prevExtra) {
  const out = { splits: [], renames: [] };
  let log = [];
  try { log = JSON.parse((await getKv(env, 'corp_actions')) || '[]'); } catch (e) { log = []; }
  const fout = log.filter((x) => x.kind === 'split' && x.at && !isSplit(x.ratio));
  if (fout.length) {
    // Eerst uit het logboek: loopt dit halverwege vast, dan wordt niets twee keer teruggedraaid
    log = log.filter((x) => !fout.includes(x));
    await setKv(env, 'corp_actions', JSON.stringify(log));
    for (const a of fout) await undoSplit(env, a);
    await invalidateSeries(env);
  }
  const seen = (k) => log.some((x) => x.key === k);
  const day = parts(new Date()).day;
  const now = positions.map((p) => ({ tk: shortTicker(p.instrument.ticker), isin: p.instrument.isin || null, qty: num(p.quantity), price: num(p.currentPrice) }));
  const nowSet = new Set(now.map((x) => x.tk));
  // 1. Naamswijzigingen
  const byIsin = new Map();
  Object.entries(prevExtra || {}).forEach(([tk, o]) => { if (o && o.isin) byIsin.set(o.isin, tk); });
  for (const x of now) {
    if (!x.isin) continue;
    const old = byIsin.get(x.isin);
    if (!old || old === x.tk || nowSet.has(old)) continue;
    const key = 'naam|' + old + '|' + x.tk;
    if (seen(key)) continue;
    await renameTicker(env, old, x.tk);
    out.renames.push({ from: old, to: x.tk, isin: x.isin });
    log.push({ key, kind: 'naam', from: old, to: x.tk, day, at: isoLocal(Date.now()) });
  }
  // 2. Splitsingen
  for (const x of now) {
    const was = (prevExtra || {})[x.tk] || (out.renames.find((r) => r.to === x.tk) ? (prevExtra || {})[out.renames.find((r) => r.to === x.tk).from] : null);
    if (!was) continue;
    const ratio = splitRatio(numOrNull(was.qty), numOrNull(was.price), x.qty, x.price);
    if (!ratio) continue;
    const key = 'split|' + x.tk + '|' + day + '|' + ratio;
    if (seen(key)) continue;
    await applySplit(env, x.tk, ratio);
    out.splits.push({ ticker: x.tk, ratio });
    log.push({ key, kind: 'split', ticker: x.tk, ratio, day, at: isoLocal(Date.now()) });
  }
  if (out.splits.length || out.renames.length) await setKv(env, 'corp_actions', JSON.stringify(log.slice(-ACTION_KEEP)));
  return out;
}
function renamedExtra(prev, renames) {
  const out = Object.assign({}, prev);
  renames.forEach((r) => { if (out[r.from]) { out[r.to] = out[r.from]; delete out[r.from]; } });
  return out;
}
function splitExtra(prev, splits) {
  const out = Object.assign({}, prev);
  splits.forEach((s) => {
    const o = out[s.ticker];
    if (!o) return;
    out[s.ticker] = Object.assign({}, o, {
      price: numOrNull(o.price) != null ? numOrNull(o.price) / s.ratio : o.price,
      avg: numOrNull(o.avg) != null ? numOrNull(o.avg) / s.ratio : o.avg,
      qty: numOrNull(o.qty) != null ? numOrNull(o.qty) * s.ratio : o.qty,
    });
  });
  return out;
}
function actionsText(acts) {
  const out = [];
  acts.splits.forEach((s) => out.push('Splitsing ' + s.ticker + ' ' + (s.ratio >= 1 ? s.ratio + ':1' : '1:' + Math.round(1 / s.ratio)) + ' verwerkt in de geschiedenis.'));
  acts.renames.forEach((r) => out.push('Ticker ' + r.from + ' heet nu ' + r.to + '; de geschiedenis is meeverhuisd.'));
  return out.join(' ');
}

async function takePeildatum(env, year) {
  const sum = await t212(env, '/api/v0/equity/account/summary');
  await sleep(1100);
  const positions = await t212(env, '/api/v0/equity/positions');
  const inv = positions.reduce((s, x) => s + num(x.walletImpact.currentValue), 0);
  const cash = cashOf(sum, inv).cash;
  const rec = {
    date: year + '-01-01', taken: isoLocal(Date.now()), cash: r2(cash), investments: r2(inv), total: r2(inv + cash),
    positions: positions.map((x) => ({ ticker: shortTicker(x.instrument.ticker), name: x.instrument.name, isin: x.instrument.isin || null,
      qty: num(x.quantity), value: r2(num(x.walletImpact.currentValue)) })),
  };
  await setKv(env, 'peil_' + year, JSON.stringify(rec));
  return `Peildatum ${year}: €${rec.total.toFixed(2)}.`;
}

async function housekeeping(env, now) {
  const msgs = [];
  const curHour = hourStart(now.getTime());

  // 1. Afgeronde uren -> hours
  const lastHour = Number(await getKv(env, 'last_hour') || 0);
  const { results: pts } = await env.DB.prepare(
    'SELECT ts, ticker, name, value, price FROM intraday WHERE ts >= ? AND ts < ? ORDER BY ts'
  ).bind(lastHour ? lastHour + HOUR_MS : 0, curHour).all();
  const groups = new Map();
  for (const r of pts) {
    const k = hourStart(r.ts) + '|' + r.ticker;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  let maxHour = lastHour;
  const hStmt = env.DB.prepare('INSERT OR REPLACE INTO hours (hour, ticker, name, open, close, low, high, avg, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?)');
  const hRows = [];
  for (const [k, list] of groups) {
    const hour = Number(k.split('|')[0]);
    const v = list.map((x) => x.value);
    const last = list[list.length - 1];
    hRows.push(hStmt.bind(hour, last.ticker, last.name, v[0], v[v.length - 1], Math.min(...v), Math.max(...v),
      r2(v.reduce((s, x) => s + x, 0) / v.length), v.length, last.ticker === TOTAL ? null : last.price));
    if (hour > maxHour) maxHour = hour;
  }
  if (hRows.length) {
    await batchChunks(env, hRows);
    await setKv(env, 'last_hour', String(maxHour));
    msgs.push(hRows.length + ' uurregels.');
  }

  // 2. Afgeronde dagen -> days
  const today = parts(now).day;
  const lastDay = (await getKv(env, 'last_day')) || '';
  const since = lastDay ? Date.parse(lastDay + 'T00:00:00Z') - 2 * HOUR_MS : 0;
  const { results: hrs } = await env.DB.prepare(
    'SELECT hour, ticker, name, open, close, low, high, avg, n, close_price FROM hours WHERE hour >= ? ORDER BY hour'
  ).bind(since).all();
  const dGroups = new Map();
  for (const h of hrs) {
    const d = dayOf(h.hour);
    if (d <= lastDay || d >= today) continue;
    const k = d + '|' + h.ticker;
    if (!dGroups.has(k)) dGroups.set(k, []);
    dGroups.get(k).push(h);
  }
  let maxDay = lastDay;
  const dStmt = env.DB.prepare('INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  const dRows = [];
  for (const [k, list] of dGroups) {
    const day = k.split('|')[0];
    const first = list[0], last = list[list.length - 1];
    const lo = Math.min(...list.map((x) => x.low));
    const hi = Math.max(...list.map((x) => x.high));
    const n = list.reduce((s, x) => s + x.n, 0);
    const avg = n ? list.reduce((s, x) => s + x.avg * x.n, 0) / n : 0;
    dRows.push(dStmt.bind(day, last.ticker, last.name, first.open, last.close, lo, hi, r2(avg), r2(hi - lo),
      avg ? Math.round((hi - lo) / avg * 1e6) / 1e6 : 0, n, last.close_price));
    if (day > maxDay) maxDay = day;
  }
  if (dRows.length) {
    await batchChunks(env, dRows);
    await setKv(env, 'last_day', maxDay);
    msgs.push(dRows.length + ' dagregels.');
  }

  // 3. Metingen ouder dan 3 dagen weg, alleen als hun uur al samengevat is
  const doneUntil = maxHour ? maxHour + HOUR_MS : 0;
  const cutoff = Math.min(now.getTime() - KEEP_INTRADAY_MS, doneUntil);
  if (cutoff > 0) {
    const res = await env.DB.prepare('DELETE FROM intraday WHERE ts < ?').bind(cutoff).run();
    const changes = res.meta && res.meta.changes;
    if (changes) await invalidateRecent(env);
    if (changes) msgs.push(changes + ' oude metingen verwijderd.');
  }
  return msgs.join(' ');
}

// Eén keer per maand: oude uurregels, koersen van vergelijkbare bedrijven en sectordagen opruimen.
// Dagregels, weken, posities en orders blijven altijd bewaard (daar draaien grafieken en jaaroverzichten op).
// Na 3 dagen worden metingen per 10 minuten uren; uren blijven 180 dagen, daarna alleen de dagregels
// Uren worden elke dag samengevat in de dagtabel en de site gebruikt ze alleen voor de laatste 31 dagen;
// de koershistorie leest marketData tot 380 dagen terug. Kleinere tabellen = minder gelezen rijen (D1-daglimiet).
const KEEP_HOURS_DAYS = 60, KEEP_EXT_DAYS = 390;
async function cleanupOld(env, now) {
  // Elke dag (was: elke maand): met de indexen op hour en day leest het verwijderen alleen de rijen die weg moeten
  const today = parts(now).day;
  if ((await getKv(env, 'cleanup_day')) === today) return '';
  const day = (n) => new Date(now.getTime() - n * 864e5).toISOString().slice(0, 10);
  const out = [];
  const run = async (sql, arg, what) => { try { const r = await env.DB.prepare(sql).bind(arg).run(); const n = r.meta && r.meta.changes; if (n) out.push(n + ' ' + what); } catch (e) { /* tabel bestaat (nog) niet */ } };
  // Eerst naar R2 (idee 49); lukt dat niet, dan blijven de uurregels nog een dag staan
  const hourCut = now.getTime() - KEEP_HOURS_DAYS * 864e5;
  let archived = true;
  try { const n = await archiveHours(env, hourCut); if (n) out.push(n + ' uurregels naar R2'); }
  catch (e) { archived = false; console.error('uren naar R2', e); await noteExtError(env, 'r2', 'Uurregels konden niet naar R2: ' + String(e && e.message || e)); }
  if (archived) await run('DELETE FROM hours WHERE hour < ?', hourCut, 'uurregels');
  await invalidateRecent(env);
  await run('DELETE FROM ext_prices WHERE day < ?', day(KEEP_EXT_DAYS), 'koersen');
  await bumpMarket(env, []);   // de marktcache laat oude dagen zelf al weg
  await run('DELETE FROM ext_perf WHERE day < ?', day(KEEP_EXT_DAYS), 'sectordagen');
  await setKv(env, 'cleanup_day', today);
  return out.length ? 'Opgeruimd: ' + out.join(', ') + '.' : '';
}

// ---------- Uurregels bewaren in R2 (idee 49) ----------
// Voordat cleanupOld uurregels ouder dan KEEP_HOURS_DAYS weghaalt, gaan ze per maand naar R2 (uren/JJJJ-MM.json),
// samengevoegd met wat er al stond. /api/uren?maand=JJJJ-MM&tk= geeft een maand terug; de site haalt zo uurpunten op
// als je in de grote grafiek inzoomt op een oudere periode. Zonder R2-binding (BACKUP) verandert er niets.
const HOUR_COLS = ['hour', 'ticker', 'open', 'close', 'low', 'high', 'avg'];
async function archiveHours(env, before) {
  if (!env.BACKUP) return 0;
  const { results } = await env.DB.prepare('SELECT hour, ticker, open, close, low, high, avg FROM hours WHERE hour < ? ORDER BY hour').bind(before).all();
  if (!results.length) return 0;
  const byMonth = new Map();
  results.forEach((x) => {
    const at = isoLocal(x.hour), m = at.slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push([at, x.ticker, x.open, x.close, x.low, x.high, x.avg]);
  });
  for (const [m, rows] of byMonth) {
    const key = 'uren/' + m + '.json';
    let old = [];
    const o = await env.BACKUP.get(key);
    if (o) { try { old = JSON.parse(await o.text()).rows || []; } catch (e) { old = []; } }
    const map = new Map(old.map((x) => [x[0] + '|' + x[1], x]));
    rows.forEach((x) => map.set(x[0] + '|' + x[1], x));
    const all = [...map.values()].sort((a, b) => (a[0] === b[0] ? String(a[1]).localeCompare(String(b[1])) : a[0] < b[0] ? -1 : 1));
    await env.BACKUP.put(key, JSON.stringify({ month: m, columns: HOUR_COLS, rows: all }), { httpMetadata: { contentType: 'application/json' } });
  }
  return results.length;
}
async function hoursArchive(env, maand, tk) {
  if (!env.BACKUP) return { on: false, rows: [] };
  if (!/^\d{4}-\d{2}$/.test(String(maand || ''))) throw new Error('Ongeldige maand; gebruik JJJJ-MM.');
  const o = await env.BACKUP.get('uren/' + maand + '.json');
  if (!o) return { on: true, month: maand, columns: HOUR_COLS, rows: [] };
  let d = {};
  try { d = JSON.parse(await o.text()); } catch (e) { d = {}; }
  const t = tk ? String(tk).toUpperCase().slice(0, 20) : null;
  const rows = Array.isArray(d.rows) ? d.rows : [];
  return { on: true, month: maand, columns: HOUR_COLS, rows: t ? rows.filter((x) => x[1] === t) : rows };
}

async function batchChunks(env, stmts) {
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
}

// Vrij saldo uit het accountoverzicht van Trading 212. Zonder totaal: vrij + in pies + gereserveerd voor orders.
// Geeft Trading 212 zelf een totaal (totalValue), dan is dat leidend: vrij saldo = dat totaal min de posities. Zo telt
// geld dat tegelijk als "in pies" en als "gereserveerd voor orders" staat (net gestort en in een pie gezet, de orders
// lopen nog) niet dubbel, en klopt de accountwaarde met wat de app van Trading 212 laat zien.
function cashOf(sum, posValue) {
  const c = (sum && sum.cash) || {};
  const parts = { free: r2(num(c.availableToTrade)), pies: r2(num(c.inPies)), orders: r2(num(c.reservedForOrders)) };
  const summed = r2(parts.free + parts.pies + parts.orders);
  const tot = numOrNull(sum && sum.totalValue);
  if (tot != null && tot > 0 && isFinite(posValue)) {
    const cash = r2(Math.max(0, tot - posValue));
    return { cash, parts, t212: r2(tot), summed };
  }
  return { cash: summed, parts, t212: null, summed };
}
// Laatst gemeten vrij saldo (bij elke meting bijgewerkt), met idle: sinds wanneer het minstens CASH_IDLE_MIN is
const CASH_IDLE_MIN = 100;
// Verloop van het vrije saldo voor de grote grafiek (beleggingen plus vrij saldo): [tijd in ms, saldo], alleen als het
// saldo minstens CASH_HIST_STEP veranderde (een aan- of verkoop, storting of dividend; het kleine verschil tussen twee
// opvragingen telt niet). Staat in dezelfde kv-regel als het saldo zelf, dus geen extra schrijfacties.
const CASH_HIST_STEP = 1, CASH_HIST_MAX = 1000, CASH_HIST_DAYS = 400;
function cashHistNext(prev, ts, cash) {
  const list = (prev && Array.isArray(prev.hist) ? prev.hist : []).filter((h) => Array.isArray(h) && isFinite(h[0]) && isFinite(h[1]) && h[0] >= ts - CASH_HIST_DAYS * 864e5 && h[0] < ts);
  const last = list[list.length - 1];
  if (!last || Math.abs(last[1] - cash) >= CASH_HIST_STEP) list.push([ts, cash]);
  return list.slice(-CASH_HIST_MAX);
}
// Daling van de hele portefeuille (idee 5). Gerekend met de winst in euro: accountwaarde (beleggingen plus vrij saldo)
// min de netto inleg uit kv 'deposits', zodat een storting of opname geen stijging of daling is. De top is de hoogste
// winst tot nu toe; de daling is het verschil, gedeeld door de accountwaarde op dat moment. Trading 212 toont een storting
// soms al als saldo voordat hij in 'deposits' staat; komt hij later binnen met een tijd voor de top, dan zakt de top
// evenveel mee (anders ziet het binnenkomen van die storting eruit als een daling).
// Bewaard: peak (winst op de top), pv (accountwaarde op de top), pAt (tijd van de top), ms (nieuwste storting die
// al meetelde), hit (er ging een melding uit voor deze top, voor de herstelmelding).
const DD_MIN_VALUE = 100;
function ddNext(prev, v, deps, ts) {
  const rows = deps.filter((d) => Array.isArray(d) && isFinite(d[0]) && isFinite(d[1]));
  const nd = rows.reduce((t, d) => t + Number(d[1]), 0);
  const ms = rows.reduce((m, d) => Math.max(m, Number(d[0])), 0);
  const g = r2(v - nd);
  if (!prev || !isFinite(Number(prev.peak)) || !isFinite(Number(prev.pAt))) return { dd: { peak: g, pv: r2(v), pAt: ts, ms, hit: false }, pct: 0, rec: null };
  const seen = Number(prev.ms) || 0;
  const late = rows.filter((d) => d[0] > seen && d[0] <= prev.pAt).reduce((t, d) => t + Number(d[1]), 0);
  const peak = r2(Number(prev.peak) - late);
  if (g >= peak) return { dd: { peak: g, pv: r2(v), pAt: ts, ms, hit: false }, pct: 0, rec: prev.hit ? { pAt: prev.pAt, v } : null };
  const pv = Number(prev.pv) || 0;
  return { dd: { peak, pv, pAt: prev.pAt, ms, hit: !!prev.hit }, pct: pv > 0 ? (peak - g) / pv * 100 : 0, eur: r2(peak - g), rec: null };
}
async function alertDrawdown(env, st, now) {
  if (!(await pushSubs(env)).length) return '';
  const rules = await alertRules(env);
  const lim = Number(rules.pfDip) || 0;
  if (st.rec) {
    const when = new Date(st.rec.pAt).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', timeZone: TZ });
    await alertOnce(env, 'pfrec|' + st.rec.pAt, { title: 'Portefeuille weer op de top', body: 'Je account staat weer op of boven de hoogste stand van ' + when + ' (stortingen en opnames niet meegeteld).', tag: 'pfdd', url: '#overzicht' }, now);
    return 'Herstel van de portefeuille gemeld.';
  }
  if (!lim || st.dd.hit || st.dd.pv < DD_MIN_VALUE || !(st.pct >= lim)) return '';
  const when = new Date(st.dd.pAt).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', timeZone: TZ });
  const pct = st.pct.toFixed(1).replace('.', ',');
  await alertOnce(env, 'pfdd|' + st.dd.pAt, { title: 'Portefeuille ' + pct + '% onder de top', body: 'Je account staat ' + pct + '% (€ ' + st.eur.toFixed(0) + ') onder de hoogste stand van ' + when +
    ', stortingen en opnames niet meegeteld. Je krijgt bericht als die stand weer is bereikt. Een rekensignaal, geen advies.', tag: 'pfdd', url: '#overzicht' }, now);
  st.dd.hit = true;
  return 'Daling van de portefeuille gemeld (' + pct + '%).';
}
async function cashNowOf(env) {
  try { const c = JSON.parse((await getKv(env, 'cash_now')) || 'null'); return c && isFinite(Number(c.cash)) ? c : null; } catch (e) { return null; }
}

// ---------- Weeksnapshot ----------

async function weeklySnapshot(env, now, force) {
  const day = parts(now).day;
  const sum = await t212(env, '/api/v0/equity/account/summary');
  if (sum.currency && sum.currency !== 'EUR') throw new Error('Account-valuta is ' + sum.currency + ', verwacht EUR.');
  await sleep(1100);
  const positions = await t212(env, '/api/v0/equity/positions');
  const netDeposits = await netDepositsNow(env);
  // Waarde en kostprijs uit de posities zelf: investments.currentValue en totalCost van
  // Trading 212 bevatten ook cash (bijv. in pies), dus die optellen bij de cash telt dubbel.
  const posValue = positions.reduce((s, p) => s + num(p.walletImpact.currentValue), 0);
  const posCost = positions.reduce((s, p) => s + num(p.walletImpact.totalCost), 0);
  const cash = cashOf(sum, posValue).cash;
  const account = r2(posValue + cash);

  const stmts = [env.DB.prepare('INSERT OR REPLACE INTO weeks (date, account_value, net_deposits, cash, cost_basis, source) VALUES (?,?,?,?,?,?)')
    .bind(day, account, r2(netDeposits), r2(cash), r2(posCost), 'API')];
  const pStmt = env.DB.prepare('INSERT OR REPLACE INTO positions (date, ticker, name, value, unrealized, qty) VALUES (?,?,?,?,?,?)');
  positions.forEach((p) => stmts.push(pStmt.bind(day, shortTicker(p.instrument.ticker), p.instrument.name,
    r2(num(p.walletImpact.currentValue)), r2(num(p.walletImpact.unrealizedProfitLoss)), num(p.quantity))));
  await batchChunks(env, stmts);
  await setKv(env, 'last_week_snapshot', day);
  await saveDataCache(env, await buildData(env));
  return `Weeksnapshot ${day}: accountwaarde €${account.toFixed(2)}, netto gestort €${netDeposits.toFixed(2)}.`;
}

// Netto stortingen uit de transacties, met correctie voor opnames die nog "Pending" zijn.
// Stortingen en opnames met hun tijdstip (kv 'deposits', [tijd in ms, bedrag], storting positief, opname negatief).
// De site zet een storting zo op het juiste moment in de grote grafiek en in het verloop van het vrije saldo.
function depositRows(tx) {
  return (tx || []).map((t) => {
    if (!t || !['DEPOSIT', 'WITHDRAW', 'TRANSFER'].includes(t.type)) return null;
    const ms = Date.parse(t.dateTime || t.date || ''), a = num(t.amount);
    const v = t.type === 'DEPOSIT' ? Math.abs(a) : t.type === 'WITHDRAW' ? -Math.abs(a) : a;
    return isFinite(ms) && v ? [ms, r2(v)] : null;
  }).filter(Boolean);
}
const DEPOSITS_MAX = 1000;
async function depositsOf(env) {
  try { const d = JSON.parse((await getKv(env, 'deposits')) || '[]'); return Array.isArray(d) ? d : []; } catch (e) { return []; }
}
async function saveDeposits(env, rows) {
  const old = await depositsOf(env);
  const map = new Map(rows.filter((r) => Array.isArray(r) && isFinite(r[0]) && isFinite(r[1])).map((r) => [r[0] + '|' + r[1], [r[0], r[1]]]));
  const next = [...map.values()].sort((a, b) => a[0] - b[0]).slice(-DEPOSITS_MAX);
  if (JSON.stringify(next) !== JSON.stringify(old)) await setKv(env, 'deposits', JSON.stringify(next));
  return next.length;
}
// Staat er een storting of opname in de nieuwste 50 die nog niet bewaard is? Dan netto gestort opnieuw uitrekenen.
async function checkDeposits(env) {
  const tr = await t212(env, '/api/v0/equity/history/transactions?limit=50');
  const have = new Set((await depositsOf(env)).map(String));
  if ((await getKv(env, 'net_dep')) && depositRows(tr.items).every((r) => have.has(String(r)))) return;
  await sleep(3100);
  await netDepositsNow(env);
}
async function netDepositsNow(env) {
  const tx = await t212All(env, '/api/v0/equity/history/transactions?limit=50');
  try { await saveDeposits(env, depositRows(tx)); } catch (e) { console.error('stortingen', e); }
  let total = 0;
  const withdrawCounts = {};
  for (const t of tx) {
    const a = num(t.amount);
    if (t.type === 'DEPOSIT') total += Math.abs(a);
    else if (t.type === 'WITHDRAW') {
      total -= Math.abs(a);
      const k = Math.abs(a).toFixed(2);
      withdrawCounts[k] = (withdrawCounts[k] || 0) + 1;
    } else if (t.type === 'TRANSFER') total += a;
  }
  const pending = await getPending(env);
  const used = {};
  const still = pending.filter((p) => {
    const k = p.amount.toFixed(2);
    used[k] = (used[k] || 0) + 1;
    return (withdrawCounts[k] || 0) < p.countAtEntry + used[k];
  });
  if (still.length !== pending.length) await setKv(env, 'pending', JSON.stringify(still));
  const net = total - still.reduce((s, p) => s + p.amount, 0);
  await setKv(env, 'net_dep', String(r2(net)));
  return net;
}

async function getPending(env) {
  try { return JSON.parse((await getKv(env, 'pending')) || '[]'); } catch (e) { return []; }
}

async function addPending(env, amount) {
  if (!(amount > 0)) throw new Error('Geen geldig bedrag.');
  const tx = await t212All(env, '/api/v0/equity/history/transactions?limit=50');
  const k = amount.toFixed(2);
  const count = tx.filter((t) => t.type === 'WITHDRAW' && Math.abs(num(t.amount)).toFixed(2) === k).length;
  const list = await getPending(env);
  list.push({ amount: r2(amount), countAtEntry: count, added: parts(new Date()).day });
  await setKv(env, 'pending', JSON.stringify(list));
  return list;
}

export {
  addPending, alertDrawdown, archiveHours, batchChunks, buildAllowed, cashHistNext, cashNowOf, checkDeposits, checkPositions,
  cleanupOld, ddNext, depositRows, getPending, hoursArchive, housekeeping, keepRejected, num, r2, saveDeposits, shortTicker, sleep,
  splitRatio, t212, t212All, tick, weeklySnapshot,
};
