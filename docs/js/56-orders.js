/* Investeringstracker – uitleg en controle bij orders: waarom een order geweigerd is, vooraf nakijken, wat de order met je
 * beleggingen doet, te kleine orders, en orders uit één pie als één regel (ideeën 249 tot en met 253).
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

// Vrij om te beleggen: geld dat in een pie zit of voor een order gereserveerd is, telt niet mee
const ordFree = () => (M.cashParts && isNum(M.cashParts.free) ? M.cashParts.free : M.cash);

// ---------- 249. Geweigerde order uitgelegd ----------
// De uitleg zelf maakt de Worker (T212_REDEN in worker/src/orders.js). Bij oude regels zonder reden zegt de site dat.
function ordWhy(l) {
  if (l.ok || !l.error) return '';
  return (/ gaf 4(?!08)\d\d\.$/.test(l.error) ? '<p class="small muted ord-raw">' + esc('De reden is bij deze order niet bewaard: de tracker las toen maar een deel van het antwoord. Trading 212 heeft de order niet geplaatst. Bij nieuwe weigeringen staat de reden er wel bij.') + '</p>' : '') +
    (l.raw ? '<details class="small ord-raw"><summary>' + esc(T('Volledig antwoord van Trading 212')) + '</summary><code>' + esc(l.raw) + '</code></details>' : '');
}

// ---------- 250. Vooraf nagekeken ----------
// Hoeveel decimalen het aantal mag hebben, volgens de hulppagina van Trading 212 (artikel 9511997937437, bekeken op
// 3 december 2026): onder 0,1 geen, onder 1 één, onder 10 twee, onder 100 drie, daarboven vier of meer.
// De site gebruikt er hoogstens vier.
const ordDec = (price) => (price > 0 ? Math.max(0, Math.min(4, Math.floor(Math.log10(price)) + 2)) : 4);
// Bedragen gaan in hele centen: dat scheelt hoogstens een halve cent per order. Vanaf ORD_MIN_EUR is dat minder dan de wisselkosten.
const ORD_CENT = 0.005, ORD_MIN_EUR = ORD_CENT / FX_FEE;
function ordMarket(I, st) {
  if (typeof bzStand !== 'function') return null;
  const k = bzBeursVan({ tk: I.tk, cur: I.cur, t212: I.tk ? null : I.t212 }), now = Date.now(), S = k && bzStand(BZ_BEURS[k], now);
  if (!S) return ['', 'Van deze beurs kent de tracker de openingstijden niet. Is hij dicht, dan wacht een marktorder tot hij opengaat.'];
  const naam = BZ_BEURS[k].n.replace(/ \(.*/, '');
  if (S.open) return ['ok', naam + ' is open tot ' + fHM.format(S.t) + '.'];
  const dag = new Intl.DateTimeFormat('en-CA', { timeZone: BZ_BEURS[k].tz }).format(now);
  const open = naam + ' is dicht en gaat open op ' + new Intl.DateTimeFormat(LOCALE, { weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(S.t) + '. ';
  return st.type === 'limit' && st.validity === 'DAY' && S.day !== dag
    ? ['let', open + 'Deze order vervalt vannacht al. Kies “Tot je annuleert” als hij moet blijven staan.']
    : ['let', open + 'De order wacht tot dan; de koers kan dan anders zijn.'];
}
// o: { sell, amount, fee, cash, live (saldo zojuist bij Trading 212 opgevraagd), paper }. stop: de order kan echt niet.
function ordCheck(I, st, o) {
  const rows = [], mk = ordMarket(I, st), dec = ordDec(I.price);
  let stop = false;
  if (mk) rows.push(mk);
  if (!o.sell) {
    const typed = numIn(st.raw[st.last]), step = 1 / 10 ** dec;
    const want = st.last === 'eur' ? typed : 0, rest = want - o.amount;
    const regel = 'Bij deze koers staat Trading 212 hoogstens ' + (dec ? dec + (dec === 1 ? ' decimaal' : ' decimalen') : 'hele stuks') + ' toe';
    if (typed > 0 && !(st.qty > 0)) {
      if (I.eurPer > 0 && st.last !== 'pct') { stop = true; rows.push(['nee', 'Te weinig om te kopen: het kleinste aantal is ' + N4.format(step) + ' (ongeveer ' + eur(step * I.eurPer) + ').']); }
    } else if (st.last === 'qty' && typed - st.qty > 1e-9) rows.push(['let', regel + '. Het worden ' + N4.format(st.qty) + ' stuks.']);
    else if (st.qty > 0) rows.push(['ok', 'Het aantal (' + N4.format(st.qty) + ') past binnen de regels.']);
    // 252. Kleinste zinnige order
    if (o.amount > 0 && o.amount < ORD_MIN_EUR) rows.push(['let', 'Kleine order: afronden op hele centen kan hier ' + P1.format(ORD_CENT / o.amount) + ' schelen, meer dan de wisselkosten van ' + P2.format(FX_FEE) + '. Vanaf ongeveer ' + eur(ORD_MIN_EUR) + ' speelt dat niet meer.']);
    if (o.amount > 0 && rest >= 0.01 && rest > want * FX_FEE) rows.push(['let', 'Van je ' + eur(want) + ' blijft ' + eur(rest) + ' (' + P1.format(rest / want) + ') op je saldo staan, doordat het aantal naar beneden wordt afgerond. Dat is een groter deel dan de wisselkosten, maar je bent het niet kwijt.']);
    if (o.amount > 0 && o.cash != null) {
      const saldo = (o.paper ? 'oefensaldo' : 'vrije saldo') + ' is ' + eur(o.cash), tot = o.amount + o.fee;
      if (tot > o.cash + 0.005) {
        // Alleen tegenhouden als het saldo zojuist is opgevraagd en een kleine koersbeweging het niet meer oplost
        stop = stop || (!o.paper && o.live && o.amount > o.cash * 1.01 + 0.01);
        rows.push(['nee', 'Niet genoeg: je ' + saldo + '.' + (o.paper ? '' : ' Geld in een pie telt niet mee. Kies een kleiner bedrag of stort eerst geld' + (o.live ? ' en kies daarna Nu controleren.' : '; Trading 212 weigert de order anders.'))]);
      } else if (!o.paper && st.type === 'market' && tot > o.cash * 0.95) rows.push(['let', 'Dit is bijna alles: je ' + saldo + '. Volgens gebruikers weigert Trading 212 soms een marktorder boven 95% van je saldo, omdat de koers nog kan bewegen.']);
      else rows.push(['ok', 'Genoeg saldo: je ' + saldo + (o.paper ? '.' : ' (zonder geld in pies).')]);
    }
  }
  return { stop, rows, html: rows.length ? '<div class="ord-chk"><h4>' + esc(T('Vooraf nagekeken')) + '</h4><ul>' + rows.map(([k, t]) => '<li class="' + k + '">' + esc(t) + '</li>').join('') + '</ul></div>' : '' };
}
// Dezelfde waarschuwing bij een pie: daar zijn de losse orders vaak heel klein
function ordTinyPie(orders) {
  const n = orders.filter((o) => o.side === 'BUY' && o.eur < ORD_MIN_EUR).length;
  return n ? '<p class="small muted">' + esc(n + ' van de ' + orders.length + ' orders zijn kleiner dan ' + eur(ORD_MIN_EUR) + '. Daar kan afronden op hele centen meer schelen dan de wisselkosten van ' + P2.format(FX_FEE) + '. Met een groter bedrag speelt dat niet.') + '</p>' : '';
}

// ---------- 251. Wat betekent deze order? ----------
// [naam, nu, straks] als deel van je beleggingen; I is het aandeel uit het orderscherm, delta het bedrag erbij of eraf
function ordShares(I, A) {
  const c = (I.tk && M.byTk.get(I.tk)) || { tk: I.sym || '', name: I.name || '', cur: I.cur, value: 0 };
  const tot = M.totalValue, na = tot + A.delta, E = curExpModel(), b = raBench(c), mix = b && FUND_CUR[String(b[0])];
  const usd = mix ? mix.USD || 0 : c.cur === 'USD' ? 1 : 0, fonds = sum(M.companies.filter(isFundC).map((x) => x.value));
  const top = (L) => L.reduce((m, x) => (x[1] > m[1] ? x : m), ['', 0]);
  const voor = M.companies.map((x) => [x.tk, x.value]);
  const t1 = top(voor), t2 = top(voor.filter((x) => x[0] !== c.tk).concat([[c.tk, c.value + A.delta]]));
  return [[I.label, A.oldW, A.newW], ['Grootste positie', t1[1] / tot, t2[1] / na, t1[0], t2[0]],
    A.sector !== 'Onbekend' && A.sector !== FUNDS ? ['Sector ' + sectorNl(A.sector).toLowerCase(), A.oldSecW, Math.max(0, A.newSecW)] : null,
    ['In fondsen', fonds / tot, (fonds + (isFundC(c) ? A.delta : 0)) / na], ['In dollars', E.usd / tot, (E.usd + usd * A.delta) / na]].filter((r) => r && (r[1] > 0 || r[2] > 0));
}
function ordMeaning(I, side, amount) {
  const A = tradeAfter(I, side, amount);
  if (!A) return '';
  const cel = (w, n) => '<td class="num">' + esc((n ? n + ' ' : '') + P1.format(w)) + '</td>';
  const kl = (k) => '<td class="num">' + (k ? esc(k + ' van 7') : '–') + '</td>';
  return '<div class="ord-mean"><h4>' + esc(T('Wat betekent deze order?')) + '</h4><table class="tbl"><thead><tr><th>Deel van je beleggingen</th><th class="num">Nu</th><th class="num">' + (paperOn() ? 'Als je dit echt deed' : 'Na de order') + '</th></tr></thead><tbody>' +
    ordShares(I, A).map(([n, a, b, na, nb]) => '<tr><td>' + esc(n) + '</td>' + cel(a, na) + cel(b, nb) + '</tr>').join('') +
    '<tr><td>Risicoklasse</td>' + kl(A.oldCls) + kl(A.newCls) + '</tr></tbody></table>' +
    (A.estimate && A.newCls ? '<p class="small muted">' + esc('De risicoklasse is een schatting: van ' + I.label + ' telt de koers in de eigen munt, zonder wisselkoers.') + '</p>' : '') + '</div>';
}

// ---------- 253. Aankopen samenvoegen ----------
// Orders aan dezelfde kant met hoogstens een minuut ertussen horen bij elkaar. Trading 212 zegt niet bij welke pie een order
// hoort; dat volgt uit de inhoud: zitten minstens drie van de aandelen (en de helft van de pie) in één pie, dan is het die pie.
// Vijf of meer orders die in geen pie passen (de pie is intussen aangepast) zijn "tegelijk" gedaan.
const ORD_GROUP = 5;
function ordGroups(list, pies) {
  /** @type {Map<any, { name: string, list: any[] }>} */
  const map = new Map();
  const make = (name, L) => { const g = { name, list: L }; L.forEach((x) => map.set(x, g)); return g; };
  const split = (rest) => {
    const made = [];
    while (rest.length >= 3) {
      const best = pies.map((p) => ({ p, L: rest.filter((x) => p.tks.has(x.tk)) })).map((o) => Object.assign(o, { n: new Set(o.L.map((x) => x.tk)).size }))
        .filter((o) => o.n >= Math.max(3, o.p.tks.size / 2)).sort((a, b) => b.n - a.n)[0];
      if (!best) break;
      // Zit een aandeel ook in een andere pie, dan neemt deze pie er één order van; de rest blijft over voor de andere
      const had = new Set(), L = best.L.filter((x) => !had.has(x.tk) && had.add(x.tk));
      made.push({ p: best.p, g: make(best.p.name, L) });
      rest = rest.filter((x) => !L.includes(x));
    }
    // Wat overblijft van een aandeel uit zo'n pie (een order die in delen is uitgevoerd) hoort er alsnog bij
    rest = rest.filter((x) => { const m = made.find((o) => o.p.tks.has(x.tk)); if (m) { m.g.list.push(x); map.set(x, m.g); } return !m; });
    if (rest.length >= ORD_GROUP) make('', rest);
  };
  ['BUY', 'SELL'].forEach((side) => {
    let burst = [];
    list.filter((x) => x.side === side).sort((a, b) => a.t - b.t).forEach((x) => {
      if (burst.length && x.t - burst[burst.length - 1].t > 60e3) { split(burst); burst = []; }
      burst.push(x);
    });
    split(burst);
  });
  return map;
}
function ordPies() {
  const tk = (s) => { const c = M.byTk.get(s) || M.companies.find((x) => M.mk.ok && M.mk.sym(x.tk) === s); return c ? c.tk : s; };
  return (((data.ext2 || {}).pies || {}).list || []).map((p) => ({ name: p.name || 'Pie', tks: new Set((p.instruments || []).map((i) => i.tk)) }))
    .concat(pieList().map((p) => ({ name: p.name || 'Pie', tks: new Set(p.slices.map((x) => tk(x.s))) })));
}
const ordMemo = { tx: null, pies: null, ext: null, map: new Map(), raw: null, notes: {} };
function ordMap() {
  const own = userPrefs().pies, ext = (data.ext2 || {}).pies;
  if (ordMemo.tx !== M.tx || ordMemo.pies !== own || ordMemo.ext !== ext) Object.assign(ordMemo, { tx: M.tx, pies: own, ext, map: ordGroups(M.tx.trades, ordPies()), raw: null });
  return ordMemo.map;
}
// Een lijst orders als regels: { t, list, g }. Met g is het een groep; alone(x) houdt een order los.
function ordItems(list, alone, of, groups) {
  const map = groups || ordMap(), seen = new Map(), out = [];
  list.forEach((x) => {
    const g = alone && alone(x) ? null : map.get(of ? of(x) : x), had = g && seen.get(g);
    if (had) { had.list.push(x); return; }
    const it = { t: x.t, list: [x], g: g || null };
    if (g) seen.set(g, it);
    out.push(it);
  });
  out.forEach((it) => { if (it.list.length < 2) it.g = null; });
  return out;
}
const ordTitle = (it, sell) => (it.g.name ? (/\bpie\b/i.test(it.g.name) ? '' : 'Pie ') + it.g.name + ': ' : '') + it.list.length + (sell ? ' verkopen' : ' aankopen') + (it.g.name ? '' : ' tegelijk');
const ordTks = (it) => { const L = [...new Set(it.list.map((x) => x.tk))]; return L.length > 4 ? L.slice(0, 3).join(', ') + ' en ' + (L.length - 3) + ' meer' : L.join(', '); };
const ordId = (it) => 'grp:' + noteKey(it.g.list[0]);
const ordText = (it) => { const x = it.list[0], sell = x.side === 'SELL'; return (sell ? 'verkoop ' : 'koop ') + (it.g ? ordTitle(it, sell) : x.tk) + ' ' + eur(sum(it.list.map((o) => Math.abs(o.net || 0)))); };
// De uitklapbare regel (knop zoals "Meer tonen", dus ook na opnieuw tekenen open); row tekent een losse order
function ordFold(it, view, right, row) {
  const sell = it.list[0].side === 'SELL', id = ordId(it), open = moreOpen.has(id);
  return '<button type="button" class="tx ord-fold" data-more="' + esc(id) + '" data-more-view="' + esc(view) + '" aria-expanded="' + open + '"><span class="tag ' + (sell ? 'loss' : 'gain') + '">' + (sell ? 'Verkoop' : 'Koop') + '</span>' +
    '<span class="tx-m"><b>' + esc(ordTitle(it, sell) + ' · ' + eur(sum(it.list.map((x) => x.net || 0)))) + '</b><span class="sub">' + esc(fD.format(it.t) + ' ' + new Date(it.t).getFullYear() + ' · ' + ordTks(it)) + '</span></span><span class="tx-v">' + right + '</span></button>' +
    (open ? '<div class="ord-in">' + it.list.map(row).join('') + '</div>' : '');
}

// Het logboek van orders via de app: geslaagde orders van één pie samen; row tekent een losse regel
function ordLog(log, row) {
  const L = log.map((l) => ({ t: Date.parse(l.t), tk: String(l.ticker || '').replace(/[a-z]?(_US)?_EQ$/, ''), side: l.ok && !l.cancel ? l.side : '', net: l.estEur, l }));
  return ordItems(L, null, null, ordGroups(L, ordPies())).slice(0, 8).map((it) => (it.g ? ordFold(it, 'analyse', '', (x) => row(x.l)) : row(it.list[0].l))).join('');
}

// Eén notitie voor de hele groep: bewaard onder '@' + de sleutel van één order eruit, en te lezen bij elke order die zelf niets heeft
const notesRaw = () => (M.settings && M.settings.notes) || {};
const ordOwnNote = (x) => !!notesRaw()[noteKey(x)];
const ordNoteX = (g) => { const R = notesRaw(), x = g.list.find((o) => R['@' + noteKey(o)]) || g.list[0]; return { tk: '@' + x.tk, t: x.t }; };
function ordNotes(raw) {
  const map = ordMap();
  if (ordMemo.raw === raw) return ordMemo.notes;
  const out = Object.assign({}, raw);
  if (Object.keys(raw).some((k) => k[0] === '@')) new Set(map.values()).forEach((g) => { const txt = raw[noteKey(ordNoteX(g))]; if (txt) g.list.forEach((x) => { const k = noteKey(x); if (!out[k]) out[k] = txt; }); });
  ordMemo.raw = raw; ordMemo.notes = out;
  return out;
}

// Alle transacties: de groep als één regel van de virtuele lijst, met de losse orders eronder als hij open is
function ordLedger(items) {
  return ordItems(items, null, (x) => x.o).flatMap((it) => (!it.g ? it.list : [{ fold: it }].concat(moreOpen.has(ordId(it)) ? it.list : [])));
}
function ordLedgerRow(it) {
  const sell = it.list[0].kind === 'verkoop', fee = sum(it.list.map((x) => x.fee)), v = sum(it.list.map((x) => x.v)), id = ordId(it);
  return '<div role="listitem"><button type="button" class="tx vrow ord-fold" data-ord-fold="' + esc(id) + '" aria-expanded="' + moreOpen.has(id) + '"><span class="tag ' + (sell ? 'loss' : 'gain') + '">' + esc(it.list[0].kind) + '</span><span class="tx-m"><b>' + esc(ordTitle(it, sell)) + '</b><span class="sub">' +
    esc(fD.format(it.t) + ' ' + new Date(it.t).getFullYear() + (fee ? ' · kosten ' + eur(fee) : '') + ' · ' + ordTks(it)) + '</span></span><span class="tx-v ' + tone(v) + '">' + esc(seur(v)) + '</span></button></div>';
}
document.addEventListener('click', (e) => {
  const b = near(e, '[data-ord-fold]');
  if (!b) return;
  const id = b.dataset.ordFold, tile = b.closest('.tile'), top = tile.querySelector('.vlist').scrollTop;
  if (!moreOpen.delete(id)) moreOpen.add(id);
  mountLedger(tile);
  const host = /** @type {HTMLElement} */ (tile.querySelector('.vlist'));
  host.scrollTop = top;
  const again = /** @type {HTMLElement} */ (host.querySelector('[data-ord-fold="' + CSS.escape(id) + '"]'));
  if (again) again.focus({ preventScroll: true });
});

Object.assign(EN, { 'Vooraf nagekeken': 'Checked beforehand', 'Wat betekent deze order?': 'What does this order mean?', 'Volledig antwoord van Trading 212': 'Full reply from Trading 212' });
