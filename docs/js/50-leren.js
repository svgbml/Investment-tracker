/* Investeringstracker – leren van je eigen cijfers: crash naspelen, lessen, denkfouten, jaarbrief en een overzicht voor je naasten.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

const lrS = { crash: '2008', acts: /** @type {string[]} */ ([]), year: 0, draft: {} };

// Alleen deze tegel opnieuw tekenen (de rest van Analyse blijft staan) en de focus terugzetten
function lrAgain(el, focus) {
  const old = el.closest('[data-tile]'), x = TILES.find((t) => old && t.id === old.dataset.tile);
  if (!x) return;
  const box = document.createElement('div');
  box.innerHTML = x.html().replace(/^<section/, '<section data-tile="' + x.id + '"');
  const now = /** @type {HTMLElement} */ (box.firstElementChild);
  old.replaceWith(now);
  if (x.draw) x.draw(now);
  const f = /** @type {HTMLElement|null} */ (now.querySelector(focus) || now.querySelector('[data-lr-act]'));
  if (f) f.focus({ preventScroll: true });
}

// ---------- Crash naspelen (idee 181) ----------
// Aandelenkoersen per land, maandgemiddelden (2015 = 100). Bron: OESO, Financial market, share prices (CC BY 4.0),
// opgehaald in december 2026 bij sdmx.oecd.org (DSD_STES@DF_FINMARK, SHARE, reeksen USA, EA20, GBR en JPN), afgerond op één decimaal.
const LR_CRASH = {
  2008: { label: '2008', title: 'Kredietcrisis', from: [2007, 9],
    USD: [95.1, 91.1, 91.9, 85.9, 84.6, 82.2, 85.9, 88.3, 84.3, 79.0, 78.3, 74.1, 57.4, 51.8, 51.7, 51.4, 47.4, 44.4, 50.0, 54.5, 56.1, 56.3, 61.6, 64.0, 65.4, 66.4, 67.2],
    EUR: [119.9, 115.5, 116.3, 106.7, 101.2, 96.3, 100.9, 103.1, 95.5, 87.5, 88.7, 84.6, 67.8, 63.2, 61.5, 60.5, 56.2, 51.8, 58.8, 63.4, 63.6, 64.0, 70.4, 74.1, 75.4, 74.5, 75.9],
    GBP: [100.1, 95.9, 97.6, 91.7, 89.6, 85.8, 90.9, 93.8, 87.6, 81.5, 82.9, 79.3, 64.9, 64.0, 64.7, 65.0, 61.8, 57.0, 61.3, 66.5, 65.9, 66.3, 72.2, 76.3, 78.3, 79.5, 80.6],
    JPY: [104.5, 96.8, 97.1, 87.5, 85.5, 79.1, 83.6, 88.6, 89.0, 83.1, 80.4, 75.2, 58.7, 55.2, 53.5, 53.2, 49.2, 48.8, 53.6, 56.6, 59.4, 58.2, 62.0, 60.4, 57.7, 55.2, 57.6],
    ev: { 5: 'Zakenbank Bear Stearns wordt met spoed overgenomen.', 11: 'Zakenbank Lehman Brothers gaat failliet.', 12: 'De Nederlandse staat neemt Fortis Nederland en ABN AMRO over.', 14: 'De Amerikaanse centrale bank verlaagt de rente tot bijna nul.' } },
  2020: { label: '2020', title: 'Coronacrash', from: [2020, 0],
    USD: [130.9, 128.7, 100.5, 101.8, 105.7, 113.2, 115.1, 120.6, 119.7, 121.5, 128.2, 134.6],
    EUR: [114.2, 114.3, 86.6, 87.3, 90.4, 99.3, 101.6, 101.6, 100.8, 99.7, 106.0, 110.6],
    GBP: [114.6, 110.9, 87.1, 87.0, 90.3, 94.7, 93.5, 92.0, 90.0, 88.7, 94.4, 98.8],
    JPY: [110.9, 107.8, 89.0, 91.2, 95.4, 102.2, 100.7, 102.7, 105.3, 105.0, 110.2, 114.9],
    ev: { 2: 'De Wereldgezondheidsorganisatie noemt corona een pandemie. Landen gaan op slot.', 10: 'De eerste vaccins blijken in proeven goed te werken.' } },
};
// Waarde per maand (begin = 1) met jouw verdeling over munten; een munt zonder eigen reeks volgt de Amerikaanse beurs
function lrPath(S, mix) {
  const tot = sum(mix.map((x) => x.w)) || 1;
  return S.USD.map((_, i) => sum(mix.map((x) => { const r = Array.isArray(S[x.cur]) ? S[x.cur] : S.USD; return x.w / tot * r[i] / r[0]; })));
}
// Wat je keuzes opleveren: elke keuze geldt tegen de koers van die maand, daarna komt de volgende maand
function lrPlay(path, acts) {
  let units = 1, cash = 0;
  const out = [1];
  acts.forEach((a, i) => {
    const p = path[i], sell = a === 'all' ? units : a === 'half' ? units / 2 : 0;
    units -= sell; cash += sell * p;
    if (a === 'back') { units += cash / p; cash = 0; }
    out.push(cash + units * path[i + 1]);
  });
  return { out, cash, units };
}
function lrCrashModel() {
  const S = LR_CRASH[lrS.crash], mix = curExpModel().list;
  if (!mix.length) return null;
  const path = lrPath(S, mix), P = lrPlay(path, lrS.acts), i = lrS.acts.length;
  return { S, path, P, i, v0: M.totalValue, end: i >= path.length - 1, t: (k) => new Date(S.from[0], S.from[1] + k, 1, 12).getTime() };
}
const lrMon = (t) => fMonLong.format(t) + ' ' + fYear(t);
const LR_ACTS = [['hold', 'Vasthouden'], ['half', 'Helft verkopen'], ['all', 'Alles verkopen'], ['back', 'Weer instappen']];
addTile('an-mkt', 'lr-crash', () => {
  const head = '<section class="tile pad full"><h3>' + esc(T('Crash naspelen')) + '</h3>';
  const X = lrCrashModel();
  if (!X) return head + '<p class="sub">Zodra je posities hebt, kun je hier een oude crash naspelen met je eigen verdeling.</p></section>';
  const mine = X.P.out[X.i] * X.v0, hold = X.path[X.i] * X.v0, ev = X.S.ev[X.i];
  const step = X.i ? X.path[X.i] / X.path[X.i - 1] - 1 : null;
  return head + '<div class="seg light" role="group" aria-label="' + esc(T('Welke crash')) + '">' + Object.keys(LR_CRASH).map((k) =>
    '<button type="button" data-lr-crash="' + k + '" aria-pressed="' + (k === lrS.crash) + '">' + esc(LR_CRASH[k].label) + '</button>').join('') + '</div>' +
    '<div role="status"><p style="margin-top:12px"><b>' + esc(X.S.title + ', ' + lrMon(X.t(X.i))) + '</b>' + (isNum(step) ? '. ' + esc('Je verdeling van nu bewoog deze maand ') + '<b class="' + tone(step) + '">' + esc(spct1(step)) + '</b>' : '') + '.' + (ev ? ' ' + esc(ev) : '') + '</p>' +
    (X.end ? '<p>' + esc('Dit is het einde van de oefening. Met jouw keuzes staat er ' + eur(mine) + '; met steeds vasthouden ' + eur(hold) + '. De echte koersen liepen hierna gewoon door, en niemand wist toen hoe.') + '</p>' : '') + '</div>' +
    '<div class="plan-actions lr-acts">' + (X.end ? '' : LR_ACTS.map(([k, l]) =>
      '<button type="button" class="btn ghost" data-lr-act="' + k + '"' + ((k === 'back' ? X.P.cash > 1e-9 : k === 'hold' || X.P.units > 1e-9) ? '' : ' disabled') + '>' + esc(T(l)) + '</button>').join('')) +
      (X.i ? '<button type="button" class="btn ghost" data-lr-act="reset">' + esc(T('Opnieuw beginnen')) + '</button>' : '') + '</div>' +
    (X.i ? '<div class="chart" data-chart="lr-crash" style="height:200px;margin-top:12px"></div><div class="xlabels" data-x="lr-crash"></div>' +
      '<div class="legend chart-legend"><span><i style="background:' + C.accent + '"></i>' + esc('Jouw keuzes ' + eur(mine)) + '</span><span><i class="dash"></i>' + esc('Steeds vasthouden ' + eur(hold)) + '</span></div>' : '') +
    '<p class="sub" style="margin-top:8px">Per maand, niet per week: de bron is de OESO, die per land het maandgemiddelde van de aandelenkoersen publiceert (CC BY 4.0, hier bewerkt). Je verdeling van nu telt mee per munt: dollar volgt de Amerikaanse beurs, euro de eurozone, pond de Britse en yen de Japanse; de rest volgt de Amerikaanse. ' +
    'Een maandgemiddelde dempt: op de dagen zelf waren de dalingen dieper. Zonder dividend, kosten en wisselkoersen. Een oefening, geen voorspelling en geen advies.</p></section>';
}, (el) => {
  const host = /** @type {HTMLElement|null} */ (el.querySelector('[data-chart="lr-crash"]')), X = host && lrCrashModel();
  if (!X) return;
  const pts = (a) => a.slice(0, X.i + 1).map((v, k) => ({ t: X.t(k), v: v * X.v0 }));
  lineChart(host, [{ pts: pts(X.P.out), color: C.accent, width: 3, label: 'Jouw keuzes' }, { pts: pts(X.path), color: C.ink2, dash: true, width: 2, label: 'Steeds vasthouden' }],
    { top: 0.22, zoom: false, xl: el.querySelector('[data-x="lr-crash"]'), xcount: Math.min(3, X.i + 1), xfmt: (t) => fMonY.format(t), tfmt: lrMon });
});

// ---------- Les uit je eigen cijfers (idee 182) ----------
function lrLessons() {
  const L = M.companies.slice().sort((a, b) => b.value - a.value), top = L[0], tot = M.totalValue;
  if (!top || !(tot > 0)) return [];
  /** @type {[string, string[]][]} */
  const out = [];
  const one = L.find((c) => !isFundC(c));
  out.push(['Spreiding', one ? [
    one.name + ' is ' + P1.format(one.value / tot) + ' van je beleggingen. Halveert dat ene aandeel, dan zakt je geheel met ' + P1.format(one.value / tot / 2) + ', ofwel ' + eur(one.value / 2) + '.',
    'Bij twintig even grote posities is dat 2,5%. Spreiden voorkomt geen verlies, maar maakt één tegenvaller minder belangrijk. Het helpt minder als je bedrijven op elkaar lijken: die dalen vaak samen.',
  ] : ['Je hebt alleen fondsen. In een fonds zitten al veel bedrijven; halveert er één, dan merk je dat nauwelijks. Daalt de hele markt, dan daalt je fonds gewoon mee.']]);
  const funds = L.filter(isFundC).map((c) => ({ c, f: FUND_TER.find((x) => /** @type {RegExp} */ (x[0]).test(c.tk)) })).find((x) => x.f);
  const fees = M.tx.fees || 0;
  const grow = (ter) => 1000 * Math.pow(1.05 - ter / 100, 20);
  out.push(['Kosten', [
    (M.tx.has ? 'Je betaalde tot nu toe ' + eur(fees) + ' aan order- en wisselkosten. ' : '') + 'Omwisselen kost bij Trading 212 0,15%. Voor € 100 aan dollaraandelen is dat 15 cent bij het kopen en nog eens 15 cent bij het verkopen.',
    'Kosten die elk jaar terugkomen wegen zwaarder. € 1.000 groeit met 5% per jaar in twintig jaar naar ' + EURF.format(grow(0)) + '. Met ' + (funds ? N2.format(Number(funds.f[2])) + '% fondskosten per jaar, zoals bij ' + funds.c.tk : '0,20% fondskosten per jaar') + ', wordt dat ' + EURF.format(grow(funds ? Number(funds.f[2]) : 0.2)) + '.',
  ]]);
  const E = curExpModel(), usd = E.usd / (E.total || 1);
  out.push(['Valuta', E.usd > 0 ? [
    P1.format(usd) + ' van je beleggingen hangt aan de dollar. Wordt de dollar 10% minder waard, dan daalt je geheel met ongeveer ' + P1.format(usd * 0.1) + ' (' + eur(E.usd * 0.1) + '), ook als geen enkel aandeel beweegt.',
    'Omgekeerd helpt een sterkere dollar je. Een fonds dat je in euro koopt, verandert daar niets aan: het gaat om de munt van de bedrijven die erin zitten.',
  ] : ['Je beleggingen hangen nu niet aan de dollar. Koop je later iets in een andere munt, dan telt ook de wisselkoers mee in je resultaat.']]);
  return out;
}
addTile('an-tx', 'lr-lessen', () => {
  const L = lrLessons();
  return '<section class="tile pad full"><h3>' + esc(T('Les uit je eigen cijfers')) + '</h3>' + (L.length ? L.map(([k, p], i) =>
    '<details class="lr-les"' + (i ? '' : ' open') + '><summary>' + esc(T(k)) + '</summary>' + p.map((x) => '<p>' + esc(x) + '</p>').join('') + '</details>').join('') +
    '<p class="sub">Rekenvoorbeelden met je posities van nu. Geen advies.</p>' : '<p class="sub">Zodra je posities hebt, staan hier drie korte lessen met je eigen cijfers.</p>') + '</section>';
});

// ---------- Denkfouten herkennen (idee 183) ----------
// trades: op tijd gesorteerd; idx(tk): koersverloop [{ t, v }] zonder aan- en verkopen. Geeft per denkfout de momenten.
function lrBias(trades, idx) {
  const move = (tk, t) => {   // koersbeweging in de 30 dagen vóór de dag van de order; null als die dagen niet gemeten zijn
    const d = dayStart(t), pts = idx(tk).filter((p) => p.t < d), b = pts[pts.length - 1];
    const a = b && pts.filter((p) => p.t <= d - 30 * DAY).pop();
    return a && a.t > d - 40 * DAY && b.t > d - 7 * DAY && a.v > 0 ? b.v / a.v - 1 : null;
  };
  const R = { win: [], anchor: [], chase: [], panic: [] }, pos = new Map(), loss = [];
  trades.forEach((x) => {
    if (!(x.qty > 0)) return;
    const o = pos.get(x.tk) || { q: 0, cost: 0, at: 0 };
    const avg = o.q > 0 ? o.cost / o.q : null, m = move(x.tk, x.t);
    if (x.side === 'BUY') {
      if (avg && x.price < avg * 0.95) R.anchor.push({ x, v: x.price / avg - 1 });
      if (m != null && m >= 0.1) R.chase.push({ x, v: m });
      o.at = (o.at * o.q + x.t * x.qty) / (o.q + x.qty); o.q += x.qty; o.cost += x.qty * (x.price || 0);
    } else {
      const held = o.q > 0 ? (x.t - o.at) / DAY : null;
      if (held != null && x.realised > 0) R.win.push({ x, v: held });
      if (held != null && x.realised < 0) loss.push(held);
      if (m != null && m <= -0.1) R.panic.push({ x, v: m });
      const q = Math.min(o.q, x.qty);
      o.cost -= avg ? avg * q : 0; o.q -= q;
    }
    pos.set(x.tk, o);
  });
  // Verliesaversie is alleen te zien als winst eerder werd verkocht dan verlies gemiddeld
  const lossDays = loss.length ? mean(loss) : null;
  if (lossDays != null) R.win = R.win.filter((w) => w.v < lossDays); else R.win = [];
  return Object.assign(R, { lossDays });
}
addTile('an-trade', 'lr-denkfouten', () => {
  const head = '<section class="tile pad full"><h3>' + esc(T('Denkfouten herkennen')) + '</h3>';
  if (!M.tx.trades.length) return head + '<p class="sub">Zodra je orders zijn opgehaald, staat hier bij vier bekende denkfouten op welke momenten ze kunnen spelen.</p></section>';
  const B = lrBias(M.tx.trades, (tk) => twrSeries(tk));
  const dn = (v) => days(Math.round(v));
  /** @type {[string, string, any[], (m: any) => string][]} */
  const list = [
    ['Verliesaversie', 'Verlies voelt zwaarder dan een even grote winst. Daardoor verkoop je winnaars snel en houd je verliezers lang vast, in de hoop op herstel.', B.win, (m) => 'verkocht met winst na ' + dn(m.v) + '; verlies hield je gemiddeld ' + dn(B.lossDays)],
    ['Verankering', 'Je eigen aankoopprijs wordt het ijkpunt, terwijl de markt die niet kent. Bijkopen omdat het "nu goedkoper is" kan daarop leunen.', B.anchor, (m) => 'bijgekocht ' + P1.format(-m.v) + ' onder je gemiddelde aankoopprijs'],
    ['Achter de koers aan', 'Wat net hard steeg, lijkt vanzelf door te stijgen. De stijging zelf zegt weinig over wat erna komt.', B.chase, (m) => 'gekocht na ' + spct1(m.v) + ' in 30 dagen'],
    ['Verkopen van de schrik', 'Na een daling wil je de pijn stoppen. Verkopen voelt dan veilig, maar maakt het verlies wel definitief.', B.panic, (m) => 'verkocht na ' + spct1(m.v) + ' in 30 dagen'],
  ];
  return head + '<dl class="gloss">' + list.map(([k, uit, L, f]) => '<div><dt>' + esc(T(k)) + '</dt><dd>' + esc(uit) +
    (L.length ? '<ul class="lr-mom">' + L.slice(-3).reverse().map((m) => '<li>' + esc(fDM.format(m.x.t) + ' ' + fYear(m.x.t) + ', ' + m.x.tk + ': ' + f(m)) + '</li>').join('') + '</ul>' + (L.length > 3 ? '<span class="small">' + esc('En nog ' + (L.length - 3) + ' eerder.') + '</span>' : '')
      : '<span class="lr-none">' + esc('In je orders staat geen moment dat hierop lijkt.') + '</span>') + '</dd></div>').join('') + '</dl>' +
    '<p class="sub" style="margin-top:8px">Een moment waarop het kán spelen, geen fout: een order kan een goede reden hebben, en alleen jij weet welke. Koersbewegingen komen uit je eigen metingen, dus van vóór die tijd is niets bekend.</p></section>';
});

// ---------- Jaarbrief (idee 185) en Voor je naasten (idee 186): vragen met eigen antwoorden ----------
// De antwoorden staan in settings.prefs (samen hooguit 40 kB, vandaar de maximale lengte per antwoord). Wat je typt blijft
// als concept staan als de pagina tussendoor opnieuw tekent.
const LR_MAX = 600;
const LR_BRIEF = [
  ['plan', 'Wat was je plan voor dit jaar, en hield je je eraan?'],
  ['goed', 'Welke beslissing zou je precies zo weer nemen?'],
  ['anders', 'Wat zou je achteraf anders doen, met wat je toen wist?'],
  ['les', 'Wat leerde je over jezelf toen de koersen bewogen?'],
  ['straks', 'Waar moet dit geld over tien jaar voor zorgen, en wat betekent dat voor volgend jaar?'],
];
const LR_NAASTEN = [
  ['wie', 'Wie kan helpen?', 'Bijvoorbeeld de notaris, een familielid of een adviseur, met telefoonnummer'],
  ['instanties', 'Welke banken, brokers, verzekeraars en pensioenfondsen zijn er nog meer?', 'Eén per regel, met waar het voor is'],
  ['papieren', 'Waar liggen de papieren?', 'Testament, volmacht, polissen, aangiftes'],
  ['wens', 'Wat wil je verder nog zeggen?', 'Bijvoorbeeld waarvoor dit geld bedoeld is'],
];
const LR_STAPPEN = [
  'Neem rustig de tijd. De beleggingen blijven gewoon op de rekening staan; hun waarde verandert wel elke dag.',
  'Kan ik het tijdelijk niet zelf regelen? Kijk of er een volmacht of levenstestament is. Zonder zo’n document mag een ander meestal niets op de rekening doen.',
  'Ben ik overleden? Vraag een notaris naar de verklaring van erfrecht. Daarmee laat je zien wie namens de erfgenamen mag handelen.',
  'Meld je bij de klantenservice van elke instantie hieronder en vraag welke papieren ze nodig hebben. Log niet in met mijn gegevens.',
  'Vraag de Belastingdienst welke aangiftes er nog komen en voor wanneer, ook voor de erfbelasting.',
];
const lrGet = (key) => { const v = key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : null), userPrefs()); return v && typeof v === 'object' ? v : {}; };
const lrVal = (key, f) => { const d = lrS.draft[key + '|' + f]; return d != null ? d : String(lrGet(key)[f] || ''); };
function lrForm(key, qs, print) {
  return '<div class="dg-add lr-form" data-lr-form="' + esc(key) + '">' + qs.map(([f, q, ph]) => '<label>' + esc(q) + '<textarea data-lr-f="' + f + '" rows="3" maxlength="' + LR_MAX + '"' +
    (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>' + esc(lrVal(key, f)) + '</textarea></label>').join('') +
    '<div class="plan-actions"><button type="button" class="btn primary" data-lr-save>' + esc(T('Opslaan')) + '</button><button type="button" class="btn ghost" data-lr-print="' + print + '">' + esc(T('Afdrukken')) + '</button>' +
    '<span class="small plan-status" role="status"></span></div></div>';
}
const lrAnswers = (key, qs) => qs.map(([f, q]) => [q, lrVal(key, f)]).filter((x) => x[1].trim()).map(([q, a]) => '<h2>' + esc(q) + '</h2><p style="white-space:pre-wrap">' + esc(a) + '</p>').join('');
function lrYear() {
  const ys = yearList();
  if (!ys.includes(lrS.year)) lrS.year = ys[0];
  return { ys, Y: lrS.year, R: yearStats(lrS.year) };
}
addTile('an-trade', 'lr-brief', () => {
  const { ys, Y, R } = lrYear();
  return '<section class="tile pad full"><h3>' + esc(T('Jaarbrief')) + '</h3>' +
    '<div class="seg light" role="group" aria-label="' + esc(T('Jaar')) + '">' + ys.slice(0, 5).map((y) => '<button type="button" data-lr-year="' + y + '" aria-pressed="' + (y === Y) + '">' + y + '</button>').join('') + '</div>' +
    '<p class="sub" style="margin:10px 0">Schrijf elk jaar een brief aan jezelf als aandeelhouder. De cijfers staan klaar, de antwoorden zijn van jou.</p>' +
    (R ? kvList(yearRows(R)) : '<p class="muted small">Over dit jaar zijn nog geen weekmetingen. De vragen kun je wel al beantwoorden.</p>') + lrForm('jaarbrief.' + Y, LR_BRIEF, 'brief') + '</section>';
});
addTile('an-tx', 'lr-naasten', () => '<section class="tile pad full"><h3>' + esc(T('Voor je naasten')) + '</h3>' +
  '<p class="sub">Een overzicht om af te drukken, voor als jij het niet kunt regelen: je rekeningen, wie er kan helpen en welke stappen er zijn. <b>Zet hier nooit wachtwoorden, pincodes of sleutels in.</b> Wat je invult, staat in je eigen Worker en gaat niet mee in een deel-link.</p>' +
  lrForm('naasten', LR_NAASTEN, 'naasten') + '</section>');

function lrPrint(kind) {
  const datum = fD.format(Date.now()) + ' ' + fYear(Date.now());
  let h;
  if (kind === 'brief') {
    const { Y, R } = lrYear();
    h = '<h1>Jaarbrief ' + Y + '</h1><p class="print-sub">' + esc('Aan mijzelf als aandeelhouder, ' + datum) + '</p>' + lrAnswers('jaarbrief.' + Y, LR_BRIEF) + (R ? '<h2>De cijfers</h2>' + kvList(yearRows(R)) : '');
  } else {
    const rek = [['Trading 212 (beleggingsrekening)', eur(M.accountNow)]].concat(accts().map((a) => [a.name + (a.broker ? ' (' + a.broker + ')' : ''), eur(acctTotal(a)) + (a.updated ? ', stand van ' + a.updated : '')]));
    h = '<h1>Voor mijn naasten</h1><p class="print-sub">' + esc('Gemaakt op ' + datum + '. Bevat met opzet geen wachtwoorden.') + '</p><h2>Wat je kunt doen</h2><ol>' + LR_STAPPEN.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>' +
      '<h2>Rekeningen</h2>' + kvList(rek) + lrAnswers('naasten', LR_NAASTEN) + '<p class="print-sub">De stappen zijn algemeen. Een notaris of de instantie zelf kan zeggen wat in jullie geval geldt.</p>';
  }
  $('print-area').innerHTML = '<div class="print-doc">' + h + '</div>';
  document.body.classList.add('printing');
  setTimeout(() => window.print(), 50);   // opruimen gebeurt na afprint (js/07-onderzoek.js)
}
// Iets dat op een geheim lijkt ("wachtwoord: …", "pin 1234") hoort niet in een afdruk
const lrSecret = (s) => /(wachtwoord|password|pin(code)?|toegangscode|api[- ]?(key|sleutel)|secret)\s*(is|:|=|\d)/i.test(s);

document.addEventListener('input', (e) => {
  const el = near(e, '[data-lr-f]'), box = el && el.closest('[data-lr-form]');
  if (box) lrS.draft[/** @type {HTMLElement} */ (box).dataset.lrForm + '|' + el.dataset.lrF] = el.value;
});
document.addEventListener('click', async (e) => {
  const b = near(e, '[data-lr-crash], [data-lr-act], [data-lr-year], [data-lr-print], [data-lr-save]');
  if (!b) return;
  const d = b.dataset;
  if (d.lrCrash) { lrS.crash = d.lrCrash; lrS.acts = []; lrAgain(b, '[data-lr-crash="' + d.lrCrash + '"]'); }
  else if (d.lrAct) { if (d.lrAct === 'reset') lrS.acts = []; else lrS.acts.push(d.lrAct); lrAgain(b, '[data-lr-act="' + d.lrAct + '"]:not([disabled])'); }
  else if (d.lrYear) { lrS.year = Number(d.lrYear); lrAgain(b, '[data-lr-year="' + d.lrYear + '"]'); }
  else if (d.lrPrint) lrPrint(d.lrPrint);
  else {
    const box = /** @type {HTMLElement} */ (b.closest('[data-lr-form]')), key = box.dataset.lrForm, st = box.querySelector('.plan-status');
    const val = {};
    box.querySelectorAll('[data-lr-f]').forEach((x) => { const t = /** @type {HTMLTextAreaElement} */ (x); if (t.value.trim()) val[t.dataset.lrF] = t.value.trim(); });
    if (key === 'naasten' && Object.values(val).some(lrSecret)) { st.textContent = 'Dit lijkt op een wachtwoord of code. Haal dat eerst weg; het hoort niet op dit overzicht.'; return; }
    const [root, sub] = key.split('.');
    st.textContent = 'Opslaan…';
    try {
      await savePrefsSafe({ [root]: sub ? Object.assign({}, lrGet(root), { [sub]: val }) : val });
      Object.keys(lrS.draft).forEach((k) => { if (k.startsWith(key + '|')) delete lrS.draft[k]; });
      st.textContent = 'Opgeslagen.';
    } catch (err) { st.textContent = 'Opslaan lukte niet: ' + err.message + '.'; }
  }
});

Object.assign(EN, {
  'Crash naspelen': 'Replay a crash', 'Welke crash': 'Which crash', 'Vasthouden': 'Hold', 'Helft verkopen': 'Sell half', 'Alles verkopen': 'Sell everything', 'Weer instappen': 'Buy back in', 'Opnieuw beginnen': 'Start over',
  'Les uit je eigen cijfers': 'Lessons from your own figures', 'Spreiding': 'Diversification', 'Kosten': 'Costs', 'Valuta': 'Currency',
  'Denkfouten herkennen': 'Recognising thinking errors', 'Verliesaversie': 'Loss aversion', 'Verankering': 'Anchoring', 'Achter de koers aan': 'Chasing the price', 'Verkopen van de schrik': 'Panic selling',
  'Jaarbrief': 'Annual letter', 'Voor je naasten': 'For your loved ones', 'Afdrukken': 'Print',
});
