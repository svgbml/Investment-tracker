/* Investeringstracker – terugblikken op je rendement (ideeën 11, 15 en 72 tot en met 81): maandwaterval, kantelpunt,
 * bevroren portefeuille, beste dagen, geluk of keuze, nacht tegenover dag, inlegdag, hersteltabel, en in het hoofdstuk
 * Kopen en verkopen: resultaat per reden, raakpercentage, vijf beslissingen en instapmoment.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

// Rekenwerk één keer per stand van de gegevens (M is nieuw na elke verversing)
const tbMemo = new WeakMap();
function tbOnce(key, fn) {
  let m = tbMemo.get(M);
  if (!m) { m = new Map(); tbMemo.set(M, m); }
  if (!m.has(key)) m.set(key, fn());
  return m.get(key);
}
const tbNote = (s) => '<p class="sub" style="margin-top:8px">' + esc(s) + '</p>';
const tbDate = (t) => fDM.format(t) + ' ' + fYear(t);
const tbMonth = (t) => fMonLong.format(t) + ' ' + fYear(t);
const tbTable = (heads, rows) => '<div class="tbl-wrap"><table class="tbl tb-tbl"><thead><tr>' + heads.map((h, i) => '<th scope="col"' + (i ? ' class="num"' : '') + '>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
const tbFig = (label, value, sub, cls) => '<div><span class="muted small">' + esc(label) + '</span><b class="v big ' + (cls || '') + '">' + esc(value) + '</b><span class="muted small">' + esc(sub) + '</span></div>';
const tbSub = (txt) => '<span class="tb-sub">' + esc(txt) + '</span>';
const tbCell = (v, txt) => '<td class="num ' + tone(v) + '">' + esc(txt) + '</td>';

// ---------- Bouwstenen ----------
// Per dag het koersresultaat van één aandeel: v waarde, r rendement, e euro, x de groei sinds het begin. Een order telt
// niet als rendement. Alleen als dat een onmogelijk grote dagbeweging geeft (de order zit dan niet in de waarde van die
// dag), telt de waarde zelf. Na een gat van meer dan zes dagen (verkocht en later opnieuw gekocht) begint hij opnieuw.
function tbStepsOf(daily, flows) {
  let x = 1;
  return daily.map((d, i) => {
    const p = i && d.t - daily[i - 1].t <= 6 * DAY ? daily[i - 1].close : null;
    const f = flows.get(dayKey(d.t)) || 0;
    let e = null, r = null;
    if (p > 0) {
      e = d.close - p - f;
      if (f && Math.abs(e / p) > MAX_DAY_MOVE) e = d.close - p;
      if (Math.abs(e / p) > MAX_DAY_MOVE) e = null; else { r = e / p; x *= 1 + r; }
    } else if (f > 0 && Math.abs(d.close / f - 1) <= MAX_DAY_MOVE) e = d.close - f;   // de dag van de eerste aankoop
    return { t: d.t, v: d.close, p, r, e, x };
  });
}
const tbSteps = (tk) => tbOnce('steps:' + tk, () => tbStepsOf(seriesOf(tk).daily, tradeFlows(tk)));
const tbTickers = () => tbOnce('tks', () => [...new Set([...M.days.keys(), ...M.byTk.keys()])].filter((tk) => tk !== TOTAL && seriesOf(tk).daily.length));
const tbFirstDay = () => tbOnce('first', () => { const a = tbTickers().map((tk) => tbSteps(tk)[0].t); return a.length ? Math.min(...a) : null; });
// Dagrendement van alles samen uit de posities; van vóór de eerste dagstand per positie uit de totaalreeks
const tbTotal = () => tbOnce('total', () => {
  const first = tbFirstDay(), by = new Map();
  tbTickers().forEach((tk) => tbSteps(tk).forEach((s) => {
    if (!isNum(s.e)) return;
    const k = dayKey(s.t), o = by.get(k) || { e: 0, p: 0 };
    o.e += s.e; o.p += s.p || 0; by.set(k, o);
  }));
  let v = 1;
  return twrSeries(TOTAL).map((d) => {
    const o = first != null && d.t > first ? by.get(dayKey(d.t)) || { e: 0, p: 0 } : null, r = isNum(d.rv) ? null : o ? (o.p > 0 ? o.e / o.p : null) : d.r;   // rv: voorlopige dag
    if (isNum(r)) v *= 1 + r;
    return { t: d.t, v, r };
  });
});
// Laatste punt op of vóór t, hoogstens zes dagen oud
function tbAt(pts, t) {
  let hit = null;
  for (const p of pts) { if (p.t <= t) hit = p; else break; }
  return hit && t - hit.t <= 7 * DAY ? hit : null;
}
// Koerslijn in euro per stuk van nu (dus ook na een splitsing door te rekenen): marktgegevens als die lang genoeg
// teruggaan, anders je eigen metingen. Voor een verkocht aandeel alleen marktgegevens.
function tbLine(tk) {
  return tbOnce('line:' + tk, () => {
    const c = M.byTk.get(tk), x0 = (M.tx.byTk.get(tk) || [])[0];
    const held = !!(c && c.qty > 0), S = tbSteps(tk), now = held ? c.value / c.qty : priceEurNow(tk, (x0 && x0.cur) || 'USD');
    if (!isNum(now)) return { now: null, pts: [] };
    const D = dailyEur(c || { tk, name: tk }, fxMap());
    let pts = D && D.basis === 'koers' ? D.pts.map((p) => ({ t: ymd(p.day), v: p.v })).filter((p) => isNum(p.t) && p.v > 0) : [];
    if (pts.length) {
      const z = pts[pts.length - 1], own = held ? tbAt(S, z.t) : null;
      const k = now / (own ? S[S.length - 1].x / own.x : 1) / z.v;
      pts = pts.map((p) => ({ t: p.t, v: p.v * k }));
    } else if (held && S.length) pts = S.map((p) => ({ t: p.t, v: now * p.x / S[S.length - 1].x }));
    return { now, pts };
  });
}
// Wat een order tot nu toe opleverde tegenover niets doen. Koop: wat die stukken nu waard zijn min wat je betaalde.
// Verkoop: wat je kreeg min wat ze nu waard zouden zijn. Opgeteld is dat precies je koersresultaat.
function tbEffect(x, L) {
  if (!isNum(L.now) || !(x.qty > 0) || !(x.net > 0)) return null;
  const at = tbAt(L.pts, x.t), k = at ? x.net / x.qty / at.v : 1;
  // Koers per stuk ver naast de koerslijn: er was een splitsing. Dan telt de groei van de koers en niet het aantal.
  const worth = k > 1.6 || k < 0.625 ? x.net * L.now / at.v : x.qty * L.now;
  return { x, worth, diff: x.side === 'SELL' ? x.net - worth : worth - x.net };
}
const tbEffects = () => tbOnce('effects', () => M.tx.trades.map((x) => tbEffect(x, tbLine(x.tk))).filter(Boolean));

// ---------- Maandwaterval (idee 15) ----------
// Accountwaarde (beleggingen plus vrij saldo) van maand tot maand. Het koersresultaat komt uit de posities, de inleg uit
// de stortingen, het valuta-effect uit de ECB-koers per dag. Wat die samen niet verklaren, staat bij "overig".
function tbFxRates(cur) {
  return tbOnce('fx:' + cur, () => ((data.fx && data.fx.rates && data.fx.rates[cur === 'GBX' ? 'GBP' : cur]) || []).map(([d, v]) => ({ t: ymd(d), v })).filter((p) => isNum(p.t) && p.v > 0));
}
function tbFxEffect(S, rates) {
  let j = 0, last = null;
  return S.map((s) => {
    const was = last;
    while (j < rates.length && rates[j].t <= s.t) last = rates[j++].v;
    return isNum(s.r) && was && last ? s.p * (was / last - 1) : 0;
  });
}
function tbMonths() {
  return tbOnce('months', () => {
    const K = cashModel(), first = tbFirstDay();
    const tot = seriesOf(TOTAL).daily.filter((d) => first != null && d.t >= first);
    if (!K || tot.length < 2) return null;
    const day = new Map();
    tbTickers().forEach((tk) => {
      const S = tbSteps(tk), fx = tbFxEffect(S, tbFxRates(curOfTk(tk)));
      S.forEach((s, i) => { const k = dayKey(s.t), o = day.get(k) || { e: 0, fx: 0 }; o.e += s.e || 0; o.fx += fx[i]; day.set(k, o); });
    });
    const cap = isNum(M.lastT) ? M.lastT : Infinity;
    const end = (d) => Math.min(d.t + DAY - 1, cap);
    const val = (d) => d.close + K.at(end(d));
    const out = [];
    tot.forEach((d, i) => {
      if (!i) return;
      const ym = monKey(d.t);
      let m = out[out.length - 1];
      if (!m || m.ym !== ym) { const b = tot[i - 1]; m = { ym, t: d.t, a: end(b), begin: val(b), e: 0, fx: 0 }; out.push(m); }
      const o = day.get(dayKey(d.t));
      if (o) { m.e += o.e; m.fx += o.fx; }
      m.b = end(d); m.end = val(d);
    });
    const rente = ((data.ext2 && data.ext2.interest) || []).map((x) => ({ t: ymd(x.date), v: Number(x.amount) }));
    const inM = (list, m, f) => sum(list.filter((x) => x.t > m.a && x.t <= m.b).map(f));
    out.forEach((m) => {
      m.kosten = -inM(M.tx.list, m, (x) => (x.feeFx || 0) + (x.feeOther || 0));
      m.inleg = depositsBetween(m.a, m.b);
      m.div = inM(M.ev.received, m, (x) => x.amount) + inM(rente, m, (x) => x.v || 0);
      m.koers = m.e - m.fx - m.kosten;   // kosten zitten in het orderbedrag en dus in e: hier apart
      m.rest = m.end - m.begin - m.inleg - m.koers - m.fx - m.div - m.kosten;
    });
    return out;
  });
}
const TB_STEPS = [['inleg', 'Inleg'], ['koers', 'Koersresultaat'], ['fx', 'Valuta-effect'], ['div', 'Dividend en rente'], ['kosten', 'Kosten'], ['rest', 'Overig']];
let tbPick = '';
function tbWaterfallTile() {
  const Ms = tbMonths(), name = 'Maandwaterval';
  if (!Ms) return fullT(name, '<p class="muted">Hiervoor zijn twee meetdagen en je vrije saldo nodig. Daarna staat hier per maand waardoor je account groeide of kromp.</p>');
  const m = Ms.find((x) => x.ym === tbPick) || Ms[Ms.length - 1];
  const steps = TB_STEPS.filter(([k]) => Math.abs(m[k]) >= 0.005);
  let run = m.begin;
  const at = steps.map(([k]) => { const a = run; run += m[k]; return [a, run]; });
  const all = at.flat().concat(m.begin, m.end), lo = Math.min(...all), w = (Math.max(...all) - lo) || 1;
  const px = (v) => ((v - lo) / w * 100).toFixed(2) + '%';
  const row = (l, v, bar, cls) => '<div class="r"><span class="l">' + esc(l) + '</span><span class="tb-tr" aria-hidden="true">' + bar + '</span><b class="' + cls + '">' + esc(v) + '</b></div>';
  const tick = (v) => '<i class="pt" style="left:' + px(v) + '"></i>';
  const last = m === Ms[Ms.length - 1];
  return '<section class="tile pad full"><div class="plan-head"><h3>' + name + '</h3><div class="seg light wrap" role="group" aria-label="Maand">' +
    Ms.slice(-6).map((x) => '<button type="button" data-tb-month="' + x.ym + '" aria-pressed="' + (x === m) + '">' + esc(fMonYr.format(x.t)) + '</button>').join('') + '</div></div>' +
    '<div class="tb-wf">' + row('Begin', eur(m.begin), tick(m.begin), '') +
    steps.map(([k, l], i) => row(l, seur(m[k]), '<i class="' + tone(m[k]) + '" style="left:' + px(Math.min(...at[i])) + ';width:' + px(lo + Math.abs(m[k])) + '"></i>', tone(m[k]))).join('') +
    row(last ? 'Nu' : 'Eind', eur(m.end), tick(m.end), '') + '</div>' +
    '<details class="yheat-tbl"><summary>Alle maanden als tabel</summary>' + tbTable(['Maand', 'Begin'].concat(TB_STEPS.map((x) => x[1]), 'Eind'), Ms.slice().reverse().map((x) =>
      '<tr><th scope="row">' + esc(fMonYr.format(x.t)) + '</th><td class="num">' + esc(eur(x.begin)) + '</td>' + TB_STEPS.map(([k]) => tbCell(x[k], Math.abs(x[k]) >= 0.005 ? seur(x[k]) : '–')).join('') + '<td class="num">' + esc(eur(x.end)) + '</td></tr>')) + '</details>' +
    tbNote('Je beleggingen plus je vrije saldo, van ' + tbDate(m.a) + ' tot en met ' + tbDate(m.b) + '. Het valuta-effect is geschat met de ECB-koers per dag. Overig is wat de andere stappen niet verklaren, zoals een order die nog niet is opgehaald.') + '</section>';
}

// ---------- Kantelpunt (idee 77) ----------
function tbTipping(Ms) {
  const rows = Ms.map((m) => ({ t: m.t, inleg: m.inleg, winst: m.koers + m.fx, meer: m.inleg > 0 && m.koers + m.fx > m.inleg }));
  return { rows, first: rows.find((r) => r.meer) || null, paid: rows.filter((r) => r.inleg > 0), n: rows.filter((r) => r.meer).length };
}
function tbTippingTile() {
  const Ms = tbMonths();
  if (!Ms) return '';
  const K = tbTipping(Ms);
  return fullT('Kantelpunt', '<p class="small">' + (!K.paid.length ? 'In de gemeten maanden heb je niets ingelegd.' : K.first
    ? 'In <b>' + esc(tbMonth(K.first.t)) + '</b> was je koerswinst voor het eerst groter dan je inleg van die maand. Dat gebeurde in ' + K.n + ' van de ' + K.paid.length + ' maanden met inleg.'
    : 'In geen van de ' + K.paid.length + ' gemeten maanden met inleg was je koerswinst groter dan wat je inlegde.') + '</p>' +
    tbTable(['Maand', 'Koerswinst', 'Inleg', 'Verschil'], K.rows.slice(-6).reverse().map((r) =>
      '<tr><th scope="row">' + esc(fMonYr.format(r.t)) + '</th>' + tbCell(r.winst, seur(r.winst)) + '<td class="num">' + esc(eur(r.inleg)) + '</td>' + tbCell(r.winst - r.inleg, seur(r.winst - r.inleg)) + '</tr>')) +
    tbNote('Koerswinst is het koersresultaat met het valuta-effect, zonder dividend. De eerste en de laatste maand kunnen maar deels gemeten zijn.'));
}

// ---------- Bevroren portefeuille (idee 72) ----------
// De posities van 1 januari (of je eerste meting) met hun eigen koersgroei sindsdien, naast wat je posities echt deden
function tbFrozen() {
  const first = tbFirstDay();
  if (first == null) return null;
  const jan = new Date(new Date(M.lastT || Date.now()).getFullYear(), 0, 1).getTime();
  const days = [...new Set(tbTickers().flatMap((tk) => tbSteps(tk).map((s) => s.t)))].sort((a, b) => a - b);
  const t0 = days.filter((t) => t < jan).pop() || first;
  if (days[days.length - 1] <= t0) return null;
  let v0 = 0, frozen = 0, real = 0, unknown = 0;
  tbTickers().forEach((tk) => {
    const S = tbSteps(tk), z = S[S.length - 1], s0 = tbAt(S, t0);
    real += sum(S.filter((s) => s.t > t0).map((s) => s.e || 0));
    let g = s0 ? z.x / s0.x : 0;
    if (!M.byTk.has(tk) && z.t > t0) {
      // Verkocht na de laatste dagstand: het laatste stukje tot de verkoopprijs hoort er nog bij
      const left = sum(M.tx.sells.filter((x) => x.tk === tk && x.t >= z.t + DAY && x.t < z.t + 7 * DAY).map((x) => x.net || 0));
      if (left && Math.abs(left / z.v - 1) <= MAX_DAY_MOVE) real += left - z.v;
    }
    if (!s0) return;
    if (!M.byTk.has(tk)) {   // niet meer in bezit: verder met de marktkoers, als die er is
      const L = tbLine(tk), p = tbAt(L.pts, z.t);
      if (p) g *= L.now / p.v; else if (z.t < dayStart(M.lastT)) unknown++;
    }
    v0 += s0.v; frozen += s0.v * g;
  });
  return v0 > 0 ? { t0, v0, frozen, real: v0 + real, diff: v0 + real - frozen, unknown } : null;
}
function tbFrozenTile() {
  const F = tbOnce('frozen', tbFrozen), name = 'Bevroren portefeuille';
  if (!F) return fullT(name, '<p class="muted">Vanaf de tweede meetdag staat hier wat je beleggingen waard waren als je niets had gekocht of verkocht.</p>');
  return fullT(name, '<div class="scen-res">' + tbFig('Handelen leverde op', seur(F.diff), 'sinds ' + tbDate(F.t0), tone(F.diff)) +
    tbFig('Niets gekocht of verkocht', eur(F.frozen), 'je posities van toen, met de koers van nu') +
    tbFig('Wat je echt deed', eur(F.real), 'dezelfde start plus al je koersresultaat') + '</div>' +
    tbNote('Nieuw ingelegd geld telt zelf niet mee, de winst erop wel. Zonder dividend.' +
      (F.unknown ? ' Van ' + F.unknown + (F.unknown === 1 ? ' verkocht aandeel' : ' verkochte aandelen') + ' is geen koers meer bekend; daarvoor telt de laatste waarde.' : '')));
}

// ---------- De tien beste dagen (idee 75) ----------
function tbBestDays(R, n) {
  const a = R.slice().sort((x, y) => y.r - x.r), grow = (list) => list.reduce((p, x) => p * (1 + x.r), 1) - 1;
  return { all: grow(R), noBest: grow(a.slice(n)), noWorst: grow(a.slice(0, -n)), best: a[0], worst: a[a.length - 1] };
}
function tbBestTile() {
  const R = tbTotal().filter((d) => isNum(d.r)), name = 'De tien beste dagen';
  if (R.length < 30) return fullT(name, '<p class="muted">Dit komt na dertig gemeten dagen; je hebt er nu ' + R.length + '.</p>');
  const B = tbBestDays(R, 10);
  return fullT(name, '<div class="scen-res">' + tbFig('Alle dagen', spct1(B.all), NI.format(R.length) + ' dagen sinds ' + tbDate(R[0].t), tone(B.all)) +
    tbFig('Zonder de tien beste', spct1(B.noBest), 'de beste was ' + tbDate(B.best.t) + ' met ' + spct1(B.best.r), tone(B.noBest)) +
    tbFig('Zonder de tien slechtste', spct1(B.noWorst), 'de slechtste was ' + tbDate(B.worst.t) + ' met ' + spct1(B.worst.r), tone(B.noWorst)) + '</div>' +
    tbNote('Tijdgewogen: stortingen, aan- en verkopen tellen niet als rendement. Een terugblik; vooraf weet niemand welke dagen dat zijn.'));
}

// ---------- Geluk of keuze (idee 76) ----------
// Losse rekenfunctie voor een Web Worker: geen namen van buiten. days: per dag [[aandeel, rendement, waarde ervoor], …]
function tbLuckRun(inp) {
  let seed = 20261;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const grow = (w) => inp.days.reduce((p, d) => {
    let s = 0, q = 0;
    for (const x of d) { const g = w ? w[x[0]] : x[2]; s += g * x[1]; q += g; }
    return q > 0 ? p * (1 + s / q) : p;
  }, 1) - 1;
  const mine = grow(null), sims = [];
  for (let i = 0; i < inp.runs; i++) sims.push(grow(Array.from({ length: inp.n }, () => -Math.log(rnd()))));
  sims.sort((a, b) => a - b);
  const lo = Math.min(mine, sims[0]), hi = Math.max(mine, sims[sims.length - 1]), bins = Array(24).fill(0);
  sims.forEach((v) => { bins[Math.min(23, Math.floor((v - lo) / ((hi - lo) || 1) * 24))]++; });
  return { mine, lo, hi, bins, med: sims[Math.floor(sims.length / 2)], below: sims.filter((v) => v < mine).length / sims.length };
}
function tbLuckInput() {
  return tbOnce('luck', () => {
    const today = dayStart(M.lastT || Date.now()), from = today - 365 * DAY, by = new Map();
    const tks = tbTickers().filter((tk) => tbSteps(tk).some((s) => isNum(s.r) && s.t >= from && s.t < today));
    tks.forEach((tk, i) => tbSteps(tk).forEach((s) => {
      if (!isNum(s.r) || s.t < from || s.t >= today) return;   // alleen hele dagen, dan verandert de uitkomst één keer per dag
      if (!by.has(s.t)) by.set(s.t, []);
      by.get(s.t).push([i, s.r, s.p]);
    }));
    const t = [...by.keys()].sort((a, b) => a - b);
    return { t, inp: { n: tks.length, runs: 1000, days: t.map((x) => by.get(x)) }, key: [t[t.length - 1], t.length, tks.join()].join(':') };
  });
}
const tbLuck = { key: '', res: null };
function tbLuckHtml(R, I) {
  const pct = Math.round(R.below * 100), x = (v) => ((v - R.lo) / ((R.hi - R.lo) || 1) * 100).toFixed(1) + '%';
  return '<p class="small">Jouw verdeling gaf <b class="' + tone(R.mine) + '">' + esc(spct1(R.mine)) + '</b>. Dat is meer dan bij <b>' + pct + '%</b> van duizend willekeurige verdelingen van dezelfde aandelen.</p>' +
    '<div class="tb-luck" role="img" aria-label="' + esc('Verdeling van duizend willekeurige uitkomsten, van ' + spct1(R.lo) + ' tot ' + spct1(R.hi) + '. De streep is jouw resultaat: ' + spct1(R.mine)) + '">' +
    bars(R.bins.map((n, i) => ({ v: n, color: C.soft, tip: spct1(R.lo + (R.hi - R.lo) * (i + 0.5) / 24) + ': ' + n + ' van de 1.000' })), true) + '<i style="left:' + x(R.mine) + '"></i></div>' +
    barLabels([spct1(R.lo), 'midden ' + spct1(R.med), spct1(R.hi)]) +
    tbNote('Van ' + tbDate(I.t[0]) + ' tot en met ' + tbDate(I.t[I.t.length - 1]) + ', met elke dag alleen de aandelen die je toen had. De streep ben jij. Ligt die ver naar rechts, dan hielpen je gewichten; in het midden maakten ze weinig uit. Dat kan ook toeval zijn.');
}
function tbLuckTile() {
  const I = tbLuckInput(), name = 'Geluk of keuze';
  if (I.inp.n < 2 || I.t.length < 20) return fullT(name, '<p class="muted">Hiervoor zijn twee aandelen en twintig meetdagen nodig.</p>');
  return fullT(name, '<div data-tb-luck>' + (tbLuck.key === I.key ? tbLuckHtml(tbLuck.res, I) : '<p class="muted small">Bezig met uitrekenen…</p>') + '</div>');
}
async function tbLuckDraw(el) {
  const I = tbLuckInput(), host = el.querySelector('[data-tb-luck]');
  if (!host || tbLuck.key === I.key) return;
  const res = await runOffThread(tbLuckRun, I.inp, 'geluk', I.key);
  tbLuck.key = I.key; tbLuck.res = res;
  host.innerHTML = tbLuckHtml(res, I);
}

// ---------- Nacht tegenover dag (idee 78) ----------
// Uit de uurstanden: van het slot tot het einde van het uur waarin de beurs opent is "nacht", de rest "dag". Het
// openingsuur hoort bij de nacht, want daarin zit de sprong van de opening en fijner dan een uur is niet bewaard.
const tbNyHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' });
function tbNightOf(hours, isOpen, skip) {
  const by = new Map();
  hours.forEach((h) => { const k = dayKey(h.t); if (!by.has(k)) by.set(k, { t: h.t, open: null, close: null }); const o = by.get(k); if (isOpen(h.t)) o.open = h.close; o.close = h.close; });
  const D = [...by.entries()];
  let night = 0, day = 0, n = 0;
  D.forEach(([k, o], i) => {
    const p = i ? D[i - 1][1] : null;
    if (!p || !(p.close > 0) || !(o.open > 0) || o.t - p.t > 6 * DAY || skip.has(k)) return;
    if (Math.abs(o.open / p.close - 1) > MAX_DAY_MOVE || Math.abs(o.close / o.open - 1) > MAX_DAY_MOVE) return;
    night += o.open - p.close; day += o.close - o.open; n++;
  });
  return { night, day, n };
}
function tbNight() {
  return tbOnce('night', () => {
    const ny = new Map(), usOpen = (t) => { if (!ny.has(t)) ny.set(t, Number(tbNyHour.format(t)) === 9); return ny.get(t); };
    const R = { night: 0, day: 0, n: 0, from: Infinity };
    tbTickers().forEach((tk) => {
      const H = M.hours.get(tk) || [];
      if (!H.length) return;
      const x = tbNightOf(H, curOfTk(tk) === 'USD' ? usOpen : (t) => new Date(t).getHours() === 9, tradeFlows(tk));
      R.night += x.night; R.day += x.day; R.n = Math.max(R.n, x.n); R.from = Math.min(R.from, H[0].t);
    });
    return R;
  });
}
function tbNightTile() {
  const R = tbNight(), name = 'Nacht tegenover dag';
  if (R.n < 5) return fullT(name, '<p class="muted">Hiervoor zijn vijf dagen met uurstanden nodig.</p>');
  const tot = R.night + R.day, part = R.night * R.day > 0 ? (v) => PCT0.format(v / tot) + ' van het resultaat' : (v) => (v >= 0 ? 'hier won je' : 'hier verloor je');
  return fullT(name, '<div class="scen-res">' + tbFig('Tussen slot en opening', seur(R.night), part(R.night), tone(R.night)) +
    tbFig('Tijdens de beurs', seur(R.day), part(R.day), tone(R.day)) + tbFig('Samen', seur(tot), 'sinds ' + tbDate(R.from), tone(tot)) + '</div>' +
    tbNote('Uit je uurstanden. Het uur waarin de beurs opent, telt bij de nacht. Dagen waarop je een aandeel kocht of verkocht, tellen voor dat aandeel niet mee.'));
}

// ---------- Maakt je inlegdag uit? (idee 79) ----------
// Elke storting alsof je hem op een vaste dag van die maand over je beleggingen had verdeeld. Alleen maanden waarvan
// alle vier de dagen gemeten zijn; valt een dag in het weekend, dan de eerste meetdag erna.
const TB_DAYS = [1, 10, 20, 25];
function tbDepositDays(X, deps) {
  if (X.length < 2) return null;
  const last = X[X.length - 1], from = (t) => { const p = X.find((q) => q.t >= dayStart(t)); return p && p.t - t <= 6 * DAY ? p : null; };
  const by = new Map();
  deps.forEach((d) => { const k = monKey(d.t); if (!by.has(k)) by.set(k, []); by.get(k).push(d); });
  const R = { sum: 0, own: 0, n: 0, days: TB_DAYS.map(() => 0) };
  by.forEach((list) => {
    const d = new Date(list[0].t), P = TB_DAYS.map((n) => from(new Date(d.getFullYear(), d.getMonth(), n).getTime()));
    const O = list.map((x) => from(x.t)), v = sum(list.map((x) => x.v));
    if (!(v > 0) || P.some((p) => !p) || O.some((p) => !p) || X[0].t > new Date(d.getFullYear(), d.getMonth(), 1).getTime()) return;
    R.n++; R.sum += v;
    R.own += sum(list.map((x, i) => x.v * last.v / O[i].v));
    P.forEach((p, i) => { R.days[i] += v * last.v / p.v; });
  });
  return R.n ? R : null;
}
function tbDepositTile() {
  const deps = M.deposits.length ? M.deposits : M.weeks.filter((w) => isNum(w.newDeposits) && w.newDeposits).map((w) => ({ t: w.t, v: w.newDeposits }));
  const R = tbDepositDays(tbTotal(), deps), name = 'Maakt je inlegdag uit?';
  if (!R) return fullT(name, '<p class="muted">Dit komt zodra een hele maand met inleg gemeten is.</p>');
  /** @type {[string, number][]} */
  const rows = [...TB_DAYS.map((d, i) => /** @type {[string, number]} */ (['De ' + d + 'e', R.days[i]])), ['Jouw eigen dagen', R.own]];
  const gap = Math.max(...R.days) - Math.min(...R.days);
  return fullT(name, '<p class="small">Tussen de beste en de slechtste vaste dag zat <b>' + esc(eur(gap)) + '</b>, op ' + esc(eur(R.sum)) + ' inleg in ' + R.n + (R.n === 1 ? ' maand' : ' maanden') + '.</p>' +
    tbTable(['Inleg op', 'Nu waard', 'Verschil'], rows.map(([l, v]) => '<tr><th scope="row">' + esc(l) + '</th><td class="num">' + esc(eur(v)) + '</td>' + tbCell(v - R.own, l === 'Jouw eigen dagen' ? '–' : seur(v - R.own)) + '</tr>')) +
    tbNote('Het verschil is tegenover je eigen dagen. Je inleg van elke maand, verdeeld over je beleggingen zoals die toen waren. Een terugblik over een korte tijd; volgend jaar kan een andere dag bovenaan staan.'));
}

// ---------- Hersteltabel (idee 81) ----------
function tbRecover() {
  return M.companies.filter((c) => isNum(c.cost) && c.value > 0 && c.value < c.cost).map((c) => {
    const L = tbLine(c.tk), top = L.pts.reduce((a, p) => (!a || p.v > a.v ? p : a), null);
    return { c, buy: c.cost / c.value - 1, top: top && L.now && top.v > L.now ? top.v / L.now - 1 : null, t: top && top.t };
  }).sort((a, b) => b.buy - a.buy);
}
function tbRecoverTile() {
  const R = tbRecover(), name = 'Hersteltabel';
  if (!R.length) return fullT(name, '<p class="muted">Geen van je posities staat op verlies.</p>');
  const L = moreRows('tb-herstel', R.map((r) => '<tr class="rowlink" data-ticker="' + esc(r.c.tk) + '"><td class="co"><b>' + esc(r.c.tk) + '</b><span class="nm">' + esc(r.c.name) + '</span></td>' +
    '<td class="num">' + esc(spct1(r.buy)) + tbSub('nu ' + spct1(r.c.value / r.c.cost - 1)) + '</td><td class="num">' + esc(isNum(r.top) ? spct1(r.top) : '–') + (r.top ? tbSub(tbDate(r.t)) : '') + '</td></tr>'), 10, 'analyse');
  return fullT(name, tbTable(['Positie', 'Tot aankoopprijs', 'Tot vorige top'], [L.rows]) + L.btn +
    tbNote('Hoeveel procent de koers in euro moet stijgen. Na een daling van 50% is dat 100%. De top is de hoogste slotkoers die de tracker kent. Dit zegt niet of de koers terugkomt.'));
}

// ---------- Resultaat per reden (idee 73) ----------
/** @type {[string, RegExp][]} */
const TB_WHY = [['Maandelijkse inleg', /maandelijks|elke maand|per maand|\binleg|periodiek|spaarplan/i], ['Nieuws en cijfers', /nieuws|bericht|cijfers|kwartaal|aankondig/i],
  ['Waardering', /waardering|goedkoop|\bduur\b|ondergewaardeerd|koers-?winst|korting/i], ['Koersdaling', /\bdip\b|daling|gedaald|gezakt/i], ['Dividend', /dividend/i],
  ['Spreiding', /spreid|verdeling|\bindex\b|sector/i], ['Lange termijn', /lange termijn|jaren/i], ['Groei', /groei/i]];
const tbWhy = (note) => (!note ? 'Geen reden' : (TB_WHY.find((w) => w[1].test(note)) || ['Anders'])[0]);
function tbWhyTile() {
  const N = notesMap(), by = new Map(), name = 'Resultaat per reden';
  tbEffects().forEach((e) => {
    const k = tbWhy(N[noteKey(e.x)]), o = by.get(k) || { k, n: 0, net: 0, diff: 0 };
    o.n++; o.net += e.x.net; o.diff += e.diff; by.set(k, o);
  });
  const rows = [...by.values()].sort((a, b) => Number(a.k === 'Geen reden') - Number(b.k === 'Geen reden') || b.diff - a.diff);
  if (!rows.some((r) => r.k !== 'Geen reden')) return fullT(name, '<p class="muted">Zet bij een paar orders een reden (hierboven, bij Orders met hun reden). Dan staat hier wat elke soort reden opleverde.</p>');
  return fullT(name, tbTable(['Reden', 'Resultaat', 'In procent'], rows.map((r) => '<tr><th scope="row">' + esc(r.k) + tbSub(r.n + (r.n === 1 ? ' order, ' : ' orders, ') + eur(r.net)) + '</th>' + tbCell(r.diff, seur(r.diff)) + tbCell(r.diff, spct1(r.diff / r.net)) + '</tr>')) +
    tbNote('De soort komt uit woorden in je eigen notitie, zoals nieuws, waardering of maandelijkse inleg. Een koop telt als winst als de koers daarna steeg, een verkoop als de koers daarna daalde.'));
}

// ---------- Raakpercentage (idee 74) ----------
function tbHits(sells) {
  const v = sells.map((x) => x.realised).filter((x) => isNum(x) && x !== 0), w = v.filter((x) => x > 0), l = v.filter((x) => x < 0);
  return { n: v.length, win: w.length, pct: v.length ? w.length / v.length : null, avgW: mean(w), avgL: mean(l) };
}
function tbHitTile() {
  const H = tbHits(M.tx.sells), name = 'Raakpercentage';
  if (!H.n) return fullT(name, '<p class="muted">Na je eerste verkoop staat hier hoeveel verkopen winst gaven.</p>');
  return fullT(name, '<div class="scen-res">' + tbFig('Verkopen met winst', PCT0.format(H.pct), H.win + ' van de ' + H.n) +
    tbFig('Gemiddelde winst', isNum(H.avgW) ? seur(H.avgW) : '–', 'per verkoop met winst', tone(H.avgW)) +
    tbFig('Gemiddeld verlies', isNum(H.avgL) ? seur(H.avgL) : '–', isNum(H.avgL) ? 'per verkoop met verlies' : 'geen verkoop met verlies', tone(H.avgL)) + '</div>' +
    tbNote('Het gerealiseerde resultaat per verkoop, zoals Trading 212 het geeft. Vaak raak zegt weinig als een verlies veel groter is dan een winst.'));
}

// ---------- Vijf beslissingen die telden (idee 80) ----------
// De vijf grootste verschillen; staat er maar één richting tussen, dan maakt de laatste plaats voor de andere kant
function tbTop5(list) {
  const a = list.slice().sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff)), top = a.slice(0, 5);
  const other = top.length === 5 && a.find((x) => x.diff * top[0].diff < 0);
  if (other && !top.includes(other) && top.every((x) => x.diff * top[0].diff > 0)) top[4] = other;
  return top;
}
function tbTop5Tile() {
  const top = tbTop5(tbEffects()), name = 'Vijf beslissingen die telden';
  if (!top.length) return fullT(name, '<p class="muted">Na je eerste order staat hier welke orders het meeste verschil maakten.</p>');
  return fullT(name, tbTable(['Order', 'Nu waard', 'Verschil'], top.map((e) => '<tr><th scope="row">' + esc((e.x.side === 'SELL' ? 'Verkoop ' : 'Koop ') + e.x.tk) + tbSub(tbDate(e.x.t) + ', ' + eur(e.x.net)) + '</th><td class="num">' + esc(eur(e.worth)) + '</td>' + tbCell(e.diff, seur(e.diff)) + '</tr>')) +
    tbNote('Het verschil is tegenover niets doen. Dat betekent bij een koop: het geld laten staan. Bij een verkoop: de aandelen houden. Zonder dividend. Orders van aandelen zonder actuele koers tellen niet mee.'));
}

// ---------- Instapmoment tegenover gespreid kopen (idee 11) ----------
function tbEntry(buys, L) {
  const B = buys.filter((x) => x.qty > 0 && x.net > 0);
  if (B.length < 2) return null;
  const a = B[0].t, b = B[B.length - 1].t, P = L.pts.filter((p) => p.t >= dayStart(a) && p.t <= b);
  if (P.length < 5 || P[0].t - a > 6 * DAY) return null;
  // Stuks van nu: na een splitsing telt de koerslijn (zelfde grens als bij tbEffect)
  const net = sum(B.map((x) => x.net)), q = sum(B.map((x) => { const p = tbAt(L.pts, x.t), k = p ? x.net / x.qty / p.v : 1; return k > 1.6 || k < 0.625 ? x.net / p.v : x.qty; }));
  const avg = mean(P.map((p) => p.v));
  return { a, b, n: B.length, net, own: net / q, avg, diff: net / q / avg - 1, spread: q * avg };
}
function tbEntryTile() {
  const rows = [...M.tx.byTk.keys()].map((tk) => { const E = tbEntry(M.tx.buys.filter((x) => x.tk === tk), tbLine(tk)); return E && Object.assign(E, { tk }); }).filter(Boolean).sort((a, b) => b.net - a.net);
  const name = 'Instapmoment tegenover gespreid kopen';
  if (!rows.length) return fullT(name, '<p class="muted">Dit komt zodra je een aandeel minstens twee keer kocht en de koersen daartussen bekend zijn.</p>');
  const net = sum(rows.map((r) => r.net)), d = net / sum(rows.map((r) => r.spread)) - 1;
  const L = moreRows('tb-instap', rows.map((r) => '<tr><th scope="row">' + esc(r.tk) + tbSub(r.n + ' keer sinds ' + fMonYr.format(r.a)) + '</th><td class="num">' + esc(eur(r.own)) + '</td><td class="num">' + esc(eur(r.avg)) + '</td>' + tbCell(-r.diff, spct1(r.diff)) + '</tr>'), 10, 'analyse');
  return fullT(name, '<p class="small">Alles samen kocht je <b>' + esc(P1.format(Math.abs(d))) + (d <= 0 ? ' goedkoper' : ' duurder') + '</b> dan de gemiddelde koers in de periode waarin je kocht.</p>' +
    tbTable(['Aandeel', 'Jouw prijs', 'Gemiddeld', 'Verschil'], [L.rows]) + L.btn +
    tbNote('Per stuk in euro, van je eerste tot je laatste aankoop. Alleen een terugblik: het zegt niets over een volgend instapmoment.'));
}

document.addEventListener('click', (e) => {
  const b = near(e, '[data-tb-month]');
  if (!b) return;
  tbPick = b.dataset.tbMonth || '';
  refresh('analyse');
});

addTile('an-ret', 'tb-waterval', tbWaterfallTile);
addTile('an-ret', 'tb-kantel', tbTippingTile);
addTile('an-ret', 'tb-bevroren', tbFrozenTile);
addTile('an-ret', 'tb-beste', tbBestTile);
addTile('an-ret', 'tb-geluk', tbLuckTile, tbLuckDraw);
addTile('an-ret', 'tb-nacht', tbNightTile);
addTile('an-ret', 'tb-inlegdag', tbDepositTile);
addTile('an-ret', 'tb-herstel', tbRecoverTile);
addTile('an-trade', 'tb-reden', tbWhyTile);
addTile('an-trade', 'tb-raak', tbHitTile);
addTile('an-trade', 'tb-vijf', tbTop5Tile);
addTile('an-trade', 'tb-instap', tbEntryTile);

Object.assign(EN, {
  'Maandwaterval': 'Monthly waterfall', 'Koersresultaat': 'Price result', 'Valuta-effect': 'Currency effect', 'Dividend en rente': 'Dividend and interest', 'Overig': 'Other', 'Alle maanden als tabel': 'All months as a table',
  'Kantelpunt': 'Tipping point', 'Koerswinst': 'Price gain', 'Bevroren portefeuille': 'Frozen portfolio', 'Handelen leverde op': 'Trading added', 'Niets gekocht of verkocht': 'Nothing bought or sold', 'Wat je echt deed': 'What you actually did',
  'De tien beste dagen': 'The ten best days', 'Alle dagen': 'All days', 'Zonder de tien beste': 'Without the ten best', 'Zonder de tien slechtste': 'Without the ten worst',
  'Geluk of keuze': 'Luck or choice', 'Nacht tegenover dag': 'Night versus day', 'Tussen slot en opening': 'Between close and open', 'Tijdens de beurs': 'During trading hours',
  'Maakt je inlegdag uit?': 'Does your deposit day matter?', 'Inleg op': 'Deposit on', 'Nu waard': 'Worth now', 'Jouw eigen dagen': 'Your own days',
  'Hersteltabel': 'Recovery table', 'Tot aankoopprijs': 'To purchase price', 'Tot vorige top': 'To previous peak',
  'Resultaat per reden': 'Result per reason', 'Geen reden': 'No reason', 'Raakpercentage': 'Hit rate', 'Verkopen met winst': 'Sales with a profit', 'Gemiddelde winst': 'Average profit', 'Gemiddeld verlies': 'Average loss',
  'Vijf beslissingen die telden': 'Five decisions that mattered', 'Instapmoment tegenover gespreid kopen': 'Entry timing versus spreading purchases', 'Jouw prijs': 'Your price',
});
