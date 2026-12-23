// Investeringstracker – controle van de gegevens, één keer per dag: sluit de rekening (228), staat een onderdeel stil (229),
// en wijken koersen af van een tweede bron (232). De uitkomst staat in kv 'controle' en op de site in ext2.controle.
import { SYMBOL_MAP, cfLimits, cfPlan, featureFlags, getKv, isoLocal, parts, setKv, usTradingDay } from './kern.js';
import { alertOnce, alertRules, pushSubs } from './meldingen.js';
import { cashNowOf, r2 } from './meten.js';
import { ordersCached } from './orders.js';

const lees = async (env, key, leeg) => { try { return JSON.parse((await getKv(env, key)) || 'null') || leeg; } catch (e) { return leeg; } };
// Tijden staan als Amsterdamse tijd in kv; alles op dezelfde manier lezen, dan kloppen de verschillen
const tijd = (s) => { const t = String(s || ''); return Date.parse(/^\d{4}-\d\d-\d\d$/.test(t) ? t + 'T23:59:59Z' : /^\d{4}-\d\d-\d\dT/.test(t) ? t.slice(0, 19) + 'Z' : t); };

// ---------- Stille storing (idee 229) ----------
// [sleutel, naam, kv-sleutel, hoeveel dagen het mag duren, staat het aan?]. De tijd is die van de laatste keer dat er
// echt nieuwe gegevens binnenkwamen. Wat nog nooit lukte, staat hier niet: dat is geen storing maar nog niet ingesteld.
const deelLijst = (env, f) => {
  const koers = env.FMP_KEY || env.FINNHUB_KEY || env.POLYGON_KEY || env.TWELVEDATA_KEY || env.TIINGO_KEY || env.ALPHAVANTAGE_KEY;
  const nieuws = env.FINNHUB_KEY || env.POLYGON_KEY || env.MARKETAUX_KEY || env.ALPHAVANTAGE_KEY || f.gdelt;
  return [
    ['meting', 'Metingen van je posities', 'cash_now', 3, true],
    ['orders', 'Orders en stortingen', 'orders_synced', 3, true],
    ['week', 'Weekmeting', 'last_week_snapshot', 9, true],
    ['agenda', 'Agenda met kwartaalcijfers en dividend', 'events', 3, true],
    ['pies', 'Pies van Trading 212', 'pies', 5, true],
    ['dagtaken', 'Dagelijkse taken', 'dagtaken', 3, true],
    ['koersen', 'Marktkoersen', '', 6, koers],
    ['onderzoek', 'Onderzoek per aandeel', '', 5, koers],
    ['nieuws', 'Marktnieuws', 'market_news', 5, nieuws],
    ['fx', 'Wisselkoersen', 'fx', 5, f.fx],
    ['idx', 'Indexen en rentes', 'idx', 6, f.indices],
    ['hicp', 'Inflatie', 'hicp', 60, f.inflation],
    ['fondsen', 'Samenstelling van indexfondsen', 'etf_SP500', 30, f.etfAuto],
    ['politici', 'Meldingen van politici', 'congress', 7, f.congress],
    ['filings', 'Meldingen bij de SEC', 'filings', 5, env.SEC_CONTACT],
    ['f13', 'Lijsten van grote beleggers', 'f13', 16, env.SEC_CONTACT],
    ['econ', 'Economische agenda', 'econ', 5, env.FRED_KEY],
    ['kopie', 'Reservekopie', 'r2_last', 3, env.BACKUP],
  ].filter((d) => d[4]);
};
async function onderdelen(env, at = new Date(), vorig = null) {
  const L = deelLijst(env, await featureFlags(env)), was = vorig || (await lees(env, 'controle', {})).delen || {};
  const { results } = await env.DB.prepare("SELECT key, CASE WHEN value LIKE '{%' THEN COALESCE(json_extract(value, '$.updated'), json_extract(value, '$.at'), json_extract(value, '$.asOf')) ELSE value END AS t FROM kv WHERE key IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(L.map((d) => d[2]).filter(Boolean))).all();
  const t = new Map(results.map((r) => [r.key, r.t]));
  const een = async (sql) => { try { return ((await env.DB.prepare(sql).first()) || {}).t; } catch (e) { return null; } };
  const los = { koersen: () => een('SELECT MAX(day) AS t FROM ext_prices'), onderzoek: () => een("SELECT MAX(json_extract(value, '$.updated')) AS t FROM kv WHERE key >= 'rs_' AND key < 'rs`'") };
  const nu = tijd(isoLocal(at.getTime())), uit = [];
  for (const [k, naam, sleutel, dagen] of L) {
    let op = los[k] ? await los[k]() : t.get(sleutel);
    if (!isFinite(tijd(op))) op = was[k];   // bezig of leeg: de vorige keer telt
    if (isFinite(tijd(op))) uit.push({ k, naam, op, dagen, laat: nu - tijd(op) > dagen * 864e5 });
  }
  return uit;
}
async function stilMelden(env, delen, gemeld, at) {
  const uit = {}, nieuw = [], weer = [];
  delen.forEach((d) => {
    if (d.laat) { uit[d.k] = gemeld[d.k] || d.op; if (!gemeld[d.k]) nieuw.push(d); } else if (gemeld[d.k]) weer.push(d);
  });
  if ((nieuw.length || weer.length) && (await pushSubs(env)).length) {
    const dag = parts(at).day, fmt = (d) => d.naam + ' (laatst ' + String(d.op).slice(0, 10).split('-').reverse().join('-') + ')';
    if (nieuw.length) await alertOnce(env, 'stil|' + dag, { title: nieuw.length === 1 ? nieuw[0].naam + ' staat stil' : nieuw.length + ' onderdelen staan stil', body: 'Al langer dan normaal geen nieuwe gegevens: ' + nieuw.map(fmt).join(', ') + '.', url: '#status', tag: 'stil' }, at);
    if (weer.length) await alertOnce(env, 'stilweer|' + dag, { title: 'Weer bijgewerkt', body: weer.map((d) => d.naam).join(', ') + (weer.length === 1 ? ' krijgt' : ' krijgen') + ' weer nieuwe gegevens.', url: '#status', tag: 'stil' }, at);
  }
  return uit;
}

// ---------- Sluitende rekening (idee 228) ----------
// Vrij saldo plus de aankoopprijs van je posities hoort gelijk te zijn aan netto gestort, verkoopresultaat, dividend en
// rente samen. Koersen vallen daaruit weg, dus wat overblijft ("overig") hoort bijna stil te staan.
async function rekRest(env, at) {
  const cash = await cashNowOf(env), dep = await getKv(env, 'net_dep');
  // Alleen met een verse meting en orders van vandaag: anders lijkt een storting of verkoop een verschil
  if (!cash || !dep || !(tijd(isoLocal(at.getTime())) - tijd(cash.at) < 2 * 3600e3) || (await getKv(env, 'orders_synced')) !== parts(at).day) return null;
  const pos = Object.values(await lees(env, 'pos_extra', {}));
  if (pos.some((x) => x.cost == null)) return null;
  const som = (l, f) => l.reduce((s, x) => s + (Number(f(x)) || 0), 0);
  return r2(Number(cash.cash) + som(pos, (x) => x.cost) - Number(dep) - som(await ordersCached(env), (o) => o[9])
    - som((await lees(env, 'events', {})).received || [], (d) => d.amount) - som(await lees(env, 'interest_csv', []), (d) => d.amount));
}
// Een sprong telt pas als hij er de volgende controle nog is: dividend en stortingen komen soms een dag later binnen.
// st = { v: de gewone stand, wacht: een nieuwe stand die nog bevestigd moet worden, sprong: de laatste echte }
function rekVolgende(st, v, grens, dag) {
  if (!st) return { v };
  if (Math.abs(v - st.v) < grens) return { v, ...(st.sprong ? { sprong: st.sprong } : {}) };
  if (st.wacht == null || Math.abs(v - st.wacht) >= grens) return { ...st, wacht: v };
  return { v, sprong: { dag, van: st.v, naar: v } };
}
// Na een CSV-import kloppen oude orders beter en verspringt het bedrag terecht: opnieuw beginnen
async function rekOpnieuw(env) {
  const c = await lees(env, 'controle', null);
  if (c && c.rek) { delete c.rek; await setKv(env, 'controle', JSON.stringify(c)); }
}
async function rekening(env, st, at) {
  const v = await rekRest(env, at);
  if (v == null) return st;
  // De kosten van de laatste orders zitten misschien niet in de aankoopprijs; die mogen geen melding geven
  const sinds = isoLocal(at.getTime() - 4 * 864e5), kosten = (await ordersCached(env)).reduce((s, o) => (o[0] >= sinds ? s + (o[10] || 0) + (o[11] || 0) : s), 0);
  const grens = Number((await alertRules(env)).rek) || 0, dag = parts(at).day, uit = rekVolgende(st, v, grens ? grens + kosten : Infinity, dag);
  if (uit.sprong && uit.sprong.dag === dag && (await pushSubs(env)).length) {
    const d = r2(uit.sprong.naar - uit.sprong.van);
    await alertOnce(env, 'rek|' + dag, { title: 'Je rekening sluit niet', body: 'Er is ineens € ' + Math.abs(d).toFixed(2).replace('.', ',') + (d < 0 ? ' minder' : ' meer') + ' dan je stortingen, koersen, dividend en verkopen verklaren.', url: '#resultaat', tag: 'rek' }, at);
  }
  return uit;
}

// ---------- Rare sprongen (idee 232) ----------
// 1. De koers van je eigen meting bij het slot van New York tegenover de slotkoers van de marktbron.
// 2. Je eigen slotkoers op een dag dat je handelde tegenover de prijs van die order; zo valt ook een verkeerd verwerkte
//    splitsing op, die alle oude koersen verschuift.
const SPRONG_MIN = 0.03, SPRONG_ORDER = 0.08, SPRONG_DAGEN = 30;
async function sprongen(env, at) {
  const dag = usTradingDay(at.getTime()), uit = [];
  let n = 0;
  const zet = (tk, soort, d, eigen, bron) => { if (!(eigen > 0 && bron > 0)) return; n++; const p = eigen / bron - 1; if (Math.abs(p) >= (soort === 'order' ? SPRONG_ORDER : SPRONG_MIN)) uit.push([tk, soort, d, Math.round(eigen * 1e4) / 1e4, Math.round(bron * 1e4) / 1e4, Math.round(p * 1e4) / 1e4]); };
  try {
    const { results: bron } = await env.DB.prepare('SELECT symbol, price FROM ext_prices WHERE day = ?').bind(dag).all();
    if (bron.length) {
      const px = new Map(bron.map((r) => [r.symbol, r.price])), extra = await lees(env, 'pos_extra', {}), fx = (await lees(env, 'fx', {})).rates || {};
      const eur = (c) => { const l = fx[c] || []; return l.length ? l[l.length - 1][1] : null; };
      const usd = (p, cur) => (cur === 'USD' ? p : cur === 'EUR' ? p * eur('USD') : cur === 'GBP' ? p / eur('GBP') * eur('USD') : cur === 'GBX' ? p / 100 / eur('GBP') * eur('USD') : null);
      // Het laatste uur van de beurs in New York begint daar om 15:00
      const ny = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', hour12: false }).format(new Date(dag + 'T19:00:00Z'));
      const { results: eigen } = await env.DB.prepare('SELECT ticker, close_price FROM hours WHERE hour = ?').bind(Date.parse(dag + (ny === '15' ? 'T19:00:00Z' : 'T20:00:00Z'))).all();
      eigen.forEach((r) => zet(r.ticker, 'koers', dag, usd(r.close_price, (extra[r.ticker] || {}).cur), px.get(SYMBOL_MAP[r.ticker] || r.ticker)));
    }
  } catch (e) { /* nog geen marktgegevens */ }
  const sinds = isoLocal(at.getTime() - SPRONG_DAGEN * 864e5), laatste = new Map();
  (await ordersCached(env)).forEach((o) => { if (o[0] >= sinds && o[5] > 0) laatste.set(String(o[0]).slice(0, 10) + '|' + o[1], o[5]); });
  if (laatste.size) {
    const splits = (await lees(env, 'corp_actions', [])).filter((a) => a.kind === 'split' && a.ratio > 0);
    const { results } = await env.DB.prepare('SELECT day, ticker, close_price FROM days WHERE day IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...new Set([...laatste.keys()].map((k) => k.slice(0, 10)))])).all();
    results.forEach((r) => {
      const p = laatste.get(r.day + '|' + r.ticker);
      if (p) zet(r.ticker, 'order', r.day, r.close_price, splits.reduce((x, s) => (s.ticker === r.ticker && s.day > r.day ? x / s.ratio : x), p));
    });
  }
  return { dag, n, l: uit.sort((a, b) => Math.abs(b[5]) - Math.abs(a[5])).slice(0, 20) };
}

// ---------- De dagelijkse ronde ----------
// Na de eerste meting vanaf 8 uur: dan zijn de orders, het dividend en de koersen van de nacht binnen.
async function controleRonde(env, at) {
  const p = parts(at);
  if (p.hour < 8 || !env.T212_KEY) return;
  const c = await lees(env, 'controle', {});
  if (c.dag === p.day) return;
  const uit = { ...c, dag: p.day }, doe = async (naam, f) => { try { await f(); } catch (e) { console.error('controle ' + naam, e); } };
  await doe('stil', async () => {
    const delen = await onderdelen(env, at, c.delen || {});
    uit.delen = Object.fromEntries(delen.map((d) => [d.k, d.op]));
    uit.stil = delen.filter((d) => d.laat).map((d) => [d.naam, d.op]);
    uit.gemeld = await stilMelden(env, delen, c.gemeld || {}, at);
  });
  await doe('rekening', async () => { uit.rek = await rekening(env, c.rek, at); });
  await doe('sprongen', async () => { uit.sprong = await sprongen(env, at); });
  await doe('lijst', async () => {
    const L = await lees(env, 'ledger_check', null), P = await lees(env, 'r2_proef', null);
    uit.boek = L ? { at: L.at, n: L.n, fout: (L.items || []).filter((x) => x.why !== 'orders_missing').length, mist: (L.items || []).filter((x) => x.why === 'orders_missing').length } : null;
    uit.kopie = env.BACKUP ? { op: await getKv(env, 'r2_last'), proef: P ? !!P.ok : null } : null;
  });
  await setKv(env, 'controle', JSON.stringify(uit));
}
async function controleVeld(env) {
  const c = await lees(env, 'controle', {});
  delete c.gemeld; delete c.delen;   // alleen voor de Worker zelf
  return c.dag ? { controle: c } : {};
}
// Voor de statuspagina (/api/status): verse tijden per onderdeel en wie vandaag en eerder de meeste rijen schreef (271)
async function controleStatus(env) {
  const u = await lees(env, 'cf_usage', {}), hist = Object.entries(u.hist || {}).map(([d, x]) => [d, x.d1_write || 0, x.w || {}]);
  return { delen: await onderdelen(env), schrijf: { dag: u.day || null, n: u.d1_write || 0, w: u.w || {}, hist, plan: await cfPlan(env), limiet: (await cfLimits(env)).d1_write } };
}

export { controleRonde, controleStatus, controleVeld, onderdelen, rekOpnieuw, rekVolgende, sprongen };
