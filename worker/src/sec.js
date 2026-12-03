// Investeringstracker – deponeringen bij de SEC en 13F.
import { alertPieSource } from './alarmen.js';
import { getJson } from './bronnen.js';
import { alertBoard, formerNames, secActs } from './cijfers.js';
import { getSettings } from './instellingen.js';
import { fetch, getBig, getKv, isoLocal, noteExtError, parts, setKv } from './kern.js';
import { heldStocks, watchStocks } from './markt.js';
import { alert13F, alertOnce, alertRules, pushSubs } from './meldingen.js';

// ---------- Deponeringen bij de SEC per bedrijf (jaar- en kwartaalverslagen, 8-K) ----------
// CIK-nummers uit de bedrijvenlijst; per stap hoogstens 5 bedrijven, de langst niet bijgewerkte eerst.
const FILING_FORMS = /^(10-K|10-Q|8-K|20-F|6-K|40-F|S-1|DEF 14A|SC TO-T|SC TO-I|SC 14D9|SCHEDULE TO-T|SCHEDULE TO-I|SCHEDULE 14D9)$/;
// Overnamebod of terugkoop via een bod (idee 12): een bieder (TO-T), het bedrijf zelf (TO-I) en de reactie van het bestuur (14D9)
const TENDER_FORMS = /^(SC|SCHEDULE) (TO-T|TO-I|14D9)$/;
async function secFilings(env) {
  if (!env.SEC_CONTACT) return 0;
  let list = [];
  try { list = JSON.parse((await getBig(env, 'companies')) || '[]'); } catch (e) { list = []; }
  const cik = new Map(list.filter((x) => x[2]).map((x) => [x[0], x[2]]));
  const all = (await watchStocks(env)).concat(await heldStocks(env));   // je eigen ticker gaat voor
  const tks = new Map(all.map((h) => [h.symbol, h.ticker]));
  const syms = [...tks.keys()].filter((s) => cik.has(s));
  let cur = {};
  try { cur = JSON.parse((await getKv(env, 'filings')) || '{}'); } catch (e) { cur = {}; }
  const per = cur.per || {};
  const today = parts(new Date()).day;
  const todo = syms.filter((s) => !per[s] || per[s].checked < today)
    .sort((a, b) => ((per[a] && per[a].checked) || '').localeCompare((per[b] && per[b].checked) || '')).slice(0, 5);
  let used = 0;
  const tenders = [];
  for (const sym of todo) {
    const c = cik.get(sym);
    const r = await getJson('https://data.sec.gov/submissions/CIK' + String(c).padStart(10, '0') + '.json', { 'User-Agent': 'investment-tracker (' + env.SEC_CONTACT + ')', Accept: 'application/json' });
    used++;
    if (!r.ok || !r.body || !r.body.filings || !r.body.filings.recent) { await noteExtError(env, 'sec', 'Deponeringen ' + sym + ': SEC gaf ' + r.status); continue; }
    const f = r.body.filings.recent;
    const out = [];
    for (let i = 0; i < (f.form || []).length && out.length < 8; i++) {
      if (!FILING_FORMS.test(f.form[i])) continue;
      const acc = String(f.accessionNumber[i] || '').replace(/-/g, '');
      out.push({ date: f.filingDate[i], form: f.form[i], desc: String((f.primaryDocDescription && f.primaryDocDescription[i]) || '').slice(0, 80), items: String((f.items && f.items[i]) || '').slice(0, 40),
        url: 'https://www.sec.gov/Archives/edgar/data/' + c + '/' + acc + '/' + ((f.primaryDocument && f.primaryDocument[i]) || '') });
    }
    const seen = new Set(((per[sym] && per[sym].list) || []).map((x) => x.url));
    if (per[sym]) for (const x of out.filter((y) => TENDER_FORMS.test(y.form) && !seen.has(y.url) && y.date >= new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10))) tenders.push(Object.assign({ sym }, x));
    const acts = secActs(f);
    try { await alertBoard(env, sym, tks.get(sym) || sym, acts, per[sym] && per[sym].acts); } catch (e) { console.error('meldingen', e); }
    per[sym] = { checked: today, list: out, cik: c, acts, names: formerNames(r.body) };
  }
  if (tenders.length) { try { await alertTenders(env, tenders); } catch (e) { console.error('overnamebod', e); } }
  // Symbolen die je niet meer volgt of hebt weghalen
  Object.keys(per).forEach((k) => { if (!syms.includes(k)) delete per[k]; });
  await setKv(env, 'filings', JSON.stringify({ updated: isoLocal(Date.now()), per }));
  return used;
}

// Nieuwe deponering van een overnamebod (de eerste ronde per bedrijf meldt niets: dat is de bestaande lijst)
async function alertTenders(env, list) {
  if (!(await pushSubs(env)).length) return 0;
  if ((await alertRules(env)).corp === false) return 0;
  const tk = new Map((await heldStocks(env)).map((h) => [h.symbol, h.ticker]));
  for (const x of list.slice(0, 3)) {
    const kind = /14D9/.test(x.form) ? 'reactie van het bestuur op een bod' : /TO-I/.test(x.form) ? 'bod van het bedrijf op eigen aandelen' : 'overnamebod';
    await alertOnce(env, 'tender|' + x.url, {
      title: (tk.get(x.sym) || x.sym) + ': ' + kind,
      body: 'Bij de SEC gedeponeerd op ' + x.date + ' (' + x.form + '). Lees de voorwaarden en de termijn in het stuk; zonder actie verandert er meestal niets aan je positie.',
      url: '#bedrijf/' + encodeURIComponent(tk.get(x.sym) || x.sym), tag: 'tender-' + x.sym,
    });
  }
  return list.length;
}

// ---------- 13F: wat grote beleggers (volgens hun kwartaalopgave bij de SEC) bezitten ----------
const F13_FUNDS = [
  [1067983, 'Berkshire Hathaway (Warren Buffett)'], [1336528, 'Pershing Square (Bill Ackman)'],
  [1649339, 'Scion Asset Management (Michael Burry)'], [1350694, 'Bridgewater Associates (Ray Dalio)'],
];
// Eigen fondsen uit settings.prefs.fondsen ([{ cik, label }], hoogstens 3: elk kost 3 verzoeken bij de SEC)
const F13_EXTRA_MAX = 3;
function f13Extra(s) {
  const list = s && s.prefs && Array.isArray(s.prefs.fondsen) ? s.prefs.fondsen : [];
  const out = [];
  list.forEach((x) => {
    const cik = Math.floor(Number(x && x.cik));
    if (cik > 0 && cik < 1e10 && !F13_FUNDS.some((f) => f[0] === cik) && !out.some((f) => f[0] === cik)) out.push([cik, String((x && x.label) || '').slice(0, 60)]);
  });
  return out.slice(0, F13_EXTRA_MAX);
}
const xmlTag = (block, tag) => { const m = new RegExp('<(?:\\w+:)?' + tag + '>([^<]*)</(?:\\w+:)?' + tag + '>', 'i').exec(block); return m ? m[1].trim() : ''; };
function parse13F(txt) {
  const by = new Map();
  (txt.match(/<(?:\w+:)?infoTable>[\s\S]*?<\/(?:\w+:)?infoTable>/gi) || []).forEach((b) => {
    if (xmlTag(b, 'putCall')) return; // opties niet meetellen
    const nm = xmlTag(b, 'nameOfIssuer'), v = Number(xmlTag(b, 'value')) || 0, sh = Number(xmlTag(b, 'sshPrnamt')) || 0;
    if (!nm) return;
    const cu = xmlTag(b, 'cusip').toUpperCase();
    const o = by.get(nm) || { name: nm, value: 0, shares: 0, cusip: /^[A-Z0-9]{9}$/.test(cu) ? cu : null };
    o.value += v; o.shares += sh; by.set(nm, o);
  });
  return [...by.values()].sort((a, b) => b.value - a.value);
}

async function fetch13F(env) {
  if (!env.SEC_CONTACT) return 0;
  const H = { 'User-Agent': 'investment-tracker (' + env.SEC_CONTACT + ')', Accept: 'application/json' };
  let prev = {};
  try { prev = JSON.parse((await getKv(env, 'f13')) || '{}'); } catch (e) { prev = {}; }
  const funds = [];
  let used = 0;
  // Al bekende tickers bij een CUSIP (OpenFIGI, zie figiTask): meteen bij een nieuwe opgave zetten
  let fm = {};
  try { fm = JSON.parse((await getKv(env, 'figi')) || '{}'); } catch (e) { fm = {}; }
  for (const [cik, label0] of F13_FUNDS.concat(f13Extra(await getSettings(env)))) {
    const old = (prev.funds || []).find((x) => x.cik === cik);
    let label = label0;
    try {
      const sub = await getJson('https://data.sec.gov/submissions/CIK' + String(cik).padStart(10, '0') + '.json', H); used++;
      const f = sub.ok && sub.body && sub.body.filings && sub.body.filings.recent;
      if (!label) label = (sub.body && sub.body.name ? String(sub.body.name).slice(0, 60) : '') || (old && old.label) || 'CIK ' + cik;
      const i = f ? f.form.findIndex((x) => x === '13F-HR' || x === '13F-HR/A') : -1;
      if (i < 0) { if (old) funds.push(old); continue; }
      const acc = f.accessionNumber[i], period = (f.reportDate && f.reportDate[i]) || '', filed = f.filingDate[i];
      if (old && old.acc === acc) { funds.push(old); continue; }
      const base = 'https://www.sec.gov/Archives/edgar/data/' + cik + '/' + acc.replace(/-/g, '') + '/';
      const idx = await getJson(base + 'index.json', H); used++;
      const items = (idx.ok && idx.body && idx.body.directory && idx.body.directory.item) || [];
      const xml = items.map((x) => x.name).find((n) => /\.xml$/i.test(n) && !/primary_doc/i.test(n));
      if (!xml) { if (old) funds.push(old); continue; }
      const res = await fetch(base + xml, { headers: { 'User-Agent': H['User-Agent'] } }); used++;
      if (!res.ok) { await noteExtError(env, 'sec', '13F ' + label + ': SEC gaf ' + res.status); if (old) funds.push(old); continue; }
      const all = parse13F(await res.text());
      const total = all.reduce((a, x) => a + x.value, 0);
      const before = new Map(((old && old.top) || []).map((x) => [x.name, x]));
      const top = all.slice(0, 15).map((x) => {
        const p = before.get(x.name);
        return { name: x.name, value: x.value, shares: x.shares, pct: total ? x.value / total : 0, chg: p && p.shares ? x.shares / p.shares - 1 : null, isNew: !!old && !p,
          cusip: x.cusip || (p && p.cusip) || null, tk: (p && p.cusip === x.cusip && p.tk) || (x.cusip && fm['C:' + x.cusip] && fm['C:' + x.cusip].us) || null };
      });
      try { await alert13F(env, label, cik, acc, top, (old && old.top) || []); } catch (e) { console.error('meldingen', e); }
      if (old) { try { await alertPieSource(env, 'f13:' + cik, { id: acc, text: label + ' diende een nieuwe 13F-opgave in (peildatum ' + period + ').' }); } catch (e) { console.error('pie-bron', e); } }
      funds.push({ cik, label, acc, period, filed, total, n: all.length, top, names: all.map((x) => x.name).slice(0, 200) });
    } catch (e) {
      await noteExtError(env, 'sec', '13F ' + label + ': ' + String(e && e.message || e).slice(0, 80));
      if (old) funds.push(old);
    }
  }
  await setKv(env, 'f13', JSON.stringify({ updated: parts(new Date()).day, funds }));
  return used;
}

export {
  alertTenders, f13Extra, fetch13F, parse13F, secFilings, xmlTag,
};
