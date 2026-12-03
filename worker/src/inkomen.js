// Investeringstracker – dividend: wat uitbleef of lager was, en dividendcijfers van de SEC.
// Alles staat in één kv-regel 'div_in': { exp: aangekondigd, missing: uitgebleven, sec: cijfers per aandeel }.
import { getJson } from './bronnen.js';
import { SYMBOL_MAP, featureFlags, getKv, noteExtError, parts, setKv } from './kern.js';
import { heldStocks } from './markt.js';
import { alertOnce, alertRules, pushSubs } from './meldingen.js';

const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const readKv = async (env, key) => { try { return JSON.parse((await getKv(env, key)) || 'null') || {}; } catch (e) { return {}; } };
const payPer = (d) => Number(d.perShare) || (Number(d.qty) ? d.amount / d.qty : 0);

// Aangekondigde uitkeringen onthouden tot na de betaaldag. Alleen wat je vóór de ex-dividenddag al had telt: daarna
// verandert het bedrag niet meer. Verkocht vóór die dag: de regel vervalt.
function divExpected(old, announced, today) {
  const now = announced.filter((d) => d.announced && d.estEur > 0 && d.exDate > today && d.payDate)
    .map((d) => ({ tk: d.ticker, ex: d.exDate, pay: d.payDate, eur: d.estEur, ps: d.perShare }));
  return (old || []).filter((x) => x.ex <= today && days(x.pay, today) <= 400).concat(now).sort((a, b) => a.pay.localeCompare(b.pay)).slice(-80);
}

// Welke uitkeringen bleven uit? Aangekondigd: tien dagen na de betaaldag nog niets. Zonder aankondiging (Trading 212
// alleen): vorig jaar rond deze tijd kwam er wel iets, en nu 35 dagen later nog niet.
function divMissing(exp, received, held, today) {
  const by = new Map();
  received.forEach((d) => { if (!by.has(d.ticker)) by.set(d.ticker, []); by.get(d.ticker).push(d); });
  const out = [];
  exp.forEach((x) => {
    const late = days(x.pay, today);
    if (late < 10 || late > 90) return;
    if (!(by.get(x.tk) || []).some((d) => { const n = days(x.pay, d.date); return n >= -5 && n <= 40; })) out.push({ tk: x.tk, date: x.pay, eur: x.eur, why: 'aangekondigd' });
  });
  by.forEach((list, tk) => {
    if (!held.includes(tk) || exp.some((x) => x.tk === tk && days(x.pay, today) < 120)) return;
    const ps = list.map(payPer).sort((a, b) => a - b), med = ps[Math.floor(ps.length / 2)];
    const hit = list.filter((d) => {
      const n = days(d.date, today) - 365;
      if (n < 35 || n > 90 || payPer(d) >= 2 * med) return false;   // een eenmalige uitkering komt niet elk jaar terug
      const near = (add) => list.some((y) => y !== d && Math.abs(days(d.date, y.date) - add) <= 35);
      return !near(365) && list.some((y) => y !== d && (days(d.date, y.date) > 35 || Math.abs(days(d.date, y.date) + 365) <= 35));
    }).pop();
    if (hit) out.push({ tk, date: new Date(Date.parse(hit.date) + 365 * 864e5).toISOString().slice(0, 10), eur: hit.amount, why: 'vorig jaar' });
  });
  return out;
}

// Net ontvangen en lager dan de vorige twee keer én dan een jaar eerder (zo telt een klein tussendividend niet als
// verlaging). Een aandelensplitsing (minder per aandeel, evenredig meer aandelen) telt ook niet.
function divLowered(received, today) {
  const by = new Map();
  received.forEach((d) => { if (!by.has(d.ticker)) by.set(d.ticker, []); by.get(d.ticker).push(d); });
  const out = [];
  by.forEach((list, tk) => {
    const l = list.slice().sort((a, b) => a.date.localeCompare(b.date)), last = l.pop();
    if (l.length < 2 || days(last.date, today) > 7) return;
    const prev = l[l.length - 1];
    const yr = l.filter((d) => Math.abs(days(d.date, last.date) - 365) <= 35);
    const ref = Math.min(...l.slice(-2).concat(yr).map(payPer)), now = payPer(last);
    if (!(ref > 0) || !(now > 0) || now >= ref * 0.95) return;
    const split = prev.qty && last.qty ? (payPer(last) * last.qty) / (payPer(prev) * prev.qty) : 0;
    if (Math.abs(split - 1) < 0.03) return;
    out.push({ tk, date: last.date, from: ref, to: now });
  });
  return out;
}

// Eén keer per dag, na de agenda
async function dividendDag(env, at) {
  const today = parts(at || new Date()).day;
  const ev = await readKv(env, 'events');
  const S = await readKv(env, 'div_in');
  const received = ev.received || [];
  S.exp = divExpected(S.exp, ev.dividends || [], today);
  // Is het ophalen van de ontvangen dividenden mislukt, dan lijkt alles uit te blijven: overslaan
  const ok = received.length && !(ev.errors || []).some((e) => /^Dividendgeschiedenis/.test(e));
  if (ok) {
    S.missing = divMissing(S.exp, received, (await heldStocks(env)).map((h) => h.ticker), today);
    if ((await pushSubs(env)).length && (await alertRules(env)).divChange !== false) {
      for (const x of S.missing.slice(0, 5)) {
        await alertOnce(env, 'divmis|' + x.tk + '|' + x.date, {
          title: x.tk + ': dividend nog niet binnen',
          body: 'Rond ' + x.date + ' werd een uitkering verwacht (' + (x.why === 'aangekondigd' ? 'aangekondigd' : 'zoals vorig jaar') + '). Soms is de datum verschoven of had je het aandeel toen niet.',
          url: '#plannen', tag: 'divmis-' + x.tk,
        });
      }
      for (const x of divLowered(received, today).filter((y) => !(ev.dividends || []).some((d) => d.ticker === y.tk && d.chgPct < 0)).slice(0, 5)) {
        await alertOnce(env, 'divlow|' + x.tk + '|' + x.date, {
          title: x.tk + ': minder dividend dan eerder',
          body: 'Ontvangen ' + String(x.to).replace('.', ',') + ' per aandeel; eerder was dat minstens ' + String(x.from).replace('.', ',') + '.',
          url: '#bedrijf/' + encodeURIComponent(x.tk), tag: 'divlow-' + x.tk,
        });
      }
    }
  }
  await setKv(env, 'div_in', JSON.stringify(S));
  await dividendSec(env, 5);
}

// ---------- Dividend, winst en kasstroom uit de SEC-cijfers ----------
const DIV_TAGS = {
  dps: ['CommonStockDividendsPerShareDeclared', 'CommonStockDividendsPerShareCashPaid'],
  paid: ['PaymentsOfDividendsCommonStock', 'PaymentsOfDividends'],
  net: ['NetIncomeLoss'],
  cfo: ['NetCashProvidedByUsedInOperatingActivities'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
};
const span = (x) => days(x.start, x.end);
const firstUnit = (b) => (b && b.units ? b.units[Object.keys(b.units)[0]] || [] : []).filter((x) => x.start && x.end && isFinite(Number(x.val)));

// De laatste vier kwartalen: het lopende jaar tot nu, plus het vorige boekjaar, min hetzelfde stuk van dat jaar
function lastFour(body) {
  const f = firstUnit(body).sort((a, b) => a.end.localeCompare(b.end) || span(a) - span(b));
  const cur = f[f.length - 1];
  if (!cur) return null;
  if (span(cur) > 350) return { end: cur.end, v: cur.val };
  const full = f.filter((x) => span(x) > 350 && span(x) < 380 && Math.abs(days(x.end, cur.start)) <= 8).pop();
  const same = f.filter((x) => Math.abs(span(x) - span(cur)) <= 8 && Math.abs(days(x.end, cur.end) - 365) <= 10).pop();
  if (full && same) return { end: cur.end, v: full.val + cur.val - same.val };
  const yr = f.filter((x) => span(x) > 350 && span(x) < 380).pop();
  return yr ? { end: yr.end, v: yr.val } : null;
}

// Groei van het dividend per aandeel, jaar op jaar. Beide jaren komen uit hetzelfde jaarverslag, zodat een
// aandelensplitsing niet als verlaging telt. Geeft [[jaar, groei], …], oplopend.
function dpsGrowth(body) {
  const by = new Map(), out = new Map();
  firstUnit(body).filter((x) => /^10-K/.test(x.form || '') && span(x) > 350 && span(x) < 380).forEach((x) => {
    if (!by.has(x.accn)) by.set(x.accn, []);
    by.get(x.accn).push(x);
  });
  by.forEach((l) => l.sort((a, b) => a.end.localeCompare(b.end)).forEach((x, i) => {
    const p = l[i - 1];
    if (p && p.val > 0 && Math.abs(days(p.end, x.end) - 365) <= 10) out.set(Number(x.end.slice(0, 4)), Math.round((x.val / p.val - 1) * 1e4) / 1e4);
  }));
  return out.size ? [...out].sort((a, b) => a[0] - b[0]) : null;
}

// Haalt hoogstens 'budget' reeksen op en gaat de volgende keer verder; per aandeel elke 85 dagen opnieuw
async function dividendSec(env, budget) {
  if (!env.SEC_CONTACT || (await featureFlags(env)).sec === false) return { left: 0 };
  const today = parts(new Date()).day;
  const ev = await readKv(env, 'events'), ciks = await readKv(env, 'sec_cik');
  const S = await readKv(env, 'div_in');
  const sec = S.sec || {};
  const pays = new Set((ev.received || []).filter((d) => days(d.date, today) < 400).map((d) => d.ticker).concat((ev.dividends || []).map((d) => d.ticker)));
  const list = (await heldStocks(env)).filter((h) => pays.has(h.ticker));
  Object.keys(sec).forEach((tk) => { if (!list.some((h) => h.ticker === tk)) delete sec[tk]; });
  const todo = list.filter((h) => ciks[SYMBOL_MAP[h.ticker] || h.ticker] && (!sec[h.ticker] || (sec[h.ticker].todo || []).length || days(sec[h.ticker].at, today) > 85));
  const H = { 'User-Agent': 'investment-tracker (' + env.SEC_CONTACT + ')', Accept: 'application/json' };
  let used = 0, stop = '', done = 0;
  for (const h of todo) {
    const r = sec[h.ticker] && (sec[h.ticker].todo || []).length ? sec[h.ticker] : Object.assign({}, sec[h.ticker], { at: today, todo: Object.keys(DIV_TAGS), alt: 0 });
    while (r.todo.length && used < budget && !stop) {
      const key = r.todo[0], tag = DIV_TAGS[key][r.alt];
      if (!tag) { delete r[key]; r.todo.shift(); r.alt = 0; continue; }
      used++;
      const res = await getJson('https://data.sec.gov/api/xbrl/companyconcept/CIK' + String(ciks[SYMBOL_MAP[h.ticker] || h.ticker]).padStart(10, '0') + '/us-gaap/' + tag + '.json', H);
      if (!res.ok && res.status !== 404) { stop = 'Dividendcijfers ' + h.ticker + ': SEC gaf ' + res.status; break; }
      const v = res.ok ? (key === 'dps' ? dpsGrowth(res.body) : lastFour(res.body)) : null;
      const end = !v ? '' : Array.isArray(v) ? v[v.length - 1][0] + '-12-31' : v.end;
      if (!v || days(end, today) > 550) { r.alt++; continue; }
      r[key] = v; r.todo.shift(); r.alt = 0;
    }
    if (r.todo.length < Object.keys(DIV_TAGS).length || r.alt) sec[h.ticker] = r;
    if (!r.todo.length) done++;
    if (stop || used >= budget) break;
  }
  if (stop) await noteExtError(env, 'sec', stop);
  if (used) await setKv(env, 'div_in', JSON.stringify(Object.assign(S, { sec })));
  return { left: stop ? 0 : todo.length - done, sec, error: stop || undefined };
}

// Voor de site: data.ext2.divIn
async function dividendVeld(env) {
  const v = await getKv(env, 'div_in');
  return v ? { divIn: JSON.parse(v) } : {};
}

export { divExpected, divLowered, divMissing, dividendDag, dividendSec, dividendVeld, dpsGrowth, lastFour };
