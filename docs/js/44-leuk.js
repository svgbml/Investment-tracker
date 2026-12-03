/* Investeringstracker – luchtige tegels op het overzicht (ideeën 65, 184, 210, 211, 212, 214, 215, 216 en 217).
 * Twee tegels: "Klein bericht van vandaag" (losse regels) en "Verzameling" (één ding tegelijk, met tabs). Per apparaat
 * is elk onderdeel aan of uit te zetten; standaard staan alleen de rustigste aan. Niets hier viert rendement.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

Object.assign(EN, {
  'Klein bericht van vandaag': 'Small note of the day', 'Verzameling': 'Collection', 'Kiezen wat je hier ziet': 'Choose what you see here',
  'Begrip van de dag': 'Term of the day', 'Beursweer': 'Market weather', 'Eigen munteenheid': 'Your own currency', 'Groeiboom': 'Growing tree',
  'Geduld': 'Patience', 'Jaar in pixels': 'Year in pixels', 'Kaart van de maand': 'Card of the month', 'Beursbingo': 'Market bingo', 'Krant': 'Newspaper',
  'Achtergrond voor je telefoon': 'Phone wallpaper', 'Als afbeelding opslaan': 'Save as image',
});

// [sleutel, naam, uitleg, standaard aan]
const LK_LINES = [['begrip', 'Begrip van de dag', 'één uitleg uit de begrippenlijst', true], ['weer', 'Beursweer', 'hoe onrustig de dag was', false], ['munt', 'Eigen munteenheid', 'je dagresultaat in bijvoorbeeld koffie', false]];
const LK_TABS = [['boom', 'Groeiboom', 'groeit met je inleg en dividend', true], ['geduld', 'Geduld', 'badges voor rustig blijven zitten', true], ['krant', 'Krant', 'een voorpagina als je een doel haalt', false],
  ['pixels', 'Jaar in pixels', 'elke dag één blokje', false], ['kaart', 'Kaart van de maand', 'een tekening uit de cijfers van de maand', false], ['bingo', 'Beursbingo', 'een kaart per jaar', false]];
const LS_LK = 'tracker.leuk';
// on: { sleutel: true/false }, tab, unit: [naam, prijs], bingo: { jaar: [aangevinkt] }
const lk = (() => { try { return JSON.parse(localStorage.getItem(LS_LK) || '{}') || {}; } catch (e) { return {}; } })();
const lkSave = () => { try { localStorage.setItem(LS_LK, JSON.stringify(lk)); } catch (e) { /* niet erg */ } };
// In de voorbeeldweergave staat alles aan, zodat bezoekers zien wat er is
const lkOn = (x) => (lk.on && x[0] in lk.on ? lk.on[x[0]] : x[3] || demo);
const lkView = { year: null, month: null };
// Vaste toevalsreeks uit een tekst: dezelfde maand of hetzelfde jaar geeft altijd dezelfde tekening
function lkRnd(text) {
  let s = 2166136261;
  for (const c of String(text)) s = Math.imul(s ^ c.charCodeAt(0), 16777619) >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const lkSvg = (w, h, body, label, cls) => '<svg class="' + (cls || 'lk-svg') + '" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="' + esc(label) + '">' + body + '</svg>';
const lkMonth = (t) => fMonLong.format(t) + ' ' + new Date(t).getFullYear();

// ---------- Begrip van de dag (idee 184) ----------
function lkTerm(day) {
  // De sleutel met het hoogste lot van vandaag: nieuwe begrippen erbij veranderen de keuze van vandaag zelden
  return Object.keys(GLOSS).map((k) => ({ k, r: lkRnd(day + k)() })).sort((a, b) => b.r - a.r)[0].k;
}
function lkBegrip() {
  const g = GLOSS[lkTerm(dayKey(Date.now()))];
  return '<b>' + esc(g[0]) + '</b><p>' + esc(g[1]) + '</p>';
}

// ---------- Beursweer (idee 214): naar de grootte van de beweging, niet naar winst of verlies ----------
const LK_SKY = {
  zon: ['Zonnig', 'een rustige dag', '<circle cx="24" cy="24" r="9"/><path d="M24 5v6M24 37v6M5 24h6M37 24h6M11 11l4 4M33 33l4 4M37 11l-4 4M15 33l-4 4"/>'],
  wolk: ['Licht bewolkt', 'een gewone dag', '<path d="M14 35h20a8 8 0 0 0 1-16 11 11 0 0 0-21-2 9 9 0 0 0 0 18z"/>'],
  bui: ['Wisselvallig', 'meer beweging dan gewoonlijk', '<path d="M14 29h20a8 8 0 0 0 1-16 11 11 0 0 0-21-2 9 9 0 0 0 0 18z"/><path d="M16 35l-2 6M25 35l-2 6M34 35l-2 6"/>'],
  storm: ['Storm', 'veel meer beweging dan gewoonlijk', '<path d="M14 27h20a8 8 0 0 0 1-16 11 11 0 0 0-21-2 9 9 0 0 0 0 18z"/><path d="M26 29l-6 8h8l-5 8"/>'],
};
// Beweging tegenover de middelste dag van het afgelopen halfjaar
function lkSky(moves) {
  const a = moves.map((x) => Math.abs(x));
  const last = a[a.length - 1], ref = a.slice(0, -1).slice(-125).sort((x, y) => x - y);
  if (ref.length < 10) return null;
  const mid = ref[Math.floor(ref.length / 2)] || 0.0001, f = last / mid;
  return { key: f < 0.8 ? 'zon' : f < 1.8 ? 'wolk' : f < 3 ? 'bui' : 'storm', last, mid, same: ref.filter((x) => x >= last).length, n: ref.length };
}
function lkWeer() {
  const R = dailyReturns(TOTAL), W = lkSky(R.map((x) => x.pct));
  if (!W) return '<p class="muted">Na tien dagen met metingen staat hier het weerbericht.</p>';
  const S = LK_SKY[W.key], day = R[R.length - 1].t;
  return '<svg class="lk-sky" viewBox="0 0 48 48" aria-hidden="true">' + S[2] + '</svg><b>' + esc(S[0]) + '</b>, ' + esc(S[1] + ' (' + fDM.format(day) + ')') +
    '<p>' + esc('Je beleggingen bewogen ' + P1.format(W.last) + '; op een doorsneedag is dat ' + P1.format(W.mid) + '. Zo veel of meer kwam op ' + W.same + ' van de laatste ' + W.n + ' dagen voor.') + '</p>';
}

// ---------- Je eigen munteenheid (idee 212) ----------
const lkUnit = () => (Array.isArray(lk.unit) && lk.unit[1] > 0 ? lk.unit : ['koppen koffie', 3.5]);
function lkMunt() {
  const [what, price] = lkUnit(), v = M.tot.change;
  const n = isNum(v) ? Math.abs(v) / price : null;
  return '<b>' + esc(n == null ? 'Nog geen dagresultaat' : (hideAmounts ? HIDDEN : N1.format(n)) + ' ' + what + (v < 0 ? ' minder' : ' meer')) + '</b>' +
    '<p>' + esc('Zo veel veranderde de waarde van je beleggingen ' + M.dayWord + '. Morgen is het weer anders.') + '</p>' +
    '<div class="lk-form"><label>Wat<input type="text" maxlength="30" data-lk-unit="0" value="' + esc(what) + '"></label><label>Prijs per stuk in euro<input type="number" min="0.1" step="0.1" data-lk-unit="1" value="' + esc(String(price)) + '"></label></div>';
}

// ---------- Groeiboom (idee 65): groeit alleen met inleg en dividend ----------
function lkTreeModel() {
  const dep = M.weeksNow.filter((w) => isNum(w.newDeposits) && w.newDeposits > 0);
  const first = M.weeks[0] && isNum(M.weeks[0].netDeposits) ? Math.max(0, M.weeks[0].netDeposits - (M.weeks[0].newDeposits || 0)) : 0;
  const inleg = first + sum(dep.map((w) => w.newDeposits)), div = M.ev.received.length;
  // Elke verdubbeling van de inleg geeft een laag takken erbij
  return { inleg, div, level: Math.max(1, Math.min(7, Math.floor(Math.log2(Math.max(1, inleg / 100))) + 1)) };
}
function lkBoom() {
  const B = lkTreeModel();
  if (!(B.inleg > 0)) return '<p class="muted">Na je eerste storting begint hier een boom te groeien.</p>';
  const rnd = lkRnd('boom');
  let wood = '';
  const tips = [];
  const branch = (x, y, a, len, d) => {
    const x2 = x + Math.cos(a) * len, y2 = y - Math.sin(a) * len;
    wood += '<path d="M' + x.toFixed(1) + ' ' + y.toFixed(1) + 'L' + x2.toFixed(1) + ' ' + y2.toFixed(1) + '" stroke-width="' + (1 + d * 1.3).toFixed(1) + '"/>';
    if (d <= 1) { tips.push([x2, y2]); return; }
    const n = rnd() < 0.25 ? 3 : 2;
    for (let i = 0; i < n; i++) branch(x2, y2, a + (i - (n - 1) / 2) * 0.62 + (rnd() - 0.5) * 0.3, len * (0.72 + rnd() * 0.12), d - 1);
  };
  branch(160, 226, Math.PI / 2, 26 + B.level * 5, B.level);
  const leaf = tips.map(([x, y]) => '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + (5 + rnd() * 3).toFixed(1) + '"/>').join('');
  const step = Math.max(1, Math.floor(tips.length / Math.max(1, Math.min(B.div, 24))));
  const fruit = tips.filter((_, i) => i % step === 0).slice(0, Math.min(B.div, 24)).map(([x, y]) => '<circle cx="' + x.toFixed(1) + '" cy="' + (y + 5).toFixed(1) + '" r="3.4"/>').join('');
  return lkSvg(320, 240, '<path class="lk-ground" d="M20 227q140 -8 280 0"/><g class="lk-wood">' + wood + '</g><g class="lk-leaf">' + leaf + '</g><g class="lk-fruit">' + fruit + '</g>',
    'Boom met ' + B.level + ' lagen takken en ' + Math.min(B.div, tips.length, 24) + ' vruchten') +
    '<p class="sub">' + esc(eur(B.inleg) + ' ingelegd en ' + B.div + ' keer dividend. Elke verdubbeling van je inleg geeft een laag takken, elk dividend een vrucht. Koersen tellen niet mee, dus de boom krimpt nooit.') + '</p>';
}

// ---------- Geduldbadges (idee 210) ----------
// Een uitgezeten daling: minstens 10% onder een top en later weer op die top, zonder tussendoor te verkopen
function lkSatOut(pts, sells) {
  let peak = null, deep = 0, n = 0;
  pts.forEach((p) => {
    if (!peak || p.v >= peak.v) {
      if (peak && deep <= -0.1 && !sells.some((t) => t > peak.t && t < p.t)) n++;
      peak = p; deep = 0;
    } else deep = Math.min(deep, p.v / peak.v - 1);
  });
  return n;
}
function lkBadges() {
  const now = Date.now(), start = investStart() || now;
  const sells = M.tx.sells.map((x) => x.t), lastSell = sells.length ? Math.max(...sells) : start;
  const calm = Math.floor((now - lastSell) / DAY);
  const trades = M.tx.trades.map((x) => x.t), quiet = trades.length ? trades.concat(now).sort((a, b) => a - b).reduce((b, t, i, l) => Math.max(b, i ? (t - l[i - 1]) / DAY : 0), 0) : 0;
  const held = M.companies.filter((c) => isNum(c.since)).sort((a, b) => a.since - b.since)[0];
  const years = held ? (now - held.since) / YEAR_MS : 0;
  const sat = lkSatOut(twrSeries(TOTAL).filter((p) => isNum(p.v)), sells);
  return [
    ['Een jaar niet verkocht', calm >= 365, calm >= 365 ? 'laatste verkoop ' + daysLk(calm) + ' geleden' : daysLk(calm) + ' van de 365 dagen'],
    ['Een daling uitgezeten', sat > 0, sat ? sat + ' keer een daling van 10% of meer afgewacht' : 'nog geen daling van 10% die weer is ingehaald'],
    ['Drie maanden niets gedaan', quiet >= 90, 'langste rust: ' + daysLk(Math.floor(quiet))],
    ['Vijf jaar hetzelfde aandeel', years >= 5, held ? held.tk + ', ' + N1.format(years) + ' jaar in bezit' : 'nog geen aankoopdatum bekend'],
  ];
}
const daysLk = (n) => NI.format(n) + (n === 1 ? ' dag' : ' dagen');
function lkGeduld() {
  return '<ul class="lk-badges">' + lkBadges().map(([name, ok, sub]) => '<li class="' + (ok ? 'ok' : '') + '"><svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="17"/>' + (ok ? '<path d="M13 21l5 5 10-11"/>' : '<path d="M20 11v9l6 4"/>') + '</svg>' +
    '<span><b>' + esc(name) + '</b><span class="sub">' + esc((ok ? 'Behaald: ' : 'Nog niet: ') + sub) + '</span></span></li>').join('') + '</ul>' +
    '<p class="sub">Er is geen badge voor rendement. Verkopen kan net zo goed een verstandige keuze zijn.</p>';
}

// ---------- Jaar in pixels (idee 211) ----------
const lkYears = () => [...new Set(dailyReturns(TOTAL).map((p) => new Date(p.t).getFullYear()))].sort((a, b) => b - a);
// Twaalf kolommen (maanden) van 31 blokjes. Hetzelfde plaatje op het scherm, als telefoonachtergrond en als poster.
function lkPixels(Y, w, h, full) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d'), css = getComputedStyle(document.documentElement), v = (n) => css.getPropertyValue(n).trim();
  g.fillStyle = v('--page'); g.fillRect(0, 0, w, h);
  const by = new Map(dailyReturns(TOTAL).map((p) => [dayKey(p.t), p.pct]));
  const top = full ? h * 0.27 : 0, bot = full ? h * 0.12 : 0, side = full ? w * 0.08 : 0;
  const cw = (w - 2 * side) / 12, ch = (h - top - bot) / 31, s = Math.min(cw, ch) * 0.86;
  for (let m = 0; m < 12; m++) for (let d = 1; d <= new Date(Y, m + 1, 0).getDate(); d++) {
    const p = by.get(Y + '-' + (m + 1) + '-' + d);
    g.globalAlpha = p == null ? 1 : Math.abs(p) < 0.004 ? 0.35 : Math.abs(p) < 0.012 ? 0.65 : 1;
    g.fillStyle = p == null ? v('--rule') : p >= 0 ? v('--gain') : v('--loss');
    g.fillRect(side + m * cw + (cw - s) / 2, top + (d - 1) * ch + (ch - s) / 2, s, s);
  }
  g.globalAlpha = 1;
  if (full) { g.fillStyle = v('--ink'); g.textAlign = 'center'; g.font = '700 ' + Math.round(w * 0.07) + 'px Inter, system-ui, sans-serif'; g.fillText(String(Y), w / 2, h - bot * 0.45); }
  return cv;
}
const lkYear = () => { const ys = lkYears(); return ys.includes(lkView.year) ? lkView.year : ys[0]; };
function lkPix() {
  const ys = lkYears(), Y = lkYear();
  if (!Y) return '<p class="muted">Na de eerste dagen met metingen verschijnen hier je blokjes.</p>';
  const n = dailyReturns(TOTAL).filter((p) => new Date(p.t).getFullYear() === Y);
  return (ys.length > 1 ? '<div class="seg light" role="group" aria-label="Jaar">' + ys.slice(0, 4).map((y) => '<button type="button" data-lk-year="' + y + '" aria-pressed="' + (y === Y) + '">' + y + '</button>').join('') + '</div>' : '') +
    '<div class="lk-pix" data-lk-pix></div><p class="sub">' + esc('Elke kolom is een maand, elk blokje een dag. Groen: ' + n.filter((p) => p.pct >= 0).length + ' dagen omhoog, rood: ' + n.filter((p) => p.pct < 0).length + ' omlaag; feller is meer beweging. Grijs: geen meting.') + '</p>' +
    '<div class="plan-actions"><button type="button" class="btn ghost" data-lk-png="telefoon">' + esc(T('Achtergrond voor je telefoon')) + '</button><button type="button" class="btn ghost" data-lk-png="poster">Poster</button></div>';
}

// ---------- Kaart van de maand (idee 215) ----------
function lkMonths() {
  const by = new Map();
  dailyReturns(TOTAL).forEach((p) => { const k = monKey(p.t); if (!by.has(k)) by.set(k, []); by.get(k).push(p); });
  return [...by].filter(([, l]) => l.length >= 5).map(([k, l]) => ({ k, t: l[0].t, l })).reverse();
}
function lkCard(m) {
  const rnd = lkRnd(m.k), mv = m.l.map((p) => Math.abs(p.pct)), avg = sum(mv) / mv.length;
  const inM = (t) => monKey(t) === m.k;
  const div = M.ev.received.filter((d) => inM(d.t)).length, dep = M.weeksNow.filter((w) => inM(w.t) && w.newDeposits > 0).length;
  const wild = m.l.reduce((b, p) => (Math.abs(p.pct) > Math.abs(b.pct) ? p : b));
  const name = avg < 0.004 ? 'De stille maand' : avg < 0.008 ? 'De kalme maand' : avg < 0.014 ? 'De hobbelige maand' : 'De woelige maand';
  // Heuvels: hoe onrustiger de week, hoe hoger de top. Sterren: dividend. Vogels: weken met een storting.
  const hill = (base, k, cls) => { let d = 'M0 ' + base; for (let i = 0; i <= 8; i++) { const x = i * 40, j = Math.min(mv.length - 1, Math.floor(i / 8 * (mv.length - 1))); d += ' L' + x + ' ' + (base - 10 - Math.min(70, mv[j] * k) - rnd() * 8).toFixed(0); } return '<path class="' + cls + '" d="' + d + ' L320 ' + base + 'z"/>'; };
  let sky = '<circle class="lk-sun" cx="' + (50 + rnd() * 220).toFixed(0) + '" cy="' + (36 + rnd() * 24).toFixed(0) + '" r="15"/>';
  for (let i = 0; i < Math.min(div, 12); i++) sky += '<circle class="lk-star" cx="' + (12 + rnd() * 296).toFixed(0) + '" cy="' + (10 + rnd() * 60).toFixed(0) + '" r="2.4"/>';
  for (let i = 0; i < dep; i++) { const x = 30 + rnd() * 240, y = 60 + rnd() * 26; sky += '<path class="lk-bird" d="M' + x.toFixed(0) + ' ' + y.toFixed(0) + 'q5 -7 9 0q5 -7 9 0"/>'; }
  return { name, div, dep, wild, n: m.l.length, svg: lkSvg(320, 180, '<rect class="lk-air" width="320" height="180"/>' + sky + hill(180, 2600, 'lk-hill1') + hill(180, 1200, 'lk-hill2'), name + ', ' + lkMonth(m.t)) };
}
function lkKaart() {
  const ms = lkMonths();
  if (!ms.length) return '<p class="muted">Na vijf dagen met metingen in een maand krijg je hier je eerste kaart.</p>';
  const i = Math.max(0, ms.findIndex((m) => m.k === lkView.month)), K = lkCard(ms[i]);
  const nav = (j, label, sign) => '<button type="button" class="btn ghost" data-lk-month="' + (ms[j] ? ms[j].k : '') + '"' + (ms[j] ? '' : ' disabled') + ' aria-label="' + label + '">' + sign + '</button>';
  return '<div class="lk-card">' + K.svg + '<b>' + esc(K.name) + '</b><span class="sub">' + esc(lkMonth(ms[i].t)) + '</span></div>' +
    kvList([['Dagen gemeten', String(K.n)], ['Onrustigste dag', fDM.format(K.wild.t) + ' (' + P1.format(Math.abs(K.wild.pct)) + ')'], ['Dividend (sterren)', K.div + ' keer'], ['Weken met een storting (vogels)', String(K.dep)]]) +
    '<div class="lk-nav">' + nav(i + 1, 'Vorige maand', '‹') + '<span class="sub">kaart ' + (ms.length - i) + ' van ' + ms.length + '</span>' + nav(i - 1, 'Volgende maand', '›') + '</div>';
}

// ---------- Beursbingo (idee 216) ----------
// Met een functie: de tracker vinkt het zelf aan. De rest vink je zelf aan als je het ziet.
/** @type {[string, ((y: number) => boolean)?][]} */
const LK_BINGO = [
  ['Rentebesluit'], ['Splitsing', (y) => (M.ev.splits || []).some((x) => new Date(x.t).getFullYear() === y)], ['Saaie week', (y) => lkWeeks(y).some((w) => w < 0.004)], ['Onrustige week', (y) => lkWeeks(y).some((w) => w > 0.012)],
  ['Dividend binnen', (y) => M.ev.received.some((d) => new Date(d.t).getFullYear() === y)], ['Maand met drie keer dividend', (y) => { const n = {}; M.ev.received.filter((d) => new Date(d.t).getFullYear() === y).forEach((d) => { n[monKey(d.t)] = (n[monKey(d.t)] || 0) + 1; }); return Object.values(n).some((x) => x >= 3); }],
  ['Drie dagen op rij omlaag', (y) => lkRun(y, -1) >= 3], ['Vijf dagen op rij omhoog', (y) => lkRun(y, 1) >= 5], ['Dag zonder beweging', (y) => lkDays(y).some((p) => Math.abs(p.pct) < 0.0005)],
  ['Inflatie in het journaal'], ['Nieuwe topman of topvrouw'], ['“Beter dan verwacht”'], ['Beurs dicht op een werkdag'], ['Gerucht ontkend'], ['Een jaar op rij gespaard', () => depositStreak().streak >= 12],
  ['Iemand vraagt om een tip'], ['Verkiezingen'], ['Storing bij een broker'], ['Woord “ongekend” in een kop'], ['Een dag niet gekeken'], ['Overname aangekondigd'], ['Beursgang'],
];
const lkDays = (y) => dailyReturns(TOTAL).filter((p) => new Date(p.t).getFullYear() === y);
// Gemiddelde beweging per volle week (vijf meetdagen)
function lkWeeks(y) {
  const by = new Map();
  lkDays(y).forEach((p) => { const k = Math.floor((p.t / DAY + 3) / 7); if (!by.has(k)) by.set(k, []); by.get(k).push(Math.abs(p.pct)); });
  return [...by.values()].filter((l) => l.length >= 4).map((l) => sum(l) / l.length);
}
function lkRun(y, sign) { let n = 0, best = 0; lkDays(y).forEach((p) => { n = p.pct * sign > 0 ? n + 1 : 0; best = Math.max(best, n); }); return best; }
const lkBingoOf = (y) => { const r = lkRnd('bingo' + y); return LK_BINGO.map((x) => ({ x, r: r() })).sort((a, b) => a.r - b.r).slice(0, 16).map((o) => o.x); };
// Volle rijen, kolommen en diagonalen op een kaart van vier bij vier
function lkLines(on) {
  const q = [0, 1, 2, 3], L = q.map((r) => q.map((c) => r * 4 + c)).concat(q.map((c) => q.map((r) => r * 4 + c)), [q.map((i) => i * 5), q.map((i) => 3 + i * 3)]);
  return L.filter((l) => l.every((i) => on[i])).length;
}
function lkBingo() {
  const y = new Date().getFullYear(), mine = (lk.bingo && lk.bingo[y]) || [];
  const cells = lkBingoOf(y).map(([name, auto]) => ({ name, auto: !!(auto && auto(y)), on: !!(auto && auto(y)) || mine.includes(name) }));
  const n = lkLines(cells.map((c) => c.on));
  return '<div class="lk-bingo" role="group" aria-label="Bingokaart ' + y + '">' + cells.map((c) => '<button type="button" data-lk-bingo="' + esc(c.name) + '" aria-pressed="' + c.on + '"' + (c.auto ? ' disabled' : '') + '>' + esc(c.name) + '</button>').join('') + '</div>' +
    '<p class="sub">' + esc('Kaart van ' + y + ': ' + cells.filter((c) => c.on).length + ' van 16 vakjes' + (n ? ', ' + n + (n === 1 ? ' volle rij' : ' volle rijen') : '') + '. Wat de tracker zelf ziet, staat al aan; tik op de rest als je het tegenkomt.') + '</p>';
}

// ---------- Mijlpaalkrant (idee 217) ----------
// De dag waarop een doel voor het laatst van "nog niet" naar "gehaald" ging
function lkReached(pts, target) {
  let t = null;
  pts.forEach((p) => { if (p.v < target) t = null; else if (t == null) t = p.t; });
  return t;
}
function lkNews() {
  const pts = M.weeks.filter((w) => isNum(w.accountValue)).map((w) => ({ t: w.t, v: w.accountValue }));
  if (isNum(M.accountNow)) pts.push({ t: M.lastT || Date.now(), v: M.accountNow });
  const out = goalsOf().filter((g) => g.target > 0 && g.share > 0).map((g) => ({ title: 'Doel gehaald: ' + g.name, t: lkReached(pts, g.target / (g.share / 100)), text: 'Het potje voor ' + g.name + ' is vol: ' + eur(g.target) + '.' }));
  homeMilestones().filter((x) => x.done).forEach((x) => out.push({ title: x.title, t: x.t, text: x.sub.charAt(0).toUpperCase() + x.sub.slice(1) + '.' }));
  return out.filter((x) => isNum(x.t)).sort((a, b) => b.t - a.t);
}
// Vers: hoogstens drie dagen oud; dan staat de krant vooraan
const lkFresh = () => { const n = lkNews()[0]; return !!n && Date.now() - n.t < 3 * DAY; };
function lkKrant() {
  const all = lkNews(), N = all[0];
  if (!N) return '<p class="muted">Op de dag dat je een doel haalt, verschijnt hier een voorpagina. Doelen stel je in bij <a href="#plannen">Plannen</a>.</p>';
  const start = investStart(), R = dailyReturns(TOTAL).filter((p) => p.t <= N.t + DAY), W = lkSky(R.map((p) => p.pct));
  return '<article class="lk-krant"><header><b>De Spaarbode</b><span>' + esc(fD.format(N.t) + ' ' + new Date(N.t).getFullYear()) + '</span></header><h4>' + esc(N.title) + '</h4><p class="lk-lead">' + esc(N.text) + '</p><div class="lk-cols">' +
    '<p><b>Hoe het zover kwam</b> ' + esc((start ? 'Het begon in ' + lkMonth(start) + '. ' : '') + 'Tot nu toe is er ' + eur(lkTreeModel().inleg) + ' ingelegd.') + '</p>' +
    '<p><b>Het weer</b> ' + esc(W ? LK_SKY[W.key][0] + ': ' + LK_SKY[W.key][1] + '.' : 'Geen metingen van die dag.') + '</p>' +
    (all[1] ? '<p><b>Eerder in deze krant</b> ' + esc(all[1].title + ' (' + lkMonth(all[1].t) + ').') + '</p>' : '') + '</div></article>';
}

// ---------- De twee tegels ----------
const LK_DRAW = { begrip: lkBegrip, weer: lkWeer, munt: lkMunt, boom: lkBoom, geduld: lkGeduld, krant: lkKrant, pixels: lkPix, kaart: lkKaart, bingo: lkBingo };
function lkLinesTile() {
  const rows = LK_LINES.filter(lkOn);
  return '<section class="tile pad lk-tile"><h3>' + esc(T('Klein bericht van vandaag')) + '</h3>' +
    rows.map(([k, name]) => '<div class="lk-row"><span class="lk-k">' + esc(T(name)) + '</span>' + LK_DRAW[k]() + '</div>').join('') +
    '<details class="lk-pick"' + (lkView.pick ? ' open' : '') + '><summary>' + esc(T('Kiezen wat je hier ziet')) + '</summary>' + LK_LINES.concat(LK_TABS).map((x) =>
      '<label class="check small"><input type="checkbox" data-lk-on="' + x[0] + '"' + (lkOn(x) ? ' checked' : '') + '> <span><b>' + esc(T(x[1])) + '</b> ' + esc(x[2]) + '</span></label>').join('') +
    '<p class="sub">Deze keuze geldt alleen op dit apparaat.</p></details></section>';
}
const lkTab = (tabs) => (tabs.find((x) => x[0] === lkView.tab) || (lkFresh() && tabs.find((x) => x[0] === 'krant')) || tabs.find((x) => x[0] === lk.tab) || tabs[0])[0];
function lkTabsTile() {
  const tabs = LK_TABS.filter(lkOn);
  if (!tabs.length) return '';
  const cur = lkTab(tabs);
  return '<section class="tile pad lk-tile"><h3>' + esc(T('Verzameling')) + '</h3>' +
    (tabs.length > 1 ? '<div class="seg light wrap" role="group" aria-label="' + esc(T('Verzameling')) + '">' + tabs.map(([k, name]) => '<button type="button" data-lk-tab="' + k + '" aria-pressed="' + (k === cur) + '">' + esc(T(name)) + '</button>').join('') + '</div>' : '') +
    '<div class="lk-body">' + LK_DRAW[cur]() + '</div></section>';
}
addTile('home', 'lk-vandaag', lkLinesTile);
addTile('home', 'lk-verzameling', lkTabsTile, (el) => {
  const host = el.querySelector('[data-lk-pix]');
  if (!host) return;
  const cv = lkPixels(lkYear(), 720, 1240, false);
  cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', 'Elke dag van ' + lkYear() + ' als blokje');
  host.replaceChildren(cv);
});

document.addEventListener('click', (e) => {
  const tab = near(e, '[data-lk-tab]'), yr = near(e, '[data-lk-year]'), mo = near(e, '[data-lk-month]'), bi = near(e, '[data-lk-bingo]'), png = near(e, '[data-lk-png]');
  const pick = near(e, '.lk-pick > summary');
  if (pick) { lkView.pick = !(/** @type {any} */ (pick.parentElement).open); return; }
  if (png) {
    const size = png.dataset.lkPng === 'poster' ? [2480, 3508] : [1170, 2532];
    lkPixels(lkYear(), size[0], size[1], true).toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'jaar-in-pixels-' + lkYear() + '.png'; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    });
    return;
  }
  if (tab) { lk.tab = lkView.tab = tab.dataset.lkTab; lkSave(); }
  else if (yr) lkView.year = Number(yr.dataset.lkYear);
  else if (mo) lkView.month = mo.dataset.lkMonth;
  else if (bi) {
    const y = new Date().getFullYear(), l = ((lk.bingo || {})[y] || []), n = bi.dataset.lkBingo;
    lk.bingo = { [y]: l.includes(n) ? l.filter((x) => x !== n) : l.concat(n) }; lkSave();
  } else return;
  // De knop waarop je tikte bestaat na het tekenen opnieuw: de focus daarheen terug
  const b = tab || yr || mo || bi, at = [...b.attributes].find((x) => x.name.startsWith('data-lk-'));
  refresh('home-slot');
  const again = /** @type {HTMLElement} */ (document.querySelector('[' + at.name + '="' + CSS.escape(at.value) + '"]'));
  if (again) { again.focus({ preventScroll: true }); again.scrollIntoView({ block: 'nearest', inline: 'center' }); }
});
document.addEventListener('change', (e) => {
  const on = near(e, '[data-lk-on]'), un = near(e, '[data-lk-unit]');
  if (on) lk.on = Object.assign({}, lk.on, { [on.dataset.lkOn]: on.checked });
  else if (un) {
    const u = lkUnit().slice(), v = un.value.trim();
    if (un.dataset.lkUnit === '1') { if (Number(v) > 0) u[1] = Number(v); } else if (v) u[0] = v;
    lk.unit = u;
  } else return;
  lkSave();
  refresh('home-slot');
  const again = /** @type {HTMLElement} */ (on && document.querySelector('[data-lk-on="' + on.dataset.lkOn + '"]'));
  if (again) again.focus({ preventScroll: true });
});
