/* Investeringstracker – service worker
 * Bewaart de bestanden van de website, zodat hij ook zonder verbinding opent.
 * Eerst het netwerk (zodat updates direct binnenkomen), bij geen verbinding de bewaarde versie.
 * Gegevens van de Worker (/api/data) gaan ook via het netwerk, maar worden apart bewaard: zonder verbinding
 * komt de laatst binnengekomen stand uit die opslag, met de kop X-Tracker-Cached erbij. De site bewaart
 * de laatste stand daarnaast zelf in IndexedDB.
 */
const CACHE = 'tracker-v135';
// Aparte opslag voor de gegevens van je Worker: die blijft staan als de site zelf een nieuwe versie krijgt
const API_CACHE = 'tracker-api-v1';
const FILES = ['./', './index.html', './style.css?v=135', './ontwerp.css?v=135', './config.js?v=135', './manifest.webmanifest',
  './js/00-vroeg.js?v=135', './js/00-kern.js?v=135', './js/01-basis.js?v=135', './js/02-instellingen.js?v=135', './js/03-model.js?v=135', './js/04-grafieken.js?v=135', './js/05-portefeuille.js?v=135', './js/06-plannen.js?v=135', './js/07-onderzoek.js?v=135', './js/08-risico.js?v=135', './js/09-weergaven.js?v=135', './js/10-navigatie.js?v=135', './js/11-uitbreidingen.js?v=135', './js/12-nieuws.js?v=135', './js/13-app.js?v=135', './js/14-demo.js?v=135', './js/15-prestaties.js?v=135', './js/15-ui.js?v=135', './js/15-risico-analyse.js?v=135', './js/15-toon.js?v=135', './js/15-bronnen.js?v=135', './js/16-analyse.js?v=135', './js/17-markt.js?v=135', './js/18-gemak.js?v=135', './js/20-handel.js?v=135', './js/21-toegankelijk.js?v=135', './js/21-privacy.js?v=135', './js/21-markt-extra.js?v=135', './js/22-handel-extra.js?v=135', './js/21-plannen2.js?v=135', './js/29-plannen-extra.js?v=135', './js/33-geschiedenis.js?v=135', './js/21-nieuwsplus.js?v=135', './js/24-nieuwskrant.js?v=135', './js/26-posities.js?v=135', './js/27-volglijst.js?v=135', './js/28-tickerkaart.js?v=135', './js/21-overzicht.js?v=135', './js/21-handig.js?v=135', './js/23-live.js?v=135', './js/30-bedrijven.js?v=135', './js/31-analyse-rapport.js?v=135', './js/32-plannen-rapport.js?v=135', './js/34-pies.js?v=135', './js/35-saldo-analyse.js?v=135', './js/36-bedrijf-extra.js?v=135', './js/40-terugblik.js?v=135', './js/41-terugblik2.js?v=135', './js/42-risico-fondsen.js?v=135', './js/43-inkomen.js?v=135', './js/44-leuk.js?v=135', './js/45-bedrijf-cijfers.js?v=135', './js/46-bedrijf-bronnen.js?v=135', './js/47-nieuws-orders.js?v=135', './js/48-apparaten.js?v=135', './js/49-grafieken.js?v=135', './js/50-feedback.js?v=135', './js/50-leren.js?v=135', './js/51-delen-data.js?v=135', './js/52-soorten.js?v=135', './js/53-volgen.js?v=135', './js/54-controle.js?v=135', './js/55-momenten.js?v=135', './js/56-orders.js?v=135', './js/57-android.js?v=135', './js/19-start.js?v=135', './js/21-galerij.js?v=135', './js/21-pwa.js?v=135',
  './js/nieuws-preact.js?v=135', './js/plannen-preact.js?v=135', './vendor/preact-htm.js', './vendor/preact-htm.LICENSE.txt', './fonts/figtree-latin.woff2', './fonts/figtree-latin-ext.woff2',
  './widget-vandaag.json', './widget-vandaag-data.json', './bedrijven.json?v=135',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png', './icon-monochrome-512.png', './apple-touch-icon.png', './favicon.png'];

// Een nieuwe versie wacht tot de gebruiker op de site "Nu bijwerken" kiest (of alle vensters sluit)
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});

self.addEventListener('message', (e) => {
  if (e.data === 'skip') self.skipWaiting();
  const m = e.data && typeof e.data === 'object' ? e.data : null;
  if (m && m.type === 'widget') e.waitUntil(saveWidget(m.data).then(() => widgetPush()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== API_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// ---------- Gegevens van je Worker: eerst het netwerk, zonder verbinding de laatst binnengekomen stand ----------
// De sleutel van de opslag bevat een korte vingerafdruk van de toegangscode, zodat een andere code op
// hetzelfde apparaat nooit de gegevens van de vorige te zien krijgt. De code zelf wordt niet bewaard.
// Komt het antwoord uit de opslag, dan staat er X-Tracker-Cached: 1 bij; de site zet dan de melding
// "geen verbinding, je ziet de laatst geladen stand" erbij in plaats van te doen alsof het verse gegevens zijn.
function apiCacheKey(req) {
  const t = req.headers.get('Authorization') || '';
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
  return req.url + (req.url.includes('?') ? '&' : '?') + 'swk=' + (h >>> 0).toString(36);
}
async function apiData(req) {
  const key = apiCacheKey(req);
  const delta = new URL(req.url).searchParams.has('since'); // alleen de nieuwe regels: offline waardeloos
  try {
    const res = await fetch(req);
    if (res.ok && !delta) { const copy = res.clone(); caches.open(API_CACHE).then((c) => c.put(key, copy)).catch(() => {}); }
    return res;
  } catch (err) {
    const hit = await caches.open(API_CACHE).then((c) => c.match(key)).catch(() => null);
    if (!hit || delta) throw err;
    const h = new Headers(hit.headers);
    h.set('X-Tracker-Cached', '1');
    return new Response(await hit.blob(), { status: 200, statusText: 'OK (bewaard)', headers: h });
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (/\/api\/data$/.test(url.pathname)) { e.respondWith(apiData(req)); return; }
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: req.mode === 'navigate' }).then((hit) => hit || caches.match('./index.html')))
  );
});

// Meldingen van je Worker (Web Push): tonen, en bij een klik de tracker op de juiste pagina openen
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (err) { m = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(m.tag === 'stand' ? toonStand(m) : Promise.all([telMelding().catch(() => {}), toonMelding(m)]));
});
function toonMelding(m, extra) {
  return self.registration.showNotification(m.title || 'Investeringstracker', Object.assign({
    body: m.body || '', tag: m.tag || undefined, icon: './icon-192.png', badge: './favicon.png', data: { url: m.url || '', stil: m.stil || null },
    // Knoppen in de melding (iPhone toont ze niet; daar blijft de tik op de melding)
    actions: [{ action: 'open', title: 'Bekijken' }].concat(m.stil ? [{ action: 'stil', title: 'Een dag stil' }] : []),
  }, extra));
}
// De stand als vaste melding: stil, en hij vervangt de vorige (zelfde tag, geen nieuw signaal). Het bedrag komt er alleen bij
// als de site heeft laten weten dat het oog op dit apparaat openstaat (js/57-android.js).
async function toonStand(m) {
  const verberg = await idbKv('readonly', (s) => s.get('verberg')).catch(() => true);
  return toonMelding(Object.assign({}, m, { title: (m.geld && verberg === false ? m.geld + ' · ' : '') + m.title }), { silent: true, renotify: false });
}
// Getal op het app-icoon: meldingen sinds je de app voor het laatst bekeek
async function telMelding() {
  if (!self.navigator || !self.navigator.setAppBadge) return;
  const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (open.some((c) => c.visibilityState === 'visible')) return;
  const n = (Number(await idbKv('readonly', (s) => s.get('badge'))) || 0) + 1;
  await idbKv('readwrite', (s) => s.put(n, 'badge'));
  await self.navigator.setAppBadge(n);
}
// "Een dag stil": de code uit de melding zelf kan alleen dit, dus er is geen toegangscode nodig
async function eenDagStil(s) {
  let ok = false;
  try { ok = (await fetch(s.u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: s.c }) })).ok; } catch (e) { ok = false; }
  return self.registration.showNotification(ok ? 'Een dag stil' : 'Dempen lukte niet', {
    body: ok ? 'Meldingen wachten 24 uur. Eerder weer aan: Instellingen, Meldingen.' : 'Zet de meldingen stil bij Instellingen, Meldingen.', tag: 'stil', silent: true, icon: './icon-192.png', badge: './favicon.png', data: { url: '' },
  });
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  if (e.action === 'stil' && e.notification.data && e.notification.data.stil) { e.waitUntil(eenDagStil(e.notification.data.stil)); return; }
  const target = new URL('./' + (e.notification.data && e.notification.data.url ? e.notification.data.url : ''), self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.startsWith(self.registration.scope));
    if (open) { open.focus(); return open.navigate ? open.navigate(target) : null; }
    return self.clients.openWindow(target);
  }));
});


// ---------- Widget "Vandaag" op het beginscherm (waar de browser widgets ondersteunt) ----------
// De site stuurt hier al opgemaakte tekst naartoe (dus met de keuze "bedragen verbergen" erin verwerkt);
// die bewaren we in dezelfde IndexedDB als de laatste stand, zodat de widget ook zonder open venster iets toont.
const WIDGET_TAG = 'vandaag';
function swIdb(fn) {
  return new Promise((ok, no) => {
    if (!self.indexedDB) { no(new Error('geen IndexedDB')); return; }
    const r = self.indexedDB.open('tracker', 1);
    r.onupgradeneeded = () => { try { r.result.createObjectStore('kv'); } catch (e) { /* bestaat al */ } };
    r.onsuccess = () => { try { fn(r.result, ok, no); } catch (e) { no(e); } };
    r.onerror = () => no(r.error);
  });
}
const saveWidget = (d) => swIdb((db, ok, no) => {
  const t = db.transaction('kv', 'readwrite');
  t.objectStore('kv').put(d, 'widget');
  t.oncomplete = () => ok();
  t.onerror = () => no(t.error);
}).catch(() => {});
const readWidget = () => swIdb((db, ok, no) => {
  const q = db.transaction('kv').objectStore('kv').get('widget');
  q.onsuccess = () => ok(q.result || null);
  q.onerror = () => no(q.error);
}).catch(() => null);

async function widgetPush() {
  const w = self.widgets;
  if (!w) return;
  try {
    const inst = await w.getByTag(WIDGET_TAG);
    if (!inst) return;
    const d = await readWidget();
    if (!d) return;
    await w.updateByTag(WIDGET_TAG, { data: JSON.stringify(d) });
  } catch (e) { /* widget nog niet geplaatst of niet ondersteund */ }
}
self.addEventListener('widgetinstall', (e) => e.waitUntil(widgetPush()));
self.addEventListener('widgetresume', (e) => e.waitUntil(widgetPush()));
self.addEventListener('widgetclick', (e) => {
  const target = new URL('./#vandaag', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.startsWith(self.registration.scope));
    if (open) { open.focus(); return open.navigate ? open.navigate(target) : null; }
    return self.clients.openWindow(target);
  }));
});

// ---------- Achtergrondsync: instellingen die zonder verbinding zijn opgeslagen ----------
// De service worker heeft zelf geen toegangscode, dus hij kan niet opslaan; hij maakt een open venster wakker
// dat het alsnog naar de Worker stuurt. Is er geen venster, dan gebeurt het bij de volgende keer openen.
self.addEventListener('sync', (e) => {
  if (e.tag !== 'tracker-prefs') return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then((list) => { list.forEach((c) => c.postMessage({ type: 'flush-prefs' })); }));
});

// ---------- Vers bij openen: een paar keer per dag de stand ophalen (geïnstalleerde app in Chromium) ----------
// Met een eigen code die alleen mag lezen (js/48-apparaten.js). De vingerafdruk van de vorige keer blijft staan, zodat
// de site bij het openen zelf nog de nieuwe metingen voor de grafieken ophaalt.
const idbKv = (mode, fn) => swIdb((db, ok, no) => { const t = db.transaction('kv', mode), q = fn(t.objectStore('kv')); t.oncomplete = () => ok(q.result); t.onerror = () => no(t.error); });
async function versOphalen() {
  const v = await idbKv('readonly', (s) => s.get('vers')), last = await idbKv('readonly', (s) => s.get('last'));
  if (!v || !last || last.url !== v.url || !last.data) return;
  const h = { Authorization: 'Bearer ' + v.token };
  if (last.tags && last.tags.core) h['If-None-Match'] = last.tags.core;
  const res = await fetch(v.url + '?part=core&split=1', { cache: 'no-store', headers: h });
  if (res.status === 401 || res.status === 403) { await idbKv('readwrite', (s) => s.delete('vers')); return; }   // ingetrokken
  // Niets nieuws (304), of de Worker staat in de spaarstand: deze ronde overslaan
  if (!res.ok || res.headers.get('X-Tracker-Save') === '1') return;
  const core = await res.json();
  delete core.part;
  await idbKv('readwrite', (s) => s.put(Object.assign({}, last, { saved: Date.now(), data: Object.assign({}, last.data, core) }), 'last'));
}
self.addEventListener('periodicsync', (e) => { if (e.tag === 'tracker-vers') e.waitUntil(versOphalen().catch(() => {})); });
