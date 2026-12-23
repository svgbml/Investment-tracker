// Investeringstracker – orders ophalen, boekhouding nakijken, kopen en verkopen en live koersen.
import { FINNHUB_BASE, getJson, usTicker } from './bronnen.js';
import { buildData, invalidateOrders } from './gegevens.js';
import { getSettings } from './instellingen.js';
import { QUOTES, QUOTES_MS, featureFlags, fetch, getBig, getKv, isoLocal, noteExtError, parts, setBig, setKv, srcDown, srcFail } from './kern.js';
import { lastRows, numOrNull } from './markt.js';
import { batchChunks, checkDeposits, num, r2, shortTicker, sleep, t212 } from './meten.js';
import { ordersTrack, stopGuard, stopState } from './nieuws-extra.js';
import { saveDataCache } from './toegang.js';

// ---------- Orders: aan- en verkopen, gerealiseerd resultaat en kosten ----------
async function ensureOrdersTable(env) {
  if ((await getKv(env, 'orders_schema')) === '1') return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, ts INTEGER, ticker TEXT, name TEXT, side TEXT, qty REAL, price REAL, currency TEXT, fx_rate REAL, net REAL, realised REAL, fee_fx REAL, fee_other REAL, kind TEXT)').run();
  await setKv(env, 'orders_schema', '1');
}

// Eerste keer de hele geschiedenis (max. 30 pagina's van 50), daarna dagelijks de nieuwste 2 pagina's
async function syncOrders(env) {
  await ensureOrdersTable(env);
  const full = (await getKv(env, 'orders_full')) !== '1';
  const cap = full ? 30 : 2;
  let path = '/api/v0/equity/history/orders?limit=50', pages = 0;
  const items = [];
  while (path && pages < cap) {
    if (pages) await sleep(3100); // 20 verzoeken per minuut
    const res = await t212(env, path);
    (res.items || []).forEach((x) => items.push(x));
    path = res.nextPagePath || null;
    pages++;
  }
  const st = env.DB.prepare('INSERT OR REPLACE INTO orders (id, ts, ticker, name, side, qty, price, currency, fx_rate, net, realised, fee_fx, fee_other, kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const stmts = [];
  for (const it of items) {
    const f = it.fill, o = it.order;
    if (!f || !o || !num(f.quantity)) continue;
    const ts = Date.parse(f.filledAt || o.createdAt);
    if (!isFinite(ts)) continue;
    const wi = f.walletImpact || {};
    let feeFx = 0, feeOther = 0;
    (wi.taxes || []).forEach((t) => { const q = Math.abs(num(t.quantity)); if (t.name === 'CURRENCY_CONVERSION_FEE') feeFx += q; else feeOther += q; });
    const tick = o.ticker || (o.instrument && o.instrument.ticker) || '';
    stmts.push(st.bind(String(f.id || o.id), ts, shortTicker(tick), (o.instrument && o.instrument.name) || null, o.side || null,
      Math.abs(num(f.quantity)), numOrNull(f.price), (o.instrument && o.instrument.currency) || o.currency || null, numOrNull(wi.fxRate),
      r2(Math.abs(num(wi.netValue))), numOrNull(wi.realisedProfitLoss), r2(feeFx), r2(feeOther), f.type || null));
  }
  await batchChunks(env, stmts);
  if (stmts.length) await invalidateOrders(env);
  if (full) await setKv(env, 'orders_full', '1');
  // Ook een storting van buiten de handelsuren
  try { await checkDeposits(env); } catch (e) { console.error('stortingen', e); }
  await setKv(env, 'orders_synced', parts(new Date()).day);
  let ledger = '';
  try { ledger = await ledgerCheck(env, false); } catch (e) { console.error('boekhouding', e); }
  await saveDataCache(env, await buildData(env));
  return `Orders: ${stmts.length} uitvoeringen bijgewerkt (${pages} pagina's).` + (ledger ? ' ' + ledger : '');
}

// Alle orders als rijen [tijd, ticker, naam, kant, aantal, koers, munt, wisselkoers, netto, gerealiseerd, kosten fx,
// overige kosten, soort]. De orders veranderen hooguit eens per dag (syncOrders) of bij een import; tot dan uit de cache.
async function ordersCached(env) {
  const ver = (await getKv(env, 'orders_ver')) || '';
  let c = null;
  try { c = JSON.parse((await getBig(env, 'orders_cache')) || 'null'); } catch (e) { c = null; }
  if (c && c.ver === ver && Array.isArray(c.rows)) return c.rows;
  const { results } = await env.DB.prepare('SELECT ts, ticker, name, side, qty, price, currency, fx_rate, net, realised, fee_fx, fee_other, kind FROM orders ORDER BY ts').all();
  const rows = results.map((r) => [isoLocal(r.ts), r.ticker, r.name, r.side, r.qty, r.price, r.currency, r.fx_rate, r.net, r.realised, r.fee_fx, r.fee_other, r.kind]);
  try { await setBig(env, 'orders_cache', JSON.stringify({ ver, rows })); } catch (e) { console.error('orderscache', e); }
  return rows;
}

// ---------- Boekhouding nakijken (idee 47) ----------
// Eén keer per week, na het ophalen van de orders: de aantallen per aandeel opnieuw optellen uit alle orders (ook uit
// de CSV-import) en vergelijken met de laatste meting. Splitsingen en nieuwe tickers uit corp_actions tellen mee.
// Ontbreken de orders van vóór de koppeling (de eerste order is later dan de aankoopdatum van de positie), dan zegt
// de controle dat in plaats van een verschil te melden. Het resultaat staat in kv 'ledger_check'.
const LEDGER_TOL = 0.0005, LEDGER_DAYS = 7;
async function ledgerCheck(env, force) {
  let prev = null;
  try { prev = JSON.parse((await getKv(env, 'ledger_check')) || 'null'); } catch (e) { prev = null; }
  if (!force && prev && prev.at && Date.now() - Date.parse(prev.at) < LEDGER_DAYS * 864e5 - 3600e3) return '';
  const held = await lastRows(env);
  if (!held || !held.length) return '';
  const rows = await ordersCached(env);
  let log = [], extra = {};
  try { log = JSON.parse((await getKv(env, 'corp_actions')) || '[]'); } catch (e) { log = []; }
  try { extra = JSON.parse((await getKv(env, 'pos_extra')) || '{}'); } catch (e) { extra = {}; }
  const csv = await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE id >= 'csv:' AND id < 'csv;'").first().catch(() => null);
  // Nieuwe tickers volgen (een naamswijziging kan op een eerdere volgen)
  const ren = new Map(log.filter((a) => a.kind === 'naam' && a.from && a.to).map((a) => [a.from, a.to]));
  const now = (tk) => { let t = tk; for (let i = 0; i < 5 && ren.has(t); i++) t = ren.get(t); return t; };
  const splits = log.filter((a) => a.kind === 'split' && a.ticker && a.ratio > 0);
  const sum = new Map(), first = new Map();
  rows.forEach((o) => {
    const kind = o[12];
    if (kind && kind !== 'TRADE') return;
    const tk = now(o[1]), day = String(o[0]).slice(0, 10);
    let q = Number(o[4]) || 0;
    splits.forEach((sp) => { if (sp.ticker === tk && sp.day > day) q *= sp.ratio; });
    sum.set(tk, (sum.get(tk) || 0) + (o[3] === 'SELL' ? -q : q));
    if (!first.has(tk) || day < first.get(tk)) first.set(tk, day);
  });
  const items = [];
  held.forEach((h) => {
    const want = Number(h.qty) || 0, got = sum.get(h.ticker) || 0, diff = want - got;
    if (Math.abs(diff) <= Math.max(LEDGER_TOL, want * 1e-5)) return;
    const since = extra[h.ticker] && extra[h.ticker].since ? String(extra[h.ticker].since).slice(0, 10) : null;
    const missing = !first.has(h.ticker) || (since && first.get(h.ticker) > since);
    items.push({ tk: h.ticker, held: want, orders: Math.round(got * 1e6) / 1e6, diff: Math.round(diff * 1e6) / 1e6, why: missing ? 'orders_missing' : 'diff' });
  });
  // Volgens de orders nog in bezit, maar niet in de laatste meting
  const heldSet = new Set(held.map((h) => h.ticker));
  sum.forEach((q, tk) => { if (!heldSet.has(tk) && q > LEDGER_TOL) items.push({ tk, held: 0, orders: Math.round(q * 1e6) / 1e6, diff: -Math.round(q * 1e6) / 1e6, why: 'not_held' }); });
  const res = { at: new Date().toISOString(), n: held.length, ok: held.length - items.filter((x) => x.why !== 'not_held').length, csv: !!(csv && csv.n), orders: rows.length, items: items.slice(0, 40) };
  await setKv(env, 'ledger_check', JSON.stringify(res));
  return 'Boekhouding nagekeken: ' + res.ok + ' van ' + res.n + ' posities kloppen met de orders.';
}

// =====================================================================
// ---------- Kopen en verkopen (optioneel, staat standaard uit) ----------
// Alleen met de schakelaar "trading" en een Trading 212-sleutel met het recht om orders te plaatsen.
// Elke order: binnen je grens per order en per dag, met een eigen id tegen dubbel versturen, en in het logboek.
const TRADE_DEFAULTS = { perOrder: 500, perDay: 1000 };
const T212_TICKER = /^[A-Za-z0-9.\-]{1,20}(_[A-Z]{2,3})?_EQ$/;
function tradeLimits(s) {
  const t = (s && s.tradeLimits) || {};
  return { perOrder: isFinite(Number(t.perOrder)) && Number(t.perOrder) > 0 ? Number(t.perOrder) : TRADE_DEFAULTS.perOrder,
    perDay: isFinite(Number(t.perDay)) && Number(t.perDay) > 0 ? Number(t.perDay) : TRADE_DEFAULTS.perDay };
}
// Versturen naar Trading 212 zonder automatisch opnieuw proberen (een tweede poging kan een dubbele order geven)
async function t212Send(env, method, path, body) {
  const url = (env.T212_BASE || 'https://live.trading212.com') + path;
  const res = await fetch(url, { method, headers: { Authorization: 'Basic ' + btoa(env.T212_KEY + ':' + env.T212_SECRET), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  // Het antwoord komt in het logboek en in meldingen: je sleutels horen daar nooit in te staan
  const txt = [btoa(env.T212_KEY + ':' + env.T212_SECRET), env.T212_KEY, env.T212_SECRET].reduce((t, k) => (k ? t.split(k).join('***') : t), await res.text().catch(() => ''));
  let j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) { j = null; }
  return { ok: res.ok, status: res.status, body: j, text: txt.slice(0, 600) };
}
// Redenen die Trading 212 bij een geweigerde order geeft, met wat je eraan kunt doen. De handleiding van de API noemt bij
// 400 alleen "Failed validation"; deze namen komen uit een eerdere versie van die handleiding en uit antwoorden die
// gebruikers en medewerkers op het forum van Trading 212 plaatsten (gecontroleerd op 3 december 2026).
const T212_REDEN = [
  [/precision/i, 'Dit instrument staat zoveel decimalen in het aantal niet toe; kies een rond aantal of een kleiner aantal decimalen.'],
  [/insufficient.?free|insufficient.?funds|not enough/i, 'Er staat niet genoeg vrij saldo op je rekening. Geld in een pie telt niet mee. Kies een kleiner bedrag of stort eerst geld.'],
  [/not-available-in-real-money/i, 'Trading 212 staat deze soort order via de API niet toe op een echte rekening. Kies een marktorder, of plaats hem in de app van Trading 212.'],
  [/SellingEquityNotOwned|MaxEquitySellQuantity/i, 'Je verkoopt meer dan er vrij is. Stuks in een pie of in een openstaande verkooporder tellen niet mee.'],
  [/must have opened position/i, 'Na deze verkoop blijft er te weinig over. Verkoop alles, of verkoop minder.'],
  [/MinQuantity|MinValue/i, 'De order is te klein voor dit aandeel. Kies een groter aantal.'],
  [/MaxQuantity/i, 'De order is te groot voor dit aandeel. Kies een kleiner aantal.'],
  [/PriceTooFar/i, 'Je limietprijs ligt te ver van de koers van nu.'],
  [/invalid-request/i, 'Trading 212 begreep de aanvraag van de tracker niet. Dat ligt niet aan jou; plaats de order in de app van Trading 212.'],
  [/market.?closed|not.?open|trading.?hours/i, 'De beurs is nu dicht.'],
];
function t212Error(r) {
  if (r.status === 401) return 'Trading 212-sleutel ongeldig (401).';
  const weet = T212_REDEN.find(([re]) => re.test(r.text || ''));
  if (r.status === 403 && !weet) return 'Je Trading 212-sleutel mag geen orders plaatsen (403). Maak in de Trading 212-app een sleutel met het recht om orders te plaatsen en sla die op bij Koppelingen.';
  if (r.status === 429) return 'Trading 212 vraagt even te wachten (te veel verzoeken). Er is niets verstuurd; probeer het over een minuut opnieuw.';
  const B = r.body && typeof r.body === 'object' ? r.body : null;
  // Trading 212 zet de reden soms in message/code, soms in type/title/detail (bijvoorbeeld quantity-precision-mismatch)
  const parts2 = B ? [B.message, B.code, B.clarification, B.error, B.title, B.detail, B.type ? String(B.type).split('/').pop() : null, B.errors ? JSON.stringify(B.errors) : null]
    .filter((x) => x != null && x !== '').map(String) : [];
  const m = [...new Set(parts2)].join(' – ') || (r.text || '').trim();
  const kaal = (r.status ? 'Trading 212 gaf ' + r.status : 'Geen antwoord van Trading 212') + (m ? ': ' + m.slice(0, 200) : ' zonder reden');
  return weet ? weet[1] + ' (' + kaal + ')' : kaal + '.';
}
// Weigering omdat het aantal te veel decimalen heeft voor dit instrument
const precisionError = (r) => /precision/i.test(JSON.stringify(r.body || '') + ' ' + (r.text || ''));
// Aantal decimalen van een aantal stuks (hoogstens 8)
const qtyDecimals = (q) => { const t = String(Number(q.toFixed(8))); const i = t.indexOf('.'); return i < 0 ? 0 : t.length - i - 1; };
async function tradeGuard(env) {
  if (!(await featureFlags(env)).trading) throw new Error('Kopen en verkopen staat uit. Zet het aan bij Instellingen, Koppelingen.');
  if (!env.T212_KEY || !env.T212_SECRET) throw new Error('De Trading 212-sleutel is nog niet ingesteld.');
}
async function tradeLog(env, entry) {
  let log = [];
  try { log = JSON.parse((await getKv(env, 'trade_log')) || '[]'); } catch (e) { log = []; }
  log.push(entry);
  await setKv(env, 'trade_log', JSON.stringify(log.slice(-50)));
}
// Nu bij Trading 212 kijken: één positie (aantal, waarde in euro, koers) en/of het vrije saldo.
// Zonder herhaalpogingen: bij een limiet (429) volgt een duidelijke melding, de site probeert het niet in een lus opnieuw.
function livePosOf(list, tk) {
  const q = String(tk || '');
  const p = (Array.isArray(list) ? list : []).find((x) => x && x.instrument && (x.instrument.ticker === q || shortTicker(x.instrument.ticker) === q));
  if (!p) return null;
  const qty = num(p.quantity);
  // Vrij om te verkopen: wat Trading 212 opgeeft. Meldt het 0 terwijl je stuks hebt die niet in een pie zitten
  // (dat gebeurt o.a. buiten beurstijden), dan geldt het aantal buiten pies; Trading 212 weigert zelf wat niet kan.
  const pies = Math.max(0, num(p.quantityInPies));
  const free = Math.max(0, qty - pies);
  const given = typeof p.quantityAvailableForTrading === 'number' ? p.quantityAvailableForTrading : null;
  const avail = given != null && given > 0 ? given : free;
  return { ticker: p.instrument.ticker, qty, avail, pies, value: r2(num(p.walletImpact && p.walletImpact.currentValue)), price: num(p.currentPrice), cur: p.instrument.currency || null };
}
async function livePosition(env, tk) {
  const r = await t212Send(env, 'GET', '/api/v0/equity/positions');
  if (!r.ok) throw new Error(t212Error(r));
  return { found: livePosOf(r.body, tk) };
}
async function liveCheck(env, tk) {
  if (!env.T212_KEY || !env.T212_SECRET) throw new Error('De Trading 212-sleutel is nog niet ingesteld.');
  const out = { at: isoLocal(Date.now()), position: null, cash: null, errors: [] };
  if (tk) {
    if (!/^[A-Za-z0-9.\-_]{1,30}$/.test(String(tk))) throw new Error('Ongeldige ticker.');
    try { const L = await livePosition(env, tk); out.position = L.found; out.held = !!L.found; }
    catch (e) { out.errors.push('positie: ' + String(e && e.message || e).slice(0, 160)); }
  }
  const s = await t212Send(env, 'GET', '/api/v0/equity/account/summary');
  if (s.ok && s.body) out.cash = r2(num(s.body.cash && s.body.cash.availableToTrade));
  else out.errors.push('saldo: ' + t212Error(s));
  if (out.position == null && out.cash == null && out.errors.length) throw new Error(out.errors.join(' '));
  return out;
}
// Live koersen voor de site: alle posities nu bij Trading 212, niets opslaan. Een paar seconden in het geheugen,
// zodat open apparaten samen hoogstens één verzoek per QUOTES_MS doen. Bij een limiet (429) de vorige stand teruggeven.
// fast=<ticker>: ook de Finnhub-sleutel en het Amerikaanse symbool, zodat de browser zelf de trades kan volgen
// (alleen voor aandelen die in dollar op een Amerikaanse beurs noteren; anders wijken de koersen van elkaar af).
// us: ook de Finnhub-sleutel en de Amerikaanse symbolen van alle posities, zodat de site die per trade kan volgen (eens per half uur)
// ---------- Volglijst vaker bijwerken ----------
// De site vraagt zolang Bedrijven open is en de Amerikaanse beurs open is elke minuut de koers van hooguit WQ_MAX
// volgaandelen (rondgaand door de lijst). Finnhub /quote, alleen in het geheugen van deze Worker en een minuut
// bewaard: geen rij in D1 en hoogstens WQ_MAX Finnhub-verzoeken per aanroep. Alleen symbolen op je volglijst.
const WQ = new Map();
const WQ_MS = 60e3, WQ_MAX = 15;
async function watchQuotes(env, symsIn) {
  if (!env.FINNHUB_KEY) return { quotes: {}, why: 'Met een gratis Finnhub-sleutel komt de koers van je volglijst elke minuut binnen.' };
  const s = await getSettings(env);
  const wl = new Set((Array.isArray(s.watchlist) ? s.watchlist : []).map((x) => String(x).toUpperCase()));
  const syms = [...new Set(String(symsIn || '').split(',').map((x) => x.trim().toUpperCase()))]
    .filter((x) => /^[A-Z0-9.\-]{1,12}$/.test(x) && wl.has(x)).slice(0, WQ_MAX);
  const now = Date.now(), quotes = {};
  let limited = await srcDown(env, 'finnhub');
  for (const sym of syms) {
    let q = WQ.get(sym);
    if ((!q || now - q.t >= WQ_MS) && !limited) {
      const r = await getJson(FINNHUB_BASE + '/quote?symbol=' + encodeURIComponent(sym) + '&token=' + encodeURIComponent(env.FINNHUB_KEY));
      if (r.status === 429) { limited = true; await srcFail(env, 'finnhub', 'Finnhub-limiet (volglijst)', true); }
      else if (r.ok && r.body) {
        // c = koers, dp = verandering vandaag in procenten, t = tijd van de koers (seconden); 0 = Finnhub kent het symbool niet
        q = { t: now, c: numOrNull(r.body.c), dp: numOrNull(r.body.dp), at: numOrNull(r.body.t) ? r.body.t * 1000 : null };
        WQ.set(sym, q);
      }
    }
    if (q) quotes[sym] = q;
  }
  return { quotes, limited };
}

async function liveQuotes(env, fast, us) {
  if (!env.T212_KEY || !env.T212_SECRET) throw new Error('De Trading 212-sleutel is nog niet ingesteld.');
  if (fast != null && !/^[A-Za-z0-9.\-]{1,20}$/.test(String(fast))) throw new Error('Ongeldige ticker.');
  let stale = false;
  if (!QUOTES.out || Date.now() - QUOTES.t >= QUOTES_MS) {
    const r = await t212Send(env, 'GET', '/api/v0/equity/positions');
    if (r.ok && Array.isArray(r.body)) {
      const positions = r.body.filter((p) => p && p.instrument).map((p) => ({
        tk: shortTicker(p.instrument.ticker), t212: p.instrument.ticker, cur: p.instrument.currency || null,
        price: num(p.currentPrice), qty: num(p.quantity), value: r2(num(p.walletImpact && p.walletImpact.currentValue)),
      }));
      QUOTES.t = Date.now();
      QUOTES.out = { at: QUOTES.t, positions, total: r2(positions.reduce((a, p) => a + p.value, 0)) };
    } else if (r.status === 429 && QUOTES.out) stale = true;
    else throw new Error(r.status === 429 ? 'Trading 212 vraagt even te wachten (te veel verzoeken).' : t212Error(r));
  }
  const out = Object.assign({ stale }, QUOTES.out);
  if (fast) {
    const p = out.positions.find((x) => x.tk === fast);
    const sym = p && p.cur === 'USD' && /_US_EQ$/.test(p.t212 || '') ? await usTicker(env, p.tk) : null;
    out.fast = { sym, key: sym && env.FINNHUB_KEY ? env.FINNHUB_KEY : null, held: !!p };
    // Niet in je portefeuille maar wel op je volglijst: Trading 212 geeft daar geen koers van. Een symbool zonder
    // beursachtervoegsel (geen ".AS", ".DE" …) staat op een Amerikaanse beurs; dat kan de site via Finnhub per trade volgen.
    if (!p) {
      const watch = ((await getSettings(env)).watchlist || []).includes(String(fast).toUpperCase());
      if (watch) {
        const ws = /^[A-Z]{1,6}(-[A-Z])?$/.test(String(fast)) ? String(fast) : null;
        out.fast = { sym: ws, key: ws && env.FINNHUB_KEY ? env.FINNHUB_KEY : null, held: false, watch: true };
      }
    }
  }
  if (us && env.FINNHUB_KEY) {
    const syms = {};
    for (const p of out.positions) {
      const sym = p.cur === 'USD' && /_US_EQ$/.test(p.t212 || '') ? await usTicker(env, p.tk) : null;
      if (sym) syms[p.tk] = sym;
    }
    out.us = { key: env.FINNHUB_KEY, syms };
  }
  return out;
}
// ---------- Grens per dag ----------
// kv 'trade_day' = { day, eur }. Het bedrag wordt vóór het versturen gereserveerd, in één databaseopdracht: controleren
// en ophogen in losse stappen liet orders die tegelijk binnenkomen samen over de grens gaan. Geeft false als het niet past.
const DAY_EUR = "CASE WHEN json_valid(value) AND json_extract(value, '$.day') = ?2 THEN COALESCE(json_extract(value, '$.eur'), 0) ELSE 0 END";
async function dayReserve(env, day, eur, max) {
  if (eur > max) return false;
  const row = await env.DB.prepare("INSERT INTO kv (key, value) VALUES (?1, json_object('day', ?2, 'eur', ?3)) " +
    "ON CONFLICT (key) DO UPDATE SET value = json_object('day', ?2, 'eur', " + DAY_EUR + ' + ?3) WHERE ' + DAY_EUR + ' + ?3 <= ?4 RETURNING value')
    .bind('trade_day', day, eur, max).first();
  return !!row;
}
// Niet (helemaal) verstuurd: het gereserveerde bedrag weer vrijgeven
async function dayRelease(env, day, eur) {
  if (!(eur > 0)) return;
  await env.DB.prepare("UPDATE kv SET value = json_object('day', ?2, 'eur', MAX(0, " + DAY_EUR + " - ?3)) WHERE key = ?1 AND json_valid(value) AND json_extract(value, '$.day') = ?2")
    .bind('trade_day', day, eur).run();
}
const floor4 = (x) => Math.floor(x * 10000 + 1e-9) / 10000;

async function placeOrder(env, b) {
  await tradeGuard(env);
  await stopGuard(env);
  const L = tradeLimits(await getSettings(env));
  const side = b && b.side === 'SELL' ? 'SELL' : b && b.side === 'BUY' ? 'BUY' : null;
  if (!side) throw new Error('Kies kopen of verkopen.');
  const type = b.type === 'limit' ? 'limit' : 'market';
  let qty = Number(b.quantity);
  if (!(qty > 0) || qty > 1e6) throw new Error('Ongeldig aantal.');
  const ticker = String(b.ticker || '');
  if (!T212_TICKER.test(ticker)) throw new Error('Onbekend instrument (' + ticker.slice(0, 30) + ').');
  const clientId = String(b.clientId || '');
  if (!/^[A-Za-z0-9-]{8,40}$/.test(clientId)) throw new Error('Order-id ontbreekt; open het orderscherm opnieuw.');
  const limitPrice = Number(b.limitPrice);
  if (type === 'limit' && !(limitPrice > 0)) throw new Error('Vul een limietprijs in.');
  // Wat de positie nu is (voor verkopen en een eigen schatting van het bedrag)
  let pe = {};
  try { pe = JSON.parse((await getKv(env, 'pos_extra')) || '{}'); } catch (e) { pe = {}; }
  const short = Object.keys(pe).find((k) => pe[k] && pe[k].t212 === ticker) || null;
  let held = null;
  if (short) held = await env.DB.prepare('SELECT value, qty FROM intraday WHERE ticker = ? ORDER BY ts DESC LIMIT 1').bind(short).first().catch(() => null);
  // Verkopen: eerst bij Trading 212 kijken wat je nu echt hebt en wat het waard is (de meting kan tien minuten oud zijn).
  // Lukt dat niet, dan geldt de laatste meting.
  let basis = 'meting';
  if (side === 'SELL') {
    try {
      const L = await livePosition(env, ticker);
      if (L.found) { held = { qty: L.found.avail, value: L.found.qty > 0 ? L.found.value * L.found.avail / L.found.qty : 0 }; basis = 'live'; }
      else held = { qty: 0, value: 0 };
    } catch (e) { /* laatste meting gebruiken */ }
    if (!held || !(held.qty > 0)) throw new Error('Je hebt dit aandeel niet (of het zit in een pie); verkopen kan niet.');
    const fraction = Number(b.fraction), valueEur = Number(b.valueEur);
    if (b.fraction != null) {
      // Deel van je positie: hetzelfde deel van wat je nu echt hebt
      if (!(fraction > 0 && fraction <= 1)) throw new Error('Ongeldig deel van je positie.');
      qty = fraction >= 0.99995 ? held.qty : floor4(fraction * held.qty);
    } else if (b.valueEur != null && type === 'market') {
      // Vast bedrag: zoveel stuks als dat bedrag nu waard is, nooit meer dan je hebt
      if (!(valueEur > 0)) throw new Error('Ongeldig bedrag.');
      const per = held.value / held.qty;
      if (!(per > 0)) throw new Error('De koers is nu onbekend; probeer het zo opnieuw.');
      qty = Math.min(held.qty, floor4(valueEur / per));
    }
    if (!(qty > 0)) throw new Error('Het aantal komt uit op 0; maak de order groter.');
    if (qty > held.qty * 1.000001) throw new Error('Je hebt maar ' + held.qty + ' stuks.');
  }
  const est = Number(b.estEur);
  const serverEst = held && held.qty > 0 ? held.value / held.qty * qty : null;
  let eur = side === 'SELL' && (b.fraction != null || b.valueEur != null) && serverEst > 0 ? serverEst : Math.max(isFinite(est) && est > 0 ? est : 0, serverEst || 0);
  if (!(eur > 0)) throw new Error('Het geschatte bedrag ontbreekt.');
  if (eur > L.perOrder) throw new Error('Deze order (± €' + eur.toFixed(2) + ') is groter dan je grens per order (€' + L.perOrder + '). Pas de grens aan bij Koppelingen als dat de bedoeling is.');
  const day = parts(new Date()).day;
  // Dezelfde order nooit twee keer: het id wordt bewaard vóór het versturen
  let ids = {};
  try { ids = JSON.parse((await getKv(env, 'trade_ids')) || '{}'); } catch (e) { ids = {}; }
  if (ids[clientId]) throw new Error('Deze order is al verstuurd.');
  if (!(await dayReserve(env, day, eur, L.perDay))) {
    let td = {};
    try { td = JSON.parse((await getKv(env, 'trade_day')) || '{}'); } catch (e) { td = {}; }
    const used = td.day === day ? Number(td.eur) || 0 : 0;
    throw new Error('Hiermee kom je boven je grens per dag (€' + L.perDay + '; vandaag al ± €' + used.toFixed(2) + ').');
  }
  const reserved = eur;
  ids[clientId] = Date.now();
  Object.keys(ids).forEach((k) => { if (ids[k] < Date.now() - 3 * 864e5) delete ids[k]; });
  await setKv(env, 'trade_ids', JSON.stringify(ids));
  // De noodrem telt tot op het laatste moment: vlak voor elke poging opnieuw kijken
  // Valt de verbinding weg, dan komt ook dat in het logboek (status 0)
  const send = (q) => stopGuard(env).catch(async (e) => { await dayRelease(env, day, reserved); throw e; }).then(() => t212Send(env, 'POST', '/api/v0/equity/orders/' + type, type === 'limit'
    ? { ticker, quantity: side === 'SELL' ? -q : q, limitPrice, timeValidity: b.validity === 'GTC' ? 'GOOD_TILL_CANCEL' : 'DAY' }
    : { ticker, quantity: side === 'SELL' ? -q : q }).catch((e) => ({ ok: false, status: 0, body: null, text: String(e && e.message || e).slice(0, 200) })));
  let r = await send(qty);
  // Te veel decimalen voor dit instrument: Trading 212 weigert de order (400) en plaatst dan niets.
  // Dan opnieuw met telkens één decimaal minder (tot één decimaal), nooit naar boven afgerond.
  const asked = qty;
  for (let dec = Math.min(qtyDecimals(qty), 5) - 1, tries = 0; !r.ok && r.status === 400 && precisionError(r) && dec >= 1 && tries < 4; dec--) {
    const q2 = Math.floor(qty * 10 ** dec + 1e-9) / 10 ** dec;
    if (!(q2 > 0) || q2 >= qty) continue;
    qty = q2; tries++;
    r = await send(qty);
  }
  if (qty !== asked) eur = eur * qty / asked;
  // Geen antwoord, een time-out of een storing: dan is niet zeker of de order is aangekomen
  const onzeker = r.status === 0 || r.status === 408 || r.status >= 500;
  // Alleen wat zeker niet is verstuurd komt weer vrij; bij een onzekere afloop blijft het bedrag meetellen
  if (!onzeker) await dayRelease(env, day, r.ok ? reserved - eur : reserved);
  const fout = r.ok ? null : t212Error(r) + (onzeker ? ' Kijk in de app van Trading 212 of de order er toch staat, voordat je het opnieuw probeert. Het bedrag telt mee voor je grens per dag.' : '');
  const entry = { t: isoLocal(Date.now()), clientId, ticker, side, type, qty, limitPrice: type === 'limit' ? limitPrice : null, estEur: Math.round(eur * 100) / 100,
    ok: r.ok, id: r.body && r.body.id != null ? r.body.id : null, status: r.body && r.body.status ? r.body.status : null, error: fout, raw: r.ok ? undefined : r.status + ' ' + r.text.slice(0, 590) };
  await tradeLog(env, entry);
  if (!r.ok) throw new Error(fout);
  await ordersTrack(env, Object.assign({ ticker, quantity: side === 'SELL' ? -qty : qty }, r.body)).catch((e) => console.error('open orders', e));
  return { order: r.body, entry, qty, basis, rounded: qty !== asked };
}
async function openOrders(env) {
  await tradeGuard(env);
  const r = await t212Send(env, 'GET', '/api/v0/equity/orders');
  if (!r.ok) throw new Error(t212Error(r));
  let log = [];
  try { log = JSON.parse((await getKv(env, 'trade_log')) || '[]'); } catch (e) { log = []; }
  const L = tradeLimits(await getSettings(env));
  let td = {};
  try { td = JSON.parse((await getKv(env, 'trade_day')) || '{}'); } catch (e) { td = {}; }
  const open = (Array.isArray(r.body) ? r.body : []).map((o) => ({ id: o.id, ticker: o.ticker, type: o.type, status: o.status, quantity: o.quantity, filled: o.filledQuantity, limitPrice: o.limitPrice, stopPrice: o.stopPrice, created: o.creationTime }));
  return { open, log: log.slice(-20).reverse(), limits: L, today: td.day === parts(new Date()).day ? Number(td.eur) || 0 : 0, stop: await stopState(env) };
}
async function cancelOrder(env, id) {
  await tradeGuard(env);
  if (!/^\d{1,20}$/.test(String(id))) throw new Error('Ongeldig order-id.');
  const r = await t212Send(env, 'DELETE', '/api/v0/equity/orders/' + id);
  await tradeLog(env, { t: isoLocal(Date.now()), cancel: String(id), ok: r.ok, error: r.ok ? null : t212Error(r) });
  if (!r.ok) throw new Error(t212Error(r));
  await ordersTrack(env, null, id);   // zelf geannuleerd: geen melding nodig
  return { cancelled: String(id) };
}
// Lijst van verhandelbare instrumenten (één keer per week), om een Trading 212-ticker bij een symbool te vinden en om
// bedrijven te zoeken voor de volglijst. Alleen lezen, dus ook zonder de handelsfunctie; alleen de Trading 212-sleutel is nodig.
async function fetchInstruments(env) {
  if (!env.T212_KEY || !env.T212_SECRET) return 0;
  let list;
  try { list = await t212(env, '/api/v0/equity/metadata/instruments'); } catch (e) { await noteExtError(env, 'trading', String(e && e.message || e).slice(0, 120)); return 1; }
  const rows = (Array.isArray(list) ? list : []).filter((x) => x && x.ticker && /STOCK|ETF/i.test(x.type || 'STOCK'))
    .map((x) => [x.ticker, String(x.shortName || '').toUpperCase(), String(x.name || '').slice(0, 60), x.currencyCode || '', /ETF/i.test(x.type || '') ? 'ETF' : 'STOCK']);
  if (!rows.length) return 1;   // lege lijst: de vorige houden
  const day = parts(new Date()).day;
  // Meer dan 10.000 instrumenten: in stukken bewaren (max 2 MB per rij), met een kleine regel om de datum te lezen
  await setBig(env, 'instruments', JSON.stringify({ updated: day, rows }));
  const comp = t212Companies(rows);
  await setBig(env, 'companies_t212', JSON.stringify(comp));
  await setKv(env, 'instruments_meta', JSON.stringify({ updated: day, n: rows.length, companies: comp.length }));
  return 1;
}
// Trading 212-ticker naar het symbool dat FMP en Finnhub gebruiken. Amerikaanse aandelen ("AAPL_US_EQ") zijn zeker;
// van de Europese alleen de beurzen waarvan de letter achter de ticker vaststaat: l Londen, d Xetra, a Amsterdam, p Parijs.
// De rest laten we weg in plaats van te gokken; die vind je via de vaste lijst of Finnhub.
const T212_EXCH = { l: ['.L', 'Londen'], d: ['.DE', 'Xetra'], a: ['.AS', 'Amsterdam'], p: ['.PA', 'Parijs'] };
function t212Symbol(ticker) {
  const m = /^([A-Z0-9.]+?)([a-z]?)_(US_)?EQ$/.exec(String(ticker || ''));
  if (!m) return null;
  let sym = null, ex = '';
  if (m[3] && !m[2]) { sym = m[1]; ex = 'VS'; }
  else if (!m[3] && T212_EXCH[m[2]]) { sym = m[1] + T212_EXCH[m[2]][0]; ex = T212_EXCH[m[2]][1]; }
  return sym && /^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(sym) ? { sym, ex } : null;
}
function t212Companies(rows) {
  const seen = new Set(), out = [];
  rows.forEach((r) => {
    if (r[4] !== 'STOCK') return;
    const t = t212Symbol(r[0]);
    if (!t || seen.has(t.sym)) return;
    seen.add(t.sym);
    out.push([t.sym, String(r[2] || r[1] || '').slice(0, 60), t.ex]);
  });
  return out;
}
async function searchInstruments(env, q) {
  await tradeGuard(env);
  const Q = String(q || '').trim().toUpperCase().slice(0, 40);
  if (!Q) return [];
  let I = null;
  try { I = JSON.parse((await getBig(env, 'instruments')) || 'null'); } catch (e) { I = null; }
  if (!I) { await fetchInstruments(env); try { I = JSON.parse((await getBig(env, 'instruments')) || 'null'); } catch (e) { I = null; } }
  const rows = (I && I.rows) || [];
  const exact = rows.filter((r) => r[1] === Q), starts = rows.filter((r) => r[1] !== Q && r[1].startsWith(Q)), named = rows.filter((r) => !r[1].startsWith(Q) && r[2].toUpperCase().includes(Q));
  return exact.concat(starts.slice(0, 6), named.slice(0, 6)).slice(0, 12).map((r) => ({ ticker: r[0], short: r[1], name: r[2], cur: r[3], kind: r[4] }));
}

export {
  TRADE_DEFAULTS, WQ, cancelOrder, ensureOrdersTable, fetchInstruments, ledgerCheck, liveCheck, liveQuotes, openOrders,
  ordersCached, placeOrder, searchInstruments, syncOrders, t212Companies, t212Send, t212Symbol, watchQuotes,
};
