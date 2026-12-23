/* Investeringstracker – controle van je gegevens.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html).
 *  - sluitende rekening op de resultaatpagina (228)
 *  - op de statuspagina: wanneer elk onderdeel voor het laatst lukte (229), rare sprongen (232) en wie er schrijft (271)
 *  - maandafsluiting op het overzicht en de statuspagina (235)
 * De Worker rekent dit één keer per dag na (worker/src/controle.js); de uitkomst staat in data.ext2.controle. */
'use strict';

const ctC = () => (data.ext2 && data.ext2.controle) || null;
const ctTegel = (h, html, cls) => '<section class="tile pad' + (cls || '') + '"><h3>' + esc(T(h)) + '</h3>' + html + '</section>';
const ctSub = (t) => '<p class="sub" style="margin-top:8px">' + esc(t) + '</p>';
const ctDag = (s) => fDM.format(stampMs(s));

// ---------- Sluitende rekening (idee 228) ----------
// Netto gestort + open posities + verkocht + dividend + rente − kosten + overig = accountwaarde.
// Valuta zit al in het resultaat van je posities. Of de kosten in de aankoopprijs zitten, zegt Trading 212 nergens; dat
// blijkt uit posities waarvan alle aankopen bekend zijn: betaalde je meer dan de aankoopprijs, dan zitten ze er niet in.
function ctRekening() {
  const som = (l, f) => sum(l.map((x) => (isNum(f(x)) ? f(x) : 0)));
  const unreal = som(M.companies, (c) => c.unreal), real = M.tx.has ? M.tx.realised : 0;
  const div = som(M.ev.received, (d) => d.amount), rente = som((data.ext2 && data.ext2.interest) || [], (x) => x.amount);
  const fee = (x) => x.feeFx + x.feeOther;
  let meer = 0, kosten = 0;
  M.companies.forEach((c) => {
    const tr = M.tx.byTk.get(c.tk) || [];
    if (!isNum(c.cost) || !isNum(c.qty) || tr.some((x) => x.side !== 'BUY') || Math.abs(som(tr, (x) => x.qty) - c.qty) > c.qty * 1e-4) return;
    meer += som(tr, (x) => x.net) - c.cost; kosten += som(tr, fee);
  });
  const los = kosten > 0.05 && meer > kosten / 2 && meer < kosten * 1.5 ? som(M.tx.buys, fee) : 0;
  return { unreal, real, div, rente, kosten: los, rest: isNum(M.result) ? M.result - unreal - real - div - rente + los : null };
}
const ctGrens = () => { const a = (M.settings && M.settings.alerts) || {}; return isNum(a.rek) ? a.rek : 25; };
function ctRekTegel() {
  const R = ctRekening(), C0 = ctC(), S = C0 && C0.rek && C0.rek.sprong;
  if (!isNum(R.rest)) return ctTegel('Sluitende rekening', '<p class="muted">Dit kan na de eerste weekmeting, als bekend is hoeveel je hebt gestort.</p>');
  const klein = Math.abs(R.rest) < Math.max(5, M.accountNow * 0.005);
  return ctTegel('Sluitende rekening', kvList([
    ['Netto gestort', eur(M.netDep)], ['Open posities', seur(R.unreal), tone(R.unreal)], ['Verkocht', seur(R.real), tone(R.real)],
    ['Dividend', seur(R.div)], ['Rente', seur(R.rente)],
  ].concat(R.kosten ? [['Kosten bij aankoop', seur(-R.kosten)]] : [], [['Overig, niet verklaard', seur(R.rest), klein ? '' : 'loss'], ['Samen je accountwaarde', eur(M.accountNow)]])) +
    '<p class="small" style="margin-top:8px">' + esc(klein ? 'Je rekening sluit: bijna alles is verklaard.'
      : 'Een deel is niet verklaard. Meestal komt dat door orders van vóór de koppeling of rente die niet is ingelezen. Lees je CSV van Trading 212 in op Plannen; dan wordt dit kleiner.') + '</p>' +
    (S ? '<p class="small loss">' + esc('Op ' + ctDag(S.dag) + ' versprong het onverklaarde deel ineens van ' + seur(S.van) + ' naar ' + seur(S.naar) + '.') + '</p>' : '') +
    ctSub('De Worker rekent dit elke dag na. Een vast verschil is niet erg. ' + (ctGrens() ? 'Je krijgt één melding als het ineens ' + eur(ctGrens()) + ' of meer verspringt en dat de volgende dag nog zo is.' : 'De melding bij een sprong staat uit.')));
}

// ---------- Statuspagina ----------
const CT_WIE = { intraday: 'Metingen per 10 minuten', hours: 'Uurregels', days: 'Dagregels', weeks: 'Weken', positions: 'Posities per week', orders: 'Orders', news_hist: 'Nieuwsarchief', ext_prices: 'Marktkoersen', ext_profile: 'Bedrijfsprofielen', ext_perf: 'Sectoren per dag',
  'kv:data_core': 'Overzicht voor de site', 'kv:data_extra': 'Overzicht voor de site (onderzoek)', 'kv:data_series': 'Reeksen voor de site', 'kv:series_cache': 'Cache van de reeksen', 'kv:market_cache': 'Cache van de markt', 'kv:cf_usage': 'Deze telling zelf', 'kv:rs_': 'Onderzoek per aandeel', 'kv:src_hist': 'Bronstatus' };
const ctWie = (k) => CT_WIE[k] || (k.startsWith('kv:') ? 'Opgeslagen gegevens: ' + k.slice(3) : k);
let ctPct = 0.05;
function ctSprongTegel() {
  const X = ctC() && ctC().sprong;
  if (!X) return ctTegel('Rare sprongen', '<p class="muted">De eerste vergelijking volgt bij de controle van morgen.</p>');
  const L = (X.l || []).filter((r) => Math.abs(r[5]) >= ctPct);
  return ctTegel('Rare sprongen', '<div class="seg light" role="group" aria-label="Toon afwijkingen vanaf">' + [0.03, 0.05, 0.1].map((p) => '<button type="button" data-ct-pct="' + p + '" aria-pressed="' + (p === ctPct) + '">vanaf ' + PCT0.format(p) + '</button>').join('') + '</div>' +
    (L.length ? '<div class="tx-list" style="margin-top:8px">' + L.map(([tk, soort, dag, eigen, bron, p]) => '<div class="tx"><span class="tag loss">' + esc(spct1(p)) + '</span><span class="tx-m"><b>' + esc(tk) + '</b><span class="sub">' +
      esc(ctDag(dag) + (soort === 'order' ? ': eigen slotkoers ' + N2.format(eigen) + ', je order ging voor ' + N2.format(bron) : ': eigen koers $ ' + N2.format(eigen) + ', marktbron $ ' + N2.format(bron))) + '</span></span></div>').join('') + '</div>'
      : '<p class="small gain" style="margin-top:8px">' + esc('Geen afwijkingen van ' + PCT0.format(ctPct) + ' of meer.') + '</p>') +
    ctSub('Eén keer per dag, ' + NI.format(X.n) + ' vergelijkingen: je gemeten koers naast die van de marktbron, en je slotkoers naast de prijs van je eigen orders (vanaf 8%). Een groot verschil wijst op een verkeerde beurs of een splitsing die niet goed is verwerkt.'));
}
function ctStatusRows(S) {
  const K = demo ? data.demoControle : S.controle;
  if (!K) return [];
  const delen = ctTegel('Wanneer lukte het voor het laatst?', kvList(K.delen.map((d) => [d.naam, String(d.op).length > 10 ? ago(d.op) : ctDag(d.op), d.laat ? 'loss' : ''])) +
    ctSub('Rood duurt langer dan normaal. Dan krijg je één melding, en nog een als het weer werkt. Wat je niet gebruikt, staat er niet bij.'));
  const W = K.schrijf, top = Object.entries(W.w || {}).sort((a, b) => b[1] - a[1]);
  const dagen = W.hist.concat([[W.dag, W.n, W.w]]).filter((d) => d[0]).slice(-14);
  const wie = ctTegel('Wie schrijft er zoveel?', (top.length ? kvList(top.slice(0, 8).map(([k, n]) => [ctWie(k), NI.format(n) + ' (' + PCT0.format(n / W.n) + ')']))
    : '<p class="muted">De telling van vandaag begint bij de volgende meting.</p>') +
    (dagen.length > 1 ? '<div style="margin-top:12px">' + bars(dagen.map(([d, n, w]) => { const g = Object.entries(w || {}).sort((a, b) => b[1] - a[1])[0]; return { v: n, color: C.soft, tip: d + ': ' + NI.format(n) + ' rijen' + (g ? ', meeste door ' + ctWie(g[0]).toLowerCase() : '') }; }), true) + '</div>' : '') +
    ctSub(NI.format(W.n) + ' geschreven rijen vandaag (UTC), van de ' + NI.format(W.limiet || 1e5) + (W.plan === 'betaald' ? ' die de tracker zelf aanhoudt' : ' die gratis mogen') + '. Een index telt mee als extra rij. De staven zijn de laatste dagen.'));
  return [[delen, wie], [ctSprongTegel(), ctMaandTegel(true)].filter(Boolean)];
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-ct-pct]');
  if (!b) return;
  ctPct = Number(b.dataset.ctPct);
  renderDetail(false);
  const weer = /** @type {HTMLElement|null} */ (document.querySelector('[data-ct-pct="' + ctPct + '"]'));
  if (weer) weer.focus({ preventScroll: true });
});

// ---------- Maandafsluiting (idee 235) ----------
const ctMaand = () => { const d = new Date(); d.setDate(0); return d; };   // de maand die net voorbij is
const ctYm = () => { const d = ctMaand(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
function ctMaandLijst() {
  const c = ctC(), R = ctRekening(), S = c.rek && c.rek.sprong, B = c.boek, K = c.kopie, nu = Date.now(), vers = (s, n) => !!s && nu - stampMs(s) < n * DAY;
  let zelf = null;
  try { zelf = Number(localStorage.getItem(LS_BACKUP_AT)) || null; } catch (e) { /* geen opslag */ }
  const stil = c.stil || [], kopie = K && K.op ? stampMs(K.op) : zelf;
  return [
    S && vers(S.dag, 35) ? [false, 'Je saldo', 'versprong op ' + ctDag(S.dag) + ' met ' + seur(S.naar - S.van)] : [isNum(R.rest), 'Je saldo', isNum(R.rest) ? 'sluit, met ' + seur(R.rest) + ' overig' : 'kan na de eerste weekmeting'],
    B ? [!B.fout, 'Je stukken', B.fout ? B.fout + (B.fout === 1 ? ' positie wijkt af' : ' posities wijken af') + ' van je orders' : 'kloppen met je orders' + (B.mist ? '; bij ' + B.mist + ' ontbreken oude orders' : '')] : [false, 'Je stukken', 'zijn nog niet nagekeken'],
    [!!kopie && nu - kopie < 31 * DAY && !(K && K.proef === false), 'Reservekopie', K && K.proef === false ? 'is niet in orde' : kopie ? 'van ' + fDM.format(kopie) : 'nog niet gemaakt; dat kan bij Instellingen'],
    [!stil.length, 'Onderdelen', stil.length ? stil.map((x) => x[0]).join(', ') + (stil.length === 1 ? ' staat stil' : ' staan stil') : 'alles is bijgewerkt'],
  ];
}
function ctMaandTegel(altijd) {
  if (sharedView || !ctC()) return '';
  const klaar = userPrefs().maandKlaar === ctYm();
  if (klaar && !altijd) return '';
  const naam = new Intl.DateTimeFormat(LOCALE, { month: 'long' }).format(ctMaand());
  return ctTegel('Maandafsluiting', '<p class="sub">' + esc(klaar ? 'Je hebt ' + naam + ' afgerond.' : 'Een korte controle over ' + naam + '.') + '</p><div class="tx-list">' + ctMaandLijst().map(([ok, kop, t]) =>
    '<div class="tx"><span class="tag ' + (ok ? 'gain">' + esc(T('In orde')) : 'loss">' + esc(T('Let op'))) + '</span><span class="tx-m"><b>' + esc(T(kop)) + '</b><span class="sub">' + esc(t) + '</span></span></div>').join('') + '</div>' +
    '<div class="exp" style="margin-top:10px">' + (klaar ? '' : '<button type="button" class="btn primary" data-ct-klaar>' + esc(T('Afgerond')) + '</button>') + (altijd ? '' : '<a class="btn ghost" href="#status">' + esc(T('Bekijk de status')) + '</a>') + '</div><p class="small plan-status" data-ct-st role="status"></p>');
}
addTile('home', 'ct-maand', () => ctMaandTegel(false));
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-ct-klaar]');
  if (!b) return;
  /** @type {HTMLButtonElement} */ (b).disabled = true;
  try { await savePrefs({ maandKlaar: ctYm() }); refresh('home-slot'); if (ui.detail === STATUS) renderDetail(false); }
  catch (err) {
    const st = b.closest('.tile').querySelector('[data-ct-st]');
    if (st) st.textContent = foutTekst('Afronden is niet gelukt', err, 'Controleer je verbinding en probeer het opnieuw.');
    /** @type {HTMLButtonElement} */ (b).disabled = false;
  }
});

Object.assign(EN, {
  'Sluitende rekening': 'Does your account add up?', 'Rare sprongen': 'Odd price jumps', 'Wanneer lukte het voor het laatst?': 'When did it last work?', 'Wie schrijft er zoveel?': 'What writes the most?',
  'Maandafsluiting': 'Monthly check', 'Afgerond': 'Done', 'Bekijk de status': 'View status', 'Je saldo': 'Your balance', 'Je stukken': 'Your shares', 'Onderdelen': 'Parts',
  'Toon afwijkingen vanaf': 'Show differences from', 'Oudere gegevens, toon de datum': 'Older data, show the date', 'Rekening sluit niet, verschil vanaf': 'Account does not add up, difference from',
});
