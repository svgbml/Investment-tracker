// Investeringstracker – kanalen voor meldingen: welke soort waarheen gaat, Discord, en een dag stil.
import { fetch, getKv, noteExtError, parts, setKv, srcDown, srcFail, srcOk, withKeys } from './kern.js';
import { b64u, pushDevices } from './meldingen.js';
import { safeEqual, sha256Hex } from './toegang.js';

// Soorten meldingen: naam voor de site, en het begin van de sleutels (alertOnce) die erbij horen.
// Een sleutel die hier niet staat, valt onder 'overig'.
const SOORTEN = {
  koers: ['Koersen en koersalarmen', ['move', 'price', 'be', 'gain', 'trail', 'hl', 'ma', 'rsi', 'conc']],
  bedrijf: ['Cijfers, dividend, analisten en insiders', ['earn', 'divchg', 'split', 'tender', 'ins', 'rat', 'f13', 'congress']],
  nieuws: ['Nieuws', ['newsday', 'morning']],
  geld: ['Inleg, verdeling en pies', ['deposit', 'cash', 'drift', 'piebuy', 'piedrift', 'piesrc']],
  pf: ['Je hele portefeuille', ['pfdd', 'pfrec', 'ath']],
  week: ['Weekoverzicht', ['week']],
  tracker: ['Storingen van je tracker', ['watchdog', 'db', 'd1', 'stil', 'stilweer', 'rek']],
  overig: ['Overige meldingen', []],
};
const soortVan = (key) => { const k = String(key).split('|')[0]; return Object.keys(SOORTEN).find((s) => SOORTEN[s][1].includes(k)) || 'overig'; };
// Wil dit apparaat of kanaal deze soort? Een bericht zonder soort (testmelding) gaat altijd door.
const wil = (o, soort) => !soort || !((o && o.uit) || []).includes(soort);

async function kanaalConf(env) { try { return JSON.parse((await getKv(env, 'kanalen')) || '{}') || {}; } catch (e) { return {}; } }

// ---------- Discord ----------
// Alleen adressen van Discord zelf: zo kan de Worker nooit naar een ander adres gestuurd worden.
const DISCORD_RE = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks\/\d{15,22}\/[A-Za-z0-9_-]{30,120}$/;
const DISCORD_DAG = 100;   // hoogstens zoveel berichten per dag
async function discordAdres(env) { const u = String((await withKeys(env)).DISCORD_WEBHOOK || ''); return DISCORD_RE.test(u) ? u : ''; }

// Eurobedragen eruit; procenten en koersen zonder euroteken blijven staan
const zonderBedragen = (t) => String(t || '').replace(/[−-]?\s?€\s?[−-]?\s?\d(?:[\d.,]*\d)?(?:\s?(?:k|mln|mld)\b)?|\d(?:[\d.,]*\d)?\s?(?:€|euro\b|EUR\b)/g, '€ …');
const discordTekst = (t) => String(t || '').replace(/([\\*_~`|>#[\]()])/g, '\\$1');

async function stuurDiscord(env, msg, test) {
  const url = await discordAdres(env);
  if (!url || (!test && await srcDown(env, 'discord'))) return 0;
  const c = (await kanaalConf(env)).discord || {};
  const dag = parts(new Date()).day;
  let t = {};
  try { t = JSON.parse((await getKv(env, 'discord_tel')) || '{}'); } catch (e) { t = {}; }
  if (t.dag !== dag) t = { dag, n: 0 };
  if (t.n >= DISCORD_DAG) return 0;
  t.n++;
  await setKv(env, 'discord_tel', JSON.stringify(t));
  const kaal = (x) => discordTekst(c.bedragen === true ? x : zonderBedragen(x));
  let err = '';
  try {
    const res = await fetch(url, {
      method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' },
      // parse: [] zet @everyone, @here, rollen en namen uit; flags 4 toont geen voorbeeld van links
      body: JSON.stringify({ content: ('**' + kaal(msg.title) + '**\n' + kaal(msg.body)).slice(0, 1900), allowed_mentions: { parse: [] }, flags: 4 }),
    });
    if (res.ok) { await noteExtError(env, 'discord', null); await srcOk(env, 'discord'); return 1; }
    err = res.status === 401 || res.status === 404 ? 'Discord kent deze webhook niet (meer). Maak in Discord een nieuwe en plak hem bij Koppelingen.' : 'Discord gaf status ' + res.status + '.';
    await srcFail(env, 'discord', err, res.status === 429);
  } catch (e) { err = 'Discord antwoordde niet.'; await srcFail(env, 'discord', err); }   // nooit e.message: daar kan het adres in staan
  await noteExtError(env, 'discord', err);
  if (test) throw new Error(err);
  return 0;
}

// ---------- Een dag stil, vanuit de melding zelf ----------
// De service worker heeft geen toegangscode. Elke (versleutelde) melding draagt daarom een code die maar één ding kan:
// de meldingen 24 uur dempen. Alle apparaten uitloggen maakt hem ongeldig.
async function stilCode(env) {
  let c = await getKv(env, 'stil_code');
  if (!c) { c = b64u(crypto.getRandomValues(new Uint8Array(18))); await setKv(env, 'stil_code', c); }
  return c;
}
const stilTot = async (env) => { const t = Number(await getKv(env, 'stil_tot')) || 0; return t > Date.now() ? t : 0; };
async function zetStil(env, aan) { const t = aan ? Date.now() + 864e5 : 0; await setKv(env, 'stil_tot', String(t)); return t; }
async function stilMetCode(env, body) {
  const want = (await getKv(env, 'stil_code')) || '';
  if (!want || !safeEqual(want, String((body && body.code) || ''))) return 0;
  return (await stilTot(env)) || zetStil(env, true);
}

// ---------- Instellingen per apparaat en per kanaal ----------
const subId = async (s) => (await sha256Hex(s.endpoint)).slice(0, 16);
const schoon = (l) => (Array.isArray(l) ? l.filter((x) => SOORTEN[x]) : []);

async function kanalenInfo(env) {
  const D = (await kanaalConf(env)).discord || {};
  return {
    soorten: Object.keys(SOORTEN).map((k) => [k, SOORTEN[k][0]]),
    apparaten: await Promise.all((await pushDevices(env)).map(async (s) => ({ id: await subId(s), label: s.label || 'Apparaat', uit: schoon(s.uit) }))),
    discord: { aan: !!(await discordAdres(env)), uit: schoon(D.uit), bedragen: D.bedragen === true },
    stil: await stilTot(env),
  };
}
async function kanalenZet(env, b) {
  if (b && typeof b.stil === 'boolean') await zetStil(env, b.stil);
  if (b && b.id === 'discord') {
    const c = await kanaalConf(env);
    c.discord = { uit: schoon(b.uit), bedragen: b.bedragen === true };
    await setKv(env, 'kanalen', JSON.stringify(c));
  } else if (b && b.id) {
    const list = await pushDevices(env);
    const ids = await Promise.all(list.map(subId)), i = ids.indexOf(String(b.id));
    if (i < 0) throw new Error('Dit apparaat krijgt geen meldingen meer.');
    list[i].uit = schoon(b.uit);
    await setKv(env, 'push_subs', JSON.stringify(list));
  }
  return kanalenInfo(env);
}
async function discordTest(env) {
  if (!(await discordAdres(env))) throw new Error('Er is nog geen geldige Discord-webhook opgeslagen bij Koppelingen.');
  if (!(await stuurDiscord(env, { title: 'Testbericht', body: 'Meldingen van je Investeringstracker komen hier binnen.' }, true))) throw new Error('Het dagmaximum van ' + DISCORD_DAG + ' berichten is bereikt.');
  return { message: 'Testbericht verstuurd naar Discord.' };
}

export {
  DISCORD_RE, discordAdres, discordTest, kanaalConf, kanalenInfo, kanalenZet, soortVan, stilCode, stilMetCode, stilTot,
  stuurDiscord, wil, zonderBedragen,
};
