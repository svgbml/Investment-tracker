/* Investeringstracker – Model: gegevens van de Worker omzetten, reeksen en statistiek
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

// ---------- Model ----------
function derive() {
  const m = {};
  const parse = (s) => new Date(s).getTime();
  const group = (rows, map) => {
    const g = new Map();
    (rows || []).forEach((r) => {
      const o = map(r);
      if (!o || !isNum(o.t)) return;
      if (!g.has(r[1])) g.set(r[1], []);
      g.get(r[1]).push(o);
    });
    g.forEach((a) => a.sort((x, y) => x.t - y.t));
    return g;
  };
  const ohlc = (r) => (isNum(r[3]) ? { t: parse(r[0]), open: r[2], close: r[3], low: r[4], high: r[5], avg: r[6], v: r[3] } : null);
  // q: aantal stuks bij die meting (oudere gegevens hebben dat niet)
  m.intra = group(data.intraday && data.intraday.rows, (r) => (isNum(r[2]) ? { t: parse(r[0]), v: r[2], q: isNum(r[3]) && r[3] > 0 ? r[3] : null } : null));
  m.hours = group(data.hours && data.hours.rows, ohlc);
  m.days = group(data.days && data.days.rows, ohlc);

  // Ontbreekt de reeks TOTAAL, tel dan de posities per tijdstip op
  ['intra', 'hours', 'days'].forEach((k) => {
    if (m[k].has(TOTAL) || !m[k].size) return;
    const acc = new Map();
    m[k].forEach((a) => a.forEach((p) => {
      const o = acc.get(p.t) || { t: p.t, v: 0, open: 0, close: 0, low: 0, high: 0, avg: 0 };
      ['v', 'open', 'close', 'low', 'high', 'avg'].forEach((f) => { if (isNum(p[f])) o[f] += p[f]; });
      acc.set(p.t, o);
    }));
    m[k].set(TOTAL, [...acc.values()].sort((a, b) => a.t - b.t));
  });

  const ti = m.intra.get(TOTAL) || [];
  const th = m.hours.get(TOTAL) || [];
  m.lastT = ti.length ? ti[ti.length - 1].t : th.length ? th[th.length - 1].t : null;
  // De Worker schrijft een positie alleen als die veranderde, en elk uur alles (idee 45). De laatste stand van een
  // positie die je nog hebt, loopt daarom door tot de laatste meting (hoogstens een uur terug).
  if (ti.length) {
    const tEnd = ti[ti.length - 1].t;
    (data.positions || []).forEach((p) => {
      const a = m.intra.get(p.ticker), z = a && a[a.length - 1];
      if (z && z.t < tEnd && tEnd - z.t <= HOUR) a.push({ t: tEnd, v: z.v, q: z.q });
    });
  }
  m.isToday = m.lastT != null && dayKey(m.lastT) === dayKey(Date.now());
  m.dayWord = m.lastT == null || m.isToday ? 'vandaag' : 'op ' + fD.format(m.lastT);
  m.intraDays = new Set(ti.map((p) => dayKey(p.t))).size;
  m.series = new Map();
  M = m;   // seriesOf() hieronder gebruikt M

  const todayMap = new Map((data.today || []).map((r) => [r.ticker, r]));
  // Gemiddeld dagbereik (hoog min laag) uit de eigen dagreeks. Vroeger rekende de Worker dit elk uur over de hele
  // geschiedenis uit; dat kostte hem tienduizenden gelezen rijen. Een oudere Worker stuurt het nog mee (t.avgRange).
  const rangeOf = (tk, t) => {
    let r = 0, rp = 0, n = 0, np = 0;
    (m.days.get(tk) || []).forEach((d) => {
      if (!isNum(d.high) || !isNum(d.low)) return;
      r += d.high - d.low; n++;
      if (d.avg > 0) { rp += (d.high - d.low) / d.avg; np++; }
    });
    return n ? { avgRange: r / n, avgRangePct: np ? rp / np : null, histDays: n } : { avgRange: t.avgRange, avgRangePct: t.avgRangePct, histDays: t.days || 0 };
  };
  const posMap = new Map((data.positions || []).map((p) => [p.ticker, p]));
  const tks = new Set([...todayMap.keys(), ...posMap.keys()]);
  tks.delete(TOTAL);

  m.companies = [...tks].map((tk) => {
    const t = todayMap.get(tk) || {};
    const p = posMap.get(tk) || {};
    const value = isNum(t.current) ? t.current : isNum(p.value) ? p.value : null;
    const cost = isNum(p.cost) ? p.cost : (isNum(p.value) && isNum(p.unrealized) ? p.value - p.unrealized : null);
    const unreal = isNum(cost) && isNum(value) ? value - cost : isNum(p.unrealized) ? p.unrealized : null;
    const rg = rangeOf(tk, t);
    const c = {
      tk, name: t.name || p.name || tk, value,
      change: t.change, changePct: t.changePct, open: t.open, low: t.low, high: t.high, avg: t.avg,
      avgRange: rg.avgRange, avgRangePct: rg.avgRangePct, histDays: rg.histDays,
      cost, unreal, qty: isNum(p.quantity) && p.quantity > 0 ? p.quantity : null,
      resultPct: isNum(cost) && cost > 0 && isNum(unreal) ? unreal / cost : isNum(p.resultPct) ? p.resultPct : null,
    };
    const x = (data.posExtra || {})[tk];
    if (x) { c.fx = isNum(x.fx) ? x.fx : null; c.avgNative = x.avg; c.priceNative = x.price; c.cur = x.cur; c.since = x.since ? new Date(x.since).getTime() : null; }
    dayChange(c);
    return c;
  }).filter((c) => isNum(c.value));
  // Vandaag helemaal verkocht: staat niet in de laatste meting (posities), wel in de lijst van vandaag,
  // met zijn waarde van vóór de verkoop. Dat is geen positie meer; de verkoop staat bij je orders.
  if (posMap.size && m.lastT != null) {
    const goneSince = (tk) => { const a = m.intra.get(tk) || []; return a.length > 0 && m.lastT - a[a.length - 1].t > 25 * 60000; };
    m.soldToday = m.companies.filter((c) => !posMap.has(c.tk) && goneSince(c.tk)).map((c) => c.tk);
    if (m.soldToday.length) m.companies = m.companies.filter((c) => !m.soldToday.includes(c.tk));
  } else m.soldToday = [];

  const T = todayMap.get(TOTAL) || {};
  const rgT = rangeOf(TOTAL, T);
  m.tot = {
    tk: TOTAL, value: isNum(T.current) ? T.current : sum(m.companies.map((c) => c.value)),
    change: T.change, changePct: T.changePct, open: T.open, low: T.low, high: T.high, avg: T.avg,
    avgRange: rgT.avgRange, avgRangePct: rgT.avgRangePct, histDays: rgT.histDays,
  };
  dayChange(m.tot);
  totalDayChange(m);
  m.totalValue = m.tot.value;
  m.companies.forEach((c) => { c.weight = m.totalValue ? c.value / m.totalValue : null; });
  m.byTk = new Map(m.companies.map((c) => [c.tk, c]));
  m.weeks = (data.weeks || []).filter((w) => isNum(w.accountValue)).map((w) => Object.assign({}, w, { t: parse(w.date) }));
  const lw = m.weeks[m.weeks.length - 1];
  if (m.tot.base && m.tot.base.kind === 'open' && !m.tot.fromPositions && lw && isNum(lw.cash) && m.lastT && lw.t < dayStart(m.lastT) && dayStart(m.lastT) - lw.t <= 4 * DAY) {
    const prevInv = lw.accountValue - lw.cash;
    if (prevInv > 0 && Math.abs(m.tot.value / prevInv - 1) <= MAX_DAY_MOVE) {
      m.tot.change = m.tot.value - prevInv;
      m.tot.changePct = m.tot.value / prevInv - 1;
      m.tot.base = { kind: 'week', t: lw.t };
    }
  }
  m.lastWeek = lw || null;
  // Vrij saldo: van de laatste meting als die er is, anders uit de weekmeting
  const cn = data.cashNow;
  const cnT = cn && cn.at ? new Date(cn.at).getTime() : null;
  if (cn && isNum(cn.cash) && isNum(cnT) && (!lw || cnT >= lw.t)) { m.cash = cn.cash; m.cashAt = cnT; m.cashParts = cn.parts || null; m.cashT212 = isNum(cn.t212) ? cn.t212 : null; }
  else { m.cash = lw && isNum(lw.cash) ? lw.cash : null; m.cashAt = lw ? lw.t : null; m.cashParts = null; m.cashT212 = null; }
  m.accountNow = m.totalValue + (m.cash || 0);
  // Netto gestort en resultaat van nu; een oudere Worker geeft alleen de weekmeting
  m.netDep = cn && isNum(cn.dep) ? cn.dep : lw && isNum(lw.netDeposits) ? lw.netDeposits : null;
  m.result = isNum(m.netDep) ? m.accountNow - m.netDep : null;
  m.resultPct = m.netDep > 0 ? m.result / m.netDep : null;
  // De weekmetingen plus wat er sinds de laatste week gestort is, voor alles wat stortingen optelt
  const nieuw = lw && isNum(m.netDep) && isNum(lw.netDeposits) ? m.netDep - lw.netDeposits : 0;
  m.weeksNow = Math.abs(nieuw) >= 0.01 ? m.weeks.concat([{ t: Math.max(Date.now(), lw.t + HOUR), date: new Date().toISOString(), accountValue: m.accountNow, netDeposits: m.netDep, newDeposits: nieuw, cash: m.cash }]) : m.weeks;
  // Verloop van het vrije saldo, bij elke meting bijgehouden zodra het verandert: [tijd in ms, saldo]
  // Stortingen en opnames met hun tijdstip (Worker, kv deposits): storting positief, opname negatief
  m.deposits = (((data.ext2 || {}).deposits) || []).filter((x) => Array.isArray(x) && isNum(x[0]) && isNum(x[1]) && x[1] !== 0).map((x) => ({ t: x[0], v: x[1] })).sort((a, b) => a.t - b.t);
  m.cashHist = cn && Array.isArray(cn.hist) ? cn.hist.filter((h) => Array.isArray(h) && isNum(h[0]) && isNum(h[1])).map((h) => ({ t: h[0], c: h[1] })).sort((a, b) => a.t - b.t) : [];
  m.bench = findBench(m.companies);
  const allT = seriesOf(TOTAL).daily;
  m.since = allT.length ? allT[0].t : m.lastT;
  m.canImport = !demo && isWorker();
  m.ev = deriveEvents(data.events, m);
  m.tx = deriveOrders(data.orders, m);
  m.settings = demo ? demoSettings() : Object.assign({}, data.settings || {});
  m.mk = deriveMarket(data.market, m);
  return m;
}

// Uur- en dagreeksen uit alle bronnen samen: dagtabel, uurtabel en de metingen per 10 minuten
function seriesOf(tk) {
  if (M.series.has(tk)) return M.series.get(tk);
  const intra = M.intra.get(tk) || [], hrs = M.hours.get(tk) || [], dys = M.days.get(tk) || [];
  const agg = (vals) => ({ open: vals[0], close: vals[vals.length - 1], low: Math.min(...vals), high: Math.max(...vals) });

  const hourly = new Map();
  hrs.forEach((h) => hourly.set(hourStart(h.t), { t: hourStart(h.t), v: h.close }));
  const fromIntra = new Map();
  intra.forEach((p) => { const k = hourStart(p.t); if (!hourly.has(k) || fromIntra.has(k)) { hourly.set(k, { t: k, v: p.v }); fromIntra.set(k, true); } });

  const daily = new Map();
  dys.forEach((d) => daily.set(dayKey(d.t), { t: dayStart(d.t), open: d.open, close: d.close, low: d.low, high: d.high }));
  const byDay = (pts, f) => { const g = new Map(); pts.forEach((p) => { const k = dayKey(p.t); if (daily.has(k)) return; if (!g.has(k)) g.set(k, []); g.get(k).push(f(p)); }); return g; };
  const iDays = byDay(intra, (p) => p.v);
  const hDays = byDay(hrs, (h) => h);
  iDays.forEach((vals, k) => { const o = agg(vals); daily.set(k, Object.assign({ t: dayStart(intra.find((p) => dayKey(p.t) === k).t) }, o)); });
  hDays.forEach((list, k) => {
    if (daily.has(k)) return;
    daily.set(k, { t: dayStart(list[0].t), open: list[0].open, close: list[list.length - 1].close, low: Math.min(...list.map((h) => h.low)), high: Math.max(...list.map((h) => h.high)) });
  });

  const s = {
    hourly: [...hourly.values()].sort((a, b) => a.t - b.t),
    daily: [...daily.values()].filter((d) => isNum(d.close)).sort((a, b) => a.t - b.t),
  };
  M.series.set(tk, s);
  return s;
}

// Wijziging van vandaag: tegen het slot van de vorige handelsdag als dat er is, anders sinds de eerste meting
// Bij een positie telt alleen de koersbeweging: wat je vandaag bijkocht of verkocht, telt niet als winst of verlies.
function dayChange(o) {
  const s = seriesOf(o.tk);
  const tk0 = M.lastT == null ? null : dayKey(M.lastT);
  const prev = s.daily.filter((d) => dayKey(d.t) !== tk0 && d.t < (M.lastT || 0)).pop();
  const intra = M.intra.get(o.tk) || [];
  const todayPts = intra.filter((p) => dayKey(p.t) === tk0);
  const allDaily = s.daily;
  o.ath = allDaily.length ? Math.max(...allDaily.map((d) => d.high)) : o.high;
  o.atl = allDaily.length ? Math.min(...allDaily.map((d) => d.low)) : o.low;
  o.histDays = allDaily.length;
  if (o.tk !== TOTAL && todayPts.length && isNum(o.value)) {
    // Laatste meting van de vorige handelsdag (hoogstens vier dagen terug) plus de metingen van vandaag, zonder aan- en verkopen
    const from = dayStart(M.lastT);
    const before = intra.filter((p) => p.t < from && p.t >= from - 4 * DAY).pop();
    const pts = (before ? [before] : []).concat(todayPts);
    const W = pts.length >= 2 ? withoutTrades(o.tk, pts).pts : pts;
    const a = W[0], b = W[W.length - 1];
    if (a && b && a.v > 0 && b.v > 0) {
      const pct = b.v / a.v - 1;
      if (Math.abs(pct) <= MAX_DAY_MOVE) {
        o.changePct = pct;
        o.change = o.value - o.value / (1 + pct);
        o.base = before && a.t === before.t ? { kind: 'close', t: dayStart(before.t) } : { kind: 'open', t: a.t };
        return;
      }
    }
  }
  if (prev && prev.close > 0 && isNum(o.value) && Math.abs(o.value / prev.close - 1) <= MAX_DAY_MOVE) {
    o.change = o.value - prev.close;
    o.changePct = o.value / prev.close - 1;
    o.base = { kind: 'close', t: prev.t };
  } else {
    o.base = { kind: 'open', t: todayPts.length ? todayPts[0].t : null };
  }
}

// Dagwijziging van het totaal: de som van de posities, zodat aan- en verkopen (en geld van je vrije saldo) niet meetellen
function totalDayChange(m) {
  const list = m.companies.filter((c) => isNum(c.change) && isNum(c.value));
  if (!list.length || list.length < m.companies.length * 0.8) return;
  const change = sum(list.map((c) => c.change));
  const before = sum(list.map((c) => c.value)) - change;
  if (!(before > 0)) return;
  m.tot.change = change;
  m.tot.changePct = change / before;
  m.tot.fromPositions = true;
  const close = list.every((c) => c.base && c.base.kind === 'close');
  const ts = list.map((c) => c.base && c.base.t).filter(isNum);
  m.tot.base = close && ts.length ? { kind: 'close', t: Math.max(...ts) } : { kind: 'open', t: ts.length ? Math.min(...ts) : null };
}

function baseText(o) {
  if (!o.base) return '';
  if (o.base.kind === 'close') return 'sinds het slot van ' + fD.format(o.base.t);
  if (o.base.kind === 'week') return 'sinds de weekmeting van ' + fD.format(o.base.t);
  if (!o.base.t) return 'sinds de opening';
  const d = new Date(o.base.t);
  return d.getHours() * 60 + d.getMinutes() <= 8 * 60 + 30 ? 'sinds de opening om ' + fHM.format(o.base.t) : 'sinds de eerste meting om ' + fHM.format(o.base.t);
}

const BENCHES = [
  ['S&P 500', /^(VUAG|VUSA|CSPX|SXR8|IUSA|SPY|VOO|IVV)$/, /s&p ?500/i],
  ['Nasdaq 100', /^(SXRV|EQQQ|CNDX|EQAC|QQQ)$/, /nasdaq/i],
  ['MSCI World', /^(IWDA|SWDA|EUNL|VWRL|VWCE|VWRA)$/, /msci world|all-world|ftse all/i],
];
function findBench(list) {
  for (const [label, re, nameRe] of BENCHES) {
    const c = list.find((x) => re.test(x.tk)) || list.find((x) => nameRe.test(x.name));
    if (c) return { label, c };
  }
  return null;
}

const itemOf = (tk) => (tk === TOTAL ? M.tot : M.byTk.get(tk));

// Punten voor een grafiek over een periode
function seriesFor(tk, range) {
  const intra = M.intra.get(tk) || [];
  if (range === 'today') { const k = M.lastT == null ? null : dayKey(M.lastT); return intra.filter((p) => dayKey(p.t) === k); }
  if (range === '3d') { const ks = [...new Set(intra.map((p) => dayKey(p.t)))].slice(-3); return intra.filter((p) => ks.includes(dayKey(p.t))); }
  const s = seriesOf(tk);
  // Te weinig punten op deze schaal: val terug op de fijnere metingen
  if (range === '1w') { const from = (M.lastT || Date.now()) - 7 * DAY; const h = s.hourly.filter((p) => p.t >= from); return h.length >= 3 ? h : intra; }
  if (range === '1m') { const from = (M.lastT || Date.now()) - 30 * DAY; const h = s.hourly.filter((p) => p.t >= from); return h.length >= 3 ? h : intra; }
  if (range === 'ytd' || range === '1y') {
    const from = range === 'ytd' ? new Date(new Date(M.lastT || Date.now()).getFullYear(), 0, 1).getTime() : (M.lastT || Date.now()) - 365 * DAY;
    const d = s.daily.filter((x) => x.t >= from).map((x) => ({ t: x.t, v: x.close }));
    if (d.length >= 3) return d;
  }
  if (s.daily.length >= 3) return s.daily.map((d) => ({ t: d.t, v: d.close }));
  return s.hourly.length >= 3 ? s.hourly : intra;
}

function coverageNote(range, pts) {
  if (!pts.length || M.lastT == null) return '';
  const first = pts[0].t;
  let short;
  if (range === 'today') short = first > dayStart(M.lastT) + (8 * 60 + 40) * 60000;
  else if (range === '3d') short = M.intraDays < 3;
  else if (range === '1w') short = first > M.lastT - 6 * DAY;
  else if (range === '1m') short = first > M.lastT - 28 * DAY;
  else short = first > M.lastT - 60 * DAY;
  if (!short) return '';
  const txt = range === 'all'
    ? 'Gemeten sinds ' + fD.format(first) + '.'
    : 'Er zijn metingen vanaf ' + fDT.format(first) + ', dus deze periode is nog korter dan gekozen.';
  return txt + (M.canImport && !M.weeks.length ? ' Je eerdere gegevens uit de Google Sheet kun je overnemen via Instellingen.' : '');
}

// Reeks als procentuele groei, sprongen door aan- of verkopen overgeslagen
function indexed(pts) {
  let idx = 1;
  return pts.map((p, i) => {
    if (i && pts[i - 1].v > 0) { const r = p.v / pts[i - 1].v - 1; if (Math.abs(r) <= MAX_STEP_MOVE) idx *= 1 + r; }
    return { t: p.t, v: idx - 1 };
  });
}

// Aan- en verkopen uit de waardelijn van één positie halen. Elke stap telt alleen de koersbeweging;
// eerdere punten worden teruggerekend vanaf de waarde nu, alsof je de huidige positie al die tijd had.
// Een order wordt afgetrokken van de stap waarin hij valt (of een van de twee daarna, de meting loopt
// soms achter). Zonder ordergegevens telt een sprong groter dan normaal als aan- of verkoop.
function withoutTrades(tk, raw) {
  let pts = raw;
  const z = pts.reduce((k, p, i) => (isNum(p.v) && p.v > 0 ? k : i), -1);
  if (z >= 0) pts = pts.slice(z + 1); // geen positie (of geen meting): de lijn begint daarna
  const n = pts.length;
  if (n < 2) return { pts, adj: z >= 0 };
  const flow = new Array(n).fill(0), has = new Array(n).fill(false);
  // Gewone afstand tussen twee punten; dagpunten hebben het begin van de dag als tijd, dus daar mag de stap vóór de order ook
  const gaps = pts.slice(1).map((p, i) => p.t - pts[i].t).sort((a, b) => a - b);
  const gap = gaps[gaps.length >> 1];
  const before = gap > 12 * HOUR ? DAY : 0, after = Math.max(2 * gap, 30 * 60000);
  // Aantal stuks bekend bij beide metingen: het verschil is een aan- of verkoop tegen de koers van dat moment
  const known = new Array(n).fill(false);
  for (let k = 1; k < n; k++) {
    const qa = pts[k - 1].q, qb = pts[k].q;
    if (!(qa > 0 && qb > 0)) continue;
    known[k] = true;
    if (Math.abs(qb - qa) > 1e-9 * Math.max(qa, qb)) { flow[k] = (qb - qa) * pts[k].v / qb; has[k] = true; }
  }
  const tx = M.tx && M.tx.has ? (M.tx.byTk.get(tk) || []).filter((x) => (!x.kind || x.kind === 'TRADE') && isNum(x.net) && x.net > 0) : [];
  tx.forEach((x) => {
    const f = x.side === 'SELL' ? -x.net : x.net;
    let best = -1, err = Infinity;
    for (let k = 1; k < n; k++) {
      if (known[k] || pts[k].t < x.t - before || pts[k - 1].t > x.t + after) continue;
      const e = Math.abs(pts[k].v - pts[k - 1].v - flow[k] - f);
      if (e < err) { err = e; best = k; }
    }
    // Alleen als de order de sprong ook verklaart; anders (bijvoorbeeld een order op de eerste dag) niets doen
    if (best < 0 || err >= Math.abs(pts[best].v - pts[best - 1].v - flow[best])) return;
    flow[best] += f; has[best] = true;
  });
  const r = new Array(n).fill(0);
  let adj = z >= 0;
  for (let i = 1; i < n; i++) {
    const a = pts[i - 1].v, b = pts[i].v;
    const lim = pts[i].t - pts[i - 1].t > 12 * HOUR ? MAX_DAY_MOVE : MAX_STEP_MOVE;
    let x = (b - flow[i]) / a - 1;
    if (has[i]) adj = true;
    if (!isFinite(x) || Math.abs(x) > lim) { x = 0; adj = true; }
    r[i] = x;
  }
  if (!adj) return { pts, adj: false };
  const out = new Array(n);
  out[n - 1] = { t: pts[n - 1].t, v: pts[n - 1].v };
  for (let i = n - 1; i > 0; i--) out[i - 1] = { t: pts[i - 1].t, v: out[i].v / (1 + r[i]) };
  return { pts: out, adj: true };
}
// Koerslijn van een positie zonder de sprongen van aan- en verkopen
const marketSeries = (tk, range) => withoutTrades(tk, seriesFor(tk, range)).pts;
// ---------- Vrij saldo door de tijd (grote grafiek: beleggingen plus vrij saldo) ----------
// Sinds de Worker het saldo bij elke meting bijhoudt (cashNow.hist), is dat verloop leidend: het saldo verandert op
// dezelfde meting als je beleggingen, dus een aan- of verkoop geeft geen sprong. Daarvóór wordt het teruggerekend:
// de weekmetingen zijn ankers en daartussen verandert het saldo met je aan- en verkopen, op het tijdstip van de order.
// Wat de orders niet verklaren (storting, opname, dividend, rente) komt vlak vóór de eerste aankoop die er anders niet
// van betaald had kunnen worden, en anders bij de weekmeting (daar staat ook het speldje van de storting). Vóór de
// eerste weekmeting: terug langs de orders, nooit onder nul (wat ontbrak, was toen nog niet gestort).
function cashModel() {
  if (M._cash !== undefined) return M._cash;
  M._cash = null;
  if (!isNum(M.cash)) return null;
  const H = M.cashHist || [];
  const end = H.length ? H[0] : { t: isNum(M.cashAt) ? M.cashAt : (M.lastT || Date.now()), c: M.cash };
  // Aan- en verkopen en, als die bekend zijn, stortingen en opnames met hun tijdstip
  const trades = (M.tx && M.tx.has ? M.tx.trades.filter((x) => isNum(x.t) && isNum(x.net) && x.net > 0 && x.t <= end.t)
    .map((x) => ({ t: x.t, d: x.side === 'SELL' ? x.net : -x.net })) : [])
    .concat((M.deposits || []).filter((x) => x.t <= end.t).map((x) => ({ t: x.t, d: x.v })))
    .sort((a, b) => a.t - b.t);
  const anchors = M.weeks.filter((w) => isNum(w.cash) && w.t < end.t).map((w) => ({ t: w.t, c: w.cash })).concat([end]);
  const ev = [];   // saldoveranderingen vóór het verloop van de Worker: { t, d }
  // Vóór het eerste anker: terug langs de orders, met een storting waar het saldo anders onder nul zou komen
  const a0 = anchors[0];
  let c = a0.c;
  trades.filter((x) => x.t <= a0.t).reverse().forEach((x) => {
    ev.push(x);
    c -= x.d;
    if (c < 0) { ev.push({ t: x.t - 1, d: -c }); c = 0; }
  });
  const c0 = c;
  for (let i = 1; i < anchors.length; i++) {
    const A = anchors[i - 1], B = anchors[i], last = i === anchors.length - 1;
    const seg = trades.filter((x) => x.t > A.t && x.t <= B.t);
    const rest = B.c - A.c - sum(seg.map((x) => x.d));
    let at = last ? A.t + 1 : B.t;
    if (rest > 0) {
      // Er kwam in deze periode geld bij dat de orders niet verklaren: dat staat er vóór de eerste aankoop waarbij het
      // saldo anders onder nul zou komen (al is het een paar cent: anders springt de lijn bij die aankoop)
      let run = A.c;
      const need = seg.find((x) => { run += x.d; return run < -0.005; });
      if (need) at = need.t - 1;
    }
    seg.forEach((x) => ev.push(x));
    if (Math.abs(rest) >= 0.01) ev.push({ t: at, d: rest });
  }
  ev.sort((x, y) => x.t - y.t);
  let run = c0;
  const steps = ev.map((e) => { run += e.d; return { t: e.t, c: run }; });
  // Na het eerste punt van de Worker: zijn eigen verloop, en als laatste het saldo van de laatste meting
  H.forEach((h) => steps.push({ t: h.t, c: h.c }));
  const tl = steps.length ? steps[steps.length - 1].t : -Infinity;
  if (isNum(M.cashAt) && M.cashAt > tl) steps.push({ t: M.cashAt, c: M.cash });
  const at = (t) => {
    let lo = 0, hi = steps.length - 1, k = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (steps[mid].t <= t) { k = mid; lo = mid + 1; } else hi = mid - 1; }
    return Math.max(0, k < 0 ? c0 : steps[k].c);
  };
  M._cash = { at, fromHist: H.length ? H[0].t : null };
  return M._cash;
}
// Stortingen en opnames op het moment dat ze in het gemeten saldo staan. Trading 212 zet het tijdstip van een storting soms
// uren vóór of na dat moment; dan zou de lijn eerst zakken en daarna pieken. Staat het geld al in het saldo maar nog niet in
// de transacties, dan telt die sprong zolang als storting (hoogstens drie dagen, daarna is het gewoon rendement).
function depositFlows() {
  if (M._flows) return M._flows;
  const D = M.deposits || [], H = M.cashHist || [];
  M._flows = D;
  if (!D.length || H.length < 2) return D;
  const trades = (M.tx && M.tx.trades) || [], near = 5 * DAY;
  // Sprongen in het saldo, zonder de aan- en verkopen van het half uur ervoor
  const jumps = H.slice(1).map((h, i) => {
    const from = Math.max(H[i].t, h.t - HOUR / 2);
    return { t: h.t, used: false, d: h.c - H[i].c - sum(trades.filter((x) => isNum(x.net) && x.t > from && x.t <= h.t).map((x) => (x.side === 'SELL' ? x.net : -x.net))) };
  }).filter((j) => Math.abs(j.d) >= 1);
  let open = false;   // een recente storting zonder eigen sprong: dan niets bijraden, anders telt hij dubbel
  const last = isNum(M.lastT) ? M.lastT : H[H.length - 1].t;
  const out = D.map((x) => {
    if (x.t < H[0].t) return x;
    const best = jumps.filter((j) => !j.used && Math.abs(j.d - x.v) <= Math.max(1, Math.abs(x.v) * 0.01) && Math.abs(j.t - x.t) <= near)
      .sort((p, q) => Math.abs(p.t - x.t) - Math.abs(q.t - x.t))[0];
    if (!best) { if (x.t > last - near) open = true; return x; }
    best.used = true;
    return { t: best.t, v: x.v };
  });
  const intra = M.intra.get(TOTAL) || [];
  if (!open) jumps.forEach((j) => {
    if (j.used || j.t < last - 3 * DAY || Math.abs(j.d) < Math.max(10, 0.01 * (M.totalValue + (M.cash || 0)))) return;
    // Bewogen je beleggingen de andere kant op, dan is het een aan- of verkoop die nog niet in de orders staat
    const i = intra.findIndex((p) => p.t >= j.t);
    if (i < 1 || intra.slice(i, i + 2).some((p) => (p.v - intra[i - 1].v) * Math.sign(j.d) < -Math.abs(j.d) / 2)) return;
    out.push({ t: j.t, v: j.d, pending: true });
  });
  M._flows = out.sort((a, b) => a.t - b.t);
  return M._flows;
}
// Tot welk moment het saldo in een punt van de lijn meetelt (withCash): een uurpunt loopt tot het eind van dat uur
const cashSeen = (p) => (isNum(p.s) ? p.s : p.t);
// Netto gestort op een tijdstip: de weekmeting ervoor (of de eerste), bijgewerkt met de stortingen en opnames
// met tijdstip daartussen. Zonder weekmetingen alleen de stortingen zelf.
function netDepAt(t) {
  const W = M.weeks.filter((w) => isNum(w.netDeposits));
  const D = depositFlows();
  const sumD = (a, b) => D.reduce((s, x) => (x.t > a && x.t <= b ? s + x.v : s), 0);
  // De Worker houdt het bedrag van nu en alle stortingen bij: dan terugrekenen
  if (D.length && data.cashNow && isNum(data.cashNow.dep)) return M.netDep + sum(D.filter((x) => x.pending).map((x) => x.v)) - sumD(t, Infinity);
  if (!W.length) return D.length ? sumD(-Infinity, t) : null;
  let w = null;
  for (const x of W) { if (x.t <= t) w = x; else break; }
  if (w) return w.netDeposits + sumD(w.t, t);
  return W[0].netDeposits - sumD(t, W[0].t);
}
// Stortingen min opnames tussen twee tijdstippen (a uitgesloten, b inbegrepen)
function depositsBetween(a, b) {
  const D = depositFlows();
  // Met stortingen met tijdstip als die er zijn (de Worker bewaart ze allemaal); anders via netto gestort uit de weekmetingen
  if (D.length) return D.reduce((s, x) => (x.t > a && x.t <= b ? s + x.v : s), 0);
  const na = netDepAt(a), nb = netDepAt(b);
  return isNum(na) && isNum(nb) ? nb - na : 0;
}
// Duur van één punt in een reeks (een dag- of uurpunt toont de stand aan het eind ervan)
function ptSpan(pts) {
  if (pts.length < 2) return 0;
  const g = pts.slice(1).map((p, i) => p.t - pts[i].t).sort((a, b) => a - b)[(pts.length - 1) >> 1];
  return g >= 20 * HOUR ? DAY : g >= 50 * 60000 ? HOUR : 0;
}
// Vrij saldo optellen bij een reeks van je beleggingen; zonder bekend saldo blijft de reeks zoals hij is
// Het saldo op de laatste meting van dat uur of die dag (elke 10 minuten): een verkoop daarna telt pas in het volgende punt
function withCash(pts, span) {
  const K = cashModel();
  if (!K || !pts.length) return pts;
  const sp = span == null ? ptSpan(pts) : span;
  const cap = isNum(M.lastT) ? M.lastT : Infinity;
  return pts.map((p) => {
    if (!isNum(p.v)) return p;
    const s = Math.max(p.t, Math.min(p.t + sp - 10 * 60e3, cap));
    return Object.assign({}, p, { v: Math.round((p.v + K.at(s)) * 100) / 100, s });
  });
}

// Lijn van de grote grafiek: je beleggingen plus je vrije saldo. Een aan- of verkoop verschuift alleen geld tussen die
// twee, dus de lijn springt daar niet; een storting of opname wel. Zonder bekend saldo: voor vandaag en 3 dagen de som
// van je huidige posities, elk zonder aan- en verkopen, en voor langere periodes de waarde van je beleggingen zelf.
function heroSeries(range) {
  const raw = seriesFor(TOTAL, range);
  const cash = !!cashModel();
  // Lange periodes: vóór de eerste meting de teruggerekende waarde (js/21-overzicht.js), gemarkeerd met est
  if ((range === 'ytd' || range === '1y' || range === 'all') && typeof heroHistory === 'function') {
    let H = null;
    try { H = heroHistory(); } catch (e) { H = null; }
    if (H && raw.length && H.pts.length) {
      const from = range === 'ytd' ? new Date(new Date(M.lastT || Date.now()).getFullYear(), 0, 1).getTime() : range === '1y' ? (M.lastT || Date.now()) - 365 * DAY : -Infinity;
      const est = H.pts.filter((p) => p.t >= from && p.t < raw[0].t);
      if (est.length) return cash ? withCash(est, DAY).concat(withCash(raw)) : est.concat(raw);
    }
  }
  if (cash) return withCash(raw);
  if ((range !== 'today' && range !== '3d') || raw.length < 2 || !M.companies.length) return raw;
  const lines = M.companies.map((c) => marketSeries(c.tk, range)).filter((pts) => pts.length);
  if (!lines.length) return raw;
  // Per positie de waarde op elk tijdstip; vóór de eerste meting de eerste waarde, en mist er een meting, dan de vorige
  const at = lines.map(() => 0);
  const out = raw.map((p) => ({ t: p.t, v: sum(lines.map((pts, j) => {
    while (at[j] + 1 < pts.length && pts[at[j] + 1].t <= p.t) at[j]++;
    return pts[at[j]].v;
  })) }));
  return out.every((p) => p.v > 0) ? out : raw;
}

// ---------- Nog niet compleet (idee 234) ----------
// Een aan- of verkoop die al in je aantal stukken zit maar nog niet in de orders, zou als dagwinst of -verlies tellen.
// Het verschil in stukken maal de koers van dat moment telt dan als geldstroom, en de dag is voorlopig tot de orders er
// zijn. Uitkomst: dag -> Map van ticker naar bedrag (koop +, verkoop -). Alleen dagen met eigen metingen (de laatste drie).
function openOrders() {
  if (M._open) return M._open;
  M._open = new Map();
  const days = [...new Set((M.intra.get(TOTAL) || []).map((p) => dayKey(p.t)))];
  if (!M.tx || !M.tx.has || days.length < 2) return M._open;
  M.intra.forEach((pts, tk) => {
    if (tk === TOTAL) return;
    const last = new Map();
    pts.forEach((p) => { if (p.q > 0 && p.v > 0) last.set(dayKey(p.t), p); });
    if (!last.size) return;
    days.forEach((d, i) => {
      if (!i) return;
      const a = last.get(days[i - 1]), b = last.get(d), p = b || a;
      if (!p) return;
      const known = sum((M.tx.byTk.get(tk) || []).filter((x) => dayKey(x.t) === d).map((x) => (x.side === 'SELL' ? -1 : 1) * (x.qty || 0)));
      const dq = (b ? b.q : 0) - (a ? a.q : 0), miss = dq - known, eurs = miss * p.v / p.q;
      // Zelfde kant op als je stukken veranderden, en groot genoeg om te merken (afronding van fracties telt niet)
      if (!(miss * dq > 0) || Math.abs(miss) <= 0.005 * p.q || Math.abs(eurs) < 1) return;
      if (!M._open.has(d)) M._open.set(d, new Map());
      M._open.get(d).set(tk, eurs);
    });
  });
  return M._open;
}
// Zit deze dag nog vol met orders die niet binnen zijn? Voor één positie of alles samen
const dayOpen = (tk, key) => { const o = openOrders().get(key); return !!o && (tk === TOTAL || o.has(tk)); };
// Geldstromen per dag aanvullen met wat nog niet in de orders staat
function addOpen(tk, flows) {
  openOrders().forEach((o, d) => { const v = tk === TOTAL ? sum([...o.values()]) : o.get(tk); if (v) flows.set(d, (flows.get(d) || 0) + v); });
  return flows;
}
function openNote() {
  const ds = [...openOrders().keys()];
  return ds.length ? 'Voorlopig: nog niet alle orders van ' + (ds.length > 1 ? 'de laatste dagen' : M.isToday && ds[0] === dayKey(M.lastT) ? 'vandaag' : 'die dag') + ' zijn binnen. Tot dan telt de dag niet mee als beste of slechtste.' : '';
}

// ---------- Statistiek ----------
// Geld dat op een dag in of uit een positie ging door aan- en verkopen (bij TOTAAL: alle posities)
function tradeFlowByDay(tk) {
  const f = new Map();
  if (!M.tx || !M.tx.has) return f;
  const list = tk === TOTAL ? M.tx.list : (M.tx.byTk.get(tk) || []);
  list.forEach((x) => {
    if ((x.kind && x.kind !== 'TRADE') || !isNum(x.net) || !(x.net > 0)) return;
    const k = dayKey(x.t);
    f.set(k, (f.get(k) || 0) + (x.side === 'SELL' ? -x.net : x.net));
  });
  return addOpen(tk, f);
}
function dailyReturns(tk) {
  const d = seriesOf(tk).daily;
  const k0 = M.lastT == null ? null : dayKey(M.lastT);
  const flow = tradeFlowByDay(tk);
  const out = [];
  d.forEach((x, i) => {
    let pct = null;
    const p = d[i - 1];
    // Een aankoop maakt de positie groter zonder dat de koers stijgt: dat bedrag telt niet mee
    const fl = flow.get(dayKey(x.t)) || 0;
    if (p && p.close > 0) { const r = (x.close - fl) / p.close - 1; if (Math.abs(r) <= MAX_DAY_MOVE) pct = r; }
    if (pct == null && x.open > 0) { const r = x.close / x.open - 1; if (Math.abs(r) <= MAX_DAY_MOVE) pct = r; }
    if (pct != null) out.push({ t: x.t, pct, today: dayKey(x.t) === k0, open: dayOpen(tk, dayKey(x.t)) });
  });
  // Vandaag gelijk aan de wijziging bovenaan de pagina
  const it = itemOf(tk);
  const last = out[out.length - 1];
  if (it && last && last.today && isNum(it.changePct)) last.pct = it.changePct;
  return out;
}

function statsFor(tk) {
  const r = dailyReturns(tk);
  const ps = r.map((d) => d.pct);
  let streak = 0, dir = 0;
  for (let i = r.length - 1; i >= 0; i--) {
    const s = Math.sign(r[i].pct);
    if (!s) break;
    if (!dir) dir = s;
    if (s !== dir) break;
    streak++;
  }
  const vast = r.filter((d) => !d.open), enough = vast.length >= MIN_DAYS_BEST;   // een voorlopige dag is geen record
  const best = enough ? vast.reduce((b, d) => (!b || d.pct > b.pct ? d : b), null) : null;
  const worst = enough ? vast.reduce((b, d) => (!b || d.pct < b.pct ? d : b), null) : null;
  let corr = null, beta = null;
  if (tk !== TOTAL) {
    const tm = new Map(dailyReturns(TOTAL).map((d) => [dayKey(d.t), d.pct]));
    const pairs = r.map((d) => [d.pct, tm.get(dayKey(d.t))]).filter((p) => isNum(p[1]));
    if (pairs.length >= MIN_DAYS_CORR) {
      const mx = mean(pairs.map((p) => p[0])), my = mean(pairs.map((p) => p[1]));
      let sxy = 0, sxx = 0, syy = 0;
      pairs.forEach(([x, y]) => { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; });
      if (sxx > 0 && syy > 0) { corr = sxy / Math.sqrt(sxx * syy); beta = sxy / syy; }
    }
  }
  return {
    returns: r, n: r.length, up: ps.filter((p) => p > 0).length, down: ps.filter((p) => p < 0).length,
    streak, dir, best, worst, sd: r.length >= MIN_DAYS_SD ? stdev(ps) : null, corr, beta,
  };
}

const tooFew = (n, min) => 'Nog te weinig gegevens: ' + days(n) + ' gemeten, ' + min + ' nodig';

// Toeval of patroon? Het gemiddelde met een 95%-interval (t-verdeling). Bij minder dan OBS_MIN waarnemingen geen
// gemiddelde. vaag: nul ligt in het interval, dus het kan toeval zijn.
const OBS_MIN = 8;
function meanCi(a) {
  const n = a.length;
  if (n < OBS_MIN) return { n, v: null, lo: null, hi: null, vaag: true };
  // Grenswaarde van de t-verdeling, benaderd vanuit de normale verdeling (fout onder 0,1% vanaf 7 vrijheidsgraden)
  const z = 1.959964, d = n - 1;
  const t = z + (z ** 3 + z) / (4 * d) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * d ** 2) + (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / (384 * d ** 3);
  const v = mean(a), m = t * stdev(a) / Math.sqrt(n);
  return { n, v, lo: v - m, hi: v + m, vaag: v - m <= 0 && v + m >= 0 };
}
const ciText = (x) => 'waarschijnlijk tussen ' + spct(x.lo) + ' en ' + spct(x.hi) + (x.vaag ? ', dus dit kan toeval zijn' : '');

function hourPattern(tk) {
  const by = new Map();
  (M.hours.get(tk) || []).forEach((h) => {
    if (!(h.open > 0) || !isNum(h.close)) return;
    const pct = (h.close - h.open) / h.open;
    if (Math.abs(pct) > 0.1) return;
    const hr = new Date(h.t).getHours();
    if (!by.has(hr)) by.set(hr, []);
    by.get(hr).push(pct);
  });
  const out = [];
  for (let hr = 8; hr <= 22; hr++) out.push(Object.assign({ hr }, meanCi(by.get(hr) || [])));
  return out;
}

function weekdayPattern(returns) {
  const names = ['maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag'];
  return names.map((nm, i) => {
    const a = returns.filter((d) => new Date(d.t).getDay() === i + 1).map((d) => d.pct);
    return Object.assign({ nm, short: nm.slice(0, 2) }, meanCi(a));
  });
}

function corrText(c, n) {
  if (!isNum(c)) return n < MIN_DAYS_CORR ? 'na ' + MIN_DAYS_CORR + ' dagen' : '–';
  const w = c >= 0.7 ? 'sterk' : c >= 0.4 ? 'matig' : c >= 0.1 ? 'zwak' : c > -0.1 ? 'geen' : 'tegengesteld';
  return w + ' (' + N2.format(c) + ')';
}

function streakText(s) {
  if (!s.streak) return 'Nog geen reeks';
  return s.streak + (s.streak === 1 ? ' dag ' : ' dagen ') + (s.dir > 0 ? 'gestegen' : 'gedaald') + (s.streak > 1 ? ' op rij' : '');
}
