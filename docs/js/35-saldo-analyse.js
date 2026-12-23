/* Investeringstracker – vrij saldo door de tijd (Accountwaarde), rendement per maand als tabel, rendement tegenover
 * beweeglijkheid per positie en de stijl van je portefeuille (ideeën 2, 15, 16 en 17 uit ideeen.md)
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

// ---------- Vrij saldo door de tijd (idee 2) ----------
// Het saldo per dag uit het saldoverloop (cashModel: de metingen van de Worker, daarvóór teruggerekend uit weken en
// orders), per maand het gemiddelde en de rente uit de CSV-import, als die er is.
function cashDays() {
  const K = cashModel();
  if (!K) return [];
  const W = M.weeks.filter((w) => isNum(w.cash));
  const end = M.lastT || Date.now();
  const first = Math.max(W.length ? W[0].t : end - 90 * DAY, end - 400 * DAY);
  const out = [];
  for (let t = dayStart(first) + DAY - 1; t < end + DAY; t += DAY) {
    const at = Math.min(t, end);
    const v = K.at(at);
    if (isNum(v)) out.push({ t: at, v: Math.max(0, v) });
  }
  return out;
}
function cashMonths(pts) {
  const by = new Map();
  pts.forEach((p) => { const k = monKey(p.t); if (!by.has(k)) by.set(k, { k, t: p.t, vals: [] }); by.get(k).vals.push(p.v); });
  const ints = ((data.ext2 && data.ext2.interest) || []).filter((x) => x && isNum(Number(x.amount)));
  const hasInt = !!(data.ext2 && data.ext2.interest);
  return [...by.values()].map((m) => {
    const rente = ints.filter((x) => String(x.date).slice(0, 7) === m.k).reduce((s, x) => s + Number(x.amount), 0);
    const avg = mean(m.vals);
    return { k: m.k, t: m.t, avg, low: Math.min(...m.vals), high: Math.max(...m.vals), rente: hasInt ? rente : null, yr: hasInt && avg > 0 ? rente / avg * 12 : null };
  });
}
function cashHistTile() {
  const pts = cashDays();
  if (pts.length < 2) {
    return '<section class="tile pad cash-hist"><h3>Vrij saldo door de tijd</h3><p class="muted">Het verloop van je vrije saldo komt na de eerste weekmeting.</p></section>';
  }
  const Ms = cashMonths(pts).slice(-12).reverse();
  const fMonY = new Intl.DateTimeFormat(LOCALE, { month: 'short', year: 'numeric' });
  const rows = Ms.map((m) => '<tr><th scope="row">' + esc(fMonY.format(m.t)) + '</th><td class="num" data-tip="' + esc('laagste ' + eur(m.low) + ', hoogste ' + eur(m.high)) + '">' + esc(eur(m.avg)) + '</td>' +
    '<td class="num">' + esc(isNum(m.rente) ? eur(m.rente) : '–') + '</td><td class="num">' + esc(isNum(m.yr) ? P1.format(m.yr) : '–') + '</td></tr>').join('');
  const avgAll = mean(pts.slice(-365).map((p) => p.v));
  return '<section class="tile pad cash-hist"><h3>Vrij saldo door de tijd</h3>' +
    '<div id="d-cash-chart" class="chart" role="img" aria-label="Verloop van je vrije saldo"></div><div id="d-cash-x" class="xlabels"></div>' +
    '<p class="sub" style="margin:6px 0 10px">Gemiddeld ' + esc(eur(avgAll)) + ' vrij over de getoonde periode; nu ' + esc(eur(M.cash || 0)) + '.</p>' +
    '<div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">Maand</th><th scope="col" class="num">Gemiddeld</th><th scope="col" class="num">Rente</th><th scope="col" class="num">Per jaar</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<p class="sub" style="margin-top:8px">Saldo aan het eind van elke dag: gemeten bij elke meting van de Worker, daarvóór teruggerekend uit je weekmetingen en orders. ' +
    (data.ext2 && data.ext2.interest ? 'Rente uit je CSV-import van Trading 212; per jaar is de rente van die maand gedeeld door het gemiddelde saldo, maal 12.' : 'Rente komt uit de CSV-import (Instellingen → Gegevens), want de API van Trading 212 geeft die niet.') + '</p></section>';
}
function drawCashHist(root) {
  const host = root.querySelector('#d-cash-chart');
  if (!host) return;
  const pts = cashDays();
  lineChart(host, [{ pts, color: C.accent, width: 2, label: 'Vrij saldo' }], { xl: root.querySelector('#d-cash-x'), xfmt: (t) => fDM.format(t), tfmt: (t) => fD.format(t), zero: true, xcount: 4 });
}

// ---------- Rendement per maand als tabel (idee 15) ----------
// Jaren als rijen, maanden als kolommen: het tijdgewogen rendement van die maand (zonder stortingen, aan- en verkopen),
// rechts het jaar. Uit de dagmetingen; een maand die maar deels gemeten is, krijgt een sterretje.
function monthTable() {
  const R = twrReturns(TOTAL);
  const by = new Map();
  R.forEach((p) => {
    const d = new Date(p.t), y = d.getFullYear(), m = d.getMonth();
    if (!by.has(y)) by.set(y, Array.from({ length: 12 }, () => null));
    const row = by.get(y);
    if (!row[m]) row[m] = { f: 1, e: 0, n: 0 };
    row[m].f *= 1 + p.r; row[m].e += p.e || 0; row[m].n++;
  });
  const firstT = R.length ? R[0].t : null;
  return [...by.entries()].sort((a, b) => b[0] - a[0]).map(([y, row]) => {
    const cells = row.map((c, m) => (c ? { r: c.f - 1, e: c.e, part: firstT != null && new Date(firstT).getFullYear() === y && new Date(firstT).getMonth() === m && new Date(firstT).getDate() > 3 } : null));
    const yf = row.reduce((a, c) => (c ? a * c.f : a), 1);
    return { y, cells, yr: row.some(Boolean) ? yf - 1 : null, ye: row.reduce((a, c) => a + (c ? c.e : 0), 0) };
  });
}
function monthTableTile() {
  const T = monthTable();
  if (!T.length) return '';
  const mons = Array.from({ length: 12 }, (_, m) => fMon.format(new Date(2026, m, 1)).replace('.', ''));
  const cell = (c) => (c ? '<td class="num ' + tone(c.r) + '" data-tip="' + esc(seur(c.e)) + '">' + esc(spct1(c.r)) + (c.part ? '*' : '') + '</td>' : '<td class="num muted">–</td>');
  const best = T.flatMap((r) => r.cells.map((c, m) => (c ? { y: r.y, m, r: c.r } : null))).filter(Boolean);
  const hi = best.reduce((a, b) => (!a || b.r > a.r ? b : a), null), lo = best.reduce((a, b) => (!a || b.r < a.r ? b : a), null);
  const pos = best.filter((x) => x.r > 0).length;
  return '<section class="tile pad full mtable-tile"><h3>Rendement per maand</h3>' +
    '<div class="tbl-wrap"><table class="tbl mtable"><thead><tr><th scope="col">Jaar</th>' + mons.map((m) => '<th scope="col" class="num">' + esc(m) + '</th>').join('') + '<th scope="col" class="num">Jaar</th></tr></thead><tbody>' +
    T.map((r) => '<tr><th scope="row">' + r.y + '</th>' + r.cells.map(cell).join('') + '<td class="num ' + tone(r.yr) + '"><b>' + esc(isNum(r.yr) ? spct1(r.yr) : '–') + '</b><span class="small muted mt-e">' + esc(seur(r.ye)) + '</span></td></tr>').join('') +
    '</tbody></table></div>' +
    (best.length ? '<p class="small" style="margin-top:8px">' + esc(pos + ' van de ' + best.length + ' maanden omhoog') +
      (hi ? '; beste maand ' + esc(mons[hi.m] + ' ' + hi.y) + ' <span class="gain">' + esc(spct1(hi.r)) + '</span>' : '') +
      (lo ? ', slechtste ' + esc(mons[lo.m] + ' ' + lo.y) + ' <span class="' + tone(lo.r) + '">' + esc(spct1(lo.r)) + '</span>' : '') + '.</p>' : '') +
    '<p class="sub" style="margin-top:6px">Tijdgewogen: stortingen, aan- en verkopen tellen niet als rendement. Aanwijzen toont het bedrag in euro. * maand niet helemaal gemeten.</p></section>';
}

// ---------- Rendement tegenover beweeglijkheid per positie (idee 16) ----------
function riskReturnPoints() {
  const tot = M.totalValue || 0;
  return M.companies.map((c) => {
    const r = companyRisk(c);
    return r && isNum(c.resultPct) ? { tk: c.tk, name: c.name, x: r.vol, y: c.resultPct, w: tot ? c.value / tot : 0 } : null;
  }).filter(Boolean);
}
function riskReturnTile() {
  const P = riskReturnPoints();
  if (P.length < 2) return '<section class="tile pad"><h3>Rendement tegenover beweeglijkheid</h3><p class="muted">Komt zodra van minstens twee posities de beweeglijkheid bekend is (koershistorie van een paar weken).</p></section>';
  const W = mode === 'm' ? 380 : 600, H = mode === 'm' ? 280 : 300, L = 42, B = 30, T = 14, R = 16;
  const xmax = Math.max(...P.map((p) => p.x)) * 1.1 || 1;
  let ylo = Math.min(0, ...P.map((p) => p.y)), yhi = Math.max(0, ...P.map((p) => p.y));
  const pad = (yhi - ylo) * 0.1 || 0.1; ylo -= pad; yhi += pad;
  const X = (v) => L + v / xmax * (W - L - R), Y = (v) => T + (yhi - v) / (yhi - ylo) * (H - T - B);
  const ticks = (lo, hi, n) => Array.from({ length: n + 1 }, (_, i) => lo + (hi - lo) * i / n);
  const top = P.slice().sort((a, b) => b.w - a.w).slice(0, 10).map((p) => p.tk);
  let svg = '<svg class="rr-svg" viewBox="0 0 ' + W + ' ' + H + '" role="group" aria-label="Spreidingsgrafiek: rendement sinds aankoop tegenover beweeglijkheid per positie; de tabel eronder geeft dezelfde cijfers">';
  ticks(0, xmax, 4).forEach((v) => { svg += '<line x1="' + X(v).toFixed(1) + '" x2="' + X(v).toFixed(1) + '" y1="' + T + '" y2="' + (H - B) + '" class="rr-grid"/><text x="' + X(v).toFixed(1) + '" y="' + (H - 10) + '" text-anchor="middle" class="rr-t">' + esc(P0f(v)) + '</text>'; });
  ticks(ylo, yhi, 4).forEach((v) => { svg += '<text x="' + (L - 6) + '" y="' + (Y(v) + 4).toFixed(1) + '" text-anchor="end" class="rr-t">' + esc(P0f(v)) + '</text>'; });
  svg += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(0).toFixed(1) + '" y2="' + Y(0).toFixed(1) + '" class="rr-zero"/>';
  P.slice().sort((a, b) => b.w - a.w).forEach((p) => {
    const r = 4 + Math.sqrt(p.w) * 22;
    svg += '<g class="rr-dot" data-ticker="' + esc(p.tk) + '" tabindex="0" role="button" aria-label="' + esc(p.tk + ': ' + spct1(p.y) + ' sinds aankoop, beweeglijkheid ' + P1.format(p.x) + ' per jaar') + '">' +
      '<title>' + esc(p.tk + ' ' + p.name + ': ' + spct1(p.y) + ' sinds aankoop, ' + P1.format(p.x) + ' beweeglijkheid, ' + P1.format(p.w) + ' van je beleggingen') + '</title>' +
      '<circle cx="' + X(p.x).toFixed(1) + '" cy="' + Y(p.y).toFixed(1) + '" r="' + r.toFixed(1) + '" class="' + (p.y >= 0 ? 'pos' : 'neg') + '"/>' +
      (top.includes(p.tk) ? '<text x="' + (X(p.x) + r + 3).toFixed(1) + '" y="' + (Y(p.y) + 4).toFixed(1) + '" class="rr-lb">' + esc(p.tk) + '</text>' : '') + '</g>';
  });
  svg += '<text x="' + (W - R) + '" y="' + (H - B - 6) + '" text-anchor="end" class="rr-ax">beweeglijkheid per jaar →</text><text x="' + (L + 4) + '" y="' + (T + 10) + '" class="rr-ax">↑ rendement sinds aankoop</text></svg>';
  const table = '<details class="yheat-tbl"><summary>Als tabel</summary><div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">Positie</th><th scope="col" class="num">Rendement</th><th scope="col" class="num">Beweeglijkheid</th><th scope="col" class="num">Gewicht</th></tr></thead><tbody>' +
    P.slice().sort((a, b) => b.y - a.y).map((p) => '<tr><th scope="row">' + esc(p.tk) + '</th><td class="num ' + tone(p.y) + '">' + esc(spct1(p.y)) + '</td><td class="num">' + esc(P1.format(p.x)) + '</td><td class="num">' + esc(P1.format(p.w)) + '</td></tr>').join('') + '</tbody></table></div></details>';
  return '<section class="tile pad full rr-tile"><h3>Rendement tegenover beweeglijkheid</h3>' + svg + table +
    '<p class="sub" style="margin-top:8px">Per positie: het ongerealiseerde rendement sinds aankoop tegenover hoe sterk de koers per jaar beweegt (uit dagkoersen, zoals de risicoklasse). Hoe groter de stip, hoe groter het deel van je beleggingen. Een terugblik, geen voorspelling of advies.</p></section>';
}
const P0f = (v) => Math.round(v * 100) + '%';

// ---------- Stijl van je portefeuille (idee 17) ----------
// Regressie van je dagrendementen op drie factoren uit indexfondsen: de markt (SPY), groei tegenover waarde (IWF min IWD)
// en klein tegenover groot (IWM min SPY). De koersen komen via de bestaande wachtrij voor marktgegevens, alleen als je
// dit aanzet (vier symbolen extra per dag). Alle koersen omgerekend naar euro, net als de maatstaf.
const STYLE_SYMS = ['SPY', 'IWF', 'IWD', 'IWM'];
const STYLE_MIN_DAYS = 60;
function styleModel() {
  const ret = (pts) => { const m = new Map(); pts.forEach((p, i) => { if (i && pts[i - 1].v > 0) m.set(dayKey(p.t), p.v / pts[i - 1].v - 1); }); return m; };
  const F = STYLE_SYMS.map((s) => ret(benchPts(s)));
  const Y = twrReturns(TOTAL).slice(-260);
  const rows = [];
  Y.forEach((p) => {
    const k = dayKey(p.t);
    const f = F.map((m) => m.get(k));
    if (f.some((v) => !isNum(v))) return;
    const [spy, iwf, iwd, iwm] = f;
    rows.push({ y: p.r, x: [1, spy, iwf - iwd, iwm - spy] });
  });
  if (rows.length < STYLE_MIN_DAYS) return { n: rows.length, have: F.map((m) => m.size) };
  // Kleinste kwadraten: (X'X) b = X'y, opgelost met Gauss-eliminatie
  const k = 4;
  const A = Array.from({ length: k }, () => Array(k + 1).fill(0));
  rows.forEach((r) => { for (let i = 0; i < k; i++) { for (let j = 0; j < k; j++) A[i][j] += r.x[i] * r.x[j]; A[i][k] += r.x[i] * r.y; } });
  for (let c = 0; c < k; c++) {
    let p = c; for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    if (Math.abs(A[c][c]) < 1e-12) return { n: rows.length, singular: true };
    for (let r = 0; r < k; r++) { if (r === c) continue; const f = A[r][c] / A[c][c]; for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j]; }
  }
  const b = A.map((row, i) => row[k] / row[i]);
  const my = mean(rows.map((r) => r.y));
  let ssr = 0, sst = 0;
  rows.forEach((r) => { const fit = r.x.reduce((s, x, i) => s + x * b[i], 0); ssr += (r.y - fit) ** 2; sst += (r.y - my) ** 2; });
  return { n: rows.length, alpha: b[0], mkt: b[1], growth: b[2], size: b[3], r2: sst > 0 ? 1 - ssr / sst : null };
}
function styleWord(v, pos, neg) { return !isNum(v) ? '–' : v > 0.15 ? pos : v < -0.15 ? neg : 'geen duidelijke kant'; }
function styleTile() {
  const on = !!userPrefs().stijl;
  const head = '<section class="tile pad style-tile"><h3>Stijl van je portefeuille</h3>';
  if (!on) {
    return head + '<p class="small">Hoe je dagrendementen meebewegen met de markt, met groei- of waardeaandelen en met kleine of grote bedrijven, geschat uit vier indexfondsen (SPY, IWF, IWD, IWM).</p>' +
      '<button type="button" class="btn" data-style-on="1">Stijl berekenen</button>' +
      '<p class="sub" style="margin-top:8px">De Worker haalt dan elke dag de koersen van die vier fondsen op, binnen het bestaande budget voor marktgegevens. Je kunt het weer uitzetten.</p></section>';
  }
  const S = styleModel();
  const off = '<button type="button" class="linklike" data-style-on="0">Uitzetten</button>';
  if (!isNum(S.mkt)) {
    return head + '<p class="muted">' + esc(S.singular ? 'De fondsen bewegen in deze periode te veel hetzelfde om de stijl te schatten.' :
      'Nog te weinig dagen met koersen van alle vier fondsen en een eigen meting: ' + S.n + ' van de ' + STYLE_MIN_DAYS + '. De koersen komen één keer per dag binnen; de eerste keer haalt de Worker een jaar historie op als de bron die geeft.') + '</p>' +
      '<p class="sub">' + off + '</p></section>';
  }
  const bar = (v, lo, hi) => { const w = Math.max(-1, Math.min(1, v)); return '<span class="st-bar"><i class="' + (w < 0 ? 'neg' : 'pos') + '" style="' + (w < 0 ? 'right:50%;' : 'left:50%;') + 'width:' + (Math.abs(w) * 50).toFixed(0) + '%"></i></span><span class="st-ends"><span>' + esc(lo) + '</span><span>' + esc(hi) + '</span></span>'; };
  return head + '<dl class="kv st-kv">' +
    '<div><dt>Markt (bèta)</dt><dd>' + esc(S.mkt.toFixed(2)) + ' <span class="muted small">' + esc(S.mkt > 1.1 ? 'beweegt sterker dan de markt' : S.mkt < 0.9 ? 'beweegt minder dan de markt' : 'beweegt ongeveer als de markt') + '</span></dd></div>' +
    '<div><dt>Groei of waarde</dt><dd>' + esc(S.growth.toFixed(2) + ' · ' + styleWord(S.growth, 'neigt naar groei', 'neigt naar waarde')) + bar(S.growth, 'waarde', 'groei') + '</dd></div>' +
    '<div><dt>Klein of groot</dt><dd>' + esc(S.size.toFixed(2) + ' · ' + styleWord(S.size, 'neigt naar kleine bedrijven', 'neigt naar grote bedrijven')) + bar(S.size, 'groot', 'klein') + '</dd></div>' +
    '<div><dt>Verklaard</dt><dd>' + esc(isNum(S.r2) ? P0f(S.r2) + ' van de dagbewegingen, over ' + S.n + ' dagen' : '–') + '</dd></div></dl>' +
    '<p class="sub" style="margin-top:8px">Regressie van je tijdgewogen dagrendement op SPY (markt), IWF min IWD (groei tegenover waarde) en IWM min SPY (klein tegenover groot), in euro. Een schatting uit het verleden; met weinig verklaarde beweging zegt de stijl weinig. ' + off + '</p></section>';
}
document.addEventListener('click', async (e) => {
  const t = /** @type {Element} */ (e.target);
  const b = /** @type {HTMLElement|null} */ (t && t.closest ? t.closest('[data-style-on]') : null);
  if (!b) return;
  try { await savePrefs({ stijl: b.dataset.styleOn === '1' }); refresh('analyse'); } catch (err) { /* blijft staan */ }
});
