/* Investeringstracker – meer terugblikken, per positie en per dag.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html).
 * Laadt lui, samen met Analyse. De rekenfuncties staan los van de tegels (tests: tools/reken/terugblik2.js). */
'use strict';

const tcIso = (t) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const tcDate = (t) => fDM.format(t) + ' ' + new Date(t).getFullYear();
const tcTk = (tk) => (M.byTk.has(tk) ? '<button type="button" class="linklike" data-ticker="' + esc(tk) + '">' + esc(tk) + '</button>' : '<b>' + esc(tk) + '</b>');
const tcTile = (id, title, body, note) => '<section class="tile pad full tc-' + id + '"><h3>' + title + '</h3>' + body + (note ? '<p class="sub" style="margin-top:8px">' + esc(note) + '</p>' : '') + '</section>';
const tcSay = (s) => '<p class="muted">' + esc(s) + '</p>';
// Tabel: koppen (de eerste is de rijkop, de rest getallen) en rijen met veilige html of [html, klasse]
const tcTr = (r) => '<tr>' + r.map((c, i) => { const [h, cls] = Array.isArray(c) ? c : [c, '']; return i ? '<td class="num ' + cls + '">' + h + '</td>' : '<th scope="row">' + h + '</th>'; }).join('') + '</tr>';
const tcTable = (heads, rows) => '<div class="tbl-wrap"><table class="tbl"><thead><tr>' + heads.map((h, i) => '<th scope="col"' + (i ? ' class="num"' : '') + '>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' +
  (typeof rows === 'string' ? rows : rows.map(tcTr).join('')) + '</tbody></table></div>';
const tcMore = (key, heads, rows, n) => { const R = moreRows(key, rows.map(tcTr), n, 'analyse'); return '<div>' + tcTable(heads, R.rows) + R.btn + '</div>'; };
const tcE = (v) => [esc(isNum(v) ? seur(v) : '–'), tone(v)];
const tcP = (v) => [esc(isNum(v) ? spct1(v) : '–'), tone(v)];
const tcWait = 'Bezig met uitrekenen…';

// ---------- Wisselkoersen ----------
// Koers van een munt tegenover de euro op elk van de dagen in t (de laatste bekende), of null als de munt onbekend is
function tcRates(cur, t) {
  const R = data.fx && data.fx.rates && data.fx.rates[cur];
  if (!R || !R.length) return null;
  let j = 0, last = null;
  return t.map((x) => { const d = tcIso(x); while (j < R.length && R[j][0] <= d) last = R[j++][1]; return last; });
}
const tcCur = (cur) => (/^GB[Xp]$/.test(cur || '') ? 'GBP' : cur);
// Koersreeks omrekenen naar euro; null zonder wisselkoers
function tcEur(pts, cur) {
  if (cur === 'EUR') return pts;
  const r = tcRates(tcCur(cur), pts.map((p) => p.t));
  return r && pts.map((p, i) => ({ t: p.t, v: p.v / r[i] })).filter((p) => isFinite(p.v));
}
// Groei van een reeks tussen twee dagen: telkens de laatste stand tot en met die dag
function tcGrowth(pts, a, b) {
  const at = (t) => { let z = null; for (const p of pts) if (p.t <= t + 12 * HOUR) z = p; return z; };
  const x = at(a), y = at(b);
  return x && y && x.v > 0 && y.t > x.t ? y.v / x.v - 1 : null;
}

// ---------- Lang onder water (idee 82) ----------
// Langste aaneengesloten periode met de waarde onder de inleg, en hoe lang de huidige duurt. Dagen zonder stand
// (null) tellen niet als onderbreking.
function tcUnder(t, v, cost) {
  let from = null, best = null, cur = null;
  t.forEach((x, k) => {
    if (v[k] == null || cost[k] == null) return;
    if (v[k] >= cost[k] - 0.005) { from = cur = null; return; }
    if (from == null) from = x;
    cur = { from, to: x, d: Math.round((x - from) / DAY) + 1 };
    if (!best || cur.d > best.d) best = cur;
  });
  return { best, cur };
}
// Kostprijs (gemiddelde aankoopprijs maal aantal) aan het eind van elke dag; null op een dag met een order, want dan
// zit die soms nog niet in de waarde
function tcCost(t, trades) {
  let q = 0, c = 0, i = 0;
  return t.map((d) => {
    let hit = false;
    while (i < trades.length && trades[i].t < d + DAY) {
      const x = trades[i++];
      hit = hit || x.t >= d;
      if (x.side === 'SELL') { c *= q > 0 ? Math.max(0, 1 - x.qty / q) : 0; q -= x.qty; } else { c += x.net; q += x.qty; }
    }
    return hit || q < 1e-9 ? null : c;
  });
}
addTile('an-ret', 'tc-water', () => {
  const H = histModel();
  if (!H) return tcTile('water', 'Lang onder water', tcSay(tcWait));
  const today = dayStart(M.lastT || Date.now());
  let est = false;
  const rows = M.companies.map((c) => {
    const tr = M.tx.trades.filter((x) => x.tk === c.tk && isNum(x.net) && x.qty > 0);
    const q = sum(tr.map((x) => (x.side === 'SELL' ? -x.qty : x.qty)));
    let U;
    if (H.v[c.tk] && tr.length && c.qty && Math.abs(q - c.qty) <= 0.02 * c.qty) {
      const more = H.t[H.t.length - 1] < today;
      U = tcUnder(H.t.concat(more ? today : []), H.v[c.tk].concat(more ? c.value : []), tcCost(H.t, tr).concat(more ? c.cost : []));
    } else {
      // Orders ontbreken: de koerslijn naast de gemiddelde aankoopprijs van nu
      const pts = marketSeries(c.tk, 'all').filter((p) => !c.since || p.t >= dayStart(c.since));
      if (!isNum(c.cost) || pts.length < 2) return null;
      est = true;
      U = tcUnder(pts.map((p) => dayStart(p.t)), pts.map((p) => p.v), pts.map(() => c.cost));
    }
    return { c, U };
  }).filter((x) => x && x.U.best).sort((a, b) => (b.U.cur ? b.U.cur.d : 0) - (a.U.cur ? a.U.cur.d : 0) || b.U.best.d - a.U.best.d);
  if (!rows.length) return tcTile('water', 'Lang onder water', tcSay(H.t.length ? 'Geen enkele positie stond sinds het begin van de metingen onder je aankoopprijs.' : 'Na de eerste dag met metingen staat hier hoe lang een positie onder je aankoopprijs stond.'));
  const n = rows.filter((x) => x.U.cur).length;
  const R = rows.map(({ c, U }) => [tcTk(c.tk), U.cur ? [esc(days(U.cur.d)), 'loss'] : 'nee',
    esc(days(U.best.d)) + '<span class="sub">' + esc(fDM.format(U.best.from) + ' – ' + tcDate(U.best.to)) + '</span>', tcP(c.resultPct)]);
  return tcTile('water', 'Lang onder water', '<p class="small">' + esc(n ? n + ' van je ' + M.companies.length + ' posities ' + (n === 1 ? 'staat' : 'staan') + ' nu onder je aankoopprijs.' : 'Geen enkele positie staat nu onder je aankoopprijs.') + '</p>' +
    tcMore('tcWater', ['Positie', 'Nu onder water', 'Langste periode', 'Resultaat nu'], R, 8),
    'Kalenderdagen waarop de waarde lager was dan wat je ervoor betaalde, gemeten aan het eind van de dag. Dividend telt niet mee.' + (est ? ' Bij posities zonder volledige ordergeschiedenis rekenen we met je gemiddelde aankoopprijs van nu.' : ''));
});

// ---------- Kleine posities opgeteld (idee 83) ----------
function tcSmall(rows, total, lim) {
  const L = rows.filter((r) => total > 0 && r.v / total < lim);
  return { n: L.length, w: total > 0 ? sum(L.map((r) => r.v)) / total : 0, res: sum(L.map((r) => r.res)) };
}
addTile('an-ret', 'tc-small', () => {
  const real = new Map(M.tx.perTk.map((x) => [x.tk, x.realised]));
  const rows = M.companies.map((c) => ({ v: c.value, res: (c.unreal || 0) + (real.get(c.tk) || 0) + (M.ev.byTk.get(c.tk) || 0) }));
  if (!rows.length) return '';
  const tot = sum(rows.map((r) => r.v)), all = sum(rows.map((r) => r.res));
  const S = [0.01, 0.02, 0.05].map((lim) => Object.assign({ lim }, tcSmall(rows, tot, lim)));
  const one = S[0];
  return tcTile('small', 'Kleine posities opgeteld', '<p class="small">' + esc(one.n ? 'Je ' + one.n + (one.n === 1 ? ' positie' : ' posities') + ' onder 1% leverde' + (one.n === 1 ? '' : 'n') + ' samen ' + seur(one.res) + ' op, van ' + seur(all) + ' in totaal.' : 'Je hebt geen posities die kleiner zijn dan 1% van je beleggingen.') + '</p>' +
    tcTable(['Kleiner dan', 'Posities', 'Deel', 'Resultaat samen'], S.concat({ lim: 0, n: rows.length, w: 1, res: all }).map((s) => [s.lim ? esc(PCT0.format(s.lim)) : 'Alle posities', String(s.n), esc(P1.format(s.w)), tcE(s.n ? s.res : null)])),
    'Van de posities die je nu hebt: koerswinst of -verlies, wat je al verkocht en dividend, sinds je eerste aankoop.');
});

// ---------- Volglijst tegenover bezit (idee 84) ----------
addTile('an-mkt', 'tc-watch', () => {
  const since = (ext2().terug || {}).since || {}, syms = watchSyms().filter((s) => !M.byTk.has(s));
  const head = 'Volglijst tegenover bezit';
  if (!syms.length) return tcTile('watch', head, tcSay('Zet aandelen die je niet hebt op je volglijst (bij Bedrijven). Hier zie je dan hoe ze het deden naast je eigen beleggingen.'));
  const T0 = twrSeries(TOTAL);
  const rows = syms.map((s) => {
    const a = ymd(since[s]), p = M.mk.ok ? M.mk.prof(s) : null;
    const pts = a != null && M.mk.ok ? tcEur(M.mk.prices(s), (p && p.currency) || 'USD') : null;
    const b = pts && pts.length ? pts[pts.length - 1].t : null;
    return { s, a, r: b ? tcGrowth(pts, a, b) : null, me: b ? tcGrowth(T0, a, b) : null };
  }).sort((x, y) => (isNum(y.r) ? y.r : -9) - (isNum(x.r) ? x.r : -9));
  const ok = rows.filter((x) => isNum(x.r) && isNum(x.me));
  if (!ok.length) return tcTile('watch', head, tcSay('De tracker onthoudt sinds kort wanneer je een aandeel toevoegt. Na een paar handelsdagen met koersen zie je hier hoe je volglijst het deed naast je eigen beleggingen. Voor de koersen is een koppeling met een koersbron nodig.'));
  const n = ok.filter((x) => x.r > x.me).length;
  return tcTile('watch', head, '<p class="small">' + esc(n + ' van de ' + ok.length + ' aandelen op je volglijst ' + (n === 1 ? 'deed' : 'deden') + ' het beter dan je eigen beleggingen in dezelfde periode.') + '</p>' +
    tcTable(['Aandeel', 'Toegevoegd', 'Koers sindsdien', 'Jij', 'Verschil'], rows.map((x) => ['<button type="button" class="linklike" data-ticker="' + esc('~' + x.s) + '">' + esc(x.s) + '</button>', esc(x.a ? tcDate(x.a) : '–'), tcP(x.r), tcP(x.me), tcP(isNum(x.r) && isNum(x.me) ? x.r - x.me : null)])),
    'In euro, zonder dividend. Onder “Jij” staat het rendement van je eigen beleggingen in dezelfde periode. Stond een aandeel er al voordat de tracker dit bijhield, dan telt hij vanaf de eerste dag dat hij het zag.');
});

// ---------- Valuta-effect per maand (idee 85) ----------
// Elke dag: de waarde van de vorige dag maal de verandering van de wisselkoers. r[cur][k] = koers per euro op dag k.
function tcFxMonths(H, curOf, r) {
  const out = new Map();
  H.tk.forEach((tk) => {
    const cur = curOf(tk), R = r[cur];
    if (!R) return;
    for (let k = 1; k < H.t.length; k++) {
      const v = H.v[tk][k - 1];
      if (!(v > 0) || H.v[tk][k] == null || !(R[k - 1] > 0) || !(R[k] > 0)) continue;
      const d = new Date(H.t[k]), key = d.getFullYear() * 12 + d.getMonth();
      if (!out.has(key)) out.set(key, { t: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), by: {} });
      const o = out.get(key).by;
      o[cur] = (o[cur] || 0) + v * (R[k - 1] / R[k] - 1);
    }
  });
  return [...out.entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]);
}
addTile('an-exp', 'tc-fx', () => {
  const head = trm('Valuta-effect per maand', 'valeffect'), H = histModel();
  if (!H) return tcTile('fx', head, tcSay(tcWait));
  const curOf = (tk) => { const c = M.byTk.get(tk), x = M.tx.byTk.get(tk); return tcCur((c && c.cur) || (x && x[0].cur) || 'EUR'); };
  const curs = [...new Set(H.tk.map(curOf))].filter((c) => c !== 'EUR'), r = {};
  curs.forEach((c) => { r[c] = tcRates(c, H.t); });
  const no = curs.filter((c) => !r[c]), yes = curs.filter((c) => r[c]).sort();
  if (!curs.length) return tcTile('fx', head, tcSay('Al je beleggingen noteren in euro; er is geen valuta-effect.'));
  const L = yes.length ? tcFxMonths(H, curOf, r).slice(-12) : [];
  if (!L.length) return tcTile('fx', head, tcSay(yes.length ? 'Na de tweede dag met metingen staat hier wat de wisselkoers per maand deed.' : 'Hiervoor zijn wisselkoersen nodig. Die komen één keer per dag van de ECB; zet ze aan bij Koppelingen.'));
  const tot = (x) => sum(Object.values(x.by)), all = sum(L.map(tot)), mon = (x) => fMonY.format(x.t);
  return tcTile('fx', head, '<p class="small">' + esc('De wisselkoers ' + (all >= 0 ? 'leverde je in ' : 'kostte je in ') + L.length + (L.length === 1 ? ' maand ' : ' maanden ') + eur(Math.abs(all)) + (all >= 0 ? ' op.' : '.')) + '</p>' +
    bars(L.map((x) => ({ v: tot(x), tip: mon(x) + ': ' + seur(tot(x)) }))) + barLabels(L.map(mon)) +
    tcTable(['Maand'].concat(yes, yes.length > 1 ? ['Samen'] : []), L.slice().reverse().map((x) => [esc(mon(x)), ...yes.map((c) => tcE(x.by[c] || 0)), ...(yes.length > 1 ? [tcE(tot(x))] : [])])),
    'Per dag: de waarde van de dag ervoor maal de verandering van de ECB-koers. Daardoor kan het iets afwijken van het valuta-effect van Trading 212, dat vanaf je aankoop rekent. Telt de munt waarin een aandeel noteert, ook bij fondsen.' + (no.length ? ' Zonder koers: ' + no.join(', ') + '.' : ''));
});

// ---------- Rendement na box 3 (idee 86) ----------
// Van het rendement vóór kosten naar wat er na kosten, inflatie en de geschatte belasting overblijft, in euro en als
// deel van de gemiddelde inleg in dat jaar
function tcNet(actual, fees, infl, tax, base) {
  const p = (v) => (isNum(v) && base > 0 ? v / base : null), e = -(infl || 0) * base;
  const rest = actual + e - tax;
  return [['Rendement vóór kosten', actual + fees], ['Kosten van je orders', -fees], ['Rendement', actual, 1], ['Inflatie', isNum(infl) ? e : null], ['Box 3 (geschat)', -tax], ['Over na alles', rest, 1]].map(([l, v, b]) => ({ l, v, p: p(v), b }));
}
function tcNetYear(Y) {
  const B = box3Compare(Y);
  if (!B) return null;
  const a = new Date(Y, 0, 1).getTime(), z = new Date(Y + 1, 0, 1).getTime(), b = Math.min(z, Date.now());
  // Zonder stand op 1 januari begint de meting later in het jaar
  const w = (data.peil || []).some((p) => p.date === Y + '-01-01') ? null : M.weeks.filter((x) => x.t <= a + 3 * DAY).pop() || M.weeks.find((x) => x.t >= a);
  const from = w ? Math.max(a, w.t) : a;
  const I = hicpSeries('NL'), at = (t) => I.filter((p) => p.t <= t).pop(), i0 = at(from), i1 = at(b);
  const fees = sum(M.tx.list.filter((x) => x.t >= from && x.t < b).map((x) => x.feeFx + x.feeOther));
  const base = B.start + B.dep / 2;
  return base > 0 ? { Y, from, part: from > a + 7 * DAY || b < z, rows: tcNet(B.actual, fees, i0 && i1 ? i1.v / i0.v - 1 : null, B.nowTax * (b - from) / (z - a), base) } : null;
}
addTile('an-ret', 'tc-net', () => {
  const L = box3Years().slice(0, 4).map(tcNetYear).filter(Boolean).slice(0, 2);
  const head = trm('Rendement na box 3', 'box3');
  if (!L.length) return tcTile('net', head, tcSay('Hiervoor is een stand van je account aan het begin en aan het eind van een jaar nodig. Na de eerste weekmetingen staat hier wat er na kosten, inflatie en belasting overblijft.'));
  const cell = (x) => { const s = '<span class="sub">' + esc(isNum(x.v) ? seur(x.v) : '') + '</span>'; return [(x.b ? '<b>' + esc(isNum(x.p) ? spct1(x.p) : '–') + '</b>' : esc(isNum(x.p) ? spct1(x.p) : '–')) + s, tone(x.v)]; };
  return tcTile('net', head, tcTable(['Stap'].concat(L.map((x) => x.Y + (x.part ? ' (deel)' : ''))), L[0].rows.map((r, i) => [r.b ? '<b>' + esc(r.l) + '</b>' : esc(r.l)].concat(L.map((x) => /** @type {any} */ (cell(x.rows[i])))))),
    'Als deel van je beginstand plus de helft van je stortingen. ' + L.filter((x) => x.part).map((x) => x.Y + ' telt vanaf ' + fDM.format(x.from) + (x.Y === new Date().getFullYear() ? ' tot nu' : '')).join('; ') + (L.some((x) => x.part) ? '. ' : '') +
    'De belasting volgt het huidige, forfaitaire stelsel met de bedragen die je op Plannen kunt aanpassen, naar rato van de periode en alleen over je Trading 212-account. Je andere vermogen telt in het echt ook mee. ' + (hicpSeries('NL').length ? '' : 'De inflatiecijfers ontbreken nu. ') + 'Geen belastingadvies.');
});

// ---------- Cijferdagen (idee 87) ----------
// Het resultaat van een aandeel op de dag van de cijfers en de handelsdag erna (veel bedrijven komen na sluiting)
function tcEarn(pts, dates) {
  const hit = new Set();
  return dates.map((t) => {
    const i = pts.findIndex((p) => p.t >= t);
    if (i < 0 || pts[i].t - t > 4 * DAY) return null;
    const L = [i, i + 1].filter((k) => k < pts.length && !hit.has(k) && isNum(pts[k].e));
    L.forEach((k) => hit.add(k));
    return L.length ? { t, e: sum(L.map((k) => pts[k].e)), n: L.length } : null;
  }).filter(Boolean);
}
addTile('an-ret', 'tc-earn', () => {
  const hist = ext2().earnHist || {}, ev = [];
  let all = 0, n = 0, dn = 0;
  [...M.days.keys()].filter((tk) => tk !== TOTAL).forEach((tk) => {
    const pts = twrSeries(tk), le = M.ev.lastEarn.get(tk);
    const D = [...new Set((hist[tk] || hist[M.mk.ok ? M.mk.sym(tk) : tk] || []).concat(le && le.date ? [String(le.date).slice(0, 10)] : []))].sort().map(ymd).filter((t) => t != null && t <= Date.now());
    if (!D.length) return;
    pts.forEach((p) => { if (isNum(p.e)) { all += p.e; n++; } });
    tcEarn(pts, D).forEach((x) => { dn += x.n; ev.push(Object.assign({ tk }, x)); });
  });
  if (!ev.length) return tcTile('earn', 'Cijferdagen', tcSay('De tracker onthoudt de data van kwartaalcijfers zodra hij ze kent. Na de eerste cijfers van een aandeel dat je hebt, staat hier wat die dagen opleverden.'));
  const s = sum(ev.map((x) => x.e));
  ev.sort((a, b) => Math.abs(b.e) - Math.abs(a.e));
  return tcTile('earn', 'Cijferdagen', rawKv([
    ['Resultaat rond kwartaalcijfers', seur(s), tone(s)],
    ['Resultaat op alle andere dagen', seur(all - s), tone(all - s)],
    ['Deel van de dagen', P1.format(dn / n) + ' (' + ev.length + (ev.length === 1 ? ' keer cijfers)' : ' keer cijfers)')],
    ['Gemiddeld per dag in bezit', seur(s / dn) + ' rond cijfers, ' + seur((all - s) / Math.max(1, n - dn)) + ' anders'],
  ]) + '<h4 style="margin-top:14px">Grootste uitslagen</h4>' + tcTable(['Aandeel', 'Datum', 'Resultaat'], ev.slice(0, 6).map((x) => [tcTk(x.tk), esc(tcDate(x.t)), tcE(x.e)])),
    'De dag van de cijfers en de handelsdag erna, zonder aan- en verkopen. Alleen aandelen waarvan de tracker een cijferdatum kent.');
});

// ---------- Slechtste dagen met uitleg (idee 91) ----------
const tcNews = new Map();   // dag -> html van het nieuws
addTile('an-ret', 'tc-worst', () => {
  // De voorbeeldgegevens hebben voor de oudere dagen alleen totalen: daar is niets uit te leggen
  const H = demo ? histModel() : null, from = H && H.t.length ? H.t[0] : 0;
  const W = twrReturns(TOTAL).filter((p) => p.r < 0 && p.t >= from).sort((a, b) => a.r - b.r).slice(0, 10);
  if (W.length < 3) return tcTile('worst', 'Slechtste dagen met uitleg', tcSay('Na een paar dagen met verlies staan hier je slechtste dagen, met de posities en het nieuws van die dag.'));
  const by = new Map(W.map((p) => [p.t, []]));
  M.days.forEach((_, tk) => { if (tk !== TOTAL) twrSeries(tk).forEach((p) => { if (by.has(p.t) && p.e < -0.005) by.get(p.t).push({ tk, e: p.e, r: p.r }); }); });
  return tcTile('worst', 'Slechtste dagen met uitleg', '<ol class="tc-days">' + W.map((p) => {
    const L = by.get(p.t).sort((a, b) => a.e - b.e).slice(0, 3);
    return '<li><div><b>' + esc(tcDate(p.t)) + '</b> <span class="loss">' + esc(spct(p.r) + (isNum(p.e) ? ', ' + seur(p.e) : '')) + '</span></div>' +
      '<div class="small">' + (L.length ? 'Vooral ' + L.map((x) => tcTk(x.tk) + ' ' + esc(seur(x.e) + ' (' + spct1(x.r) + ')')).join(', ') : '<span class="muted">Van deze dag zijn alleen de totalen bewaard.</span>') + '</div>' +
      (sharedView ? '' : '<details data-tc-news="' + p.t + '" data-tks="' + esc(L.map((x) => x.tk).join(',')) + '"><summary class="small">Nieuws van die dag</summary><div class="small">' + (tcNews.get(p.t) || '') + '</div></details>') + '</li>';
  }).join('') + '</ol>', 'Tijdgewogen: aan- en verkopen tellen niet als daling. Nieuws op dezelfde dag hoeft niet de oorzaak te zijn.');
});
document.addEventListener('toggle', async (e) => {
  const el = /** @type {HTMLDetailsElement} */ (e.target);
  if (!el.open || !el.dataset || !el.dataset.tcNews) return;
  const t = Number(el.dataset.tcNews), box = el.querySelector('div'), tks = (el.dataset.tks || '').split(',').filter(Boolean);
  if (!box || tcNews.has(t)) return;
  box.textContent = 'Nieuws ophalen…';
  try {
    const end = new Date(t); end.setDate(end.getDate() + 1);
    const items = demo ? tks.map((tk, i) => ({ tk, t: t + (9 + i) * HOUR, headline: 'Voorbeeld: ' + tk + ' daalt met de markt mee (geen echt nieuws)', url: '#', source: 'Voorbeeldbron' }))
      : (await workerCall('/api/news?limit=100&before=' + end.getTime(), { method: 'GET' })).items || [];
    const L = items.filter((n) => n.t >= t).sort((a, b) => Number(tks.includes(b.tk)) - Number(tks.includes(a.tk)) || b.t - a.t).slice(0, 5);
    const h = L.length ? '<ul>' + L.map((n) => '<li>' + esc(n.tk) + ': <a href="' + esc(safeUrl(n.url)) + '" target="_blank" rel="noopener">' + esc(n.headline) + '</a> <span class="muted">(' + esc(n.source || '') + ')</span></li>').join('') + '</ul>'
      : '<p class="muted">Van deze dag staat er geen nieuws in het archief. Dat gaat hooguit een jaar terug en vraagt een sleutel van Finnhub.</p>';
    tcNews.set(t, h);
    box.innerHTML = h;
  } catch (err) { box.textContent = 'Het nieuws kon niet worden opgehaald. Probeer het later opnieuw.'; }
}, true);

// ---------- Elke positie tegen haar eigen sector (idee 16) ----------
const TC_FUND = { Technology: 'XLK', Healthcare: 'XLV', 'Financial Services': 'XLF', 'Consumer Cyclical': 'XLY', 'Consumer Defensive': 'XLP', 'Communication Services': 'XLC',
  Industrials: 'XLI', Energy: 'XLE', 'Basic Materials': 'XLB', 'Real Estate': 'XLRE', Utilities: 'XLU' };
// Koersreeks van de sector in euro: het sectorfonds, anders het gemiddelde van alle bedrijven in die sector (FMP)
function tcSector(sec) {
  const f = TC_FUND[sec], R = f && ((ext2().terug || {}).sec || {})[f];
  let pts = (R || []).map(([d, v]) => ({ t: ymd(d), v })), label = f;
  if (pts.length < 5) { let v = 1; pts = [...M.mk.perf('sector', sec)].map(([d, r]) => ({ t: ymd(d), v: (v *= 1 + r) })); label = 'gemiddelde'; }
  const e = pts.length >= 5 ? tcEur(pts, 'USD') : null;
  return e && e.length >= 5 ? { pts: e, label } : null;
}
addTile('an-mkt', 'tc-sector', () => {
  const head = 'Elke positie tegen haar eigen sector', S = new Map();
  if (!M.mk.ok) return tcTile('sector', head, tcSay('De sector van een aandeel komt uit het bedrijfsprofiel. Met een gratis sleutel van Financial Modeling Prep of Finnhub (bij Koppelingen) staat hier elk aandeel naast zijn sector.'));
  const rows = M.companies.map((c) => {
    const sec = M.mk.sectorOf(c);
    if (!TC_FUND[sec]) return null;
    if (!S.has(sec)) S.set(sec, tcSector(sec));
    const X = S.get(sec), own = twrSeries(c.tk), buy = (M.tx.byTk.get(c.tk) || []).find((x) => x.side === 'BUY');
    if (!X || own.length < 2) return null;
    const z = X.pts[X.pts.length - 1].t, from = Math.max(own[0].t, buy ? dayStart(buy.t) : 0, z - 365 * DAY);
    const a = X.pts.find((p) => p.t >= from);
    if (!a || z - a.t < 20 * DAY) return null;
    const r = tcGrowth(own, a.t, z), s = tcGrowth(X.pts, a.t, z);
    return isNum(r) && isNum(s) ? { c, sec, label: X.label, a: a.t, r, s, d: r - s } : null;
  }).filter(Boolean).sort((x, y) => y.d - x.d);
  if (!rows.length) return tcTile('sector', head, tcSay('Voor de vergelijking zijn koersen van sectorfondsen nodig, wisselkoersen van de ECB en een paar weken metingen. De tracker haalt de koersen in een paar dagen op als er een sleutel voor koersen is (bijvoorbeeld Twelve Data, gratis).'));
  const n = rows.filter((x) => x.d > 0).length;
  const R = rows.map((x) => [tcTk(x.c.tk) + '<span class="sub">sinds ' + esc(fDM.format(x.a)) + '</span>', tcP(x.r), [esc(spct1(x.s)) + '<span class="sub">' + esc(sectorNl(x.sec) + ', ' + x.label) + '</span>', tone(x.s)], tcP(x.d)]);
  return tcTile('sector', head, '<p class="small">' + esc(n + ' van de ' + rows.length + ' aandelen ' + (n === 1 ? 'deed' : 'deden') + ' het beter dan hun sector.') + '</p>' +
    tcMore('tcSector', ['Aandeel', 'Aandeel zelf', 'Sector', 'Verschil'], R, 10),
    'In euro en zonder dividend, vanaf je eerste aankoop en hooguit een jaar terug. De sector is het Amerikaanse sectorfonds van SPDR (zoals XLK voor technologie)' + (rows.some((x) => x.label === 'gemiddelde') ? ', of het gemiddelde van de bedrijven in die sector zolang het fonds nog niet is opgehaald' : '') + '. Een terugblik, geen advies.');
});

// ---------- Rentedagen (idee 17) ----------
// Besluiten van de ECB en de Fed in 2024 en 2025; die van 2026 staan in CB_MEETINGS (js/17-markt.js)
const TC_RATE_DAYS = { ECB: '2024-01-25 2024-03-07 2024-04-11 2024-06-06 2024-07-18 2024-09-12 2024-10-17 2024-12-12 2025-01-30 2025-03-06 2025-04-17 2025-06-05 2025-07-24 2025-09-11 2025-10-30 2025-12-18',
  Fed: '2024-01-31 2024-03-20 2024-05-01 2024-06-12 2024-07-31 2024-09-18 2024-11-07 2024-12-18 2025-01-29 2025-03-19 2025-05-07 2025-06-18 2025-07-30 2025-09-17 2025-10-29 2025-12-10' };
function tcMoves(L) { return L.length ? { n: L.length, abs: mean(L.map((p) => Math.abs(p.r))), avg: mean(L.map((p) => p.r)), up: L.filter((p) => p.r > 0).length } : null; }
addTile('an-mkt', 'tc-rate', () => {
  const R = twrReturns(TOTAL), G = ['ECB', 'Fed'].map((w) => ['Besluit ' + w, TC_RATE_DAYS[w].split(' ').concat(CB_MEETINGS.filter((x) => x[1] === w).map((x) => x[0]))]);
  const cpi = (ext2().terug || {}).cpi || [];
  if (cpi.length) G.push(['Inflatiecijfers VS', cpi]);
  const set = new Set(G.flatMap((g) => g[1])), on = R.filter((p) => set.has(tcIso(p.t)));
  if (on.length < 8) return tcTile('rate', 'Rentedagen', tcSay('In je geschiedenis zitten pas ' + on.length + ' dagen met een rentebesluit of inflatiecijfers. Vanaf acht dagen is een vergelijking met gewone dagen zinvol.'));
  const a = tcMoves(on), b = tcMoves(R.filter((p) => !set.has(tcIso(p.t))));
  const row = (l, x) => [esc(l), x ? String(x.n) : '0', esc(x ? P2.format(x.abs) : '–'), x ? [esc(spct(x.avg)), tone(x.avg)] : '–', esc(x ? PCT0.format(x.up / x.n) : '–')];
  return tcTile('rate', 'Rentedagen', (b ? '<p class="small">' + esc('Op dagen met rentenieuws bewoog je portefeuille gemiddeld ' + P2.format(a.abs) + ' op of neer, op gewone dagen ' + P2.format(b.abs) + '.') + '</p>' : '') +
    tcTable(['Dagen', 'Aantal', 'Op of neer', 'Gemiddeld', 'Gestegen'], G.map(([l, d]) => { const s = new Set(d); return row(l, tcMoves(R.filter((p) => s.has(tcIso(p.t))))); }).concat([row('Gewone dagen', b)])),
    'Besluiten volgens de vergaderkalenders van de ECB en de Fed (vanaf 2024)' + (cpi.length ? '; inflatiecijfers volgens FRED.' : '. Met een gratis FRED-sleutel tellen ook de Amerikaanse inflatiecijfers mee.') + ' Bij weinig dagen zegt een verschil weinig.');
});

// ---------- Wat er met de opbrengst van een verkoop gebeurde (idee 10) ----------
// De tegel "Als je niet had verkocht" (js/36-bedrijf-extra.js) toont wat de verkochte stukken nu waard zijn. Hier staat
// wat het geld deed: de eerstvolgende aankopen na een verkoop worden ervan betaald, de oudste verkoop eerst.
function tcProceeds(trades, price) {
  const pool = [];
  trades.filter((x) => isNum(x.net) && x.net > 0).forEach((x) => {
    if (x.side === 'SELL') { pool.push({ x, left: x.net, now: 0, to: new Map(), miss: false }); return; }
    let m = x.net;
    pool.forEach((s) => {
      const a = Math.min(m, s.left);
      if (a < 0.005) return;
      m -= a; s.left -= a;
      const p = price(x.tk, x.cur);
      if (isNum(p)) s.now += a / x.net * x.qty * p; else s.miss = true;
      s.to.set(x.tk, (s.to.get(x.tk) || 0) + a);
    });
  });
  return pool.map((s) => ({ x: s.x, left: s.left, to: [...s.to].sort((a, b) => b[1] - a[1]), now: s.miss ? null : s.now + s.left }));
}
addTile('an-trade', 'tc-sold', () => {
  const L = tcProceeds(M.tx.trades, priceEurNow).reverse();
  if (!L.length) return '';
  const rows = L.map((s) => { const p = priceEurNow(s.x.tk, s.x.cur); return Object.assign({ old: isNum(p) ? p * s.x.qty : null }, s); });
  const ok = rows.filter((r) => isNum(r.old) && isNum(r.now)), d = sum(ok.map((r) => r.now - r.old));
  const R = rows.map((r) => [tcTk(r.x.tk) + '<span class="sub">' + esc(tcDate(r.x.t) + ', ' + eur(r.x.net)) + '</span>', esc(isNum(r.old) ? eur(r.old) : 'geen koers'),
    esc(isNum(r.now) ? eur(r.now) : 'geen koers') + '<span class="sub">' + esc(r.to.slice(0, 3).map((x) => x[0]).concat(r.to.length > 3 ? ['en ' + (r.to.length - 3) + ' meer'] : [], r.left > 0.5 ? ['saldo'] : []).join(', ')) + '</span>',
    tcE(isNum(r.old) && isNum(r.now) ? r.now - r.old : null)]);
  return tcTile('sold', 'Wat er met de opbrengst gebeurde', (ok.length ? '<p class="small">' + esc('Het geld van je verkopen is nu ' + eur(Math.abs(d)) + (d >= 0 ? ' meer' : ' minder') + ' waard dan de verkochte stukken zelf' + (ok.length < rows.length ? ' (' + ok.length + ' van ' + rows.length + ' verkopen met een koers)' : '') + '.') + '</p>' : '') +
    tcMore('tcSold', ['Verkocht', 'Die stukken nu', 'Opbrengst nu', 'Verschil'], R, 8),
    'De eerstvolgende aankopen na een verkoop rekenen we toe aan de opbrengst; wat overbleef telt als saldo. Zo weet je het niet precies: met een storting erbij kan een aankoop ook daarvan betaald zijn. Koersen van nu, ook als je zo’n aankoop later weer verkocht. Zonder dividend en geen oordeel.');
});

// ---------- Tijdmachine (idee 19) ----------
// Posities van een gekozen dag naast die van nu. Link: #analyse?dag=2026-06-30
let tcDay = null, tcJump = false;
function tcHash() {
  const m = /^#analyse\?(?:.*&)?dag=(\d{4}-\d{2}-\d{2})/.exec(location.hash);
  if (!m) return false;
  tcDay = m[1]; tcJump = true; if (!anShown('tc-then')) anMoreSet(anMore.concat('tc-then'));
  secPick.analyse = 'Doorkijk en kosten';   // op de telefoon staat de tegel in dit tabblad
  return true;
}
tcHash();
window.addEventListener('hashchange', () => { if (tcHash() && M) refresh('analyse'); });
// Aantal stuks op dag k: het aantal nu, min wat je daarna kocht, plus wat je daarna verkocht
function tcThen(H, k, now, trades) {
  const later = new Map();
  trades.forEach((x) => { if (x.t >= H.t[k] + DAY) later.set(x.tk, (later.get(x.tk) || 0) + (x.side === 'SELL' ? -1 : 1) * (x.qty || 0)); });
  const rows = H.tk.filter((tk) => H.v[tk][k] > 0).map((tk) => {
    const c = now.get(tk), d = later.get(tk) || 0, q = (c ? c.qty || 0 : 0) - d;
    const what = !c ? 'verkocht' : Math.abs(d) < 1e-6 ? 'even veel' : d > 0 ? 'meer' : 'minder';
    return { tk, v: H.v[tk][k], w: H.v[tk][k] / H.total[k], q: q > 1e-4 ? q : null, now: c ? c.value : 0, what };
  }).sort((a, b) => b.v - a.v);
  now.forEach((c, tk) => { if (!(H.v[tk] && H.v[tk][k] > 0)) rows.push({ tk, v: 0, w: null, q: null, now: c.value, what: 'nieuw' }); });
  return rows;
}
function tcThenHtml(H) {
  let k = 0;
  H.t.forEach((t, i) => { if (tcDay && t <= ymd(tcDay)) k = i; });
  const rows = tcThen(H, k, M.byTk, M.tx.trades), n = (w) => rows.filter((r) => r.what === w).length;
  const K = cashModel(), cash = K ? K.at(H.t[k] + DAY - 1) : null;
  const R = rows.map((r) => [tcTk(r.tk), r.v ? esc(eur(r.v)) + '<span class="sub">' + esc([r.q ? N4.format(r.q) + ' stuks' : '', P1.format(r.w)].filter(Boolean).join(', ')) + '</span>' : '–',
    r.now ? esc(eur(r.now)) + '<span class="sub">' + esc(P1.format(r.now / M.totalValue)) + '</span>' : '–', esc(r.what)]);
  return rawKv([['Stand van', fD.format(H.t[k]) + ' ' + new Date(H.t[k]).getFullYear()],
    ['Beleggingen toen en nu', eur(H.total[k]) + ' en ' + eur(M.totalValue)]].concat(isNum(cash) ? [['Vrij saldo toen en nu', eur(cash) + ' en ' + eur(M.cash)]] : [],
    [['Sindsdien', n('nieuw') + ' nieuw, ' + n('verkocht') + ' verkocht, ' + n('meer') + ' groter en ' + n('minder') + ' kleiner gemaakt']])) +
    '<div style="margin-top:10px">' + tcMore('tcThen', ['Positie', 'Toen', 'Nu', 'Aantal nu'], R, 15) + '</div>';
}
addTile('an-exp', 'tc-then', () => {
  const H = histModel();
  if (!H) return tcTile('then', 'Tijdmachine', tcSay(tcWait));
  if (H.t.length < 2) return tcTile('then', 'Tijdmachine', tcSay('Na de tweede dag met metingen kun je hier een datum kiezen en je posities van toen bekijken.'));
  const lo = tcIso(H.t[0]), hi = tcIso(H.t[H.t.length - 1]);
  if (!tcDay || tcDay < lo || tcDay > hi) tcDay = tcDay && tcDay > hi ? hi : tcDay && tcDay < lo ? lo : [tcIso(Date.now() - 365 * DAY), lo].sort()[1];
  return tcTile('then', 'Tijdmachine', '<label class="small tc-date">Kies een datum <input type="date" class="search" data-tc-day min="' + lo + '" max="' + hi + '" value="' + tcDay + '"></label><div data-tc-then>' + tcThenHtml(H) + '</div>',
    'De stand aan het eind van die dag. De datum staat in de link, zodat je hem kunt bewaren. Een aandelensplitsing na die dag laat het aantal van toen te hoog uitkomen.');
}, (el) => { if (tcJump) { tcJump = false; setTimeout(() => el.scrollIntoView({ block: 'start' }), 400); } });
document.addEventListener('change', (e) => {
  const el = near(e, '[data-tc-day]'), H = el && el.value ? histModel() : null;
  const box = H && el.closest('.tile').querySelector('[data-tc-then]');
  if (!box) return;
  tcDay = el.value;
  box.innerHTML = tcThenHtml(H);
  try { history.replaceState(history.state, '', '#analyse?dag=' + tcDay); } catch (err) { /* niet erg */ }
});

// ---------- Gedragsspiegel (idee 20) ----------
// De teller staat op dit apparaat (countOpen in js/19-start.js) en gaat nergens heen
function tcDips(pts, pct) {
  let top = -Infinity, low = false;
  const out = [];
  pts.forEach((p) => {
    if (p.v >= top) { top = p.v; low = false; return; }
    if (!low && p.v / top - 1 <= -pct) { low = true; out.push({ t: p.t, d: p.v / top - 1 }); }
  });
  return out;
}
function tcOpens() {
  if (demo) return data.demoOpens || {};
  try { const v = localStorage.getItem(LS_OPENS); return v === 'uit' ? null : JSON.parse(v || '{}'); } catch (e) { return {}; }
}
addTile('an-trade', 'tc-mirror', () => {
  if (sharedView) return '';
  const O = tcOpens(), head = 'Gedragsspiegel';
  if (!O) return tcTile('mirror', head, tcSay('Dit apparaat houdt niet bij hoe vaak je de app opent.') + '<button type="button" class="btn ghost" data-tc-opens="aan">Aanzetten</button>');
  const opens = (a, b) => { const x = tcIso(a), y = tcIso(b); return sum(Object.keys(O).filter((d) => d >= x && d < y).map((d) => O[d])); };
  const first = Object.keys(O).sort()[0], tr = M.tx.trades, T0 = twrSeries(TOTAL), now = new Date();
  const mon = Array.from({ length: 6 }, (_, i) => { const a = new Date(now.getFullYear(), now.getMonth() - i, 1).getTime(), b = new Date(now.getFullYear(), now.getMonth() - i + 1, 1).getTime(); return { a, b, pts: T0.filter((p) => p.t >= a && p.t < b && isNum(p.e)) }; }).filter((m) => m.pts.length);
  const cnt = (a, b) => (first && tcIso(b) > first ? NI.format(opens(a, b)) + ' keer' : '–');
  const dips = tcDips(T0, 0.05).filter((x) => !tr.length || x.t >= tr[0].t - 7 * DAY).slice(-4).reverse();
  const did = (x) => {
    const L = tr.filter((y) => y.t >= x.t && y.t < x.t + 7 * DAY), s = (side) => sum(L.filter((y) => y.side === side).map((y) => y.net || 0));
    return (L.length ? ['BUY', 'SELL'].filter((k) => s(k)).map((k) => (k === 'BUY' ? 'kocht je voor ' : 'verkocht je voor ') + eur(s(k))).join(' en ') : 'kocht en verkocht je niets') + (first && tcIso(x.t) >= first ? '; de app ging ' + opens(x.t, x.t + 7 * DAY) + ' keer open' : '');
  };
  return tcTile('mirror', head, (mon.length ? tcTable(['Maand', 'App geopend', 'Orders', 'Resultaat'], mon.map((m) => { const e = sum(m.pts.map((p) => p.e)); return [esc(fMonY.format(m.a)), cnt(m.a, m.b), String(tr.filter((x) => x.t >= m.a && x.t < m.b).length), tcE(e)]; })) : tcSay('Na de eerste dagen met metingen staat hier per maand hoe vaak je keek en handelde.')) +
    '<h4 style="margin-top:14px">Na een daling van meer dan 5%</h4>' + (dips.length ? '<ul class="small tc-dips">' + dips.map((x) => '<li>' + esc(tcDate(x.t) + ' (' + spct1(x.d) + '): in de week erna ' + did(x) + '.') + '</li>').join('') + '</ul>' : '<p class="small muted">Zo’n daling was er niet sinds je eerste order.</p>') +
    '<div class="tc-btns"><button type="button" class="btn ghost" data-tc-opens="uit">Niet meer bijhouden</button><button type="button" class="btn ghost" data-tc-opens="wis">Teller wissen</button></div>',
    'Het aantal keren openen telt alleen dit apparaat' + (first ? ', sinds ' + tcDate(ymd(first)) : '') + ', en blijft erop staan. Een daling telt vanaf de laatste top, zonder stortingen. Dit zijn feiten naast elkaar, geen oordeel.');
});
document.addEventListener('click', (e) => {
  const b = near(e, '[data-tc-opens]');
  if (!b) return;
  if (demo) { toast('In de voorbeeldweergave valt er niets te wissen of uit te zetten.'); return; }
  try { if (b.dataset.tcOpens === 'uit') localStorage.setItem(LS_OPENS, 'uit'); else localStorage.removeItem(LS_OPENS); } catch (err) { /* geen opslag */ }
  refresh('analyse');
});

Object.assign(GLOSS, { valeffect: ['Valuta-effect', 'Een aandeel in dollars verandert in euro ook als alleen de wisselkoers beweegt. Wordt de euro duurder, dan zijn je dollars minder euro waard, ook als de koers van het aandeel gelijk blijft.'] });
Object.assign(EN, { 'Lang onder water': 'Long under water', 'Kleine posities opgeteld': 'Small positions added up', 'Volglijst tegenover bezit': 'Watchlist versus holdings', 'Valuta-effect per maand': 'Currency effect per month',
  'Rendement na box 3': 'Return after box 3 tax', 'Cijferdagen': 'Earnings days', 'Grootste uitslagen': 'Largest moves', 'Slechtste dagen met uitleg': 'Worst days explained', 'Nieuws van die dag': 'News of that day',
  'Elke positie tegen haar eigen sector': 'Each position against its own sector', 'Rentedagen': 'Interest rate days', 'Wat er met de opbrengst gebeurde': 'What happened to the proceeds', 'Tijdmachine': 'Time machine', 'Kies een datum': 'Pick a date',
  'Gedragsspiegel': 'Behaviour mirror', 'Na een daling van meer dan 5%': 'After a drop of more than 5%', 'Niet meer bijhouden': 'Stop tracking', 'Teller wissen': 'Clear counter', 'Aanzetten': 'Turn on' });
