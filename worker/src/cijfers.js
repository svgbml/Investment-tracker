// Investeringstracker – bedrijfscijfers uit de SEC: kwartalen, aantal aandelen, schuld, bedrijfsacties en bestuurswissels.
// Alles komt uit antwoorden die secTask en secFilings toch al ophalen; alleen de extra reeksen kosten af en toe een verzoek.
import { getSettings } from './instellingen.js';
import { getKv } from './kern.js';
import { alertOnce, pushSubs } from './meldingen.js';

// Zo vaak de reeksen die maar één keer per jaar veranderen, en vanaf hoeveel verzoeken de extra reeksen op morgen wachten
const FIN_KEEP_DAYS = 28, FIN_MAX_CALLS = 9;
const FIN_BASE = ['rev', 'net', 'op', 'eps'];

const daysOf = (x) => (Date.parse(x.end) - Date.parse(x.start)) / 864e5;
const factsOf = (concept) => {
  const u = (concept && concept.units) || {};
  return (u.USD || u.shares || u['USD/shares'] || Object.values(u)[0] || []).filter((x) => x.end && isFinite(Number(x.val)));
};
const isYear = (x) => x.start && daysOf(x) > 330 && daysOf(x) < 400;
const ANNUAL_FORM = /^(10-K|20-F|40-F)/;

// Welk jaar hoort bij welke einddatum van een boekjaar: zelfde indeling als annualFrom, zodat alle reeksen bij elkaar passen
function yearEnds(concept) {
  const out = new Map();
  factsOf(concept).forEach((x) => {
    const m = /^CY(\d{4})$/.exec(x.frame || '');
    if (m) out.set(x.end, Number(m[1]));
    else if (x.fp === 'FY' && ANNUAL_FORM.test(x.form || '') && isYear(x) && !out.has(x.end)) out.set(x.end, Number(x.end.slice(0, 4)));
  });
  return [...out.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-8);
}

// Stand op de balans (schuld) aan het eind van elk boekjaar; de laatst ingediende waarde telt
function balanceFrom(concept, ends) {
  const by = new Map();
  factsOf(concept).slice().sort((a, b) => String(a.filed || '').localeCompare(String(b.filed || ''))).forEach((x) => by.set(x.end, Number(x.val)));
  const rows = ends.filter(([e]) => by.has(e)).map(([e, y]) => [y, by.get(e)]).slice(-6);
  return rows.length ? { unit: Object.keys(concept.units)[0], rows } : null;
}

// Aantal aandelen per jaar. Na een splitsing noemt een nieuw jaarverslag alleen de laatste drie jaren in nieuwe stukken;
// oudere jaren staan nog in oude. Een jaar dat in twee verslagen staat, geeft de verhouding om ze gelijk te trekken.
function sharesFrom(concept, ends) {
  const byFiling = new Map();
  factsOf(concept).filter((x) => isYear(x) && ANNUAL_FORM.test(x.form || '')).forEach((x) => {
    const k = (x.filed || '') + '|' + (x.accn || '');
    byFiling.set(k, (byFiling.get(k) || []).concat([x]));
  });
  const known = new Map();
  [...byFiling.keys()].sort().reverse().forEach((k) => {
    const list = byFiling.get(k), both = list.find((x) => known.has(x.end) && Number(x.val) > 0);
    let f = both ? known.get(both.end) / Number(both.val) : 1;
    if (f > 0.8 && f < 1.25) f = 1;   // een kleine correctie is geen splitsing
    list.forEach((x) => { if (!known.has(x.end)) known.set(x.end, Math.round(Number(x.val) * f)); });
  });
  const rows = ends.filter(([e]) => known.get(e) > 0).map(([e, y]) => [y, known.get(e)]).slice(-6);
  return rows.length ? { unit: 'shares', rows } : null;
}

// Losse kwartalen [einddatum, bedrag]. Het vierde kwartaal staat in geen enkel verslag: jaar min de eerste negen maanden.
function quartersFrom(concept) {
  const q = new Map(), nine = new Map(), year = [];
  factsOf(concept).filter((x) => x.start).sort((a, b) => String(a.filed || '').localeCompare(String(b.filed || ''))).forEach((x) => {
    const d = daysOf(x), v = Number(x.val);
    if (d > 75 && d < 105) q.set(x.end, v);
    else if (d > 255 && d < 290) nine.set(x.start, v);
    else if (isYear(x)) year.push([x.start, x.end, v]);
  });
  const own = new Set(q.keys());   // een echt gemeld kwartaal gaat voor het berekende
  year.forEach(([s, e, v]) => { if (nine.has(s) && !own.has(e)) q.set(e, v - nine.get(s)); });
  return [...q.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-9);
}
// Groei tegenover hetzelfde kwartaal een jaar eerder (hooguit drie weken verschil in de einddatum); null bij verlies toen
function quarterGrowth(rows) {
  const L = (rows || [])[(rows || []).length - 1];
  if (!L) return null;
  const was = rows.find((r) => Math.abs(Date.parse(L[0]) - Date.parse(r[0]) - 364 * 864e5) < 21 * 864e5);
  return was && was[1] > 0 ? L[1] / was[1] - 1 : null;
}

// Datum van het nieuwste jaar- of kwartaalverslag per beurssymbool (uit de deponeringen)
async function reportDates(env) {
  let per = {};
  try { per = JSON.parse((await getKv(env, 'filings')) || '{}').per || {}; } catch (e) { per = {}; }
  return new Map(Object.entries(per).map(([s, o]) => [s, (o.list || []).filter((x) => /^(10-K|10-Q|20-F|40-F)$/.test(x.form)).map((x) => x.date).sort().pop() || '']));
}
const finStale = (fin, report, weekAgo) => !fin || (fin.updated || '') < weekAgo || !!fin.more || (!!report && fin.updated <= report);
// Moet deze reeks nu opnieuw? Omzet en winst altijd; de rest na een nieuw verslag of na vier weken
function finDue(prev, k, report) {
  const at = prev.at && prev.at[k];
  return k === 'rev' || k === 'net' || !at || (!!report && at <= report) || at < new Date(Date.now() - FIN_KEEP_DAYS * 864e5).toISOString().slice(0, 10);
}

// Keuzes voor meldingen (prefs.cijferMeld): allebei uit tot je ze op een bedrijfspagina aanzet
async function wants(env, key) {
  if (!(await pushSubs(env)).length) return false;
  const p = ((await getSettings(env)) || {}).prefs || {};
  return !!(p.cijferMeld && p.cijferMeld[key]);
}
const pctNl = (v) => (v >= 0 ? '+' : '−') + (Math.abs(v) * 100).toFixed(0) + '%';
async function alertQuarter(env, tk, fin, prev) {
  const rows = (fin.q && fin.q.rev) || [], was = (prev.q && prev.q.rev) || [];
  const L = rows[rows.length - 1], W = was[was.length - 1];
  if (!L || !W || L[0] <= W[0] || !(await wants(env, 'kw'))) return;
  const r = quarterGrowth(rows), n = quarterGrowth(fin.q.net);
  if (r == null && n == null) return;
  await alertOnce(env, 'kwartaal|' + tk + '|' + L[0], { title: tk + ': kwartaalcijfers binnen',
    body: 'Tegenover hetzelfde kwartaal vorig jaar: ' + [r == null ? '' : 'omzet ' + pctNl(r), n == null ? '' : 'nettowinst ' + pctNl(n)].filter(Boolean).join(', ') + '.',
    url: '#bedrijf/' + encodeURIComponent(tk), tag: 'kwartaal-' + tk });
}

// Uit dezelfde lijst deponeringen: 8-K's over overnames, faillissement, beursnotering, zeggenschap en bestuur
const ACT_ITEMS = /(^|,)\s*(1\.03|2\.01|3\.01|5\.01|5\.02)\s*(,|$)/;
function secActs(f) {
  const out = [];
  for (let i = 0; i < (f.form || []).length && out.length < 15; i++) {
    const it = String((f.items && f.items[i]) || '');
    if (f.form[i] === '8-K' && ACT_ITEMS.test(it)) out.push([f.filingDate[i], it.slice(0, 40), String(f.accessionNumber[i] || '').replace(/-/g, '') + '/' + ((f.primaryDocument && f.primaryDocument[i]) || '')]);
  }
  return out;
}
const formerNames = (body) => (Array.isArray(body.formerNames) ? body.formerNames : []).filter((x) => x && x.name && x.to)
  .map((x) => [String(x.to).slice(0, 10), String(x.name).slice(0, 80)]).sort().slice(-3);
async function alertBoard(env, sym, tk, acts, prevActs) {
  if (!prevActs) return;   // eerste keer: dat is de bestaande lijst
  const seen = new Set(prevActs.map((x) => x[2])), since = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
  const x = acts.find((y) => /5\.02/.test(y[1]) && !seen.has(y[2]) && y[0] >= since);
  if (!x || !(await wants(env, 'bestuur'))) return;
  await alertOnce(env, 'bestuur|' + x[2], { title: tk + ': melding over het bestuur', body: 'Bij de SEC gemeld op ' + x[0] + ' (8-K, onderdeel 5.02): een wissel in het bestuur of een wijziging in hun beloning.',
    url: '#bedrijf/' + encodeURIComponent(tk), tag: 'bestuur-' + sym });
}

// Splitsingen en nieuwe tickers die de Worker bij het meten herkende
async function corpVeld(env) {
  let l = [];
  try { l = JSON.parse((await getKv(env, 'corp_actions')) || '[]'); } catch (e) { l = []; }
  return { corp: l.map((x) => ({ kind: x.kind, ticker: x.ticker, ratio: x.ratio, from: x.from, to: x.to, day: x.day })) };
}

export {
  FIN_BASE, FIN_MAX_CALLS, alertBoard, alertQuarter, balanceFrom, corpVeld, finDue, finStale, formerNames, quarterGrowth, quartersFrom,
  reportDates, secActs, sharesFrom, yearEnds,
};
