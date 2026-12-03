/* Investeringstracker – bedrijfspagina: tijdlijn per positie, "waarom beweegt dit vandaag?", de week in drie zinnen
 * en wat verkochte stukken nu waard zouden zijn (ideeën 9, 10, 11 en 20 uit ideeen.md)
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

const TL_MAX = 30;

// ---------- Tijdlijn per positie (idee 9) ----------
// Alles wat er over dit aandeel bekend is op één lijn, nieuwste bovenaan: je aan- en verkopen, dividend, kwartaalcijfers,
// analisten, insiders, nieuws en je eigen dagboek. Niets nieuws opgehaald: dezelfde gegevens als de losse tegels.
function timelineEvents(c) {
  /** @type {{ t: number, kind: string, what: string, sub: string, url?: string }[]} */
  const ev = [];
  const R = (data.research || {})[c.tk] || {};
  const notes = notesMap();
  (M.tx && M.tx.byTk.get(c.tk) || []).filter((x) => !x.kind || x.kind === 'TRADE').forEach((x) => {
    const nt = x.side === 'BUY' ? notes[noteKey(x)] : null;
    ev.push({ t: x.t, kind: x.side === 'SELL' ? 'sell' : 'buy', what: (x.side === 'SELL' ? 'Verkocht' : 'Gekocht') + ': ' + N4.format(x.qty) + ' voor ' + eur(Math.abs(x.net || 0)) + (x.side === 'SELL' && x.realised ? ', resultaat ' + seur(x.realised) : ''), sub: nt || '' });
  });
  if (M.ev && M.ev.loaded) {
    M.ev.received.filter((d) => d.ticker === c.tk && isNum(d.t)).forEach((d) => ev.push({ t: d.t, kind: 'div', what: 'Dividend ontvangen: ' + eur(Number(d.amount) || 0), sub: isNum(Number(d.perShare)) && d.perShare ? N4.format(d.perShare) + ' per aandeel' : '' }));
    const dv = M.ev.divs.find((x) => x.tk === c.tk);
    if (dv && isNum(dv.t)) ev.push({ t: dv.t, kind: 'div', what: 'Dividend aangekondigd' + (isNum(dv.amount) ? ': ' + N4.format(dv.amount) + ' per aandeel' : ''), sub: dv.t > Date.now() ? 'komt nog' : '' });
    const e = M.ev.earn.find((x) => x.tk === c.tk);
    if (e && isNum(e.t)) ev.push({ t: e.t, kind: 'earn', what: 'Kwartaalcijfers verwacht', sub: e.t > Date.now() ? whenText(e.t) : '' });
  }
  (R.eps || []).forEach((x) => {
    const t = ymd(x.period);
    if (!isNum(t)) return;
    ev.push({ t, kind: 'earn', what: 'Kwartaalcijfers' + (isNum(x.actual) ? ': winst per aandeel ' + N2.format(x.actual) : ''), sub: isNum(x.pct) ? (x.pct >= 0 ? 'boven' : 'onder') + ' de verwachting (' + spct1(x.pct) + ')' : '' });
  });
  // Analisten: een verschuiving van minstens 5 procentpunt in het deel dat kopen adviseert, maand op maand
  const rec = (R.rec || []).slice().reverse();
  const share = (r) => { const t = (r.sb || 0) + (r.b || 0) + (r.h || 0) + (r.s || 0) + (r.ss || 0); return t ? ((r.sb || 0) + (r.b || 0)) / t : null; };
  rec.forEach((r, i) => {
    if (!i) return;
    const a = share(rec[i - 1]), b = share(r), t = ymd(r.period);
    if (isNum(a) && isNum(b) && isNum(t) && Math.abs(b - a) >= 0.05) ev.push({ t, kind: 'an', what: 'Analisten ' + (b > a ? 'positiever' : 'negatiever'), sub: P0f(a) + ' → ' + P0f(b) + ' adviseert kopen' });
  });
  (R.insider || []).slice(0, 8).forEach((x) => {
    const t = ymd(x.date);
    if (!isNum(t) || !isNum(x.change) || !x.change) return;
    ev.push({ t, kind: 'ins', what: 'Insider ' + (x.change > 0 ? 'kocht' : 'verkocht') + ' ' + Math.round(Math.abs(x.change)).toLocaleString(LOCALE) + ' aandelen', sub: x.name || '' });
  });
  // Nieuws gebundeld: hetzelfde bericht bij meerdere bronnen staat er één keer, met de bronnen erbij
  const news = (R.news || []).map((n) => Object.assign({ tk: c.tk }, n)).concat((data.newsFlash || []).filter((n) => n.tk === c.tk))
    .filter((n) => isNum(n.t) && n.headline).sort((a, b) => b.t - a.t);
  const cl = typeof newsClusters === 'function' ? newsClusters(news) : news.map((n) => ({ lead: n, items: [n], sources: [n.source].filter(Boolean) }));
  cl.slice(0, 8).forEach((x) => {
    const n = x.lead, k = x.items.find((i) => i.kind) || {};
    ev.push({ t: n.t, kind: 'news', what: n.headline, url: n.url,
      sub: [k.kind === 'official' ? 'officieel' : k.kind === 'rumour' ? 'gerucht' : '', x.sources.slice(0, 4).join(', ') + (x.sources.length > 4 ? ' en ' + (x.sources.length - 4) + ' meer' : '')].filter(Boolean).join(', ') });
  });
  posDiaryOf(c.tk).forEach(([d, txt]) => { const t = ymd(d); if (isNum(t)) ev.push({ t, kind: 'note', what: txt, sub: 'dagboek' }); });
  return ev.sort((a, b) => b.t - a.t);
}
const TL_KINDS = { buy: 'Koop', sell: 'Verkoop', div: 'Dividend', earn: 'Cijfers', an: 'Analisten', ins: 'Insider', news: 'Nieuws', note: 'Dagboek' };
function timelineTile(c) {
  const ev = timelineEvents(c);
  if (!ev.length) return '';
  const now = Date.now();
  const list = ev.slice(0, TL_MAX).map((e) => {
    const body = e.url ? '<a href="' + esc(safeUrl(e.url)) + '" target="_blank" rel="noopener">' + esc(e.what) + '</a>' : esc(e.what);
    return '<li class="tl-i tl-' + e.kind + (e.t > now ? ' tl-fut' : '') + '"><span class="tl-d">' + esc(fD.format(e.t) + ' ' + new Date(e.t).getFullYear()) + '</span>' +
      '<span class="tl-k">' + esc(TL_KINDS[e.kind] || '') + '</span><span class="tl-w">' + body + (e.sub ? '<span class="tl-s">' + esc(e.sub) + '</span>' : '') + '</span></li>';
  }).join('');
  return '<section class="tile pad full tl-tile"><h3>Tijdlijn</h3><ol class="tl">' + list + '</ol>' +
    (ev.length > TL_MAX ? '<p class="sub">De nieuwste ' + TL_MAX + ' van ' + ev.length + ' gebeurtenissen.</p>' : '') +
    '<p class="sub" style="margin-top:6px">Uit je orders, dividenden, de agenda, analisten, insiders, nieuws en je dagboek. Wat er niet is (bijvoorbeeld zonder nieuwsbron), staat er niet.</p></section>';
}

// ---------- "Waarom beweegt dit vandaag?" (idee 10) ----------
// Eén zin: de beweging tegenover je portefeuille en de markt, en of er in de laatste 24 uur nieuws, cijfers of een
// analistenwijziging was. Geen verklaring, alleen wat er naast elkaar gebeurde.
function whyTodayLine(c) {
  if (!isNum(c.changePct)) return '';
  const mv = moversModel();
  const parts = [];
  const vs = [];
  if (isNum(M.tot.changePct)) vs.push('je portefeuille ' + spct(M.tot.changePct));
  if (mv.bench && isNum(mv.bench.c.changePct) && mv.bench.c.tk !== c.tk) vs.push('de markt ' + spct(mv.bench.c.changePct));
  const ref = mv.bench && isNum(mv.bench.c.changePct) && mv.bench.c.tk !== c.tk ? mv.bench.c.changePct : M.tot.changePct;
  let lead = capFirst(M.dayWord) + ' ' + spct(c.changePct);
  if (isNum(ref)) {
    const d = (c.changePct - ref) * 100;
    lead += Math.abs(d) < 0.3 ? ', ongeveer gelijk met ' : ', ' + N1.format(Math.abs(d)) + ' procentpunt ' + (d > 0 ? 'beter' : 'slechter') + ' dan ';
    lead += vs.join(' en ');
  }
  parts.push(lead + '.');
  const R = (data.research || {})[c.tk] || {};
  const since = (M.lastT || Date.now()) - DAY;
  const news = (R.news || []).concat((data.newsFlash || []).filter((n) => n.tk === c.tk)).filter((n) => isNum(n.t) && n.t >= since).sort((a, b) => b.t - a.t);
  const le = M.ev && M.ev.lastEarn ? M.ev.lastEarn.get(c.tk) : null;
  const earn = le && isNum(le.t) && le.t >= since - DAY;
  const rec = (R.rec || [])[0];
  const recNew = rec && isNum(ymd(rec.period)) && ymd(rec.period) >= since - 2 * DAY;
  const what = [];
  if (earn) what.push('kwartaalcijfers (' + fDM.format(le.t) + ')');
  if (news.length) what.push(news.length + (news.length === 1 ? ' nieuwsbericht (“' : ' nieuwsberichten, waaronder “') + news[0].headline + '”' + (news.length === 1 ? ')' : ''));
  if (recNew) what.push('een nieuwe stand van de analisten');
  parts.push(what.length ? 'In de laatste 24 uur: ' + what.join('; ') + '.' : 'Geen nieuws, cijfers of analistenwijziging in de laatste 24 uur.');
  return '<p class="bd-why">' + esc(parts.join(' ')) + '</p>';
}
const capFirst = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

// ---------- De week in drie zinnen (idee 20) ----------
// De drie belangrijkste berichten van de afgelopen zeven dagen, gekozen op het aantal bronnen dat erover schreef,
// officiële status en hoe uitgesproken de toon is. Zonder AI-dienst: alleen koppen, bundels en de toonlijst.
function weekNews(c) {
  const R = (data.research || {})[c.tk] || {};
  const since = (M.lastT || Date.now()) - 7 * DAY;
  const items = (R.news || []).map((n) => Object.assign({ tk: c.tk }, n)).concat((data.newsFlash || []).filter((n) => n.tk === c.tk))
    .filter((n) => isNum(n.t) && n.t >= since && n.headline).sort((a, b) => b.t - a.t);
  const cl = typeof newsClusters === 'function' ? newsClusters(items) : items.map((n) => ({ lead: n, items: [n], sources: [n.source].filter(Boolean) }));
  return cl.map((x) => {
    const off = x.items.some((n) => n.kind === 'official');
    const tone = typeof newsToneInfo === 'function' ? newsToneInfo(x.lead) : { tone: 'neu', score: 0 };
    return { x, off, tone: tone.tone, score: x.sources.length * 2 + x.items.length + (off ? 3 : 0) + Math.min(2, Math.abs(tone.score || 0)) };
  }).sort((a, b) => b.score - a.score || b.x.lead.t - a.x.lead.t).slice(0, 3);
}
function weekNewsTile(c) {
  const top = weekNews(c);
  const wk = marketSeries(c.tk, '1w');
  const chg = wk.length > 1 && wk[0].v > 0 ? wk[wk.length - 1].v / wk[0].v - 1 : null;
  if (!top.length && !isNum(chg)) return '';
  const toneW = { pos: 'positief', neg: 'negatief', neu: 'neutraal' };
  const lines = top.map((s) => {
    const n = s.x.lead;
    const meta = [s.x.sources.length > 1 ? s.x.sources.length + ' bronnen' : n.source, s.off ? 'officieel' : null, toneW[s.tone]].filter(Boolean).join(', ');
    return '<li><span class="wk-d">' + esc(fD.format(n.t)) + '</span> <a href="' + esc(safeUrl(n.url)) + '" target="_blank" rel="noopener">' + esc(n.headline) + '</a> <span class="muted small">(' + esc(meta) + ')</span></li>';
  }).join('');
  return '<section class="tile pad wk-tile"><h3>De week in drie zinnen</h3>' +
    (isNum(chg) ? '<p class="small">' + esc('Over de afgelopen week ' + (chg >= 0 ? 'steeg' : 'daalde') + ' de koers ' + P1.format(Math.abs(chg)) + ' (zonder je eigen aan- en verkopen).') + '</p>' : '') +
    (lines ? '<ol class="wk-list">' + lines + '</ol>' : '<p class="muted small">Geen nieuws over dit aandeel in de afgelopen week.</p>') +
    '<p class="sub" style="margin-top:6px">Gekozen op het aantal bronnen, officiële berichten en hoe uitgesproken de toon is. Geen samenvatting door een AI-dienst: de koppen zelf.</p></section>';
}

// ---------- Wat als ik niet had verkocht (idee 11) ----------
// Per verkoop: wat die stukken nu waard zouden zijn tegenover wat je ervoor kreeg. Een terugblik, geen oordeel: het
// geld van de verkoop kan ergens anders net zo goed of beter gedaan hebben, en dividend sindsdien telt niet mee.
function priceEurNow(tk, cur) {
  const c = M.byTk.get(tk);
  if (c && c.qty > 0) return c.value / c.qty;
  const pts = M.mk && M.mk.ok ? M.mk.prices(tk) : [];
  // Verkocht en niet op de volglijst: de koers die de Worker er wekelijks voor ophaalt (ext2.terug.px)
  const px = ((ext2().terug || {}).px || {})[tk];
  const last = pts.length ? pts[pts.length - 1].v : px && px.v;
  if (!isNum(last)) return null;
  if (cur === 'EUR') return last;
  if (cur === 'USD') { const fx = fxMap(); const days = [...fx.keys()].sort(); const r = days.length ? fx.get(days[days.length - 1]) : null; return r ? last / r : null; }
  return null;
}
function soldBackRows(tk) {
  const sells = (M.tx && M.tx.sells || []).filter((x) => !tk || x.tk === tk);
  return sells.map((x) => {
    const p = priceEurNow(x.tk, x.cur);
    const now = isNum(p) && isNum(x.qty) ? x.qty * p : null;
    return { x, now, diff: isNum(now) && isNum(x.net) ? now - x.net : null };
  }).sort((a, b) => b.x.t - a.x.t);
}
function soldBackHtml(rows, withTk) {
  const known = rows.filter((r) => isNum(r.diff));
  const tot = sum(known.map((r) => r.diff));
  return '<div class="tbl-wrap"><table class="tbl"><thead><tr>' + (withTk ? '<th scope="col">Aandeel</th>' : '') + '<th scope="col">Verkocht</th><th scope="col" class="num">Kreeg je</th><th scope="col" class="num">Nu waard</th><th scope="col" class="num">Verschil</th></tr></thead><tbody>' +
    rows.slice(0, 20).map((r) => '<tr>' + (withTk ? '<th scope="row"><button type="button" class="linklike" data-ticker="' + esc(r.x.tk) + '">' + esc(r.x.tk) + '</button></th>' : '') +
      '<td>' + esc(fD.format(r.x.t) + ' ' + new Date(r.x.t).getFullYear() + ', ' + N4.format(r.x.qty)) + '</td><td class="num">' + esc(eur(r.x.net)) + '</td>' +
      '<td class="num">' + esc(isNum(r.now) ? eur(r.now) : 'geen koers') + '</td><td class="num ' + tone(r.diff) + '">' + esc(isNum(r.diff) ? seur(r.diff) : '–') + '</td></tr>').join('') +
    '</tbody></table></div>' +
    (known.length ? '<p class="small" style="margin-top:8px">' + esc('Samen: de verkochte stukken zouden nu ' + eur(Math.abs(tot)) + (tot >= 0 ? ' meer' : ' minder') + ' waard zijn dan je ervoor kreeg' + (known.length < rows.length ? ' (' + known.length + ' van ' + rows.length + ' verkopen met een actuele koers)' : '') + '.') + '</p>' : '');
}
const SOLD_NOTE = 'Een terugblik, geen oordeel: wat je met het geld van de verkoop deed, telt hier niet mee, en dividend sindsdien ook niet. Een koers is er voor aandelen die je nog hebt of volgt, en met een sleutel voor koersen ook voor andere aandelen in dollars. Een aandeel dat van de beurs is, heeft geen koers meer.';
function soldBackTile(c) {
  const rows = soldBackRows(c.tk);
  if (!rows.length) return '';
  return '<section class="tile pad sold-tile"><h3>Als je niet had verkocht</h3>' + soldBackHtml(rows, false) + '<p class="sub" style="margin-top:6px">' + esc(SOLD_NOTE) + '</p></section>';
}
function soldBackAllTile() {
  const rows = soldBackRows(null);
  if (!rows.length) return '';
  return '<section class="tile pad full sold-tile"><h3>Als je niet had verkocht</h3>' + soldBackHtml(rows, true) + '<p class="sub" style="margin-top:6px">' + esc(SOLD_NOTE) + '</p></section>';
}
