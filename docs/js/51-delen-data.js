/* Investeringstracker – delen, exporteren en gegevens verbeteren.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html).
 *  - één bedrijf, pie of doel delen (188) en de bedrijven die je met iemand anders gemeen hebt (189)
 *  - CSV van Trading 212 vanzelf ophalen (190), gaten vullen (192) en meetdagen verbeteren (193)
 *  - export naar Portfolio Performance, Ghostfolio (194) en Markdown (195)
 *  - op de statuspagina: jaararchief (196), herstelproef (198), versie van de Worker (199) en het foutpakket (200) */
'use strict';

// De versie die de site van de Worker verwacht (idee 199); gelijk aan WORKER_VERSIE in worker/src/gegevens-extra.js
const DD_WORKER = 4;
const dd = /** @type {any} */ ({ links: null, dagen: null, jaren: null, csv: undefined, pak: null, msg: {} });
const ddOwn = () => !demo && !sharedView && isWorker() && !!getToken();
const ddBtn = (act, label, attrs, cls) => '<button type="button" class="btn ghost' + (cls || '') + '" data-dd="' + act + '"' + (attrs || '') + '>' + esc(T(label)) + '</button>';
const ddSt = (k) => '<p class="small plan-status" data-dd-st="' + k + '" role="status">' + esc(dd.msg[k] || '') + '</p>';
function ddSay(k, t, cls) {
  dd.msg[k] = t;
  $$('[data-dd-st="' + k + '"]').forEach((el) => { el.textContent = t; el.className = 'small plan-status ' + (cls || ''); });
}
function ddSave(naam, inhoud, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([inhoud], { type: type || 'text/plain;charset=utf-8' }));
  a.download = naam; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const ddFD = (dag) => fD.format(noteDayT(dag));

// ---------- Losse deel-links (idee 188) ----------
// De Worker bepaalt wat een link laat zien (deelData in worker/src/delen.js); hier alleen kiezen, kopiëren en intrekken.
const DD_SOORT = { bedrijf: 'Bedrijf', pie: 'Pie', doel: 'Doel', lijst: 'Alleen welke bedrijven ik heb' };
function ddNaam(x) {
  if (x.soort === 'lijst') return T(DD_SOORT.lijst);
  const o = x.soort === 'bedrijf' ? M.byTk.get(x.id) : x.soort === 'pie' ? (userPrefs().pies || []).find((p) => String(p.id) === x.id) : goalsOf().find((g) => g.id === x.id);
  return T(DD_SOORT[x.soort]) + ': ' + ((o && o.name) || x.id);
}
function ddLinks(filter) {
  const L = (demo ? (data && data.demoDeel) || [] : dd.links || []).filter(filter);
  return L.map((x) => '<div class="dd-link"><b class="small">' + esc(ddNaam(x)) + '</b><span class="small muted">' +
    esc((x.result ? 'met resultaat in procenten · ' : '') + (x.verlopen ? 'verlopen' : x.until ? 'werkt tot ' + ddFD(x.until.slice(0, 10)) : 'zonder einddatum')) + '</span>' +
    '<span class="exp">' + ddBtn('kopie', 'Kopiëren', ' data-t="' + esc(x.token) + '"') + ddBtn('weg', 'Intrekken', ' data-t="' + esc(x.token) + '"', ' danger') + '</span></div>').join('');
}
// Onderdeel van Instellingen › Delen; renderPrivacy (js/21-privacy.js) roept dit aan bij het openen
function ddDeel() {
  const buur = $('friend-box');
  if (!buur || !M || sharedView) return;
  let box = $('dd-deel');
  if (!box) { box = document.createElement('div'); box.id = 'dd-deel'; box.className = 'set-sub'; buur.before(box); }
  const opt = (soort, l) => l.map((x) => '<option value="' + esc(soort + '|' + x[0]) + '">' + esc(T(DD_SOORT[soort]) + (x[1] ? ': ' + x[1] : '')) + '</option>').join('');
  box.innerHTML = '<h3>' + esc(T('Eén onderdeel delen')) + '</h3>' +
    '<p class="muted small">Een link naar één bedrijf, pie of doel. Wie hem opent, ziet alleen dat onderdeel: geen bedragen, aantallen of notities, en niets van de rest van je portefeuille.</p>' +
    '<div class="exp dd-dag"><label class="small">' + esc(T('Wat wil je delen')) + '<select data-dd-wat>' + opt('lijst', [['', '']]) + opt('doel', goalsOf().map((g) => [g.id, g.name])) +
    opt('pie', (userPrefs().pies || []).map((p) => [p.id, p.name])) + opt('bedrijf', M.companies.map((c) => [c.tk, c.name])) + '</select></label></div>' +
    '<label class="check small"><input type="checkbox" data-dd-res> Bij een bedrijf: mijn resultaat in procenten erbij</label>' +
    '<div class="exp">' + ddBtn('deel', 'Link maken', ' data-d="30"') + '</div>' + ddSt('deel') + ddLinks(() => true);
  if (ddOwn() && !dd.links) { dd.links = []; workerCall('/api/deel', { method: 'GET' }).then((r) => { dd.links = r.links; ddDeel(); }).catch(() => { /* oudere Worker */ }); }
}
addTile('bd-notitie', 'dd-bedrijf', (c) => (!c || sharedView || !M.byTk.has(c.tk) ? '' : '<section class="tile pad"><h3>' + esc(T('Dit bedrijf delen')) + '</h3>' +
  '<p class="sub">Een link die 30 dagen werkt en alleen dit bedrijf laat zien: de naam en het koersverloop. Niet hoeveel je hebt.</p>' +
  '<label class="check small"><input type="checkbox" data-dd-res> Mijn resultaat in procenten erbij</label>' +
  '<div class="exp">' + ddBtn('deel', 'Link maken', ' data-d="30" data-s="bedrijf" data-i="' + esc(c.tk) + '"') + '</div>' + ddSt('deel') + ddLinks((x) => x.soort === 'bedrijf' && x.id === c.tk) + '</section>'));

// Wat de ontvanger ziet (aangeroepen door load() in js/02-instellingen.js): één onderdeel, zonder de rest van de site
function ddToonDeel(x) {
  const pct = (v) => PCT0.format(v);
  const px = (x.koersen || []).map((r) => ({ t: noteDayT(r[0]), v: r[1] })).filter((p) => isNum(p.v) && p.v > 0);
  const jaar = px.length > 1 ? px[px.length - 1].v / px[0].v - 1 : null;
  const html = {
    bedrijf: () => '<h1>' + esc(x.naam) + '</h1><p class="muted">' + esc(x.ticker) + '</p>' +
      (isNum(x.resultaat) ? '<p>' + esc(T('Resultaat')) + ' <b class="' + tone(x.resultaat) + '">' + esc(spct1(x.resultaat)) + '</b></p>' : '') +
      (jaar != null ? '<p class="small">Koers sinds ' + esc(fD.format(px[0].t)) + ': <b class="' + tone(jaar) + '">' + esc(spct1(jaar)) + '</b></p><div class="chart" style="height:220px"></div><div class="xlabels"></div>' : '<p class="muted">Van dit bedrijf is geen koersverloop bekend.</p>'),
    pie: () => '<h1>' + esc(x.naam) + '</h1><p class="muted">' + esc(T('Verdeling van deze pie')) + '</p>' + kvList((x.delen || []).map((r) => [r[0], pct(r[1])])),
    doel: () => '<h1>' + esc(x.naam) + '</h1><p>' + esc(pct(x.deel)) + ' van het doel gehaald' + (x.datum ? ', streefdatum ' + esc(x.datum) : '') + '.</p><div class="meter"><div style="width:' + Math.round(Number(x.deel) * 100) + '%"></div></div>',
    lijst: () => '<h1>' + esc(T('Bedrijven in deze portefeuille')) + '</h1><p class="muted">Op alfabet. Aantallen en bedragen worden niet gedeeld.</p>' + kvList((x.bedrijven || []).map((r) => [r.ticker, r.name])),
  }[x.soort];
  if ($('dd-toon')) $('dd-toon').remove();
  const el = document.createElement('main');
  el.className = 'dd-deel'; el.id = 'dd-toon';
  el.innerHTML = (html ? html() : '<p>Deze link laat iets zien dat deze versie van de site niet kent.</p>') + '<p class="muted small">Gedeeld vanuit een persoonlijke Investeringstracker, alleen lezen. Geen beleggingsadvies.</p>';
  ['shell', 'mshell'].forEach((id) => { $(id).hidden = true; });
  document.body.appendChild(el);
  const ch = el.querySelector('.chart');
  if (ch) lineChart(ch, [{ pts: px, color: C.accent, area: true, label: 'Koers' }], { top: 0.08, bottom: 0.08, xl: el.querySelector('.xlabels'), xcount: 3, xfmt: (t) => fDM.format(t), fmt: (v) => N2.format(v), tfmt: (t) => fD.format(t), zoom: false });
}

// Bedrijven die je allebei hebt (idee 189), onder de vergelijking in js/21-privacy.js
function ddSamen(f) {
  if (!f || !Array.isArray(f.samen)) return '';
  return '<p class="small"><b>' + esc(T('Bedrijven die jullie allebei hebben')) + '</b>: ' + (f.samen.length ? esc(f.samen.map((x) => x.name || x.ticker).join(', ')) : 'geen') + '.</p>';
}

// ---------- Naar andere programma's (ideeën 194 en 195) ----------
const ddRond = (x, n) => Math.round(x * n) / n;
// Portfolio Performance, type 'Portfolio Transactions': Value is het hele bedrag inclusief kosten
function ddPortfolioPerf(trades, pe) {
  return csvOf(['Date', 'Type', 'Shares', 'Value', 'Transaction Currency', 'Fees', 'ISIN', 'Ticker Symbol', 'Security Name'],
    trades.map((x) => [noteIso(x.t), x.side === 'SELL' ? 'Sell' : 'Buy', x.qty, x.net, 'EUR', ddRond((x.feeFx || 0) + (x.feeOther || 0), 100), (pe[x.tk] || {}).isin, x.tk, x.name]));
}
// Type 'Account Transactions': stortingen, opnames, dividend en rente
function ddPortfolioGeld(dep, divs, rente, pe) {
  const rows = dep.map((x) => [noteIso(x.t), x.v > 0 ? 'Deposit' : 'Removal', Math.abs(x.v), 'EUR', '', '', ''])
    .concat(divs.map((x) => [String(x.date).slice(0, 10), 'Dividend', x.amount, 'EUR', x.qty, (pe[x.ticker] || {}).isin, x.ticker]), rente.map((x) => [x.date, 'Interest', x.amount, 'EUR', '', '', '']));
  return csvOf(['Date', 'Type', 'Value', 'Transaction Currency', 'Shares', 'ISIN', 'Ticker Symbol'], rows.sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}
// Symbool bij Yahoo Finance. Alleen beurzen waarvan de letter in de Trading 212-ticker vaststaat; anders null (niet gokken)
function ddYahoo(tk, cur, e) {
  const t = String((e && e.t212) || ''), m = /^([A-Z0-9.]+?)([a-z])_EQ$/.exec(t);
  if (m) return { l: m[1] + '.L', d: m[1] + '.DE', a: m[1] + '.AS', p: m[1] + '.PA' }[m[2]] || null;
  return /_US_EQ$/.test(t) || (!t && cur === 'USD') ? (tk === 'FB' ? 'META' : tk).replace('.', '-') : null;
}
function ddGhostfolio(trades, pe) {
  const mist = new Set(), activities = [];
  trades.forEach((x) => {
    const symbol = ddYahoo(x.tk, x.cur, pe[x.tk]);
    if (!symbol || !(x.qty > 0) || !(x.price > 0)) { mist.add(x.tk); return; }
    // De kosten zijn in euro en de koers in de munt van het aandeel: omrekenen met de koers van deze order zelf
    const kosten = (x.feeFx || 0) + (x.feeOther || 0), euro = x.net + (x.side === 'SELL' ? kosten : -kosten);
    activities.push({ currency: x.cur === 'GBX' ? 'GBp' : x.cur, dataSource: 'YAHOO', date: new Date(x.t).toISOString(), fee: euro > 0 ? ddRond(kosten * x.qty * x.price / euro, 100) : 0,
      quantity: x.qty, symbol, type: x.side === 'SELL' ? 'SELL' : 'BUY', unitPrice: x.price });
  });
  return { json: { meta: { date: new Date().toISOString(), version: 'dev' }, activities }, mist: [...mist] };
}
// Alle notities en beslissingen als Markdown: één bestand per bedrijf, plus wat bij geen bedrijf hoort
function ddMarkdown() {
  const per = new Map(), P = userPrefs();
  const zet = (tk, dag, kop, txt) => { if (!txt) return; if (!per.has(tk)) per.set(tk, []); per.get(tk).push([String(dag || '').slice(0, 10), kop, String(txt)]); };
  Object.entries(notesMap()).filter(([k]) => k[0] !== '@').forEach(([k, txt]) => { const [tk, t] = k.split('|'); if (!Number(t)) { zet(tk, '', 'Waarom heb ik dit?', txt); return; } const o = M.tx.trades.find((x) => noteKey(x) === k); zet(tk, noteIso(Number(t)), o && o.side === 'SELL' ? 'Verkoop' : 'Aankoop', txt); });
  Object.keys(posDiaryAll()).forEach((tk) => posDiaryOf(tk).forEach(([d, txt]) => zet(tk, d, 'Dagboek', txt)));
  decList().forEach((x) => zet(String(x.key || '').replace(/^~/, ''), x.d, 'Beslissing', x.text));
  Object.entries(P.watchMeta || {}).forEach(([tk, w]) => zet(tk, w.d, 'Volglijst', w.note));
  (P.chartNotes || []).forEach((n) => zet('', n.day, 'Aantekening in de grafiek', n.tekst));
  const naam = (tk) => { const c = M.byTk.get(tk); return tk ? (c ? c.name + ' (' + tk + ')' : tk) : 'Algemeen'; };
  return [...per].map(([tk, l]) => ['Investeringstracker/' + (tk || 'Algemeen').replace(/[^A-Za-z0-9._-]/g, '_') + '.md',
    '# ' + naam(tk) + '\n' + l.sort((a, b) => a[0].localeCompare(b[0])).map(([d, kop, txt]) => '\n## ' + (d ? d + ' ' : '') + kop + '\n\n' + txt.trim() + '\n').join('')]);
}
addTile('pl-kosten', 'dd-export', () => (sharedView ? '' : '<section class="tile pad"><h3>' + esc(T('Naar andere programma’s')) + '</h3>' +
  '<p class="sub">Neem je transacties mee naar een ander portefeuilleprogramma, of je notities naar bijvoorbeeld Obsidian. Je browser maakt het bestand; er gaat niets naar buiten.</p><div class="exp">' +
  ddBtn('pp', 'Portfolio Performance: transacties') + ddBtn('ppgeld', 'Portfolio Performance: geld') + ddBtn('gf', 'Ghostfolio') + ddBtn('md', 'Dagboek als Markdown') + '</div>' + ddSt('export') +
  '<p class="sub">In Portfolio Performance kies je bij transacties het type Portfolio Transactions en bij geld het type Account Transactions, met een punt als decimaalteken.</p></section>'));

// ---------- CSV van Trading 212 vanzelf ophalen (idee 190) ----------
addTile('pl-kosten', 'dd-csv', () => {
  if (sharedView) return '';
  if (ddOwn() && dd.csv === undefined) { dd.csv = null; setTimeout(ddCsvKijk, 0); }   // een eerdere aanvraag afmaken
  const Y = new Date().getFullYear();
  return '<section class="tile pad"><h3>' + esc(T('Geschiedenis ophalen bij Trading 212')) + '</h3>' +
    '<p class="sub">Je Worker vraagt Trading 212 om het exportbestand en de site leest het in zodra het klaar is. Je sleutel heeft daarvoor leesrechten op je geschiedenis nodig. Wat er al was, wordt overgeslagen.</p>' +
    '<div class="exp dd-dag"><label class="small">' + esc(T('Periode')) + '<select data-dd-jaar><option value="">laatste 12 maanden</option>' + [0, 1, 2, 3, 4, 5].map((n) => '<option>' + (Y - n) + '</option>').join('') + '</select></label></div>' +
    '<div class="exp">' + ddBtn('csv', 'Ophalen') + '</div>' + ddSt('csv') + '</section>';
});
let ddTimer = 0;
async function ddCsvKijk() {
  clearTimeout(ddTimer);
  try {
    const r = await workerCall('/api/t212-csv', { method: 'GET' });
    if (r.csv) { ddSay('csv', 'Het bestand is binnen en wordt ingelezen…'); ddSay('csv', await importT212Csv(r.csv), 'gain'); load(); return; }
    if (!r.job) return;
    ddSay('csv', 'Trading 212 maakt het bestand (aangevraagd om ' + String(r.job.at).slice(11, 16) + '). De site kijkt elke minuut; je kunt ook later terugkomen.');
    ddTimer = window.setTimeout(ddCsvKijk, 62e3);
  } catch (err) { ddSay('csv', foutTekst('Ophalen is niet gelukt', err, 'Je kunt het bestand ook zelf in de Trading 212-app exporteren en bij Exporteren kiezen.'), 'loss'); }
}

// ---------- Meetdagen: gaten vullen, verbeteren, uitsluiten (ideeën 192 en 193) ----------
// Een wijziging in oude dagen komt niet mee met een gewone verversing: bij een andere versie alle reeksen één keer opnieuw
let ddWacht = '';
defineView('dd-dagen', () => {
  const ver = data && data.ext2 && data.ext2.dagen && data.ext2.dagen.ver;
  if (!ver || !ddOwn()) return;
  try {
    if ((localStorage.getItem('tracker.dagVer') || '') === ver) return;
    if (ddWacht === ver) { if (dataParts.series) localStorage.setItem('tracker.dagVer', ver); return; }
  } catch (e) { return; }
  ddWacht = ver; dataParts.series = null; dataParts.tags.series = null;
  setTimeout(load, 0);
});
// Speldjes op de grote grafiek bij dagen die niet (zo) gemeten zijn; zie heroMarkers in js/04-grafieken.js
function ddMerk(pts) {
  const l = (data && data.ext2 && data.ext2.dagen && data.ext2.dagen.berekend) || [];
  const t0 = dayStart(pts[0].t), t1 = dayStart(pts[pts.length - 1].t) + DAY;
  return l.map((d) => ({ t: noteDayT(d), label: 'berekende meetdag' })).filter((x) => x.t >= t0 && x.t < t1).slice(-12);
}
const DD_WIJZ = { gat: 'Berekend', verbeterd: 'Verbeterd', uitgesloten: 'Uitgesloten' };
function ddDagen() {
  const D = demo ? data.demoDagen : dd.dagen, dagen = M.days.get(TOTAL) || [];
  const kop = '<section class="tile pad full" id="dd-dagen"><h3>' + esc(T('Meetdagen nakijken')) + '</h3>';
  if (!D) return kop + '<p class="sub">Zoek werkdagen zonder meting, of verbeter een dag die niet klopt. Oude waarden blijven bewaard en alles is terug te draaien.</p><div class="exp">' + ddBtn('dagen', 'Nakijken') + '</div>' + ddSt('dagen') + '</section>';
  const G = D.gaten || [], L = D.log || [], laatste = dagen.length ? noteIso(dagen[dagen.length - 1].t) : '';
  const gaten = G.map((g) => '<label class="tx dd-gat"><input type="checkbox" data-dd-gat="' + esc(g.dag) + '"' + (g.deel > 0 ? ' checked' : ' disabled') + '><span class="tx-m"><b>' + esc(ddFD(g.dag)) + '</b><span class="sub">' +
    esc(g.deel > 0 ? g.n + ' posities, ' + PCT0.format(g.deel) + ' met een slotkoers' : 'geen slotkoersen bekend') + '</span></span><span>' + esc(g.deel > 0 ? eur(g.totaal) : '–') + '</span></label>').join('');
  const log = L.slice(0, 12).map((x) => '<div class="tx"><span class="tag">' + esc(T(DD_WIJZ[x.soort])) + '</span><span class="tx-m"><b>' +
    esc(x.dagen.length > 2 ? x.dagen.length + ' dagen vanaf ' + ddFD(x.dagen[0]) : x.dagen.map(ddFD).join(' en ')) + '</b><span class="sub">' +
    esc((x.soort === 'verbeterd' ? (x.tk === TOTAL ? 'totaal' : x.tk) + ' van ' + eur(x.oud) + ' naar ' + eur(x.nieuw) + ' · ' : '') + fDT.format(new Date(x.at)) + (x.terug ? ' · teruggedraaid' : '')) + '</span></span>' +
    (x.terug ? '' : ddBtn('terug', 'Terugdraaien', ' data-t="' + esc(x.id) + '"')) + '</div>').join('');
  return kop + '<p class="sub">' + esc(G.length ? G.length + (G.length === 1 ? ' werkdag' : ' werkdagen') + ' zonder meting' + (D.meer ? ', en nog ' + D.meer + ' oudere' : '') + '. Een dag zonder slotkoersen was vaak een vrije dag van de beurs.' : 'Geen werkdagen zonder meting gevonden.') + '</p>' +
    (G.length ? '<div class="tx-list">' + gaten + '</div>' + (G.some((g) => g.deel > 0) ? '<div class="exp">' + ddBtn('vullen', 'Berekende dagen toevoegen') + '</div>' : '') : '') +
    '<h4 class="pie-h4">' + esc(T('Een dag verbeteren')) + '</h4><div class="exp dd-dag"><label class="small">' + esc(T('Dag')) + '<input type="date" data-dd-v="dag" max="' + laatste + '" value="' + laatste + '"></label>' +
    '<label class="small">' + esc(T('Wat')) + '<select data-dd-v="tk"><option value="' + TOTAL + '">' + esc(T('Totaal')) + '</option>' + M.companies.map((c) => '<option>' + esc(c.tk) + '</option>').join('') + '</select></label>' +
    '<label class="small">' + esc(T('Juiste waarde (€)')) + '<input type="number" min="0" step="0.01" data-dd-v="waarde"></label></div><p class="small muted" data-dd-was>' + esc(ddWas(laatste, TOTAL)) + '</p>' +
    '<div class="exp">' + ddBtn('verbeteren', 'Waarde verbeteren') + ddBtn('uitsluiten', 'Hele dag uitsluiten') + '</div>' + ddSt('dagen') +
    (log ? '<h4 class="pie-h4">' + esc(T('Wat er gewijzigd is')) + '</h4><div class="tx-list">' + log + '</div>' : '') + '</section>';
}
function ddWas(dag, tk) {
  const r = (M.days.get(tk) || []).find((x) => noteIso(x.t) === dag);
  return r ? 'Nu bewaard: ' + eur(r.close) + '. Na verbeteren krijgt de dag één waarde; hoog en laag vervallen.' : 'Op deze dag is niet gemeten.';
}
addTile('an-tx', 'dd-dagen', () => (sharedView ? '' : ddDagen()));

// ---------- Statuspagina: jaararchief, herstelproef, versie en foutpakket (ideeën 196, 198, 199, 200) ----------
const ddWorkerV = () => Number(data && data.ext2 && data.ext2.workerV) || 0;
const ddBijwerken = () => '<p class="sub">Open je kopie van de repository op GitHub en kies <b>Sync fork</b>; Cloudflare bouwt de nieuwe versie dan vanzelf. Tot die tijd kunnen nieuwe onderdelen leeg blijven.</p>';
function ddStatusRows(S) {
  if (demo) S = Object.assign({}, S, { r2Proef: data.demoProef });
  if (ddOwn() && !dd.jaren) { dd.jaren = []; workerCall('/api/jaararchief', { method: 'GET' }).then((r) => { dd.jaren = r.jaren; if (r.jaren.length && ui.detail === STATUS) renderDetail(false); }).catch(() => { /* oudere Worker */ }); }
  const P = S.r2Proef, J = demo ? data.demoJaren || [] : dd.jaren || [], v = ddWorkerV();
  const tegel = (h, html) => '<section class="tile pad"><h3>' + esc(T(h)) + '</h3>' + html + '</section>';
  const proef = tegel('Herstelproef', (P ? kvList([['Uitkomst', P.ok ? 'kopie is bruikbaar' : 'kopie is niet in orde', P.ok ? 'gain' : 'loss'], ['Nagekeken', fDT.format(new Date(P.at)) + ', kopie van ' + ddFD(P.kopie)],
    ['Gelezen', NI.format(sum(Object.values(P.tabellen || {}))) + ' regels']].concat((P.fouten || []).map((f) => ['Gevonden', f, 'loss']))) : '<p class="muted">' + (S.r2 ? 'Nog niet gedaan.' : 'Hiervoor is een R2-bucket met reservekopieën nodig (zie worker/README.md).') + '</p>') +
    '<p class="sub">Elke maand leest de Worker de nieuwste kopie helemaal en kijkt of elke regel terug in de database past. Er wordt niets teruggezet.</p>' + (S.r2 ? '<div class="exp">' + ddBtn('proef', 'Nu nakijken') + '</div>' : '') + ddSt('proef'));
  const jaar = tegel('Jaararchief', (J.length ? '<div class="exp">' + J.map((y) => ddBtn('jaar', 'Jaar ' + y, ' data-t="' + esc(y) + '"')).join('') + '</div>' : '<p class="muted">' + (S.r2 ? 'Nog geen archief; het eerste komt na de jaarwisseling.' : 'Hiervoor is een R2-bucket nodig (zie worker/README.md).') + '</p>') + ddSt('jaar') +
    '<p class="sub">Op 1 januari zet de Worker het afgelopen jaar vast: weken, dagen, posities, orders, dividend en rente. Latere wijzigingen passen dat bestand niet meer aan.</p>');
  const worker = tegel('Versie van je Worker', kvList([['Jouw Worker', v ? 'versie ' + v : 'van vóór de versienummers', v < DD_WORKER ? 'loss' : 'gain'], ['De site verwacht', 'versie ' + DD_WORKER]]) + (v < DD_WORKER ? ddBijwerken() : '<p class="sub">Je Worker is bij.</p>'));
  return [[proef, jaar], [worker, ddPakTegel()]];
}
// Melding op het overzicht, pas als het een uur zo is: na een update loopt de Worker altijd even achter de site aan
addTile('home', 'dd-worker', () => {
  if (!ddOwn()) return '';
  let sinds = 0;
  try {
    if (ddWorkerV() >= DD_WORKER) { localStorage.removeItem('tracker.workerOud'); return ''; }
    sinds = Number(localStorage.getItem('tracker.workerOud')) || 0;
    if (!sinds) localStorage.setItem('tracker.workerOud', String(Date.now()));
  } catch (e) { /* geen opslag: dan geen melding */ }
  return sinds && Date.now() - sinds > HOUR ? '<section class="tile pad"><h3>' + esc(T('Je Worker loopt achter')) + '</h3>' + ddBijwerken() + '</section>' : '';
});

// ---------- Anoniem foutpakket (idee 200) ----------
// Bouwt een nieuw bestand op in plaats van het echte schoon te vegen: alleen de vorm van je gegevens blijft (hoeveel
// posities, orders en metingen, en welke velden leeg, nul of negatief zijn). Elke naam en elk getal is verzonnen, en van
// orders en dividenden ook de datum. Bij het openen gaat een pakket er nog eens doorheen, zodat er nooit tekst uit komt.
function ddPakket(d) {
  const rnd = (a, b) => a + Math.random() * (b - a), r2 = (x) => Math.round(x * 100) / 100;
  const rijen = (k) => (d[k] && Array.isArray(d[k].rows) ? d[k].rows : []).filter(Array.isArray);
  const tijd = (s) => (/^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d)?)?$/.test(String(s).slice(0, 19)) ? String(s).slice(0, 19) : null);
  const ms = (s) => new Date(s).getTime(), iso = (t) => new Date(t).toISOString().slice(0, 19);
  // Leeg en nul blijven zoals ze zijn, en een min blijft een min: daar zitten fouten vaak in
  const als = (echt, nep) => (typeof echt !== 'number' ? null : echt === 0 ? 0 : echt < 0 ? -Math.abs(r2(nep)) : Math.abs(r2(nep)));
  const pos = (d.positions || []).filter((p) => p && p.ticker), reeksen = ['days', 'hours', 'intraday'];
  const echte = [...new Set(pos.map((p) => p.ticker).concat(reeksen.concat('orders').flatMap((k) => rijen(k).map((r) => r[1]))))].filter((t) => t && t !== TOTAL);
  const A = new Map(echte.map((t) => [t, Math.random()]).sort((x, y) => x[1] - y[1])
    .map(([t], i) => [t, { tk: 'NEP' + (i + 1), naam: 'Bedrijf ' + (i + 1), b: rnd(80, 900), q: r2(rnd(1, 20)), p: rnd(60, 200), f: rnd(0, 6), van: Infinity, tot: 0 }]));
  // De eerste en laatste meting van een aandeel verraden wanneer je kocht of verkocht: daar gaat een willekeurig stuk af
  let eerst = Infinity, laatst = 0;
  reeksen.forEach((k) => rijen(k).forEach((r) => {
    const t = ms(r[0]), a = A.get(r[1]);
    if (!(t > 0)) return;
    eerst = Math.min(eerst, t); laatst = Math.max(laatst, t);
    if (a) { a.van = Math.min(a.van, t); a.tot = Math.max(a.tot, t); }
  }));
  A.forEach((a) => { if (a.van > eerst + DAY) a.van += rnd(2, 25) * DAY; if (a.tot < laatst - DAY) a.tot -= rnd(2, 25) * DAY; });
  // Verzonnen waarde van een aandeel op een tijdstip; alle onderdelen gebruiken dezelfde, zodat ze onderling kloppen
  const w = (a, t) => r2(a.b * (1 + 0.15 * Math.sin(t / DAY / a.p + a.f) + 0.03 * Math.sin(t / HOUR / 5 + a.f)));
  const nu = pos.map((p) => A.get(p.ticker)), totaal = (l, t) => r2(sum(l.map((a) => w(a, t))));
  const reeks = (k, maak) => {
    const ok = rijen(k).filter((r) => tijd(r[0]) && (r[1] === TOTAL || (A.has(r[1]) && ms(r[0]) >= A.get(r[1]).van && ms(r[0]) <= A.get(r[1]).tot)));
    return ok.map((r) => {
      const a = A.get(r[1]), v = (x) => (a ? w(a, x) : totaal(nu, x));
      return [tijd(r[0]), a ? a.tk : TOTAL].concat(maak(r, v, ms(r[0]), a));
    });
  };
  const ohlc = (stap) => (r, v, t) => {
    const o = v(t - stap), c = v(t), lo = r2(Math.min(o, c) * 0.99), hi = r2(Math.max(o, c) * 1.01);
    return [als(r[2], o), als(r[3], c), als(r[4], lo), als(r[5], hi), als(r[6], (o + c) / 2)].concat(stap === DAY ? [als(r[7], hi - lo), typeof r[8] !== 'number' ? null : (hi - lo) / Math.max(1, (o + c) / 2)] : []);
  };
  const datum = () => rnd(Math.min(eerst, Date.now() - 300 * DAY), Date.now() - DAY);
  const munt = (c) => (['EUR', 'USD', 'GBX'].includes(c) ? c : c == null ? null : 'USD');
  const kas = r2(rnd(20, 90)), T0 = laatst || Date.now();
  let vorige = null;
  const W = (d.weeks || []).filter((x) => x && tijd(x.date));
  const weeks = W.map((x, i) => {
    const inv = totaal(nu, ms(x.date)), acc = r2(inv + kas), dep = r2(acc * (0.75 + 0.2 * i / W.length)), res = r2(acc - dep), v = vorige;
    vorige = [acc, dep];
    return { date: tijd(x.date), accountValue: als(x.accountValue, acc), netDeposits: als(x.netDeposits, dep), cash: als(x.cash, kas), costBasis: als(x.costBasis, inv * 0.9), investmentsValue: als(x.investmentsValue, inv), unrealized: als(x.unrealized, inv * 0.1),
      totalResult: als(x.totalResult, res), totalResultPct: res / Math.max(1, dep), weekChange: v ? r2(acc - v[0]) : null, newDeposits: v ? r2(dep - v[1]) : null,
      weekResult: v ? r2(acc - v[0] - dep + v[1]) : null, weekResultPct: v ? (acc - v[0] - dep + v[1]) / Math.max(1, v[0]) : null, source: 'foutpakket' };
  });
  const orders = rijen('orders').map((r) => [datum(), r]).sort((x, y) => Number(x[0]) - Number(y[0])).map(([t, r]) => {
    const a = A.get(r[1]) || { tk: 'NEP0', naam: 'Bedrijf 0', b: 100, q: 1 }, q = rnd(0.1, 3), v = a.b / a.q;
    return [iso(t), a.tk, a.naam, r[3] === 'SELL' ? 'SELL' : 'BUY', als(r[4], q), als(r[5], v), munt(r[6]), als(r[7], 1.1), als(r[8], q * v), als(r[9], q * v * 0.1), als(r[10], 0.12), als(r[11], 0.05), 'TRADE'];
  });
  return {
    kind: 'investeringstracker-foutpakket', versie: VERSION, scherm: innerWidth + '×' + innerHeight,
    data: {
      ok: true, generated: iso(T0), currency: 'EUR', weeks, positionsDate: iso(T0), settings: {}, posExtra: {}, peil: [], etf: {}, research: {}, fin: {}, ext2: {}, market: null, features: { flags: {}, has: {} },
      events: { dividends: [], earnings: [], received: ((d.events && d.events.received) || []).map((x) => ({ ticker: (A.get(x && x.ticker) || { tk: 'NEP0' }).tk, date: iso(datum()).slice(0, 10), amount: als(x && x.amount, rnd(0.2, 9)), perShare: null, qty: null })) },
      positions: pos.map((p) => {
        const a = A.get(p.ticker), v = w(a, T0), g = als(p.unrealized, v * 0.12);
        return { ticker: a.tk, name: a.naam, value: als(p.value, v), unrealized: g, cost: als(p.cost, v - (g || 0)), resultPct: (g || 0) / (v - (g || 0)), quantity: als(p.quantity, a.q), price: als(p.price, v / a.q) };
      }),
      today: (d.today || []).filter((x) => x && (x.ticker === TOTAL || A.has(x.ticker))).map((x) => {
        const a = A.get(x.ticker), v = (t) => (a ? w(a, t) : totaal(nu, t)), c = v(T0), o = v(T0 - 6 * HOUR);
        return { ticker: a ? a.tk : TOTAL, name: a ? a.naam : TOTAL, current: c, open: o, low: Math.min(c, o), high: Math.max(c, o), avg: r2((c + o) / 2), change: r2(c - o), changePct: (c - o) / Math.max(1, o) };
      }),
      cashNow: d.cashNow ? { cash: als(d.cashNow.cash, kas), at: iso(T0) } : null,
      orders: { columns: ['time', 'ticker', 'name', 'side', 'qty', 'price', 'currency', 'fxRate', 'net', 'realised', 'feeFx', 'feeOther', 'kind'], rows: orders },
      intraday: { columns: ['time', 'ticker', 'value', 'qty'], rows: reeks('intraday', (r, v, t, a) => [als(r[2], v(t)), a ? als(r[3], a.q) : null]) },
      hours: { columns: ['hour', 'ticker', 'open', 'close', 'low', 'high', 'avg'], rows: reeks('hours', ohlc(HOUR)) },
      days: { columns: ['date', 'ticker', 'open', 'close', 'low', 'high', 'avg', 'range', 'rangePct'], rows: reeks('days', ohlc(DAY)) },
    },
  };
}
// Het begin van elk onderdeel, om te bekijken vóór het opslaan
function ddPakKijk(p) {
  const kort = Object.assign({}, p.data, { weeks: p.data.weeks.slice(0, 2) });
  ['orders', 'intraday', 'hours', 'days'].forEach((k) => { const R = p.data[k].rows; kort[k] = { columns: R.length ? p.data[k].columns.join(', ') : '', rows: R.slice(0, 4).map((r) => r.join(', ')), nog: Math.max(0, R.length - 4) }; });
  return JSON.stringify(Object.assign({}, p, { data: kort }), null, 1);
}
function ddPakTegel() {
  const p = dd.pak, d = p && p.data;
  return '<section class="tile pad"><h3>' + esc(T('Anoniem foutpakket')) + '</h3><p class="sub">Ziet iets er bij jou vreemd uit? Maak een bestand met dezelfde vorm als je gegevens, maar met verzonnen namen en bedragen. Je browser maakt het; je bekijkt het eerst en beslist zelf of je het aan iemand geeft.</p>' +
    (p ? kvList([['Posities', NI.format(d.positions.length) + ', met verzonnen namen en bedragen'], ['Orders en dividenden', NI.format(d.orders.rows.length + d.events.received.length) + ', met verzonnen datums en bedragen'],
      ['Metingen', NI.format(d.days.rows.length + d.hours.rows.length + d.intraday.rows.length) + ' regels en ' + d.weeks.length + ' weken, met verzonnen waarden'],
      ['Wel echt', 'op welke dagen is gemeten, welke velden leeg of negatief zijn, munten, versie en schermgrootte'], ['Zit er niet in', 'tickers, namen, notities, instellingen, sleutels en nieuws']]) +
      '<details class="advanced"><summary>' + esc(T('Bekijk het bestand')) + '</summary><pre class="dd-pre" tabindex="0">' + esc(ddPakKijk(p)) + '</pre></details>' : '') +
    '<div class="exp">' + ddBtn('pak', p ? 'Opnieuw maken' : 'Maken en bekijken') + (p ? ddBtn('pakweg', 'Opslaan') : '') +
    (demo ? '<label class="btn ghost">' + esc(T('Foutpakket openen')) + '<input type="file" accept=".json,application/json" data-dd-open hidden></label>' : '') + '</div>' + ddSt('pak') +
    (demo ? '' : '<p class="sub">Openen kan in de voorbeeldweergave (?demo), op deze statuspagina.</p>') + '</section>';
}

// ---------- Knoppen ----------
const ddVeld = (b, sel) => /** @type {any} */ (b.closest('section, .set-sub').querySelector(sel));
async function ddDagPost(body, klaar) {
  dd.dagen = await workerCall('/api/dagen', { method: 'POST', body: JSON.stringify(body) });
  dd.msg.dagen = klaar; refresh('analyse'); load();
}
async function ddWijzig(b, actie) {
  const dag = ddVeld(b, '[data-dd-v="dag"]').value, waarde = Number(ddVeld(b, '[data-dd-v="waarde"]').value), fout = actie === 'uitsluiten';
  if (!fout && !(waarde > 0)) throw new Error('vul een bedrag boven nul in');
  if (!confirm((fout ? 'De hele dag ' + ddFD(dag) + ' uitsluiten?' : 'De waarde van ' + ddFD(dag) + ' verbeteren?') + ' De oude waarden blijven bewaard.')) return;
  await ddDagPost({ actie, dag, tk: ddVeld(b, '[data-dd-v="tk"]').value, waarde }, fout ? 'De dag telt niet meer mee.' : 'Verbeterd.');
}
async function ddDeelPost(body, klaar) {
  dd.links = (await workerCall('/api/deel', { method: 'POST', body: JSON.stringify(body) })).links;
  dd.msg.deel = klaar; ddDeel();
  if (ui.detail) renderDetail(false);
}
// Per knop: het statusveld, de handeling en of hij ook zonder eigen Worker werkt
const DD_DOE = /** @type {{ [k: string]: [string, (b: any) => any, boolean?] }} */ ({
  deel: ['deel', (b) => {
    const [soort, id] = b.dataset.s ? [b.dataset.s, b.dataset.i] : ddVeld(b, '[data-dd-wat]').value.split('|');
    return ddDeelPost({ soort, id, result: ddVeld(b, '[data-dd-res]').checked, days: b.dataset.d }, 'Link gemaakt; hij werkt 30 dagen.');
  }],
  kopie: ['deel', async (b) => { await navigator.clipboard.writeText(shareLink(b.dataset.t)); ddSay('deel', 'Link gekopieerd.', 'gain'); }],
  weg: ['deel', (b) => ddDeelPost({ weg: b.dataset.t }, 'Ingetrokken; de link werkt niet meer.')],
  csv: ['csv', async (b) => { await workerCall('/api/t212-csv', { method: 'POST', body: JSON.stringify({ jaar: Number(ddVeld(b, '[data-dd-jaar]').value) || null }) }); await ddCsvKijk(); }],
  dagen: ['dagen', async () => { dd.dagen = await workerCall('/api/dagen', { method: 'GET' }); refresh('analyse'); }],
  vullen: ['dagen', () => ddDagPost({ actie: 'vullen', dagen: $$('#dd-dagen [data-dd-gat]:checked').map((x) => /** @type {any} */ (x).dataset.ddGat) }, 'Toegevoegd en gemarkeerd als berekend.')],
  terug: ['dagen', (b) => ddDagPost({ actie: 'terug', id: b.dataset.t }, 'Teruggedraaid; de oude waarden staan er weer.')],
  verbeteren: ['dagen', (b) => ddWijzig(b, 'verbeteren')],
  uitsluiten: ['dagen', (b) => ddWijzig(b, 'uitsluiten')],
  proef: ['proef', async () => { const r = (await workerCall('/api/herstelproef', { method: 'POST', body: '{}' })).proef; if (!r) throw new Error('er is nog geen reservekopie in R2'); statusCache.r2Proef = r; renderDetail(false); }],
  jaar: ['jaar', async (b) => {
    const a = (await workerCall('/api/jaararchief?jaar=' + b.dataset.t, { method: 'GET' })).archief, s = a.samenvatting;
    ddSave('investeringstracker-jaar-' + a.jaar + '.json', JSON.stringify(a, null, 1), 'application/json');
    ddSay('jaar', 'Opgeslagen.' + (isNum(s.eind) ? ' ' + a.jaar + ': van ' + eur(s.begin) + ' naar ' + eur(s.eind) + ', inleg ' + eur(s.inleg) + ', resultaat ' + seur(s.resultaat) + '.' : ''), 'gain');
  }],
  pp: ['export', () => ddSave('portfolio-performance-transacties.csv', ddPortfolioPerf(M.tx.trades, data.posExtra || {})), true],
  ppgeld: ['export', () => ddSave('portfolio-performance-geld.csv', ddPortfolioGeld(M.deposits || [], M.ev.received, (data.ext2 && data.ext2.interest) || [], data.posExtra || {})), true],
  gf: ['export', () => {
    const g = ddGhostfolio(M.tx.trades, data.posExtra || {});
    ddSave('ghostfolio.json', JSON.stringify(g.json, null, 1), 'application/json');
    ddSay('export', g.json.activities.length + ' transacties opgeslagen.' + (g.mist.length ? ' Overgeslagen, omdat het beurssymbool niet zeker is: ' + g.mist.join(', ') + '.' : ''));
  }, true],
  md: ['export', () => {
    const f = ddMarkdown();
    if (!f.length) { ddSay('export', 'Je hebt nog geen notities.'); return; }
    ddSave('investeringstracker-dagboek.zip', zipStore(f), 'application/zip');
    ddSay('export', f.length + (f.length === 1 ? ' bestand' : ' bestanden') + ' in één zip opgeslagen.', 'gain');
  }, true],
  pak: ['pak', () => { dd.pak = ddPakket(data); renderDetail(false); }, true],
  pakweg: ['pak', () => ddSave('foutpakket.json', JSON.stringify(dd.pak), 'application/json'), true],
});
document.addEventListener('click', async (e) => {
  const t = /** @type {any} */ (e.target), b = t.closest && t.closest('[data-dd]');
  if (!b) return;
  const [st, doe, lokaal] = DD_DOE[b.dataset.dd];
  if (!lokaal && !ddOwn()) { ddSay(st, demo ? 'In de voorbeeldweergave verandert er niets; dit werkt met je eigen tracker.' : 'Dit werkt met je eigen Cloudflare Worker.'); return; }
  b.disabled = true;
  try { await doe(b); } catch (err) { ddSay(st, foutTekst('Dat lukte niet', err), 'loss'); } finally { b.disabled = false; }
});
document.addEventListener('change', async (e) => {
  const el = /** @type {any} */ (e.target);
  if (!el.matches) return;
  if (el.matches('#dd-dagen [data-dd-v="dag"], #dd-dagen [data-dd-v="tk"]')) {
    ddVeld(el, '[data-dd-was]').textContent = ddWas(ddVeld(el, '[data-dd-v="dag"]').value, ddVeld(el, '[data-dd-v="tk"]').value);
  } else if (demo && el.matches('[data-dd-open]') && el.files[0]) {
    try {
      const p = JSON.parse(await el.files[0].text());
      if (!p || p.kind !== 'investeringstracker-foutpakket' || !p.data) throw new Error('dit is geen foutpakket');
      data = Object.assign(data, ddPakket(p.data).data);
      dd.msg.pak = 'Geopend. De hele voorbeeldweergave gebruikt nu dit pakket; vernieuw de pagina om terug te gaan.';
      render();
    } catch (err) { ddSay('pak', foutTekst('Het foutpakket kon niet worden geopend', err), 'loss'); }
    el.value = '';
  }
});

Object.assign(EN, {
  'Eén onderdeel delen': 'Share one item', 'Wat wil je delen': 'What to share', 'Link maken': 'Create link', 'Intrekken': 'Revoke', 'Dit bedrijf delen': 'Share this company', 'Bedrijf': 'Company', 'Doel': 'Goal',
  'Alleen welke bedrijven ik heb': 'Only which companies I own', 'Bedrijven die jullie allebei hebben': 'Companies you both own', 'Bedrijven in deze portefeuille': 'Companies in this portfolio', 'Verdeling van deze pie': 'Weights in this pie', 'Resultaat': 'Result',
  'Naar andere programma’s': 'To other programs', 'Portfolio Performance: transacties': 'Portfolio Performance: transactions', 'Portfolio Performance: geld': 'Portfolio Performance: cash', 'Dagboek als Markdown': 'Journal as Markdown',
  'Geschiedenis ophalen bij Trading 212': 'Fetch history from Trading 212', 'Ophalen': 'Fetch', 'Meetdagen nakijken': 'Check measured days', 'Nakijken': 'Check', 'Berekende dagen toevoegen': 'Add calculated days', 'Een dag verbeteren': 'Correct a day',
  'Juiste waarde (€)': 'Correct value (€)', 'Waarde verbeteren': 'Correct value', 'Hele dag uitsluiten': 'Exclude whole day', 'Wat er gewijzigd is': 'What was changed', 'Terugdraaien': 'Undo', 'Berekend': 'Calculated', 'Verbeterd': 'Corrected', 'Uitgesloten': 'Excluded',
  'Herstelproef': 'Restore test', 'Nu nakijken': 'Check now', 'Jaararchief': 'Year archive', 'Versie van je Worker': 'Version of your Worker', 'Je Worker loopt achter': 'Your Worker is out of date', 'Anoniem foutpakket': 'Anonymous error package',
  'Maken en bekijken': 'Create and view', 'Opnieuw maken': 'Create again', 'Foutpakket openen': 'Open error package', 'Bekijk het bestand': 'View the file',
});
