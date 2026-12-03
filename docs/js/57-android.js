/* Investeringstracker – Discord, Android en bediening: de knoppen onderaan voor bediening met één hand, het getal op het
 * app-icoon, en wat de vaste melding met je stand mag tonen.
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

// ---------- Bediening met één hand (telefoon, per apparaat) ----------
// Een strook boven de tabbalk met zoeken, vernieuwen, het oog en het tandwiel. De twee laatste zijn de knoppen uit de kop
// zelf, die hierheen verhuizen: zo staat elke knop één keer op de pagina, ook voor een schermlezer.
const abDuim = () => { try { const v = localStorage.getItem('tracker.duim'); return v === 'links' || v === 'rechts' ? v : 'uit'; } catch (e) { return 'uit'; } };
function abDuimZet() {
  const k = abDuim(), kop = document.querySelector('.m-top-actions');
  let bar = $('ab-duim');
  document.body.classList.toggle('ab-duim-aan', k !== 'uit');
  $$('[data-ab-duim]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.abDuim === k)));
  if (k === 'uit') { if (bar) { kop.append(...bar.querySelectorAll('.btn-hide, .btn-settings')); bar.remove(); } return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'ab-duim';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Snelle knoppen');
    bar.innerHTML = '<button type="button" class="m-icon" data-ab="zoek" aria-label="Zoeken"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M16.5 16.5L21 21"/></svg></button>' +
      '<button type="button" class="m-icon btn-refresh" data-ab="ververs" aria-label="Gegevens vernieuwen"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-vernieuwen"/></svg></button>';
    bar.append(...kop.querySelectorAll('.btn-hide, .btn-settings'));
    const tabs = document.querySelector('.m-tabs');
    tabs.parentElement.insertBefore(bar, tabs);
  }
  bar.className = k;
}
document.addEventListener('click', (e) => {
  const b = near(e, '[data-ab-duim]'), a = near(e, '[data-ab]');
  if (b) { try { localStorage.setItem('tracker.duim', b.dataset.abDuim); } catch (err) { /* dan alleen tot je de pagina sluit */ } abDuimZet(); }
  if (a) { if (a.dataset.ab === 'zoek') openCmd(); else load(); }
});

// ---------- Getal op het app-icoon ----------
// De service worker telt bij elke melding één op (sw.js); kijk je naar de app, dan is alles gezien.
const abNav = /** @type {any} */ (navigator);
function abGezien() {
  if (document.hidden) return;
  if (abNav.clearAppBadge) abNav.clearAppBadge().catch(() => {});
  idbDel('badge');
}
document.addEventListener('visibilitychange', abGezien);
abGezien();
// Chrome op Android heeft de functie wel, maar doet er niets mee: Android toont zelf een stip
const abIcoon = /android/i.test(navigator.userAgent) ? 'Android laat geen getal op het icoon van een web-app toe. Je telefoon zet zelf een stip op het icoon zolang er een melding openstaat.'
  : abNav.setAppBadge ? 'Op het icoon van de geïnstalleerde app staat hoeveel meldingen er binnenkwamen. Het getal verdwijnt als je de app opent.'
    : 'Deze browser kan geen getal op het icoon zetten.';

// ---------- Vaste melding: bedragen volgen het oog op dit apparaat ----------
async function abOog(klik) {
  if (demo || startDemo()) return;
  await idbSet('verberg', hideAmounts);
  if (!klik || !hideAmounts || !navigator.serviceWorker) return;
  // Net verborgen: een melding waar het bedrag nog in staat, weghalen
  const reg = await navigator.serviceWorker.getRegistration();
  if (reg && reg.getNotifications) (await reg.getNotifications({ tag: 'stand' })).forEach((n) => n.close());
}
document.addEventListener('click', (e) => { if (near(e, '.btn-hide')) abOog(true).catch(() => {}); });
abOog(false).catch(() => {});

// ---------- Instellingen ----------
apVak('ab-duim-set', 'view', 'Bediening met één hand').innerHTML = '<div class="seg light" role="group" aria-label="Bediening met één hand">' +
  [['uit', 'Uit'], ['links', 'Links'], ['rechts', 'Rechts']].map(([k, l]) => '<button type="button" data-ab-duim="' + k + '" aria-pressed="false">' + l + '</button>').join('') + '</div>' +
  '<p class="muted small" style="margin-top:6px">Zet zoeken, vernieuwen, het oog en het tandwiel op je telefoon onderaan, aan de kant van je duim. Geldt alleen voor dit apparaat.</p>';
apVak('ab-icoon-set', 'push', 'Getal op het app-icoon').innerHTML = '<p class="muted small">' + abIcoon + '</p>';
SET_INDEX.push(['view', 'Bediening met één hand', 'duim knoppen onderaan links rechts hand telefoon', 'ab-duim-set'],
  ['push', 'Getal op het app-icoon', 'badge stip icoon teller aantal meldingen', 'ab-icoon-set']);
abDuimZet();

Object.assign(EN, {
  'Bediening met één hand': 'One-handed use', 'Snelle knoppen': 'Quick buttons', 'Links': 'Left', 'Rechts': 'Right', 'Getal op het app-icoon': 'Number on the app icon',
  'Stand als vaste melding': 'Value as a fixed notification', 'Stijgers en dalers': 'Gainers and losers', 'Volgend dividend': 'Next dividend', 'Regels maken': 'Create lines',
});
