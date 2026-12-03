/* Investeringstracker – politici en insiders achteraf, nieuws bij elkaar en je eigen vragen
 * Het bundelen van berichten zelf staat in js/21-nieuwsplus.js (newsClusters).
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

// Slot op een dag, of het laatste slot ervoor (weekend, feestdag); hooguit zes dagen terug
const vgSlot = (pts, t) => { const p = t == null ? null : priceOn(pts, t); return p && p.v > 0 && t - p.t <= 6 * DAY ? p : null; };
const vgMediaan = (a) => quantile(a, 0.5);
// Wat je typt blijft staan als de pagina ondertussen opnieuw tekent
const vgTyp = new Map();
let vgLaatst = { k: '', t: 0 };
const vgWaarde = (k, v) => esc(vgTyp.has(k) ? vgTyp.get(k) : v || '');
document.addEventListener('input', (e) => {
  const el = near(e, '[data-vg-typ]');
  if (el) { vgTyp.set(el.dataset.vgTyp, el.value); vgLaatst = { k: el.dataset.vgTyp, t: Date.now() }; }
});
function vgFocus(el) {
  if (document.activeElement !== document.body || Date.now() - vgLaatst.t > 60e3) return;
  const f = /** @type {HTMLInputElement|undefined} */ ([...el.querySelectorAll('[data-vg-typ]')].find((x) => x.dataset.vgTyp === vgLaatst.k));
  if (f) { f.focus({ preventScroll: true }); f.setSelectionRange(f.value.length, f.value.length); }
}

// ---------- 222. Vertraging bij politici ----------
// Hoeveel de koers al bewoog tussen de transactie en de melding, en van de melding tot het laatste slot
function vgLag(pts, dag, meld) {
  const a = vgSlot(pts, ymd(dag)), b = vgSlot(pts, ymd(meld)), z = pts[pts.length - 1];
  return { voor: a && b ? b.v / a.v - 1 : null, na: b && z.t > b.t ? z.v / b.v - 1 : null };
}
// Alleen koersen die er al zijn: van je posities, je volglijst en je eigen pies
const vgPts = (sym) => [sym, sym.replace('.', '-'), normTk(sym)].map((s) => noPts((M.mk.ok && M.mk.heldBySym.get(s)) || s)).find((p) => p.length) || [];
function vgLagTekst(r, it) {
  const L = vgLag(vgPts(r.tk), r.date, it.date);
  if (!isNum(L.voor)) return '';
  return tpl`<span class="small vg-lag">tot de melding <b class="${tone(L.voor)}">${spct1(L.voor)}</b>${isNum(L.na) ? tpl`, daarna <b class="${tone(L.na)}">${spct1(L.na)}</b>` : ''}</span>`;
}
const VG_MIN = 5;   // vanaf zoveel transacties een mediaan
function vgLagSom(items, ptsOf) {
  const seen = new Set(), out = { koop: [], verkoop: [], mist: 0 };
  items.forEach((it) => (it.tx || []).forEach((r) => {
    const k = [r.tk, r.date, r.type].join();   // partner en kind melden vaak dezelfde transactie
    if (r.type === 'E' || seen.has(k)) return;
    seen.add(k);
    const L = vgLag(ptsOf(r.tk), r.date, it.date);
    if (isNum(L.voor)) out[r.type === 'P' ? 'koop' : 'verkoop'].push(L); else out.mist++;
  }));
  return out;
}
function vgLagZin(P) {
  const S = vgLagSom(P.items || [], vgPts), n = S.koop.length + S.verkoop.length;
  if (!n && !S.mist) return '';
  const deel = (L, w) => {
    if (L.length < VG_MIN) return '';
    const na = L.map((x) => x.na).filter(isNum);
    return 'Bij ' + L.length + ' ' + w + ' ging de koers tussen transactie en melding ' + spct1(vgMediaan(L.map((x) => x.voor))) + (na.length >= VG_MIN ? ' en van de melding tot nu ' + spct1(vgMediaan(na)) : '') + ' (mediaan).';
  };
  const zin = [deel(S.koop, 'aankopen'), deel(S.verkoop, 'verkopen')].filter(Boolean).join(' ');
  return tpl`<p class="small vg-lagzin"><b>${T('Vertraging')}.</b> ${zin || (n ? 'Van ' + (n === 1 ? 'één transactie is' : n + ' transacties zijn') + ' koersen bekend. Dat is te weinig voor een conclusie.' : 'Van deze transacties zijn geen koersen bekend.')}
    ${zin && n < 20 ? 'Dat is een klein aantal en kan toeval zijn.' : ''} ${S.mist ? S.mist + (S.mist === 1 ? ' transactie telt' : ' transacties tellen') + ' niet mee, omdat de koers ontbreekt: de tracker heeft alleen koersen van aandelen die je hebt, volgt of in een eigen pie hebt.' : ''}</p>`;
}

// ---------- 264. Insiders achteraf ----------
// Per dag één koopmoment: drie bestuurders op dezelfde dag zijn niet drie losse proeven
function vgInsider(list, pts, now) {
  const dagen = [...new Set((list || []).filter((x) => x.code === 'P' && x.date).map((x) => String(x.date).slice(0, 10)))].sort();
  return dagen.map((d) => {
    const t = ymd(d), a = vgSlot(pts, t), na = (n) => { const b = a && t + n * DAY <= now ? vgSlot(pts, t + n * DAY) : null; return b ? b.v / a.v - 1 : null; };
    return { d, m1: na(30), m3: na(91) };
  });
}
function vgInsiderTile() {
  const rows = M.companies.filter((c) => !isFundC(c)).map((c) => {
    const L = vgInsider(((data.research || {})[c.tk] || {}).insider, noPts(c.tk), Date.now());
    return { c, n: L.length, m1: L.map((x) => x.m1).filter(isNum), m3: L.map((x) => x.m3).filter(isNum) };
  }).filter((r) => r.n).sort((a, b) => b.m3.length - a.m3.length || b.m1.length - a.m1.length || b.n - a.n);
  const kop = '<section class="tile pad full"><h3>' + esc(T('Insiders achteraf')) + '</h3>';
  if (!rows.length) return kop + '<p class="muted">Bij je bedrijven zijn in de laatste zes maanden geen aankopen door bestuurders gemeld.</p></section>';
  const m1 = rows.flatMap((r) => r.m1), m3 = rows.flatMap((r) => r.m3);
  const som = (L, w) => (L.length ? w + ' ' + spct1(vgMediaan(L)) + ' (mediaan van ' + L.length + ')' : '');
  const cel = (L) => '<td class="num ' + tone(vgMediaan(L)) + '">' + (L.length ? esc(spct1(vgMediaan(L))) + (L.length > 1 ? '<span class="sub">mediaan van ' + L.length + '</span>' : '') : '–') + '</td>';
  const M1 = moreRows('vg-ins', rows.map((r) => '<tr class="rowlink" data-ticker="' + esc(r.c.tk) + '"><td class="co"><b>' + esc(r.c.tk) + '</b><span class="nm">' + esc(r.c.name) + '</span><span class="sub">' + (r.n === 1 ? '1 aankoop' : r.n + ' aankopen') + '</span></td>' + cel(r.m1) + cel(r.m3) + '</tr>'), 10, 'news');
  return kop + '<p class="small">' + esc(m1.length ? 'Na een aankoop door bestuurders van jouw bedrijven: ' + [som(m1, 'na één maand'), som(m3, 'na drie maanden')].filter(Boolean).join(', ') + '.' : 'De aankopen zijn nog geen maand oud, of er is geen koers van bekend.') +
    (m1.length && m1.length < 20 ? ' <b>Zo’n klein aantal zegt weinig.</b>' : '') + '</p>' +
    '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Bedrijf</th><th class="num">1 maand</th><th class="num">3 maanden</th></tr></thead><tbody>' + M1.rows + '</tbody></table></div>' + M1.btn +
    '<p class="sub" style="margin-top:8px">Vanaf het slot op de dag van de aankoop; meer aankopen op één dag tellen als één. Alleen aankopen op de beurs, uit hoogstens de laatste 25 meldingen per bedrijf in zes maanden. De beweging van de hele markt zit erin. Geen beleggingsadvies.</p></section>';
}

// ---------- 262. Alleen als het jou raakt ----------
// Wat je in een bedrijf hebt: je eigen positie plus wat er via indexfondsen in zit
const vgGeldMem = new WeakMap();
function vgGeld(tk) {
  if (!tk) return { los: 0, via: 0, tot: 0 };
  let m = vgGeldMem.get(M);
  if (!m) vgGeldMem.set(M, m = new Map());
  if (!m.has(tk)) {
    const c = M.byTk.get(tk), los = (c && c.value) || 0;
    const via = sum((overlapModel().per.get(normTk(c && M.mk.ok ? M.mk.sym(tk) : tk)) || []).map((x) => x.eur));
    m.set(tk, { los, via, tot: los + via });
  }
  return m.get(tk);
}
const LS_VG_ORDE = 'tracker.newsOrde';
const VG_ORDE = [['nieuw', 'Nieuwste eerst'], ['geld', 'Jouw geld eerst']];
const vgNieuws = { orde: (() => { try { return localStorage.getItem(LS_VG_ORDE) === 'geld' ? 'geld' : 'nieuw'; } catch (e) { return 'nieuw'; } })() };
function vgNieuwsKies(k) {
  vgNieuws.orde = k;
  try { localStorage.setItem(LS_VG_ORDE, k); } catch (e) { /* niet erg */ }
}
// Bundels op geld: het aandeel waarin je het meest hebt bovenaan, binnen een aandeel nieuwste eerst
function vgNieuwsOrde(cls) {
  if (vgNieuws.orde !== 'geld' || sharedView) return cls;
  const g = new Map(cls.map((c) => [c, Math.max(0, ...c.tks.map((tk) => vgGeld(tk).tot))]));
  return cls.slice().sort((a, b) => g.get(b) - g.get(a) || b.lead.t - a.lead.t);
}
// Achter de bron van een bericht: andere aandelen met hetzelfde artikel, en hoeveel geld je erin hebt
function vgNieuwsMeta(n, tks) {
  const ook = (tks || []).filter((x) => x !== n.tk), g = vgNieuws.orde === 'geld' && !sharedView ? vgGeld(n.tk) : { tot: 0 };
  return (ook.length ? ' · ook bij ' + ook.slice(0, 4).join(', ') + (ook.length > 4 ? ' en ' + (ook.length - 4) + ' meer' : '') : '') +
    (g.tot >= 0.01 ? ' · je hebt ' + eur(g.tot) + (!g.los ? ' via fondsen' : g.via >= 0.01 ? ', waarvan ' + eur(g.via) + ' via fondsen' : '') : '');
}
const vgNieuwsKnop = () => '<div class="vg-orde"><div class="seg light" role="group" aria-label="Volgorde van het nieuws">' +
  VG_ORDE.map(([k, l]) => '<button type="button" data-vg-orde="' + k + '" aria-pressed="' + (vgNieuws.orde === k) + '">' + esc(T(l)) + '</button>').join('') + '</div></div>';
document.addEventListener('click', (e) => {
  const b = near(e, '[data-vg-orde]');
  if (b) { vgNieuwsKies(b.dataset.vgOrde); refresh('news'); }
});

// ---------- 263. Vragen voor de cijfers ----------
// prefs.cijferVragen = { TICKER: [{ d: geschreven op, v: verwachte dag, q: [[vraag, antwoord]], r: dag van de cijfers, u: uitkomst }] }
// Zonder r is de ronde nog open; per bedrijf hoogstens één open ronde en drie oude.
const VG_VRAGEN = 5, VG_OUD = 3, VG_OUD_ALLES = 40;
const vgVragenAll = () => userPrefs().cijferVragen || {};
const vgRondes = (tk) => (Array.isArray(vgVragenAll()[tk]) ? vgVragenAll()[tk] : []);
const vgOpen = (tk) => vgRondes(tk).find((r) => !r.r) || null;
// De dag van de cijfers na het opschrijven van de vragen; null als ze er nog niet zijn.
// Kent na een paar dagen geen bron de uitkomst, dan telt de verwachte dag, tenzij de cijfers kennelijk zijn verschoven.
function vgCijferDag(R, dagen, next, vandaag) {
  const d = dagen.filter((x) => x >= R.d && x < vandaag).sort()[0];
  if (d) return d;
  return R.v && ymd(vandaag) - ymd(R.v) > 3.5 * DAY && !(next && ymd(next) - ymd(R.v) < 45 * DAY) ? R.v : null;
}
function vgCijferDagVan(tk) {
  const R = vgOpen(tk);
  if (!R) return null;
  const sym = M.byTk.has(tk) && M.mk.ok ? M.mk.sym(tk) : tk, H = ext2().earnHist || {}, le = M.ev.lastEarn.get(tk);
  const F = ((ext2().filings && ext2().filings.per && ext2().filings.per[sym]) || {}).list || [];
  const E = earnEventsOf(tk, M.byTk.has(tk));
  return vgCijferDag(R, (H[tk] || []).concat(H[sym] || [], le ? [le.date] : [], F.filter((x) => /2\.02/.test(x.items || '')).map((x) => x.date)).map((x) => String(x).slice(0, 10)), E.next && E.next.date, today10());
}
const vgTeller = (a, b) => (isNum(a) && isNum(b) && b > 0 ? ' (' + (Math.abs(a / b - 1) < 0.0005 ? 'gelijk aan de verwachting' : P1.format(Math.abs(a / b - 1)) + (a > b ? ' boven' : ' onder') + ' verwachting') + ')' : ', verwachting onbekend');
// Winst, omzet en koersreactie bij de cijfers van één dag
function vgUitkomst(tk, dag) {
  const bij = (d) => d && Math.abs(ymd(d) - ymd(dag)) <= 4 * DAY, le = M.ev.lastEarn.get(tk), L = le && bij(le.date) ? le : {};
  const ep = (((data.research || {})[tk] || {}).eps || []).find((x) => ymd(x.period) < ymd(dag) && ymd(dag) - ymd(x.period) < 80 * DAY) || {};
  const winst = isNum(L.eps) ? [L.eps, L.epsEst] : [ep.actual, ep.estimate], mv = earningsMoves(tk).find((m) => bij(m.d));
  const geld = (v) => (Math.abs(v) >= 1e9 ? N1.format(v / 1e9) + ' miljard' : NI.format(v / 1e6) + ' miljoen');
  return [['Winst per aandeel', isNum(winst[0]) ? N2.format(winst[0]) + vgTeller(winst[0], winst[1]) : 'nog niet bekend'],
    ['Omzet', isNum(L.rev) ? geld(L.rev) + vgTeller(L.rev, L.revEst) : 'nog niet bekend'],
    ['Koers na de cijfers', mv ? spct1(mv.move) : 'nog niet bekend', mv ? tone(mv.move) : '']];
}
const vgDatum = (d) => (ymd(d) ? fDM.format(ymd(d)) + ' ' + d.slice(0, 4) : d);
function vgVragenTile(c) {
  if (sharedView || isFundC(c)) return '';
  const tk = c.tk, R = vgOpen(tk), dag = vgCijferDagVan(tk), E = earnEventsOf(tk, M.byTk.has(tk)), oud = vgRondes(tk).filter((x) => x.r);
  const st = '<span class="small plan-status" role="status"></span></div>';
  const body = dag
    ? '<p class="small">De cijfers van ' + esc(vgDatum(dag)) + ' zijn er. Vul in wat het antwoord op je vragen is.</p><div class="vg-cq"><div>' +
      R.q.map(([q, a], i) => '<label class="vg-veld"><b>' + esc(q) + '</b><textarea rows="2" maxlength="240" data-vg-typ="' + esc('a|' + tk + '|' + i) + '" placeholder="Je antwoord">' + vgWaarde('a|' + tk + '|' + i, a) + '</textarea></label>').join('') + '</div>' +
      '<div><p class="small"><b>Uitkomst</b></p>' + kvList(vgUitkomst(tk, dag)) + '</div></div>' +
      '<div class="plan-actions"><button type="button" class="btn primary" data-vg-antw>' + esc(T('Antwoorden bewaren')) + '</button>' + st
    : '<p class="small muted">' + esc(E.next ? 'Volgende cijfers: ' + vgDatum(String(E.next.date).slice(0, 10)) + '.' : 'De datum van de volgende cijfers is nog niet bekend.') + ' Waar let je op? Na de publicatie staan je vragen hier naast de uitkomst.</p>' +
      '<label class="vg-veld">Eén vraag per regel, hooguit ' + VG_VRAGEN + '<textarea rows="4" maxlength="700" data-vg-typ="' + esc('q|' + tk) + '" placeholder="Bijvoorbeeld: groeit de omzet nog boven de 10%?">' + vgWaarde('q|' + tk, R ? R.q.map((x) => x[0]).join('\n') : '') + '</textarea></label>' +
      '<div class="plan-actions"><button type="button" class="btn primary" data-vg-vraag>' + esc(T('Vragen bewaren')) + '</button>' + st;
  return '<section class="tile pad full bz-vol" data-vg-cijfers="' + esc(tk) + '"><h3>' + esc(T('Vragen voor de cijfers')) + '</h3>' + body +
    (oud.length ? '<details class="vg-oud"><summary>' + esc(T('Eerdere vragen')) + ' (' + oud.length + ')</summary>' + oud.slice().reverse().map((x) => '<p class="small"><b>Cijfers van ' + esc(vgDatum(x.r)) + '</b> <span class="muted">' + esc(x.u || '') + '</span></p><ul class="small">' +
      x.q.map(([q, a]) => '<li>' + esc(q) + ' <b>' + esc(a || 'geen antwoord') + '</b></li>').join('') + '</ul>').join('') + '</details>' : '') + '</section>';
}
addTile('bd-nieuws', 'vg-vragen', vgVragenTile, vgFocus);
addTile('volg', 'vg-vragen-v', vgVragenTile, vgFocus);
// Ruimte houden: per bedrijf de laatste drie beantwoorde rondes, en over alles samen de nieuwste veertig
function vgOpruimen(all) {
  const oud = Object.entries(all).flatMap(([tk, L]) => L.filter((x) => x.r).slice(-VG_OUD).map((x) => ({ tk, x }))).sort((a, b) => b.x.r.localeCompare(a.x.r)).slice(0, VG_OUD_ALLES).map((o) => o.x);
  return Object.fromEntries(Object.entries(all).map(([tk, L]) => [tk, L.filter((x) => !x.r || oud.includes(x))]).filter(([, L]) => L.length));
}
document.addEventListener('click', async (e) => {
  const b = near(e, '[data-vg-vraag], [data-vg-antw]');
  if (!b) return;
  const box = /** @type {HTMLElement} */ (b.closest('[data-vg-cijfers]')), tk = box.dataset.vgCijfers, st = box.querySelector('[role="status"]');
  const velden = /** @type {HTMLTextAreaElement[]} */ ([...box.querySelectorAll('textarea')]), R = vgOpen(tk), oud = vgRondes(tk).filter((x) => x.r);
  let nieuw;
  if (b.matches('[data-vg-antw]')) {
    const dag = vgCijferDagVan(tk);
    nieuw = [Object.assign({}, R, { r: dag, u: vgUitkomst(tk, dag).filter((x) => x[1] !== 'nog niet bekend').map((x) => x[0].toLowerCase() + ' ' + x[1]).join('; '), q: R.q.map((x, i) => [x[0], velden[i].value.trim().slice(0, 240)]) })];
  } else {
    const q = [...new Set(velden[0].value.split('\n').map((s) => s.trim().slice(0, 140)).filter(Boolean))].slice(0, VG_VRAGEN);
    const next = earnEventsOf(tk, M.byTk.has(tk)).next;
    nieuw = q.length ? [{ d: R ? R.d : today10(), v: next ? String(next.date).slice(0, 10) : (R && R.v) || null, q: q.map((x) => [x, '']) }] : [];
  }
  b.disabled = true;
  st.textContent = 'Bezig met opslaan…';
  try {
    await savePrefsSafe({ cijferVragen: vgOpruimen(Object.assign({}, vgVragenAll(), { [tk]: oud.concat(nieuw) })) });
    velden.forEach((x) => vgTyp.delete(x.dataset.vgTyp));
    toastOk('Bewaard.');
    rerenderAll();
  } catch (err) { b.disabled = false; st.textContent = 'Opslaan is mislukt: ' + err.message + '.'; st.className = 'small plan-status loss'; }
});
// Op de nieuwspagina, boven het cijferseizoen: bij welke bedrijven je vragen hebt staan
function vgVragenBalk() {
  if (sharedView) return '';
  const L = Object.keys(vgVragenAll()).filter((tk) => vgOpen(tk) && (M.byTk.has(tk) || watchSyms().includes(tk))).map((tk) => ({ tk, n: vgOpen(tk).q.length, dag: vgCijferDagVan(tk) })).sort((a, b) => Number(!!b.dag) - Number(!!a.dag));
  return L.length ? '<p class="small" style="margin-top:8px"><b>' + esc(T('Je vragen voor de cijfers')) + '</b></p><div class="alt-list" style="margin-bottom:12px">' + L.map((x) => '<button type="button" class="alt" data-ticker="' + esc(M.byTk.has(x.tk) ? x.tk : '~' + x.tk) + '"><b>' + esc(x.tk) + '</b>' +
    '<span class="small ' + (x.dag ? 'gain' : 'muted') + '">' + esc((x.n === 1 ? '1 vraag' : x.n + ' vragen') + (x.dag ? ': de cijfers zijn er, vul je antwoord in' : ', wacht op de cijfers')) + '</span></button>').join('') + '</div>' : '';
}

// ---------- 265. Waarom heb ik dit? ----------
// Eén zin per positie, bij de notities van het aankoopdagboek (settings.notes) onder een vaste sleutel zonder tijdstip.
// Staat daar niets, dan telt je laatste notitie bij een aankoop.
const vgSleutel = (tk) => tk + '|000000000';
const vgKoopZin = (tk) => ((M.tx && M.tx.byTk.get(tk)) || []).filter((x) => x.side === 'BUY').sort((a, b) => a.t - b.t).map((x) => notesMap()[noteKey(x)]).filter(Boolean).pop() || '';
const vgZin = (tk) => notesMap()[vgSleutel(tk)] || vgKoopZin(tk);
const vgPaneel = (c) => (!sharedView && vgZin(c.tk) ? tpl`<p class="small vg-paneel"><b>${T('Waarom heb ik dit?')}</b> ${vgZin(c.tk)}</p>` : '');
async function vgZinnen(patch) {
  const next = Object.assign({}, notesMap());
  Object.entries(patch).forEach(([tk, z]) => { if (z) next[vgSleutel(tk)] = z; else delete next[vgSleutel(tk)]; });
  if (Object.keys(next).length > 400) throw new Error('je hebt het maximum van 400 notities; haal er eerst een paar weg');
  await saveSettings({ notes: next });
}
const vgNet = (s) => s.trim().replace(/\s+/g, ' ').slice(0, 160);
addTile('bd-notitie', 'vg-zin', (c) => {
  if (sharedView || c.watch) return '';
  const eigen = notesMap()[vgSleutel(c.tk)], koop = vgKoopZin(c.tk), k = 'z|' + c.tk;
  return '<section class="tile pad"><h3>' + esc(T('Waarom heb ik dit?')) + '</h3>' + (!eigen && koop ? '<p class="small">Je notitie bij de aankoop: “' + esc(koop) + '”</p>' : '') +
    '<form data-vg-zin="' + esc(c.tk) + '" autocomplete="off"><label class="vg-veld">In één zin<input class="search" type="text" maxlength="160" data-vg-typ="' + esc(k) + '" value="' + vgWaarde(k, eigen) + '" placeholder="Bijvoorbeeld: groeit al jaren en betaalt dividend"></label>' +
    '<div class="plan-actions"><button type="submit" class="btn primary">' + esc(T('Bewaren')) + '</button><span class="small plan-status" role="status"></span></div></form></section>';
}, vgFocus);

// Posities die (voor minstens de helft) in een pie zitten: [{ naam, tks }], elke positie hoogstens één keer
function vgPies(companies, t212, eigen, codeVan) {
  const kies = new Map();
  const zet = (naam, c, deel) => { if (c && deel >= 0.5 && !(kies.has(c.tk) && kies.get(c.tk).deel >= deel)) kies.set(c.tk, { naam, deel }); };
  t212.forEach((p) => (p.instruments || []).forEach((i) => { const c = companies.find((x) => codeVan(x) === i.tk || x.tk === i.tk); zet(p.name || 'Pie ' + p.id, c, c && isNum(i.value) && c.value > 0 ? i.value / c.value : 1); }));
  eigen.forEach((p) => p.slices.forEach((s) => { const c = companies.find((x) => x.tk === s.s); zet(p.name, c, c && c.qty > 0 ? (Number(s.q) || 0) / c.qty : 0); }));
  const per = new Map();
  companies.forEach((c) => { const x = kies.get(c.tk); if (x) per.set(x.naam, (per.get(x.naam) || []).concat(c.tk)); });
  return [...per].map(([naam, tks]) => ({ naam, tks }));
}
function vgWaaromTile() {
  if (sharedView || !M.companies.length) return '';
  const alle = M.companies.slice().sort((a, b) => b.value - a.value), leeg = alle.filter((c) => !vgZin(c.tk)), met = alle.filter((c) => vgZin(c.tk));
  const pies = vgPies(leeg, posPies(), pieList(), (c) => String(((data.posExtra || {})[c.tk] || {}).t212 || '').split('_')[0]).filter((p) => p.tks.length > 1);
  const inPie = new Set(pies.flatMap((p) => p.tks)), los = leeg.filter((c) => !inPie.has(c.tk));
  const rij = (k, tks, kop, sub, ph) => '<label class="vg-rij"><span><b>' + esc(kop) + '</b><span class="sub">' + esc(sub) + '</span></span>' +
    '<input class="search" type="text" maxlength="160" enterkeyhint="next" data-vg-typ="' + esc(k) + '" data-vg-tks="' + esc(tks.join()) + '" value="' + vgWaarde(k, '') + '" placeholder="' + esc(ph) + '"></label>';
  const R = moreRows('vg-waarom', los.map((c) => rij('w|' + c.tk, [c.tk], c.tk, c.name + ' · ' + eur(c.value), 'Waarom heb je dit?')), 8, 'analyse');
  return '<section class="tile pad full"><h3>' + esc(T('Waarom heb ik dit?')) + '</h3>' +
    '<p class="small">' + (leeg.length ? met.length + ' van ' + alle.length + ' posities hebben een zin. Vul er een paar in; met Enter ga je naar de volgende. Je hoeft niet alles in één keer te doen.' : 'Al je ' + alle.length + ' posities hebben een zin.') + '</p>' +
    (leeg.length ? '<form data-vg-waarom autocomplete="off">' +
      pies.map((p) => rij('p|' + p.naam, p.tks, 'Pie ' + p.naam.replace(/^pie /i, ''), p.tks.length + ' posities, samen ' + eur(sum(p.tks.map((t) => M.byTk.get(t).value))) + ': ' + p.tks.slice(0, 6).join(', ') + (p.tks.length > 6 ? ' en meer' : ''), 'Eén zin voor deze hele pie')).join('') +
      R.rows + R.btn + '<div class="plan-actions"><button type="submit" class="btn primary">' + esc(T('Bewaren')) + '</button><span class="small plan-status" role="status"></span></div></form>' : '') +
    (met.length ? '<details class="vg-oud"><summary>' + esc(T('Je zinnen')) + ' (' + met.length + ')</summary>' + met.map((c) => '<p class="small"><button type="button" class="linklike" data-ticker="' + esc(c.tk) + '">' + esc(c.tk) + '</button> ' + esc(vgZin(c.tk)) + '</p>').join('') + '</details>' : '') +
    '<p class="sub" style="margin-top:8px">Een notitie bij een aankoop telt ook. Een zin aanpassen kan op de pagina van het bedrijf. Alleen jij ziet dit.</p></section>';
}
addTile('an-trade', 'vg-waarom', vgWaaromTile, vgFocus);
// Enter gaat naar het volgende veld; bij het laatste veld bewaart hij
document.addEventListener('keydown', (e) => {
  const el = near(e, '[data-vg-tks]');
  if (!el || e.key !== 'Enter' || e.isComposing) return;
  const L = /** @type {HTMLInputElement[]} */ ([...el.form.querySelectorAll('[data-vg-tks]')]), next = L[L.indexOf(el) + 1];
  if (next) { e.preventDefault(); next.focus(); }
});
document.addEventListener('submit', async (e) => {
  const f = /** @type {HTMLFormElement} */ (e.target), lijst = f.matches && f.matches('[data-vg-waarom]');
  if (!lijst && !(f.matches && f.matches('[data-vg-zin]'))) return;
  e.preventDefault();
  const velden = /** @type {HTMLInputElement[]} */ ([...f.querySelectorAll('[data-vg-typ]')]), st = f.querySelector('[role="status"]'), patch = {};
  if (lijst) velden.forEach((x) => { if (vgNet(x.value)) x.dataset.vgTks.split(',').forEach((tk) => { patch[tk] = vgNet(x.value); }); });
  else patch[f.dataset.vgZin] = vgNet(velden[0].value);
  const n = Object.keys(patch).length;
  if (!n) { st.textContent = 'Vul eerst een zin in.'; velden[0].focus(); return; }
  st.textContent = 'Bezig met opslaan…';
  try {
    await vgZinnen(patch);
    velden.forEach((x) => vgTyp.delete(x.dataset.vgTyp));
    vgLaatst.k = '';
    toastOk(lijst ? (n === 1 ? 'Eén positie heeft nu een zin.' : n + ' posities hebben nu een zin.') : 'Bewaard.');
    rerenderAll();
    const eerste = lijst && /** @type {HTMLInputElement|null} */ (document.querySelector('[data-vg-waarom] [data-vg-typ]'));
    if (eerste) eerste.focus({ preventScroll: true });
  } catch (err) { st.textContent = 'Opslaan is mislukt: ' + err.message + '.'; st.className = 'small plan-status loss'; }
});

Object.assign(EN, {
  'Vertraging': 'Delay', 'Insiders achteraf': 'Insiders in hindsight', '1 maand': '1 month', '3 maanden': '3 months',
  'Nieuwste eerst': 'Newest first', 'Jouw geld eerst': 'Your money first', 'Vragen voor de cijfers': 'Questions before the results', 'Je vragen voor de cijfers': 'Your questions before the results',
  'Eerdere vragen': 'Earlier questions', 'Uitkomst': 'Outcome', 'Waarom heb ik dit?': 'Why do I own this?', 'Je zinnen': 'Your sentences', 'In één zin': 'In one sentence',
});
