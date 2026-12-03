// Investeringstracker – aanhaakpunten: losse onderdelen voegen hier hun routes en taken toe.
// Functies, geen constanten: de modules importeren elkaar in een kring en mogen elkaar pas tijdens het draaien gebruiken.
import { corpVeld } from './cijfers.js';
import { terugblikDag, terugblikVeld } from './terugblik.js';
import { bronnenRoute } from './extra-bronnen.js';
import { dividendDag, dividendSec, dividendVeld } from './inkomen.js';
import { newsSearch, orderWatch, ordersDaily, rssExtra, rssSave, rssStep, stopSet, stopState } from './nieuws-extra.js';
import { fondsVeld, fondsZet } from './fondsen.js';
import { topStand } from './alarmen.js';
import { apparatenInfo, koppelMaak, kort, leesInfo, nieuweLeesCode, sleutelRuim, standMelding, trekIn } from './apparaten.js';
import { discordTest, kanalenInfo, kanalenZet } from './kanalen.js';
import { deelActie, deelLijst } from './delen.js';
import { controleRonde, controleVeld } from './controle.js';
import { csvStand, csvVraag, dagActie, dagenInfo, gegevensVelden, herstelProef, jaarArchief, jaarLees } from './gegevens-extra.js';

// 'GET /api/pad': async ({ env, url, request, auth }) => object (wordt JSON met ok: true; een fout wordt status 400)
export const extraRoutes = () => ({
  'GET /api/bronnen': bronnenRoute,
  'POST /api/fonds': async ({ env, request }) => fondsZet(env, await request.json().catch(() => ({}))),
  'POST /api/dividend': ({ env }) => dividendSec(env, 8),
  'GET /api/news/zoek': newsSearch,
  'POST /api/rss': rssSave,
  'GET /api/trade/stop': ({ env }) => stopState(env),
  'POST /api/trade/stop': stopSet,
  // Meldingen per apparaat en per kanaal, en apparaten (kanalen.js, apparaten.js)
  'GET /api/kanalen': ({ env, url }) => kanalenInfo(env, url.searchParams.get('site')),
  'POST /api/kanalen': async ({ env, request }) => kanalenZet(env, await request.json().catch(() => ({}))),
  'POST /api/kanalen/test': ({ env }) => discordTest(env),
  'GET /api/apparaten': ({ env }) => apparatenInfo(env),
  'POST /api/apparaten/sleutel': async ({ env }) => ({ ruim: await sleutelRuim(env, true) }),
  'POST /api/apparaten': async ({ env, request }) => {
    const b = await request.json().catch(() => ({}));
    const uit = b.intrek ? await trekIn(env, b.intrek) : await nieuweLeesCode(env, b);
    return Object.assign({}, uit, { lees: await leesInfo(env) });
  },
  'POST /api/koppel/nieuw': async ({ env, request }) => koppelMaak(env, await request.json().catch(() => ({}))),
  'GET /api/kort': ({ env, auth }) => kort(env, auth.kind !== 'lees' || auth.bedragen),
  // Delen en gegevens (delen.js, gegevens-extra.js)
  'GET /api/deel': ({ env }) => deelLijst(env),
  'POST /api/deel': async ({ env, request }) => deelActie(env, await request.json().catch(() => ({}))),
  'GET /api/t212-csv': ({ env }) => csvStand(env),
  'POST /api/t212-csv': async ({ env, request }) => csvVraag(env, await request.json().catch(() => ({}))),
  'GET /api/dagen': ({ env }) => dagenInfo(env),
  'POST /api/dagen': async ({ env, request }) => dagActie(env, await request.json().catch(() => ({}))),
  'GET /api/jaararchief': ({ env, url }) => jaarLees(env, url.searchParams.get('jaar')),
  'POST /api/herstelproef': async ({ env }) => ({ proef: await herstelProef(env, new Date(), true) }),
});
// Na elke meting (elke 10 minuten): async (env, at) => …  Lees hier geen groeiende tabellen.
export const naMeting = () => [
  orderWatch, rssStep,
  standMelding,   // één keer per uur, alleen naar apparaten die erom vragen
  controleRonde,   // één keer per dag, vanaf 8 uur
];
// Eén keer per dag, ver buiten de handelsuren: async (env, at) => …  Samen hooguit 50 externe verzoeken per ronde.
export const perDag = () => [
  terugblikDag,
  dividendDag,
  ordersDaily,
  topStand,   // melding bij een nieuwe hoogste stand, alleen kv
  jaarArchief, herstelProef,
];
// Extra velden in data.ext2 voor de site: async (env) => object. Alleen kv lezen.
export const extraVelden = () => [
  corpVeld,
  terugblikVeld,
  dividendVeld,
  rssExtra,
  fondsVeld,
  gegevensVelden,
  controleVeld,
];
