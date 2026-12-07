/* Investeringstracker – meldingen, apparaten en telefoon: meldingen per apparaat en naar Discord, inloggen met een
 * QR-code, codes met alleen leesrechten, dashboard aan de muur, widget, zwevend venster, liggende grafiek en verversen
 * op de achtergrond.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

const apLabel = () => { const u = navigator.userAgent; return /android/i.test(u) ? 'Android' : /iphone|ipad/i.test(u) ? 'iPhone/iPad' : /windows/i.test(u) ? 'Windows' : /mac os/i.test(u) ? 'Mac' : 'Apparaat'; };
const apWhen = (s) => (s ? fDT.format(new Date(s)) : 'nog niet');
const apPost = (path, body) => workerCall(path, { method: 'POST', body: JSON.stringify(body || {}) });
// Klikken op een knop met dit kenmerk; fouten komen in het vak waar de knop staat
function apKlik(attr, fn) {
  document.addEventListener('click', async (e) => {
    const t = /** @type {Element} */ (e.target), b = /** @type {HTMLButtonElement|null} */ (t && t.closest ? t.closest('[' + attr + ']') : null);
    if (!b) return;
    const box = b.closest('.ap-vak') || document.body, st = box.querySelector('.ap-st');
    const say = (m, cls) => { const s = st && st.isConnected ? st : box.querySelector('.ap-st'); if (s) { s.textContent = m; s.className = 'small plan-status ap-st ' + (cls || ''); } };
    b.disabled = true;
    try { await fn(b.getAttribute(attr), b, say, box); } catch (err) { say(foutTekst('Dat lukte niet', err), 'loss'); }
    finally { b.disabled = false; }
  });
}
const AP_DEMO = 'In de voorbeeldweergave gebeurt er niets; met je eigen tracker werkt deze knop.';

// ---------- QR-code tekenen (zelf, zonder externe dienst) ----------
// Bytes, foutcorrectie L, versie 1 t/m 9 (tot 230 tekens). Vast masker 0: elke lezer begrijpt dat.
const AP_QR = [[19, 7, 1], [34, 10, 1], [55, 15, 1], [80, 20, 1], [108, 26, 1], [68, 18, 2], [78, 20, 2], [97, 24, 2], [116, 30, 2]];   // databytes en correctiebytes per blok, aantal blokken
function apQr(text) {
  const data = [...new TextEncoder().encode(text)];
  const v = AP_QR.findIndex(([d, , n]) => data.length + 2 <= d * n) + 1;
  if (!v) throw new Error('de link is te lang voor een QR-code');
  const [dl, el, nb] = AP_QR[v - 1], cap = dl * nb, size = 17 + 4 * v;
  // Kop (4 bits soort, 8 bits lengte), gegevens, afsluiting en opvulling
  const bits = [];
  const put = (x, n) => { for (let i = n - 1; i >= 0; i--) bits.push((x >> i) & 1); };
  put(4, 4); put(data.length, 8); data.forEach((b) => put(b, 8)); put(0, 4);
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).join('').padEnd(8, '0'), 2));
  for (let i = 0; bytes.length < cap; i++) bytes.push(i % 2 ? 17 : 236);
  // Reed-Solomon over GF(256)
  const exp = [1], log = [];
  for (let i = 1; i < 256; i++) { const x = exp[i - 1] << 1; exp[i] = x > 255 ? x ^ 285 : x; }
  for (let i = 0; i < 255; i++) log[exp[i]] = i;
  const mul = (a, b) => (a && b ? exp[(log[a] + log[b]) % 255] : 0);
  let gen = [1];
  for (let i = 0; i < el; i++) gen = gen.concat(0).map((c, j) => c ^ mul(j ? gen[j - 1] : 0, exp[i]));
  const blocks = Array.from({ length: nb }, (_, k) => bytes.slice(k * dl, (k + 1) * dl));
  const ecc = blocks.map((b) => {
    const r = b.concat(Array(el).fill(0));
    for (let i = 0; i < dl; i++) { const f = r[i]; if (f) gen.forEach((g, j) => { r[i + j] ^= mul(g, f); }); }
    return r.slice(dl);
  });
  const all = [];
  for (let i = 0; i < dl; i++) blocks.forEach((b) => all.push(b[i]));
  for (let i = 0; i < el; i++) ecc.forEach((b) => all.push(b[i]));
  // Vaste patronen: zoekblokken, uitlijning, tijdlijnen, vorm- en versiegegevens
  const M1 = Array.from({ length: size }, () => Array(size).fill(null));
  const set = (r, c, x) => { if (r >= 0 && c >= 0 && r < size && c < size) M1[r][c] = x ? 1 : 0; };
  const vak = (r0, c0, n, f) => { for (let r = -n; r <= n; r++) for (let c = -n; c <= n; c++) set(r0 + r, c0 + c, f(Math.max(Math.abs(r), Math.abs(c)))); };
  [[3, 3], [3, size - 4], [size - 4, 3]].forEach(([r, c]) => vak(r, c, 4, (d) => d !== 2 && d !== 4));
  const al = v < 2 ? [] : v < 7 ? [6, size - 7] : [6, (size - 1) / 2, size - 7];
  al.forEach((r) => al.forEach((c) => { if (M1[r][c] === null) vak(r, c, 2, (d) => d !== 1); }));
  for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const fmt = 0b111011111000100;   // foutcorrectie L, masker 0
  for (let i = 0; i < 15; i++) {
    const b = (fmt >> i) & 1;
    set(i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, 8, b);
    set(8, i < 8 ? size - 1 - i : i < 9 ? 7 : 14 - i, b);
  }
  set(size - 8, 8, 1);
  if (v >= 7) {
    let r = v << 12;
    for (let i = 17; i >= 12; i--) if ((r >> i) & 1) r ^= 0x1F25 << (i - 12);
    const ver = (v << 12) | r;
    for (let i = 0; i < 18; i++) { const b = (ver >> i) & 1, a = Math.floor(i / 3), c = size - 11 + (i % 3); set(a, c, b); set(c, a, b); }
  }
  // De gegevens, zigzag van rechtsonder
  let k = 0;
  for (let c = size - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    const omhoog = ((size - 1 - (c > 6 ? c : c + 1)) / 2) % 2 === 0;
    for (let i = 0; i < size; i++) {
      const r = omhoog ? size - 1 - i : i;
      [c, c - 1].forEach((x) => {
        if (M1[r][x] !== null) return;
        const b = k < all.length * 8 ? (all[k >> 3] >> (7 - (k & 7))) & 1 : 0;
        k++;
        M1[r][x] = b ^ ((r + x) % 2 === 0 ? 1 : 0);
      });
    }
  }
  return M1;
}
// Altijd zwart op wit, ook in het donkere thema: anders lezen sommige telefoons hem niet
function apQrSvg(text) {
  const m = apQr(text), n = m.length + 8;
  const d = m.map((row, r) => row.map((x, c) => (x ? 'M' + (c + 4) + ' ' + (r + 4) + 'h1v1h-1z' : '')).join('')).join('');
  return '<svg class="ap-qr" viewBox="0 0 ' + n + ' ' + n + '" role="img" aria-label="QR-code om een apparaat te koppelen" shape-rendering="crispEdges"><rect width="' + n + '" height="' + n + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
}

// ---------- Een apparaat koppelen: de andere kant van de QR-code ----------
// De code staat achter het # en gaat dus niet mee in het adres naar een server. Altijd eerst vragen: anders kan een
// vreemde link je aanmelden bij de Worker van iemand anders.
function apWisApparaat() {
  try { [LS_TOKEN, LS_LAST, 'tracker.lees', 'tracker.wand', 'tracker.vers'].forEach((k) => localStorage.removeItem(k)); } catch (e) { /* niet erg */ }
  snapForget();
  if (self.caches) caches.delete('tracker-api-v1').catch(() => {});
  return Promise.all([idbDel('last'), idbDel('vers'), idbDel(IDB_PREFS_Q)]);
}
function apDialoog(title, body, acts) {
  const dlg = document.createElement('div');
  dlg.className = 'overlay-dlg';
  dlg.innerHTML = '<div class="dlg-card ap-vak" role="dialog" aria-modal="true" aria-label="' + esc(title) + '"><h3>' + esc(title) + '</h3>' + body + '<p class="small plan-status ap-st" role="status"></p><div class="dlg-actions"><button type="button" class="btn ghost" data-ap-dicht>Annuleren</button>' + acts + '</div></div>';
  document.body.appendChild(dlg);
  const sluit = /** @type {HTMLElement} */ (dlg.querySelector('[data-ap-dicht]'));
  sluit.onclick = () => dlg.remove();
  dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') dlg.remove(); });
  sluit.focus();
  return dlg;
}
let apKop = null;
function apKoppelVraag() {
  const m = /^#koppel=([A-Za-z0-9_-]{22})(?:@([A-Za-z0-9.-]{3,80}))?$/.exec(location.hash);
  if (!m) return;
  // Meteen uit de adresbalk en de geschiedenis
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
  const url = m[2] ? 'https://' + m[2] + '/api/data' : CFG.apiUrl || '';
  if (!/^https:\/\/[A-Za-z0-9.-]+\/api\/data$/.test(url)) return;
  apKop = { code: m[1], url };
  apDialoog('Dit apparaat koppelen', String(tpl`<p>Koppelen aan de tracker op <b>${new URL(url).host}</b>. Doe dit alleen als je de QR-code zelf net hebt gemaakt, of als je de maker kent.</p>
    ${getToken() ? raw('<p class="small loss">Dit apparaat heeft al toegang tot een tracker. Die toegang wordt vervangen.</p>') : ''}`),
  '<button type="button" class="btn primary" data-ap-koppel="ja">Koppelen</button>');
}
apKlik('data-ap-koppel', async (act, b, say) => {
  const k = apKop;
  if (!k) return;
  say('Bezig met koppelen…');
  const res = await fetch(k.url.replace(/data$/, 'koppel'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: k.code, label: apLabel() }) });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j || !j.ok) throw new Error((j && j.error) || 'de Worker antwoordde met status ' + res.status);
  await apWisApparaat();
  if (j.soort === 'vol') {
    localStorage.setItem(LS_TOKEN, j.token);
    if (k.url !== CFG.apiUrl) localStorage.setItem(LS_URL, k.url); else localStorage.removeItem(LS_URL);
  } else localStorage.setItem('tracker.lees', JSON.stringify({ origin: new URL(k.url).origin, token: j.token, soort: j.soort }));
  location.replace(location.pathname);
});
// In een venster dat al open was: opnieuw laden, want het beveiligingsbeleid (00-vroeg.js) moet dit adres toestaan
window.addEventListener('hashchange', () => { if (/^#koppel=/.test(location.hash)) location.reload(); });

// ---------- Instellingen: QR-code maken en codes met alleen leesrechten ----------
const AP_SOORT = { lees: 'meekijken', kort: 'widget of dashboard', sync: 'verversen op de achtergrond' };
let apInfo = null, apKan = null;
const apDagen = '<label class="small">Geldig<select data-ap-f="dagen"><option value="0">tot je hem intrekt</option><option value="1">1 dag</option><option value="7">7 dagen</option><option value="30">30 dagen</option><option value="90">90 dagen</option></select></label>';
const apVeld = (box, k) => /** @type {any} */ (box.querySelector('[data-ap-f="' + k + '"]'));
const apKeuze = (box) => ({ dagen: Number(apVeld(box, 'dagen').value), bedragen: apVeld(box, 'bedragen').checked });
function apVak(id, sec, title, after) {
  let el = $(id);
  if (!el) {
    const host = document.querySelector('.set-sec[data-set="' + sec + '"] .install-box');
    if (!host) return null;
    const d = document.createElement('div');
    d.className = 'set-sub ap-vak';
    d.innerHTML = '<h3>' + esc(title) + '</h3><div id="' + id + '"></div><p class="small plan-status ap-st" role="status"></p>';
    const na = after && $(after) && $(after).closest('.set-sub');
    if (na) na.after(d); else host.appendChild(d);
    el = $(id);
  }
  return el;
}
function apTeken() {
  const uit = sharedView ? 'Niet beschikbaar in een gedeelde weergave.' : !demo && (!isWorker() || !getToken()) ? 'Werkt met je eigen Cloudflare Worker.' : '';
  // Alleen wat veranderde: anders verdwijnt een QR-code die je net aan het scannen bent
  const toon = (el, html) => {
    const h = uit ? '<p class="muted small">' + esc(uit) + '</p>' : html;
    if (el && el._h !== h) { el._h = h; el.innerHTML = h; }
  };
  toon(apVak('ap-qr', 'privacy', 'Apparaat toevoegen met een QR-code', 'dev-body'),
    '<p class="muted small">Maak hier een code en scan hem met de camera van je andere apparaat. Hij werkt één keer en vijf minuten lang.</p>' +
    '<div class="alert-rules"><label class="small">Wat mag dat apparaat<select data-ap-f="soort"><option value="vol">alles, dit is van mij</option><option value="lees">alleen meekijken</option><option value="kort">dashboard aan de muur</option></select></label>' + apDagen +
    '<label class="check small"><input type="checkbox" data-ap-f="bedragen" checked> Met bedragen (bij meekijken en dashboard)</label></div>' +
    '<div class="dlg-actions" style="justify-content:flex-start"><button type="button" class="btn ghost" data-ap-qr>QR-code maken</button></div><div class="ap-qr-uit"></div>');
  const L = apInfo && apInfo.lees;
  toon(apVak('ap-lees', 'privacy', 'Codes met alleen leesrechten', 'ap-qr'),
    '<p class="muted small">Voor een apparaat dat je uitleent, een scherm aan de muur of een widget. Zo\'n code kan nooit orders plaatsen en komt niet bij sleutels, instellingen, notities of reservekopieën.</p>' +
    (!L ? '<p class="muted small">Bezig met laden…</p>' : L.length ? '<ul class="log-list">' + L.map((x) => String(tpl`<li><b>${x.label}</b><span class="small muted">${AP_SOORT[x.soort] || x.soort}${x.soort === 'sync' ? '' : x.bedragen ? ', met bedragen' : ', zonder bedragen'} · laatst gebruikt ${apWhen(x.seen)}${x.until ? ' · verloopt ' + apWhen(x.until) : ''}</span><button type="button" class="linklike small danger" data-ap-intrek="${x.id}">Intrekken</button></li>`)).join('') + '</ul>'
      : '<p class="muted small">Er zijn nu geen leescodes.</p>'));
  toon(apVak('ap-wand', 'view', 'Dashboard aan de muur'),
    '<p class="muted small">Een rustig scherm met je totaal, de dag en de grootste bewegingen. Handig op een oude tablet; het scherm blijft aan. Voor een apparaat dat verder niets mag, maak je bij Privacy en veiligheid een QR-code voor het dashboard.</p>' +
    '<div class="dlg-actions" style="justify-content:flex-start"><button type="button" class="btn ghost" data-ap-wand="aan">Hier openen</button></div>');
  toon(apVak('ap-widget', 'install', 'Widget op je Android-telefoon'),
    '<p class="muted small">Met de gratis app KWGT zet je je stand, je stijgers en dalers, je volgende dividend en de lijn van de grote grafiek (1 week) op je beginscherm.</p><ol class="small ap-stap"><li>Maak hieronder de regels en kopieer de regel van de widget die je wilt.</li><li>Installeer <a href="https://play.google.com/store/apps/details?id=org.kustom.widget" target="_blank" rel="noopener">KWGT</a>, houd je beginscherm ingedrukt, kies Widgets en zet een lege KWGT-widget neer.</li><li>Tik op de widget, voeg een Tekst-onderdeel toe en plak de regel in het veld Tekst.</li><li>Voor de lijn (KWGT 3.73 of nieuwer): voeg een Vorm toe met het type Path en plak de regel Lijn als pad. Plak de regel Kleur als formule in de kleur, dan is de lijn groen op een stijgende dag en rood op een dalende. Met de regel Vlak en een tweede Vorm krijg je een vulling onder de lijn.</li><li>Kies Opslaan. KWGT bepaalt zelf hoe vaak hij ververst.</li></ol>' +
    '<div class="alert-rules">' + apDagen + '<label class="check small"><input type="checkbox" data-ap-f="bedragen" checked> Met bedragen</label></div>' +
    '<div class="dlg-actions" style="justify-content:flex-start"><button type="button" class="btn ghost" data-ap-widget>Regels maken</button></div><div class="ap-widget-uit"></div>');
  if ('periodicSync' in (/** @type {any} */ (window).ServiceWorkerRegistration || {}).prototype || demo) {
    toon(apVak('ap-vers', 'install', 'Vers bij openen'),
      '<label class="check"><input type="checkbox" data-ap-vers' + (apVersAan() ? ' checked' : '') + '> De stand een paar keer per dag op de achtergrond ophalen</label>' +
      '<p class="muted small">Alleen in de geïnstalleerde app in Chrome of Edge; de browser bepaalt wanneer. Dit apparaat bewaart daarvoor een aparte code die alleen kan lezen.</p>');
  }
  const S = demo ? (data && data.demoPriv && data.demoPriv.bezoek) : shareExtra && shareExtra.bezoek;
  toon(apVak('ap-bezoek', 'share', 'Hoe vaak je deel-link is geopend', 'sharex-box'),
    !S ? '<p class="muted small">Er is geen deel-link, of hij is nog niet geladen.</p>' : !S.n ? '<p class="muted small">Je deel-link is nog niet geopend.</p>'
      : '<p>' + S.n + ' keer geopend, het laatst op ' + esc(apWhen(S.keer[S.keer.length - 1])) + '.</p><p class="muted small">Eerder: ' + esc(S.keer.slice(0, -1).reverse().map(apWhen).join(', ') || 'niet') + '. Je Worker telt alleen aantallen en tijden, niets over de bezoeker. Openen binnen een half uur telt als één keer.</p>');
  apKanalen(toon);
}
async function apLaad() {
  apInfo = apKan = null;
  if (demo) { const P = (data && data.demoPriv) || {}; apInfo = P.apparaten || null; apKan = P.kanalen || null; }
  apTeken();
  if (demo || sharedView || !isWorker() || !getToken()) return;
  const oud = (id) => (err) => { const el = /** @type {any} */ ($(id)); if (el) el._h = null; if (el) el.innerHTML = '<p class="small loss">' + esc(foutTekst('Dit kon niet worden geladen', err, 'Werk je Worker bij als dit blijft.')) + '</p>'; };
  const links = workerCall('/api/apparaten', { method: 'GET' }).then((j) => { apInfo = j; }), kan = workerCall('/api/kanalen?site=' + encodeURIComponent(location.origin + location.pathname), { method: 'GET' }).then((j) => { apKan = j; });
  await Promise.allSettled([links, kan, workerCall('/api/share', { method: 'GET' }).then((j) => { shareExtra = j; })]);
  apTeken();
  links.then(() => renderLinks()).catch(oud('ap-lees'));
  kan.catch(oud('ap-kan'));
}
apKlik('data-ap-qr', async (x, b, say, box) => {
  const soort = apVeld(box, 'soort').value;
  const r = demo ? { code: 'A'.repeat(22), tot: Date.now() + 3e5 } : await apPost('/api/koppel/nieuw', Object.assign({ soort }, apKeuze(box)));
  const host = new URL(getUrl() || 'https://voorbeeld.workers.dev').host;
  const link = location.origin + location.pathname + '#koppel=' + r.code + (getUrl() === CFG.apiUrl ? '' : '@' + host);
  const uit = /** @type {HTMLElement} */ (box.querySelector('.ap-qr-uit'));
  uit.innerHTML = apQrSvg(link) + '<div class="dlg-actions" style="justify-content:flex-start"><button type="button" class="btn ghost" data-ap-kopie="' + esc(link) + '">Link kopiëren</button></div>';
  say(demo ? 'Voorbeeld: deze code werkt niet.' : 'Geldig tot ' + fHM.format(r.tot) + '. Laat hem aan niemand anders zien.');
  setTimeout(() => { if (uit.isConnected && uit.innerHTML.includes(r.code)) { uit.innerHTML = ''; say('De QR-code is verlopen.'); } }, r.tot - Date.now());
});
apKlik('data-ap-kopie', async (t, b) => { await navigator.clipboard.writeText(t); b.textContent = 'Gekopieerd'; });
apKlik('data-ap-intrek', async (id, b, say) => {
  if (demo) { say(AP_DEMO); return; }
  apInfo.lees = (await apPost('/api/apparaten', { intrek: id })).lees;
  apTeken(); say('Ingetrokken. De code werkt niet meer.');
});
apKlik('data-ap-widget', async (x, b, say, box) => {
  const r = demo ? { code: 'voorbeeld', lees: apInfo && apInfo.lees } : await apPost('/api/apparaten', Object.assign({ soort: 'kort', label: 'Widget' }, apKeuze(box)));
  // Kustom leest het antwoord van de Worker met JSONPath: https://docs.kustom.rocks/docs/reference/functions/wg/
  const regel = (veld) => '$wg("' + (demo ? 'https://voorbeeld.workers.dev' : workerOrigin()) + '/api/kort?token=' + r.code + '", json, ".' + veld + '")$';
  if (apInfo) apInfo.lees = r.lees;
  apTeken();
  const uit = box.querySelector('.ap-widget-uit');
  if (uit) uit.innerHTML = [['Je stand', 'tekst'], ['Stijgers en dalers', 'koersen'], ['Volgend dividend', 'dividend'], ['Lijn (pad)', 'pad'], ['Vlak onder de lijn (pad)', 'vlak'], ['Kleur van vandaag', 'kleur']].map(([naam, veld]) => String(tpl`<p class="small ap-regel"><b>${naam}</b></p><div class="key-in"><input type="text" readonly value="${regel(veld)}" aria-label="Regel voor de widget ${naam}"><button type="button" class="btn ghost" data-ap-kopie="${regel(veld)}">Kopiëren</button></div>`)).join('');
  say(demo ? 'Voorbeeld: deze regels werken niet.' : 'Je ziet deze regels maar één keer. De code erin kan alleen een paar getallen lezen; intrekken kan bij Privacy en veiligheid.');
});

// ---------- Instellingen: welke melding waarheen, en een dag stil ----------
function apKanalen(toon) {
  const K = apKan;
  const rij = (id, naam, o, extra) => '<details class="advanced" data-ap-kan="' + esc(id) + '"><summary>' + esc(naam) + (o.uit.length ? ' · ' + o.uit.length + ' uit' : '') + '</summary><div class="alert-rules">' +
    K.soorten.map(([k, l]) => '<label class="check small"><input type="checkbox" data-ap-soort="' + esc(k) + '"' + (o.uit.includes(k) ? '' : ' checked') + '> ' + esc(l) + '</label>').join('') + (extra || '') + '</div></details>';
  toon(apVak('ap-kan', 'push', 'Welke melding waarheen', 'quiet-body'), !K ? '<p class="muted small">Bezig met laden…</p>'
    : '<p class="muted small">Standaard krijgt elk apparaat alles. Vink uit wat je ergens niet wilt.</p>' +
      K.apparaten.map((a) => rij(a.id, a.label, a, '<label class="check small"><input type="checkbox" data-ap-stand' + (a.stand ? ' checked' : '') + '> Stand als vaste melding</label>')).join('') +
      (K.apparaten.length ? '<p class="muted small">De vaste melding is stil en vervangt zichzelf elk uur tijdens de handelsdagen, behalve in je stille uren. Bedragen staan er alleen in als je ze op dat apparaat toont (het oog). Je kunt hem wegvegen; het volgende uur komt hij terug.</p>' : '') +
      (K.discord.aan ? rij('discord', 'Discord', K.discord, '<label class="check small"><input type="checkbox" data-ap-bedragen' + (K.discord.bedragen ? ' checked' : '') + '> Met bedragen in euro</label>')
        : '<p class="muted small">Wil je meldingen ook in Discord? Plak een webhook bij Koppelingen.</p>') +
      (K.apparaten.length || K.discord.aan ? '' : '<p class="muted small">Er is nog geen apparaat aangemeld voor meldingen.</p>') +
      '<div class="dlg-actions" style="justify-content:flex-start">' + (K.discord.aan ? '<button type="button" class="btn ghost" data-ap-disc>Testbericht naar Discord</button>' : '') +
      '<button type="button" class="btn ghost" data-ap-stil="' + (K.stil ? '' : '1') + '">' + (K.stil ? 'Meldingen weer aan' : 'Een dag stil') + '</button></div>' +
      (K.stil ? '<p class="small">Alle meldingen wachten tot ' + esc(apWhen(K.stil)) + '.</p>' : ''));
}
document.addEventListener('change', async (e) => {
  const t = /** @type {HTMLInputElement} */ (e.target), d = /** @type {HTMLElement|null} */ (t.closest ? t.closest('[data-ap-kan]') : null);
  if (!d) return;
  const st = d.closest('.ap-vak').querySelector('.ap-st');
  const uit = /** @type {HTMLInputElement[]} */ ([...d.querySelectorAll('[data-ap-soort]')]).filter((x) => !x.checked).map((x) => x.dataset.apSoort);
  const b = /** @type {HTMLInputElement|null} */ (d.querySelector('[data-ap-bedragen]')), s = /** @type {HTMLInputElement|null} */ (d.querySelector('[data-ap-stand]'));
  try {
    if (demo) { st.textContent = AP_DEMO; return; }
    const j = await apPost('/api/kanalen', { id: d.dataset.apKan, uit, bedragen: !!(b && b.checked), stand: !!(s && s.checked) });
    apKan = j; st.textContent = 'Opgeslagen.';   // niet opnieuw tekenen: de lijst blijft open
  } catch (err) { st.textContent = foutTekst('De keuze kon niet worden opgeslagen', err); t.checked = !t.checked; }
});
apKlik('data-ap-disc', async (x, b, say) => { if (demo) { say(AP_DEMO); return; } say('Bezig…'); say((await apPost('/api/kanalen/test')).message, 'gain'); });
apKlik('data-ap-stil', async (aan, b, say) => { if (demo) { say(AP_DEMO); return; } apKan = await apPost('/api/kanalen', { stil: !!aan }); apTeken(); });

// Koppelingen: Discord, en een opmerking als de Trading 212-sleutel meer mag dan nodig is
LINKS.push({ id: 'discord', title: 'Discord (meldingen, optioneel)', need: 'webhook', what: 'Stuurt je meldingen ook naar een kanaal in Discord. Maak in Discord een webhook (kanaalinstellingen, Integraties, Webhooks) en plak het adres hier. Elke melding krijgt een kleur per soort en een link naar je site. Standaard gaan er geen bedragen mee; welke meldingen je krijgt en een testbericht staan bij Meldingen.',
  keys: [['DISCORD_WEBHOOK', 'Webhook-adres']], href: 'https://support.discord.com/hc/nl/articles/228383668' });
LINK_SOURCES.discord = ['discord'];
/** @type {any} */ (SOURCE_NAMES).discord = 'Discord';
const apLinkExtra = (id) => {
  if (id !== 't212' || !apInfo || (typeof tradingOn === 'function' && tradingOn())) return '';
  if (apInfo.ruim == null) return '<p class="small"><button type="button" class="btn ghost" data-ap-recht>Controleer of deze sleutel orders mag plaatsen</button></p>';
  return '<p class="small">' + (apInfo.ruim ? '<span class="tag">Tip</span> Deze sleutel mag ook orders plaatsen, terwijl kopen en verkopen uitstaat. Een sleutel met alleen leesrechten is genoeg; die maak je in de Trading 212-app.' : 'Deze sleutel mag geen orders plaatsen.') + '</p>';
};
document.addEventListener('click', async (e) => {
  const b = near(e, '[data-ap-recht]');
  if (!b) return;
  b.disabled = true;
  try {
    const j = await workerCall('/api/apparaten/sleutel', { method: 'POST' });
    apInfo.ruim = j.ruim;
    b.parentElement.outerHTML = j.ruim == null ? '<p class="small">Dat was nu niet te controleren. Probeer het later opnieuw.</p>' : apLinkExtra('t212');
  } catch (err) { b.disabled = false; toastErr(foutTekst('Controleren is niet gelukt', err, 'Probeer het later opnieuw.')); }
});

// ---------- Koersalarm vanaf de top ----------
// Hoogste slotkoers van het afgelopen jaar, alleen als die in dezelfde munt lijkt te staan als de koers nu
function apHoogste(sym) {
  const mk = (data && data.market) || {}, pts = ((mk.prices || {})[(mk.symbols || {})[sym] || sym] || []).slice(-252).map((p) => Number(p[1])).filter((v) => v > 0);
  const { price } = symPrice(sym), last = pts[pts.length - 1];
  return isNum(price) && last && Math.abs(last / price - 1) < 0.2 ? Math.max(price, ...pts) : isNum(price) ? price : 0;
}
document.addEventListener('change', (e) => {
  const t = /** @type {HTMLSelectElement} */ (e.target);
  if (!t.matches || !t.matches('[data-pa="op"], [data-ad-f="op"]')) return;
  const box = /** @type {HTMLElement} */ (t.parentElement.querySelector('.eur-in')), inp = box.querySelector('input'), was = box.dataset.cur;
  if (t.value === 'top') { if (was == null) { box.dataset.cur = box.firstChild.nodeValue; box.dataset.val = inp.value; } box.firstChild.nodeValue = '% '; inp.value = '10'; inp.setAttribute('aria-label', 'Percentage onder de hoogste koers'); }
  else if (was != null) { box.firstChild.nodeValue = was; inp.value = box.dataset.val; delete box.dataset.cur; inp.setAttribute('aria-label', 'Koers voor het alarm'); }
});

// ---------- Dashboard aan de muur ----------
// Met een dashboardcode komt alles van de korte route; op je eigen apparaat uit de gegevens die er al zijn
const apLees = (() => { try { return JSON.parse(localStorage.getItem('tracker.lees') || 'null'); } catch (e) { return null; } })();
const apWandCode = !!(apLees && apLees.soort === 'kort' && !getToken() && !startDemo());
function startDemo() { return new URLSearchParams(location.search).has('demo'); }
let apWandEl = null, apWandT = 0, apLamp = null;
async function apKort() {
  if (apWandCode) {
    const res = await fetch(apLees.origin + '/api/kort', { cache: 'no-store', headers: { Authorization: 'Bearer ' + apLees.token } });
    const j = await res.json().catch(() => null);
    if (!res.ok || !j || !j.ok) throw new Error((j && j.error) || 'de Worker antwoordde met status ' + res.status);
    return j;
  }
  if (!M) throw new Error('er zijn nog geen gegevens');
  const lw = M.weeks[M.weeks.length - 1];
  return { gemeten: M.lastT, waarde: M.totalValue, rekening: M.accountNow, vandaag: M.tot.change, vandaagPct: M.tot.changePct, weekPct: lw ? lw.weekResultPct : null,
    bewegers: M.companies.filter((c) => isNum(c.changePct)).sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct)).slice(0, 6).map((c) => [c.tk, c.changePct]), lijn: M.weeks.slice(-26).map((w) => w.accountValue) };
}
function apWandHtml(k) {
  const geld = isNum(k.waarde), p = (v) => '<span class="' + tone(v) + '">' + (isNum(v) ? spct(v) : '–') + '</span>';
  const t = k.gemeten ? new Date(k.gemeten) : null, dag = t && dayKey(t) !== dayKey(Date.now()) ? 'op ' + fD.format(t) : 'vandaag';
  return '<p class="ap-klok">' + esc(fHM.format(Date.now())) + '</p>' +
    '<p class="ap-groot">' + (geld ? esc(eur(k.waarde)) : p(k.vandaagPct)) + '</p>' +
    '<p class="ap-dag">' + [!isNum(k.vandaagPct) ? '' : geld ? '<span class="' + tone(k.vandaag) + '">' + esc(seur(k.vandaag)) + '</span> (' + p(k.vandaagPct) + ') ' + esc(dag) : esc(dag), isNum(k.weekPct) ? 'laatste week ' + p(k.weekPct) : ''].filter(Boolean).join(' · ') + '</p>' +
    ((k.lijn || []).length > 1 ? spark(k.lijn.map((v, i) => ({ t: i, v })), C.accent, 'ap-lijn') : '') +
    '<ul class="ap-bew">' + (k.bewegers || []).map(([tk, v]) => '<li><b>' + esc(tk) + '</b> ' + p(v) + '</li>').join('') + '</ul>' +
    '<p class="small muted">Gemeten ' + esc(k.gemeten ? apWhen(k.gemeten) : 'nog niet') + '</p>';
}
async function apWandVul() {
  clearTimeout(apWandT);
  if (!apWandEl) return;
  const host = apWandEl.querySelector('.ap-wand-in');
  try { host.innerHTML = apWandHtml(await apKort()); }
  catch (err) { if (!host.querySelector('.ap-groot')) host.innerHTML = '<p>' + esc(foutTekst('Het dashboard kon niet worden geladen', err)) + '</p>'; }
  apWandT = setTimeout(apWandVul, apWandCode ? 5 * 60e3 : 60e3);
}
async function apWakker() { try { apLamp = apWandEl && !document.hidden ? await /** @type {any} */ (navigator).wakeLock.request('screen') : null; } catch (e) { apLamp = null; } }
function apWand(aan) {
  if (!aan) {
    if (apWandEl) apWandEl.remove();
    apWandEl = null; clearTimeout(apWandT);
    if (apLamp) apLamp.release().catch(() => {});
    try { localStorage.removeItem('tracker.wand'); } catch (e) { /* niet erg */ }
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    return;
  }
  if (apWandEl) return;
  apWandEl = document.createElement('div');
  apWandEl.className = 'ap-wand';
  apWandEl.setAttribute('role', 'dialog'); apWandEl.setAttribute('aria-modal', 'true'); apWandEl.setAttribute('aria-label', 'Dashboard aan de muur');
  apWandEl.innerHTML = '<div class="ap-wand-in"></div><div class="ap-wand-k"><button type="button" class="btn ghost" data-ap-wand="vol">Volledig scherm</button><button type="button" class="btn ghost" data-ap-wand="' + (apWandCode ? 'los' : 'uit') + '">' + (apWandCode ? 'Loskoppelen' : 'Sluiten') + '</button></div>';
  document.body.appendChild(apWandEl);
  /** @type {HTMLElement} */ (apWandEl.querySelector('button')).focus();
  if (!demo && !apWandCode) try { localStorage.setItem('tracker.wand', '1'); } catch (e) { /* niet erg */ }
  apWandVul(); apWakker();
}
apKlik('data-ap-wand', async (act) => {
  if (act === 'vol') { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
  else if (act === 'los') { if (confirm('Dit apparaat loskoppelen van de tracker?')) { await apWisApparaat(); location.reload(); } }
  else { const d = /** @type {HTMLDialogElement} */ ($('dlg-settings')); if (d.open) d.close(); apWand(act === 'aan'); }
});
document.addEventListener('visibilitychange', () => { if (apWandEl && !document.hidden) { apWakker(); apWandVul(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && apWandEl && !apWandCode) apWand(false); });

// Meekijken met een leescode (sharedView in 02-instellingen.js): zelf weer kunnen stoppen
if (sharedView && sharedView.lees) $('share-banner').innerHTML = 'Je kijkt mee met de tracker van iemand anders. Je kunt niets wijzigen. <button type="button" class="linklike" data-ap-wand="los">Loskoppelen</button>';

// ---------- Zwevend venster (Chrome en Edge op de computer) ----------
let apPip = null;
function apPipVul() {
  if (!apPip || !M) return;
  const doc = apPip.document, sel = doc.querySelector('select'), c = M.byTk.get(sel.value);
  const v = c ? (c.qty ? c.value / c.qty : c.value) : heroAmount(), pct = c ? c.changePct : M.tot.changePct;
  doc.querySelector('b').textContent = eur(v);
  const s = doc.querySelector('span');
  s.textContent = isNum(pct) ? spct(pct) + ' ' + M.dayWord : '';
  s.style.color = getComputedStyle(document.documentElement).getPropertyValue(pct < 0 ? '--loss' : '--gain');
}
async function apZweef() {
  if (apPip) { apPip.close(); return; }
  apPip = await /** @type {any} */ (window).documentPictureInPicture.requestWindow({ width: 280, height: 130 });
  const cs = getComputedStyle(document.documentElement), doc = apPip.document, kleur = (k) => cs.getPropertyValue(k).trim();
  doc.title = 'Investeringstracker';
  doc.body.style.cssText = 'margin:0;padding:12px 16px;font:15px Inter,system-ui,sans-serif;background:' + kleur('--page') + ';color:' + kleur('--ink');
  doc.body.innerHTML = '<select aria-label="Wat je volgt" style="font:inherit;background:transparent;color:inherit;border:0;max-width:100%"><option value="">Totaal</option>' + M.companies.slice().sort((a, b) => b.value - a.value).map((c) => '<option value="' + esc(c.tk) + '">' + esc(c.name) + '</option>').join('') + '</select><div style="font-size:30px;margin:4px 0"><b></b></div><span></span>';
  doc.querySelectorAll('option').forEach((o) => { o.style.color = '#000'; o.style.background = '#fff'; });
  doc.querySelector('select').onchange = apPipVul;
  apPipVul();
  const t = setInterval(apPipVul, 2000);
  apPip.addEventListener('pagehide', () => { clearInterval(t); apPip = null; });
}
if ('documentPictureInPicture' in window && $('hero-label')) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'live-pill ap-zweef'; b.textContent = 'Zwevend venster';
  b.title = 'Je totaal of één koers in een klein venster boven andere programma\'s';
  b.onclick = () => apZweef().catch((err) => { apPip = null; toastErr(foutTekst('Het zwevende venster kon niet openen', err)); });
  $('hero-label').parentElement.appendChild(b);
}

// ---------- Telefoon liggend: de grafiek vult het scherm ----------
const apLig = window.matchMedia('(orientation: landscape) and (max-height: 500px) and (pointer: coarse)');
let apLigEl = null;
function apLiggend() {
  if (apLigEl) { apLigEl.remove(); apLigEl = null; }
  if (!apLig.matches || !M || apWandEl || document.querySelector('dialog[open], .overlay-dlg, .fast-full')) return;
  // De bovenste lijngrafiek die nu in beeld is
  const host = /** @type {any} */ ([...document.querySelectorAll('.chart')].filter((h) => {
    const r = h.getBoundingClientRect();
    return /** @type {any} */ (h)._lc && r.width > 0 && r.bottom > 40 && r.top < innerHeight;
  })[0]);
  if (!host) return;
  apLigEl = document.createElement('div');
  apLigEl.className = 'ap-lig';
  apLigEl.innerHTML = '<button type="button" class="btn ghost" aria-label="Grafiek sluiten">Sluiten</button><div class="chart" role="img" aria-label="' + esc(host.getAttribute('aria-label') || 'Grafiek') + '"></div><div class="xlabels"></div>';
  document.body.appendChild(apLigEl);
  apLigEl.querySelector('button').onclick = () => { apLigEl.remove(); apLigEl = null; };
  const { sets, o } = host._lc;
  lineChart(apLigEl.querySelector('.chart'), sets, Object.assign({}, o, { xl: apLigEl.querySelector('.xlabels'), top: undefined, markers: [], measure: undefined, measureEl: undefined, animate: false }));
}
// Pas na het omzetten van de indeling (telefoon liggend is breder dan 700 px en krijgt dus de brede weergave)
apLig.addEventListener('change', () => setTimeout(apLiggend, 450));

// ---------- Geopend door het systeem: een csv-bestand, of een snelkoppeling terwijl de app al open is ----------
let apCsvFile = null;
async function apCsv(file) {
  apCsvFile = file;
  let P = null, fout = '';
  try { P = parseT212Csv(await file.text()); } catch (err) { fout = err.message; }
  apDialoog('Export van Trading 212 inlezen', P ? String(tpl`<p><b>${file.name}</b>: ${P.orders.length} × order, ${P.dividends.length} × dividend en ${P.interest.length} × rente. Wat er al is, wordt overgeslagen.</p>`)
    : '<p class="loss">' + esc('Dit bestand kan niet worden ingelezen: ' + fout + '.') + '</p>', P ? '<button type="button" class="btn primary" data-ap-csv>Inlezen</button>' : '');
}
apKlik('data-ap-csv', async (x, b, say) => {
  // De bestaande import op Plannen doet het werk en laat daar de uitkomst zien
  location.hash = '#plannen';
  let el = null;
  for (let i = 0; i < 40 && !el; i++) { await new Promise((ok) => setTimeout(ok, 150)); el = /** @type {HTMLInputElement|null} */ (document.querySelector('input[data-t212csv]')); }
  if (!el) throw new Error('de import op Plannen is nog niet geladen');
  const dt = new DataTransfer(); dt.items.add(apCsvFile);
  el.files = dt.files;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  b.closest('.overlay-dlg').remove();
  el.closest('section, .tile').scrollIntoView({ block: 'center' });
});
if ('launchQueue' in window) {
  /** @type {any} */ (window).launchQueue.setConsumer(async (p) => {
    if (p.files && p.files.length) { apCsv(await p.files[0].getFile()); return; }
    if (!p.targetURL) return;
    // Het bestaande venster krijgt de vraag (launch_handler in het manifest) en gaat zelf naar de juiste plek
    const u = new URL(p.targetURL);
    if (u.search && u.search !== location.search) location.assign(u.href);
    else if (u.hash && u.hash !== location.hash) location.hash = u.hash;
  });
}

// ---------- Vers bij openen: de service worker haalt de stand op de achtergrond op ----------
const apVersAan = () => { try { return localStorage.getItem('tracker.vers') === '1'; } catch (e) { return false; } };
async function apVers(aan) {
  const reg = /** @type {any} */ (await navigator.serviceWorker.ready);
  if (aan) {
    const perm = await navigator.permissions.query(/** @type {any} */ ({ name: 'periodic-background-sync' }));
    if (perm.state !== 'granted') throw new Error('de browser staat dit pas toe als de tracker als app is geïnstalleerd en je hem vaker gebruikt');
    const r = await apPost('/api/apparaten', { soort: 'sync', label: apLabel() });
    await idbSet('vers', { url: getUrl(), token: r.code, id: r.id });
    await reg.periodicSync.register('tracker-vers', { minInterval: 4 * 36e5 });
  } else {
    const o = await idbGet('vers');
    await reg.periodicSync.unregister('tracker-vers');
    await idbDel('vers');
    if (o && o.id) await apPost('/api/apparaten', { intrek: o.id }).catch(() => {});
  }
  localStorage.setItem('tracker.vers', aan ? '1' : '0');
}
document.addEventListener('change', async (e) => {
  const t = /** @type {HTMLInputElement} */ (e.target);
  if (!t.matches || !t.matches('[data-ap-vers]')) return;
  const st = t.closest('.ap-vak').querySelector('.ap-st');
  try { if (demo) { st.textContent = AP_DEMO; return; } await apVers(t.checked); st.textContent = t.checked ? 'Aan op dit apparaat.' : 'Uit op dit apparaat.'; }
  catch (err) { t.checked = apVersAan(); st.textContent = foutTekst('Dit kon niet worden gewijzigd', err); }
});
// "Code vergeten" wist ook de leescode van de achtergrond
$('form-settings').addEventListener('submit', (e) => { if (e.submitter && /** @type {any} */ (e.submitter).value === 'forget') { idbDel('vers'); try { localStorage.removeItem('tracker.vers'); } catch (err) { /* niet erg */ } } });

// ---------- Zoeken in instellingen, vertalingen en starten ----------
SET_INDEX.push(['push', 'Welke melding waarheen', 'discord kanaal apparaat soort melding dag stil dempen', 'ap-kan'], ['privacy', 'Apparaat toevoegen met een QR-code', 'qr scannen koppelen inloggen telefoon nieuw apparaat', 'ap-qr'],
  ['privacy', 'Codes met alleen leesrechten', 'uitlenen meekijken lezen code intrekken', 'ap-lees'], ['view', 'Dashboard aan de muur', 'tablet wand scherm kiosk', 'ap-wand'],
  ['install', 'Widget op je Android-telefoon', 'widget kwgt beginscherm android', 'ap-widget'], ['install', 'Vers bij openen', 'achtergrond verversen sync', 'ap-vers'], ['share', 'Hoe vaak je deel-link is geopend', 'teller bezoek geopend link', 'ap-bezoek']);
Object.assign(EN, {
  'Welke melding waarheen': 'Which notification goes where', 'Apparaat toevoegen met een QR-code': 'Add a device with a QR code', 'Codes met alleen leesrechten': 'Read-only codes',
  'Dashboard aan de muur': 'Wall dashboard', 'Widget op je Android-telefoon': 'Widget on your Android phone', 'Vers bij openen': 'Fresh when opened', 'Hoe vaak je deel-link is geopend': 'How often your share link was opened',
  'QR-code maken': 'Make QR code', 'Link kopiëren': 'Copy link', 'Intrekken': 'Revoke', 'Hier openen': 'Open here', 'Regel maken': 'Make the line', 'Een dag stil': 'Mute for a day', 'Meldingen weer aan': 'Unmute notifications',
  'Testbericht naar Discord': 'Test message to Discord', 'Zwevend venster': 'Floating window', 'Volledig scherm': 'Full screen', 'Loskoppelen': 'Disconnect', 'Koppelen': 'Connect', 'Dit apparaat koppelen': 'Connect this device',
  'Export van Trading 212 inlezen': 'Import Trading 212 export', 'Inlezen': 'Import', 'Nieuwe hoogste stand (hoogstens één keer per maand)': 'New all-time high (at most once a month)', 'Weekoverzicht op zaterdag': 'Weekly summary on Saturday',
});
apKoppelVraag();
if (apWandCode) apWand(true);
// Dit apparaat hing aan de muur: na herladen weer openen zodra er gegevens zijn
defineView('apWand', () => { if (apWandEl) apWandVul(); else if (!demo && M) { try { if (localStorage.getItem('tracker.wand') === '1') apWand(true); } catch (e) { /* niet erg */ } } });
