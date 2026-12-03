// Investeringstracker – deel-link en vergelijken.
import { buildData, seriesFull } from './gegevens.js';
import { TOTAL, fetch, getBig, getKv, isoLocal, setBig, setKv, withKeys } from './kern.js';
import { b64u } from './meldingen.js';
import { auditLog, safeEqual, saveDataCache } from './toegang.js';

// Haalt een gedeelde weergave van iemand anders op en geeft alleen percentages terug (idee 84).
// Alleen een adres van de vorm https://host/share/<code>; de link wordt niet bewaard.
async function friendCompare(env, body) {
  const u = String((body && body.url) || '').trim();
  const m = /^https:\/\/([A-Za-z0-9.-]{3,80})\/share\/([A-Za-z0-9_-]{20,80})$/.exec(u);
  if (!m) throw new Error('Dit is geen deel-link. Een deel-link ziet eruit als https://…workers.dev/share/<code>.');
  let res;
  try { res = await fetch(u, { headers: { Accept: 'application/json' } }); }
  catch (e) { throw new Error('De tracker van de ander antwoordde niet: ' + String(e.message || e).slice(0, 80) + '.'); }
  if (!res.ok) throw new Error(res.status === 404 || res.status === 410 ? 'Deze deel-link werkt niet (meer).' : 'De andere tracker gaf status ' + res.status + '.');
  const d = await res.json().catch(() => null);
  const lijst = d && d.ok && d.deel && d.deel.soort === 'lijst' && d.deel.bedrijven;
  if (!d || !d.ok || !(lijst || Array.isArray(d.weeks))) throw new Error('De link gaf geen bruikbare gegevens.');
  await auditLog(env, 'vergelijken', 'percentages van een gedeelde link opgehaald');
  return { pct: pctSummary(d), since: (d.shared && d.shared.since) || null, generated: d.generated || null, weeks: (d.weeks || []).length,
    samen: samenBezit((await kernData(env)).positions, lijst || d.positions) };
}
// Welke bedrijven hebben jullie allebei (idee 189). Alleen je eigen regels komen terug, dus nooit een bedrijf dat alleen
// de ander heeft, en geen aantallen of verhoudingen.
function samenBezit(mijn, ander) {
  const hun = new Set((Array.isArray(ander) ? ander : []).map((p) => String((p && p.ticker) || '')));
  return (mijn || []).filter((p) => hun.has(p.ticker)).map((p) => ({ ticker: p.ticker, name: p.name })).sort((a, b) => a.ticker.localeCompare(b.ticker));
}

// Rendement in percentages uit de weekmetingen: deze week, 30 dagen, dit jaar en sinds het begin.
// Per periode: (waardeverandering - nieuwe inleg) / waarde aan het begin. Werkt ook met geschaalde bedragen.
function pctSummary(d) {
  const w = (d.weeks || []).filter((x) => x && isFinite(Number(x.accountValue)));
  const last = w[w.length - 1];
  if (!last) return { week: null, month: null, ytd: null, total: null };
  const since = (from) => {
    const i = w.findIndex((x) => String(x.date) >= from);
    const base = i > 0 ? w[i - 1] : i === 0 ? w[0] : null;
    if (!base || !(base.accountValue > 0) || base === last) return null;
    const res = last.accountValue - base.accountValue - (last.netDeposits - base.netDeposits);
    return Math.round((res / base.accountValue) * 10000) / 10000;
  };
  const dayIso = (ms) => isoLocal(ms).slice(0, 10);
  const lastT = Date.parse(String(last.date).slice(0, 19)) || Date.now();
  return {
    week: last.weekResultPct == null ? null : Math.round(last.weekResultPct * 10000) / 10000,
    month: since(dayIso(lastT - 30 * 864e5)),
    ytd: since(String(last.date).slice(0, 4) + '-01-01'),
    total: last.totalResultPct == null ? null : Math.round(last.totalResultPct * 10000) / 10000,
  };
}

// =====================================================================
// ---------- Deel-link: alleen-lezen weergave voor iemand anders ----------
// kv 'share' = { token, amounts, since }. Zonder bedragen worden alle euro's met dezelfde factor geschaald
// (accountwaarde = 10.000), zodat verhoudingen en procenten kloppen maar echte bedragen niet te zien zijn.
// 'parts' zijn links naar één onderdeel (idee 188): { token, soort, id, result, since, until }. shareConf(env, code) geeft
// de instellingen die bij die code horen; alles uitzetten (revokeThings) wist ook de losse onderdelen.
async function shareConf(env, code) {
  let c = null;
  try { c = JSON.parse((await getKv(env, 'share')) || 'null'); } catch (e) { c = null; }
  const part = code && c && (c.parts || []).find((p) => safeEqual(p.token, code));
  return part ? { token: part.token, until: part.until, part } : c;
}

// Het bewaarde overzicht (zonder reeksen); 'extra' alleen als het nodig is
async function kernData(env, extra) {
  let core = await getBig(env, 'data_core');
  if (!core) { await saveDataCache(env, await buildData(await withKeys(env))); core = await getBig(env, 'data_core'); }
  return Object.assign(extra ? JSON.parse((await getBig(env, 'data_extra')) || '{}') : {}, JSON.parse(core));
}

// Eén gedeeld onderdeel. Elk veld staat hier met naam: wat niet in dit antwoord staat, kan de link nooit laten zien.
//   bedrijf  naam, openbare koershistorie en (alleen als je dat kiest) je resultaat in procenten
//   pie      naam en de verdeling in procenten
//   doel     naam, streefdatum en hoe ver je bent in hele procenten
//   lijst    welke bedrijven je hebt, op alfabet (om te vergelijken, idee 189)
function deelData(d, p) {
  const s = d.settings || {}, rond = (x, n) => Math.round(x * n) / n;
  if (p.soort === 'bedrijf') {
    const c = (d.positions || []).find((x) => x.ticker === p.id), m = d.market || {};
    if (!c) return null;
    const sym = (m.symbols || {})[p.id], px = (m.prices || {})[sym] || [];
    const uit = { soort: 'bedrijf', ticker: c.ticker, naam: c.name, koersen: px.slice(-260).map((r) => [r[0], r[1]]) };
    if (p.result && c.resultPct != null) uit.resultaat = rond(c.resultPct, 1000);
    return uit;
  }
  if (p.soort === 'pie') {
    const x = ((s.prefs && s.prefs.pies) || []).find((y) => String(y.id) === p.id);
    if (!x) return null;
    const sl = (x.slices || []).map((y) => [String(y.s), Number(y.w) || 0]), tot = sl.reduce((a, y) => a + y[1], 0) || 1;
    return { soort: 'pie', naam: String(x.name || 'Pie'), delen: sl.map((y) => [y[0], rond(y[1] / tot, 1000)]) };
  }
  if (p.soort === 'doel') {
    const x = (s.goals || []).find((y) => String(y.id) === p.id);
    if (!x || !(x.target > 0)) return null;
    const tot = (d.positions || []).reduce((a, y) => a + (y.value || 0), 0) + ((d.cashNow && d.cashNow.cash) || 0);
    return { soort: 'doel', naam: String(x.name), datum: x.date || null, deel: Math.min(1, rond(tot * (x.share || 0) / 100 / x.target, 100)) };
  }
  if (p.soort === 'lijst') return { soort: 'lijst', bedrijven: (d.positions || []).map((x) => ({ ticker: x.ticker, name: x.name })).sort((a, b) => a.ticker.localeCompare(b.ticker)) };
  return null;
}
const DEEL_MAX = 20;
const deelRegel = (p) => ({ token: p.token, soort: p.soort, id: p.id, result: !!p.result, since: p.since, until: p.until || null, verlopen: shareExpired(p) });
async function deelLijst(env) { return { links: (((await shareConf(env)) || {}).parts || []).map(deelRegel) }; }
async function deelActie(env, b) {
  const c = (await shareConf(env)) || {};
  c.parts = c.parts || [];
  if (b && b.weg) {
    c.parts = c.parts.filter((p) => p.token !== b.weg);
    await auditLog(env, 'link', 'deel-link van één onderdeel ingetrokken');
  } else {
    const dagen = Math.floor(Number(b && b.days)) || 0;
    const p = { token: b64u(crypto.getRandomValues(new Uint8Array(24))), soort: String((b && b.soort) || ''), id: String((b && b.id) || '').slice(0, 40), result: !!(b && b.result),
      since: isoLocal(Date.now()), until: dagen > 0 && dagen <= 400 ? isoLocal(Date.now() + dagen * 864e5) : null };
    c.parts = c.parts.filter((x) => !shareExpired(x));
    if (c.parts.length >= DEEL_MAX) throw new Error('Je hebt al ' + DEEL_MAX + ' losse links; trek er eerst een in.');
    if (!deelData(await kernData(env), p)) throw new Error('Dit onderdeel bestaat niet (meer).');
    c.parts.push(p);
    await auditLog(env, 'link', 'deel-link gemaakt voor één onderdeel (' + p.soort + ')');
  }
  await setKv(env, 'share', JSON.stringify(c));
  return deelLijst(env);
}

function scaleMoney(d) {
  const lw = (d.weeks || [])[d.weeks.length - 1];
  const tot = (d.today || []).find((t) => t.ticker === TOTAL);
  const ref = (lw && lw.accountValue) || (tot && tot.current) || 0;
  const f = ref > 0 ? 10000 / ref : 0;
  const sc = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v * f * 100) / 100 : v);
  const obj = (o, keys) => { if (o) keys.forEach((k) => { if (k in o) o[k] = sc(o[k]); }); };
  const rows = (t, idx) => { if (t && Array.isArray(t.rows)) t.rows.forEach((r) => idx.forEach((i) => { r[i] = sc(r[i]); })); };
  // Ook het aantal stuks: met het echte aantal en de koers is de echte waarde terug te rekenen
  rows(d.intraday, [2, 3]); rows(d.hours, [2, 3, 4, 5, 6]); rows(d.days, [2, 3, 4, 5, 6, 7]); rows(d.orders, [4, 8, 9, 10, 11]);
  (d.today || []).forEach((t) => obj(t, ['current', 'low', 'high', 'avg', 'open', 'change', 'allTimeHigh', 'allTimeLow', 'avgRange']));
  (d.positions || []).forEach((p) => obj(p, ['value', 'unrealized', 'cost', 'quantity']));
  (d.weeks || []).forEach((w) => obj(w, ['accountValue', 'netDeposits', 'cash', 'costBasis', 'investmentsValue', 'unrealized', 'totalResult', 'weekChange', 'newDeposits', 'weekResult']));
  (d.peil || []).forEach((p) => { obj(p, ['total', 'investments', 'cash']); p.positions = []; });
  Object.values(d.posExtra || {}).forEach((x) => obj(x, ['fx', 'cost', 'qty']));
  obj(d.cashNow, ['cash', 't212', 'dep']);
  if (d.cashNow) { obj(d.cashNow.parts, ['free', 'pies', 'orders']); obj(d.cashNow.idle, ['low']); (d.cashNow.hist || []).forEach((h) => { h[1] = sc(h[1]); }); }
  (((d.ext2 || {}).pies || {}).list || []).forEach((x) => obj(x, ['invested', 'value', 'result', 'cash', 'divGained', 'goal']));
  ((d.ext2 || {}).interest || []).forEach((x) => obj(x, ['amount']));
  ((d.ext2 || {}).deposits || []).forEach((x) => { if (Array.isArray(x)) x[1] = sc(x[1]); });
  if (d.events) {
    (d.events.received || []).forEach((x) => obj(x, ['amount', 'qty', 'wht']));
    (d.events.dividends || []).forEach((x) => obj(x, ['estEur']));
  }
}

// Wat de gedeelde weergave mag zien. Een lijst van wat erin mag (geen lijst van wat eruit moet), zodat een
// nieuw veld in buildData nooit per ongeluk meegaat. Notities, andere rekeningen, voorkeuren, koersalarmen,
// sleutels, logboeken en apparaatcodes blijven dus altijd binnen je eigen Worker (idee 163).
const SHARE_KEYS = ['ok', 'generated', 'currency', 'weeks', 'positions', 'positionsDate', 'today', 'cashNow', 'orders', 'posExtra',
  'peil', 'events', 'market', 'marketNews', 'research', 'fin', 'etf', 'fx', 'hicp', 'idx', 'ext2', 'intraday', 'hours', 'days', 'newsFlash'];
// Uit ext2 mag alleen openbare marktinformatie mee; 'pies' heeft namen die je zelf hebt gekozen
const SHARE_EXT2_KEYS = ['filings', 'f13', 'econ', 'earnHist'];

function shareData(data, conf) {
  const d = {};
  SHARE_KEYS.forEach((k) => { if (data[k] !== undefined) d[k] = JSON.parse(JSON.stringify(data[k])); });
  const s = data.settings || {};
  d.settings = { targets: s.targets, targetMode: s.targetMode, watchlist: s.watchlist };
  d.features = { flags: (data.features && data.features.flags) || {}, has: (data.features && data.features.has) || {} };
  d.shared = { amounts: !!conf.amounts, since: conf.since || null, until: conf.until || null };
  if (d.ext2) { const e = {}; SHARE_EXT2_KEYS.forEach((k) => { if (d.ext2[k] !== undefined) e[k] = d.ext2[k]; }); d.ext2 = e; }
  d.ok = true;
  if (!conf.amounts) scaleMoney(d);
  return d;
}

// De kopie voor de deel-link: alleen opnieuw als het overzicht sinds de vorige kopie veranderd is (kv 'share_stamp')
// 'naam' is de bewaarde kopie: de deel-link heeft een eigen, net als de leescodes (apparaten.js)
async function shareBody(env, c, naam = 'share') {
  if (c.part) {
    const d = await kernData(env, c.part.soort === 'bedrijf'), deel = deelData(d, c.part);
    return JSON.stringify(deel ? { ok: true, generated: d.generated, deel } : { ok: false, error: 'Dit onderdeel wordt niet meer gedeeld.' });
  }
  let tags = {};
  try { tags = JSON.parse((await getKv(env, 'data_etags')) || '{}'); } catch (e) { tags = {}; }
  let body = await getBig(env, 'data_' + naam);
  if (body && tags.core && (await getKv(env, naam + '_stamp')) === tags.core) return body;
  let core = await getBig(env, 'data_core'), extra = await getBig(env, 'data_extra');
  if (!core || !extra) {
    await saveDataCache(env, await buildData(await withKeys(env)));
    core = await getBig(env, 'data_core'); extra = await getBig(env, 'data_extra');
    try { tags = JSON.parse((await getKv(env, 'data_etags')) || '{}'); } catch (e) { tags = {}; }
  }
  const data = Object.assign({}, JSON.parse((await seriesFull(env)).body), JSON.parse(extra), JSON.parse(core));
  body = JSON.stringify(shareData(data, c));
  await setBig(env, 'data_' + naam, body);
  await setKv(env, naam + '_stamp', tags.core || '');
  return body;
}

async function shareAction(env, body) {
  let c = (await shareConf(env)) || {};
  const act = body && body.action;
  if (act === 'off') { await setKv(env, 'share', JSON.stringify(c.parts ? { parts: c.parts } : null)); await setBig(env, 'data_share', ''); await auditLog(env, 'link', 'deel-link uitgezet'); return { on: false }; }
  if (act === 'on' || act === 'rotate' || !c.token) {
    if (act === 'rotate' || !c.token) c.token = b64u(crypto.getRandomValues(new Uint8Array(24)));
    c.since = c.since || isoLocal(Date.now());
    await auditLog(env, 'link', act === 'rotate' ? 'nieuwe deel-link gemaakt (de oude werkt niet meer)' : 'deel-link gemaakt');
  }
  if (body && typeof body.amounts === 'boolean') c.amounts = body.amounts;
  // Einddatum: aantal dagen (0 of leeg = zonder einddatum)
  if (body && body.days !== undefined) {
    const d = Math.floor(Number(body.days));
    c.until = d > 0 && d <= 400 ? isoLocal(Date.now() + d * 864e5) : null;
    if (c.token) await auditLog(env, 'link', c.until ? 'deel-link verloopt op ' + c.until.slice(0, 10) : 'deel-link zonder einddatum');
  }
  c.amounts = !!c.amounts;
  await setKv(env, 'share', JSON.stringify(c));
  await setKv(env, 'share_stamp', '');   // de kopie opnieuw opbouwen bij het volgende bezoek (bedragen of einddatum kunnen anders zijn)
  return { on: true, token: c.token, amounts: c.amounts, since: c.since, until: c.until || null };
}

// Is de deel-link verlopen? (idee 68)
const shareExpired = (c) => !!(c && c.until && Date.parse(String(c.until).replace(' ', 'T')) < Date.now());

export {
  deelActie, deelLijst, friendCompare, shareAction, shareBody, shareConf, shareExpired,
};
