/* Investeringstracker – extra bronnen op de bedrijfspagina: Wikipedia, openFDA, USAspending en de risico's uit twee 10-K's.
 * Opgehaald via de Worker (/api/bronnen) als je de pagina opent; bbVak en bbLaad staan in 27-volglijst.js.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

const bbUrl = (u) => (/^https:\/\//i.test(String(u || '')) ? String(u) : '#');
const bbLink = (u, t) => '<a href="' + esc(bbUrl(u)) + '" target="_blank" rel="noopener">' + esc(t) + '</a>';
const bbProf = (c) => (M.mk && M.mk.ok && M.mk.profOf(c.tk)) || {};
const bbSym = (c) => (M.mk && M.mk.ok ? M.mk.sym(c.tk) : c.tk);
const bbAan = (c) => bbKan() && !isFundC(c) && (demo || (FEAT().flags || {}).bedrijf !== false);
const bbDatum = (d) => (isNum(ymd(d)) ? fDM.format(ymd(d)) + ' ' + String(d).slice(0, 4) : '–');
const bbDag = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

// Eén tegel die zijn gegevens zelf ophaalt
function bbTegel(plek, deel, kop, wanneer, toon, voorbeeld, teken) {
  const key = (c) => deel + ':' + c.tk;
  addTile(plek, 'bb-' + deel, (c) => (bbAan(c) && wanneer(c) ? '<section class="tile pad' + (deel === 'opdrachten' ? ' full' : '') + '"><h3>' + esc(kop) + '</h3>' + bbVak(key(c), (d) => toon(d, c)) + '</section>' : ''),
    (el, c) => {
      bbLaad(key(c), { deel, sym: bbSym(c), naam: bbProf(c).name || c.name }, () => voorbeeld(c), (d) => toon(d, c), teken && ((d) => {
        const nu = document.querySelector('[data-bb="' + CSS.escape(key(c)) + '"]');
        if (nu) teken(nu, d, c);
      }));
    });
}

// ---------- Wat doet dit bedrijf? (idee 127) en aandacht op Wikipedia (idee 126) ----------
function bbWikiTekst(d) {
  if (d.geen || !d.tekst) return '<p class="muted small">Op Wikipedia is geen pagina gevonden die zeker bij dit bedrijf hoort.</p>';
  return '<p' + (d.taal === 'en' ? ' lang="en"' : '') + '>' + esc(d.tekst) + '</p>' +
    '<p class="sub">' + (d.taal === 'en' ? 'Er is geen Nederlandse pagina, daarom de Engelse. ' : '') + 'Begin van het artikel op ' + bbLink(d.url, 'Wikipedia') +
    ', door de schrijvers daar, onder ' + bbLink('https://creativecommons.org/licenses/by-sa/4.0/deed.nl', 'CC BY-SA 4.0') + '. Opmaak en voetnoten zijn weggelaten.</p>';
}
// Leescijfers en koers naast elkaar, allebei op 100 aan het begin
function bbAandacht(week, koers) {
  const v = week.map(([d, n]) => ({ t: ymd(d), v: n })).filter((p) => isNum(p.t));
  const eerste = v.find((p) => p.v > 0);
  if (v.length < 4 || !eerste) return null;
  const k = koers.filter((p) => p.t >= v[0].t - 3 * DAY);
  const laatste = v.slice(-4), vorige = v.slice(0, -4);
  const gem = mean(laatste.map((p) => p.v)), was = vorige.length ? mean(vorige.map((p) => p.v)) : null;
  return { v: v.map((p) => ({ t: p.t, v: p.v / eerste.v * 100 })), gem, verschil: was ? gem / was - 1 : null,
    k: k.length >= 4 && k[0].v > 0 ? k.map((p) => ({ t: p.t, v: p.v / k[0].v * 100 })) : [] };
}
const bbKoers = (c) => { const p = M.mk && M.mk.ok ? M.mk.prices(bbSym(c)) : []; return p.length >= 10 ? p : marketSeries(c.tk, '1y'); };
function bbWikiGrafiek(d, c) {
  const a = bbAandacht(d.week || [], bbKoers(c));
  if (!a) return '';
  return '<h3 style="margin-top:16px">Aandacht op Wikipedia</h3><p class="small">' + esc('De Engelse pagina werd de laatste vier weken gemiddeld ' + NI.format(a.gem) + ' keer per dag gelezen' +
      (isNum(a.verschil) ? ', ' + (Math.abs(a.verschil) < 0.03 ? 'ongeveer evenveel als' : P0f(Math.abs(a.verschil)) + (a.verschil > 0 ? ' meer dan' : ' minder dan')) + ' in de maanden ervoor' : '') + '.') + '</p>' +
    '<div class="chart bb-chart" role="img" aria-label="Leescijfers van Wikipedia' + (a.k.length ? ' naast de koers' : '') + '" style="height:150px"></div><div class="xlabels"></div>' +
    '<div class="legend chart-legend"><span><i style="background:' + C.accent + '"></i>Gelezen</span>' + (a.k.length ? '<span><i class="dash"></i>Koers</span>' : '') + '</div>' +
    '<p class="sub">Elke lijn begint op 100. Veel lezers zegt niets over de richting van de koers. Cijfers: Wikimedia (CC0).</p>';
}
function bbWikiTeken(el, d, c) {
  const host = el.querySelector('.bb-chart'), a = host && bbAandacht(d.week || [], bbKoers(c));
  if (!a) return;
  const sets = [{ pts: a.v, color: C.accent, width: 2.5, label: 'Gelezen', fmt: (v) => NI.format(v) }];
  if (a.k.length) sets.push(/** @type {any} */ ({ pts: a.k, color: C.ink2, width: 2, dash: true, label: 'Koers', fmt: (v) => NI.format(v) }));
  lineChart(host, sets, { top: 0.15, bottom: 0.08, zoom: false, xl: el.querySelector('.xlabels'), xcount: 3, xfmt: (t) => fDM.format(t), tfmt: (t) => fDM.format(t) });
}
bbTegel('bd-profiel', 'wiki', 'Wat doet dit bedrijf?', () => true, (d, c) => bbWikiTekst(d) + bbWikiGrafiek(d, c), (c) => ({
  tekst: 'Voorbeeld: ' + c.name + ' is een beursgenoteerd bedrijf. Met een eigen Worker staat hier het begin van het artikel op de Nederlandse Wikipedia.', taal: 'nl', url: 'https://nl.wikipedia.org/', enUrl: 'https://en.wikipedia.org/',
  week: Array.from({ length: 26 }, (_, i) => [bbDag(-7 * (26 - i)), Math.round(5200 + 900 * Math.sin(i / 2.3) + (i === 19 ? 4200 : 0))]),
}), bbWikiTeken);

// ---------- Medische bedrijven (idee 124) ----------
// ClinicalTrials.gov staat robots niet toe op zijn api (robots.txt): daarom een link die je zelf opent, geen opgehaalde gegevens.
const bbMedisch = (c) => bbProf(c).sector === 'Healthcare';
function bbFda(d, c) {
  const naam = String(bbProf(c).name || c.name).replace(/[,.]?\s+(inc|corp|corporation|company|co|plc|ltd|n\.?v|s\.?a|a\/s|ag)\.?$/i, '');
  const ok = d.ok.map((x) => '<tr><td>' + esc(bbDatum(x.d)) + '</td><th scope="row">' + bbLink(x.url, x.naam) + '</th><td>' + (x.nieuw ? 'Nieuw middel of nieuwe vorm' : 'Nieuwe toepassing of dosering') + '</td></tr>').join('');
  const terug = d.terug.map((x) => '<li><b>' + esc(bbDatum(x.d)) + '</b> ' + esc((x.klasse || '').replace('Class', 'klasse')) + ': <span lang="en">' + esc(x.wat + '. ' + x.reden) + '</span></li>').join('');
  return (ok ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">Goedgekeurd</th><th scope="col">Middel</th><th scope="col">Waarvoor</th></tr></thead><tbody>' + ok + '</tbody></table></div>' : '<p class="muted">Geen goedkeuringen van geneesmiddelen gevonden onder deze naam.</p>') +
    (terug ? '<h3 style="margin-top:16px">Teruggeroepen</h3><ul class="small">' + terug + '</ul>' : '') +
    '<p class="small">' + bbLink('https://clinicaltrials.gov/search?spons=' + encodeURIComponent(naam), 'Lopende studies op ClinicalTrials.gov') + '</p>' +
    '<p class="sub">Bron: ' + bbLink('https://open.fda.gov', 'openFDA') + ', niet door de FDA gecontroleerd en niet bedoeld voor medische keuzes. Dochterbedrijven met een andere naam kunnen ontbreken. Klasse I is de ernstigste.</p>';
}
bbTegel('bd-nieuws', 'fda', 'Besluiten van de FDA', bbMedisch, bbFda, () => ({
  ok: [{ d: bbDag(-40), naam: 'VOORBEELD A', nieuw: true, url: 'https://open.fda.gov' }, { d: bbDag(-130), naam: 'VOORBEELD B', nieuw: false, url: 'https://open.fda.gov' }],
  terug: [{ d: bbDag(-75), klasse: 'Class II', wat: 'Example tablets, 100 mg', reden: 'Example: out of specification result' }],
}));

// ---------- Opdrachten van de Amerikaanse overheid (idee 125) ----------
const bbOverheid = (c) => { const p = bbProf(c); return /^(Industrials|Technology)$/.test(p.sector || '') || /defen[cs]e|aerospace/i.test(p.industry || ''); };
function bbOpdrachten(d) {
  if (!d.lijst.length) return '<p class="muted">Geen nieuwe contracten gevonden in het afgelopen jaar.</p>';
  return '<div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">Start</th><th scope="col">Opdracht</th><th scope="col">Van</th><th scope="col" class="num">Bedrag</th></tr></thead><tbody>' +
    d.lijst.map((x) => '<tr><td>' + esc(bbDatum(x.d)) + '</td><td lang="en">' + bbLink(x.url, x.wat || 'Contract') + '<br><span class="muted small">' + esc(x.wie) + '</span></td><td lang="en">' + esc(x.van) + '</td><td class="num">' + esc(mcap(x.usd, 'USD')) + '</td></tr>').join('') +
    '</tbody></table></div><p class="sub">De grootste contracten die het afgelopen jaar begonnen, met het bedrag dat tot nu toe is toegezegd. Gezocht op naam: controleer de ontvanger. Bron: ' + bbLink('https://www.usaspending.gov', 'USAspending') + '.</p>';
}
bbTegel('bd-nieuws', 'opdrachten', 'Opdrachten van de Amerikaanse overheid', bbOverheid, bbOpdrachten, (c) => ({ lijst: [
  { d: bbDag(-60), usd: 4.2e8, wie: c.name.toUpperCase(), van: 'Department of Defense', wat: 'EXAMPLE: CLOUD AND SOFTWARE SERVICES', url: 'https://www.usaspending.gov' },
  { d: bbDag(-210), usd: 3.8e7, wie: c.name.toUpperCase(), van: 'Department of Energy', wat: 'EXAMPLE: COMPUTING EQUIPMENT', url: 'https://www.usaspending.gov' },
] }));

// ---------- Wat veranderde in het jaarverslag? (idee 122) ----------
// Alinea's van twee jaren naast elkaar. Gelijke alinea's vallen weg; wat voor minstens de helft uit dezelfde woorden
// bestaat telt als gewijzigd, en krijgt het verschil per woord. Draait los van de pagina (runOffThread), dus zonder namen van buiten.
function bbVerschil(inp) {
  const al = (t) => t.split('\n').filter(Boolean);
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const maak = (s) => ({ s, n: norm(s), w: new Set(norm(s).split(' ').filter((x) => x.length > 3)) });
  const A = al(inp.oud).map(maak), B = al(inp.nieuw).map(maak);
  const inA = new Set(A.map((x) => x.n)), inB = new Set(B.map((x) => x.n));
  const weg = A.filter((x) => !inB.has(x.n)), bij = B.filter((x) => !inA.has(x.n));
  // Verschil per woord: langste gemeenschappelijke reeks; [soort, tekst] met 0 gelijk, -1 weg, 1 nieuw
  const woorden = (a, b) => {
    const x = a.split(' ').slice(0, 600), y = b.split(' ').slice(0, 600), n = x.length, m = y.length;
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = [];
    const zet = (k, w) => { const l = out[out.length - 1]; if (l && l[0] === k) l[1] += ' ' + w; else out.push([k, w]); };
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && x[i] === y[j]) { zet(0, x[i]); i++; j++; }
      else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) zet(-1, x[i++]);
      else zet(1, y[j++]);
    }
    return out;
  };
  const vrij = new Set(weg);
  const rijen = bij.map((b) => {
    let best = null, score = 0.5;
    for (const a of vrij) {
      if (Math.min(a.w.size, b.w.size) < score * Math.max(a.w.size, b.w.size)) continue;
      let g = 0;
      a.w.forEach((w) => { if (b.w.has(w)) g++; });
      const j = g / (a.w.size + b.w.size - g || 1);
      if (j >= score) { score = j; best = a; }
    }
    if (!best) return { soort: 'nieuw', nieuw: b.s };
    vrij.delete(best);
    return { soort: 'anders', d: woorden(best.s, b.s) };
  });
  vrij.forEach((a) => rijen.push({ soort: 'weg', oud: a.s }));
  return { rijen, gelijk: B.length - bij.length };
}
const bb10k = (c) => { const f = data.ext2 && data.ext2.filings && data.ext2.filings.per && data.ext2.filings.per[bbSym(c)]; return !!f && (f.list || []).some((x) => /^10-[KQ]$/.test(x.form)); };
const BB10K = new Map();   // ticker → { busy } of { fout } of { r, jaren }
function bb10kHtml(c) {
  const s = BB10K.get(c.tk);
  if (!s || s.busy || s.fout) {
    return '<p class="small">Vergelijkt de risico’s (Item 1A) in de laatste twee jaarverslagen bij de SEC. Dat duurt een paar seconden.</p>' +
      '<button type="button" class="btn ghost" data-bb-10k="' + esc(c.tk) + '"' + (s && s.busy ? ' disabled' : '') + '>' + (s && s.busy ? 'Bezig met vergelijken…' : 'Vergelijk de jaarverslagen') + '</button>' +
      (s && s.fout ? '<p class="small loss">' + esc(s.fout) + '</p>' : '');
  }
  const [nu, toen] = s.lijst, n = (k) => s.r.rijen.filter((x) => x.soort === k).length;
  const stuk = (d, weg) => d.filter((x) => x[0] !== weg).map(([k, t]) => (k ? (k > 0 ? '<ins>' + esc(t) + '</ins>' : '<del>' + esc(t) + '</del>') : esc(t))).join(' ');
  const rij = (x) => '<div class="bb-r"><div>' + (x.soort === 'nieuw' ? '<span class="muted">Stond er niet in</span>' : x.soort === 'weg' ? '<del>' + esc(x.oud) + '</del>' : stuk(x.d, 1)) + '</div>' +
    '<div>' + (x.soort === 'weg' ? '<span class="muted">Staat er niet meer in</span>' : x.soort === 'nieuw' ? '<ins>' + esc(x.nieuw) + '</ins>' : stuk(x.d, -1)) + '</div></div>';
  const R = s.r.rijen.map(rij);
  return '<p>' + esc('Aantal alinea’s: ' + n('nieuw') + ' nieuw, ' + n('weg') + ' weg, ' + n('anders') + ' gewijzigd en ' + s.r.gelijk + ' gelijk gebleven.') + '</p>' +
    (R.length ? '<div class="bb-vgl" lang="en"><div class="bb-r bb-h" lang="nl"><div>' + bbLink(toen.url, 'Jaarverslag ' + toen.jaar) + '</div><div>' + bbLink(nu.url, 'Jaarverslag ' + nu.jaar) + '</div></div>' + R.slice(0, 8).join('') +
      (R.length > 8 ? '<details><summary lang="nl">Toon alle ' + R.length + ' verschillen</summary>' + R.slice(8).join('') + '</details>' : '') + '</div>' : '') +
    '<p class="sub">Automatisch vergeleken op woorden; een verplaatste of opgeknipte alinea kan als nieuw tellen.' + (s.afgekapt ? ' Het einde van een lange tekst valt weg.' : '') + '</p>';
}
addTile('bd-nieuws', 'bb-10k', (c) => (bbKan() && !isFundC(c) && bb10k(c) ? '<section class="tile pad full"><h3>Wat veranderde in het jaarverslag?</h3><div class="bb-10k" data-bb10="' + esc(c.tk) + '" aria-live="polite">' + bb10kHtml(c) + '</div></section>' : ''));
document.addEventListener('click', async (e) => {
  const b = near(e, '[data-bb-10k]');
  const c = b && M.byTk.get(b.getAttribute('data-bb-10k'));
  if (!c) return;
  const zet = (s) => { BB10K.set(c.tk, s); document.querySelectorAll('[data-bb10="' + CSS.escape(c.tk) + '"]').forEach((el) => { el.innerHTML = bb10kHtml(c); }); };
  zet({ busy: true });
  try {
    const vraag = (x) => workerCall('/api/bronnen?' + new URLSearchParams(Object.assign({ deel: '10k', sym: bbSym(c) }, x)), { method: 'GET' });
    const { lijst } = demo ? { lijst: [0, 1].map((i) => ({ jaar: String(new Date().getFullYear() - 1 - i), url: 'https://www.sec.gov/' })) } : await vraag({});
    if (lijst.length < 2) throw new Error('Bij de SEC staan geen twee jaarverslagen (10-K) van dit bedrijf.');
    const t = demo ? BB10K_DEMO : [await vraag({ doc: 0 }), await vraag({ doc: 1 })];
    if (!t[0].tekst || !t[1].tekst) throw new Error('De risicoparagraaf is in een van de twee verslagen niet gevonden. Lees ze op sec.gov.');
    zet({ lijst, r: await runOffThread(bbVerschil, { nieuw: t[0].tekst, oud: t[1].tekst }), afgekapt: t[0].afgekapt || t[1].afgekapt });
  } catch (err) { zet({ fout: err.message }); }
});
const BB10K_DEMO = [
  { tekst: 'Example: demand for our products depends on economic conditions and on new export rules in several countries.\nExample: we depend on a small number of suppliers for important parts.\nExample: rules for artificial intelligence may raise our costs.' },
  { tekst: 'Example: demand for our products depends on economic conditions in several countries.\nExample: we depend on a small number of suppliers for important parts.\nExample: the pandemic may disrupt our offices and factories.' },
];

Object.assign(EN, {
  'Wat doet dit bedrijf?': 'What does this company do?', 'Aandacht op Wikipedia': 'Attention on Wikipedia', 'Besluiten van de FDA': 'FDA decisions', 'Teruggeroepen': 'Recalled',
  'Opdrachten van de Amerikaanse overheid': 'US government contracts', 'Wat veranderde in het jaarverslag?': 'What changed in the annual report?', 'Vergelijk de jaarverslagen': 'Compare the annual reports',
  'Lopende studies op ClinicalTrials.gov': 'Ongoing studies on ClinicalTrials.gov', 'Gelezen': 'Views',
});
