/* Investeringstracker – terugkijken op momenten: stortingen en rentebesluiten in de grote grafiek (ideeën 237 en 239), en op
 * Analyse en Plannen: rustig en onrustig weer, eigen hoofdstukken, omzetten, een jaar eerder en gespreid inleggen
 * (ideeën 236 en 240 tot en met 243).
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). De
 * tegels gebruiken functies uit scripts die pas met hun pagina laden (js/40, 41, 43 en 50); dat kan, want ze tekenen later. */
'use strict';

const MO_YEAR = 365 * DAY;

// ---------- Groei tussen twee momenten ----------
// Tijdgewogen: stortingen, aan- en verkopen tellen niet als rendement. Uit de dagstanden van je beleggingen als die ver
// genoeg teruggaan, anders uit de weekmetingen van je hele account. Geeft de losse stappen terug, of null.
function moSteps(a, b) {
  const now = dayStart(M.lastT || Date.now());   // vandaag: dezelfde verandering als bovenaan de pagina
  if (isNum(M.since) && M.since <= dayStart(a)) return { week: false, r: twrReturns(TOTAL).filter((p) => p.t > dayStart(a) && p.t <= b).map((p) => (p.t === now && isNum(M.tot.changePct) ? M.tot.changePct : p.r)) };
  const W = M.weeksNow.filter((w) => isNum(w.accountValue) && w.t >= a && w.t <= b);
  if (!W.length || W[0].t - a > 8 * DAY) return null;
  if (b >= Date.now()) W.push(/** @type {any} */ ({ accountValue: M.accountNow, newDeposits: 0 }));
  return { week: true, r: W.slice(1).map((w, i) => (w.accountValue - (w.newDeposits || 0)) / W[i].accountValue - 1).filter((r) => Math.abs(r) < 0.5) };
}
const moGrow = (r) => r.reduce((p, x) => p * (1 + x), 1) - 1;

// ---------- Voor en na een storting (idee 237) ----------
// Stortingen met hun tijdstip; een oudere Worker kent alleen de week
const moDeps = () => (M.deposits.length ? M.deposits : M.weeks.filter((w) => isNum(w.newDeposits) && Math.abs(w.newDeposits) >= 0.01).map((w) => ({ t: w.t, v: w.newDeposits })));
const moDepHow = 'Geld is niet aan één aandeel te koppelen. Daarom telt hier het rendement van al je beleggingen samen sinds die dag; andere stortingen en orders tellen daarin niet als winst.';
let moDep = '';
function moDepLine(x) {
  const S = moSteps(x.t, Infinity), amt = eur(Math.abs(x.v)), head = (x.v > 0 ? 'Storting van ' : 'Opname van ') + amt + ' op ' + fD.format(x.t);
  if (!S) return String(tpl`<b>${head}</b>: van vóór je eerste metingen, dus niet te berekenen.`);
  if (!S.r.length) return String(tpl`<b>${head}</b>: na de volgende meetdag staat hier wat dit geld deed.`);
  const r = moGrow(S.r), now = eur(Math.abs(x.v) * (1 + r));
  return String(tpl`<b>${head}</b>: ${x.v > 0 ? 'nu ongeveer ' + now : 'zou nu ongeveer ' + now + ' zijn geweest'} (<span class="${tone(r)}">${spct1(r)}</span>).`);
}
// Onder de grafiek, op de plek van de meetregel. drawHero roept dit na elke tekenbeurt aan, zodat de regel blijft staan.
function moDepShow() {
  const out = $('hero-measure'), host = /** @type {any} */ ($('hero-chart'));
  if (!moDep || !out || mode === 'm') return;
  if (host._measureAt) { moDep = ''; return; }
  out.innerHTML = moDep.split(',').map((s) => { const [t, v] = s.split(':').map(Number); return moDepLine({ t, v }); }).join('<br>') +
    ' <span class="muted">' + esc(moDepHow) + '</span> <button type="button" class="linklike" data-ticker="' + DEP + '">' + esc(T('Alle stortingen')) + '</button> <button type="button" class="linklike measure-x">' + esc(T('Wissen')) + '</button>';
  out.hidden = false;
}
document.addEventListener('click', (e) => {
  if (near(e, '.measure-x')) moDep = '';
  const b = near(e, '[data-hero-dep]');
  if (!b) return;
  const key = b.dataset.heroDep || '';
  moDep = moDep === key ? '' : key;
  /** @type {any} */ ($('hero-chart'))._measureAt = null;
  drawHero('', false);
  const again = /** @type {HTMLElement|null} */ (document.querySelector('[data-hero-dep="' + key + '"]'));
  if (again) again.focus({ preventScroll: true });
});
// Op de pagina Stortingen: hetzelfde voor elke storting, ook op de telefoon
function moDepTile() {
  const L = moDeps().slice().sort((a, b) => b.t - a.t);
  let week = false;
  if (!L.length) return '';
  const rows = L.map((x) => {
    const S = moSteps(x.t, Infinity), r = S && S.r.length ? moGrow(S.r) : null;
    if (S && S.week) week = true;
    return '<tr><td>' + esc(fDM.format(x.t) + ' ' + fYear(x.t)) + '</td><td class="num">' + esc(seur(x.v)) + '</td><td class="num">' + (isNum(r) ? esc(eur(Math.abs(x.v) * (1 + r))) : '–') + '</td><td class="num ' + tone(r) + '">' + esc(isNum(r) ? spct1(r) : '–') + '</td></tr>';
  });
  const R = moreRows('mo-dep', rows, 12, 'detail');
  return '<section class="tile pad"><h3>' + esc(T('Wat deed elke storting?')) + '</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Datum</th><th class="num">Bedrag</th><th class="num">Nu ongeveer</th><th class="num">Sindsdien</th></tr></thead><tbody>' + R.rows + '</tbody></table></div>' + R.btn +
    '<p class="sub" style="margin-top:8px">' + esc(moDepHow) + (week ? ' Voor stortingen van vóór je eerste dagstand tellen de weekmetingen van je hele account.' : '') + ' Bij een opname staat er wat het geld nu waard was geweest. Een streepje: van vóór je eerste metingen, of pas net gestort.</p></section>';
}

// ---------- Rentebesluiten in de grafiek (idee 239) ----------
const LS_RENTE = 'tracker.rentePins';
let moRate = (() => { try { return localStorage.getItem(LS_RENTE) !== '0'; } catch (e) { return true; } })();
// De ECB maakt haar besluit om 14.15 uur bekend, de Fed om 20.00 uur Nederlandse tijd
function moRatePins(pts) {
  if (!moRate) return [];
  const a = pts[0].t, z = Math.min(Date.now(), pts[pts.length - 1].t + (ptSpan(pts) || HOUR));
  return CB_MEETINGS.map(([d, who]) => ({ t: ymd(d) + (who === 'ECB' ? 14.25 : 20) * HOUR, label: 'rentebesluit ' + who + ' ' + fDM.format(ymd(d)) })).filter((x) => x.t >= a && x.t <= z);
}
const moRateBtn = () => '<button type="button" class="mo-rate" data-mo-rate aria-pressed="' + moRate + '"><i aria-hidden="true"></i>' + esc(T('Rentebesluiten')) + '</button>';
document.addEventListener('click', (e) => {
  if (!near(e, '[data-mo-rate]')) return;
  moRate = !moRate;
  try { localStorage.setItem(LS_RENTE, moRate ? '1' : '0'); } catch (err) { /* niet erg */ }
  drawHero('', false);
  const b = /** @type {HTMLElement|null} */ (document.querySelector('[data-mo-rate]'));
  if (b) b.focus({ preventScroll: true });
});

// ---------- Rustig en onrustig weer (idee 236) ----------
// Dezelfde grenzen als de woorden bij de VIX in het marktoverzicht
/** @type {[string, string, number, number][]} */
const MO_WEER = [['Rustig', 'VIX onder 15', 0, 15], ['Gewoon', 'VIX 15 tot 25', 15, 25], ['Onrustig', 'VIX 25 of hoger', 25, Infinity]];
function moWeather(R, vix) {
  return MO_WEER.map(([l, sub, lo, hi]) => {
    const L = R.filter((p) => { const v = vix.get(dayKey(p.t)); return isNum(v) && v >= lo && v < hi; });
    return Object.assign({ l, sub, e: sum(L.map((p) => p.e || 0)) }, meanCi(L.map((p) => p.r)));
  });
}
addTile('an-ret', 'mo-weer', () => {
  const ser = ((data.idx && data.idx.series) || {}).VIXCLS || [], head = 'Rustig en onrustig weer';
  if (!ser.length) return tcTile('weer', head, tcSay('Hiervoor is de VIX nodig, een maat voor hoe onrustig de beurs is. Die komt één keer per dag van FRED.'));
  const W = moWeather(twrReturns(TOTAL), new Map(ser.map(([d, v]) => [dayKey(ymd(d)), v])));
  const ok = W.filter((x) => isNum(x.v)), real = ok.filter((x) => !x.vaag);
  const say = !ok.length ? 'Nog te weinig dagen: een gemiddelde zegt pas iets vanaf ' + OBS_MIN + ' dagen met hetzelfde weer.'
    : real.length ? 'Alleen bij ' + real.map((x) => x.l.toLowerCase() + ' weer').join(' en ') + ' wijkt je gemiddelde dag duidelijk af van nul.' : 'Je gemiddelde dag wijkt bij geen enkel weer duidelijk af van nul: de verschillen kunnen toeval zijn.';
  return tcTile('weer', head, '<p class="small">' + esc(say) + '</p>' + tcTable(['Weer', 'Dagen', 'Samen', 'Gemiddelde dag'], W.map((x) => [esc(x.l) + '<span class="sub">' + esc(x.sub) + '</span>', String(x.n), x.n ? tcE(x.e) : '–',
    isNum(x.v) ? [esc(spct(x.v)) + '<span class="sub">' + esc(spct(x.lo) + ' tot ' + spct(x.hi)) + '</span>', x.vaag ? 'muted' : tone(x.v)] : 'te weinig dagen'])),
    'De VIX is de beweeglijkheid die beleggers in Amerika verwachten. Onder het gemiddelde staat waar het echte gemiddelde met 95% zekerheid ligt; zit nul daartussen, dan is het grijs en kan het toeval zijn. Een hoge VIX komt vaak door dalende koersen, dus hij voorspelt niets. Dagen zonder VIX (vandaag en Amerikaanse vrije dagen) tellen niet mee.');
});

// ---------- Eigen hoofdstukken (idee 240) ----------
// Opslag: prefs.hoofdstukken = [{ id, n, a: 'JJJJ-MM-DD', z: 'JJJJ-MM-DD' of '' voor nu }]
const MO_MAX = 12;
const moChapters = () => (Array.isArray(userPrefs().hoofdstukken) ? userPrefs().hoofdstukken : []).filter((h) => h && h.n && ymd(h.a) != null);
// Orders die vlak na elkaar komen (een pie koopt er veertig in een minuut) zijn samen één moment
const moMoments = (tr) => tr.filter((x, i) => !i || x.t - tr[i - 1].t > 10 * 60000).length;
function moChapter(h) {
  const a = ymd(h.a), end = h.z ? ymd(h.z) + DAY - 1 : Infinity, first = Math.min(M.since || Infinity, M.weeks.length ? M.weeks[0].t : Infinity);
  const S = end > first ? moSteps(Math.max(a, first), end) : null, n = S ? S.r.length : 0;
  const tr = M.tx.trades.filter((x) => x.t >= a && x.t <= end);
  return { h, a, end, late: a < dayStart(first) ? first : null, week: !!(S && S.week), r: n ? moGrow(S.r) : null, vol: n >= OBS_MIN ? stdev(S.r) * Math.sqrt(S.week ? 52 : 252) : null,
    dep: depositsBetween(a - 1, Math.min(end, Date.now())), n: tr.length, k: moMoments(tr) };
}
addTile('an-ret', 'mo-hoofd', () => {
  const L = moChapters().map(moChapter).sort((x, y) => x.a - y.a), head = 'Eigen hoofdstukken', own = !sharedView;
  const today = tcIso(Date.now()), dm = (t) => fDM.format(t) + ' ' + fYear(t);
  const rows = L.map((x) => [esc(x.h.n) + '<span class="sub">' + esc(dm(x.a) + ' tot ' + (x.h.z ? dm(ymd(x.h.z)) : 'nu')) + '</span>' + (own ? '<button type="button" class="linklike small" data-mo-del="' + esc(x.h.id) + '" aria-label="' + esc('Wissen: ' + x.h.n) + '">' + esc(T('Wissen')) + '</button>' : ''),
    isNum(x.r) ? [esc(spct1(x.r)) + (x.late ? '<span class="sub">vanaf ' + esc(fDM.format(x.late)) + '</span>' : ''), tone(x.r)] : '–',
    esc(seur(x.dep)), esc(isNum(x.vol) ? PCT0.format(x.vol) : 'te kort'), esc(String(x.n)) + (x.k < x.n ? '<span class="sub">' + esc(x.k + (x.k === 1 ? ' moment' : ' momenten')) + '</span>' : '')]);
  return tcTile('hoofd', head, (rows.length ? tcTable(['Hoofdstuk', 'Rendement', 'Inleg', 'Onrust', 'Orders'], rows) : tcSay('Geef een periode een naam, bijvoorbeeld “alleen losse aandelen”. Met twee of meer hoofdstukken zie je ze hier naast elkaar.')) +
    (!own ? '' : L.length >= MO_MAX ? '<p class="small muted">Je hebt er ' + MO_MAX + '; wis er een om een nieuw hoofdstuk te maken.</p>'
      : '<form class="plan-inputs mo-form" data-mo-form><label>' + esc(T('Naam')) + '<input name="n" maxlength="40" required></label><label>' + esc(T('Vanaf')) + '<input type="date" name="a" max="' + today + '" required></label>' +
        '<label>' + esc(T('Tot en met (leeg is nu)')) + '<input type="date" name="z" max="' + today + '"></label><button type="submit" class="btn ghost">' + esc(T('Toevoegen')) + '</button></form>'),
    'Rendement is tijdgewogen: je inleg telt niet als winst. ' + (L.some((x) => x.week) ? 'Zonder dagstanden rekent een hoofdstuk met de weekmetingen van je hele account, dus met je vrije saldo erbij. ' : '') +
    'Onrust is hoe sterk de waarde op en neer ging, omgerekend naar een jaar; daarvoor zijn minstens ' + OBS_MIN + ' metingen nodig. Orders binnen tien minuten tellen als één moment. Een kort hoofdstuk zegt weinig.');
});
async function moSaveChapters(list) {
  try { await savePrefs({ hoofdstukken: list }); refresh('analyse'); return true; }
  catch (err) { toastErr(foutTekst('Het hoofdstuk kon niet worden opgeslagen', err, 'Probeer het opnieuw.')); return false; }
}
document.addEventListener('submit', async (e) => {
  const f = /** @type {any} */ (near(e, '[data-mo-form]'));
  if (!f) return;
  e.preventDefault();
  const v = (k) => String(new FormData(f).get(k) || '').trim();
  if (!v('n')) return;
  if (v('z') && v('z') <= v('a')) { toast('De einddatum moet na de begindatum liggen.'); return; }
  if (await moSaveChapters(moChapters().concat({ id: Math.random().toString(36).slice(2, 10), n: v('n'), a: v('a'), z: v('z') }))) toastOk(T('Hoofdstuk toegevoegd.'));
});
document.addEventListener('click', async (e) => {
  const b = near(e, '[data-mo-del]');
  if (!b) return;
  const old = moChapters();
  if (await moSaveChapters(old.filter((h) => h.id !== b.dataset.moDel))) toastUndo(T('Hoofdstuk gewist.'), () => moSaveChapters(old));
});

// ---------- Wat leverde het omzetten op? (idee 241) ----------
// Verkopen met hoogstens een dag ertussen horen bij elkaar, met de aankopen tot drie dagen erna (een weekend telt zo mee).
// Het is omzetten als er veel tegelijk weg ging (drie verkopen, of minstens big euro) en minstens de helft van de
// opbrengst weer belegd werd. worth: wat de stukken van een order nu waard zijn, of null zonder koers.
function moSwitches(trades, worth, big) {
  const G = [];
  trades.filter((x) => x.net > 0).forEach((x) => {
    const g = G[G.length - 1], gap = g ? x.t - g.z : Infinity;
    if (x.side !== 'SELL') { if (gap <= 3 * DAY) g.buy.push(x); } else if (gap <= DAY) { g.sell.push(x); g.z = x.t; } else G.push({ a: x.t, z: x.t, sell: [x], buy: [] });
  });
  const net = (L) => sum(L.map((x) => x.net));
  // Groei van de orders met een bekende koers; die geldt ook voor de rest
  const grow = (L) => { const K = L.map((x) => ({ x, w: worth(x) })).filter((k) => isNum(k.w)); return K.length ? { g: sum(K.map((k) => k.w)) / net(K.map((k) => k.x)), n: K.length } : null; };
  return G.map((g) => {
    const out = net(g.sell), back = Math.min(out, net(g.buy));
    if (!(g.sell.length >= 3 || out >= big) || back < out / 2) return null;
    const s = grow(g.sell), b = grow(g.buy);
    // Wat niet opnieuw belegd werd, bleef als saldo staan
    return Object.assign(g, { out, back, old: s ? out * s.g : null, now: b ? back * b.g + out - back : null, miss: g.sell.length + g.buy.length - (s ? s.n : 0) - (b ? b.n : 0) });
  }).filter(Boolean);
}
const moNames = (L) => { const t = [...new Set(L.map((x) => x.tk))]; return t.slice(0, 3).join(', ') + (t.length > 3 ? ' en ' + (t.length - 3) + ' meer' : ''); };
addTile('an-trade', 'mo-omzet', () => {
  const L = moSwitches(M.tx.trades, (x) => { const e = tbEffect(x, tbLine(x.tk)); return e ? e.worth : null; }, M.accountNow * 0.05).reverse(), head = 'Wat leverde het omzetten op?';
  if (!L.length) return tcTile('omzet', head, tcSay('Verkoop je veel tegelijk (drie verkopen, of minstens 5% van je account) en koop je er binnen drie dagen iets anders voor, dan staan hier beide kanten naast elkaar.'));
  const rows = L.map((g) => { const d = isNum(g.old) && isNum(g.now) ? g.now - g.old : null; return [esc(tcDate(g.a)) + '<span class="sub">' + esc(eur(g.out) + ' omgezet') + '</span>',
    esc(isNum(g.old) ? eur(g.old) : 'geen koers') + '<span class="sub">' + esc(g.sell.length + (g.sell.length === 1 ? ' verkoop: ' : ' verkopen: ') + moNames(g.sell)) + '</span>',
    esc(isNum(g.now) ? eur(g.now) : 'geen koers') + '<span class="sub">' + esc(g.buy.length + (g.buy.length === 1 ? ' aankoop: ' : ' aankopen: ') + moNames(g.buy)) + '</span>', tcE(d)]; });
  return tcTile('omzet', head, tcMore('moOmzet', ['Besluit', 'Niet verkocht: nu', 'Wat je kocht: nu', 'Verschil'], rows, 6),
    'Alle orders van één besluit tellen samen, ook als een pie er tientallen tegelijk plaatste. Kocht je voor meer dan je verkocht, dan telt alleen het deel dat van de verkoop betaald kan zijn; kocht je voor minder, dan staat de rest als saldo mee.' +
    (L.some((g) => g.miss) ? ' Van een paar orders is geen koers bekend; daarvoor rekenen we met de andere van dezelfde kant.' : '') + ' Koersen van nu, zonder dividend. Een terugblik, geen oordeel: je kon dit toen niet weten.');
});

// ---------- Een jaar eerder begonnen (idee 242) ----------
// Elke storting in de maatstaf, shift eerder dan echt, tegen de laatste koers
function moShift(pts, flows, shift) {
  const z = pts[pts.length - 1].v;
  return sum(flows.map((f) => f.v * z / (priceOn(pts, f.t - shift) || pts[0]).v));
}
addTile('an-ret', 'mo-eerder', () => {
  const k = benchPick(), pts = benchPts(k), head = 'Een jaar eerder begonnen', name = benchLabel(k);
  // De koersen gaan ruim een jaar terug: begin bij de eerste week waarvan ook de koers van een jaar eerder bekend is
  const W = M.weeksNow.filter((w) => isNum(w.accountValue) && pts.length && w.t - MO_YEAR >= pts[0].t - 3 * DAY);
  if (!W.length) return tcTile('eerder', head, tcSay('Hiervoor zijn een weekmeting en koersen van je maatstaf (' + name + ') van minstens een jaar nodig.'));
  const flows = W.map((w, i) => ({ t: w.t, v: i ? w.newDeposits || 0 : w.accountValue }));
  const own = moShift(pts, flows, 0), early = moShift(pts, flows, MO_YEAR), S = LR_CRASH[2008], u = S.USD;
  let j = 0;
  for (let i = 0; i + 12 < u.length; i++) if (u[i + 12] / u[i] < u[j + 12] / u[j]) j = i;
  const bad = u[j + 12] / u[j] - 1, mon = (i) => lrMon(new Date(S.from[0], S.from[1] + i, 1).getTime());
  const fig = (l, v, sub) => tbFig(l, eur(v), sub + (v === own ? '' : ', ' + seur(v - own)), v === own ? '' : tone(v - own));
  return tcTile('eerder', head, '<div class="scen-res">' + fig('Op je eigen dagen', own, 'in ' + name) + fig('Een jaar eerder', early, 'het jaar ervoor zoals het was') +
    fig('Een jaar eerder, met een slecht jaar', own * (1 + bad), 'het jaar ervoor zoals in de kredietcrisis') + '</div>',
    'Je account van ' + tcDate(W[0].t) + ' (' + eur(W[0].accountValue) + ') en je stortingen daarna, alsof alles in ' + name + ' zat. Eerder beginnen betekent één jaar extra meedoen, en dat jaar kan ook tegenvallen: van ' + mon(j) + ' tot ' + mon(j + 12) +
    ' daalden Amerikaanse aandelen ' + P1.format(-bad) + ' (OESO, maandgemiddelden). Zonder dividend. Een rekenvoorbeeld, geen advies over wanneer je moet instappen.');
});

// ---------- In één keer of gespreid (idee 243) ----------
// Uit de jaarcijfers van js/43-inkomen.js (Amerikaanse aandelen met dividend) een maandreeks, met binnen elk jaar een
// gelijkmatige groei. Per startmaand de waarde op het moment dat ook de laatste gespreide inleg erin zit (inleg = 1).
// shortcut: geen echte maandcijfers; met een lange maandreeks in plaats van moMonthly worden de uitersten groter
function moMonthly(years) {
  const P = [1];
  years.forEach((r) => { const g = Math.pow(1 + r / 100, 1 / 12); for (let m = 0; m < 12; m++) P.push(P[P.length - 1] * g); });
  return P;
}
function moSpread(P, n) {
  const out = [];
  for (let s = 0; s + n < P.length; s++) {
    let u = 0;
    for (let k = 0; k < n; k++) u += 1 / P[s + k];
    out.push({ s, once: P[s + n] / P[s], spread: P[s + n] * u / n });
  }
  return out;
}
const moSp = { amt: 1200, n: 12 };
addTile('pl-watals', 'mo-spreid', () => {
  const R = moSpread(moMonthly(IK_SP), moSp.n), by = (k) => R.slice().sort((a, b) => a[k] - b[k]), A = by('once'), B = by('spread');
  const at = (L, k, q) => L[Math.min(L.length - 1, Math.floor(q * L.length))][k], win = R.filter((x) => x.once > x.spread).length / R.length;
  const mon = (s) => fMonLong.format(new Date(2000, s % 12, 1)) + ' ' + (IK_Y0 + Math.floor(s / 12));
  const row = (l, a, b, sa, sb) => '<tr><th scope="row">' + esc(l) + '</th>' + [[a, sa], [b, sb]].map(([v, s]) => '<td class="num ' + tone(v - 1) + '">' + esc(ikEur(v * moSp.amt)) + (s ? '<span class="sub">' + esc(s) + '</span>' : '') + '</td>').join('') + '</tr>';
  // Verdeling van het verschil, in stappen van 5% van het bedrag
  const E = [-Infinity, -0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15, Infinity], p = (v) => Math.round(Math.abs(v) * 100);
  const bins = E.slice(1).map((hi, i) => {
    const lo = E[i], c = R.filter((x) => x.once - x.spread > lo && x.once - x.spread <= hi).length, a = Math.min(Math.abs(lo), Math.abs(hi)), z = Math.max(Math.abs(lo), Math.abs(hi));
    return { v: c, color: hi <= 0 ? C.ink2 : C.accent, tip: (hi <= 0 ? 'Gespreid ' : 'In één keer ') + (z === Infinity ? 'meer dan ' + p(a) : p(a) + ' tot ' + p(z)) + '% beter: ' + PCT0.format(c / R.length) + ' van de startmaanden' };
  });
  return ikTile('In één keer of gespreid', '<div class="plan-inputs"><label>' + esc(T('Bedrag')) + '<span class="eur-in">€<input type="number" min="1" max="10000000" step="100" data-mo-sp="amt" value="' + moSp.amt + '"></span></label>' +
    '<label>' + esc(T('Spreiden over (maanden)')) + '<span class="eur-in"><input type="number" min="2" max="36" step="1" data-mo-sp="n" value="' + moSp.n + '"></span></label></div>' +
    '<p class="small" style="margin-top:8px">' + esc('In één keer was beter bij ' + PCT0.format(win) + ' van de startmaanden, gespreid bij ' + PCT0.format(1 - win) + '.' + (B[0].spread > A[0].once ? ' Het slechtste geval was met spreiden minder slecht.' : '')) + '</p>' +
    '<div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">Na ' + moSp.n + ' maanden</th><th scope="col" class="num">In één keer</th><th scope="col" class="num">Gespreid</th></tr></thead><tbody>' +
    row('Slechtste startmaand', A[0].once, B[0].spread, mon(A[0].s), mon(B[0].s)) + row('1 op de 10 was slechter dan', at(A, 'once', 0.1), at(B, 'spread', 0.1)) + row('Middelste (mediaan)', at(A, 'once', 0.5), at(B, 'spread', 0.5)) + row('1 op de 10 was beter dan', at(A, 'once', 0.9), at(B, 'spread', 0.9)) + '</tbody></table></div>' +
    '<h4 class="small" style="margin-top:14px">' + esc(T('Hoe groot was het verschil?')) + '</h4>' + bars(bins, true) + barLabels(['gespreid beter', '', 'in één keer beter']) +
    '<p class="sub" style="margin-top:8px">' + NI.format(R.length) + ' startmaanden sinds ' + IK_Y0 + ', met jaarcijfers van Amerikaanse aandelen en dividend (Damodaran, NYU Stern). Binnen een jaar rekenen we met een gelijkmatige groei; in het echt lagen de uitkomsten per maand verder uit elkaar. Geld dat nog moet worden ingelegd, levert hier niets op. Zonder kosten. Dit laat zien wat er gebeurde, niet wat je moet doen.</p>', true);
});
document.addEventListener('change', (e) => {
  const el = near(e, '[data-mo-sp]');
  if (!el) return;
  const v = Math.round(Number(el.value)), k = el.dataset.moSp || '';
  if (v >= Number(el.min)) moSp[k] = Math.min(v, Number(el.max));
  refresh('plan');
});

Object.assign(EN, { 'Rustig en onrustig weer': 'Calm and stormy markets', 'Eigen hoofdstukken': 'Your own chapters', 'Een jaar eerder begonnen': 'Starting a year earlier', 'Wat leverde het omzetten op?': 'What did switching bring?',
  'In één keer of gespreid': 'All at once or spread out', 'Wat deed elke storting?': 'What did each deposit do?', 'Wat deed dit geld sindsdien?': 'What has this money done since?', 'Alle stortingen': 'All deposits', 'Rentebesluiten': 'Interest rate decisions',
  'Stortingen en opnames per week': 'Deposits and withdrawals per week', 'Spreiden over (maanden)': 'Spread over (months)', 'Hoe groot was het verschil?': 'How big was the difference?', 'Tot en met (leeg is nu)': 'Up to and including (empty is now)',
  'Vanaf': 'From', 'Hoofdstuk toegevoegd.': 'Chapter added.', 'Hoofdstuk gewist.': 'Chapter deleted.', 'Op je eigen dagen': 'On your own days', 'Een jaar eerder': 'A year earlier', 'Een jaar eerder, met een slecht jaar': 'A year earlier, with a bad year' });
