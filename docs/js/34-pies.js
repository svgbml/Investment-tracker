/* Investeringstracker – Eigen pies: een vaste verdeling over aandelen, met gewone posities in plaats van een Trading 212-pie
 * Een pie is een lijst aandelen met een doelgewicht (samen 100%). De stukken staan als gewone posities bij Trading 212;
 * de site houdt per pie bij hoeveel stuks erbij horen (settings.prefs.pies, via savePrefsSafe). Kopen, verkopen en
 * herbalanceren worden losse orders via dezelfde weg als het orderscherm (js/20-handel.js): eerst een overzicht, dan
 * bevestigen, en elke order binnen je grenzen per order en per dag. In de oefenmodus gaat alles naar het oefenboek.
 * Bekende pies: je eigen Trading 212-pies, de grootste posities uit 13F-opgaven bij de SEC en de transacties van
 * politici die je volgt (geschat uit de bedragklassen). Backtest: wat de verdeling het afgelopen jaar had gedaan.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

const PIE_MAX = 8, PIE_SLICE_MAX = 30, PIE_MIN_EUR = 1, PIE_GAP_MS = 1500;
const pieUi = { open: null, src: 'all', msg: '', cls: '', pending: null };
const pieList = () => (Array.isArray(userPrefs().pies) ? userPrefs().pies : []).filter((p) => p && Array.isArray(p.slices));
const pieById = (id) => pieList().find((p) => p.id === id) || null;
const pieSym = (s) => String(s || '').trim().toUpperCase().replace(/[^A-Z0-9.\-]/g, '').slice(0, 12);
const pieWait = (ms) => new Promise((r) => setTimeout(r, ms));
const pieRound = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

async function pieSaveList(list) {
  await savePrefsSafe({ pies: list });
  refresh('plan');
}
async function pieSaveOne(P) {
  const list = pieList().map((x) => (x.id === P.id ? P : x));
  if (!list.some((x) => x.id === P.id)) list.push(P);
  await pieSaveList(list);
}

// Gewichten op 100 laten uitkomen (één decimaal), grootste eerst, hoogstens PIE_SLICE_MAX
function pieNormalize(slices) {
  const list = slices.filter((x) => x.s && isNum(x.w) && x.w > 0).sort((a, b) => b.w - a.w).slice(0, PIE_SLICE_MAX);
  const tot = sum(list.map((x) => x.w));
  if (!(tot > 0)) return [];
  const out = list.map((x) => ({ s: x.s, w: pieRound(x.w / tot * 100, 1) }));
  const diff = pieRound(100 - sum(out.map((x) => x.w)), 1);
  if (out.length && diff) out[0].w = pieRound(out[0].w + diff, 1);
  return out;
}

// ---------- Koers per stuk in euro ----------
// Van je eigen positie (zoals Trading 212 hem waardeert), anders uit het bedrijfsprofiel via de wisselkoers
function piePrice(s) {
  const c = M.byTk.get(s) || M.companies.find((x) => M.mk.ok && M.mk.sym(x.tk) === s);
  if (c && c.qty > 0 && isNum(c.value)) return { eur: c.value / c.qty, cur: c.cur || 'EUR', native: isNum(c.priceNative) ? c.priceNative : null, tk: c.tk, held: c.qty, name: c.name };
  const p = M.mk.ok ? M.mk.prof(s) : null;
  if (p && isNum(p.price) && p.price > 0) {
    const fx = fxOn(p.currency || 'USD', Date.now());
    if (fx) return { eur: p.price / fx, cur: p.currency || 'USD', native: p.price, tk: null, held: 0, name: p.name || s };
  }
  return null;
}

// ---------- De stand van een pie ----------
function pieState(P) {
  const others = new Map();
  pieList().forEach((o) => { if (o.id !== P.id) o.slices.forEach((x) => others.set(x.s, (others.get(x.s) || 0) + (Number(x.q) || 0))); });
  const rows = P.slices.map((x) => {
    const px = piePrice(x.s);
    const q = Math.max(0, Number(x.q) || 0);
    // Meer stuks in je pies dan je echt hebt (bijvoorbeeld verkocht in de app): tellen tot wat er is
    const have = px && px.tk ? Math.max(0, px.held - (others.get(x.s) || 0)) : null;
    const qUse = have != null && !paperOn() && !demo ? Math.min(q, have) : q;
    return { s: x.s, w: Number(x.w) || 0, q, qUse, short: have != null && !paperOn() && q > have * 1.0001 + 1e-9, px, name: (px && px.name) || x.s, value: px ? qUse * px.eur : null };
  });
  const value = sum(rows.map((r) => r.value || 0));
  rows.forEach((r) => { r.now = value > 0 && isNum(r.value) ? r.value / value * 100 : 0; r.diff = r.now - r.w; });
  const cost = Number(P.cost) || 0;
  return { rows, value, cost, result: value - cost, drift: rows.length && value > 0 ? Math.max(...rows.map((r) => Math.abs(r.diff))) : 0, short: rows.filter((r) => r.short), noPrice: rows.filter((r) => !r.px) };
}

// ---------- Orders uitrekenen ----------
// kind: buy (bedrag over de doelgewichten), sell (bedrag of alles, naar de huidige verdeling),
// rebalance (verkopen wat te groot is en kopen wat te klein is), topup (alleen kopen, eerst wat achterloopt)
function piePlan(P, kind, amount) {
  const S = pieState(P);
  const out = [];
  const add = (r, side, eur, qty) => {
    if (!r.px || !(eur >= PIE_MIN_EUR - 1e-9)) return;
    const q = qty != null ? qty : floorQty(eur / r.px.eur, r.px.native);
    if (!(q > 0)) return;
    out.push({ s: r.s, name: r.name, side, eur: pieRound(qty != null ? q * r.px.eur : eur, 2), qty: q, px: r.px, st: '', err: '' });
  };
  if (kind === 'buy') S.rows.forEach((r) => add(r, 'BUY', amount * r.w / 100));
  else if (kind === 'sell') {
    const all = amount === 'all' || !(amount < S.value);
    S.rows.forEach((r) => {
      if (!(r.qUse > 0) || !r.px) return;
      if (all) add(r, 'SELL', r.qUse * r.px.eur, r.qUse);
      else { const part = amount / S.value; add(r, 'SELL', r.value * part, floorQty(r.qUse * part)); }
    });
  } else if (kind === 'rebalance') {
    S.rows.forEach((r) => {
      if (!r.px) return;
      const d = S.value * r.w / 100 - (r.value || 0);
      if (d <= -PIE_MIN_EUR) add(r, 'SELL', -d, Math.min(r.qUse, floorQty(-d / r.px.eur)));
    });
    S.rows.forEach((r) => {
      if (!r.px) return;
      const d = S.value * r.w / 100 - (r.value || 0);
      if (d >= PIE_MIN_EUR) add(r, 'BUY', d);
    });
  } else if (kind === 'topup') {
    const tot = S.value + amount;
    const need = S.rows.map((r) => ({ r, d: Math.max(0, tot * r.w / 100 - (r.value || 0)) }));
    const nsum = sum(need.map((x) => x.d));
    need.forEach((x) => add(x.r, 'BUY', nsum > 0 ? amount * x.d / nsum : amount * x.r.w / 100));
  }
  // Verkopen eerst: dan staat het geld vrij voor de aankopen
  out.sort((a, b) => (a.side === b.side ? b.eur - a.eur : a.side === 'SELL' ? -1 : 1));
  return { orders: out, S, skipped: S.rows.filter((r) => !r.px).map((r) => r.s) };
}

// ---------- Bekende pies ----------
// Bedragklasse uit een melding ("$1,001 - $15,000", "Over $50,000,000") naar het midden
function pieAmountMid(a) {
  const n = String(a || '').match(/[\d,]+/g);
  if (!n) return 0;
  const v = n.map((x) => Number(x.replace(/,/g, ''))).filter(isNum);
  if (!v.length) return 0;
  return /over/i.test(a) ? v[0] : v.length > 1 ? (v[0] + v[1]) / 2 : v[0];
}
// Netto ingeschat bedrag per ticker uit de transacties van de afgelopen 12 maanden (aankopen min verkopen)
function piePolSlices(P) {
  const net = new Map(), names = new Map();
  let opt = 0, rows = 0;
  // Op volgorde van datum: een volledige verkoop zet het bedrag op 0, een latere aankoop telt daarna weer
  const all = (P.items || []).flatMap((it) => it.tx || []).filter((x) => x && x.tk && x.type !== 'E').sort((a, b) => String(a.date).localeCompare(String(b.date)));
  all.forEach((x) => {
    const tk = pieSym(x.tk);
    const v = pieAmountMid(x.amount);
    if (!tk || !v) return;
    rows++;
    if (x.kind === 'OP') opt++;
    names.set(tk, x.asset || tk);
    net.set(tk, x.type === 'S' ? 0 : Math.max(0, (net.get(tk) || 0) + (x.type === 'P' ? v : -v)));
  });
  const slices = [...net.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([s, v]) => ({ s, w: v }));
  return { slices: pieNormalize(slices), opt, rows, names };
}
function pieSources() {
  const X = ext2();
  const out = [];
  const T = X.pies;
  ((T && T.list) || []).forEach((p) => {
    const sl = pieNormalize((p.instruments || []).map((i) => ({ s: pieSym(i.tk), w: (Number(i.target) || 0) * 100 })));
    if (sl.length) out.push({ key: 't212:' + p.id, kind: 't212', name: p.name || 'Pie ' + p.id, by: 'Je pie bij Trading 212', asOf: T.updated ? String(T.updated).slice(0, 10) : '', slices: sl, note: 'Precies de doelgewichten van je Trading 212-pie.' });
  });
  const F = X.f13;
  ((F && F.funds) || []).forEach((f) => {
    const top = (f.top || []).filter((t) => t.tk);
    const sl = pieNormalize(top.map((t) => ({ s: pieSym(t.tk), w: (Number(t.pct) || 0) * 100 })));
    if (!sl.length) return;
    const miss = (f.top || []).length - top.length;
    out.push({ key: 'f13:' + f.cik, kind: 'f13', name: f.label, by: '13F-opgave bij de SEC', asOf: f.period || '', slices: sl,
      note: 'De ' + top.length + ' grootste posities op de peildatum, herschaald naar 100%' + (miss > 0 ? '; ' + miss + ' zonder bekende ticker weggelaten' : '') + '. Opgaven komen tot 45 dagen na het kwartaal.' });
  });
  // cgView: in de demo filtert de site zelf (js/12-nieuws.js)
  const C = typeof cgView === 'function' ? cgView() : X.congress;
  ((C && C.people) || []).forEach((P) => {
    const r = piePolSlices(P);
    if (!r.slices.length) return;
    const last = (P.items || [])[0];
    out.push({ key: 'pol:' + String(P.q || P.name).toLowerCase(), kind: 'pol', name: P.name || P.q, by: 'Transactiemeldingen (Huis of Senaat)', asOf: last ? last.date : '', slices: r.slices,
      note: 'Geschat uit ' + r.rows + ' transacties van de afgelopen 12 maanden: het midden van elke bedragklasse, aankopen min verkopen.' + (r.opt ? ' ' + r.opt + ' daarvan zijn opties; die tellen als het aandeel zelf.' : '') + ' Meldingen komen tot 45 dagen na de transactie.' });
  });
  return out;
}
const pieSource = (key) => pieSources().find((x) => x.key === key) || null;
// Wijkt de bron af van de gewichten van je pie? (nieuwe opgave, nieuwe meldingen of je Trading 212-pie aangepast)
function pieSourceChanged(P, src) {
  if (!src) return false;
  const a = new Map(P.slices.filter((x) => x.w > 0).map((x) => [x.s, x.w])), b = new Map(src.slices.map((x) => [x.s, x.w]));
  if (a.size !== b.size) return true;
  for (const [k, v] of b) if (!a.has(k) || Math.abs(a.get(k) - v) >= 0.5) return true;
  return false;
}

// ---------- Backtest: wat de verdeling had gedaan (kopen en vasthouden, in euro) ----------
function pieSeriesEur(s) {
  if (!M.mk.ok) return [];
  const own = M.companies.find((c) => c.tk === s || M.mk.sym(c.tk) === s);
  const sym = own ? M.mk.sym(own.tk) : s;
  const p = M.mk.prof(sym);
  const cur = (p && p.currency) || (own && own.cur) || 'USD';
  return M.mk.prices(sym).map((x) => { const fx = fxOn(cur, x.t); return fx ? { t: x.t, v: x.v / fx } : null; }).filter(Boolean);
}
function pieBacktest(slices, days) {
  const from = Date.now() - days * DAY;
  // Minstens 40 koersen, of (bij een korte periode) ongeveer de helft van de dagen
  const need = Math.min(40, Math.max(10, Math.floor(days * 0.5)));
  const ser = slices.map((x) => ({ x, pts: pieSeriesEur(x.s).filter((p) => p.t >= from - 7 * DAY) })).filter((o) => o.pts.length >= need);
  const covered = sum(ser.map((o) => o.x.w));
  if (!ser.length || covered < 50) return { ok: false, covered, missing: slices.filter((x) => !ser.some((o) => o.x.s === x.s)).map((x) => x.s) };
  const t0 = Math.max(from, ...ser.map((o) => o.pts[0].t));
  const grid = [...new Set(ser.flatMap((o) => o.pts.map((p) => p.t)).filter((t) => t >= t0))].sort((a, b) => a - b);
  const units = ser.map((o) => { const p0 = priceOn(o.pts, t0); return p0 && p0.v > 0 ? o.x.w / covered * 100 / p0.v : 0; });
  const pts = grid.map((t) => ({ t, v: sum(ser.map((o, i) => { const p = priceOn(o.pts, t); return p ? units[i] * p.v : 0; })) }));
  let peak = 0, dd = 0;
  const rs = [];
  pts.forEach((p, i) => { peak = Math.max(peak, p.v); dd = Math.min(dd, p.v / peak - 1); if (i) rs.push(p.v / pts[i - 1].v - 1); });
  const k = typeof benchPick === 'function' ? benchPick() : null;
  const bp = k ? benchPts(k) : [];
  const b0 = bp.length ? priceOn(bp, t0) : null;
  const bench = b0 && b0.v > 0 ? grid.map((t) => { const b = priceOn(bp, t); return { t, v: b ? b.v / b0.v * 100 : null }; }) : null;
  const bEnd = bench ? bench.filter((p) => isNum(p.v)).pop() : null;
  return { ok: true, pts, t0, ret: pts[pts.length - 1].v / 100 - 1, dd, vol: rs.length > 20 ? stdev(rs) * Math.sqrt(252) : null, covered,
    missing: slices.filter((x) => !ser.some((o) => o.x.s === x.s)).map((x) => x.s), bench, bRet: bEnd ? bEnd.v / 100 - 1 : null, bLabel: k ? benchLabel(k) : '' };
}
// Kleine lijngrafiek als SVG-tekst (de tegels zijn HTML; geen aparte tekenstap nodig)
function pieBtSvg(B) {
  const lines = [B.pts].concat(B.bench ? [B.bench] : []);
  const vals = lines.flat().map((p) => p.v).filter(isNum);
  const lo = Math.min(...vals), hi = Math.max(...vals), n = B.pts.length;
  const X = (i) => (i / Math.max(1, n - 1)) * 300, Y = (v) => 4 + 72 * (hi - v) / ((hi - lo) || 1);
  const path = (pts) => pts.map((p, i) => (isNum(p.v) ? (i && isNum(pts[i - 1].v) ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p.v).toFixed(1) : '')).join('');
  return '<svg class="pie-bt-svg" viewBox="0 0 300 80" preserveAspectRatio="none" aria-hidden="true">' +
    (B.bench ? '<path d="' + path(B.bench) + '" fill="none" stroke="var(--ink-2)" stroke-width="1.5" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>' : '') +
    '<path d="' + path(B.pts) + '" fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>';
}
function pieBtHtml(slices) {
  const B = pieBacktest(slices, 365);
  const V = B.ok ? pieBtVariants(slices, B) : null;
  if (!B.ok) {
    return '<p class="small muted">Nog geen backtest: er zijn koersen van ' + esc(PCT0.format((B.covered || 0) / 100)) + ' van de verdeling (minstens de helft nodig).' +
      (B.missing && B.missing.length ? ' Zonder koersen: ' + esc(B.missing.slice(0, 8).join(', ')) + '.' : '') + ' Neem de pie over (ook zonder te kopen); de Worker haalt dan dagelijks de koersen op.</p>';
  }
  return '<div class="pie-bt">' + pieBtSvg(B) +
    '<div class="pie-bt-k">' + kvList([
      ['Sinds ' + fD.format(B.t0), spct1(B.ret), tone(B.ret)],
      B.bench ? [B.bLabel + ' (streeplijn)', isNum(B.bRet) ? spct1(B.bRet) : '–', tone(B.bRet)] : null,
      ['Grootste daling', spct1(B.dd), B.dd < 0 ? 'loss' : ''],
      ['Schommeling per jaar', isNum(B.vol) ? PCT0.format(B.vol) : '–'],
    ].filter(Boolean)) + '</div></div>' +
    (V ? '<h4 class="pie-h4">Drie manieren, zelfde verdeling</h4>' + kvList([
      ['Kopen en vasthouden', spct1(B.ret), tone(B.ret)],
      ['Elk kwartaal herbalanceren', isNum(V.q) ? spct1(V.q) : '–', tone(V.q)],
      ['Elke maand ' + eur(V.step) + ' inleggen', isNum(V.dca) ? spct1(V.dca) + ' op ' + eur(V.dcaIn) + ' inleg' : '–', tone(V.dca)],
    ]) : '') +
    '<p class="sub">Backtest: op ' + esc(fD.format(B.t0)) + ' gekocht in deze verdeling en vastgehouden, slotkoersen omgerekend naar euro, zonder kosten en dividend.' +
      (B.missing.length ? ' Zonder koersen (weggelaten): ' + esc(B.missing.slice(0, 8).join(', ')) + '.' : '') + ' Wat het verleden deed, zegt niets over de toekomst.</p>';
}

// Varianten op dezelfde koersen: elk kwartaal terug naar de doelgewichten, en elke maand een vast bedrag inleggen
// (zonder herbalanceren, elke inleg volgens de doelgewichten). Rendement van maandelijks inleggen: eindwaarde tegenover de inleg.
function pieBtVariants(slices, B) {
  const from = B.t0;
  const ser = slices.map((x) => ({ x, pts: pieSeriesEur(x.s).filter((p) => p.t >= from - 7 * DAY) })).filter((o) => o.pts.length >= 10 && priceOn(o.pts, from));
  const tot = sum(ser.map((o) => o.x.w));
  if (!ser.length || !(tot > 0)) return null;
  const grid = B.pts.map((p) => p.t);
  const px = (o, t) => { const p = priceOn(o.pts, t); return p ? p.v : null; };
  const quarter = (t) => { const d = new Date(t); return d.getFullYear() * 4 + Math.floor(d.getMonth() / 3); };
  const month = (t) => { const d = new Date(t); return d.getFullYear() * 12 + d.getMonth(); };
  // Elk kwartaal herbalanceren
  let units = ser.map((o) => o.x.w / tot * 100 / px(o, grid[0]));
  let q0 = quarter(grid[0]), val = 100;
  grid.forEach((t) => {
    val = sum(ser.map((o, i) => units[i] * (px(o, t) || 0)));
    if (quarter(t) !== q0) { q0 = quarter(t); units = ser.map((o) => { const p = px(o, t); return p ? val * o.x.w / tot / p : 0; }); }
  });
  // Elke maand een vast bedrag (100 euro, of je eigen maandbedrag van de pie)
  const step = 100;
  let u2 = ser.map(() => 0), m0 = null, put = 0;
  grid.forEach((t) => {
    if (month(t) !== m0) { m0 = month(t); put += step; ser.forEach((o, i) => { const p = px(o, t); if (p) u2[i] += step * o.x.w / tot / p; }); }
  });
  const end = grid[grid.length - 1];
  const dcaVal = sum(ser.map((o, i) => u2[i] * (px(o, end) || 0)));
  return { q: val / 100 - 1, dca: put > 0 ? dcaVal / put - 1 : null, dcaIn: put, step };
}
// Je pie tegenover de bron: hoe ver de gewichten nu uit elkaar liggen, en je eigen resultaat tegenover wat de
// verdeling van de bron deed sinds je de pie maakte
function pieVsSource(P, src, S) {
  const mine = new Map(S.rows.map((r) => [r.s, S.value > 0 ? r.now : r.w]));
  const keys = new Set([...mine.keys(), ...src.slices.map((x) => x.s)]);
  const theirs = new Map(src.slices.map((x) => [x.s, x.w]));
  const gap = sum([...keys].map((k) => Math.abs((mine.get(k) || 0) - (theirs.get(k) || 0)))) / 2;
  const made = P.made ? ymd(P.made) : null;
  const days = made ? Math.max(30, Math.round((Date.now() - made) / DAY)) : 365;
  const B = pieBacktest(src.slices, days);
  const myRet = S.cost > 0 ? S.result / S.cost : null;
  return '<h3 style="margin-top:14px">Tegenover de bron</h3>' + kvList([
    ['Verschil in verdeling', N1.format(gap) + ' procentpunt' + (gap < 0.5 ? ' (gelijk)' : ''), gap >= 10 ? 'loss' : ''],
    ['Jouw pie sinds aankoop', isNum(myRet) ? spct1(myRet) : 'nog niets gekocht', tone(myRet)],
    [src.name + (made ? ' sinds ' + fD.format(made) : ', 1 jaar'), B.ok ? spct1(B.ret) : 'nog geen koersen', B.ok ? tone(B.ret) : ''],
  ]) + '<p class="sub">Het verschil in verdeling is de helft van de som van alle verschillen: hoeveel procent van je pie anders verdeeld is dan de bron nu. Jouw resultaat telt met je echte aankopen (kosten en tijdstip); de bron rekent met de huidige gewichten vanaf de dag dat je de pie maakte. ' +
    (src.kind === 'pol' || src.kind === 'f13' ? 'De bron zelf loopt tot 45 dagen achter en de bedragen zijn geschat.' : '') + '</p>';
}
// Maandelijks inleggen: op je inlegdag een pushmelding die het orderscherm opent (de Worker, alertPies)
function pieAutoHtml(P) {
  const eurNow = Number(P.auto && P.auto.eur) || 0;
  const day = typeof plInlegDag === 'function' ? plInlegDag() : null;
  return '<h3 style="margin-top:14px">Elke maand inleggen</h3>' +
    '<div class="plan-inputs"><label>Bedrag per maand<span class="eur-in">€<input type="number" min="0" step="10" data-pie-auto="' + esc(P.id) + '" value="' + (eurNow || '') + '" placeholder="0"></span></label>' +
    '<button type="button" class="btn ghost" data-pie="auto" data-id="' + esc(P.id) + '">Opslaan</button></div>' +
    '<p class="sub">' + (day ? 'Op de ' + day + 'e van de maand (je inlegdag, in de geldagenda bovenaan Plannen)' : 'Op je inlegdag (stel die in bij de geldagenda bovenaan Plannen)') +
    ' krijg je een melding; tikken opent het orderoverzicht met dit bedrag. Er wordt nooit iets gekocht zonder dat je zelf bevestigt. 0 of leeg: geen melding.</p>';
}

// ---------- Tegels ----------
const pieKindLabel = { t212: 'Trading 212', f13: 'Fonds (13F)', pol: 'Politicus', own: 'Eigen' };
function pieBar(rows) {
  return '<span class="pie-bar" aria-hidden="true">' + rows.slice(0, 12).map((r, i) => '<i style="width:' + Math.max(0.5, r.w).toFixed(1) + '%;opacity:' + Math.max(0.25, 1 - i * 0.07).toFixed(2) + '"></i>').join('') + '</span>';
}
function pieOwnTile() {
  if (sharedView) return '';
  const list = pieList();
  // Uit een melding (#plannen/pie/<id>[/koop], js/10-navigatie.js): de pie openen en zo nodig het kopen
  const pend = pieUi.pending;
  if (pend && M) {
    pieUi.pending = null;
    const P = pieById(pend.id);
    if (P) {
      pieUi.open = P.id;
      setTimeout(() => {
        const el = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('.pie-tile')]).find((x) => x.offsetParent);
        if (el) el.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
        if (pend.koop && (tradingOn() || paperOn())) pieOrderDialog(P, 'buy', Number(P.auto && P.auto.eur) || null);
      }, 300);
    }
  }
  const can = tradingOn() || paperOn();
  const head = '<div class="plan-head"><h3>Jouw pies</h3><span class="plan-actions"><button type="button" class="btn ghost" data-pie="new"' + (list.length >= PIE_MAX ? ' disabled' : '') + '>Nieuwe pie</button></span></div>';
  if (!list.length) {
    return '<section class="tile pad full pie-tile">' + head +
      '<p class="sub">Een pie is een vaste verdeling over aandelen, zoals bij Trading 212, maar met gewone posities: je kunt hem in één keer kopen, verkopen en herbalanceren. Begin met een lege pie of neem hieronder een bekende pie over.</p></section>';
  }
  const open = pieById(pieUi.open) || null;
  const rows = list.map((P) => {
    const S = pieState(P);
    return '<button type="button" class="pie-row' + (open && open.id === P.id ? ' on' : '') + '" data-pie-open="' + esc(P.id) + '" aria-expanded="' + !!(open && open.id === P.id) + '">' +
      '<span class="pie-nm"><b>' + esc(P.name) + '</b><span>' + esc((pieKindLabel[(P.src && P.src.kind) || 'own'] || '') + ' · ' + P.slices.length + ' aandelen') + '</span></span>' + pieBar(S.rows) +
      '<span class="pie-v"><b>' + esc(eur(S.value)) + '</b><span class="' + tone(S.result) + '">' + esc(S.cost > 0 ? seur(S.result) : 'nog niets gekocht') + '</span></span></button>';
  }).join('');
  return '<section class="tile pad full pie-tile">' + head + '<div class="pie-list">' + rows + '</div>' + (open ? pieDetail(open, can) : '') +
    (pieUi.msg ? '<p class="small plan-status ' + esc(pieUi.cls) + '" role="status">' + esc(pieUi.msg) + '</p>' : '') + '</section>';
}
function pieDetail(P, can) {
  const S = pieState(P);
  const src = P.src && P.src.key ? pieSource(P.src.key) : null;
  const changed = pieSourceChanged(P, src);
  const tr = (r) => '<tr><td class="co"><b>' + esc(r.s) + '</b><span class="nm">' + esc(r.name) + '</span></td>' +
    '<td class="num">' + esc(N1.format(r.w)) + '%</td><td class="num">' + esc(S.value > 0 ? N1.format(r.now) + '%' : '–') + '</td>' +
    '<td class="num ' + (Math.abs(r.diff) >= 1 && S.value > 0 ? (r.diff > 0 ? 'loss' : 'gain') : '') + '">' + esc(S.value > 0 ? sgn(r.diff, N1) + ' pp' : '–') + '</td>' +
    '<td class="num">' + esc(r.q > 0 ? N4.format(r.q) : '–') + (r.short ? ' <span class="tag loss" title="Je hebt minder stuks dan deze pie denkt">minder</span>' : '') + '</td>' +
    '<td class="num">' + esc(isNum(r.value) && r.q > 0 ? eur(r.value) : r.px ? '–' : 'geen koers') + '</td></tr>';
  const dis = can ? '' : ' disabled';
  return '<div class="pie-detail">' +
    (changed ? '<div class="pie-note"><p class="small"><b>De bron is bijgewerkt.</b> ' + esc(src.by + (src.asOf ? ', ' + src.asOf : '')) + ' heeft andere gewichten dan je pie. Neem ze over en herbalanceer daarna, of laat het zo.</p>' +
      '<div class="exp"><button type="button" class="btn ghost" data-pie="sync" data-id="' + esc(P.id) + '">Nieuwe gewichten overnemen</button></div></div>' : '') +
    (S.short.length ? '<p class="small loss">Bij ' + esc(S.short.map((r) => r.s).join(', ')) + ' heb je minder stuks dan deze pie bijhoudt (verkocht in de app?). De pie rekent met wat je echt hebt.</p>' : '') +
    '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Aandeel</th><th class="num">Doel</th><th class="num">Nu</th><th class="num">Verschil</th><th class="num">Stuks</th><th class="num">Waarde</th></tr></thead><tbody>' +
      S.rows.map(tr).join('') + '</tbody></table></div>' +
    '<div class="pie-k">' + kvList([
      ['Waarde', eur(S.value)], ['Ingelegd', eur(S.cost)], ['Resultaat', S.cost > 0 ? seur(S.result) + ' (' + spct1(S.result / S.cost) + ')' : '–', tone(S.result)],
      ['Grootste afwijking', S.value > 0 ? N1.format(S.drift) + ' pp' : '–', S.drift >= 5 ? 'loss' : ''],
    ]) + '</div>' +
    '<div class="exp pie-acts"><button type="button" class="btn primary" data-pie="buy" data-id="' + esc(P.id) + '"' + dis + '>Kopen' + (paperOn() ? ' (oefenen)' : '') + '</button>' +
      '<button type="button" class="btn ghost" data-pie="sell" data-id="' + esc(P.id) + '"' + (can && S.value > 0 ? '' : ' disabled') + '>Verkopen</button>' +
      '<button type="button" class="btn ghost" data-pie="rebalance" data-id="' + esc(P.id) + '"' + (can && S.value > 0 ? '' : ' disabled') + '>Herbalanceren</button>' +
      '<button type="button" class="btn ghost" data-pie="edit" data-id="' + esc(P.id) + '">Gewichten aanpassen</button>' +
      '<button type="button" class="btn ghost danger" data-pie="del" data-id="' + esc(P.id) + '">Verwijderen</button></div>' +
    (can ? '' : '<p class="small muted">Kopen en verkopen staat uit. Zet het aan bij Instellingen, Koppelingen, of gebruik de oefenmodus op Analyse.</p>') +
    (src ? '<p class="sub">' + esc(src.note) + '</p>' : '') +
    pieAutoHtml(P) + (src ? pieVsSource(P, src, S) : '') +
    '<h3 style="margin-top:14px">Backtest, afgelopen jaar</h3>' + pieBtHtml(P.slices.filter((x) => x.w > 0)) +
    ((P.log || []).length ? '<h3 style="margin-top:14px">Laatste acties</h3><div class="tx-list">' + P.log.slice(-6).reverse().map((l) =>
      '<div class="tx"><span class="tag ' + (l.k === 'SELL' ? 'loss' : 'gain') + '">' + esc(l.what) + '</span><span class="tx-m"><b>' + esc(l.n + (l.n === 1 ? ' order' : ' orders') + (l.fail ? ', ' + l.fail + ' mislukt' : '')) + '</b><span class="sub">' + esc(String(l.t).replace('T', ' ') + (l.paper ? ' · oefening' : '')) + '</span></span><span class="tx-v">' + esc(eur(l.eur)) + '</span></div>').join('') + '</div>' : '') +
    '<p class="sub" style="margin-top:8px">De stukken staan als gewone posities bij Trading 212; de pie houdt bij welke stukken erbij horen. Koop je hetzelfde aandeel ook los, dan telt de pie alleen wat via de pie ging. Geen beleggingsadvies.</p></div>';
}
function pieFamousTile() {
  if (sharedView) return '';
  const all = pieSources();
  const kinds = [['all', 'Alles'], ['t212', 'Trading 212'], ['f13', 'Fondsen'], ['pol', 'Politici']];
  const list = all.filter((x) => pieUi.src === 'all' || x.kind === pieUi.src);
  const mine = new Set(pieList().map((P) => P.src && P.src.key).filter(Boolean));
  const card = (x) => {
    const B = pieBacktest(x.slices, 365);
    return '<div class="pie-src"><div class="pie-src-h"><span class="pie-nm"><b>' + esc(x.name) + '</b><span>' + esc(x.by + (x.asOf ? ', ' + x.asOf : '')) + '</span></span>' +
      (B.ok ? '<span class="pie-v"><b class="' + tone(B.ret) + '">' + esc(spct1(B.ret)) + '</b><span>backtest 1 jaar</span></span>' : '') + '</div>' +
      pieBar(x.slices) +
      '<p class="small pie-chips">' + x.slices.slice(0, 8).map((s) => '<span>' + esc(s.s) + ' ' + esc(N1.format(s.w)) + '%</span>').join('') + (x.slices.length > 8 ? '<span>+' + (x.slices.length - 8) + '</span>' : '') + '</p>' +
      '<p class="sub">' + esc(x.note) + '</p>' +
      '<div class="exp"><button type="button" class="btn ghost" data-pie="adopt" data-key="' + esc(x.key) + '"' + (mine.has(x.key) || pieList().length >= PIE_MAX ? ' disabled' : '') + '>' + (mine.has(x.key) ? 'Al overgenomen' : 'Overnemen') + '</button></div></div>';
  };
  return '<section class="tile pad full pie-tile"><div class="plan-head"><h3>Bekende pies</h3>' +
    '<div class="seg light" role="group" aria-label="Soort pie">' + kinds.map(([k, l]) => '<button type="button" data-pie-src="' + k + '" aria-pressed="' + (pieUi.src === k) + '">' + esc(l) + '</button>').join('') + '</div></div>' +
    (list.length ? '<div class="pie-srcs">' + list.map(card).join('') + '</div>'
      : '<p class="sub">' + esc(all.length ? 'Geen pies van deze soort.' : 'Nog geen bronnen. Je Trading 212-pies komen één keer per dag binnen; fondsen via de 13F-opgaven (met het SEC-contactadres bij Koppelingen); politici die je volgt op Nieuws.') + '</p>') +
    pieFundForm() +
    '<p class="sub" style="margin-top:8px">Overnemen maakt een eigen pie met deze gewichten; er wordt nog niets gekocht. Daarna haalt de Worker de koersen op voor de backtest. Bronnen lopen achter op de werkelijkheid (fondsen en politici tot 45 dagen). Geen beleggingsadvies.</p></section>';
}

// Eigen fondsen volgen (settings.prefs.fondsen, hoogstens 3): het SEC-nummer (CIK) staat op sec.gov bij het fonds
const PIE_FUND_MAX = 3;
const pieFunds = () => (Array.isArray(userPrefs().fondsen) ? userPrefs().fondsen : []).filter((x) => x && x.cik);
function pieFundForm() {
  const list = pieFunds();
  return '<h3 style="margin-top:14px">Fonds toevoegen</h3>' +
    (list.length ? '<p class="small pie-chips">' + list.map((x) => '<span>' + esc((x.label || 'CIK ' + x.cik)) + ' <button type="button" class="btn ghost pie-x" data-pie="unfund" data-cik="' + esc(x.cik) + '" aria-label="' + esc('Niet meer volgen: ' + (x.label || x.cik)) + '">×</button></span>').join('') + '</p>' : '') +
    '<div class="plan-inputs"><label>SEC-nummer (CIK)<input type="text" inputmode="numeric" maxlength="10" data-pie-cik placeholder="bijv. 1697748"></label>' +
    '<label>Naam (mag leeg)<input type="text" maxlength="60" data-pie-cikname placeholder="naam van het fonds"></label>' +
    '<button type="button" class="btn ghost" data-pie="fund"' + (list.length >= PIE_FUND_MAX ? ' disabled' : '') + '>Volgen</button></div>' +
    '<p class="sub">Hoogstens ' + PIE_FUND_MAX + ' eigen fondsen naast de vaste vier; elk fonds kost de Worker drie verzoeken per dag bij de SEC. Het nummer vind je op sec.gov (EDGAR, zoeken op de naam van het fonds). De eerste opgave komt bij de volgende dagelijkse ronde.</p>';
}

// ---------- Nieuwe pie, overnemen en gewichten aanpassen ----------
const pieNewId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
function pieEditDialog(P) {
  const dlg = document.createElement('div');
  dlg.className = 'overlay-dlg pie-dlg';
  document.body.appendChild(dlg);
  const st = { name: P ? P.name : 'Mijn pie', rows: P ? P.slices.filter((x) => x.w > 0).map((x) => ({ s: x.s, w: String(x.w).replace('.', ',') })) : [{ s: '', w: '' }], msg: '' };
  if (!st.rows.length) st.rows.push({ s: '', w: '' });
  const close = () => dlg.remove();
  const html = () => {
    const tot = sum(st.rows.map((r) => numIn(r.w)));
    return '<div class="dlg-card" role="dialog" aria-modal="true" aria-label="Pie bewerken"><h3>' + (P ? 'Gewichten aanpassen' : 'Nieuwe pie') + '</h3>' +
      '<label class="wm-l">Naam<input type="text" maxlength="40" data-t="name" value="' + esc(st.name) + '"></label>' +
      '<div class="pie-edit">' + st.rows.map((r, i) => '<div class="pie-edit-r"><input type="text" maxlength="12" placeholder="Ticker" aria-label="Ticker" data-t="s' + i + '" value="' + esc(r.s) + '">' +
        '<span class="eur-in"><input type="text" inputmode="decimal" placeholder="0" aria-label="Gewicht in procent" data-t="w' + i + '" value="' + esc(r.w) + '">%</span>' +
        '<button type="button" class="btn ghost" data-t="rm" data-i="' + i + '" aria-label="Regel weghalen">×</button></div>').join('') + '</div>' +
      '<p class="small ' + (Math.abs(tot - 100) < 0.05 ? '' : 'loss') + '">Samen ' + esc(N1.format(tot)) + '%' + (Math.abs(tot - 100) < 0.05 ? '' : ' (bij opslaan herschaald naar 100%)') + '</p>' +
      '<div class="exp"><button type="button" class="btn ghost" data-t="add"' + (st.rows.length >= PIE_SLICE_MAX ? ' disabled' : '') + '>Aandeel toevoegen</button><button type="button" class="btn ghost" data-t="even">Gelijk verdelen</button></div>' +
      '<p class="small" data-t="msg">' + esc(st.msg) + '</p>' +
      '<p class="small muted">Tickers zoals bij Trading 212 of de Amerikaanse beurs (AAPL, MSFT, ASML). Stukken die de pie al heeft, blijven bij de pie; zet een gewicht op 0 of haal de regel weg en herbalanceer om ze te verkopen.</p>' +
      '<div class="dlg-actions"><button type="button" class="btn ghost" data-t="cancel">Annuleren</button><button type="button" class="btn primary" data-t="save">Opslaan</button></div></div>';
  };
  const draw = () => patchDialog(dlg, html());
  draw();
  dlg.addEventListener('input', (e) => {
    const el = near(e, '[data-t]');
    if (!el) return;
    const t = el.dataset.t;
    if (t === 'name') st.name = el.value;
    else if (/^s\d+$/.test(t)) st.rows[Number(t.slice(1))].s = el.value;
    else if (/^w\d+$/.test(t)) st.rows[Number(t.slice(1))].w = el.value;
    draw();
  });
  dlg.addEventListener('click', async (e) => {
    if (e.target === dlg) { close(); return; }
    const b = near(e, '[data-t]');
    if (!b || b.tagName === 'INPUT') return;
    const t = b.dataset.t;
    if (t === 'cancel') { close(); return; }
    if (t === 'add') { st.rows.push({ s: '', w: '' }); draw(); return; }
    if (t === 'rm') { st.rows.splice(Number(b.dataset.i), 1); if (!st.rows.length) st.rows.push({ s: '', w: '' }); draw(); return; }
    if (t === 'even') { const n = st.rows.filter((r) => pieSym(r.s)).length || 1; st.rows.forEach((r) => { r.w = pieSym(r.s) ? N1.format(100 / n) : ''; }); draw(); return; }
    if (t !== 'save') return;
    const seen = new Set();
    const sl = pieNormalize(st.rows.map((r) => ({ s: pieSym(r.s), w: numIn(r.w) })).filter((x) => x.s && !seen.has(x.s) && seen.add(x.s)));
    if (!sl.length) { st.msg = 'Vul minstens één ticker met een gewicht in.'; draw(); return; }
    const old = P ? new Map(P.slices.map((x) => [x.s, x])) : new Map();
    // Stukken die niet meer in de verdeling staan, blijven (gewicht 0) tot ze verkocht zijn
    const keep = P ? P.slices.filter((x) => !sl.some((y) => y.s === x.s) && Number(x.q) > 0).map((x) => Object.assign({}, x, { w: 0 })) : [];
    const next = Object.assign({ id: pieNewId(), src: { kind: 'own' }, cost: 0, log: [], made: new Date().toISOString().slice(0, 10) }, P || {},
      { name: String(st.name || 'Mijn pie').trim().slice(0, 40) || 'Mijn pie', slices: sl.map((x) => ({ s: x.s, w: x.w, q: old.has(x.s) ? Number(old.get(x.s).q) || 0 : 0 })).concat(keep) });
    try { pieUi.open = next.id; await pieSaveOne(next); close(); }
    catch (err) { st.msg = foutTekst('Opslaan lukte niet', err, 'Probeer het zo opnieuw.'); draw(); }
  });
}
async function pieAdopt(key) {
  const x = pieSource(key);
  if (!x) return;
  const P = { id: pieNewId(), name: x.name.slice(0, 40), src: { kind: x.kind, key: x.key }, slices: x.slices.map((s) => ({ s: s.s, w: s.w, q: 0 })), cost: 0, log: [], made: new Date().toISOString().slice(0, 10) };
  pieUi.open = P.id;
  pieUi.msg = x.name + ' staat bij je pies. Er is nog niets gekocht.'; pieUi.cls = 'gain';
  await pieSaveOne(P);
}
async function pieSync(id) {
  const P = pieById(id);
  const src = P && P.src && P.src.key ? pieSource(P.src.key) : null;
  if (!P || !src) return;
  const old = new Map(P.slices.map((x) => [x.s, x]));
  const slices = src.slices.map((s) => ({ s: s.s, w: s.w, q: old.has(s.s) ? Number(old.get(s.s).q) || 0 : 0 }))
    .concat(P.slices.filter((x) => !src.slices.some((s) => s.s === x.s) && Number(x.q) > 0).map((x) => Object.assign({}, x, { w: 0 })));
  pieUi.msg = 'Nieuwe gewichten overgenomen. Kies Herbalanceren om je stukken erop aan te passen.'; pieUi.cls = '';
  await pieSaveOne(Object.assign({}, P, { slices }));
}

// ---------- Kopen, verkopen en herbalanceren ----------
// Trading 212-ticker: van je positie, anders opzoeken in de lijst van Trading 212 (zoals het orderscherm doet)
async function pieT212(o) {
  const x = o.px && o.px.tk ? (data.posExtra || {})[o.px.tk] : null;
  if (x && x.t212) return x.t212;
  if (demo || paperOn()) return o.s + '_US_EQ';
  const r = await workerCall('/api/trade/instruments?q=' + encodeURIComponent(o.s), { method: 'GET' });
  const hit = (r.results || []).find((h) => h.short === o.s.replace(/\..*$/, ''));
  if (!hit) throw new Error('niet gevonden bij Trading 212');
  return hit.ticker;
}
function pieOrderDialog(P, kind, amount) {
  const dlg = document.createElement('div');
  dlg.className = 'overlay-dlg trade-dlg pie-dlg' + (paperOn() ? ' paper' : '');
  document.body.appendChild(dlg);
  const L = tradeLimitsNow();
  const st = { kind, raw: kind === 'buy' ? String(amount > 0 ? amount : 100) : '', all: kind === 'sell', plan: null, sure: false, busy: false, done: false, msg: '', cls: '' };
  const close = () => { if (!st.busy) dlg.remove(); };
  const calc = () => { st.plan = piePlan(pieById(P.id) || P, kind === 'buy' && st.top ? 'topup' : kind, st.all ? 'all' : numIn(st.raw)); };
  const titles = { buy: 'Pie kopen', sell: 'Pie verkopen', rebalance: 'Herbalanceren' };
  const html = () => {
    const O = st.plan.orders;
    const tot = sum(O.map((o) => (o.side === 'SELL' ? -o.eur : o.eur)));
    // Wisselkosten: Trading 212 rekent FX_FEE (0,15%) bij elke order in een andere munt dan de euro
    const fee = sum(O.map((o) => (o.px && o.px.cur && o.px.cur !== 'EUR' ? o.eur * FX_FEE : 0)));
    const nFx = O.filter((o) => o.px && o.px.cur && o.px.cur !== 'EUR').length;
    const big = !paperOn() && O.some((o) => o.eur > L.perOrder);
    const day = !paperOn() && sum(O.map((o) => o.eur)) > L.perDay;
    const ok = O.length && !big && !st.done;
    const stTxt = (o) => (o.st === 'ok' ? '<span class="gain">verstuurd</span>' : o.st === 'err' ? '<span class="loss">' + esc(o.err) + '</span>' : o.st === 'busy' ? 'bezig…' : '');
    return '<div class="dlg-card" role="dialog" aria-modal="true" aria-label="' + esc(titles[kind]) + '"><h3>' + esc(titles[kind] + (paperOn() ? ' (oefenen)' : '') + ': ' + P.name) + '</h3>' + tradeModeBanner() +
      (kind === 'buy' ? '<label class="wm-l">Bedrag<span class="eur-in">€<input type="text" inputmode="decimal" data-t="amt" value="' + esc(st.raw) + '"></span></label>' +
        '<label class="check small"><input type="checkbox" data-t="top"' + (st.top ? ' checked' : '') + '> Eerst bijkopen wat achterloopt (zonder te verkopen)</label>' : '') +
      (kind === 'sell' ? '<label class="check small"><input type="checkbox" data-t="all"' + (st.all ? ' checked' : '') + '> Alles verkopen</label>' +
        (st.all ? '' : '<label class="wm-l">Bedrag<span class="eur-in">€<input type="text" inputmode="decimal" data-t="amt" value="' + esc(st.raw) + '"></span></label>') : '') +
      (kind === 'rebalance' ? '<p class="small">Verkoopt wat boven het doel zit en koopt wat eronder zit, tot de pie weer op zijn doelgewichten staat. Verschillen onder ' + esc(eur(PIE_MIN_EUR)) + ' blijven staan.</p>' : '') +
      (O.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Order</th><th class="num">Stuks</th><th class="num">± Bedrag</th><th></th></tr></thead><tbody>' +
        O.map((o) => '<tr><td class="co"><span class="tag ' + (o.side === 'SELL' ? 'loss' : 'gain') + '">' + (o.side === 'SELL' ? 'Verkoop' : 'Koop') + '</span> <b>' + esc(o.s) + '</b></td><td class="num">' + esc(N4.format(o.qty)) + '</td>' +
          '<td class="num' + (!paperOn() && o.eur > L.perOrder ? ' loss' : '') + '">' + esc(eur(o.eur)) + '</td><td class="small">' + stTxt(o) + '</td></tr>').join('') + '</tbody></table></div>'
        : '<p class="small muted">' + esc(kind === 'rebalance' ? 'De pie staat al op zijn doelgewichten; er is niets te doen.' : 'Vul een bedrag in.') + '</p>') +
      ordTinyPie(O) +
      (st.plan.skipped.length ? '<p class="small loss">Zonder koers, overgeslagen: ' + esc(st.plan.skipped.join(', ')) + '.</p>' : '') +
      '<dl class="kv">' + '<div><dt>Netto</dt><dd>' + esc(tot >= 0 ? eur(tot) + ' kopen' : eur(-tot) + ' vrij na verkoop') + '</dd></div>' +
        '<div><dt>Wisselkosten</dt><dd>' + (nFx ? esc('± ' + eur(fee) + ' (' + N2.format(FX_FEE * 100) + '% op ' + nFx + (nFx === 1 ? ' order' : ' orders') + ' in een andere munt)') : '<span class="muted">geen, alles in euro</span>') + '</dd></div>' +
        '<div><dt>Jouw grenzen</dt><dd>' + (paperOn() ? '<span class="muted">gelden niet in de oefenmodus</span>' : esc(eur(L.perOrder) + ' per order, ' + eur(L.perDay) + ' per dag')) + '</dd></div></dl>' +
      (big ? '<p class="small loss">Een of meer orders zijn groter dan je grens per order. Maak het bedrag kleiner of verhoog de grens bij Koppelingen.</p>' : '') +
      (day ? '<p class="small loss">Samen boven je grens per dag: de orders na die grens weigert de Worker. Je kunt de rest morgen opnieuw versturen.</p>' : '') +
      orderLockBlock(st) +
      (st.done ? '' : '<label class="check small"><input type="checkbox" data-t="sure"' + (st.sure ? ' checked' : '') + '> Ik heb de orders gecontroleerd. Marktorders worden tegen de koers van dat moment uitgevoerd; buiten beurstijden wachten ze tot de opening.</label>') +
      '<p class="small plan-status ' + esc(st.cls) + '" data-t="msg" role="status">' + esc(st.msg) + '</p>' +
      '<div class="dlg-actions"><button type="button" class="btn ghost" data-t="cancel"' + (st.busy ? ' disabled' : '') + '>' + (st.done ? 'Sluiten' : 'Annuleren') + '</button>' +
        (st.done ? '' : '<button type="button" class="btn primary" data-t="go"' + (ok && st.sure && !st.busy && !ordLockNeeded() ? '' : ' disabled') + '>' + (st.busy ? 'Bezig…' : (paperOn() ? 'Oefenorders plaatsen' : O.length + (O.length === 1 ? ' order versturen' : ' orders versturen'))) + '</button>') + '</div>' +
      '<p class="small muted" style="margin-top:8px">Elke order gaat apart via je eigen Worker naar Trading 212, met een korte pauze ertussen. Lukt er een niet, dan gaan de andere door en zie je hier waarom. Geen beleggingsadvies.</p></div>';
  };
  const draw = () => patchDialog(dlg, html());
  calc(); draw();
  dlg.addEventListener('input', (e) => {
    const el = near(e, '[data-t="amt"]');
    if (!el || st.busy) return;
    st.raw = el.value; st.sure = false; calc(); draw();
  });
  dlg.addEventListener('change', (e) => {
    const el = near(e, '[data-t]');
    if (!el || st.busy) return;
    if (el.dataset.t === 'sure') st.sure = el.checked;
    if (el.dataset.t === 'all') { st.all = el.checked; st.sure = false; calc(); }
    if (el.dataset.t === 'top') { st.top = el.checked; st.sure = false; calc(); }
    draw();
  });
  dlg.addEventListener('click', async (e) => {
    if (e.target === dlg) { close(); return; }
    const b = near(e, '[data-t]');
    if (!b || b.tagName === 'INPUT') return;
    if (b.dataset.t === 'cancel') { close(); return; }
    if (b.dataset.t === 'unlock') { await orderUnlockRun(dlg, draw); return; }
    if (b.dataset.t !== 'go' || st.busy) return;
    st.busy = true; st.msg = 'Orders worden verstuurd…'; st.cls = ''; draw();
    const res = await pieExecute(P.id, st.plan.orders, draw);
    st.busy = false; st.done = true;
    st.msg = res.fail ? res.ok + ' van ' + (res.ok + res.fail) + ' orders verstuurd; ' + res.fail + ' mislukt (zie de regels).' : (paperOn() ? 'Alle oefenorders bijgeschreven in je oefenboek.' : (demo ? 'Voorbeeld: ' : '') + 'Alle orders verstuurd. Je posities werken bij met de volgende meting.');
    st.cls = res.fail ? 'loss' : 'gain';
    draw();
  });
}
// De orders één voor één; de pie houdt bij hoeveel stuks erbij kwamen of af gingen
async function pieExecute(id, orders, draw) {
  let ok = 0, fail = 0, inEur = 0;
  const paper = paperOn();
  for (let k = 0; k < orders.length; k++) {
    const o = orders[k];
    o.st = 'busy'; draw();
    try {
      let qty = o.qty;
      if (paper) await paperExec({ tk: o.px.tk, sym: o.s, label: o.s, price: o.px.native, cur: o.px.cur }, o.side, o.qty, o.eur);
      else if (demo) await pieWait(300);
      else {
        const ticker = await pieT212(o);
        const r = await workerCall('/api/trade/order', { method: 'POST', body: JSON.stringify({ side: o.side, type: 'market', ticker, quantity: o.qty, estEur: o.eur, clientId: newOrderId() }) });
        if (isNum(r.qty)) qty = r.qty;
        ordOkNow();
      }
      o.st = 'ok'; ok++;
      // Meteen bijschrijven, zodat een onderbroken reeks de pie niet in de war brengt
      const P = pieById(id);
      if (P) {
        const sl = P.slices.find((x) => x.s === o.s);
        const before = sl ? Number(sl.q) || 0 : 0;
        const eurDone = o.eur * qty / o.qty;
        let cost = Number(P.cost) || 0;
        if (o.side === 'BUY') { cost += eurDone; inEur += eurDone; }
        else {
          // Verkopen: de inleg daalt naar rato van wat er van de hele pie verkocht werd
          const S = pieState(P);
          const part = S.value > 0 ? Math.min(1, eurDone / S.value) : 0;
          cost -= cost * part; inEur -= eurDone;
        }
        const slices = P.slices.map((x) => (x.s === o.s ? Object.assign({}, x, { q: pieRound(Math.max(0, before + (o.side === 'BUY' ? qty : -qty)), 6) }) : x))
          .filter((x) => x.w > 0 || x.q > 0);
        await savePrefsSafe({ pies: pieList().map((x) => (x.id === id ? Object.assign({}, P, { slices, cost: pieRound(Math.max(0, cost), 2) }) : x)) });
      }
    } catch (err) {
      o.st = 'err'; o.err = String((err && err.message) || err).slice(0, 140); fail++;
    }
    draw();
    if (!paper && !demo && k < orders.length - 1) await pieWait(PIE_GAP_MS);
  }
  const P = pieById(id);
  if (P && ok) {
    const kinds = new Set(orders.filter((o) => o.st === 'ok').map((o) => o.side));
    const what = kinds.size > 1 ? 'Herbalanceren' : kinds.has('SELL') ? 'Verkoop' : 'Koop';
    const log = (P.log || []).concat([{ t: new Date().toISOString().slice(0, 16), what, k: kinds.size > 1 ? 'MIX' : [...kinds][0], n: ok, fail, eur: pieRound(Math.abs(inEur), 2), paper: paper || undefined }]).slice(-12);
    try { await savePrefsSafe({ pies: pieList().map((x) => (x.id === id ? Object.assign({}, P, { log }) : x)) }); } catch (e) { /* het logboek is niet belangrijk genoeg voor een foutmelding */ }
  }
  if (typeof tradeState !== 'undefined') tradeState.open = null;
  if (typeof liveCache !== 'undefined') liveCache.clear();
  refresh('plan');
  if (paper) refresh('analyse');
  return { ok, fail };
}

// ---------- Klikken ----------
document.addEventListener('click', async (e) => {
  const o = near(e, '[data-pie-open]');
  if (o) { pieUi.open = pieUi.open === o.dataset.pieOpen ? null : o.dataset.pieOpen; pieUi.msg = ''; refresh('plan'); return; }
  const k = near(e, '[data-pie-src]');
  if (k) { pieUi.src = k.dataset.pieSrc; refresh('plan'); return; }
  const b = near(e, '[data-pie]');
  if (!b || !M) return;
  const act = b.dataset.pie, P = b.dataset.id ? pieById(b.dataset.id) : null;
  try {
    if (act === 'new') pieEditDialog(null);
    else if (act === 'edit' && P) pieEditDialog(P);
    else if (act === 'adopt') await pieAdopt(b.dataset.key);
    else if (act === 'auto' && P) {
      const el = /** @type {HTMLInputElement} */ (b.parentElement.querySelector('[data-pie-auto]'));
      const v = Math.max(0, Math.round((Number(el && el.value) || 0) * 100) / 100);
      pieUi.msg = v ? 'Elke maand ' + eur(v) + ': op je inlegdag krijg je een melding.' : 'Geen maandelijkse melding meer voor deze pie.'; pieUi.cls = 'gain';
      await pieSaveOne(Object.assign({}, P, { auto: v ? { eur: v } : undefined }));
    } else if (act === 'fund') {
      const box = b.closest('.plan-inputs');
      const cik = Math.floor(Number(String(/** @type {HTMLInputElement} */ (box.querySelector('[data-pie-cik]')).value).replace(/\D/g, '')));
      const label = String(/** @type {HTMLInputElement} */ (box.querySelector('[data-pie-cikname]')).value || '').trim().slice(0, 60);
      if (!(cik > 0)) { pieUi.msg = 'Vul het SEC-nummer (CIK) van het fonds in.'; pieUi.cls = 'loss'; refresh('plan'); return; }
      if (pieFunds().some((x) => Number(x.cik) === cik)) return;
      await savePrefsSafe({ fondsen: pieFunds().concat([{ cik, label }]).slice(0, PIE_FUND_MAX) });
      pieUi.msg = 'Fonds toegevoegd. De opgave komt bij de volgende dagelijkse ronde van de Worker.'; pieUi.cls = 'gain';
      refresh('plan');
    } else if (act === 'unfund') {
      await savePrefsSafe({ fondsen: pieFunds().filter((x) => String(x.cik) !== b.dataset.cik) });
      refresh('plan');
    } else if (act === 'sync') await pieSync(b.dataset.id);
    else if ((act === 'buy' || act === 'sell' || act === 'rebalance') && P) pieOrderDialog(P, act);
    else if (act === 'del' && P) {
      const S = pieState(P);
      if (!confirm('Pie "' + P.name + '" verwijderen?' + (S.value > 0 ? ' De stukken (' + eur(S.value) + ') blijven gewoon in je portefeuille staan; ze worden niet verkocht.' : ''))) return;
      pieUi.open = null; pieUi.msg = 'Pie verwijderd.'; pieUi.cls = '';
      await pieSaveList(pieList().filter((x) => x.id !== P.id));
    }
  } catch (err) { pieUi.msg = foutTekst('Dat lukte niet', err, 'Probeer het zo opnieuw.'); pieUi.cls = 'loss'; refresh('plan'); }
});
