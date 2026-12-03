// Investeringstracker – gegevens voor de terugblikken op Analyse (kv 'terugblik', op de site ext2.terug):
//   px     laatste koers van aandelen die je verkocht: { CRM: { d, v } }, of { none: 1 } als geen bron hem kent
//   sec    weekslotkoersen van de elf Amerikaanse sectorfondsen: { XLK: [[dag, koers], …] }
//   cpi    publicatiedagen van de Amerikaanse inflatiecijfers (FRED, met sleutel)
//   since  sinds wanneer een aandeel op je volglijst staat: { ASML: '2026-12-01' }
// De koersen komen van dezelfde bronnen als de andere koershistorie (eodBackup) en worden hooguit eens per week ververst,
// met een paar verzoeken per dag.
import { eodBackup, eodBackupKeys, getJson } from './bronnen.js';
import { getSettings } from './instellingen.js';
import { SYMBOL_MAP, getKv, noteExtError, parts, setKv, shiftDay } from './kern.js';
import { lastRows } from './markt.js';
import { ordersCached } from './orders.js';

const SECTOR_FUNDS = ['XLK', 'XLV', 'XLF', 'XLY', 'XLP', 'XLC', 'XLI', 'XLE', 'XLB', 'XLRE', 'XLU'];
const MAX_CALLS = 4, MAX_SOLD = 60;

const read = async (env) => { try { return JSON.parse((await getKv(env, 'terugblik')) || '{}') || {}; } catch (e) { return {}; } };

// Laatste koers van elke week, zodat een jaar maar ruim vijftig punten is
const week = (d) => Math.floor((Date.parse(d + 'T00:00:00Z') / 864e5 + 3) / 7);
export const weekly = (rows) => rows.filter((r, i) => i === rows.length - 1 || week(r[0]) !== week(rows[i + 1][0])).slice(-60);

export async function terugblikDag(env, at) {
  const day = parts(at).day, old = shiftDay(day, -7);
  const o = await read(env);
  const at0 = o.at || {}, px = o.px || {}, sec = o.sec || {};

  // Volglijst: de dag waarop een aandeel er voor het eerst op stond
  const since = {};
  (((await getSettings(env)) || {}).watchlist || []).forEach((s) => { since[s] = (o.since || {})[s] || day; });

  if (eodBackupKeys(env)) {
    // Alleen dollarnoteringen: voor andere beurzen kan dezelfde ticker een ander bedrijf zijn
    const held = new Set(((await lastRows(env)) || []).map((r) => r.ticker));
    const sold = new Set();
    if ((await getKv(env, 'orders_schema')) === '1') {
      (await ordersCached(env)).slice().reverse().forEach((r) => { if (r[3] === 'SELL' && r[6] === 'USD' && !held.has(r[1]) && sold.size < MAX_SOLD) sold.add(r[1]); });
    }
    Object.keys(px).forEach((tk) => { if (!sold.has(tk)) delete px[tk]; });
    const todo = [...sold].map((tk) => [tk, SYMBOL_MAP[tk] || tk]).concat(SECTOR_FUNDS.map((s) => [null, s]))
      .filter((x) => (at0[x[1]] || '') < old).sort((a, b) => (at0[a[1]] || '').localeCompare(at0[b[1]] || ''));
    const st = { td: 0, calls: 0, av: true };   // Alpha Vantage (25 per dag) blijft voor het onderzoek
    for (const [tk, sym] of todo) {
      if (st.calls >= MAX_CALLS) break;
      const r = await eodBackup(env, sym, st);
      if (r.wait) break;
      at0[sym] = day;
      const z = r.rows && r.rows[r.rows.length - 1];
      if (!tk) { if (z) sec[sym] = weekly(r.rows); } else if (z) px[tk] = { d: z[0], v: z[1] }; else if (!px[tk]) px[tk] = { none: 1 };
    }
  }

  // Inflatiecijfers (CPI is release 10 bij FRED): eens per maand de afgelopen drie jaar
  let cpi = o.cpi || [];
  if (env.FRED_KEY && (at0['*cpi'] || '') < shiftDay(day, -30)) {
    const r = await getJson('https://api.stlouisfed.org/fred/release/dates?release_id=10&file_type=json&sort_order=desc&limit=40&realtime_start=' + shiftDay(day, -1100) + '&realtime_end=' + day + '&api_key=' + encodeURIComponent(env.FRED_KEY));
    if (r.ok && r.body && Array.isArray(r.body.release_dates)) {
      cpi = r.body.release_dates.map((x) => x.date).sort();
      at0['*cpi'] = day;
    } else await noteExtError(env, 'indices', 'Data van de inflatiecijfers: FRED gaf ' + r.status);
  }
  await setKv(env, 'terugblik', JSON.stringify({ at: at0, px, sec, cpi, since }));
}

export async function terugblikVeld(env) {
  const { px, sec, cpi, since } = await read(env);
  return px ? { terug: { px, sec, cpi, since } } : {};
}
