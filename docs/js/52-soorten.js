/* Investeringstracker – soorten beleggingen, obligaties, fondsen en de afstand tot de index.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html).
 * Lui geladen bij Analyse, na 42-risico-fondsen.js (rfHead, rfTable, rfPaint). De indeling zelf (soortVan) staat in
 * 05-portefeuille.js, omdat ook andere pagina's hem gebruiken. */
'use strict';

// Het formulier van idee 226 (niet opgeslagen): het gekozen fonds, de gelezen tabel en de gekozen kolommen
const stS = /** @type {{ tk: string, tabel: any, kol: any }} */ ({ tk: '', tabel: null, kol: null });
// De voorbeeldweergave heeft zelf geen fondsen
const stLijst = () => M.companies.concat(data.demoSoorten || []);
const stCo = (c) => '<td class="co"><b>' + esc(c.tk) + '</b><span class="nm">' + esc(c.name) + '</span></td>';
const stKnop = (act, label, tk, cls) => '<button type="button" class="' + (cls || 'linklike') + '" data-st="' + act + '"' + (tk ? ' data-t="' + esc(tk) + '" aria-label="' + esc(T(label) + ': ' + tk) + '"' : '') + '>' + esc(T(label)) + '</button>';

// ---------- 218. Verdeling per soort ----------
function stSoortTile() {
  const L = stLijst(), eigen = userPrefs().soorten || {};
  if (!L.length) return '';
  const keus = (l, at) => '<select ' + at + '>' + l.map(([k, n]) => '<option value="' + esc(k) + '">' + esc(n) + '</option>').join('') + '</select>';
  return rfHead('Verdeling per soort') + soortRing(L, 0) +
    (sharedView ? '' : '<details class="rf-form"><summary>' + esc(T('Een soort aanpassen')) + '</summary><div class="plan-inputs"><label>' + esc(T('Positie')) + keus(L.slice().sort((a, b) => Number(isFundC(b)) - Number(isFundC(a)) || b.value - a.value).map((c) => [c.tk, c.tk + ' (' + SOORTEN[soortVan(c)] + ')']), 'data-st-in="tk"') + '</label>' +
    '<label>' + esc(T('Soort')) + keus([['', T('Vanzelf, uit de naam')]].concat(Object.entries(SOORTEN)), 'data-st-in="soort"') + '</label>' + stKnop('soort', 'Bewaren', '', 'btn primary') + '</div>' +
    (Object.keys(eigen).length ? '<p class="small muted">' + esc('Door jou gekozen: ' + Object.entries(eigen).map(([tk, k]) => tk + ' (' + SOORTEN[k] + ')').join(', ')) + '</p>' : '') + '</details>') +
    rfSub((data.demoSoorten ? 'De fondsen hier zijn voorbeelden. ' : '') + 'De soort komt uit de naam van het fonds. De tegels over sectoren, risico, spreiding en doorkijk gebruiken dezelfde indeling.') + '</section>';
}

// ---------- 224. Obligaties uitgelegd ----------
// Looptijd (duration) uit een naam als "1-3yr", "20+yr" of "20yr Target Duration", of null als de naam er niets over zegt.
// Voor een lening met 4% rente per jaar die over n jaar afloopt is de duration (1 − 1,04^−n) ÷ 0,04.
function stDuur(naam, nu) {
  const d = (n) => (1 - Math.pow(1.04, -Math.max(0, n))) / 0.04, zoek = (re) => re.exec(naam);
  let m;
  if (zoek(/floating rate/i)) return 0;   // de rente van deze leningen beweegt mee met de markt
  if ((m = zoek(/(\d+)\s*y\w*\s+target duration/i))) return Number(m[1]);
  if ((m = zoek(/ibonds.*?(20\d\d)/i))) return d(Number(m[1]) + 0.95 - nu);
  if ((m = zoek(/(\d+)\s*[-–]\s*(\d+)\s*(m|y)/i))) return d((Number(m[1]) + Number(m[2])) / 2 / (m[3].toLowerCase() === 'm' ? 12 : 1));
  if ((m = zoek(/(\d+)\+\s*y/i))) return d(Number(m[1]) + 5);
  return null;
}
function stRente() {
  const P = userPrefs().obl || {}, nu = new Date().getFullYear() + new Date().getMonth() / 12;
  return stLijst().filter((c) => soortVan(c) === 'obligaties').sort((a, b) => b.value - a.value).map((c) => {
    const [duur, rente] = P[c.tk] || [], schat = stDuur(c.name, nu);
    return { c, duur, rente, schat, d: isNum(duur) ? duur : schat };
  });
}
function stRenteTile() {
  const R = stRente(), ken = R.filter((x) => isNum(x.d)), zonder = R.length - ken.length;
  if (!R.length) return rfLeeg('Obligaties uitgelegd', 'Je hebt geen obligatiefondsen. Staat er een bij een andere soort, dan verander je dat bij Verdeling per soort.');
  const daling = sum(ken.map((x) => x.c.value * x.d / 100)), jaar = sum(R.map((x) => (isNum(x.rente) ? x.c.value * x.rente / 100 : 0)));
  const veld = (x, k, v, label) => '<input type="number" min="0" max="50" step="0.1" data-st-obl="' + k + '" data-t="' + esc(x.c.tk) + '" value="' + (isNum(v) ? v : '') + '" aria-label="' + esc(label + ' van ' + x.c.tk) + '">';
  return rfHead('Obligaties uitgelegd', 'full') + '<p class="small">Een obligatiefonds bestaat uit leningen met een vaste rente. Stijgt de rente in de markt, dan zijn die oude leningen minder waard en daalt de koers. Hoe langer de ' + trm('looptijd (duration)', 'duration') + ', hoe groter de klap.</p>' +
    (ken.length ? '<p style="margin-top:8px"><b>' + esc('Stijgt de rente 1 procentpunt, dan zakken je obligatiefondsen samen ongeveer ' + eur(daling) + '.') + '</b>' + esc(' Dat is bijvoorbeeld van 3% naar 4%. Daalt de rente zoveel, dan stijgen ze ongeveer even hard.' +
      (zonder ? ' Van ' + zonder + (zonder === 1 ? ' fonds' : ' fondsen') + ' is de looptijd niet bekend; die ' + (zonder === 1 ? 'telt' : 'tellen') + ' niet mee.' : '')) + '</p>' : '') +
    rfTable(['Fonds', 'Looptijd', 'Rente %', 'Bij +1% rente'], R.map((x) => '<tr>' + stCo(x.c) +
      '<td class="num">' + veld(x, 'duur', x.duur, 'Looptijd') + (!isNum(x.duur) && isNum(x.schat) ? '<span class="sub">' + esc('geschat ' + N1.format(x.schat)) + '</span>' : '') + '</td>' +
      '<td class="num">' + veld(x, 'rente', x.rente, 'Effectieve rente') + '</td>' +
      '<td class="num">' + (isNum(x.d) ? esc(spct1(-x.d / 100)) + '<span class="sub">' + esc(seur(-x.c.value * x.d / 100)) + '</span>' : '–') + '</td></tr>')) +
    (sharedView ? '' : '<div class="plan-actions" style="margin-top:12px">' + stKnop('obl', 'Bewaren', '', 'btn primary') + '</div>') +
    (jaar > 0 ? '<p class="small" style="margin-top:8px">' + esc('Met de ingevulde rente leveren deze fondsen ongeveer ' + eur(jaar) + ' per jaar op, zolang de rente gelijk blijft.') + '</p>' : '') +
    rfSub('De looptijd is in jaren. Looptijd en rente staan op het factsheet van het fonds, vaak als "effective duration" en "yield to maturity". Een schatting komt uit de jaren in de naam en kan een jaar of meer afwijken. High yield en leningen van opkomende landen dalen ook als beleggers bang zijn dat er niet wordt terugbetaald; dat zit hier niet in. Een rekenvoorbeeld, geen advies.') + '</section>';
}

// ---------- 226. Samenstelling van elk fonds ----------
const ST_KOL = { n: 'Bedrijf', t: 'Ticker', w: 'Gewicht', s: 'Sector', l: 'Land' };
const stGetal = (x) => parseNum(String(x == null ? '' : x).replace(/%/g, ''));
// Een CSV-bestand of een geplakte tabel (tabs, uit Excel of een webpagina) als rijen, met een voorstel voor de kolommen
function stTabel(tekst) {
  const regels = String(tekst || '').split(/\r?\n/).filter((l) => l.trim()).slice(0, 12000);
  const tel = (ch) => regels.slice(0, 60).reduce((n, l) => n + l.split(ch).length - 1, 0);
  const sep = tel('\t') >= Math.min(regels.length, 60) / 2 ? '\t' : tel(';') > tel(',') ? ';' : ',';
  const rijen = regels.map((l) => parseCsvLine(l, sep));
  const W = /weight|gewicht|weging|% of|^%$/i, N = /name|naam|holding|security|bedrijf|issuer|company|omschrijving|description|instrument/i;
  // Boven de lijst staat bij veel aanbieders eerst de naam van het fonds en een datum
  const h = rijen.findIndex((r) => r.some((x) => W.test(x)) && r.some((x) => N.test(x) || /ticker|symbo/i.test(x)));
  const kop = h >= 0 ? rijen[h] : null, lijst = rijen.slice(h + 1).filter((r) => r.length > 1);
  const kol = { n: -1, t: -1, w: -1, s: -1, l: -1 };
  if (kop) {
    const vind = (re, niet) => kop.findIndex((x, i) => re.test(x) && !Object.values(kol).includes(i) && !(niet && niet.test(x)));
    kol.w = vind(W); kol.t = vind(/ticker|symbo/i); kol.s = vind(/sector|industr|bedrijfstak/i); kol.l = vind(/country|land|location|locatie/i);
    kol.n = vind(N, /type|id$|isin|cusip|sedol/i);
  } else {
    const proef = lijst.slice(0, 5), elk = (f) => (proef[0] || []).findIndex((_, i) => proef.every((r) => f(String(r[i] || ''))));
    kol.w = elk((x) => /\d/.test(x) && /^[\d.,\s%]+$/.test(x) && Number(stGetal(x)) <= 100);
    kol.t = elk((x) => /^[A-Z0-9./]{1,6}( [A-Z]{2})?$/.test(x) && /[A-Z]/.test(x));
    kol.n = (proef[0] || []).findIndex((x, i) => i !== kol.t && /[a-z]{2}/i.test(x));
  }
  return { kop, lijst, kol, breed: Math.max(0, ...lijst.slice(0, 50).map((r) => r.length)) };
}
// Bekende bedrijven, om een lijst zonder (Amerikaanse) tickers toch te kunnen koppelen
function stBekend() {
  const naam = new Map(), tk = new Map(), zet = (t, n) => { const k = normName(n); if (!k || tk.has(normTk(t))) return; tk.set(normTk(t), k); if (!naam.has(k)) naam.set(k, t); };
  M.companies.filter((c) => !isFundC(c)).forEach((c) => zet(c.tk, c.name));
  Object.values(data.etf || {}).filter((E) => !E.eigen).forEach((E) => E.rows.forEach((r) => zet(r[0], r[1])));
  return { naam, tk };
}
// Dezelfde ticker kan op een andere beurs een ander bedrijf zijn (BA is Boeing, maar in Londen BAE Systems): dan telt de naam
function stTicker(t, n, B) {
  const k = normName(n), woord = (x) => x.split(' ').filter((y) => y.length > 2);
  if (k && B.naam.has(k)) return B.naam.get(k);
  const s = String(t || '').trim().toUpperCase().replace(/ (EQUITY|[A-Z]{2}( EQUITY)?)$/, '').replace('/', '.'), b = B.tk.get(normTk(s));
  if (!/[A-Z0-9]/.test(s) || (b && k && woord(b).length && !woord(b).some((x) => woord(k).includes(x)))) return String(n || '').trim().slice(0, 40);
  return s;
}
let stLanden = null;
function stLand(x) {
  const s = String(x || '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(s)) return s === 'UK' ? 'GB' : s;
  if (!stLanden) {
    stLanden = new Map([['USA', 'US'], ['UNITED STATES OF AMERICA', 'US'], ['HONG KONG', 'HK'], ['KOREA', 'KR'], ['KOREA (SOUTH)', 'KR'], ['REPUBLIC OF KOREA', 'KR'], ['GREAT BRITAIN', 'GB'], ['THE NETHERLANDS', 'NL'], ['TURKEY', 'TR'], ['CZECH REPUBLIC', 'CZ']]);
    ['en', 'nl'].forEach((taal) => { const dn = new Intl.DisplayNames([taal], { type: 'region' });
      for (let i = 0; i < 676; i++) { const c = String.fromCharCode(65 + Math.floor(i / 26), 65 + i % 26), n = dn.of(c); if (n && n !== c) stLanden.set(n.toUpperCase(), c); } });
  }
  return stLanden.get(s) || '';
}
// De rijen zoals ze bewaard worden: [ticker, naam, sector, gewicht in %, land]
function stRijen(X, kol) {
  const B = stBekend(), soort = X.kop ? X.kop.findIndex((x) => /asset class/i.test(x)) : -1, cel = (r, k) => (kol[k] >= 0 ? String(r[kol[k]] || '').trim() : '');
  const rows = []; let over = 0;
  X.lijst.forEach((r) => {
    const n = cel(r, 'n'), t = cel(r, 't'), w = stGetal(cel(r, 'w'));
    if (!(n || t) || !isNum(w) || w <= 0 || /\b(cash|futures?)\b|^total/i.test(n || t) || (soort >= 0 && r[soort] && !/equity|aandel|stock/i.test(r[soort]))) { over++; return; }
    rows.push([stTicker(t, n, B), n || t, cel(r, 's'), w, stLand(cel(r, 'l'))]);
  });
  let som = sum(rows.map((r) => r[3]));
  // Sommige aanbieders schrijven 0,05 voor 5%
  if (som > 0 && som <= 1.5) { rows.forEach((r) => { r[3] *= 100; }); som *= 100; }
  rows.sort((a, b) => b[3] - a[3]);
  return { rows, over, som };
}
const stFout = (R) => (!R.rows.length ? 'Geen bedrijven met een gewicht gevonden. Kies hierboven de juiste kolommen.' : R.som > 110 ? 'De gewichten tellen op tot ' + NI.format(R.som) + '%. Kies de kolom met het gewicht in procenten.' : '');
function stVoorbeeld() {
  const X = stS.tabel, R = stRijen(X, stS.kol), fout = stFout(R), opts = Array.from({ length: X.breed }, (_, i) => (X.kop && X.kop[i]) || T('Kolom') + ' ' + (i + 1) + (X.lijst[0] && X.lijst[0][i] ? ' (' + X.lijst[0][i].slice(0, 20) + ')' : ''));
  return '<div class="dd-csv" role="group" aria-label="' + esc(T('Voorbeeld van de lijst')) + '"><div class="plan-inputs">' + Object.entries(ST_KOL).map(([k, l]) => '<label>' + esc(T(l)) + '<select data-st-kol="' + k + '"><option value="-1">' + esc(T('geen')) + '</option>' +
    opts.map((o, i) => '<option value="' + i + '"' + (stS.kol[k] === i ? ' selected' : '') + '>' + esc(o) + '</option>').join('') + '</select></label>').join('') + '</div>' +
    (fout ? '<p class="small loss" role="status">' + esc(fout) + '</p>' : '<p class="small" role="status">' + esc(NI.format(R.rows.length) + ' bedrijven, samen ' + N1.format(R.som) + '% van het fonds.' + (R.som < 90 ? ' De lijst is niet compleet; de rest blijft onbekend.' : '') + (R.over ? ' Overgeslagen regels zonder bedrijf of gewicht: ' + R.over + '.' : '')) + '</p>' +
      rfTable(['Bedrijf', 'Gewicht', 'Sector', 'Land'], R.rows.slice(0, 8).map((r) => '<tr>' + stCo({ tk: r[0], name: r[1] === r[0] ? '' : r[1] }) + '<td class="num">' + esc(N2.format(r[3]) + '%') + '</td><td class="num">' + esc(r[2] || '–') + '</td><td class="num">' + esc(r[4] ? rfLandNaam(r[4]) : '–') + '</td></tr>'))) +
    '<div class="plan-actions">' + (fout ? '' : stKnop('opslaan', 'Opslaan', '', 'btn primary')) + stKnop('open', 'Andere lijst', stS.tk, 'btn ghost') + stKnop('dicht', 'Annuleren', '', 'btn ghost') + '</div></div>';
}
function stFondsTile() {
  if (sharedView) return '';
  const etf = data.etf || {}, F = stLijst().filter((c) => soortVan(c) === 'fonds').sort((a, b) => b.value - a.value);
  const los = Object.keys(etf).filter((k) => etf[k].eigen && !F.some((c) => 'EIG_' + c.tk === k)).map((k) => ({ tk: k.slice(4), name: etf[k].fund, value: 0 }));
  if (!F.length && !los.length) return rfLeeg('Samenstelling van je fondsen', 'Je hebt geen aandelenfondsen.');
  const bekend = F.filter((c) => etf[etfKeyOf(c)]), tot = sum(F.map((c) => c.value));
  return rfHead('Samenstelling van je fondsen', 'full') + '<p class="small">' + esc('Van ' + bekend.length + ' van je ' + F.length + ' aandelenfondsen is bekend welke bedrijven erin zitten' + (tot ? ' (' + P1.format(sum(bekend.map((c) => c.value)) / tot) + ' van het geld erin)' : '') + '. De doorkijk, de overlap en de wereldkaart gebruiken dat. Download de lijst met "holdings" bij de aanbieder van het fonds, of kopieer de tabel uit Excel.') + '</p>' +
    rfTable(['Fonds', 'Samenstelling'], F.concat(los).map((c) => {
      const E = etf[etfKeyOf(c)] || etf['EIG_' + c.tk], eigen = E && E.eigen;
      return '<tr>' + stCo(c) + '<td class="num rf-wrap">' + esc(!E ? 'nog niet bekend' : NI.format(E.count) + ' bedrijven, ' + (eigen ? 'ingelezen op ' + fD.format(noteDayT(E.asOf)) : 'lijst van de ' + E.label)) + '<br>' + stKnop('open', eigen ? 'Vervangen' : 'Inlezen', c.tk) + (eigen ? ' · ' + stKnop('weg', 'Weghalen', c.tk, 'linklike danger') : '') + '</td></tr>';
    })) +
    (!stS.tk ? '' : '<h4 class="rf-h4">' + esc(T('Lijst inlezen') + ': ' + stS.tk) + '</h4>' + (stS.tabel ? stVoorbeeld() :
      '<div class="plan-inputs"><label>' + esc(T('CSV-bestand')) + '<input type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" data-st-in="bestand"></label></div>' +
      '<label class="small st-plak">' + esc(T('Of plak de tabel hier')) + '<textarea rows="5" data-st-in="plak" placeholder="Name;Ticker;Weight (%);Sector;Country"></textarea></label>' +
      '<div class="plan-actions">' + stKnop('lees', 'Bekijken', '', 'btn primary') + stKnop('dicht', 'Annuleren', '', 'btn ghost') + '</div>')) +
    rfSub('Je browser leest het bestand en bewaart per fonds de 150 grootste bedrijven. Fondsen met obligaties, goud of grondstoffen staan hier niet: daar zitten geen aandelen van bedrijven in. Vervang een lijst een paar keer per jaar.') + '</section>';
}
function stLees(tekst) {
  const X = stTabel(tekst);
  if (!X.lijst.length) { toast('In deze lijst staat geen tabel met kolommen. Gebruik een CSV-bestand, of kopieer de cellen uit Excel.', 'err'); return; }
  stS.tabel = X; stS.kol = X.kol;
  rfPaint('st-fonds', '[data-st-kol="n"]');
}
async function stBewaar(body) {
  if (!demo && !isWorker()) { toast('Dit kan alleen met de Cloudflare Worker.', 'err'); return; }
  try {
    if (!demo) await workerCall('/api/fonds', { method: 'POST', body: JSON.stringify(body) });
  } catch (err) { toast(foutTekst('De lijst kon niet worden opgeslagen', err, 'Is je Worker al bijgewerkt? Open je kopie op GitHub en kies Sync fork.'), 'err'); return; }
  stS.tk = ''; stS.tabel = null;
  if (!demo) { toast(body.weg ? 'De lijst is weg.' : 'De lijst is opgeslagen.'); load(); return; }
  if (body.weg) delete data.etf['EIG_' + body.tk];
  else data.etf['EIG_' + body.tk] = { label: body.tk, fund: body.naam, eigen: true, asOf: today10(), count: body.count, rows: body.rows };
  stVerver();
}
// Een andere indeling of samenstelling verandert bijna elke tegel: de bewaarde tussenstanden vervallen
function stVerver() { M._ovl = null; M._risk = null; refresh('analyse'); }

// ---------- 227. Hoe anders ben je dan de index? ----------
// Active share: 1 min het deel dat je gemeen hebt, dus per bedrijf het kleinste van jouw gewicht en dat in de index
function stActief(list) {
  const idx = (data.etf || {}).SP500, tot = sum(list.map((c) => c.value));
  if (!idx || !tot) return null;
  const I = new Map(), J = new Map(), namen = new Map();
  const bij = (map, tk, w, n) => { const k = normTk(tk); map.set(k, (map.get(k) || 0) + w); if (!namen.has(k)) namen.set(k, n); };
  idx.rows.forEach((r) => bij(I, r[0], r[3] / 100, r[1]));
  const staart = Math.max(0, 1 - sum([...I.values()]));   // de kleinste bedrijven staan niet in de lijst
  let zelfde = 0, anders = 0, onbekend = 0;
  list.forEach((c) => {
    const w = c.value / tot, soort = soortVan(c), E = soort === 'fonds' && data.etf[etfKeyOf(c)];
    if (soort === 'aandeel') bij(J, c.tk, w, c.name);
    else if (soort !== 'fonds') anders += w;
    else if (!E) onbekend += w;
    else {
      E.rows.forEach((r) => bij(J, r[0], w * r[3] / 100, r[1]));
      const rest = w * Math.max(0, 1 - sum(E.rows.map((r) => r[3])) / 100);
      if (E === idx) zelfde += rest; else onbekend += rest;
    }
  });
  const gelijk = sum([...I].map(([k, w]) => Math.min(w, J.get(k) || 0))) + Math.min(zelfde, staart);
  const top = [...new Set([...I.keys(), ...J.keys()])].map((k) => ({ k, n: namen.get(k), jij: J.get(k) || 0, idx: I.get(k) || 0 })).sort((a, b) => Math.abs(b.jij - b.idx) - Math.abs(a.jij - a.idx));
  return { share: 1 - gelijk, laag: Math.max(0, 1 - gelijk - onbekend), gelijk, anders, onbekend, eigen: Math.max(0, 1 - gelijk - anders - onbekend), top };
}
function stIndexTile() {
  const kop = 'Hoe anders ben je dan de index?', A = stActief(stLijst());
  if (!A) return rfLeeg(kop, 'Hiervoor is de samenstelling van de S&P 500 nodig. Die haalt je Worker op bij iShares; lukt dat niet, dan voeg je hem toe op Plannen, onder "Werkelijke spreiding".');
  const pct = (v) => P1.format(v);
  return rfHead(kop) + '<p class="fx-head"><span class="v big">' + esc(pct(A.share)) + '</span> <span class="muted small">' + trm('active share', 'activeshare') + ' tegenover de S&amp;P 500</span></p>' +
    '<p class="small">' + esc(pct(A.share) + ' van je beleggingen wijkt af van de S&P 500. Bij 0% heb je precies de index, bij 100% heb je er niets mee gemeen. Wat via je fondsen loopt, telt mee.') + '</p>' +
    (A.onbekend > 0.005 ? '<p class="small" style="margin-top:8px"><b>' + esc('Van ' + pct(A.onbekend) + ' is niet bekend in welke bedrijven het zit.') + '</b> ' + esc('Dat deel telt hier als afwijkend. Zou het allemaal in de S&P 500 zitten, dan was de uitkomst ' + pct(A.laag) + '.') + '</p>' : '') +
    kvList([['Gelijk aan de index', pct(A.gelijk), ''], ['Andere bedrijven, of meer dan in de index', pct(A.eigen), ''], ['Obligaties, goud en andere soorten', pct(A.anders), ''], ['Samenstelling niet bekend', pct(A.onbekend), '']]) +
    '<h4 class="rf-h4">' + esc(T('Grootste verschillen')) + '</h4>' + rfTable(['Bedrijf', 'Jij', 'Index', 'Verschil'], A.top.slice(0, 8).map((x) => '<tr' + (M.byTk.has(x.k) ? ' class="rowlink" data-ticker="' + esc(x.k) + '"' : '') + '>' + stCo({ tk: x.k, name: x.n }) +
      '<td class="num">' + esc(pct(x.jij)) + '</td><td class="num">' + esc(pct(x.idx)) + '</td><td class="num">' + esc(spct1(x.jij - x.idx)) + '</td></tr>')) +
    rfSub('Anders dan de index is niet beter of slechter: het zegt alleen dat je rendement meer van dat van de S&P 500 kan afwijken. Van de index zijn de ' + (data.etf.SP500.rows.length) + ' grootste bedrijven bekend; de uitkomst kan daardoor iets te hoog zijn. Geen advies.') + '</section>';
}

// ---------- Knoppen en velden ----------
document.addEventListener('change', async (e) => {
  const el = /** @type {HTMLInputElement|null} */ (near(e, '[data-st-kol], [data-st-in="bestand"]'));
  if (!el) return;
  if (el.dataset.stKol) { stS.kol = Object.assign({}, stS.kol, { [el.dataset.stKol]: Number(el.value) }); rfPaint('st-fonds', '[data-st-kol="' + el.dataset.stKol + '"]'); return; }
  const f = el.files && el.files[0];
  if (!f) return;
  if (f.size > 5e6) { toast('Dit bestand is te groot (meer dan 5 MB).', 'err'); return; }
  stLees(await f.text());
});
document.addEventListener('click', async (e) => {
  const b = near(e, '[data-st]');
  if (!b) return;
  const host = b.closest('[data-tile]'), k = b.dataset.st, tk = b.dataset.t || '';
  const inp = (n) => { const el = /** @type {HTMLInputElement|null} */ (host && host.querySelector('[data-st-in="' + n + '"]')); return el ? el.value : ''; };
  const bewaar = async (patch) => { try { await savePrefsSafe(patch); toast('Opgeslagen.'); stVerver(); } catch (err) { toast(foutTekst('Opslaan is niet gelukt', err, 'Probeer het later opnieuw.'), 'err'); } };
  if (k === 'soort') {
    const S = Object.assign({}, userPrefs().soorten), keus = inp('soort');
    if (keus) S[inp('tk')] = keus; else delete S[inp('tk')];
    bewaar({ soorten: S });
  }
  if (k === 'obl') {
    const O = Object.assign({}, userPrefs().obl);
    host.querySelectorAll('[data-st-obl="duur"]').forEach((el) => {
      const t = /** @type {HTMLElement} */ (el).dataset.t, rij = el.closest('tr');
      const [d, r] = 'duur rente'.split(' ').map((n) => { const v = /** @type {HTMLInputElement} */ (rij.querySelector('[data-st-obl="' + n + '"]')).value; return v === '' ? null : Math.min(50, Math.max(0, Number(v))); });
      if (isNum(d) || isNum(r)) O[t] = [d, r]; else delete O[t];
    });
    bewaar({ obl: O });
  }
  if (k === 'open') { stS.tk = tk; stS.tabel = null; rfPaint('st-fonds', '[data-st-in="bestand"]'); }
  if (k === 'dicht') { stS.tk = ''; stS.tabel = null; rfPaint('st-fonds', '[data-st="open"]'); }
  if (k === 'lees') stLees(inp('plak'));
  if (k === 'weg' && confirm('De ingelezen lijst van ' + tk + ' weghalen?')) stBewaar({ tk, weg: true });
  if (k === 'opslaan') {
    const R = stRijen(stS.tabel, stS.kol), c = stLijst().find((x) => x.tk === stS.tk);
    if (!stFout(R)) stBewaar({ tk: stS.tk, naam: c ? c.name : stS.tk, count: R.rows.length, rows: R.rows.slice(0, 150) });
  }
});

addTile('an-exp', 'st-soort', stSoortTile);
addTile('an-exp', 'st-fonds', stFondsTile);
addTile('an-exp', 'st-index', stIndexTile);
addTile('an-exp', 'st-rente', stRenteTile);

Object.assign(GLOSS, {
  duration: ['Looptijd (duration)', 'Hoe lang het gemiddeld duurt voor je het geld van een lening terug hebt, in jaren. Bij een looptijd van 5 daalt de koers ongeveer 5% als de rente 1% stijgt.'],
  activeshare: ['Active share', 'Het deel van je beleggingen dat anders verdeeld is dan een index. 0% is precies de index, 100% is niets gemeen.'],
});
Object.assign(EN, {
  'Verdeling per soort': 'Breakdown by type', 'Een soort aanpassen': 'Change a type', 'Positie': 'Position', 'Soort': 'Type', 'Vanzelf, uit de naam': 'Automatic, from the name', 'Obligaties uitgelegd': 'Bonds explained',
  'Samenstelling van je fondsen': 'What is in your funds', 'Lijst inlezen': 'Read a list', 'CSV-bestand': 'CSV file', 'Of plak de tabel hier': 'Or paste the table here', 'Bekijken': 'Preview', 'Inlezen': 'Read in', 'Vervangen': 'Replace', 'Weghalen': 'Remove',
  'Andere lijst': 'Another list', 'Voorbeeld van de lijst': 'Preview of the list', 'Kolom': 'Column', 'Gewicht': 'Weight', 'Land': 'Country', 'geen': 'none', 'Hoe anders ben je dan de index?': 'How different are you from the index?', 'Grootste verschillen': 'Largest differences',
});
