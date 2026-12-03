// Investeringstracker – indexfondsen: wat er veranderde in de samenstelling sinds een eerdere lijst.
import { getKv, parts, setKv } from './kern.js';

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
