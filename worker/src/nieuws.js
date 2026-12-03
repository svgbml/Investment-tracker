// Investeringstracker – nieuwswacht en ochtendmelding.
import { FINNHUB_BASE, getJson, usTicker, ymdUTC } from './bronnen.js';
import { getSettings } from './instellingen.js';
import { getKv, parts, setKv, srcDown, srcFail } from './kern.js';
import { heldStocks, watchStocks } from './markt.js';
import { alertOnce, alertRules, pushSubs } from './meldingen.js';

// ---------- Ochtendmelding: nieuws over je posities van de afgelopen dag ----------
// Alleen als de site het aanzet (settings.prefs.morningPush) en er een apparaat is aangemeld; werkdagen rond 08:00.
async function morningPush(env, at) {
  const p = parts(at);
  if (p.weekday > 5 || p.hm < '08:00' || p.hm >= '08:30') return null;
  const s = await getSettings(env);
  if (!(s.prefs && s.prefs.morningPush) || !(await pushSubs(env)).length) return null;
  const mute = new Set(((s.prefs && s.prefs.newsMute) || []).map((x) => String(x).toLowerCase()));
  const { results } = await env.DB.prepare("SELECT key, value FROM kv WHERE key LIKE 'rs\\_%' ESCAPE '\\'").all();
  const since = at.getTime() - 24 * 3600e3;
  const items = [];
  results.forEach((r) => {
    try { (JSON.parse(r.value).news || []).forEach((n) => { if (n.t >= since && !mute.has(String(n.source || '').toLowerCase())) items.push(Object.assign({ tk: r.key.slice(3) }, n)); }); } catch (e) { /* overslaan */ }
  });
  if (!items.length) return null;
  items.sort((a, b) => b.t - a.t);
  const tks = [...new Set(items.map((x) => x.tk))];
  const body = items.length + ' berichten over ' + tks.slice(0, 5).join(', ') + (tks.length > 5 ? ' en meer' : '') + '. Laatste: ' + items[0].tk + ' – ' + items[0].headline;
  return alertOnce(env, 'morning|' + p.day, { title: 'Nieuws over je aandelen', body: body.slice(0, 230), url: '#nieuws' });
}

// =====================================================================
// ---------- Officieel, geruchten en belangrijk nieuws ----------
// Elke ronde haalt de Worker het nieuws van vandaag en gisteren op voor een paar van je aandelen (eerst wat je hebt,
// dan de volglijst, om de beurt; alleen Amerikaanse noteringen, want die heeft Finnhub gratis). Berichten die
// officieel zijn (een persbericht via een persbureau), een gerucht (een kop met "reportedly", "people familiar",
// "in talks" en dergelijke) of belangrijk (bestuur, overname, faillissement, onderzoek ...) komen in kv 'news_flash'
// (7 dagen) en op de nieuwspagina. Over een vers belangrijk bericht gaat één melding uit (regel alerts.news).
// De officiële SEC-deponeringen (8-K) voegt de site zelf toe uit ext2.filings.
const NEWS_WATCH_N = 5, FLASH_DAYS = 7, FLASH_MAX = 80, NEWS_PUSH_MAX = 3, NEWS_FRESH_MS = 3 * 3600e3;
const OFFICIAL_SRC = /business ?wire|pr ?newswire|globe ?newswire|accesswire|access newswire|newsfile|cision|press release|company release/i;
const RUMOUR_RE = /\b(reportedly|rumou?rs?|rumou?red|speculation|speculates?|unconfirmed|people (familiar|with knowledge|close to)|according to (people|sources|a person|persons)|sources? (say|said|says|tell|told)|said to be|is said to|in (early |advanced )?talks|weighs?|weighing|mulls?|mulling|considering|explores? (a )?(sale|bid|options|deal)|exploring (a )?(sale|bid|options|deal)|could be (sold|acquired|taken)|naar verluidt|geruchten?|zou (worden )?overwegen|in gesprek)\b/i;
// Breaking is streng: een gebeurtenis die nu plaatsvindt (zin met werkwoord), niet een kop die alleen een woord als
// "CEO", "overname" of "onderzoek" noemt. Beschouwingen, lijstjes, vragen en de herhaalde oproepen van advocatenkantoren
// voor een groepsclaim tellen nooit als breaking (ze kunnen wel een gerucht of officieel bericht zijn).
const BREAKING_RE = new RegExp('\\b(' + [
  // Bestuur: vertrek of aanstelling van de top
  '(ceo|chief executive|cfo|chief financial officer|chair(man|woman)?|founder)\\b.{0,40}\\b(resigns?|resigned|steps? down|stepping down|to step down|ousted|fired|departs?|exits?|to leave|leaves|reinstated|retires?|to retire|dies|died)',
  '(resigns?|steps? down|ousted|fired|reinstated|reinstates)\\b.{0,30}\\b(ceo|chief executive|cfo|chair)',
  '(names?|appoints?|taps|picks) (a )?new (ceo|chief executive|cfo)', 'named (as )?(ceo|chief executive)', 'new ceo',
  // Overname en fusie: een afspraak of bod, niet elk woord "acquisition"
  '(agrees?|agreed|deal|plans?|offers?|moves?|bids?) to (buy|acquire|merge)', 'to acquire', 'to be (acquired|bought|taken private)', 'takeover (bid|offer)', 'hostile bid',
  'tender offer', 'merger (agreement|deal)', 'to merge with', '(all-cash|all-stock|\\$[\\d.]+ ?(billion|bn|million)) (deal|offer|bid)', 'buyout (offer|deal)', 'take(s|n)? private',
  // Faillissement, toezicht en rechter
  'files? for (chapter 11|bankruptcy)', 'chapter 11', 'bankrupt(cy)? filing', 'insolvency', 'sec charges', 'charged by (the )?sec', 'indicted', 'indictment',
  'doj (sues|charges|probe)', '(sues|sued by) (the )?(doj|ftc|sec|justice department|eu|european commission)', 'antitrust (suit|lawsuit|charges|ruling|fine)', 'fined \\$', 'raid(s|ed)? (offices|headquarters)',
  // Medicijnen en producten
  'fda (approves|approval|rejects|rejection|declines|clears)', 'complete response letter', '(issues?|announces?|expands?) (a )?recall', 'recalls? [\\d,.]+ (million )?(vehicles|cars|units|products)',
  // Cijfers en uitkering
  '(cuts|lowers|slashes|withdraws|suspends|pulls|scraps) (its |full-year |annual |\\d{4} )?(guidance|outlook|forecast)', 'profit warning', 'dividend (cut|suspension|suspended)',
  '(cuts|slashes|suspends|eliminates) (its )?dividend', 'restate(s|ment)', '\\d+-for-\\d+ (stock )?split', '(announces|approves|declares) .{0,20}stock split',
  // Handel
  'trading (halted|suspended)', 'halts trading', 'delist(ed|ing)', 'short seller report',
  // Bedrijfsvoering
  '(to cut|cuts|cutting|slash(es)?|lay(s|ing)? off) [\\d,.]+%? (of )?(its )?(jobs|workers|employees|staff|workforce)', 'data breach', 'cyberattack', 'ransomware',
  '(new|tighter|expanded) export (ban|curbs?|controls?|restrictions)',
  // Nederlands
  'treedt af', 'stapt op', 'ontslagen', 'faillissement', 'overnamebod', 'neemt .{1,40} over', 'winstwaarschuwing',
].join('|') + ')', 'i');
// Koppen die nooit breaking zijn: vragen, beschouwingen en lijstjes, vooruitblikken, koersdoelen en claimadvocaten
const NOT_BREAKING_RE = /\?\s*$|\b(should you|is it time|time to buy|buy the dip|stocks? to (buy|watch|own)|here'?s (why|what|how)|what (to know|it means|investors)|why (is |are |did )?.{0,40}(stock|shares)|top \d+|\d+ (stocks|reasons|things)|could|might|analyst says|price target|preview|ahead of|week ahead|recap|live( updates)?|opinion|explainer|vs\.?|versus|lessons from|history shows|a look at|shareholder alert|investor alert|investors? (who|with) (lost|losses)|class action|deadline|law firm|securities fraud|investigation (of|on behalf)|rosen|pomerantz|bragar|levi & korsinsky|kessler topaz|faruqi|bronstein|glancy|schall|robbins|portnoy|halper|gross law|kirby mcinerney|block & leviton|bernstein liebhard|frank r\. cruz|howard g\. smith)\b/i;
const NOT_BREAKING_SRC = /motley ?fool|fool\.com|zacks|investorplace|seeking ?alpha|tipranks|gurufocus|insider ?monkey|simply ?wall|stocknews|benzinga ratings|24\/7 wall/i;
function newsKind(n) {
  const src = String((n && n.source) || ''), head = String((n && n.headline) || '');
  if (OFFICIAL_SRC.test(src) || /^(press release|form 8-k)\b/i.test(head)) return 'official';
  if (RUMOUR_RE.test(head + ' ' + String((n && n.summary) || ''))) return 'rumour';
  return null;
}
function newsBreaking(n) {
  const h = String((n && n.headline) || ''), src = String((n && n.source) || '');
  return BREAKING_RE.test(h) && !NOT_BREAKING_RE.test(h) && !NOT_BREAKING_SRC.test(src);
}
// Breaking opnieuw beoordelen met de huidige regels (berichten van voor een aanscherping), en per aandeel hoogstens één
// breaking per etmaal: hetzelfde nieuws komt vaak via meerdere bronnen binnen; de oudste kop houdt het label.
function flashBreakingNow(items) {
  const last = new Map();
  return (Array.isArray(items) ? items : []).slice().sort((a, b) => a.t - b.t).map((x) => {
    const o = Object.assign({}, x);
    delete o.breaking;
    if (newsBreaking(o) && !(last.has(o.tk) && o.t - last.get(o.tk) < 864e5)) { o.breaking = true; last.set(o.tk, o.t); }
    return o;
  }).sort((a, b) => b.t - a.t);
}
// Nieuwe berichten (Finnhub-vorm) toevoegen aan de lijst; geeft de berichten terug die er nog niet in stonden
function flashMerge(fl, tk, list, at) {
  const items = Array.isArray(fl.items) ? fl.items : [];
  const have = new Set(items.map((x) => x.url));
  const since = at - FLASH_DAYS * 864e5;
  const fresh = [];
  (Array.isArray(list) ? list : []).forEach((n) => {
    if (!n || !n.headline || !/^https:\/\//.test(String(n.url || '')) || have.has(n.url)) return;
    const t = Number(n.datetime) * 1000;
    if (!(t >= since) || t > at + 3600e3) return;
    const kind = newsKind(n), breaking = newsBreaking(n);
    if (!kind && !breaking) return;
    const o = { t, tk, headline: String(n.headline).slice(0, 220), source: String(n.source || '').slice(0, 60), url: String(n.url).slice(0, 500) };
    if (kind) o.kind = kind;
    if (breaking) o.breaking = true;
    items.push(o); have.add(o.url); fresh.push(o);
  });
  fl.items = items.filter((x) => x.t >= since).sort((a, b) => b.t - a.t).slice(0, FLASH_MAX);
  return fresh;
}
// Eén melding per vers belangrijk bericht (hoogstens drie per ronde), via alertOnce
async function newsPush(env, fresh, at) {
  if (!fresh.length || !(await pushSubs(env)).length) return 0;
  const rules = await alertRules(env);
  const how = rules.news || 'all';
  if (how === 'off') return 0;
  const st = await getSettings(env);
  const mute = new Set(((st.prefs && st.prefs.newsMute) || []).map((x) => String(x).toLowerCase()));
  const held = new Set((await heldStocks(env)).map((h) => h.ticker));
  let n = 0;
  for (const o of fresh.slice().sort((a, b) => b.t - a.t)) {
    if (n >= NEWS_PUSH_MAX) break;
    if (!o.breaking || o.t < at - NEWS_FRESH_MS || mute.has(o.source.toLowerCase())) continue;
    if (how === 'official' && o.kind !== 'official') continue;
    const label = o.kind === 'official' ? 'officieel bericht' : o.kind === 'rumour' ? 'gerucht' : 'belangrijk nieuws';
    // Hoogstens één melding per aandeel per dag: hetzelfde nieuws komt vaak via meerdere bronnen binnen
    const key = 'newsday|' + o.tk + '|' + parts(new Date(o.t)).day;
    if (await alertOnce(env, key, { title: o.tk + ': ' + label + (held.has(o.tk) ? '' : ' (volglijst)'), body: o.headline, url: '#nieuws', tag: 'news-' + o.tk, urgent: true }, at)) n++;
  }
  return n;
}
// Berichten van een ander onderdeel (de dagelijkse onderzoeksronde) ook in de lijst en eventueel een melding
async function flashFromList(env, tk, list, at) {
  let fl = {};
  try { fl = JSON.parse((await getKv(env, 'news_flash')) || '{}'); } catch (e) { fl = {}; }
  const fresh = flashMerge(fl, tk, list, at);
  if (!fresh.length) return 0;
  await setKv(env, 'news_flash', JSON.stringify(fl));
  return newsPush(env, fresh, at);
}
async function newsWatch(env, at) {
  if (!env.FINNHUB_KEY || (await srcDown(env, 'finnhub'))) return 0;
  const held = await heldStocks(env);
  const watch = (await watchStocks(env)).filter((w) => !held.some((h) => h.symbol === w.symbol));
  const syms = [];
  for (const h of held.concat(watch)) { const us = await usTicker(env, h.symbol); if (us && !syms.some((x) => x.sym === us)) syms.push({ tk: h.ticker, sym: us }); }
  if (!syms.length) return 0;
  let fl = {};
  try { fl = JSON.parse((await getKv(env, 'news_flash')) || '{}'); } catch (e) { fl = {}; }
  const start = Number(fl.i) || 0, fresh = [];
  let calls = 0;
  for (let k = 0; k < Math.min(NEWS_WATCH_N, syms.length); k++) {
    const x = syms[(start + k) % syms.length];
    calls++;
    const r = await getJson(FINNHUB_BASE + '/company-news?symbol=' + encodeURIComponent(x.sym) + '&from=' + ymdUTC(at - 2 * 864e5) + '&to=' + ymdUTC(at) + '&token=' + encodeURIComponent(env.FINNHUB_KEY));
    if (r.status === 429) { await srcFail(env, 'finnhub', 'Finnhub-limiet (nieuwswacht)', true); break; }
    if (r.status === 401 || r.status === 403) break;
    if (r.ok) fresh.push(...flashMerge(fl, x.tk, r.body, at));
  }
  fl.i = (start + calls) % syms.length;
  await setKv(env, 'news_flash', JSON.stringify(fl));
  await newsPush(env, fresh, at);
  return calls;
}

export {
  flashBreakingNow, flashFromList, flashMerge, morningPush, newsBreaking, newsKind, newsWatch,
};
