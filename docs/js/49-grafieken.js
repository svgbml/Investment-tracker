/* Investeringstracker – extra mogelijkheden in grafieken, en "Waar komt dit getal vandaan?" (idee 171).
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html).
 *
 * Een getal met data-uit="sleutel" opent bij een klik (of Enter) een venstertje met de berekening, de bron en het
 * tijdstip. In eigen HTML: gxNum(tekst, sleutel). Een nieuwe uitleg is een regel in GX_SRC.
 */
'use strict';

const gxAt = (t) => (isNum(t) ? fDT.format(t) : 'onbekend');
const gxWeek = () => M.weeks[M.weeks.length - 1] || null;
const GX_T212 = 'Trading 212, via je eigen Worker';

// Per sleutel: t titel, v waarde, r regels van de berekening [naam, waarde], how uitleg, src bron, at tijdstip
/** @type {Object<string, () => { t: string, v: string, r?: any[][], how: string, src: string, at: string }>} */
const GX_SRC = {
  '@account': () => ({ t: M.cash != null ? 'Accountwaarde' : 'Waarde beleggingen', v: eur(M.accountNow),
    r: [['Beleggingen', eur(M.totalValue)], ['Vrij saldo', M.cash != null ? eur(M.cash) : 'nog onbekend']],
    how: 'De waarde van al je posities in euro plus je vrije saldo. Staan live koersen aan, dan kan het grote bedrag al verder zijn dan deze meting.',
    src: GX_T212, at: gxAt(M.lastT) + (M.cash != null && isNum(M.cashAt) && gxAt(M.cashAt) !== gxAt(M.lastT) ? ', saldo ' + gxAt(M.cashAt) : '') }),
  today: () => (calmMode() ? { t: 'Deze maand', v: calmChangeLine(), how: 'Het resultaat van deze maand. Stortingen tellen niet mee.', src: GX_T212, at: gxAt(M.lastT) } : {
    t: M.dayWord === 'vandaag' ? 'Vandaag' : 'Laatste handelsdag', v: changeLine(M.tot),
    r: isNum(M.tot.change) ? [['Waarde beleggingen nu', eur(M.totalValue)], ['Zonder de beweging van die dag', eur(M.totalValue - M.tot.change)], ['Verschil', seur(M.tot.change)]] : [],
    how: (M.tot.fromPositions ? 'De koersbeweging van al je posities opgeteld' : 'De waarde nu min de vorige waarde') + (baseText(M.tot) ? ', ' + baseText(M.tot) : '') +
      (M.tot.fromPositions ? '. Wat je die dag kocht, verkocht of stortte telt niet als winst of verlies.' : '.'),
    src: GX_T212, at: gxAt(M.lastT) }),
  '@deposits': () => { const w = gxWeek(); return { t: 'Netto gestort', v: eur(w && w.netDeposits),
    how: 'Alles wat je naar Trading 212 overmaakte min wat je terughaalde.', src: GX_T212 + ' (stortingen en opnames)', at: w ? 'weekmeting van ' + fD.format(w.t) : 'na de eerste weekmeting' }; },
  '@result': () => { const w = gxWeek(); return { t: 'Totaal resultaat', v: seur(w && w.totalResult),
    r: w ? [['Accountwaarde', eur(w.accountValue)], ['Netto gestort', eur(w.netDeposits)], ['Verschil', seur(w.totalResult)]] : [],
    how: 'Je accountwaarde min wat je netto stortte. Koerswinst, dividend, rente en kosten zitten er dus allemaal in.', src: GX_T212, at: w ? 'weekmeting van ' + fD.format(w.t) : 'na de eerste weekmeting' }; },
  unreal: () => { const L = M.companies.filter((c) => isNum(c.unreal)); return { t: 'Ongerealiseerd', v: seur(sum(L.map((c) => c.unreal))),
    r: [['Waarde nu', eur(sum(L.map((c) => c.value)))], ['Betaald voor wat je nog hebt', eur(sum(L.map((c) => c.value - c.unreal)))]],
    how: 'De waarde van je open posities min wat je ervoor betaalde. Het staat pas vast als je verkoopt.', src: GX_T212, at: gxAt(M.lastT) }; },
  xirr: () => { const F = accountFlows() || []; const n = Math.max(0, F.length - 2); return { t: 'Geldgewogen rendement (XIRR)', v: F.length && isNum(xirrOf(F)) ? spct1(xirrOf(F)) + ' per jaar' : '–',
    r: F.length ? [['Beginwaarde op ' + fDM.format(F[0].t) + ' ' + fYear(F[0].t), eur(-F[0].v)], ['Stortingen en opnames daarna', n + ' keer, samen ' + eur(-sum(F.slice(1, -1).map((x) => x.v)))], ['Waarde nu', eur(M.accountNow)]] : [],
    how: 'Het vaste percentage per jaar waarmee je beginwaarde en elke storting samen precies op je waarde van nu uitkomen.', src: 'Eigen berekening uit je weekmetingen van Trading 212', at: gxAt(M.lastT) }; },
  twr: () => { const w = accountTwr(); return { t: 'Tijdgewogen rendement (TWR)', v: w ? spct1(w.total) : '–',
    r: w ? [['Sinds', fDM.format(w.from) + ' ' + fYear(w.from)], ['Weekmetingen', String(M.weeks.length)]] : [],
    how: 'Het rendement van elke week, zonder de storting van die week, met elkaar vermenigvuldigd. Hoeveel je stortte maakt daardoor niet uit.', src: 'Eigen berekening uit je weekmetingen van Trading 212', at: gxAt(M.lastT) }; },
  twrInv: () => { const L = twrSeries(TOTAL), p = L[L.length - 1]; return { t: 'Rendement van je beleggingen (TWR)', v: L.length > 1 ? spct1(p.v - 1) : '–',
    r: L.length ? [['Gemeten dagen', String(L.length)]] : [],
    how: 'Het rendement van elke dag, zonder aan- en verkopen, met elkaar vermenigvuldigd. Je vrije saldo telt niet mee.', src: 'Eigen berekening uit je dagmetingen van Trading 212', at: gxAt(M.lastT) }; },
  '@risk': () => { const R = riskModel(), d = R.useSim && R.days.length ? R.days[R.days.length - 1] : null; return { t: 'Risicoklasse', v: R.cls ? R.cls + ' van 7' : 'nog niet te berekenen',
    r: [['Beweeglijkheid per jaar', isNum(R.vol) ? P1.format(R.vol) : '–'], ['Berekend over', R.useSim ? days(R.nDays) : R.wkN + ' weken']],
    how: R.useSim ? 'Hoe sterk je huidige verdeling het laatste jaar van dag tot dag bewoog, ingedeeld in de zeven klassen die Europa voor fondsen gebruikt.' : 'Hoe sterk je eigen weekresultaten schommelden, ingedeeld in de zeven klassen die Europa voor fondsen gebruikt.',
    src: R.useSim ? 'Koersen: ' + ([...new Set(R.items.map((x) => x.basis).filter(Boolean))].join(', ') || 'je eigen metingen') : 'Je weekmetingen van Trading 212', at: d ? 'koersen tot en met ' + fD.format(ymd(d)) : gxAt(M.lastT) }; },
};
// Een getal als knop die zijn herkomst toont; zonder uitleg (of vóór de gegevens er zijn) gewoon de tekst
const gxNum = (txt, key) => (Object.hasOwn(GX_SRC, key) ? '<button type="button" class="gx-num" data-uit="' + key + '" title="' + esc(T('Waar komt dit getal vandaan?')) + '">' + esc(txt) + '</button>' : esc(txt));

function gxHtml(key) {
  const x = GX_SRC[key]();
  return '<div class="gx-src"><b>' + esc(T(x.t)) + '</b><span class="gx-v">' + esc(x.v) + '</span>' + (x.r && x.r.length ? kvList(x.r) : '') + '<p>' + esc(x.how) + '</p>' +
    kvList([['Bron', x.src], ['Tijdstip', x.at]]) + '</div>';
}
document.addEventListener('click', (e) => {
  const b = near(e, '[data-uit]');
  if (!b || !M) return;
  if (b.dataset.uit === 'kpis') { termShow(b, ['@account', '@deposits', '@result', 'unreal'].map(gxHtml).join('')); return; }
  if (Object.hasOwn(GX_SRC, b.dataset.uit)) termShow(b, gxHtml(b.dataset.uit));
});

// De grote waarde en de verandering staan vast in index.html. De kerncijfers eronder zijn zelf al knoppen die
// inzoomen: zij krijgen samen één knop, en het getal op de pagina waar ze naartoe gaan heeft zijn eigen uitleg.
['', 'm-'].forEach((p) => {
  [['hero-value', '@account'], ['hero-change', 'today']].forEach(([id, key]) => {
    const el = $(p + id);
    if (!el) return;
    el.dataset.uit = key; el.tabIndex = 0; el.title = T('Waar komt dit getal vandaan?');
    el.setAttribute('role', 'button');
  });
  const k = $(p + 'kpis');
  if (k) k.insertAdjacentHTML('afterend', '<p class="gx-more"><button type="button" class="linklike small" data-uit="kpis">' + esc(T('Waar komen deze getallen vandaan?')) + '</button></p>');
});

Object.assign(EN, {
  'Waar komt dit getal vandaan?': 'Where does this number come from?', 'Waar komen deze getallen vandaan?': 'Where do these numbers come from?',
  'Tijdstip': 'Time', 'Meten': 'Measure', 'PNG zonder bedragen': 'PNG without amounts', 'Logaritmische schaal': 'Logarithmic scale', 'Risicoklasse': 'Risk class',
  'Geldgewogen rendement (XIRR)': 'Money-weighted return (XIRR)', 'Tijdgewogen rendement (TWR)': 'Time-weighted return (TWR)', 'Rendement van je beleggingen (TWR)': 'Return on your investments (TWR)',
});
