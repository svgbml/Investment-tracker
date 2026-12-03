/* Investeringstracker – cijfers en waardering op de bedrijfspagina.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

Object.assign(EN, {
  'Gebeurtenissen op de koers': 'Events on the price chart', 'Koopchecklist': 'Buying checklist', 'Wat zit er in de koers?': 'What is priced in?',
  'Koers en winst': 'Price and earnings', 'Aantal aandelen per jaar': 'Share count per year', 'Schuld en vrije kasstroom': 'Debt and free cash flow',
  'Meldingen over het bestuur': 'Board changes', 'Jouw stukje bedrijf': 'Your slice of the company', 'Beursklok': 'Market clock',
  'Bedrijf op één A4': 'Company on one page', 'Bedrijfsacties': 'Corporate actions', 'Kwartaalcijfers in het kort': 'Quarterly results in short',
  'Afdrukken of als PDF bewaren': 'Print or save as PDF', 'Antwoorden bewaren': 'Save answers', 'Vragen aanpassen': 'Edit questions', 'Vragen bewaren': 'Save questions',
});
Object.assign(GLOSS, {
  verwatering: ['Verwatering', 'Een bedrijf geeft nieuwe aandelen uit, bijvoorbeeld aan personeel. Jouw deel van het bedrijf wordt dan kleiner. Koopt het bedrijf eigen aandelen terug, dan wordt jouw deel juist groter.'],
  vrijekas: ['Vrije kasstroom', 'Het geld dat binnenkomt uit de gewone bedrijfsvoering, min wat het bedrijf uitgeeft aan gebouwen en machines. Daarmee kan het schuld aflossen, dividend betalen of eigen aandelen kopen.'],
});

const bzSym = (c) => String(M.mk.ok ? M.mk.sym(c.tk) : c.tk).replace(/^~/, '');
const bzFin = (c) => { const f = (data.fin || {})[c.tk]; return isFundC(c) || !f || f.none ? null : f; };
const bzRows = (f, k) => (f && f.series && f.series[k] && f.series[k].rows) || [];
const bzFiled = (c) => (ext2().filings && ext2().filings.per && ext2().filings.per[bzSym(c)]) || {};
const bzDate = (t) => fDM.format(t) + ' ' + new Date(t).getFullYear();
const bzNote = (t) => '<p class="sub" style="margin-top:8px">' + esc(t) + '</p>';
// Vinkje voor een melding van de Worker; geldt voor al je aandelen (prefs.cijferMeld, zie worker/src/cijfers.js)
const bzMeld = (k, label) => (sharedView ? '' : '<label class="check small"><input type="checkbox" data-bz-meld="' + k + '"' + ((userPrefs().cijferMeld || {})[k] ? ' checked' : '') + '> ' + esc(label) + '</label>');
document.addEventListener('change', async (e) => {
  const el = near(e, '[data-bz-meld]');
  if (!el) return;
  try { await savePrefsSafe({ cijferMeld: Object.assign({}, userPrefs().cijferMeld, { [el.dataset.bzMeld]: el.checked }) }); }
  catch (err) { el.checked = !el.checked; toastErr('Opslaan is mislukt: ' + err.message + '.'); }
});

// ---------- 24. Bedrijfsacties ----------
const BZ_ITEMS = { '1.03': 'Faillissement of uitstel van betaling', '2.01': 'Overname of verkoop van een onderdeel afgerond', '3.01': 'Melding over de beursnotering', '5.01': 'Andere eigenaar kreeg de zeggenschap' };
function bzActUrl(F, path) { return F.cik ? 'https://www.sec.gov/Archives/edgar/data/' + F.cik + '/' + path : 'https://www.sec.gov/'; }
function bzActies(c) {
  /** @type {{ t: number, what: string, url?: string }[]} */
  const out = [], F = bzFiled(c);
  const add = (d, what, url) => { const t = ymd(d); if (isNum(t)) out.push({ t, what, url }); };
  const L = ext2().corp || [];
  const mine = new Set([c.tk]);   // ook onder de vorige tickers
  L.slice().reverse().forEach((x) => { if (x.kind === 'naam' && mine.has(x.to)) mine.add(x.from); });
  L.forEach((x) => {
    if (x.kind === 'split' && mine.has(x.ticker)) add(x.day, x.ratio >= 1 ? 'Splitsing: 1 aandeel werd ' + N4.format(x.ratio) : 'Omgekeerde splitsing: ' + N4.format(1 / x.ratio) + ' aandelen werden 1');
    if (x.kind === 'naam' && mine.has(x.to)) add(x.day, 'Ticker ' + x.from + ' werd ' + x.to);
  });
  ((M.ev && M.ev.splits) || []).filter((x) => x.ticker === c.tk).forEach((x) => add(x.date, 'Aangekondigde splitsing: ' + splitRatio(x)));
  (F.names || []).forEach(([d, n]) => add(d, 'Heette tot dan ' + n));
  (F.acts || []).forEach(([d, its, path]) => its.split(',').map((i) => BZ_ITEMS[i.trim()]).filter(Boolean).forEach((w) => add(d, w, bzActUrl(F, path))));
  (F.list || []).filter((x) => /TO-T|TO-I|14D9/.test(x.form)).forEach((x) => add(x.date, capFirst(FORM_NL[x.form] || x.form), x.url));
  return out.sort((a, b) => b.t - a.t);
}
const bzList = (list, n) => '<ol class="tl">' + list.slice(0, n).map((x) => '<li class="tl-i' + (x.t > Date.now() ? ' tl-fut' : '') + '"><span class="tl-d">' + esc(bzDate(x.t)) + '</span><span class="tl-w">' +
  (x.url ? '<a href="' + esc(safeUrl(x.url)) + '" target="_blank" rel="noopener">' + esc(x.what) + '</a>' : esc(x.what)) + '</span></li>').join('') + '</ol>';
function bzActiesTile(c) {
  const L = bzActies(c);
  return L.length ? '<section class="tile pad bz-tl"><h3>' + esc(T('Bedrijfsacties')) + '</h3>' + bzList(L, 12) +
    bzNote('Splitsingen en nieuwe tickers uit je eigen metingen, de rest uit meldingen van het bedrijf bij de SEC.') + '</section>' : '';
}

// ---------- 123. Bestuurswissels ----------
function bzBestuurTile(c) {
  const F = bzFiled(c), L = (F.acts || []).filter((x) => /5\.02/.test(x[1]));
  if (!L.length) return '';
  return '<section class="tile pad bz-tl"><h3>' + esc(T('Meldingen over het bestuur')) + '</h3>' +
    bzList(L.map(([d, , path]) => ({ t: ymd(d), what: 'Wissel of beloning van het bestuur (SEC, Engels)', url: bzActUrl(F, path) })), 6) + bzMeld('bestuur', 'Melding bij een nieuwe, voor al je aandelen') +
    bzNote('Uit onderdeel 5.02 van een 8-K. Dat gaat over een topman of -vrouw of commissaris die komt of gaat, maar soms alleen over hun beloning. Het stuk zelf zegt welke van de twee.') + '</section>';
}

// ---------- 25. Kwartaalcijfers in het kort ----------
// Het laatste kwartaal tegenover hetzelfde kwartaal een jaar eerder (hooguit drie weken verschil in de einddatum)
function bzKwartaal(rows) {
  const L = (rows || [])[(rows || []).length - 1];
  if (!L) return null;
  const was = rows.find((r) => Math.abs(ymd(L[0]) - ymd(r[0]) - 364 * DAY) < 21 * DAY);
  return { d: L[0], v: L[1], was: was ? was[1] : null, g: was && was[1] > 0 ? L[1] / was[1] - 1 : null };
}
function bzKwartaalZin(f) {
  const q = (f && f.q) || {}, r = bzKwartaal(q.rev), n = bzKwartaal(q.net);
  const same = !r || !n || r.d === n.d ? n : null, lead = r || n;
  if (!lead) return '';
  const part = (x, w) => (!x ? '' : w + ' ' + (isNum(x.g) ? spct1(x.g) : isNum(x.was) ? (x.v > 0 ? 'van verlies naar winst' : 'verlies') : 'zonder vergelijking'));
  return 'Kwartaal tot en met ' + bzDate(ymd(lead.d)) + ': ' + [part(r, 'omzet'), part(same, 'nettowinst')].filter(Boolean).join(', ') + ' tegenover hetzelfde kwartaal een jaar eerder.';
}
function bzKwartaalTile(c) {
  const f = bzFin(c), zin = bzKwartaalZin(f);
  if (!zin) return '';
  const rep = (bzFiled(c).list || []).find((x) => /^(10-Q|10-K)$/.test(x.form));
  return '<section class="tile pad"><h3>' + esc(T('Kwartaalcijfers in het kort')) + '</h3><p>' + esc(zin) + '</p>' +
    (rep ? '<p class="small"><a href="' + esc(safeUrl(rep.url)) + '" target="_blank" rel="noopener">' + esc(capFirst(FORM_NL[rep.form]) + ' van ' + bzDate(ymd(rep.date))) + '</a></p>' : '') +
    bzMeld('kw', 'Melding bij nieuwe cijfers, voor al je aandelen') + bzNote('Uit de verslagen bij de SEC. Het vierde kwartaal is het jaar min de eerste negen maanden.') + '</section>';
}

// ---------- 115. Koers met gebeurtenissen ----------
const BZ_LANES = [['buy', 'Koop', 'gain'], ['sell', 'Verkoop', 'loss'], ['div', 'Dividend'], ['earn', 'Cijfers', 'accent'], ['an', 'Analisten'], ['ins', 'Insiders'], ['news', 'Nieuws'], ['act', 'Bedrijf'], ['note', 'Dagboek', 'ink']];
function bzKoers(c) {
  const p = M.mk.ok ? M.mk.prices(bzSym(c)) : [];
  if (p.length > 20) return { pts: p.map((x) => ({ t: x.t, v: x.v })), fmt: (v) => money(v, ((M.mk.prof(bzSym(c))) || {}).currency || 'USD') };
  return { pts: c.watch ? [] : marketSeries(c.tk, 'all'), fmt: eur };
}
function bzEvents(c, pts) {
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t + DAY;
  return timelineEvents(c).concat(bzActies(c).map((x) => ({ t: x.t, kind: 'act', what: x.what, sub: '' }))).filter((e) => e.t >= t0 && e.t <= t1)
    .map((e) => Object.assign({ x: nearestIdx(pts, e.t) / (pts.length - 1) * 100 }, e));
}
function bzLijnTile(c) {
  const K = bzKoers(c);
  if (K.pts.length < 5) return '';
  const ev = bzEvents(c, K.pts);
  if (!ev.length) return '';
  const lanes = BZ_LANES.map(([k, l, col]) => {
    /** @type {{ x: number, n: string[] }[]} */
    const dots = [];   // gebeurtenissen vlak bij elkaar delen één stip
    ev.filter((e) => e.kind === k).sort((a, b) => a.t - b.t).forEach((e) => {
      const txt = fDM.format(e.t) + ': ' + e.what, last = dots[dots.length - 1];
      if (last && e.x - last.x < 2) last.n.push(txt); else dots.push({ x: e.x, n: [txt] });
    });
    return dots.length ? '<span class="bz-k">' + l + '</span><span class="bz-lane">' + dots.map((d) => '<i class="' + (col || '') + '" style="left:' + d.x.toFixed(2) + '%" data-tip="' + esc(d.n.slice(0, 5).join(' · ') + (d.n.length > 5 ? ' en ' + (d.n.length - 5) + ' meer' : '')) + '"></i>').join('') + '</span>' : '';
  }).join('');
  const lines = ev.filter((e) => /^(buy|sell|earn)$/.test(e.kind)).map((e) => '<i style="left:' + e.x.toFixed(2) + '%"></i>').join('');
  return '<section class="tile pad full bz-vol"><h3>' + esc(T('Gebeurtenissen op de koers')) + '</h3><div class="bz-ev"><span></span><div class="bz-c"><div class="chart bz-chart" role="img" aria-label="' + esc('Koers van ' + c.name) + '"></div><div class="bz-v" aria-hidden="true">' + lines + '</div></div>' + lanes + '</div>' +
    '<div class="xlabels bz-x"></div>' + bzNote('Elke stip is een gebeurtenis; wijs hem aan of tik erop. De dunne strepen zijn je eigen orders en kwartaalcijfers. Alles staat ook als lijst in de tijdlijn. Dat twee dingen samenvallen, zegt niet dat het ene door het andere kwam.') + '</section>';
}
function bzLijnDraw(el, c) {
  const K = bzKoers(c);
  lineChart(el.querySelector('.bz-chart'), [{ pts: K.pts, color: C.accent, width: 2.5, fmt: K.fmt }], { zoom: false, xl: el.querySelector('.bz-x'), xcount: 4, xfmt: (t) => fDM.format(t), tfmt: (t) => fD.format(t) });
}

// ---------- 118. Koers en winst in één grafiek ----------
// Winst over vier opeenvolgende kwartalen, per kwartaaleinde
function bzVierKwartalen(rows) {
  return (rows || []).map((r, i) => (i >= 3 && ymd(r[0]) - ymd(rows[i - 3][0]) < 300 * DAY ? { t: ymd(r[0]), v: sum(rows.slice(i - 3, i + 1).map((x) => x[1])) } : null)).filter(Boolean);
}
function bzKoersWinst(pts, rows) {
  const w = bzVierKwartalen(rows);
  const P = w.length ? pts.filter((p) => p.t >= w[0].t) : [];
  if (P.length < 20 || w.some((x) => x.v <= 0)) return null;
  const at = (t) => w.filter((x) => x.t <= t).pop().v;
  const p0 = P[0].v, w0 = at(P[0].t);
  const koers = P.map((p) => ({ t: p.t, v: p.v / p0 * 100 })), winst = P.map((p) => ({ t: p.t, v: at(p.t) / w0 * 100 }));
  const k = koers[koers.length - 1].v / 100, n = winst[winst.length - 1].v / 100;
  return { koers, winst, dk: k - 1, dw: n - 1, dv: k / n - 1 };
}
function bzKoersWinstOf(c) { const f = bzFin(c); return f && f.q ? bzKoersWinst(M.mk.ok ? M.mk.prices(bzSym(c)) : [], f.q.net) : null; }
function bzKoersWinstTile(c) {
  const K = bzKoersWinstOf(c);
  if (!K) {
    const f = bzFin(c);
    return f && f.q && bzVierKwartalen(f.q.net).some((x) => x.v <= 0) ? '<section class="tile pad"><h3>' + esc(T('Koers en winst')) + '</h3><p class="muted">Het bedrijf maakte in deze periode verlies; dan is er geen winst om de koers naast te leggen.</p></section>' : '';
  }
  return '<section class="tile pad full bz-vol"><h3>' + esc(T('Koers en winst')) + '</h3><p><b>' + esc('Koers ' + spct1(K.dk) + ', winst ' + spct1(K.dw) + '.') + '</b> ' +
    esc(Math.abs(K.dv) < 0.03 ? 'Koers en winst liepen ongeveer gelijk op.' : 'De rest is waardering: beleggers betalen nu ' + P1.format(Math.abs(K.dv)) + (K.dv > 0 ? ' meer' : ' minder') + ' voor elke euro winst.') + '</p>' +
    '<div class="chart bz-chart" role="img" aria-label="Koers en winst, begin is 100"></div><div class="xlabels bz-x"></div>' +
    '<div class="legend"><span><i style="background:' + C.accent + '"></i>Koers</span><span><i style="background:' + C.gain + '"></i>Nettowinst over vier kwartalen</span></div>' +
    bzNote('Begin van de grafiek is 100. De winst is die van het hele bedrijf, niet per aandeel, en telt mee vanaf het einde van het kwartaal. Het verslag komt een paar weken later.') + '</section>';
}
function bzKoersWinstDraw(el, c) {
  const K = bzKoersWinstOf(c), host = el.querySelector('.bz-chart');
  if (K && host) lineChart(host, [{ pts: K.koers, color: C.accent, width: 2.5, label: 'Koers', fmt: N1.format }, { pts: K.winst, color: C.gain, width: 2.5, label: 'Winst', fmt: N1.format }], { zoom: false, xl: el.querySelector('.bz-x'), xcount: 4, xfmt: (t) => fDM.format(t), tfmt: (t) => fD.format(t) });
}

// ---------- 117. Wat zit er in de koers? ----------
// Koers = K/W × winst. Na n jaar: koers × (1 + rendement − dividend)^n = eind-K/W × winst × (1 + groei)^n
const bzGroei = (pe, peEnd, r, dy, n) => Math.pow(pe / peEnd, 1 / n) * (1 + r - dy) - 1;
const bzPrijs = { tk: '', r: 8, n: 10, pe: 20 };
function bzPrijsUit(c, V) {
  const g = bzGroei(V.pe, bzPrijs.pe, bzPrijs.r / 100, V.dy || 0, bzPrijs.n);
  const net = bzRows(bzFin(c), 'net'), a = net[0], b = net[net.length - 1];
  const was = a && b && a[1] > 0 && b[1] > 0 && b[0] - a[0] >= 2 ? Math.pow(b[1] / a[1], 1 / (b[0] - a[0])) - 1 : null;
  return '<p><b>' + esc('Dan ' + (g >= 0 ? 'moet de winst per aandeel ' + bzPrijs.n + ' jaar lang met ' + P1.format(g) + ' per jaar groeien.' : 'mag de winst per aandeel ' + bzPrijs.n + ' jaar lang met ' + P1.format(-g) + ' per jaar dalen.')) + '</b></p>' +
    (isNum(was) ? '<p class="small">' + esc('De nettowinst ging van ' + a[0] + ' tot ' + b[0] + ' met gemiddeld ' + spct1(was) + ' per jaar.') + '</p>' : '');
}
function bzPrijsTile(c) {
  if (isFundC(c)) return '';
  const V = valuationOf(c);
  if (!isNum(V.pe)) return '';
  if (V.pe <= 0) return '<section class="tile pad"><h3>' + esc(T('Wat zit er in de koers?')) + '</h3><p class="muted">Het bedrijf maakt verlies; dan is niet te zeggen welke winstgroei bij de koers hoort.</p></section>';
  if (bzPrijs.tk !== c.tk) Object.assign(bzPrijs, { tk: c.tk, r: 8, n: 10, pe: Math.round(Math.max(8, Math.min(40, V.secPe || V.avgPe || 18))) });
  const s = (k, l, lo, hi, u) => '<label>' + l + '<span class="wi-slide"><input type="range" min="' + lo + '" max="' + hi + '" step="1" value="' + bzPrijs[k] + '" data-bz-s="' + k + '" data-tk="' + esc(c.tk) + '"><output>' + bzPrijs[k] + u + '</output></span></label>';
  return '<section class="tile pad"><h3>' + esc(T('Wat zit er in de koers?')) + '</h3><div class="bz-sl">' + s('r', 'Rendement dat je wilt, per jaar', 0, 20, '%') + s('n', 'Aantal jaar', 3, 20, ' jaar') + s('pe', 'Koers-winstverhouding daarna', 5, 60, '') + '</div>' +
    '<div class="bz-uit" aria-live="polite">' + bzPrijsUit(c, V) + '</div>' +
    bzNote('Nu betaal je ' + N1.format(V.pe) + ' keer de jaarwinst' + (V.dy >= 0.0005 ? ' en krijg je ' + P1.format(V.dy) + ' dividend per jaar' : '') + '. Een rekensom met jouw aannames: hij zegt niet of die groei er komt.') + '</section>';
}
document.addEventListener('input', (e) => {
  const el = near(e, '[data-bz-s]');
  if (!el) return;
  bzPrijs[el.dataset.bzS] = Number(el.value);
  el.nextElementSibling.textContent = el.value + { r: '%', n: ' jaar', pe: '' }[el.dataset.bzS];
  const c = M.byTk.get(el.dataset.tk) || watchPseudo(el.dataset.tk);
  el.closest('section').querySelector('.bz-uit').innerHTML = bzPrijsUit(c, valuationOf(c));
});

// ---------- 119. Verwatering en inkoop ----------
const bzBars = (rows, fmt, color) => bars(rows.map(([y, v]) => ({ v, color: v < 0 ? C.loss : color, tip: y + ': ' + fmt(v) })), true) + barLabels(rows.map((r) => r[0]));
function bzAandelenTile(c) {
  const rows = bzRows(bzFin(c), 'shr');
  if (rows.length < 2) return '';
  const a = rows[0], p = rows[rows.length - 2], b = rows[rows.length - 1], d = b[1] / a[1] - 1, n = (v) => bigNum(v, 'stuks');
  return '<section class="tile pad"><h3>' + esc(T('Aantal aandelen per jaar')) + '</h3><p>' + esc(Math.abs(d) < 0.005 ? 'Sinds ' + a[0] + ' bleef het aantal aandelen ongeveer gelijk.'
    : 'Sinds ' + a[0] + (d > 0 ? ' kwam er ' : ' verdween er ') + P1.format(Math.abs(d)) + (d > 0 ? ' aan aandelen bij: jouw deel van het bedrijf werd kleiner.' : ' van de aandelen: het bedrijf kocht meer in dan het uitgaf, en jouw deel werd groter.')) + '</p>' +
    bzBars(rows, n, C.soft) + rawKv([['Aandelen in ' + b[0], n(b[1])], [trm('Verandering in een jaar', 'verwatering'), spct1(b[1] / p[1] - 1)]]) +
    bzNote('Gemiddeld over het jaar, met opties meegeteld, uit de jaarverslagen bij de SEC. Splitsingen zijn eruit gerekend.') + '</section>';
}

// ---------- 120. Schuld en vrije kasstroom ----------
function bzKasRows(f) { const x = new Map(bzRows(f, 'capex')); return bzRows(f, 'ocf').filter((r) => x.has(r[0])).map(([y, v]) => [y, v - Math.abs(x.get(y))]); }
function bzSchuldTile(c) {
  const f = bzFin(c), kas = bzKasRows(f), debt = bzRows(f, 'debt');
  if (!kas.length && !debt.length) return '';
  const u = (kas.length ? f.series.ocf : f.series.debt).unit, n = (v) => bigNum(v, u), K = kas[kas.length - 1], D = debt[debt.length - 1];
  return '<section class="tile pad"><h3>' + esc(T('Schuld en vrije kasstroom')) + '</h3>' +
    (kas.length ? '<p class="small">' + trm('Vrije kasstroom', 'vrijekas') + '</p>' + bzBars(kas, n, C.gain) : '') + (debt.length ? '<p class="small" style="margin-top:12px">Langlopende schuld</p>' + bzBars(debt, n, C.soft) : '') +
    kvList([['Vrije kasstroom' + (K ? ' ' + K[0] : ''), K ? n(K[1]) : 'niet bekend'], ['Langlopende schuld' + (D ? ' eind ' + D[0] : ''), D ? n(D[1]) : 'niet bekend'],
      ['Schuld in jaren vrije kasstroom', K && D && K[1] > 0 ? N1.format(D[1] / K[1]) : '–']]) +
    bzNote('Uit de jaarverslagen bij de SEC. Kortlopende schuld en geld op de bank tellen niet mee.') + '</section>';
}

// ---------- 128. Jouw stukje bedrijf ----------
function bzDeel(value, mc, cur, usd) { return value > 0 && mc > 0 && (cur === 'EUR' || (cur === 'USD' && usd > 0)) ? value * (cur === 'USD' ? usd : 1) / mc : null; }
function bzStukjeTile(c) {
  const p = M.mk.ok && !isFundC(c) ? M.mk.profOf(c.tk) : null, fx = [...fxMap()].sort((a, b) => a[0].localeCompare(b[0])).pop(), usd = fx ? fx[1] : 0;
  const deel = p ? bzDeel(c.value, p.marketCap, p.currency, usd) : null;
  if (!isNum(deel)) return '';
  const f = bzFin(c), L = (k) => { const r = bzRows(f, k).slice(-1)[0], u = r && f.series[k].unit; return r && (u === 'EUR' || (u === 'USD' && usd)) ? [r[0], r[1] / (u === 'USD' ? usd : 1) * deel] : null; };
  const rev = L('rev'), net = L('net'), mld = deel * 1e9;
  return '<section class="tile pad"><h3>' + esc(T('Jouw stukje bedrijf')) + '</h3><p><b>' + esc('Van elk miljard dat dit bedrijf omzet, is ' + (mld >= 0.01 ? eur(mld) : 'minder dan een cent') + ' van jou.') + '</b></p>' +
    kvList([['Jouw deel van het bedrijf', '1 op ' + NI.format(1 / deel)]].concat(rev ? [['Jouw deel van de omzet in ' + rev[0], eur(rev[1])]] : [], net ? [['Jouw deel van de nettowinst in ' + net[0], seur(net[1]), tone(net[1])]] : [])) +
    bzNote('Je positie gedeeld door de beurswaarde. Een rekensom: het bedrijf keert dit niet aan je uit.') + '</section>';
}

// ---------- 129. Beursklok ----------
// Gecontroleerd op 3 december 2026 bij NYSE, London Stock Exchange en Euronext (halve dagen daar: tijd uit 2021); Xetra december 2026 uit een zoekresultaat. Een halve dag heeft een eigen
// sluitingstijd; leeg: de beurs sluit eerder, maar heeft de tijd nog niet genoemd. Elk jaar aanvullen.
const BZ_TOT = 2027;
const BZ_KERST = { '2026-12-25': 'Eerste kerstdag', '2027-01-01': 'Nieuwjaarsdag', '2027-03-26': 'Goede Vrijdag' };
const BZ_BEURS = {
  US: { n: 'New York (NYSE en Nasdaq)', tz: 'America/New_York', o: '09:30', c: '16:00', half: { '2026-12-24': '13:00', '2027-11-26': '13:00' },
    vrij: Object.assign({ '2027-01-18': 'Martin Luther King-dag', '2027-02-15': 'Presidents’ Day', '2027-05-31': 'Memorial Day', '2027-06-18': 'Juneteenth', '2027-07-05': 'Onafhankelijkheidsdag', '2027-09-06': 'Labor Day', '2027-11-25': 'Thanksgiving', '2027-12-24': 'Kerst' }, BZ_KERST) },
  LN: { n: 'Londen', tz: 'Europe/London', o: '08:00', c: '16:30', half: { '2026-12-24': '12:30', '2026-12-31': '12:30', '2027-12-24': '12:30', '2027-12-31': '12:30' },
    vrij: Object.assign({ '2026-12-28': 'Tweede kerstdag', '2027-03-29': 'Tweede paasdag', '2027-05-03': 'Bank holiday', '2027-05-31': 'Bank holiday', '2027-08-30': 'Bank holiday', '2027-12-27': 'Kerst', '2027-12-28': 'Tweede kerstdag' }, BZ_KERST) },
  EN: { n: 'Euronext (Amsterdam, Parijs, Brussel, Lissabon)', tz: 'Europe/Amsterdam', o: '09:00', c: '17:30', half: { '2026-12-24': '14:05', '2026-12-31': '14:05', '2027-12-24': '14:05', '2027-12-31': '14:05' },
    vrij: Object.assign({ '2027-03-29': 'Tweede paasdag' }, BZ_KERST) },
  GY: { n: 'Frankfurt (Xetra)', tz: 'Europe/Berlin', o: '09:00', c: '17:30', half: { '2026-12-30': '', '2027-12-30': '' },
    vrij: Object.assign({ '2026-12-24': 'Kerstavond', '2026-12-31': 'Oudjaarsdag', '2027-03-29': 'Tweede paasdag', '2027-12-24': 'Kerstavond', '2027-12-31': 'Oudjaarsdag' }, BZ_KERST) },
};
function bzBeursVan(c) {
  const x = (data.posExtra || {})[c.tk] || {}, t = x.t212 || c.t212 || '', cur = x.cur || c.cur, ex = (x.figi && x.figi.ex) || [];
  if (/_US_EQ$/.test(t)) return 'US';
  const m = /([a-z])_EQ$/.exec(t);
  if (m) return { l: 'LN', a: 'EN', p: 'EN', d: 'GY' }[m[1]] || null;
  if (cur === 'USD') return 'US';
  if (cur === 'GBX' || cur === 'GBP') return 'LN';
  return cur !== 'EUR' ? null : ex.some((e) => /^(NA|FP|BB|PL)$/.test(e)) ? 'EN' : ex.includes('GY') ? 'GY' : null;
}
// Tijdstip van 'uu:mm' op een dag in de tijdzone van de beurs
function bzTijd(day, hm, tz) {
  const u = Date.parse(day + 'T' + hm + ':00Z'), p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(u).forEach((x) => { p[x.type] = x.value; });
  return u - (Date.parse(p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':00Z') - u);
}
function bzStand(X, now) {
  const day0 = new Intl.DateTimeFormat('en-CA', { timeZone: X.tz }).format(now);
  for (let i = 0; i < 12; i++) {
    const day = new Date(Date.parse(day0) + i * DAY).toISOString().slice(0, 10), wd = new Date(day).getUTCDay();
    if (wd === 0 || wd === 6 || X.vrij[day]) continue;
    const o = bzTijd(day, X.o, X.tz), c = bzTijd(day, X.half[day] || X.c, X.tz);
    if (now < o) return { open: false, t: o, day };
    if (now < c) return { open: true, t: c, day };
  }
  return null;
}
function bzKlokBody(k, now) {
  const X = BZ_BEURS[k], S = bzStand(X, now);
  const min = S ? Math.ceil((S.t - now) / 60e3) : 0, over = min < 60 ? min + ' min' : min < 1440 ? Math.floor(min / 60) + ' uur en ' + min % 60 + ' min' : Math.floor(min / 1440) + (min < 2880 ? ' dag en ' : ' dagen en ') + Math.floor(min % 1440 / 60) + ' uur';
  const hm = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: X.tz }).format(now);
  const soon = Object.entries(X.vrij).map(([d, n]) => [d, n + ', dicht']).concat(Object.entries(X.half).map(([d, t]) => [d, t ? 'sluit om ' + t + ' (tijd daar)' : 'sluit eerder; de tijd volgt nog']))
    .filter(([d]) => d >= today).sort((a, b) => a[0].localeCompare(b[0])).slice(0, 4);
  return '<p class="v big">' + (S && S.open ? 'Open' : 'Dicht') + '</p><p>' + esc(S ? (S.open ? 'Sluit over ' : 'Opent over ') + over + ' (' + hm.format(S.t) + ' jouw tijd).' : '') + '</p>' +
    (soon.length ? kvList(soon.map(([d, n]) => [fD.format(ymd(d)) + ' ' + d.slice(0, 4), n])) : '<p class="small muted">Geen feestdagen meer bekend.</p>');
}
function bzKlokTile(c) {
  const k = bzBeursVan(c);
  if (!k) return '<section class="tile pad"><h3>' + esc(T('Beursklok')) + '</h3><p class="muted">Van de beurs van dit aandeel kent de tracker de openingstijden niet.</p></section>';
  return '<section class="tile pad"><h3>' + esc(T('Beursklok')) + '</h3><p class="small muted">' + esc(BZ_BEURS[k].n) + '</p><div class="bz-klok">' + bzKlokBody(k, Date.now()) + '</div>' +
    bzNote((new Date().getFullYear() > BZ_TOT ? 'Let op: de feestdagen zijn niet bijgewerkt. ' : '') + 'De gewone handelsuren, zonder de handel ervoor en erna. Feestdagen ingevuld tot en met ' + BZ_TOT + '; sluitingstijden op halve dagen kunnen afwijken.') + '</section>';
}
function bzKlokDraw(el, c) {
  const k = bzBeursVan(c), box = el.querySelector('.bz-klok');
  if (!k || !box) return;
  const id = setInterval(() => { if (box.isConnected) box.innerHTML = bzKlokBody(k, Date.now()); else clearInterval(id); }, 60e3);
}

// ---------- 116. Koopchecklist ----------
// Vragen: prefs.koopVragen [[nummer, tekst]] (zie koopVragen in 22-handel-extra.js); antwoorden: prefs.koopCheck per ticker
const BZ_A = [['ja', 'Ja'], ['nee', 'Nee'], ['weet', 'Weet ik niet']];
function bzCheckTile(c) {
  if (sharedView) return '';
  const Q = koopVragen(), S = (userPrefs().koopCheck || {})[c.tk] || {}, A = S.a || {};
  return '<section class="tile pad full" data-bz-check="' + esc(c.tk) + '"><h3>' + esc(T('Koopchecklist')) + '</h3><p class="small muted">Je eigen vragen om na te lopen vóór je (bij)koopt.</p><div class="sc-qs">' +
    Q.map(([id, q]) => '<div class="sc-q"><p class="small"><b>' + esc(q) + '</b></p><div class="seg light" role="group" aria-label="' + esc(q) + '">' +
      BZ_A.map(([v, l]) => '<button type="button" data-bz-a="' + esc(id) + '" data-v="' + v + '" aria-pressed="' + (A[id] === v) + '">' + l + '</button>').join('') + '</div></div>').join('') + '</div>' +
    '<div class="plan-actions" style="margin-top:10px"><button type="button" class="btn primary" data-bz-save>' + esc(T('Antwoorden bewaren')) + '</button><span class="small plan-status" role="status">' + (S.d ? 'Laatst bewaard op ' + esc(bzDate(ymd(S.d))) : '') + '</span></div>' +
    '<details class="bz-q"><summary>' + esc(T('Vragen aanpassen')) + '</summary><label class="small">Eén vraag per regel, hooguit 10<textarea rows="6" maxlength="1500">' + esc(Q.map((x) => x[1]).join('\n')) + '</textarea></label>' +
    '<button type="button" class="btn ghost" data-bz-qsave>' + esc(T('Vragen bewaren')) + '</button></details>' +
    bzNote('Er komt geen score of advies uit. De vragen staan ook in het orderscherm als je koopt.') + '</section>';
}
// Een vraag die gelijk blijft, houdt zijn nummer en dus zijn antwoorden; een nieuwe of gewijzigde vraag krijgt een nieuw nummer
function bzVragen(text, old) {
  let n = Math.max(0, ...old.map((x) => Number(x[0]) || 0));
  return [...new Set(String(text).split('\n').map((s) => s.trim().slice(0, 150)).filter(Boolean))].slice(0, 10).map((q) => old.find((x) => x[1] === q) || [++n, q]);
}
document.addEventListener('click', async (e) => {
  const box = near(e, '[data-bz-check]');
  if (!box) return;
  const a = near(e, '[data-bz-a]'), save = near(e, '[data-bz-save]'), qs = near(e, '[data-bz-qsave]');
  if (a) { a.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === a && a.getAttribute('aria-pressed') !== 'true'))); return; }
  if (!save && !qs) return;
  const st = box.querySelector('[role="status"]');
  const ans = {};
  box.querySelectorAll('[data-bz-a][aria-pressed="true"]').forEach((b) => { const el = /** @type {HTMLElement} */ (b); ans[el.dataset.bzA] = el.dataset.v; });
  const patch = save ? { koopCheck: Object.fromEntries(Object.entries(Object.assign({}, userPrefs().koopCheck, { [box.dataset.bzCheck]: { d: today10(), a: ans } })).sort((x, y) => y[1].d.localeCompare(x[1].d)).slice(0, 40)) }
    : { koopVragen: bzVragen(box.querySelector('textarea').value, koopVragen()) };
  st.textContent = 'Bezig met opslaan…';
  try { await savePrefsSafe(patch); renderDetail(false); toastOk('Opgeslagen.'); } catch (err) { st.textContent = 'Opslaan is mislukt: ' + err.message + '.'; }
});

// ---------- 130. Bedrijf op één A4 ----------
function bzA4Tile() {
  return '<section class="tile pad"><h3>' + esc(T('Bedrijf op één A4')) + '</h3><p class="muted small">De belangrijkste cijfers, je notities en de laatste gebeurtenissen op één blad.</p><button type="button" class="btn ghost" data-bz-a4>' + esc(T('Afdrukken of als PDF bewaren')) + '</button></section>';
}
function bzA4Html(c) {
  const V = valuationOf(c), f = bzFin(c), p = M.mk.ok ? M.mk.profOf(c.tk) : null, rev = bzRows(f, 'rev').slice(-1)[0], net = bzRows(f, 'net').slice(-1)[0], doel = myTargetOf(c.tk);
  const S = (userPrefs().koopCheck || {})[c.tk];
  const notes = posDiaryOf(c.tk).map(([d, t]) => ({ t: ymd(d), what: t })).concat((M.tx && M.tx.byTk.get(c.tk) || []).filter((x) => notesMap()[noteKey(x)]).map((x) => ({ t: x.t, what: 'Bij de aankoop: ' + notesMap()[noteKey(x)] }))).sort((a, b) => b.t - a.t);
  const ul = (L, n) => '<ul>' + L.slice(0, n).map((x) => '<li><b>' + esc(bzDate(x.t)) + '</b> ' + esc(String(x.what).slice(0, 180)) + '</li>').join('') + '</ul>';
  const ev = timelineEvents(c).filter((x) => x.kind !== 'note' && x.t <= Date.now());
  return '<div class="print-doc bz-a4"><p class="print-k">Investeringstracker</p><h1>' + esc(c.name) + '</h1><p class="print-sub">' + esc(bdMeta(c) + '. Gemaakt op ' + bzDate(Date.now()) + '.') + '</p>' +
    kvList([['Koers per aandeel', c.qty ? eur(c.value / c.qty) : '–'], ['Waarde van je positie', eur(c.value) + (isNum(c.weight) ? ' (' + P1.format(c.weight) + ')' : '')], ['Resultaat sinds aankoop', isNum(c.unreal) ? seur(c.unreal) + ' (' + spct1(c.resultPct) + ')' : '–'],
      ['Beurswaarde', p ? mcap(p.marketCap, p.currency) : '–'], ['Koers-winstverhouding', isNum(V.pe) && V.pe > 0 ? N1.format(V.pe) : '–'], ['Dividendrendement', isNum(V.dy) ? P2.format(V.dy) : '–'],
      ['Omzet' + (rev ? ' ' + rev[0] : ''), rev ? bigNum(rev[1], f.series.rev.unit) : '–'], ['Nettowinst' + (net ? ' ' + net[0] : ''), net ? bigNum(net[1], f.series.net.unit) : '–'], ['Je eigen koersdoel', isNum(doel) ? money(doel, c.cur || 'EUR') : '–']]) +
    (bzKwartaalZin(f) ? '<p>' + esc(bzKwartaalZin(f)) + '</p>' : '') +
    '<h2>Je notities</h2>' + (notes.length ? ul(notes, 7) : '<p>Nog niets genoteerd.</p>') +
    (S && S.a ? '<h2>Koopchecklist (' + esc(bzDate(ymd(S.d))) + ')</h2><ul>' + koopVragen().filter((q) => S.a[q[0]]).map((q) => '<li>' + esc(q[1]) + ' <b>' + esc((BZ_A.find((x) => x[0] === S.a[q[0]]) || ['', ''])[1]) + '</b></li>').join('') + '</ul>' : '') +
    (ev.length ? '<h2>Laatste gebeurtenissen</h2>' + ul(ev, 7) : '') + '<p class="print-sub">Eigen overzicht, geen beleggingsadvies.</p></div>';
}
document.addEventListener('click', (e) => {
  if (!near(e, '[data-bz-a4]')) return;
  const c = M.byTk.get(ui.detail);
  if (!c) return;
  $('print-area').innerHTML = bzA4Html(c);
  document.body.classList.add('printing');   // 'afterprint' in 07-onderzoek.js ruimt op
  setTimeout(() => window.print(), 50);
});

// ---------- Plaatsen: op de bedrijfspagina, en wat zonder positie kan ook op de pagina van een volgaandeel ----------
[['bd-koers', 'bz-lijn', bzLijnTile, bzLijnDraw, 1], ['bd-koers', 'bz-klok', bzKlokTile, bzKlokDraw, 1],
  ['bd-nieuws', 'bz-kwartaal', bzKwartaalTile, null, 1], ['bd-nieuws', 'bz-bestuur', bzBestuurTile, null, 1],
  ['bd-waardering', 'bz-kw', bzKoersWinstTile, bzKoersWinstDraw, 1], ['bd-waardering', 'bz-prijs', bzPrijsTile, null, 1], ['bd-waardering', 'bz-aandelen', bzAandelenTile, null, 1], ['bd-waardering', 'bz-schuld', bzSchuldTile, null, 1],
  ['bd-positie', 'bz-stukje', bzStukjeTile, null, 0], ['bd-profiel', 'bz-acties', bzActiesTile, null, 1],
  ['bd-notitie', 'bz-check', bzCheckTile, null, 1], ['bd-notitie', 'bz-a4', bzA4Tile, null, 0],
].forEach(([slot, id, html, draw, volg]) => {
  addTile(slot, id, html, draw || undefined);
  if (volg) addTile('volg', id + '-v', html, draw || undefined);
});
