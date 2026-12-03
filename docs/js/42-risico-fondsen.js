/* Investeringstracker – risico en indexfondsen.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html).
 * Lui geladen bij Analyse, na 33-geschiedenis.js. Elke tegel hangt via addTile onderaan een hoofdstuk van Analyse. */
'use strict';

// ---------- Gedeeld ----------
// Keuzes in de formulieren hier (niet opgeslagen): de regels en naam van een scenario in de maak, en het open thema
const rfState = { regels: [], naam: '', thema: null };
const rfHead = (title, cls) => '<section class="tile pad' + (cls ? ' ' + cls : '') + '"><h3>' + esc(T(title)) + '</h3>';
const rfSub = (html) => '<p class="sub" style="margin-top:8px">' + html + '</p>';
const rfLeeg = (title, text) => rfHead(title) + '<p class="muted">' + esc(text) + '</p></section>';
const rfDag = (t) => fDM.format(t) + ' ' + fYear(t);
// Weeknummer sinds 1970, maandag tot en met zondag
const rfWeek = (t) => Math.floor((t + 12 * HOUR - 4 * DAY) / (7 * DAY));
const rfTable = (head, rows) => '<div class="tbl-wrap" style="margin-top:10px"><table class="tbl"><thead><tr>' +
  head.map((h, i) => '<th scope="col"' + (i ? ' class="num"' : '') + '>' + h + '</th>').join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
const rfBars = (rows) => { const mx = Math.max(1e-9, ...rows.map((r) => r[1]));
  return '<div class="hbars cmp wide">' + rows.map(([label, v, txt]) => '<div class="r"><span class="tk">' + esc(label) + '</span><span class="track solo"><span class="pos rf-bar" style="left:0;width:' +
    (v / mx * 100).toFixed(1) + '%"></span></span><span style="text-align:right;font-weight:600">' + esc(txt) + '</span></div>').join('') + '</div>'; };

// Alleen de eigen tegel opnieuw tekenen (desktop en telefoon), met de focus terug op hetzelfde veld of dezelfde knop
function rfPaint(id, focus) {
  const x = TILES.find((t) => t.id === id);
  document.querySelectorAll('[data-tile="' + id + '"]').forEach((el) => {
    const t = document.createElement('template');
    t.innerHTML = x.html();
    el.innerHTML = t.content.firstElementChild ? t.content.firstElementChild.innerHTML : '';
    const f = focus && /** @type {HTMLElement|null} */ (el.querySelector(focus));
    if (f) f.focus({ preventScroll: true });
  });
}
async function rfSave(patch, id, focus) {
  try { await savePrefsSafe(patch); } catch (err) { toast('Opslaan mislukt: ' + String(err && err.message || err).slice(0, 120), 'err'); return; }
  rfPaint(id, focus);
}

// ---------- Waar je geld in zit, stukje voor stukje ----------
// Ongeveer-verdeling over landen van brede indexen (aandeel 0…1; de rest is "overige landen"), voor fondsen waarvan de
// samenstelling niet bekend is. Alleen bedoeld voor de grote lijn.
const RF_ALL = { US: 0.62, JP: 0.058, GB: 0.033, CN: 0.033, CA: 0.028, FR: 0.024, DE: 0.022, IN: 0.021, TW: 0.02, CH: 0.02, AU: 0.017, KR: 0.013, NL: 0.011 };
const RF_LAND = { 'S&P 500': { US: 1 }, 'Nasdaq-100': { US: 0.97 }, 'MSCI World': { US: 0.72, JP: 0.054, GB: 0.036, CA: 0.032, FR: 0.026, DE: 0.024, CH: 0.023, AU: 0.017, NL: 0.012, ES: 0.009, SE: 0.008, IT: 0.008 },
  'FTSE All-World': RF_ALL, 'MSCI ACWI': RF_ALL };
const RF_EURO = 'NL DE FR IE ES IT BE AT FI PT LU GR'.split(' ');
const RF_CUR = { US: 'USD', GB: 'GBP', JP: 'JPY', CH: 'CHF', CA: 'CAD', CN: 'CNY', TW: 'TWD', KR: 'KRW', IN: 'INR', AU: 'AUD', SE: 'SEK', DK: 'DKK', NO: 'NOK', HK: 'HKD' };
const rfCur = (land) => (RF_EURO.includes(land) ? 'EUR' : RF_CUR[land] || 'Overig');
const rfIsin = (c) => c.isin || ((data.posExtra || {})[c.tk] || {}).isin || '';
// De index van een fonds, met de namen uit FUND_TER
function rfIndex(c) {
  const f = FUND_TER.find((x) => /** @type {RegExp} */ (x[0]).test(c.tk));
  const b = f ? null : /all-world|ftse all/i.test(c.name) ? ['FTSE All-World'] : raBench(c);
  return f ? String(f[1]) : b ? String(b[0]).replace('Nasdaq 100', 'Nasdaq-100') : null;
}
const rfIsFonds = (c) => isFundC(c) || rfTer(c) != null;
// Posities op je andere rekeningen (zelf ingevuld op Plannen), in dezelfde vorm als M.companies
const rfElders = () => [].concat(...accts().map((a) => (a.holdings || []).filter((h) => Number(h.value) > 0)
  .map((h) => ({ tk: h.tk || h.name, name: h.name, value: Number(h.value), isin: h.isin || '', cur: '', elders: a.name }))));
// Elke positie opgedeeld: { c, v, s: sector, l: land, m: munt }. Een fonds met bekende samenstelling per bedrijf erin.
function rfPieces(list) {
  const out = [];
  list.forEach((c) => {
    const p = M.mk.ok ? M.mk.profOf(c.tk) : null;
    if (!rfIsFonds(c)) {
      const l = (p && p.country) || (/^[A-Z]{2}/.exec(rfIsin(c)) || [''])[0] || null;
      const m = (c.cur === 'GBX' ? 'GBP' : c.cur) || (l ? rfCur(l) : null);
      out.push({ c, v: c.value, s: (p && p.sector) || null, l, m });
      return;
    }
    const soort = soortVan(c);
    if (soort !== 'fonds' && soort !== 'aandeel') { out.push({ c, v: c.value, s: SOORTEN[soort], l: null, m: null }); return; }
    const idx = rfIndex(c), src = (data.etf || {})[etfKeyOf(c)];
    let rest = 1;
    if (src) src.rows.forEach(([tk, , s, w, ld]) => {
      const q = M.mk.ok ? M.mk.prof(tk) : null, l = ld || (q && q.country) || (src.eigen ? null : 'US');
      rest -= w / 100;
      out.push({ c, v: c.value * w / 100, s: ETF_SECTOR[s] || s || (q && q.sector) || null, l, m: l ? rfCur(l) : null });
    });
    if (rest < 0.001) return;
    const mix = idx && RF_LAND[idx];
    let over = 1;
    if (mix) Object.entries(mix).forEach(([l, w]) => { over -= w; out.push({ c, v: c.value * rest * w, s: null, l, m: rfCur(l) }); });
    if (over > 0.001) out.push({ c, v: c.value * rest * over, s: null, l: mix ? '@overig' : null, m: mix ? 'Overig' : null });
  });
  return out;
}
const rfLandNaam = (() => {
  const dn = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(LOCALE, { type: 'region' }) : null;
  return (l) => { if (!l) return 'Onbekend'; if (l === '@overig') return 'Overige landen'; try { return (dn && dn.of(l)) || landNl(l); } catch (e) { return landNl(l); } };
})();
function rfSom(list, key) {
  const m = new Map();
  list.forEach((x) => { if (x[key]) m.set(x[key], (m.get(x[key]) || 0) + x.v); });
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

// ---------- 88. Eigen scenario's ----------
// Opgeslagen als prefs.eigenScen = [{ n: naam, r: [['s' | 'l' | 'm', groep, procent], …] }]
const RF_SOORT = { s: ['Sector', sectorNl], l: ['Land', rfLandNaam], m: ['Munt', curName] };
const rfScens = () => (Array.isArray(userPrefs().eigenScen) ? userPrefs().eigenScen : []);
// Raken meer regels hetzelfde stukje (een sector en een munt), dan stapelen ze: −20% en −10% is samen −28%
function rfScenario(pieces, regels) {
  const per = new Map();
  let impact = 0;
  pieces.forEach((x) => {
    const f = regels.reduce((a, [k, g, pct]) => (x[k] === g ? a * (1 + pct / 100) : a), 1);
    const d = x.v * (f - 1);
    impact += d;
    if (d) per.set(x.c.tk, (per.get(x.c.tk) || 0) + d);
  });
  return { impact, per: [...per.entries()].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])) };
}
const rfRegelTekst = ([k, g, pct]) => RF_SOORT[k][1](g) + ' ' + spct1(pct / 100);
function rfScenTile() {
  const P = rfPieces(M.companies), tot = M.totalValue || 0;
  if (!tot) return '';
  const opts = Object.keys(RF_SOORT).map((k) => '<optgroup label="' + esc(T(RF_SOORT[k][0])) + '">' + rfSom(P, k).filter(([g]) => g !== '@overig' && g !== 'Overig').map(([g, v]) =>
    '<option value="' + esc(k + '|' + g) + '">' + esc(RF_SOORT[k][1](g) + ' (' + PCT0.format(v / tot) + ')') + '</option>').join('') + '</optgroup>').join('');
  const R = rfState.regels, S = rfScenario(P, R), zonder = sum(P.filter((x) => !x.s).map((x) => x.v)) / tot;
  return rfHead('Eigen scenario’s') +
    '<p class="small">Stel zelf een daling samen, bijvoorbeeld technologie 30% omlaag en de dollar 10% lager, en bewaar hem om later opnieuw te bekijken.</p>' +
    '<div class="plan-inputs"><label>Wat beweegt<select data-rf-in="groep">' + opts + '</select></label>' +
    '<label>Verandering in %<input type="number" min="-100" max="100" step="5" value="-20" data-rf-in="pct" style="width:100px"></label>' +
    '<button type="button" class="btn ghost" data-rf="regel">' + esc(T('Toevoegen')) + '</button></div>' +
    (R.length ? '<ul class="rf-chips">' + R.map((r, i) => '<li>' + esc(rfRegelTekst(r)) + ' <button type="button" class="linklike" data-rf="regelweg" data-i="' + i + '" aria-label="' + esc('Haal weg: ' + rfRegelTekst(r)) + '">×</button></li>').join('') + '</ul>' +
      '<div class="scen-res"><div><span class="muted small">Effect op je beleggingen</span><b class="v big ' + tone(S.impact) + '">' + esc(seur(S.impact)) + '</b><span class="muted small">' + esc(spct1(S.impact / tot) + ', dan nog ' + eur(tot + S.impact)) + '</span></div></div>' +
      (S.per.length ? '<p class="small" style="margin-top:8px"><b>Grootste verschil:</b> ' + esc(S.per.slice(0, 4).map(([tk, d]) => tk + ' ' + seur(d)).join(', ')) + '</p>' : '') +
      '<div class="plan-inputs"><label>Naam<input type="text" maxlength="40" data-rf-in="naam" value="' + esc(rfState.naam) + '" placeholder="Bijvoorbeeld: chipcrisis"></label>' +
      '<button type="button" class="btn primary" data-rf="bewaar">' + esc(T('Bewaren')) + '</button></div>' : '') +
    (rfScens().length ? '<h4 class="rf-h4">' + esc(T('Bewaarde scenario’s')) + '</h4>' + rfTable(['Scenario', 'Effect nu', 'Deel', '<span class="sr-only">Acties</span>'], rfScens().map((s, i) => {
      const x = rfScenario(P, s.r);
      return '<tr><td><b>' + esc(s.n) + '</b><br><span class="muted small">' + esc(s.r.map(rfRegelTekst).join(', ')) + '</span></td><td class="num ' + tone(x.impact) + '">' + esc(seur(x.impact)) + '</td><td class="num">' + esc(spct1(x.impact / tot)) + '</td>' +
        '<td class="num"><button type="button" class="linklike" data-rf="open" data-i="' + i + '" aria-label="' + esc('Scenario openen: ' + s.n) + '">Openen</button> <button type="button" class="linklike danger" data-rf="wis" data-i="' + i + '" aria-label="' + esc('Scenario wissen: ' + s.n) + '">Wissen</button></td></tr>';
    })) : '') +
    rfSub(esc('Alles binnen de gekozen groep beweegt in dit voorbeeld even hard; de rest blijft gelijk. ' + (zonder > 0.005 ? 'Van ' + P1.format(zonder) + ' van je beleggingen is de sector onbekend; dat deel doet bij een sector niet mee. ' : '') +
      'Een rekenvoorbeeld, geen voorspelling en geen advies.')) + '</section>';
}

// ---------- 89. Als één bedrijf omvalt ----------
function rfOmvalTile() {
  const L = lookAllModel();
  // Een fonds zonder bekende samenstelling is geen bedrijf dat kan omvallen
  const rows = L.comps.filter((o) => !M.companies.some((c) => c.tk === o.key && rfIsFonds(c))).slice(0, 10);
  if (!rows.length) return rfLeeg('Als één bedrijf omvalt', 'Je hebt geen losse aandelen, en van je fondsen is de samenstelling nog niet bekend. Die voeg je toe op Plannen, onder "Werkelijke spreiding".');
  const a = rows[0];
  return rfHead('Als één bedrijf omvalt') + '<p>' + esc('Gaat de koers van ' + a.name + ' naar nul, dan ben je ' + eur(a.v) + ' kwijt: ' + P1.format(a.w) + ' van je beleggingen.') + '</p>' +
    rfTable(['Bedrijf', 'Verlies', 'Deel', 'Los', 'Via fondsen'], rows.map((o) => '<tr' + (M.byTk.has(o.key) ? ' class="rowlink" data-ticker="' + esc(o.key) + '"' : '') + '><td class="co"><b>' + esc(o.key) + '</b><span class="nm">' + esc(o.name) + '</span></td>' +
      '<td class="num loss">' + esc(seur(-o.v)) + '</td><td class="num">' + esc(P1.format(o.w)) + '</td><td class="num">' + esc(o.direct >= 0.005 ? eur(o.direct) : '–') + '</td><td class="num">' + esc(o.via >= 0.005 ? eur(o.via) : '–') + '</td></tr>')) +
    rfSub('Het uiterste geval, alleen voor dit ene bedrijf. In het echt dalen vergelijkbare bedrijven dan vaak mee.' + (L.hasEtf && L.covered ? '' : ' Wat via fondsen in deze bedrijven zit, telt mee zodra je een indexfonds met bekende samenstelling hebt.')) + '</section>';
}

// ---------- 90. Eigen thema's ----------
// Opgeslagen als prefs.eigenThemas = { naam: [ticker, …] }; een positie mag in meer thema's zitten
const rfThemas = () => (userPrefs().eigenThemas || {});
function rfThemaTile() {
  const th = rfThemas(), tot = M.totalValue || 0;
  if (!tot) return '';
  const val = (tks) => sum(M.companies.filter((c) => tks.includes(c.tk)).map((c) => c.value));
  const rows = Object.keys(th).map((n) => ({ n, tks: th[n], v: val(th[n]) })).sort((a, b) => b.v - a.v);
  const los = tot - val([].concat(...rows.map((r) => r.tks)));
  const open = rfState.thema, cur = th[open] || [];
  return rfHead('Eigen thema’s') +
    (rows.length ? rfBars(rows.map((r) => [r.n, r.v / tot, P1.format(r.v / tot)]).concat([['Zonder thema', los / tot, P1.format(los / tot)]])) +
      rfTable(['Thema', 'Waarde', '<span class="sr-only">Acties</span>'], rows.map((r) => '<tr><td><b>' + esc(r.n) + '</b><br><span class="muted small">' + esc(r.tks.join(', ')) + '</span></td><td class="num">' + esc(eur(r.v)) + '</td>' +
        '<td class="num"><button type="button" class="linklike" data-rf="themaopen" data-n="' + esc(r.n) + '" aria-label="' + esc('Thema wijzigen: ' + r.n) + '">Wijzigen</button> <button type="button" class="linklike danger" data-rf="themawis" data-n="' + esc(r.n) + '" aria-label="' + esc('Thema wissen: ' + r.n) + '">Wissen</button></td></tr>'))
      : '<p class="small">Geef posities een eigen label, zoals "AI", "chips" of "energie". Zo zie je samenhang die een sector verbergt.</p>') +
    '<details class="rf-form"' + (open != null ? ' open' : '') + '><summary>' + esc(T(open ? 'Thema wijzigen' : 'Thema toevoegen')) + '</summary><div class="plan-inputs"><label>Naam<input type="text" maxlength="30" data-rf-in="thema" value="' + esc(open || '') + '"></label></div>' +
    '<fieldset class="rf-pick"><legend class="small muted">Welke posities horen erbij?</legend>' + M.companies.map((c) => '<label title="' + esc(c.name) + '"><input type="checkbox" value="' + esc(c.tk) + '"' + (cur.includes(c.tk) ? ' checked' : '') + '> ' + esc(c.tk) + '</label>').join('') + '</fieldset>' +
    '<button type="button" class="btn primary" data-rf="themabewaar">' + esc(T('Bewaren')) + '</button></details>' +
    rfSub('Een positie mag in meer thema’s zitten; samen kan het dus meer dan 100% zijn.') + '</section>';
}

document.addEventListener('input', (e) => {
  const el = near(e, '[data-rf-in="naam"]');
  if (el) rfState.naam = el.value;
});
document.addEventListener('click', (e) => {
  const b = near(e, '[data-rf]');
  if (!b) return;
  const host = b.closest('[data-tile]'), i = Number(b.dataset.i), k = b.dataset.rf;
  const inp = (n) => { const el = /** @type {HTMLInputElement|null} */ (host && host.querySelector('[data-rf-in="' + n + '"]')); return el ? el.value.trim() : ''; };
  if (k === 'regel') {
    const [s, g] = inp('groep').split('|'), pct = Math.max(-100, Math.min(100, Number(inp('pct'))));
    if (!g || !pct) { toast('Vul een verandering in, bijvoorbeeld -20.'); return; }
    rfState.regels = rfState.regels.filter((r) => r[0] !== s || r[1] !== g).concat([[s, g, pct]]);
    rfPaint('rf-scen', '[data-rf-in="groep"]');
  }
  if (k === 'regelweg') { rfState.regels.splice(i, 1); rfPaint('rf-scen', '[data-rf-in="groep"]'); }
  if (k === 'open') { const s = rfScens()[i]; rfState.regels = s.r.slice(); rfState.naam = s.n; rfPaint('rf-scen', '[data-rf-in="groep"]'); }
  if (k === 'wis') rfSave({ eigenScen: rfScens().filter((x, j) => j !== i) }, 'rf-scen', '[data-rf-in="groep"]');
  if (k === 'bewaar') {
    const n = inp('naam');
    if (!n) { toast('Geef je scenario eerst een naam.'); return; }
    rfSave({ eigenScen: rfScens().filter((x) => x.n !== n).concat([{ n, r: rfState.regels.slice() }]).slice(-20) }, 'rf-scen', '[data-rf="bewaar"]');
  }
  if (k === 'themaopen') { rfState.thema = b.dataset.n; rfPaint('rf-thema', '[data-rf-in="thema"]'); }
  if (k === 'themawis') { const t = Object.assign({}, rfThemas()); delete t[b.dataset.n]; rfState.thema = null; rfSave({ eigenThemas: t }, 'rf-thema', '.rf-form summary'); }
  if (k === 'themabewaar') {
    const n = inp('thema'), tks = [...host.querySelectorAll('.rf-pick input:checked')].map((x) => /** @type {HTMLInputElement} */ (x).value);
    if (!n || !tks.length) { toast('Geef een naam en kies minstens één positie.'); return; }
    const t = Object.assign({}, rfThemas());
    if (rfState.thema) delete t[rfState.thema];
    t[n] = tks;
    rfState.thema = null;
    rfSave({ eigenThemas: t }, 'rf-thema', '.rf-form summary');
  }
});

// ---------- 92. Samenhang door de tijd ----------
// De gemiddelde correlatie tussen je huidige posities over steeds 60 handelsdagen, elke tien dagen opnieuw
const RF_CORR_N = 60;
function rfCorrTime(items) {
  // Alleen posities met (bijna) de volle koershistorie: anders verandert het gemiddelde doordat er een positie bij komt
  const nMax = Math.max(0, ...items.map((x) => x.n));
  const set = items.filter((x) => x.n >= nMax * 0.8).slice(0, 15);
  if (set.length < 3 || nMax < RF_CORR_N + 20) return null;
  const { len, rows } = corrRows(set);
  const dagen = [...new Set([].concat(...set.map((x) => [...x.rets.keys()])))].sort();
  const pts = [];
  for (let e = len; e >= RF_CORR_N; e -= 10) {
    const m = corrCompute({ len: RF_CORR_N, rows: rows.map((r) => r.subarray(e - RF_CORR_N, e)) });
    const v = [];
    m.forEach((r, i) => r.forEach((x, j) => { if (j > i && isNum(x)) v.push(x); }));
    if (v.length >= 3) pts.unshift({ t: ymd(dagen[e - 1]), v: mean(v) });
  }
  return pts.length > 1 ? { pts, n: set.length } : null;
}
function rfCorr() { if (M._rfCorr === undefined) M._rfCorr = rfCorrTime(riskModel().mat); return M._rfCorr; }
function rfCorrTile() {
  const R = rfCorr();
  if (!R) return rfLeeg('Samenhang door de tijd', 'Hiervoor is van minstens drie posities ongeveer vier maanden koershistorie nodig.');
  const nu = R.pts[R.pts.length - 1], oud = R.pts.find((p) => p.t >= nu.t - 366 * DAY) || R.pts[0], d = nu.v - oud.v;
  return rfHead('Samenhang door de tijd') + '<p>' + esc('Je aandelen bewegen nu ' + (d > 0.05 ? 'meer samen dan' : d < -0.05 ? 'minder samen dan' : 'ongeveer even sterk samen als') + ' in ' + fMonLong.format(oud.t) + ' ' + fYear(oud.t) + ': ' + N2.format(nu.v) + ' tegen toen ' + N2.format(oud.v) + '.') + '</p>' +
    '<div class="chart" data-chart="rf-corr" style="height:170px;margin-top:8px"></div><div class="xlabels" data-x="rf-corr"></div>' +
    rfSub(esc('De gemiddelde ' ) + trm('correlatie', 'correlatie') + esc(' tussen ' + R.n + ' van je huidige posities, steeds over ' + RF_CORR_N + ' handelsdagen. 0 is los van elkaar, 1 is precies samen. Hoe hoger, hoe minder je spreiding helpt op een slechte dag.')) + '</section>';
}
function rfCorrDraw(el) {
  const R = rfCorr(), host = el.querySelector('[data-chart]');
  if (R && host) lineChart(host, [{ pts: R.pts, color: C.accent, width: 2.5, fmt: (v) => N2.format(v) }], { top: 0.15, bottom: 0.1, zoom: false, xl: el.querySelector('[data-x]'), xcount: 3, xfmt: (t) => fMonYr.format(t), tfmt: rfDag });
}

// ---------- 93. Gevoelig voor rente, olie en dollar ----------
// Rechte lijn door punten (x, y): helling, aantal en de t-waarde (hoe ver de helling van toeval af ligt)
function rfSlope(x, y) {
  const n = x.length, mx = mean(x), my = mean(y);
  const sxx = sum(x.map((v) => (v - mx) ** 2)), syy = sum(y.map((v) => (v - my) ** 2)), sxy = sum(x.map((v, i) => (v - mx) * (y[i] - my)));
  if (n < 3 || !(sxx > 0) || !(syy > 0)) return null;
  const r = sxy / Math.sqrt(sxx * syy);
  return { b: sxy / sxx, n, t: r * Math.sqrt((n - 2) / Math.max(1e-12, 1 - r * r)) };
}
// Weken in plaats van dagen: de ECB-koers (14.15 uur), FRED en je eigen meting staan op verschillende momenten van de dag
const RF_MIN_WEKEN = 26;
function rfGevoelig(port, reeks, stap) {
  const wk = (pts) => { const m = new Map(); pts.forEach((p) => m.set(rfWeek(p.t), p.v)); return m; };
  const P = wk(port), X = wk(reeks), x = [], y = [];
  P.forEach((v, w) => {
    const p0 = P.get(w - 1), x1 = X.get(w), x0 = X.get(w - 1);
    if (p0 > 0 && isNum(x1) && isNum(x0)) { x.push(stap(x0, x1)); y.push(v / p0 - 1); }
  });
  return x.length < RF_MIN_WEKEN ? { n: x.length } : rfSlope(x, y) || { n: x.length };
}
function rfGevoelTile() {
  const ser = (data.idx && data.idx.series) || {};
  const pts = (a) => (a || []).map(([d, v]) => ({ t: ymd(d), v }));
  const port = twrSeries(TOTAL).slice(-520), rel = (a, b) => b / a - 1;
  // Een olieprijs onder nul (april 2020) geeft geen zinnig percentage; die weken vallen buiten de twee jaar hier
  const rows = /** @type {[string, any, string, number][]} */ ([
    ['Amerikaanse rente (10 jaar)', rfGevoelig(port, pts(ser.DGS10), (a, b) => b - a), '+0,25 procentpunt', 0.25],
    ['Olieprijs (WTI)', rfGevoelig(port, pts(ser.DCOILWTICO), rel), '+10%', 0.1],
    ['Dollar tegenover de euro', rfGevoelig(port, pts(data.fx && data.fx.rates && data.fx.rates.USD), (a, b) => a / b - 1), '+1%', 0.01],
  ]);
  if (!rows.some((r) => isNum(r[1].b))) {
    return rfLeeg('Gevoelig voor rente, olie en dollar', 'Hiervoor zijn ' + RF_MIN_WEKEN + ' weken nodig met zowel je eigen metingen als de reeksen van FRED en de ECB; nu zijn dat er ' + Math.max(...rows.map((r) => r[1].n)) + '. De reeksen haalt de tracker één keer per dag op.');
  }
  return rfHead('Gevoelig voor rente, olie en dollar') + '<p class="small">Hoe je beleggingen gemiddeld meebewogen in dezelfde week.</p>' +
    rfTable(['Als dit steeg', 'Met', 'Jouw beleggingen', 'Weken'], rows.map(([naam, g, txt, s]) => {
      const duidelijk = isNum(g.b) && Math.abs(g.t) >= 2;
      return '<tr><td>' + esc(naam) + '</td><td class="num">' + esc(txt) + '</td><td class="num ' + (duidelijk ? tone(g.b) : 'muted') + '">' + esc(!isNum(g.b) ? 'te weinig weken' : duidelijk ? spct1(g.b * s) : 'geen duidelijk verband') + '</td><td class="num">' + g.n + '</td></tr>';
    })) + rfSub('Elke rij apart berekend uit je tijdgewogen weekrendement. Dat twee dingen samen bewegen, zegt niet dat het ene het andere veroorzaakt, en het verband kan morgen anders zijn. Bronnen: FRED (Federal Reserve Bank of St. Louis) en de ECB.') + '</section>';
}

// ---------- 96. Risicoklasse door de tijd ----------
// De klasse uit de beweeglijkheid van steeds 60 handelsdagen, elke vijf dagen. Een nieuwe klasse telt pas als hij vier
// punten (ongeveer een maand) zo blijft; anders springt hij rond een grens heen en weer.
const RF_KLAS_N = 60;
function rfKlassen(T1) {
  const r = T1.filter((p) => isNum(p.r) && new Date(p.t).getDay() % 6);
  const pts = [];
  for (let i = r.length; i >= RF_KLAS_N; i -= 5) pts.unshift({ i, t: r[i - 1].t, cls: srri(stdev(r.slice(i - RF_KLAS_N, i).map((p) => p.r)) * Math.sqrt(252)) });
  if (!pts.length) return null;
  let cls = pts[0].cls, sinds = pts[0].t;
  const out = [];
  pts.forEach((p, k) => {
    if (p.cls === cls || k + 3 >= pts.length || !pts.slice(k, k + 4).every((q) => q.cls === p.cls)) return;
    // Omhoog: de grootste beweging die erbij kwam. Omlaag: de onrustigste dag die uit de 60 dagen viel.
    const dagen = p.cls > cls ? r.slice(p.i - 5, p.i) : r.slice(Math.max(0, p.i - RF_KLAS_N - 5), p.i - RF_KLAS_N);
    const dag = dagen.slice().sort((a, b) => Math.abs(b.r) - Math.abs(a.r))[0];
    out.push({ t: p.t, from: cls, to: p.cls, dag, van: r[p.i - 5].t });
    cls = p.cls; sinds = p.t;
  });
  return { nu: cls, sinds, n: r.length, out: out.reverse() };
}
function rfKlasTile() {
  const K = rfKlassen(twrSeries(TOTAL));
  if (!K) return rfLeeg('Risicoklasse door de tijd', 'Na ' + RF_KLAS_N + ' gemeten handelsdagen staat hier wanneer je risicoklasse veranderde en wat er toen speelde.');
  const vals = seriesOf(TOTAL).daily;
  const order = (x) => {
    const w = (vals.filter((d) => d.t <= x.t).pop() || { close: 0 }).close;
    const o = M.tx.trades.filter((y) => isNum(y.net) && y.t >= x.van && y.t < x.t + DAY).sort((a, b) => b.net - a.net)[0];
    return o && w > 0 && o.net / w >= 0.05 ? (o.side === 'SELL' ? 'Verkoop' : 'Aankoop') + ' van ' + o.tk + ' voor ' + eur(o.net) + '. ' : '';
  };
  return rfHead('Risicoklasse door de tijd') + riskScale(K.nu) +
    '<p style="margin-top:10px">' + esc('Je zit ' + (K.out.length ? 'sinds ' + rfDag(K.sinds) : 'al de hele gemeten periode') + ' in klasse ' + K.nu + ' van 7.') + '</p>' +
    (K.out.length ? rfTable(['Wanneer', 'Klasse', 'Wat er speelde'], K.out.slice(0, 8).map((x) => '<tr><td>' + esc(rfDag(x.t)) + '</td><td class="num">' + x.from + ' → ' + x.to + '</td><td class="num rf-wrap">' +
      esc(order(x) + (x.dag ? (x.to > x.from ? 'Je beleggingen bewogen ' + spct1(x.dag.r) + ' op ' + fDM.format(x.dag.t) + '.' : 'De onrust van ' + fDM.format(x.dag.t) + ' (' + spct1(x.dag.r) + ') telt niet meer mee.') : '')) + '</td></tr>')) : '') +
    rfSub('Uit je eigen metingen over steeds ' + RF_KLAS_N + ' handelsdagen. Een andere klasse telt pas als hij ongeveer een maand zo blijft. De klasse op de risicopagina rekent met je verdeling van nu en kan daardoor afwijken.') + '</section>';
}

// ---------- 97. Verwachte bandbreedte van de week ----------
// Band = beweeglijkheid per dag (de 60 handelsdagen ervóór) × √5 × de waarde bij het begin van de week
function rfWeken(T1, vals) {
  const weken = [], r = [];
  T1.forEach((p, i) => {
    const w = rfWeek(p.t);
    let g = weken[weken.length - 1];
    if (!g || g.w !== w) {
      const sd = r.length >= 20 ? stdev(r.slice(-60)) : null;
      g = { w, t: p.t, res: 0, band: i && isNum(sd) ? sd * Math.sqrt(5) * vals[i - 1].close : null };
      weken.push(g);
    }
    if (isNum(p.e)) g.res += p.e;
    if (isNum(p.r) && new Date(p.t).getDay() % 6) r.push(p.r);
  });
  return weken.filter((g) => isNum(g.band));
}
function rfWeekTile() {
  const W = rfWeken(twrSeries(TOTAL), seriesOf(TOTAL).daily);
  if (!W.length) return rfLeeg('Verwachte bandbreedte', 'Na ongeveer vijf weken meten staat hier hoeveel je beleggingen in een gewone week op en neer gaan.');
  const nuW = rfWeek(Date.now()), nu = W[W.length - 1], loopt = nu.w === nuW;
  const af = W.filter((g) => g.w !== nuW), binnen = af.filter((g) => Math.abs(g.res) <= g.band).length;
  return rfHead('Verwachte bandbreedte') + '<div class="scen-res"><div><span class="muted small">' + esc(loopt ? 'Gewone beweging deze week' : 'Gewone beweging in de laatste gemeten week') + '</span><b class="v big">± ' + esc(eur(nu.band)) + '</b><span class="muted small">' +
      esc((loopt ? 'tot nu toe ' : 'het werd ') + seur(nu.res)) + '</span></div>' +
    (af.length ? '<div><span class="muted small">Weken binnen de band</span><b class="v big">' + esc(PCT0.format(binnen / af.length)) + '</b><span class="muted small">' + binnen + ' van ' + af.length + '; ongeveer 68% is gewoon</span></div>' : '') + '</div>' +
    (af.length ? rfTable(['Week van', 'Band', 'Resultaat', ''], af.slice(-8).reverse().map((g) => '<tr><td>' + esc(rfDag(g.t)) + '</td><td class="num">± ' + esc(eur(g.band)) + '</td><td class="num ' + tone(g.res) + '">' + esc(seur(g.res)) + '</td><td class="num">' + (Math.abs(g.res) <= g.band ? 'binnen' : '<b>buiten</b>') + '</td></tr>')) : '') +
    rfSub('Berekend uit hoe sterk je beleggingen de 60 handelsdagen ervoor bewogen. In ongeveer één op de drie weken valt de uitkomst erbuiten; grote uitschieters komen vaker voor dan de rekensom verwacht. Geen voorspelling van de richting.') + '</section>';
}

// ---------- 132. Nieuw in je fonds ----------
// data.ext2.fondsNieuw komt uit worker/src/fondsen.js: per index wat er veranderde sinds de oudste bewaarde lijst
function rfNieuwTile() {
  const N = (data.ext2 && data.ext2.fondsNieuw) || {}, etf = data.etf || {};
  const keys = Object.keys(N).filter((k) => etf[k]);
  if (!keys.length) return rfLeeg('Nieuw in je fonds', Object.keys(etf).length ? 'De tracker bewaart de samenstelling van nu. Bij een volgende lijst, minstens een maand later, staat hier wat erbij kwam en wat verdween.' : 'Hiervoor is de samenstelling van je indexfondsen nodig. Die voeg je toe op Plannen, onder "Werkelijke spreiding".');
  const mijn = M.companies.concat(rfElders());
  const lijst = (a) => a.map((x) => x[1] || x[0]).join(', ');
  return rfHead('Nieuw in je fonds') + keys.map((k) => {
    const n = N[k], eig = mijn.filter((c) => rfIsFonds(c) && fundKeyOf(c) === k).map((c) => c.tk);
    return '<h4 class="rf-h4">' + esc(etf[k].label + (eig.length ? ' (' + [...new Set(eig)].join(', ') + ')' : '')) + '</h4>' +
      '<p class="small muted">' + esc((eig.length ? '' : 'Je hebt nu geen fonds op deze index. ') + 'Van ' + n.van + ' tot ' + n.tot) + '</p>' + kvList([
        ['Erbij gekomen', n.in.length ? lijst(n.in) : 'geen', ''], ['Verdwenen', n.uit.length ? lijst(n.uit) : 'geen', ''],
        ['Sterk gegroeid', n.groei.length ? n.groei.map((x) => (x[1] || x[0]) + ' (' + P2.format(x[2] / 100) + ' naar ' + P2.format(x[3] / 100) + ')').join(', ') : 'geen', ''],
      ]);
  }).join('') + rfSub('Volgens de lijsten van iShares op dezelfde index. Sterk gegroeid: het aandeel in het fonds werd minstens een kwart groter.') + '</section>';
}

// ---------- 133. Volgt je fonds de index? ----------
// Helling van ln(fonds ÷ index) over de tijd: het verschil per jaar. Een lijn door alle dagen is minder gevoelig voor
// één scheve dag dan het begin met het eind vergelijken.
const RF_VOLG_DAGEN = 120;
function rfVerschil(fonds, index) {
  const ix = new Map(index.map((p) => [dayKey(p.t), p.v])), x = [], y = [];
  fonds.forEach((p) => { const v = ix.get(dayKey(p.t)); if (p.v > 0 && v > 0) { x.push(p.t / YEAR_MS); y.push(Math.log(p.v / v)); } });
  if (x.length < RF_VOLG_DAGEN || x[x.length - 1] - x[0] < 0.45) return { n: x.length };
  const s = rfSlope(x, y);
  return { n: x.length, d: s ? Math.exp(s.b) - 1 : 0, van: x[0] * YEAR_MS };
}
const RF_REEKS = { 'S&P 500': 'SP500', 'Nasdaq-100': 'NASDAQ100', 'MSCI World': 'URTH', 'FTSE All-World': 'VT', 'MSCI ACWI': 'VT' };
// Dividendrendement van de index per jaar, ongeveer (aandeel 0…1)
const RF_DIV = { 'S&P 500': 0.012, 'Nasdaq-100': 0.007, 'MSCI World': 0.015, 'FTSE All-World': 0.016, 'MSCI ACWI': 0.016 };
const rfTer = (c) => { const f = FUND_TER.find((x) => /** @type {RegExp} */ (x[0]).test(c.tk)); return f ? Number(f[2]) / 100 : null; };
const rfAcc = (c) => { const f = ETF_LIST.find((x) => x[0] === c.tk); return f ? f[4] === 'Acc' : /\bacc/i.test(c.name); };
function rfVolgTile() {
  const F = M.companies.map((c) => ({ c, pts: twrSeries(c.tk) })).concat((data.demoFonds || []).map((c) => ({ c, pts: c.pts })))
    .map((f) => Object.assign(f, { idx: rfIndex(f.c) })).filter((f) => rfIsFonds(f.c) && f.idx && RF_REEKS[f.idx]);
  if (!F.length) return rfLeeg('Volgt je fonds de index?', 'Je hebt op Trading 212 geen fonds op een bekende index (S&P 500, Nasdaq-100, MSCI World of FTSE All-World).');
  const pct = (v) => (isNum(v) ? spct(v) : '–');
  const rows = F.map((f) => {
    const v = rfVerschil(f.pts, benchPts(RF_REEKS[f.idx])), div = rfAcc(f.c) ? RF_DIV[f.idx] * 0.85 : 0, ter = rfTer(f.c);
    return '<tr><td class="co"><b>' + esc(f.c.tk) + '</b><span class="nm">' + esc(f.idx) + '</span></td>' +
      '<td class="num">' + (isNum(v.d) ? '<b>' + esc(pct(v.d - div)) + '</b>' : esc(v.n + ' van de ' + RF_VOLG_DAGEN + ' dagen')) + '</td><td class="num">' + esc(isNum(ter) ? pct(-ter) : '–') + '</td>' +
      '<td class="num">' + esc(pct(v.d)) + '</td><td class="num">' + esc(isNum(v.d) && div ? pct(div) : '–') + '</td></tr>';
  });
  return rfHead('Volgt je fonds de index?') + rfTable(['Fonds', 'Verschil per jaar', trm('Kosten', 'ter'), 'Zonder correctie', 'Door dividend'], rows) +
    rfSub('Vergeleken met de koers van de index, in euro. Een fonds dat dividend herbelegt wint daar vanzelf iets van, omdat de index dividend niet meetelt; dat deel is geschat en gaat eraf. Het verschil hoort dicht bij de kosten te liggen. De koersen zijn op een ander moment van de dag gemeten, dus over een korte periode zegt een verschil van een half procent weinig.') + '</section>';
}

// ---------- 134. Dividendlek ----------
// Bronbelasting die een fonds zelf kwijt is op dividend van Amerikaanse bedrijven, naar vestigingsland (begin van de ISIN)
const RF_LEK = { IE: 0.15, LU: 0.3, DE: 0.15, FR: 0.15, NL: 0, US: 0 };
const RF_LEK_REST = 0.12;   // gemiddeld over dividend uit andere landen, ongeveer
function rfLek(land, idx) {
  if (!(land in RF_LEK) || !RF_DIV[idx]) return null;
  if (!RF_LEK[land]) return 0;
  const us = RF_LAND[idx].US;
  return RF_DIV[idx] * (us * RF_LEK[land] + (1 - us) * RF_LEK_REST);
}
function rfLekTile() {
  const F = M.companies.concat(rfElders()).filter(rfIsFonds).map((c) => {
    const idx = rfIndex(c), land = rfIsin(c).slice(0, 2) || (rfTer(c) != null ? 'IE' : '');   // alle fondsen in FUND_TER zijn Iers
    return { c, idx, land, p: rfLek(land, idx) };
  });
  const uitleg = 'Een fonds krijgt dividend van de bedrijven erin, en het land van die bedrijven houdt daar eerst belasting op in. Dat heet het dividendlek: je ziet het niet op je rekening, het gaat van de koers af.';
  if (!F.length) return rfLeeg('Dividendlek', uitleg + ' Je hebt nu geen fondsen.');
  const tot = sum(F.map((f) => (f.p || 0) * f.c.value));
  return rfHead('Dividendlek') + '<p class="small">' + esc(uitleg) + '</p><p style="margin-top:8px">' + esc('Bij jouw fondsen is dat ongeveer ' + eur(tot) + ' per jaar.') + '</p>' +
    rfTable(['Fonds', 'In euro', 'Lek per jaar', 'Gevestigd in'], F.map((f) => '<tr><td class="co"><b>' + esc(f.c.tk) + '</b><span class="nm">' + esc(f.idx || f.c.name) + (f.c.elders ? esc(' · ' + f.c.elders) : '') + '</span></td><td class="num">' + esc(isNum(f.p) ? eur(f.p * f.c.value) : '–') + '</td>' +
      '<td class="num">' + esc(isNum(f.p) ? P2.format(f.p) : 'onbekend') + '</td><td class="num">' + esc(f.land ? rfLandNaam(f.land) : 'onbekend') + '</td></tr>')) +
    rfSub('Een schatting met ronde cijfers voor dividend en belasting. Ierse fondsen betalen 15% over Amerikaans dividend, Luxemburgse 30%; Nederlandse fondsen kunnen het meestal verrekenen. Fondsen die de index met een ruilcontract (swap) volgen, hebben dit lek vaak niet. De 15% op losse Amerikaanse aandelen kun je zelf vaak verrekenen in je aangifte; het lek in een fonds niet. Geen belastingadvies.') + '</section>';
}

// ---------- 135. Je portefeuille als fonds ----------
function rfFactsheetTile() {
  const tot = M.totalValue || 0;
  if (!tot) return '';
  const L = lookAllModel(), R = riskModel(), H = holdModel(), S = twrSeries(TOTAL);
  const ter = sum(M.companies.map((c) => (rfTer(c) || 0) * c.value)) / tot;
  const handel = H && H.avg > 0 ? H.fees / H.avg * 12 / H.months : null;
  const last = S[S.length - 1], jaar = last && S.find((p) => p.t >= last.t - 365 * DAY);
  const top10 = L.comps.slice(0, 10);
  return rfHead('Je portefeuille als fonds') + '<p class="small">Dezelfde cijfers die een fonds op zijn factsheet zet, maar dan over jouw beleggingen.</p>' + rawKv([
    ['Fondsvermogen', eur(tot)],
    ['Gestart', S.length ? rfDag(Math.min(S[0].t, ...M.tx.trades.map((x) => x.t))) : '–'],
    ['Posities', NI.format(M.companies.length) + (isNum(R.effN) ? ', gespreid als ' + N1.format(R.effN) + ' even grote' : '')],
    ['Rendement' + (jaar && last.t - jaar.t > 350 * DAY ? ', laatste jaar' : ' sinds ' + (jaar ? rfDag(jaar.t) : '–')), jaar ? spct1(last.v / jaar.v - 1) : '–', jaar ? tone(last.v - jaar.v) : ''],
    ['Risicoklasse', R.cls ? R.cls + ' van 7 (' + RISK_WORDS[R.cls] + ')' : 'nog te weinig metingen'],
    [trm('Lopende kosten', 'ter'), P2.format(ter) + ' per jaar, via je fondsen'],
    ['Handelskosten', isNum(handel) ? P2.format(handel) + ' per jaar' : 'nog geen orders'],
    [trm('Omloop', 'omloop'), H && isNum(H.turnover) ? PCT0.format(H.turnover) + ' in ' + H.months + (H.months === 1 ? ' maand' : ' maanden') : '–'],
  ]) + '<h4 class="rf-h4">' + esc(T('Grootste belangen')) + ' <span class="muted small">' + esc('samen ' + P1.format(sum(top10.map((o) => o.w)))) + '</span></h4>' + rfBars(top10.map((o) => [o.name, o.w, P1.format(o.w)])) +
    '<h4 class="rf-h4">' + esc(T('Sectoren')) + '</h4>' + rfBars(L.secs.slice(0, 6).map((o) => [o.label, o.w, P1.format(o.w)])) +
    rfSub('Handelskosten zijn de kosten van je orders, omgerekend naar een jaar en gedeeld door de gemiddelde waarde. In je eerste jaar telt het opbouwen dus zwaar mee.') + '</section>';
}

// ---------- 172. Geldstroom ----------
// Links je inleg (plus herbelegde opbrengst), in het midden waar het geld nu in zit tegen aankoopprijs, rechts wat het
// opleverde en kostte. Alles op dezelfde schaal.
function rfStroom() {
  const fee = new Map(M.tx.perTk.map((x) => [x.tk, x.fees || 0]));
  const all = M.companies.filter((c) => isNum(c.cost) && c.cost > 0).sort((a, b) => b.cost - a.cost).map((c) => ({ n: c.tk, v: c.cost,
    Winst: Math.max(0, c.unreal || 0), Dividend: M.ev.byTk.get(c.tk) || 0, Verlies: Math.max(0, -(c.unreal || 0)), Kosten: fee.get(c.tk) || 0 }));
  if (!all.length) return null;
  const top = all.slice(0, 8), rest = all.slice(8);
  const add = (n, list) => list.reduce((o, x) => { ['v'].concat(RF_UIT).forEach((k) => { o[k] += x[k]; }); return o; }, { n, v: 0, Winst: 0, Dividend: 0, Verlies: 0, Kosten: 0 });
  const mid = top.concat(rest.length ? [add(rest.length + ' andere', rest)] : [], M.cash > 0 ? [{ n: 'Vrij saldo', v: M.cash, Winst: 0, Dividend: 0, Verlies: 0, Kosten: 0 }] : []);
  const in0 = sum(mid.map((x) => x.v)), dep = netDepAt(Date.now());
  const eigen = isNum(dep) && dep > 0 ? Math.min(dep, in0) : in0;
  return { mid, links: [['Inleg', eigen], ['Herbelegd', in0 - eigen]].filter((x) => x[1] > in0 * 0.001), dep, weg: isNum(dep) ? Math.max(0, dep - in0) : 0, uit: RF_UIT.map((k) => [k, sum(mid.map((x) => x[k]))]).filter((x) => x[1] > 0), in0 };
}
const RF_UIT = ['Winst', 'Dividend', 'Verlies', 'Kosten'];
function rfStroomTile() {
  const S = rfStroom();
  if (!S) return rfLeeg('Geldstroom', 'Zodra je posities hebt met een bekende aankoopprijs, staat hier hoe je geld van inleg naar aandelen liep.');
  const W = mode === 'm' ? 360 : 760, H = Math.max(340, S.mid.length * 36), k = (H - S.mid.length * 22) / S.in0, xm = Math.round(W * 0.44), B = 8;
  const kleur = { Winst: 'var(--gain)', Dividend: 'var(--accent)', Verlies: 'var(--loss)', Kosten: 'var(--ink-2)' };
  const band = (x0, y0, x1, y1, w, c) => '<path d="M' + x0 + ' ' + y0.toFixed(1) + 'C' + (x0 + x1) / 2 + ' ' + y0.toFixed(1) + ' ' + (x0 + x1) / 2 + ' ' + y1.toFixed(1) + ' ' + x1 + ' ' + y1.toFixed(1) + '" stroke="' + c + '" stroke-width="' + Math.max(1, w).toFixed(1) + '"/>';
  const blok = (x, y, h, c) => '<rect x="' + x + '" y="' + y.toFixed(1) + '" width="' + B + '" height="' + Math.max(2, h).toFixed(1) + '" fill="' + c + '"/>';
  const tekst = (x, y, t, end) => '<text x="' + x + '" y="' + y.toFixed(1) + '"' + (end ? ' text-anchor="end"' : '') + '>' + t + '</text>';
  let lijnen = '', vast = '', y = 16;
  const mid = S.mid.map((m) => { const o = { m, y, in: y, uit: y }; y += m.v * k + 22; return o; });
  // Links: de inleg vult de posities van boven naar beneden; de herbelegde opbrengst de rest
  let yl = 16, j = 0, over = mid[0].m.v;
  S.links.forEach(([n, v]) => {
    vast += blok(0, yl, v * k, 'var(--accent)') + tekst(0, yl - 5, esc(T(n) + ' ' + eur(v)));
    let nog = v, ys = yl;
    while (nog > 0.005 && j < mid.length) {
      const d = Math.min(nog, over), w = d * k;
      lijnen += band(B, ys + w / 2, xm, mid[j].in + w / 2, w, 'var(--accent)');
      ys += w; mid[j].in += w; nog -= d; over -= d;
      if (over <= 0.005 && ++j < mid.length) over = mid[j].m.v;
    }
    yl += v * k + 34;
  });
  mid.forEach((o) => { vast += blok(xm, o.y, o.m.v * k, 'var(--ink)') + tekst(xm, o.y - 5, esc(T(o.m.n) + (mode === 'm' ? '' : ' ' + eur(o.m.v)))); });
  // Rechts: wat elke positie opleverde of kostte
  const stap = H / Math.max(1, S.uit.length);
  S.uit.forEach(([n, v], i) => {
    let yr = 30 + i * stap;
    vast += blok(W - B, yr, v * k, kleur[n]) + tekst(W, yr - 18, esc(T(n)), true) + tekst(W, yr - 5, esc(eur(v)), true);
    mid.forEach((o) => { const w = o.m[n] * k; if (!w) return; lijnen += band(xm + B, o.uit + w / 2, W - B, yr + w / 2, w, kleur[n]); o.uit += w; yr += w; });
  });
  const zin = 'Van je inleg zit ' + eur(S.in0) + ' nu in posities en vrij saldo.' + (S.uit.length ? ' Je huidige posities gaven tot nu toe: ' + S.uit.map(([n, v]) => n.toLowerCase() + ' ' + eur(v)).join(', ') + '.' : '');
  return rfHead('Geldstroom', 'full') + '<svg class="rf-flow" viewBox="0 0 ' + W + ' ' + Math.ceil(Math.max(y, yl, H)) + '" role="img" aria-label="' + esc(zin) + '"><g fill="none" opacity=".28">' + lijnen + '</g>' + vast + '</svg>' +
    '<p class="small">' + esc(zin) + '</p><details class="yheat-tbl"><summary>' + esc(T('Als tabel')) + '</summary>' +
    rfTable(['Positie', 'Aankoopprijs'].concat(RF_UIT), S.mid.map((m) => '<tr><th scope="row">' + esc(m.n) + '</th><td class="num">' + esc(eur(m.v)) + '</td>' + RF_UIT.map((n) => '<td class="num">' + esc(m[n] ? eur(m[n]) : '–') + '</td>').join('') + '</tr>')) + '</details>' +
    rfSub(esc('De dikte van elke stroom is het bedrag. ' + (S.links.length > 1 ? 'Herbelegd is winst, dividend of rente die je opnieuw gebruikte. ' : '') + (S.weg > S.in0 * 0.001 ? eur(S.weg) + ' van je inleg is weg aan verlies en kosten bij eerdere verkopen. ' : '') + 'Winst en verlies zijn op papier, zolang je niet verkoopt. Wat je al verkocht hebt, staat er niet in.')) + '</section>';
}

// ---------- 176. Wereldkaart ----------
// Eigen, sterk vereenvoudigde kustlijnen (lengte- en breedtegraad, met de hand getekend voor deze site)
const RF_KUST = '-168 66 -157 71 -141 70 -125 70 -115 68 -95 68 -94 72 -85 70 -81 68 -87 65 -94 61 -94 58 -88 56 -82 55 -80 51 -79 54 -77 57 -78 62 -73 62 -70 59 -65 60 -61 56 -56 52 -60 50 -66 50 -65 48 -61 46 -66 44 -70 43 -74 40 -76 36 -81 31 -80 26 -82 28 -84 30 -90 30 -97 28 -97 22 -94 18 -91 19 -90 21 -87 21 -88 16 -83 15 -83 10 -79 9 -80 7.5 -85 10 -88 13 -95 16 -105 20 -109 26 -113 31 -115 31 -112 27 -110 23 -115 28 -117 33 -121 35 -124 40 -124 47 -130 54 -135 58 -141 60 -147 61 -152 59 -158 56 -164 54.5 -158 58 -162 60 -165 62 -161 64' +
  '|-80 73 -72 71 -62 67 -65 62 -72 64 -78 69 -89 73|-117 71 -105 73 -103 69 -115 69|-90 77 -92 81 -75 83 -62 82 -79 76|-73 78 -60 82 -32 83.5 -18 80 -20 74 -25 70 -40 65 -43 60 -50 62 -54 68 -58 75|-85 22 -80 23 -74 20 -78 20|-74 19.5 -69 19.5 -69 18 -74 18' +
  '|-77 8 -72 12 -62 10.5 -52 5 -50 0 -44 -2.5 -35 -6 -35 -9 -39 -14 -41 -22 -48 -27 -54 -34 -58 -34.5 -57 -38 -62 -39 -65 -43 -66 -47 -69 -52 -66 -55 -72 -53 -75 -48 -73 -40 -71 -30 -70 -18 -76 -14 -81 -6 -80 -2 -78 2' +
  '|-6 36 10 37 11 34 20 31 25 32 32 31 37 21 43 12 51 12 48 5 41 -2 39 -7 40 -15 35 -20 35 -24 32 -28 27 -34 18 -34 15 -27 12 -17 13 -9 9 -1 9 4 4 6.5 -8 4.5 -13 8 -17 14.5 -17 21 -13 28 -10 31|49 -12 50 -16 47 -25 44 -24 44 -17' +
  '|-9 37 -9 43 -2 43.5 -1 46 -5 48.5 2 51 5 53 8 54 8 57 10.5 57.5 10.5 55 14 54 19 54.5 21 57 24 59 29 60 22 60.5 21 63 25 65.5 22 65.8 17 61 19 60 16 56.5 13 55.5 11 59 8 58 5 60 5 62 12 66 18 70 26 71 31 70 41 67 33 66.5 38 64 44 66 44 68 54 68.5 68 69 67 72 80 72.5 87 75 100 77 113 74 128 72.5 140 72.5 160 70 180 69 180 65 177 62.5 163 60 163 57 157 51 155 57 160 61 142 59 136 55 141 53 140 48 135 43.5 130 42.5 127 39.5 129.5 36 126.5 34.5 126 38 122 40.5 118 39 122 37 119 35 122 31 120 27 117 23.5 110 21 106 20 109 13 105 9 100 13.5 100 8 103 4 103.5 1.5 101 3 98.5 8 98 15 94 16 91 22.5 87 21 80 15 80 12 77.5 8 73 17 72.5 21 67 25 57 25.5 51 28 48 30 51 24.5 56.5 26 59 22.5 52 16 43.5 12.7 39 21 35 28 34.5 31.5 36 36 30 36.5 27 37 26 40 35 42 41 41.5 37 45 39 47 33 45 30 46 28 43 28 41.2 24 40.7 23 37 21 38 19 42 14 45 13 44 18 40 16 38 12 42 9 44 3 43 0 39.5 -2 37 -5.5 36' +
  '|-5 50 1 51 1.5 53 -2 56 -2 57.5 -5 58.5 -5 55 -3 54 -5 52|-10 52 -6 52 -6 55 -10 54|-24 65.5 -16 66.5 -14 65 -19 63.4|130 31 131 34 136 35.5 141 41.5 142 39.5 141 36 137 34.5|140 42 142 45.5 145 43.5 143 42|120 23 121.5 25 121 22|120 18 122 18 124 13 126 7 122 7 121 13|95 5.5 104 -2 106 -6 100 -2|105 -6.5 114 -7.5 114 -8.5 106 -7.5|109 1 113 3.5 117 7 119 5 117 0 115 -4 110 -2|119 -5 120 1 125 1.5 121 -2 122 -5|131 -1 141 -2.5 147 -6 150 -10.5 143 -8.5 138 -8 133 -4|80 9.5 82 7 80.5 6' +
  '|114 -22 122 -18 129 -15 132 -11.5 137 -12 136 -15 140 -17.5 142 -11 146 -19 153 -25 153 -31 150 -37.5 144 -38.5 138 -35 131 -31.5 124 -33 118 -35 115 -34|145 -41 148 -41 147 -43.5|173 -35 178 -38 175 -41.5 174 -39|172.5 -41 174 -42 170 -46 167 -46';
// Het midden van elk land (lengte- en breedtegraad)
const RF_PLEK = Object.fromEntries(('US -98 39,CA -105 56,MX -102 23,BR -52 -10,AR -65 -35,CL -71 -33,CO -74 4,PE -75 -10,UY -56 -33,GB -2 53,IE -8 53,FR 2 47,DE 10 51,NL 5 52,BE 4.5 50.5,LU 6 49.6,CH 8 47,AT 14 47.5,IT 12 43,ES -4 40,PT -8 39.5,DK 10 56,SE 15 61,NO 9 61,FI 26 63,PL 19 52,CZ 15 50,HU 19 47,GR 22 39,TR 35 39,IL 35 31,SA 45 24,AE 54 24,QA 51 25,EG 30 27,NG 8 9,KE 38 0,ZA 25 -30,IN 78 22,' +
  'CN 104 35,HK 114 22,TW 121 24,KR 128 36,JP 138 36,SG 104 1,MY 102 4,ID 113 -1,TH 101 15,PH 122 13,VN 107 16,AU 134 -25,NZ 173 -42,KZ 67 48,RU 90 60,IS -19 65,BM -65 32,KY -81 19,JE -2 49').split(',').map((x) => { const [l, a, b] = x.split(' '); return [l, [Number(a), Number(b)]]; }));
function rfKaartTile() {
  const P = rfPieces(M.companies.concat(rfElders())), tot = sum(P.map((x) => x.v));
  if (!tot) return '';
  const L = rfSom(P, 'l'), bekend = sum(L.map((x) => x[1]));
  if (!bekend) return rfLeeg('Wereldkaart', 'Van je posities is het land nog niet bekend. Dat komt mee met de volgende meting van Trading 212.');
  const X = (a) => (a + 170).toFixed(1).replace('.0', ''), Y = (b) => (84 - b).toFixed(1).replace('.0', '');
  const land = RF_KUST.split('|').map((s) => { const g = s.split(' ').map(Number); let d = ''; for (let i = 0; i < g.length; i += 2) d += (i ? 'L' : 'M') + X(g[i]) + ' ' + Y(g[i + 1]); return d + 'Z'; }).join('');
  const stip = L.filter(([l]) => RF_PLEK[l]).map(([l, v]) => '<circle cx="' + X(RF_PLEK[l][0]) + '" cy="' + Y(RF_PLEK[l][1]) + '" r="' + (1.5 + Math.sqrt(v / tot) * 22).toFixed(1) + '"><title>' + esc(rfLandNaam(l) + ': ' + P1.format(v / tot)) + '</title></circle>').join('');
  const rij = L.filter(([l]) => l !== '@overig').slice(0, 10).map(([l, v]) => [rfLandNaam(l), v / tot, P1.format(v / tot)]);
  const rest = 1 - sum(rij.map((r) => Number(r[1])));
  if (rest > 0.0005) rij.push(['Overig of onbekend', rest, P1.format(rest)]);
  return rfHead('Wereldkaart', 'full') + '<svg class="rf-map" viewBox="0 0 352 141" role="img" aria-label="' + esc('Wereldkaart met je verdeling over landen: ' + rij.slice(0, 5).map((r) => r[0] + ' ' + r[2]).join(', ')) + '"><path d="' + land + '"/>' + stip + '</svg>' + rfBars(rij) +
    rfSub(esc('Hoe groter de stip, hoe meer van je geld in dat land zit, ook via je fondsen' + (rfElders().length ? ' en op je andere rekeningen' : '') + '. Van een wereldfonds is de verdeling over landen een benadering. Het land is waar een bedrijf gevestigd is, niet waar het zijn geld verdient.')) + '</section>';
}

// ---------- Inhangen ----------
addTile('an-ret', 'rf-klas', rfKlasTile);
addTile('an-ret', 'rf-week', rfWeekTile);
addTile('an-ret', 'rf-corr', rfCorrTile, rfCorrDraw);
addTile('an-ret', 'rf-gevoel', rfGevoelTile);
addTile('an-exp', 'rf-stroom', rfStroomTile);
addTile('an-exp', 'rf-kaart', rfKaartTile);
addTile('an-exp', 'rf-thema', rfThemaTile);
addTile('an-exp', 'rf-omval', rfOmvalTile);
addTile('an-exp', 'rf-scen', rfScenTile);
addTile('an-exp', 'rf-fiche', rfFactsheetTile);
addTile('an-exp', 'rf-nieuw', rfNieuwTile);
addTile('an-exp', 'rf-volg', rfVolgTile);
addTile('an-exp', 'rf-lek', rfLekTile);

Object.assign(GLOSS, { correlatie: ['Correlatie', 'Hoe sterk twee koersen samen bewegen, van −1 (precies tegengesteld) via 0 (los van elkaar) tot 1 (precies samen).'] });
Object.assign(EN, {
  'Eigen scenario’s': 'Your own scenarios', 'Bewaarde scenario’s': 'Saved scenarios', 'Als één bedrijf omvalt': 'If one company fails', 'Eigen thema’s': 'Your own themes', 'Thema toevoegen': 'Add a theme', 'Thema wijzigen': 'Change theme',
  'Samenhang door de tijd': 'Correlation over time', 'Gevoelig voor rente, olie en dollar': 'Sensitive to rates, oil and the dollar', 'Risicoklasse door de tijd': 'Risk class over time', 'Verwachte bandbreedte': 'Expected range',
  'Nieuw in je fonds': 'New in your fund', 'Volgt je fonds de index?': 'Does your fund track the index?', 'Dividendlek': 'Dividend leakage', 'Je portefeuille als fonds': 'Your portfolio as a fund', 'Grootste belangen': 'Largest holdings',
  'Geldstroom': 'Money flow', 'Wereldkaart': 'World map', 'Herbelegd': 'Reinvested', 'Winst': 'Profit', 'Verlies': 'Loss',
});
