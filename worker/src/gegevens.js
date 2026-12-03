// Investeringstracker – de gegevens voor de website opbouwen.
import { extraVelden } from './haken.js';
import { alertMa } from './alarmen.js';
import { extraData } from './bronnen.js';
import { TOTAL, dayOf, getBig, getKv, isoLocal, setBig, setKv } from './kern.js';
import { marketDataCached } from './markt.js';
import { cashNowOf, r2 } from './meten.js';
import { flashBreakingNow } from './nieuws.js';
import { sha256Hex } from './toegang.js';

// ---------- Gegevens voor de website ----------

// ---------- Reeksen voor de opbouw, zuinig gelezen ----------
// De opbouw gebeurt elke 10 minuten, maar uren en dagen veranderen hooguit eens per uur (housekeeping) en metingen
// van vóór de vorige opbouw veranderen niet meer. Die staan daarom in een cache in kv; elke 10 minuten leest de Worker
// alleen de metingen die er sindsdien bij kwamen. Elke schrijver van intraday/hours/days roept invalidateSeries aan.
async function invalidateOrders(env) { try { await setKv(env, 'orders_ver', String(Date.now())); } catch (e) { /* niet erg */ } }
async function invalidateSeries(env) {
  try { await setKv(env, 'series_ver', String(Date.now())); await setKv(env, 'today_state', ''); } catch (e) { /* niet erg */ }
}
// Alleen metingen of uren veranderd (opruimen van oude metingen en uren): de dagen van eerdere jaren blijven geldig,
// dus alleen de cache van dit jaar opnieuw. Anders las elk uur de hele dagtabel van eerdere jaren opnieuw.
async function invalidateRecent(env) { try { await setKv(env, 'series_recent', String(Date.now())); } catch (e) { /* niet erg */ } }
// Twee caches (elk in stukken opgeslagen, zie setBig):
//  - series_cache: metingen, uren en de dagen van dit jaar; opnieuw zodra er een uur is samengevat (eens per uur);
//  - series_old: de dagen van eerdere jaren; die veranderen niet meer, behalve bij een splitsing, naamswijziging,
//    import of herstel (dan verandert series_ver) en bij de jaarwisseling. Zo groeit wat elk uur gelezen wordt niet
//    met elk jaar historie mee.
async function seriesRows(env, now) {
  const ver = (await getKv(env, 'series_ver')) || '';
  const yearStart = new Date(now).getUTCFullYear() + '-01-01';
  let old = null;
  try { old = JSON.parse((await getBig(env, 'series_old')) || 'null'); } catch (e) { old = null; }
  if (!old || old.v !== 1 || old.ver !== ver || old.before !== yearStart) {
    old = { v: 1, ver, before: yearStart, dys: (await env.DB.prepare('SELECT day, ticker, open, close, low, high, avg, range, range_pct FROM days WHERE day < ? ORDER BY day').bind(yearStart).all()).results };
    try { await setBig(env, 'series_old', JSON.stringify(old)); } catch (e) { console.error('reekscache (oude dagen)', e); }
  }
  const hk = [(await getKv(env, 'last_hour')) || '', (await getKv(env, 'last_day')) || '', ver, yearStart, (await getKv(env, 'series_recent')) || ''].join('|');
  let c = null;
  try { c = JSON.parse((await getBig(env, 'series_cache')) || 'null'); } catch (e) { c = null; }
  if (!c || c.v !== 2 || c.hk !== hk || now - c.at > 6 * 3600e3) {
    const intra = (await env.DB.prepare('SELECT ts, ticker, name, value, unrealized, qty, price FROM intraday WHERE ts < ? ORDER BY ts').bind(now).all()).results;
    const hrs = (await env.DB.prepare('SELECT hour, ticker, open, close, low, high, avg FROM hours WHERE hour >= ? ORDER BY hour').bind(now - 32 * 864e5).all()).results;
    const dys = (await env.DB.prepare('SELECT day, ticker, open, close, low, high, avg, range, range_pct FROM days WHERE day >= ? ORDER BY day').bind(yearStart).all()).results;
    c = { v: 2, hk, at: now, until: now, intra, hrs, dys };
    try { await setBig(env, 'series_cache', JSON.stringify(c)); } catch (e) { console.error('reekscache', e); }
  }
  const fresh = (await env.DB.prepare('SELECT ts, ticker, name, value, unrealized, qty, price FROM intraday WHERE ts >= ? ORDER BY ts').bind(c.until).all()).results;
  return { intra: c.intra.concat(fresh), hrs: c.hrs.filter((h) => h.hour >= now - 31 * 864e5), dys: old.dys.concat(c.dys) };
}

// Vandaag per positie (open, laag, hoog, gemiddelde, nu) en de posities van de laatste meting, bijgehouden met alleen
// de metingen die sinds de vorige keer zijn bijgekomen (kv 'today_state'). Zo leest een opbouw een paar dozijn rijen
// in plaats van elk uur de hele geschiedenis. Hoogste en laagste ooit en het gemiddelde dagbereik rekent de site zelf
// uit zijn eigen reeksen uit; de volledige reeksen bouwt de Worker alleen als een apparaat ze vraagt (seriesFull).
async function todayState(env) {
  let st = null;
  try { st = JSON.parse((await getKv(env, 'today_state')) || 'null'); } catch (e) { st = null; }
  if (!st || st.v !== 2) {
    const last = await env.DB.prepare('SELECT MAX(ts) AS ts FROM intraday').first().catch(() => null);
    st = { v: 2, day: null, until: last && last.ts ? last.ts - 864e5 : 0, lastTs: 0, t: {}, pos: [] };
  }
  // Vanaf de laatste meting (die opnieuw): een meting die vervangen is (zelfde tijdstip), telt zo ook mee
  const { results } = await env.DB.prepare('SELECT ts, ticker, name, value, unrealized, qty, price FROM intraday WHERE ts >= ? ORDER BY ts').bind(st.until).all();
  const lastDay = results.length ? dayOf(results[results.length - 1].ts) : st.day;
  let changed = false;
  // Een meting schrijft alleen de posities die veranderden (idee 45). De totaalregel draagt in price het aantal
  // posities; zijn er op dat tijdstip evenveel positieregels, dan was het een volledige meting en vallen posities
  // zonder regel (verkocht) weg. Een totaalregel zonder aantal is van vóór idee 45: toen was elke meting volledig.
  const cnt = new Map(), full = new Map();
  results.forEach((r) => {
    const d = dayOf(r.ts);
    if (d !== lastDay) return;
    if (d !== st.day) { st.day = d; st.t = {}; st.pos = []; st.lastTs = 0; }
    const a = st.t[r.ticker], v = r.value;
    if (!a) { st.t[r.ticker] = { o: v, l: v, h: v, s: v, n: 1, c: v, lt: r.ts, name: r.name }; changed = true; }
    else if (r.ts > a.lt || (r.ts === a.lt && v !== a.c)) {
      if (r.ts > a.lt) { a.s += v; a.n++; a.lt = r.ts; } else a.s += v - a.c;
      a.c = v; a.l = Math.min(a.l, v); a.h = Math.max(a.h, v); a.name = r.name;
      changed = true;
    }
    if (r.ts > st.lastTs) { st.lastTs = r.ts; changed = true; }
    if (r.ticker === TOTAL) { full.set(r.ts, r.price > 0 ? r.price : -1); return; }
    cnt.set(r.ts, (cnt.get(r.ts) || 0) + 1);
    const row = { ticker: r.ticker, name: r.name, value: r.value, unrealized: r.unrealized, qty: r.qty, price: r.price, lt: r.ts };
    const i = st.pos.findIndex((x) => x.ticker === r.ticker);
    if (i < 0) { st.pos.push(row); changed = true; }
    else if (r.ts >= (st.pos[i].lt || 0) && JSON.stringify(st.pos[i]) !== JSON.stringify(row)) { st.pos[i] = row; changed = true; }
  });
  let fullTs = 0;
  full.forEach((n, ts) => { if ((n === -1 || cnt.get(ts) === n) && ts > fullTs) fullTs = ts; });
  if (fullTs) {
    const keep = st.pos.filter((x) => (x.lt || 0) >= fullTs);
    if (keep.length !== st.pos.length) { st.pos = keep; changed = true; }
  }
  if (st.lastTs) st.until = st.lastTs;
  if (changed) await setKv(env, 'today_state', JSON.stringify(st));
  return st;
}

async function buildData(env) {
  const now = Date.now();

  const { results: wk } = await env.DB.prepare('SELECT * FROM weeks ORDER BY date').all();
  const weeks = [];
  wk.forEach((w, i) => {
    const prev = wk[i - 1];
    const inv = w.account_value - w.cash;
    const total = w.account_value - w.net_deposits;
    const change = prev ? w.account_value - prev.account_value : null;
    const newDep = prev ? w.net_deposits - prev.net_deposits : null;
    const weekRes = prev ? change - newDep : null;
    weeks.push({
      date: w.date + 'T00:00:00', accountValue: w.account_value, netDeposits: w.net_deposits, cash: w.cash,
      costBasis: w.cost_basis, investmentsValue: r2(inv), unrealized: r2(inv - w.cost_basis),
      totalResult: r2(total), totalResultPct: w.net_deposits ? total / w.net_deposits : 0,
      weekChange: change === null ? null : r2(change), newDeposits: newDep === null ? null : r2(newDep),
      weekResult: weekRes === null ? null : r2(weekRes),
      weekResultPct: prev && prev.account_value ? weekRes / prev.account_value : null,
      source: w.source,
    });
  });

  const st = await todayState(env);

  // Posities: laatste meting, anders laatste weeksnapshot
  let positions = [], positionsDate = null;
  if (st.lastTs) {
    positionsDate = isoLocal(st.lastTs);
    positions = st.pos.map((r) => ({
      ticker: r.ticker, name: r.name, value: r.value, unrealized: r.unrealized,
      cost: r2(r.value - r.unrealized), resultPct: r.value - r.unrealized ? r.unrealized / (r.value - r.unrealized) : 0,
      quantity: r.qty, price: r.price,
    }));
  } else {
    const last = await env.DB.prepare('SELECT MAX(date) AS d FROM positions').first();
    if (last && last.d) {
      positionsDate = last.d + 'T00:00:00';
      const { results } = await env.DB.prepare('SELECT * FROM positions WHERE date = ?').bind(last.d).all();
      positions = results.map((r) => ({ ticker: r.ticker, name: r.name, value: r.value, unrealized: r.unrealized,
        cost: r2(r.value - r.unrealized), quantity: r.qty }));
    }
  }

  // Vandaag per positie (laatste handelsdag in de metingen)
  const today = Object.entries(st.t).map(([ticker, a]) => ({
    ticker, name: a.name, current: a.c, low: a.l, high: a.h, avg: r2(a.s / a.n), open: a.o,
    change: r2(a.c - a.o), changePct: a.o ? (a.c - a.o) / a.o : 0,
  }));
  today.sort((a, b) => (a.ticker === TOTAL ? -1 : b.ticker === TOTAL ? 1 : a.ticker.localeCompare(b.ticker)));

  let events = null;
  try { events = JSON.parse((await getKv(env, 'events')) || 'null'); } catch (e) { events = null; }

  let market = null;
  try { market = await marketDataCached(env); } catch (e) { console.error('market', e); }
  try { await alertMa(env, market, now); } catch (e) { console.error('gemiddelde', e); }
  let extra = {};
  try { extra = await extraData(env); } catch (e) { console.error('extra', e); }

  for (const f of extraVelden()) { try { extra.ext2 = Object.assign({}, extra.ext2, await f(env)); } catch (e) { console.error(f.name, e); } }

  return {
    ok: true,
    generated: isoLocal(now),
    events,
    market,
    orders: { columns: ['time', 'ticker', 'name', 'side', 'qty', 'price', 'currency', 'fxRate', 'net', 'realised', 'feeFx', 'feeOther', 'kind'], rows: extra.orders || [] },
    posExtra: extra.posExtra || {},
    peil: extra.peil || [],
    settings: extra.settings || {},
    etf: extra.etf || {},
    research: extra.research || {},
    fin: extra.fin || {},
    fx: extra.fx || null,
    hicp: extra.hicp || null,
    idx: extra.idx || null,
    ext2: extra.ext2 || {},
    marketNews: extra.marketNews || null,
    features: { flags: extra.flags || {}, has: extra.has || {} },
    currency: 'EUR',
    weeks,
    positionsDate,
    positions,
    cashNow: await (async () => { const c = await cashNowOf(env), d = await getKv(env, 'net_dep'); return c && d ? Object.assign(c, { dep: Number(d) }) : c; })(),
    today,
    newsFlash: await (async () => { try { return flashBreakingNow(JSON.parse((await getKv(env, 'news_flash')) || '{}').items || []); } catch (e) { return []; } })(),
  };
}

// De volledige reeksen (metingen, uren, alle dagen) voor een apparaat zonder eigen kopie, een oude versie van de site
// of de deel-link. Gewone verversingen vragen alleen wat er sinds ?since= bijkwam (seriesDelta). Opnieuw opgebouwd
// als er sinds de vorige keer een meting bij is gekomen; seriesRows houdt daarvoor zijn eigen caches bij.
function seriesJson(S, ts) {
  return {
    ok: true, part: 'series', seriesTs: ts,
    // Met het aantal stuks per meting, zodat de site aan- en verkopen uit koersbewegingen kan halen
    intraday: { columns: ['time', 'ticker', 'value', 'qty'], rows: S.intra.map((r) => [isoLocal(r.ts), r.ticker, r.value, r.qty == null ? null : r.qty]) },
    hours: { columns: ['hour', 'ticker', 'open', 'close', 'low', 'high', 'avg'],
      rows: S.hrs.map((r) => [isoLocal(r.hour), r.ticker, r.open, r.close, r.low, r.high, r.avg]) },
    days: { columns: ['date', 'ticker', 'open', 'close', 'low', 'high', 'avg', 'range', 'rangePct'],
      rows: S.dys.map((r) => [r.day + 'T00:00:00', r.ticker, r.open, r.close, r.low, r.high, r.avg, r.range, r.range_pct]) },
  };
}
async function seriesFull(env) {
  const last = await env.DB.prepare('SELECT MAX(ts) AS ts FROM intraday').first().catch(() => null);
  const ts = (last && last.ts) || 0;
  // Ook opnieuw na een splitsing, import of herstel (series_ver) en na het samenvatten van een uur of dag
  const stamp = [ts, (await getKv(env, 'series_ver')) || '', (await getKv(env, 'last_hour')) || '', (await getKv(env, 'last_day')) || ''].join('|');
  let tags = {};
  try { tags = JSON.parse((await getKv(env, 'data_etags')) || '{}'); } catch (e) { tags = {}; }
  let body = tags.series && tags.seriesStamp === stamp ? await getBig(env, 'data_series') : null;
  if (!body) {
    body = JSON.stringify(seriesJson(await seriesRows(env, Date.now()), ts));
    const tag = '"' + (await sha256Hex(body)).slice(0, 24) + '"';
    await setBig(env, 'data_series', body);
    // De vingerafdrukken opnieuw lezen: een opbouw kan intussen core en extra hebben vernieuwd
    try { tags = JSON.parse((await getKv(env, 'data_etags')) || '{}'); } catch (e) { tags = {}; }
    tags.series = tag; tags.seriesStamp = stamp;
    await setKv(env, 'data_etags', JSON.stringify(tags));
  }
  return { body, tag: tags.series };
}

export {
  buildData, invalidateOrders, invalidateRecent, invalidateSeries, seriesFull, seriesRows, todayState,
};
