// Investeringstracker – indexfondsen: wat er veranderde in de samenstelling sinds een eerdere lijst.
import { buildData } from './gegevens.js';
import { ETF_RE, getKv, parts, setKv } from './kern.js';
import { saveDataCache } from './toegang.js';

// Rijen zijn [ticker, naam, sector, gewicht in %]. Zelfde naam onder een andere ticker telt als hetzelfde bedrijf.
export function fondsVerschil(oud, nu) {
  const tks = (l) => new Map(l.map((r) => [r[0], r[3]])), namen = (l) => new Set(l.map((r) => r[1]).filter(Boolean));
  const o = tks(oud), n = tks(nu), oN = namen(oud), nN = namen(nu);
  const kort = (r) => [r[0], r[1], r[3]];
  return {
    in: nu.filter((r) => !o.has(r[0]) && !oN.has(r[1])).slice(0, 25).map(kort),
    uit: oud.filter((r) => !n.has(r[0]) && !nN.has(r[1])).slice(0, 25).map(kort),
    groei: nu.filter((r) => r[3] >= 0.1 && r[3] >= o.get(r[0]) * 1.25).sort((a, b) => (b[3] - o.get(b[0])) - (a[3] - o.get(a[0]))).slice(0, 5)
      .map((r) => [r[0], r[1], o.get(r[0]), r[3]]),
  };
}

// Bij elke nieuwe lijst van een fonds (bronnen.js): vergelijken met de oudste bewaarde lijst. kv 'fonds_oud' heeft per
// fonds hooguit vier lijsten, telkens minstens 28 dagen uit elkaar; zo kijkt de site drie tot vier maanden terug.
export async function fondsBewaar(env, key, parsed) {
  const nu = parsed.alle;
  delete parsed.alle;   // de volledige lijst hoeft niet naar de site
  const lees = async (k) => { try { return JSON.parse((await getKv(env, k)) || '{}'); } catch (e) { return {}; } };
  const oud = await lees('fonds_oud'), lijst = oud[key] || [];
  const dag = parts(new Date()).day, asOf = parsed.asOf || dag;
  if (lijst.length && lijst[0].asOf !== asOf) {
    const nieuw = await lees('fonds_nieuw');
    nieuw[key] = Object.assign({ van: lijst[0].asOf, tot: asOf }, fondsVerschil(lijst[0].rows, nu));
    await setKv(env, 'fonds_nieuw', JSON.stringify(nieuw));
  }
  const laatste = lijst[lijst.length - 1];
  if (laatste && Date.parse(dag) - Date.parse(laatste.dag) < 28 * 864e5) return;
  oud[key] = lijst.concat([{ dag, asOf, rows: nu }]).slice(-4);
  await setKv(env, 'fonds_oud', JSON.stringify(oud));
}

// Voor de site: data.ext2.fondsNieuw
export async function fondsVeld(env) {
  const v = await getKv(env, 'fonds_nieuw');
  return v ? { fondsNieuw: JSON.parse(v) } : {};
}

// Soort van een fonds, uit de naam. Dezelfde lijst als in docs/js/05-portefeuille.js (worker/test/extra/soorten.mjs).
const SOORT_RE = [
  ['fonds', /dividend|equit|stocks|miners|mining|producers|exploration|companies/i],
  ['geldmarkt', /money market|overnight|fed funds|€STR|\b(ESTR|SONIA|SOFR)\b|geldmarkt/i],
  ['obligaties', /\bi?bonds?\b|treasur|\bgilts?\b|\bgovt\b|govies|t-bill|high yield|\bcorp(orate)?\b|fixed income|aggregate|floating rate|inflation.linked|(mortgage|asset).backed|\b(TIPS|AT1|CLO)\b|obligatie/i],
  ['goud', /\b(gold|silver|platinum|palladium|goud|zilver)\b|precious metal/i],
  ['grondstoffen', /commodit|grondstof|\b(oil|crude|natural gas|copper|wheat|agriculture|industrial metals)\b/i],
];
const SOORTEN = { fonds: '@funds', obligaties: 'Obligaties', goud: 'Goud en edelmetaal', grondstoffen: 'Grondstoffen', geldmarkt: 'Geldmarkt' };
// De groep in een streefverdeling per sector, of null voor een los aandeel. eigen = de keuze van de gebruiker op Analyse.
export function soortGroep(naam, eigen) {
  if (eigen === 'aandeel' || (!SOORTEN[eigen] && !ETF_RE.test(naam || ''))) return null;
  const r = SOORT_RE.find((x) => x[1].test(naam || ''));
  return SOORTEN[eigen] || SOORTEN[r ? r[0] : 'fonds'];
}

// Een zelf ingelezen samenstelling van een eigen fonds (kv 'etf_EIG_' + ticker), in dezelfde vorm als de lijsten van iShares.
// De site leest het bestand en stuurt alleen de rijen [ticker, naam, sector, gewicht in %, land]. 150 rijen is ongeveer 10 kB.
const FONDS_RIJEN = 150, FONDS_MAX = 40;
export async function fondsZet(env, b) {
  const tk = String((b && b.tk) || '');
  if (!/^[A-Za-z0-9._-]{1,20}$/.test(tk)) throw new Error('Onbekend fonds.');
  const key = 'etf_EIG_' + tk;
  if (b.weg) await env.DB.prepare('DELETE FROM kv WHERE key = ?').bind(key).run();
  else {
    const s = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
    const alle = (Array.isArray(b.rows) ? b.rows.slice(0, 10000) : []).filter(Array.isArray)
      .map((r) => [s(r[0], 40), s(r[1], 40), s(r[2], 30), Math.round(Number(r[3]) * 1000) / 1000, /^[A-Z]{2}$/.test(r[4]) ? r[4] : ''])
      .filter((r) => r[0] && r[3] > 0 && r[3] <= 100).sort((x, y) => y[3] - x[3]);
    const som = alle.reduce((n, r) => n + r[3], 0);
    if (!alle.length) throw new Error('Er staan geen bedrijven met een gewicht in de lijst.');
    if (som > 110) throw new Error('De gewichten tellen op tot ' + Math.round(som) + '%. Kies de kolom met het gewicht.');
    const { results } = await env.DB.prepare("SELECT key FROM kv WHERE key LIKE 'etf\\_EIG\\_%' ESCAPE '\\'").all();
    if (results.length >= FONDS_MAX && !results.some((r) => r.key === key)) throw new Error('Je hebt al ' + FONDS_MAX + ' lijsten; haal er eerst een weg.');
    await setKv(env, key, JSON.stringify({ label: tk, fund: s(b.naam, 60) || tk, eigen: true, asOf: parts(new Date()).day, count: Math.max(alle.length, Math.min(99999, Math.round(Number(b.count)) || 0)), rows: alle.slice(0, FONDS_RIJEN) }));
  }
  await saveDataCache(env, await buildData(env));
  return {};
}
