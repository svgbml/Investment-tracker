/* Investeringstracker – nieuws (koers na een bericht, de andere kant, eigen bronnen, bericht naar dagboek) en het
 * orderscherm (cijfers of beurs dicht, noodrem, gevoel bij een order). De Worker-kant staat in worker/src/nieuws-extra.js.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

// Slotkoersen van een aandeel (positie of volglijst); zonder marktgegevens je eigen metingen, los van aan- en verkopen
const noPtsCache = new WeakMap();
function noPts(tk) {
  let m = noPtsCache.get(M);
  if (!m) noPtsCache.set(M, m = new Map());
  if (!m.has(tk)) {
    const p = M.mk.ok ? M.mk.prices(M.byTk.has(tk) ? M.mk.sym(tk) || tk : tk) : [];
    m.set(tk, p.length > 5 || !M.byTk.has(tk) ? p : twrSeries(tk));
  }
  return m.get(tk);
}

// ---------- 138. Wat deed de koers erna? ----------
// Van het laatste slot vóór de dag van het bericht tot het eerste slot minstens 1 en 7 dagen erna. Is dat er nog niet: null.
function noAfter(pts, t, now) {
  const d = dayStart(t), today = dayStart(now);
  const a = pts.filter((p) => p.t < d && p.t >= d - 6 * DAY).pop();
  return [1, 7].map((n) => {
    const from = dayStart(d + n * DAY + 12 * HOUR), b = pts.find((p) => p.t >= from);
    return a && a.v > 0 && b && b.t < today && b.t < from + 6 * DAY ? b.v / a.v - 1 : null;
  });
}

// ---------- 139. De andere kant ----------
// Is het nieuws overwegend positief of negatief, dan het bericht van de andere kant met de meeste bronnen
function noOther(items) {
  const m = nkMood(items);
  if (!/overwegend/.test(m.word)) return null;
  const want = m.tone === 'gain' ? 'neg' : 'pos';
  const c = newsClusters(items.filter((n) => newsTone(n) === want)).sort((a, b) => b.sources.length - a.sources.length || b.lead.t - a.lead.t)[0];
  return c ? { n: c.lead, want, word: m.word } : null;
}

// ---------- 140. Bericht naar het dagboek van het aandeel ----------
async function noDiary(n, note) {
  const list = posDiaryOf(n.tk);
  if (list.length >= DIARY_MAX) throw new Error('het dagboek van ' + n.tk + ' zit vol (' + DIARY_MAX + ' notities); wis er eerst een');
  const url = safeUrl(n.url);
  const head = n.headline.length > 130 ? n.headline.slice(0, 129) + '…' : n.headline;
  const row = [today10(), head + (note.trim() ? ' – ' + note.trim().replace(/\s+/g, ' ').slice(0, 100) : '')];
  if (url !== '#' && url.length <= 300) row.push(url);
  await savePrefsSafe({ posDiary: Object.assign({}, posDiaryAll(), { [n.tk]: list.concat([row]) }) });
}

// ---------- 141. Eigen RSS-bronnen ----------
const noFeeds = () => (data && data.ext2 && data.ext2.rss) || [];
const noFeedKey = () => noFeeds().map((f) => f.id + f.at).join();
function noFeedNews(held, watch) {
  return noFeeds().flatMap((f) => {
    const kind = held.has(f.tk) ? 'mine' : watch.has(f.tk) ? 'watch' : 'market';
    return (f.items || []).map((n) => Object.assign({ tk: kind === 'market' ? null : f.tk, kind, source: f.n }, n));
  });
}
function noFeedsTile() {
  if (sharedView) return '';
  const L = noFeeds(), keys = M.companies.filter((c) => !isFundC(c)).map((c) => c.tk).concat(watchSyms());
  return String(tpl`<section class="tile pad no-feeds"><h3>${T('Eigen nieuwsbronnen')}</h3>
    <p class="small muted">Voeg de RSS-bron van een bedrijf, centrale bank of krant toe. De berichten komen tussen het andere nieuws.</p>
    ${L.length ? tpl`<div class="tx-list">${L.map((f) => tpl`<div class="tx"><span class="tag">${f.tk || T('Markt')}</span>
      <span class="tx-m"><b>${f.n || f.u}</b><span class="${'sub' + (f.err ? ' loss' : '')}">${f.err || (f.items || []).length + ' berichten' + (f.at ? ', bijgewerkt ' + fDT.format(f.at) : '')}</span></span>
      <span class="tx-v"><button type="button" class="icon-x" data-no-feeddel="${f.id}" aria-label="${f.n + ' verwijderen'}">×</button></span></div>`)}</div>` : null}
    <form data-no-feed autocomplete="off"><div class="plan-inputs"><label>Adres van de bron<input class="search" type="url" name="url" required maxlength="400" placeholder="https://…/rss"></label>
      <label>Hoort bij<select class="search" name="tk"><option value="">Markt (geen aandeel)</option>${keys.map((k) => tpl`<option>${k}</option>`)}</select></label>
      <button type="submit" class="btn primary">${T('Bron toevoegen')}</button></div><p class="small plan-status" role="status"></p></form>
    <p class="sub">Hoogstens vijf bronnen, alleen openbare https-adressen. Je Worker kijkt elke twee uur en bewaart alleen koppen, links en een korte samenvatting. Weigert een website dat, dan stopt hij met vragen.</p></section>`);
}
async function noFeedSend(body, st) {
  if (st) { st.textContent = 'Bezig met ophalen…'; st.className = 'small plan-status'; }
  try {
    const r = !demo ? await workerCall('/api/rss', { method: 'POST', body: JSON.stringify(body) })
      : { rss: body.del ? noFeeds().filter((f) => f.id !== body.del) : noFeeds().concat({ id: 'd' + Date.now(), u: body.url, n: 'Voorbeeld: ' + new URL(body.url).hostname, tk: body.tk, at: Date.now(), items: [] }) };
    data.ext2 = Object.assign({}, data.ext2, { rss: r.rss });
    refresh('news');
  } catch (err) { if (st) { st.textContent = foutTekst('De bron kon niet worden opgeslagen', err, ''); st.className = 'small plan-status loss'; } }
}
document.addEventListener('submit', (e) => {
  const f = /** @type {HTMLFormElement} */ (e.target);
  if (!f.matches || !f.matches('[data-no-feed]')) return;
  e.preventDefault();
  const v = new FormData(f);
  noFeedSend({ url: String(v.get('url')).trim(), tk: v.get('tk') }, f.querySelector('.plan-status'));
});

// ---------- 147. Let op: cijfers of beurs dicht ----------
// Gewone openingstijden: New York voor Amerikaanse aandelen, 09:00–17:30 Nederlandse tijd voor de Europese beurzen.
// Van andere beurzen is het onbekend (null).
// shortcut: feestdagen tellen niet mee; Trading 212 laat de order dan wachten tot de beurs opengaat.
function noMarketOpen(t212, t) {
  if (/_US_EQ$/.test(t212 || '')) return usMarketOpen(t);
  if (!/[a-z]_EQ$/.test(t212 || '')) return null;
  const s = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Amsterdam', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(t);
  return !/Sat|Sun/.test(s) && s.slice(-5) >= '09:00' && s.slice(-5) < '17:30';
}
function noHints(I) {
  const out = [], E = earnEventsOf(I.tk || I.sym, !!I.tk), t = E.next ? ymd(E.next.date) : null;
  if (t != null && t <= dayStart(Date.now()) + 7 * DAY) out.push('Let op: ' + I.label + ' publiceert ' + whenText(t) + ' kwartaalcijfers.' + (isNum(E.usual) ? ' Rond eerdere cijfers bewoog de koers gemiddeld ' + P1.format(E.usual) + '.' : ' De koers kan dan sterker bewegen dan normaal.'));
  if (noMarketOpen(I.t212, Date.now()) === false) out.push('De beurs van ' + I.label + ' is nu dicht. Een order wacht tot de beurs opengaat; de koers kan dan anders zijn.');
  return out.map((x) => '<p class="small no-hint">' + esc(x) + '</p>').join('');
}

// ---------- 148. Noodrem: kopen en verkopen uit op alle apparaten ----------
// De Worker bewaart de stand en weigert dan elke order, ook van een apparaat dat dit scherm niet heeft.
const noStop = { on: null, at: null, busy: false };
async function noStopLoad() {
  if (noStop.busy) return;
  noStop.busy = true;
  try { if (demo) noStop.on = !!noStop.on; else { const r = await workerCall('/api/trade/stop', { method: 'GET' }); noStop.on = r.on; noStop.at = r.at; } }
  catch (err) { noStop.on = undefined; }   // oudere Worker of geen verbinding
  noStop.busy = false;
}
const noStopOn = () => noStop.on === true && !paperOn();
function noStopHtml() {
  if (noStop.on === null) { noStopLoad().then(ordRedraw); return '<p class="small muted">Noodrem: bezig met laden…</p>'; }
  if (noStop.on === undefined) return '<p class="small muted">De stand van de noodrem kon niet worden opgehaald. Werk je Worker bij of vernieuw de pagina.</p>';
  return '<div class="no-stop">' + (noStop.on
    ? '<p class="small loss"><b>De noodrem staat aan' + (noStop.at ? ' sinds ' + esc(fDT.format(new Date(noStop.at))) : '') + '.</b> Van geen enkel apparaat gaat een order naar Trading 212.</p>' +
      '<div class="plan-inputs"><label>Typ AANZETTEN om weer te kunnen handelen<input class="search" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" data-no-word></label>' +
      '<button type="button" class="btn ghost" data-no-stop="uit">Kopen en verkopen weer toestaan</button></div>'
    : '<p class="small">Eén druk op de knop zet kopen en verkopen meteen uit, op al je apparaten.</p>' +
      '<button type="button" class="btn ghost danger" data-no-stop="aan">Noodrem: zet kopen en verkopen uit</button>') +
    '<p class="small plan-status" role="status"></p><p class="sub">Orders die al openstaan blijven staan. Bekijk of annuleer ze bij Openstaande orders.</p></div>';
}
addTile('an-trade', 'no-stop', () => (tradingOn() && !sharedView ? '<section class="tile pad"><h3>Noodrem</h3>' + noStopHtml() + '</section>' : ''));
document.addEventListener('click', async (e) => {
  const del = near(e, '[data-no-feeddel]');
  if (del) { noFeedSend({ del: del.dataset.noFeeddel }, document.querySelector('[data-no-feed] .plan-status')); return; }
  const b = near(e, '[data-no-stop]');
  if (!b) return;
  const box = b.closest('.no-stop'), st = box.querySelector('.plan-status'), w = /** @type {HTMLInputElement} */ (box.querySelector('[data-no-word]'));
  const on = b.dataset.noStop === 'aan', bevestig = w ? w.value.trim().toUpperCase() : '';
  if (!on && bevestig !== 'AANZETTEN') { st.textContent = 'Typ eerst AANZETTEN.'; st.className = 'small plan-status loss'; w.focus(); return; }
  b.disabled = true;
  try {
    const r = demo ? { on, at: on ? new Date().toISOString() : null } : await workerCall('/api/trade/stop', { method: 'POST', body: JSON.stringify({ on, bevestig }) });
    noStop.on = r.on; noStop.at = r.at;
    ordRedraw();
    toastOk(on ? 'Kopen en verkopen staat nu uit op al je apparaten.' : 'Kopen en verkopen kan weer.');
  } catch (err) { b.disabled = false; st.textContent = foutTekst(on ? 'De noodrem kon niet worden aangezet' : 'De noodrem staat nog aan', err, ''); st.className = 'small plan-status loss'; }
});

// ---------- 150. Hoe voelde je je? ----------
// prefs.orderFeel = [[tijd, aandeel, 'B' of 'S', gevoel], …]
const NO_FEEL = [['r', 'Rustig'], ['g', 'Gehaast'], ['b', 'Bang om iets te missen']];
const noFeelList = () => (Array.isArray(userPrefs().orderFeel) ? userPrefs().orderFeel : []);
const noFeelBlock = (st) => '<div class="no-feel"><p class="small"><b>Hoe voel je je bij deze order?</b> <span class="muted">(mag je overslaan)</span></p>' +
  '<div class="seg light wrap" role="group" aria-label="Hoe voel je je">' + NO_FEEL.map(([k, l]) => '<button type="button" data-t="feel" data-v="' + k + '" aria-pressed="' + (st.feel === k) + '">' + l + '</button>').join('') + '</div></div>';
const noFeelSave = (I, st) => (st.feel ? savePrefsSafe({ orderFeel: noFeelList().concat([[Date.now(), I.tk || I.sym, st.side === 'SELL' ? 'S' : 'B', st.feel]]).slice(-150) }).catch((err) => toastErr('Je gevoel bij deze order is niet bewaard: ' + err.message + '.')) : null);
// Beweging van het aandeel in het jaar na elke order, gemiddeld per gevoel; jongere orders tellen tot nu toe mee
function noFeelRows(list, ptsOf, now) {
  return NO_FEEL.map(([k, label]) => {
    const L = list.filter((x) => x[3] === k);
    const avg = (side) => mean(L.filter((x) => x[2] === side).map((x) => {
      const pts = ptsOf(x[1]), a = pts.filter((p) => p.t <= x[0]).pop(), b = pts.filter((p) => p.t <= x[0] + YEAR_MS).pop();
      return a && a.v > 0 && b.t > a.t ? b.v / a.v - 1 : null;
    }).filter(isNum));
    return { label, n: L.length, old: L.filter((x) => now - x[0] >= YEAR_MS).length, buy: avg('B'), sell: avg('S') };
  });
}
addTile('an-trade', 'no-feel', () => {
  if (!tradingOn() || sharedView) return '';
  const L = noFeelList(), R = noFeelRows(L, noPts, Date.now()), old = sum(R.map((r) => r.old));
  const c = (v) => '<td class="num ' + tone(v) + '">' + esc(isNum(v) ? spct1(v) : '–') + '</td>';
  return '<section class="tile pad"><h3>Gevoel bij je orders</h3>' + (L.length
    ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Gevoel</th><th class="num">Orders</th><th class="num">Koers na kopen</th><th class="num">Koers na verkopen</th></tr></thead><tbody>' +
      R.map((r) => '<tr><td>' + esc(r.label) + '</td><td class="num">' + r.n + '</td>' + c(r.buy) + c(r.sell) + '</tr>').join('') + '</tbody></table></div>' +
      '<p class="sub" style="margin-top:8px">Gemiddelde beweging van het aandeel tot een jaar na de order. ' + old + ' van ' + L.length + ' orders zijn ouder dan een jaar; de rest telt tot nu toe mee. Bij weinig orders zegt het verschil nog niets. Geen beleggingsadvies.</p>'
    : '<p class="muted">Kies in het orderscherm hoe je je voelt. Hier zie je later hoe de koers daarna liep, per gevoel.</p>') + '</section>';
});

Object.assign(EN, {
  'Noodrem': 'Emergency stop', 'Noodrem: zet kopen en verkopen uit': 'Emergency stop: turn off buying and selling', 'Kopen en verkopen weer toestaan': 'Allow buying and selling again',
  'Gevoel bij je orders': 'How you felt about your orders', 'Gevoel': 'Feeling', 'Rustig': 'Calm', 'Gehaast': 'Rushed', 'Bang om iets te missen': 'Afraid to miss out', 'Koers na kopen': 'Price after buying', 'Koers na verkopen': 'Price after selling',
  'Eigen nieuwsbronnen': 'Your own news sources', 'Bron toevoegen': 'Add source', 'Zoeken in het nieuws': 'Search the news', 'Zoeken': 'Search', 'De andere kant': 'The other side', 'Je bent bij': 'You are up to date',
  'Eerdere berichten tonen': 'Show earlier news', 'In dagboek': 'Add to journal', 'Bewaren': 'Save',
});
