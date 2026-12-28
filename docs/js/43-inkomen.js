/* Investeringstracker – dividend, inleg en leven van je vermogen (ideeën 18, 99, 101, 102, 106 en 111).
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

Object.assign(EN, {
  'Verwacht en ontvangen dividend': 'Expected and received dividends', 'Dividend nader bekeken': 'A closer look at dividends',
  'Pauze in je inleg': 'A break in your deposits', 'Leven van je vermogen': 'Living off your savings',
  'Dividendcijfers nu ophalen': 'Fetch dividend figures now', 'Bezig met ophalen…': 'Fetching…',
});
Object.assign(GLOSS, {
  payout: ['Uitkeringsratio', 'Welk deel van de winst een bedrijf als dividend uitkeert. Boven 100% betaalt het meer uit dan het verdiende; dat kan een tijdje, bijvoorbeeld uit spaargeld of met een lening.'],
  vrijekas: ['Vrije kasstroom', 'Het geld dat een bedrijf overhoudt na de dagelijkse kosten en de investeringen. Dividend wordt uit geld betaald, niet uit boekhoudkundige winst.'],
});

const ikTile = (title, body, full) => '<section class="tile pad' + (full ? ' full' : '') + '"><h3>' + esc(T(title)) + '</h3>' + body + '</section>';
// Grote bedragen ver in de toekomst: zonder centen
const ikEur = (v, f) => (f || eur)(Math.round(v)).replace(/[.,]00(?=\D*$)/, '');
const ikDivIn = () => (data && data.ext2 && data.ext2.divIn) || {};

// ---------- Verwacht tegenover ontvangen, met eenmalige uitkeringen apart (ideeën 99 en 102) ----------
// Verwachting: het aangekondigde bedrag na bronbelasting als de tracker dat vooraf zag, anders de vorige gewone
// uitkering omgerekend naar het aantal aandelen van nu.
function ikDivRows(received, exp) {
  const prev = new Map(), out = [];
  received.forEach((d) => {
    const a = (exp || []).find((x) => { const n = (d.t - ymd(x.pay)) / DAY; return x.tk === d.ticker && n >= -5 && n <= 40; });
    const p = prev.get(d.ticker);
    let want = null, how = '';
    if (d.extra) how = 'eenmalig';
    else if (a && isNum(a.eur)) { const w = WHT[curOfTk(d.ticker)]; want = a.eur * (1 - (w == null ? 0.15 : w)); how = 'aangekondigd'; }
    else if (p) { want = p.qty && d.qty ? p.amount / p.qty * d.qty : p.amount; how = 'zoals vorige keer'; }
    if (!d.extra) prev.set(d.ticker, d);
    out.push({ d, want, how });
  });
  return out;
}
function ikExpectTile() {
  const E = M.ev, I = ikDivIn();
  const title = 'Verwacht en ontvangen dividend';
  if (!E.received.length) return ikTile(title, '<p class="muted">Na je eerste uitkeringen staat hier per keer wat je kon verwachten en wat er binnenkwam.</p>', true);
  const rows = ikDivRows(E.received, I.exp).slice(-12).reverse();
  const extra = sum(E.received.filter((d) => d.extra && d.t > Date.now() - 365 * DAY).map((d) => d.amount));
  const miss = I.missing || [];
  return ikTile(title,
    (miss.length ? '<ul class="conc-list">' + miss.map((x) => '<li><b>' + esc(x.tk) + '</b>: ' + esc('nog niet binnen. Verwacht rond ' + fDM.format(ymd(x.date)) + (isNum(x.eur) ? ', ongeveer ' + eur(x.eur) : '') +
      (x.why === 'aangekondigd' ? ' (aangekondigd).' : ' (zoals vorig jaar).')) + '</li>').join('') + '</ul>' : '<p class="small">Er ontbreekt geen uitkering, voor zover de tracker kan zien.</p>') +
    '<div class="tbl-wrap" style="margin-top:10px"><table class="tbl"><thead><tr><th>Datum</th><th>Aandeel</th><th class="num">Verwacht</th><th class="num">Ontvangen</th><th class="num">Verschil</th></tr></thead><tbody>' +
    rows.map(({ d, want, how }) => '<tr><td>' + esc(fDM.format(d.t)) + '</td><td><b>' + esc(d.ticker) + '</b></td><td class="num">' + esc(isNum(want) ? eur(want) : '–') + '<span class="sub">' + esc(how) + '</span></td>' +
      '<td class="num">' + esc(eur(d.amount)) + '</td><td class="num">' + esc(isNum(want) ? seur(Math.round((d.amount - want) * 100) / 100) : '–') + '</td></tr>').join('') + '</tbody></table></div>' +
    '<p class="sub" style="margin-top:8px">' + (extra > 0 ? esc('Eenmalig extra dividend in de laatste twaalf maanden: ' + eur(extra) + '. Dat telt niet mee in je verwachte jaarinkomen. ') : '') +
    'Verschillen komen vaak door de wisselkoers en de bronbelasting. Zonder aankondiging let de tracker op uitkeringen die vorig jaar rond deze tijd wel kwamen.</p>', true);
}
addTile('pl-div', 'ik-verwacht', ikExpectTile);

// ---------- Uitkeringsratio, kasstroom en jaren op rij verhoogd (ideeën 18 en 101) ----------
// Jaren op rij dat het dividend per aandeel steeg: g = [[jaar, groei], …] oplopend, zoals de Worker het levert
function ikRaises(g) {
  let n = 0;
  for (let i = (g || []).length - 1; i >= 0 && g[i][1] > 0.0005 && (!n || g[i + 1][0] - g[i][0] === 1); i--) n++;
  return n;
}
// Zonder SEC-cijfers: uit je eigen uitkeringen, telkens tegenover die van een jaar eerder
function ikOwnRaises(list) {
  const ps = (d) => (d.perShare > 0 ? d.perShare : d.qty > 0 ? d.amount / d.qty : null);
  const l = list.filter((d) => !d.extra && ps(d) != null);
  let cur = l[l.length - 1], n = 0, seen = 0;
  while (cur) {
    const c = cur, p = l.find((d) => Math.abs((c.t - d.t) / DAY - 365) <= 35);
    if (!p) break;
    seen++;
    if (!(ps(c) > ps(p) * 1.0005)) break;
    n++; cur = p;
  }
  return { n, seen };
}
function ikCheckTile() {
  const sec = ikDivIn().sec || {};
  const tks = M.companies.filter((c) => !isFundC(c) && (M.ev.byTk.has(c.tk) || sec[c.tk])).map((c) => c.tk);
  const title = 'Dividend nader bekeken';
  if (!tks.length) return ikTile(title, '<p class="muted">Zodra een van je aandelen dividend uitkeert, staat hier hoe ruim het bedrijf dat kan betalen.</p>', true);
  const jr = (n) => n + ' jaar';
  const has = demo ? Object.keys(sec).length > 0 : FEAT().has.sec;
  const row = (tk) => {
    const s = sec[tk] || {}, v = (k) => (s[k] && isNum(s[k].v) ? s[k].v : null);
    const paid = v('paid'), net = v('net'), fcf = v('cfo') != null && v('capex') != null ? v('cfo') - v('capex') : null;
    const part = (x) => (paid == null || x == null ? '–' : x <= 0 ? 'negatief' : PCT0.format(paid / x));
    const own = ikOwnRaises(M.ev.received.filter((d) => d.ticker === tk));
    const last = s.dps ? s.dps[s.dps.length - 1] : null;
    const up = s.dps ? (ikRaises(s.dps) === s.dps.length ? 'minstens ' : '') + jr(ikRaises(s.dps)) : own.seen ? jr(own.n) : '–';
    const sub = last ? 'laatst ' + spct1(last[1]) + ' in ' + last[0] : own.seen ? 'uit je eigen uitkeringen' : 'nog geen jaar te vergelijken';
    return '<tr class="rowlink" data-ticker="' + esc(tk) + '"><td><b>' + esc(tk) + '</b></td><td class="num">' + esc(part(net)) + '</td><td class="num">' + esc(part(fcf)) + '</td>' +
      '<td class="num">' + esc(up) + '<span class="sub">' + esc(sub) + '</span></td></tr>';
  };
  const gaps = tks.some((tk) => !sec[tk] || (sec[tk].todo || []).length);
  return ikTile(title, '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Aandeel</th><th class="num">' + trm('Deel van de winst', 'payout') + '</th><th class="num">' + trm('Deel van de vrije kasstroom', 'vrijekas') + '</th><th class="num">Op rij verhoogd</th></tr></thead><tbody>' +
    tks.map(row).join('') + '</tbody></table></div>' +
    (!has ? '<p class="small muted" style="margin-top:8px">Winst en kasstroom komen uit de cijfers die bedrijven bij de SEC indienen. ' + fixBtn('SEC_CONTACT') + '</p>'
      : gaps && !demo ? '<p class="small muted" style="margin-top:8px">De Worker vult dit aan met ongeveer één bedrijf per dag. Bedrijven zonder Amerikaanse cijfers blijven leeg. <button type="button" class="linklike small" data-ik-sec>' + esc(T('Dividendcijfers nu ophalen')) + '</button></p>' : '') +
    '<p class="sub" style="margin-top:8px">Over de laatste vier kwartalen, uit de SEC-cijfers. Een laag deel betekent ruimte, geen belofte: een bedrijf kan het dividend altijd verlagen. Bij banken en vastgoed zeggen winst en kasstroom hierover weinig. Geen advies.</p>', true);
}
addTile('pl-div', 'ik-cijfers', ikCheckTile);
document.addEventListener('click', async (e) => {
  const b = /** @type {any} */ (near(e, '[data-ik-sec]'));
  if (!b) return;
  b.disabled = true; b.textContent = T('Bezig met ophalen…');
  try {
    // Elke vraag haalt hoogstens acht reeksen op; twintig rondes is ruim genoeg voor dertig bedrijven
    for (let i = 0, left = 1; left > 0 && i < 20; i++) {
      const j = await workerCall('/api/dividend', { method: 'POST' });
      if (j.sec) data.ext2 = Object.assign({}, data.ext2, { divIn: Object.assign({}, ikDivIn(), { sec: j.sec }) });
      if (j.error) throw new Error(j.error);
      left = j.left;
    }
  } catch (err) { toastErr('Ophalen lukte niet: ' + String(err && err.message || err).slice(0, 120)); }
  refresh('plan');
});

// ---------- Een pauze in je inleg (idee 106) ----------
function ikPauseTile() {
  const monthly = plxMonthlyNow(), years = Math.max(2, Math.min(40, plan.years || 10)), start = M.accountNow || 0;
  if (!monthly) return ikTile('Pauze in je inleg', '<p class="muted">Vul bij de vooruitblik in hoeveel je per maand inlegt, dan staat hier wat een pauze doet.</p>');
  const end = (pause) => plxEnd(plxPath({ start, monthly, r: 0.07, months: years * 12, events: [{ m: 0, pause, amount: 0 }] }));
  const base = end(0);
  return ikTile('Pauze in je inleg', '<p class="sub">Wat je na ' + years + ' jaar hebt als je nu een tijd niets inlegt en daarna gewoon doorgaat.</p>' +
    '<div class="tbl-wrap" style="margin-top:8px"><table class="tbl"><thead><tr><th>Pauze</th><th class="num">Niet ingelegd</th><th class="num">Na ' + years + ' jaar</th><th class="num">Verschil</th></tr></thead><tbody>' +
    [0, 3, 6, 12].map((m) => '<tr><td>' + (m ? m + ' maanden' : 'geen') + '</td><td class="num">' + esc(m ? eur(m * monthly) : '–') + '</td><td class="num">' + esc(ikEur(end(m))) + '</td><td class="num">' + esc(m ? ikEur(end(m) - base, seur) : '–') + '</td></tr>').join('') +
    '</tbody></table></div><p class="sub" style="margin-top:8px">Gerekend met ' + esc(eur(monthly)) + ' per maand en 7% per jaar. Het geld dat je niet inlegt, heb je dan wel achter de hand. Rekenvoorbeeld, geen advies.</p>');
}
addTile('pl-vooruit', 'ik-pauze', ikPauseTile);

// ---------- Wat als je per maand anders inlegt (idee 192) ----------
// Vooruit: het nieuwe bedrag gaat in na een aantal maanden en stijgt elk jaar daarna met een percentage; tot die tijd
// geldt je huidige inleg. Zelfde volgorde als plxPath: eerst het rendement van de maand, dan de inleg.
const ikIn = { amt: null, up: 0, wait: 0, years: 10, goal: null };
function ikInPath(o) {
  const rm = Math.pow(1 + o.r, 1 / 12) - 1, pts = [{ t: plxTAt(0), v: o.start }];
  let v = o.start, paid = 0;
  for (let k = 1; k <= o.years * 12; k++) {
    const add = k <= o.wait ? o.now : o.amt * Math.pow(1 + o.up / 100, Math.floor((k - 1 - o.wait) / 12));
    v = v * (1 + rm) + add; paid += add;
    pts.push({ t: plxTAt(k), v });
  }
  const real = plxMaybeReal(pts);
  return { pts: real, end: plxEnd(real), paid };
}
// Startbedrag per maand waarmee je op het doel uitkomt: de eindwaarde is een rechte lijn in dat bedrag
function ikInNeed(o, goal) {
  const e0 = ikInPath(Object.assign({}, o, { amt: 0 })).end, per = ikInPath(Object.assign({}, o, { amt: 1 })).end - e0;
  return goal <= e0 ? 0 : per > 1e-9 ? (goal - e0) / per : null;
}
// Terug: elke eerste van de maand sinds de eerste weekmeting extra erin, met het rendement dat je account zelf haalde
// (weekmetingen aan elkaar geschakeld, stortingen eruit, zoals accountTwr)
function ikInBack(extra, W, value, nowT) {
  if (W.length < 2) return null;
  let x = 1;
  const idx = [{ t: W[0].t, v: 1 }], step = (a, b, dep, t) => { const r = a > 0 ? (b - dep) / a - 1 : 0; if (Math.abs(r) < 0.5) x *= 1 + r; idx.push({ t, v: x }); };
  W.slice(1).forEach((w, i) => step(W[i].accountValue, w.accountValue, isNum(w.newDeposits) ? w.newDeposits : 0, w.t));
  step(W[W.length - 1].accountValue, value, 0, Math.max(nowT, idx[idx.length - 1].t));
  const d0 = new Date(W[0].t);
  let n = 0, now = 0;
  for (let k = 0; k < 1200; k++) {
    const t = new Date(d0.getFullYear(), d0.getMonth() + k, 1).getTime();
    if (t > nowT) break;
    if (t < W[0].t) continue;
    now += extra * x / idx.filter((p) => p.t <= t).pop().v; n++;
  }
  return n ? { n, paid: extra * n, now, from: W[0].t } : null;
}
function ikInModel() {
  const now = plxMonthlyNow(), amt = isNum(ikIn.amt) ? ikIn.amt : now + 50, start = M.accountNow || 0;
  const G = goalsOf().filter((g) => g.target > start).sort((a, b) => a.target - b.target)[0];
  const goal = ikIn.goal || (M.settings.goal > start ? M.settings.goal : G ? G.target : null);
  const wait = Math.min(ikIn.wait, ikIn.years * 12), base = { start, now, amt, up: ikIn.up, wait, years: ikIn.years };
  const rows = SCEN.map(([label, rate]) => {
    const r = Number(rate), o = Object.assign({ r }, base), A = ikInPath(Object.assign({}, o, { amt: now, up: 0, wait: 0 })), B = ikInPath(o);
    return { label, r, A, B, need: goal ? ikInNeed(o, goal) : null };
  });
  const W = M.weeksNow.filter((w) => isNum(w.accountValue));
  return Object.assign(base, { goal, rows, mid: rows[1], back: Math.abs(amt - now) >= 1 ? ikInBack(amt - now, W, M.accountNow, Date.now()) : null });
}
function ikInTile() {
  const K = ikInModel(), d = K.amt - K.now, B = K.back, mid = K.mid, dEnd = mid.B.end - mid.A.end;
  const num = (k, label, v, min, max, step, unit) => '<label>' + esc(T(label)) + '<span class="eur-in">' + unit + '<input type="number" inputmode="decimal" min="' + min + '" max="' + max + '" step="' + step + '" data-ik-inleg="' + k + '" value="' + esc(String(v)) + '"' + (k === 'goal' ? ' placeholder="' + esc(T('geen')) + '"' : '') + '></span></label>';
  const seg = '<div class="seg light" role="group" aria-label="Aantal jaren">' + [5, 10, 20, 30].map((y) => '<button type="button" data-ik-inleg-y="' + y + '" aria-pressed="' + (K.years === y) + '">' + y + ' jaar</button>').join('') + '</div>';
  const need = (v) => (v == null ? 'kan niet' : v < 0.5 ? 'geen nieuwe inleg' : ikEur(Math.ceil(v)));
  return ikTile('Andere inleg per maand', '<p class="sub">' + esc('Nu reken je met ' + ikEur(K.now) + ' per maand. Vul in wat je wilt proberen; je plan verandert er niet door.') + '</p>' +
    '<div class="plan-inputs" style="margin-top:8px">' + num('amt', 'Nieuwe inleg per maand', Math.round(K.amt), 0, 1000000, 10, '€') + num('up', 'Elk jaar erbij', ikIn.up, 0, 25, 0.5, '%') +
    num('wait', 'Gaat in over (maanden)', ikIn.wait, 0, 360, 1, '') + num('goal', 'Doelbedrag', K.goal ? Math.round(K.goal) : '', 0, 1000000000, 500, '€') + seg + '</div>' +
    '<div class="chart" data-chart="ik-inleg" style="height:190px;margin-top:10px"></div><div class="xlabels" data-x="ik-inleg"></div>' +
    '<div class="legend chart-legend" style="margin-top:6px"><span><i style="background:' + C.accent + '"></i>' + esc(T('Nieuwe inleg')) + '</span><span><i class="dash"></i>' + esc(T('Zoals nu')) + '</span></div>' +
    '<p class="small" style="margin-top:10px">' + esc('Bij 7% per jaar heb je na ' + K.years + ' jaar ' + ikEur(mid.B.end) + ' in plaats van ' + ikEur(mid.A.end) + ': ' + ikEur(dEnd, seur) + '. Daarvoor leg je zelf ' + ikEur(Math.abs(mid.B.paid - mid.A.paid)) + (mid.B.paid >= mid.A.paid ? ' meer' : ' minder') + ' in.') + '</p>' +
    '<div class="tbl-wrap" style="margin-top:8px"><table class="tbl"><thead><tr><th scope="col">Rendement per jaar</th><th scope="col" class="num">Zoals nu</th><th scope="col" class="num">Nieuwe inleg</th><th scope="col" class="num">Verschil</th>' + (K.goal ? '<th scope="col" class="num">Nodig voor je doel</th>' : '') + '</tr></thead><tbody>' +
    K.rows.map((x) => '<tr><th scope="row">' + esc(x.label + ', ' + PCT0.format(x.r)) + '</th><td class="num">' + esc(ikEur(x.A.end)) + '</td><td class="num">' + esc(ikEur(x.B.end)) + '</td><td class="num ' + tone(x.B.end - x.A.end) + '">' + esc(ikEur(x.B.end - x.A.end, seur)) + '</td>' +
      (K.goal ? '<td class="num">' + esc(need(x.need)) + '</td>' : '') + '</tr>').join('') + '</tbody></table></div>' +
    (K.goal ? '<p class="sub" style="margin-top:6px">' + esc('Nodig voor je doel: het bedrag per maand waarmee je over ' + K.years + ' jaar op ' + ikEur(K.goal) + ' uitkomt, met dezelfde jaarlijkse verhoging en ingangsdatum.') + '</p>' : '') +
    '<h4 class="small" style="margin-top:14px">' + esc(T('En als je dat al eerder had gedaan?')) + '</h4><p class="small">' +
    esc(B ? 'Had je sinds ' + fDM.format(B.from) + ' ' + fYear(B.from) + ' elke eerste van de maand ' + ikEur(Math.abs(d)) + (d > 0 ? ' meer' : ' minder') + ' ingelegd (' + B.n + ' keer, samen ' + ikEur(Math.abs(B.paid)) + '), dan stond er nu ongeveer ' + ikEur(Math.abs(B.now)) + (d > 0 ? ' meer' : ' minder') + ' op je account.'
      : Math.abs(d) < 1 ? 'Vul een ander bedrag in dan je huidige inleg.' : 'Hiervoor zijn weekmetingen van minstens twee weken met het begin van een maand ertussen nodig.') + '</p>' +
    plxRealToggle() +
    '<p class="sub" style="margin-top:8px">Vooruit zijn het vaste rendementen als voorbeeld; in het echt schommelt het en kan het ook negatief zijn. Terug gaat uit van het rendement dat je account zelf haalde, zonder extra orderkosten. ' + esc(plxRealNote(plxRealOn() ? { real: true } : null)) + ' Geen beleggingsadvies.</p>', true);
}
function ikInDraw(el) {
  const host = el.querySelector('[data-chart="ik-inleg"]');
  if (!host) return;
  const { A, B } = ikInModel().mid;
  lineChart(host, [{ pts: B.pts, color: C.accent, width: 3, label: T('Nieuwe inleg') }, { pts: A.pts, color: C.ink2, dash: true, width: 2, label: T('Zoals nu') }],
    { top: 0.06, bottom: 0.04, xl: el.querySelector('[data-x="ik-inleg"]'), xcount: 4, xfmt: (t) => fYear(t), tfmt: (t) => fMonY.format(t) });
}
addTile('pl-watals', 'ik-inleg', ikInTile, ikInDraw);
document.addEventListener('click', (e) => {
  const b = near(e, '[data-ik-inleg-y]');
  if (b) { ikIn.years = Number(b.dataset.ikInlegY); refresh('plan'); }
});
document.addEventListener('change', (e) => {
  const el = near(e, '[data-ik-inleg]');
  if (!el) return;
  const k = el.dataset.ikInleg, v = Math.max(Number(el.min), Math.min(Number(el.max), Number(el.value) || 0));
  ikIn[k] = el.value === '' ? (k === 'up' || k === 'wait' ? 0 : null) : k === 'wait' ? Math.round(v) : v;
  refresh('plan');
});
Object.assign(EN, { 'Andere inleg per maand': 'A different monthly deposit', 'Nieuwe inleg per maand': 'New deposit per month', 'Nieuwe inleg': 'New deposit', 'Zoals nu': 'As now', 'Elk jaar erbij': 'Yearly raise', 'Gaat in over (maanden)': 'Starts in (months)',
  'Nodig voor je doel': 'Needed for your goal', 'En als je dat al eerder had gedaan?': 'And if you had done that earlier?', 'Rendement per jaar': 'Return per year' });

// ---------- Leven van je vermogen (idee 111) ----------
// Elk startjaar sinds 1928 met Amerikaanse jaarrendementen (S&P 500 met dividend en 10-jaars staatsobligaties, Aswath
// Damodaran, NYU Stern) en de Amerikaanse prijsindex (jaargemiddelde CPI-U, Minneapolis Fed), alles tot en met 2025.
const IK_Y0 = 1928;
const IK_SP = [43.81, -8.3, -25.12, -43.84, -8.64, 49.98, -1.19, 46.74, 31.94, -35.34, 29.28, -1.1, -10.67, -12.77, 19.17, 25.06, 19.03, 35.82, -8.43, 5.2, 5.7, 18.3, 30.81, 23.68, 18.15, -1.21, 52.56, 32.6, 7.44, -10.46, 43.72, 12.06, 0.34, 26.64, -8.81, 22.61, 16.42, 12.4, -9.97, 23.8, 10.81, -8.24, 3.56, 14.22, 18.76, -14.31, -25.9, 37, 23.83, -6.98, 6.51, 18.52, 31.74, -4.7, 20.42, 22.34, 6.15, 31.24, 18.49, 5.81, 16.54, 31.48, -3.06, 30.23, 7.49, 9.97, 1.33, 37.2, 22.68, 33.1, 28.34, 20.89, -9.03, -11.85, -21.97, 28.36, 10.74, 4.83, 15.61, 5.48, -36.55, 25.94, 14.82, 2.1, 15.89, 32.15, 13.52, 1.38, 11.77, 21.61, -4.23, 31.21, 18.02, 28.47, -18.04, 26.06, 24.88, 17.78];
const IK_BOND = [0.84, 4.2, 4.54, -2.56, 8.79, 1.86, 7.96, 4.47, 5.02, 1.38, 4.21, 4.41, 5.4, -2.02, 2.29, 2.49, 2.58, 3.8, 3.13, 0.92, 1.95, 4.66, 0.43, -0.3, 2.27, 4.14, 3.29, -1.34, -2.26, 6.8, -2.1, -2.65, 11.64, 2.06, 5.69, 1.68, 3.73, 0.72, 2.91, -1.58, 3.27, -5.01, 16.75, 9.79, 2.82, 3.66, 1.99, 3.61, 15.98, 1.29, -0.78, 0.67, -2.99, 8.2, 32.81, 3.2, 13.73, 25.71, 24.28, -4.96, 8.22, 17.69, 6.24, 15, 9.36, 14.21, -8.04, 23.48, 1.43, 9.94, 14.92, -8.25, 16.66, 5.57, 15.12, 0.38, 4.49, 2.87, 1.96, 10.21, 20.1, -11.12, 8.46, 16.04, 2.97, -9.1, 10.75, 1.28, 0.69, 2.8, -0.02, 9.64, 11.33, -4.42, -17.83, 3.88, -1.64, 7.8];
const IK_CPI = [17.4, 17.2, 17.2, 16.7, 15.2, 13.6, 12.9, 13.4, 13.7, 13.9, 14.4, 14.1, 13.9, 14, 14.7, 16.3, 17.3, 17.6, 18, 19.5, 22.3, 24, 23.8, 24.1, 26, 26.6, 26.8, 26.9, 26.8, 27.2, 28.1, 28.9, 29.2, 29.6, 29.9, 30.3, 30.6, 31, 31.5, 32.5, 33.4, 34.8, 36.7, 38.8, 40.5, 41.8, 44.4, 49.3, 53.8, 56.9, 60.6, 65.2, 72.6, 82.4, 90.9, 96.5, 99.6, 103.9, 107.6, 109.6, 113.6, 118.3, 124, 130.7, 136.2, 140.3, 144.5, 148.2, 152.4, 156.9, 160.5, 163, 166.6, 172.2, 177.1, 179.9, 184, 188.9, 195.3, 201.6, 207.3, 215.3, 214.5, 218.1, 224.9, 229.6, 233, 236.7, 237, 240, 245.1, 251.1, 255.7, 258.8, 271, 292.7, 304.7, 313.7, 321.9];
const IK_PLANS = [['vast', 'Vast bedrag', 'elk jaar hetzelfde, mee met de prijzen'], ['rem', 'Vast bedrag met rem', '10% minder na een jaar met verlies'], ['deel', 'Vast percentage', 'elk jaar hetzelfde deel van wat er dan is']];
const ikLive = { cap: null, amt: null, years: 30, mix: 100 };
// Rendement na inflatie in jaar i (0 = 1928) met mix% aandelen en de rest obligaties
const ikReal = (i, mix) => (1 + (IK_SP[i] * mix + IK_BOND[i] * (100 - mix)) / 1e4) / (IK_CPI[i + 1] / IK_CPI[i]) - 1;
// Eén startjaar doorlopen, in euro's van nu: aan het begin van elk jaar opnemen, daarna het rendement
function ikRun(plan2, cap, amt, rets) {
  const path = [cap], pay = [];
  let v = cap;
  rets.forEach((r, i) => {
    const want = plan2 === 'deel' ? v * amt / cap : plan2 === 'rem' && i && rets[i - 1] < 0 ? amt * 0.9 : amt;
    const w = Math.min(v, want);
    v = (v - w) * (1 + r);
    pay.push(w); path.push(v);
  });
  const empty = path.findIndex((x) => x < cap * 1e-6);
  return { path, min: Math.min(...pay), end: v, empty: empty < 0 ? null : empty };
}
function ikLiveModel(o) {
  const starts = [];
  for (let s = 0; s + o.years <= IK_SP.length; s++) {
    const rets = Array.from({ length: o.years }, (_, k) => ikReal(s + k, o.mix));
    starts.push({ y: IK_Y0 + s, r: Object.fromEntries(IK_PLANS.map(([k]) => [k, ikRun(k, o.cap, o.amt, rets)])) });
  }
  const plans = IK_PLANS.map(([k, name, sub]) => {
    const all = starts.map((x) => x.r[k]), ends = all.map((x) => x.end).sort((a, b) => a - b);
    return { k, name, sub, ok: all.filter((x) => x.empty == null).length, n: all.length, min: Math.min(...all.map((x) => x.min)), mid: ends[Math.floor(ends.length / 2)] };
  });
  // De slechtste startjaren bij het vaste bedrag, minstens vijf jaar uit elkaar
  const bad = [];
  starts.slice().sort((a, b) => (a.r.vast.empty || 99) - (b.r.vast.empty || 99) || a.r.vast.end - b.r.vast.end)
    .forEach((x) => { if (bad.length < 4 && bad.every((b) => Math.abs(b.y - x.y) >= 5)) bad.push(x); });
  return { plans, bad, n: starts.length };
}
function ikLiveIn() {
  const P = userPrefs(), costs = isNum(P.fireCosts) ? P.fireCosts : 2000;
  const amt = ikLive.amt || costs * 12;
  return { amt, cap: ikLive.cap || Math.max(M.accountNow || 0, amt * 25), years: ikLive.years, mix: ikLive.mix };
}
const ikColor = (i) => [C.accent, C.ink2, C.gain][i];
function ikLiveTile() {
  const o = ikLiveIn(), R = ikLiveModel(o);
  const seg = (key, opts, label) => '<div class="seg light" role="group" aria-label="' + esc(label) + '">' + opts.map(([v, l]) => '<button type="button" data-ik-live="' + key + '" data-v="' + v + '" aria-pressed="' + (o[key] === v) + '">' + esc(l) + '</button>').join('') + '</div>';
  const out = (x) => (x.empty != null ? 'op na ' + x.empty + ' jaar' : ikEur(x.end));
  const b = R.bad[0];
  return ikTile('Leven van je vermogen', '<p class="sub">Drie manieren om elk jaar geld op te nemen, doorgerekend voor elk startjaar sinds ' + IK_Y0 + '. Bedragen zijn in euro’s van nu.</p>' +
    '<div class="plan-inputs" style="margin-top:8px"><label>Vermogen bij de start<span class="eur-in">€<input type="number" min="1000" step="1000" data-ik-in="cap" value="' + Math.round(o.cap) + '"></span></label>' +
    '<label>Opnemen per jaar<span class="eur-in">€<input type="number" min="100" step="500" data-ik-in="amt" value="' + Math.round(o.amt) + '"></span></label>' +
    seg('years', [[20, '20 jaar'], [30, '30 jaar'], [40, '40 jaar']], 'Aantal jaren') + seg('mix', [[100, 'Alleen aandelen'], [60, '60% aandelen']], 'Verdeling') + '</div>' +
    '<div class="tbl-wrap" style="margin-top:10px"><table class="tbl"><thead><tr><th>Plan</th><th class="num">Geld bleef over</th><th class="num">Laagste jaaropname</th><th class="num">Eindwaarde, middelste</th></tr></thead><tbody>' +
    R.plans.map((p) => '<tr><td><b>' + esc(p.name) + '</b><span class="sub">' + esc(p.sub) + '</span></td><td class="num">' + p.ok + ' van ' + p.n + ' startjaren</td><td class="num">' + esc(ikEur(p.min)) + '</td><td class="num">' + esc(ikEur(p.mid)) + '</td></tr>').join('') + '</tbody></table></div>' +
    '<h4 class="small" style="margin-top:14px">Als je begon in een slecht jaar</h4><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Startjaar</th>' + R.plans.map((p) => '<th class="num">' + esc(p.name) + '</th>').join('') + '</tr></thead><tbody>' +
    R.bad.map((x) => '<tr><td>' + x.y + '</td>' + R.plans.map((p) => '<td class="num">' + esc(out(x.r[p.k])) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>' +
    '<p class="small" style="margin-top:12px">Begonnen in ' + b.y + ', het slechtste startjaar:</p><div class="chart" data-chart="ik-live" style="height:180px"></div><div class="xlabels" data-x="ik-live"></div>' +
    '<div class="legend chart-legend" style="margin-top:6px">' + R.plans.map((p, i) => '<span><i style="background:' + ikColor(i) + '"></i>' + esc(p.name) + '</span>').join('') + '</div>' +
    '<p class="sub" style="margin-top:8px">Amerikaanse aandelen, staatsobligaties en inflatie (Damodaran, NYU Stern; Minneapolis Fed), zonder kosten en belasting. De Verenigde Staten deden het beter dan veel andere landen, en de toekomst kan slechter zijn. Rekenvoorbeeld, geen advies.</p>', true);
}
function ikLiveDraw(el) {
  const host = el.querySelector('[data-chart="ik-live"]');
  if (!host) return;
  const b = ikLiveModel(ikLiveIn()).bad[0];
  lineChart(host, IK_PLANS.map(([k, name], i) => ({ pts: b.r[k].path.map((v, j) => ({ t: new Date(b.y + j, 0, 1).getTime(), v })), color: ikColor(i), width: i ? 2 : 3, dash: i === 1, label: name })),
    { top: 0.06, bottom: 0.04, zoom: false, xl: el.querySelector('[data-x="ik-live"]'), xcount: 4, xfmt: (t) => fYear(t), tfmt: (t) => fYear(t) });
}
addTile('pl-div', 'ik-leven', ikLiveTile, ikLiveDraw);
document.addEventListener('click', (e) => {
  const b = near(e, '[data-ik-live]');
  if (b) { ikLive[b.dataset.ikLive] = Number(b.dataset.v); refresh('plan'); }
});
document.addEventListener('change', (e) => {
  const el = near(e, '[data-ik-in]');
  if (!el) return;
  const v = Number(el.value);
  ikLive[el.dataset.ikIn] = v >= Number(el.min) ? v : null;
  refresh('plan');
});
