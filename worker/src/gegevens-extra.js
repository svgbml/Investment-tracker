// Investeringstracker – gegevens aanvullen en bewaken: gaten vullen, meetdagen verbeteren, de CSV van Trading 212,
// het jaararchief en de herstelproef.
import { BACKUP_TABLES, r2Info } from './beheer.js';
import { buildData, invalidateSeries } from './gegevens.js';
import {
  HOUR_MS, SYMBOL_MAP, TOTAL, dayOf, fetch, getBig, getKv, isoLocal, parts, setBig, setKv, shiftDay, weekdayOf } from './kern.js';
import { alertOnce, pushSubs } from './meldingen.js';
import { batchChunks, r2 } from './meten.js';
import { ensureOrdersTable } from './orders.js';
import { auditLog, saveDataCache } from './toegang.js';

// Versie van de Worker (idee 199). Verhoog dit getal samen met DD_WORKER in docs/js/51-delen-data.js als de site iets
// nieuws van de Worker nodig heeft; de site meldt dan dat een oudere Worker achterloopt. Een test bewaakt dat ze gelijk zijn.
const WORKER_VERSIE = 2;

const leesKv = async (env, key, leeg) => { try { return JSON.parse((await getKv(env, key)) || 'null') || leeg; } catch (e) { return leeg; } };

// Velden voor de site (data.ext2): de versie en welke dagen berekend of verbeterd zijn
async function gegevensVelden(env) {
  const log = await leesKv(env, 'dag_log', []);
  const dagen = [...new Set(log.filter((x) => !x.terug && x.soort !== 'uitgesloten').flatMap((x) => x.dagen))].sort();
  return { workerV: WORKER_VERSIE, dagen: { ver: (await getKv(env, 'dag_ver')) || '', berekend: dagen } };
}

// =====================================================================
// ---------- Meetdagen: gaten vullen, verbeteren en uitsluiten (ideeën 192 en 193) ----------
// Elke wijziging bewaart eerst de oude regels (kv 'dagwijz_<id>') en komt in het logboek (kv 'dag_log'), zodat hij terug
// te draaien is. Berekende dagen zijn te herkennen aan n = 0 in de tabel days.
const GAT_DAGEN = 380, GAT_MAX = 20, LOG_MAX = 200;
const DAG_RE = /^\d{4}-\d{2}-\d{2}$/;

// Eén ontbrekende dag uitrekenen. a en b: de dagregels (Map per ticker) van de meetdag ervoor en erna; orders tussen die
// dagen als [dag, ticker, aantal (verkoop negatief)]; koers(ticker, dag) = slotkoers van buiten, of null.
// De koers loopt mee met de slotkoersen (als verhouding, dus munt en eenheid maken niet uit); het aantal volgt de orders.
function rekenDag(dag, dagA, a, dagB, b, orders, koers) {
  const t = (x) => Date.parse(x + 'T00:00:00Z');
  const tijd = (t(dag) - t(dagA)) / (t(dagB) - t(dagA));
  const rows = [];
  let totaal = 0, echt = 0;
  for (const tk of new Set([...a.keys(), ...b.keys()])) {
    if (tk === TOTAL) continue;
    const A = a.get(tk), B = b.get(tk);
    const mijn = orders.filter((o) => o[1] === tk);
    const som = (l) => l.reduce((s, o) => s + o[2], 0);
    const alles = som(mijn);
    // Welk deel van de verandering in aantal was op deze dag al gebeurd
    const deel = Math.abs(alles) > 1e-9 ? som(mijn.filter((o) => o[0] <= dag)) / alles : !A || !B ? 0 : tijd;
    const pa = A && A.close_price > 0 ? A.close_price : null, pb = B && B.close_price > 0 ? B.close_price : null;
    const e = koers(tk, dag), ea = koers(tk, dagA), eb = koers(tk, dagB);
    let p = null, slot = true;
    if (pa && e && ea) p = pa * e / ea; else if (pb && e && eb) p = pb * e / eb;
    else { slot = false; p = pa && pb ? pa + (pb - pa) * tijd : pa || pb; }
    // Stuks maal wisselkoers: waarde gedeeld door koers
    const ua = A && pa ? A.close / pa : 0, ub = B && pb ? B.close / pb : 0;
    let v = p ? (ua + (ub - ua) * deel) * p : null;
    if (v == null || (A && !pa) || (B && !pb)) { slot = false; v = (A ? A.close : 0) + ((B ? B.close : 0) - (A ? A.close : 0)) * deel; p = null; }
    v = r2(v);
    if (!(v > 0)) continue;
    rows.push({ ticker: tk, name: (B || A).name, v, p });
    totaal += v;
    if (slot) echt += v;
  }
  return { dag, totaal: r2(totaal), deel: totaal > 0 ? Math.round(echt / totaal * 1000) / 1000 : 0, n: rows.length, rows };
}

async function zoekGaten(env) {
  const { results: tot } = await env.DB.prepare('SELECT day FROM days WHERE ticker = ? AND day >= ? ORDER BY day').bind(TOTAL, dayOf(Date.now() - GAT_DAGEN * 864e5)).all();
  const heb = tot.map((r) => r.day), set = new Set(heb);
  if (heb.length < 2) return { gaten: [], meer: 0 };
  const mist = [];
  for (let d = shiftDay(heb[0], 1); d < heb[heb.length - 1]; d = shiftDay(d, 1)) if (weekdayOf(d) <= 5 && !set.has(d)) mist.push(d);
  const nu = mist.slice(-GAT_MAX);
  if (!nu.length) return { gaten: [], meer: 0 };
  const voor = (d) => heb.filter((x) => x < d).pop(), na = (d) => heb.find((x) => x > d);
  const buren = [...new Set(nu.flatMap((d) => [voor(d), na(d)]))];
  const { results: rs } = await env.DB.prepare('SELECT day, ticker, name, close, close_price FROM days WHERE day IN (SELECT value FROM json_each(?))').bind(JSON.stringify(buren)).all();
  const per = new Map(buren.map((d) => [d, new Map()]));
  rs.forEach((r) => per.get(r.day).set(r.ticker, r));
  const px = new Map();
  try {
    (await env.DB.prepare('SELECT symbol, day, price FROM ext_prices WHERE day IN (SELECT value FROM json_each(?))').bind(JSON.stringify(nu.concat(buren))).all())
      .results.forEach((r) => px.set(r.symbol + '|' + r.day, r.price));
  } catch (e) { /* nog geen marktgegevens */ }
  await ensureOrdersTable(env);
  const { results: ord } = await env.DB.prepare('SELECT ts, ticker, side, qty FROM orders WHERE ts >= ?').bind(dagUren(voor(nu[0]))[1]).all();
  const orders = ord.map((o) => [dayOf(o.ts), o.ticker, (o.side === 'SELL' ? -1 : 1) * Math.abs(o.qty || 0)]);
  const gaten = nu.map((d) => {
    const A = voor(d), B = na(d);
    return rekenDag(d, A, per.get(A), B, per.get(B), orders.filter((o) => o[0] > A && o[0] <= B), (tk, dag) => px.get((SYMBOL_MAP[tk] || tk) + '|' + dag) || null);
  });
  return { gaten, meer: mist.length - nu.length };
}

// Begin en eind van een dag in Amsterdamse tijd (ms)
function dagUren(dag) {
  const begin = (d) => { let t = Date.parse(d + 'T00:00:00Z') - 3 * HOUR_MS; while (dayOf(t) < d) t += HOUR_MS; return t; };
  return [begin(dag), begin(shiftDay(dag, 1))];
}
const voegToe = (env, tabel) => {
  const c = BACKUP_TABLES[tabel], st = env.DB.prepare('INSERT OR REPLACE INTO ' + tabel + ' (' + c.join(', ') + ') VALUES (' + c.map(() => '?').join(',') + ')');
  return (r) => st.bind(...c.map((k) => (r[k] === undefined ? null : r[k])));
};
async function noteerWijziging(env, regel, oud) {
  const log = await leesKv(env, 'dag_log', []);
  if (log.length >= LOG_MAX) throw new Error('Het logboek van wijzigingen is vol (' + LOG_MAX + ').');
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  await setBig(env, 'dagwijz_' + id, JSON.stringify(oud));   // eerst de oude regels bewaren, dan pas wijzigen
  log.push(Object.assign({ id, at: isoLocal(Date.now()) }, regel));
  await setKv(env, 'dag_log', JSON.stringify(log));
}
async function naWijziging(env, msg) {
  await invalidateSeries(env);
  await setKv(env, 'dag_ver', String(Date.now()));
  await auditLog(env, 'gegevens', msg);
  await saveDataCache(env, await buildData(env));
}
const dagRegels = async (env, dag) => (await env.DB.prepare('SELECT * FROM days WHERE day = ?').bind(dag).all()).results;
const uurRegels = async (env, dag) => (await env.DB.prepare('SELECT * FROM hours WHERE hour >= ? AND hour < ?').bind(...dagUren(dag)).all()).results;

async function dagenInfo(env) {
  const z = await zoekGaten(env);
  return { gaten: z.gaten.map(({ dag, totaal, deel, n }) => ({ dag, totaal, deel, n })), meer: z.meer, log: (await leesKv(env, 'dag_log', [])).slice().reverse() };
}

async function dagActie(env, b) {
  const actie = b && b.actie;
  if (actie === 'vullen') {
    const wil = new Set(Array.isArray(b.dagen) ? b.dagen : []);
    const G = (await zoekGaten(env)).gaten.filter((g) => wil.has(g.dag) && g.deel > 0);
    if (!G.length) throw new Error('Voor deze dagen zijn geen slotkoersen bekend.');
    const ins = voegToe(env, 'days');
    const regel = (dag, ticker, name, v, p) => ins({ day: dag, ticker, name, open: v, close: v, low: v, high: v, avg: v, range: 0, range_pct: 0, n: 0, close_price: p });
    await noteerWijziging(env, { soort: 'gat', dagen: G.map((g) => g.dag) }, { days: [], hours: [] });
    await batchChunks(env, G.flatMap((g) => g.rows.map((r) => regel(g.dag, r.ticker, r.name, r.v, r.p)).concat([regel(g.dag, TOTAL, TOTAL, g.totaal, null)])));
    await naWijziging(env, G.length + ' ontbrekende meetdag(en) berekend');
    return dagenInfo(env);
  }
  if (actie === 'terug') return dagTerug(env, b.id);
  const dag = String((b && b.dag) || '');
  if (!DAG_RE.test(dag) || dag > ((await getKv(env, 'last_day')) || '')) throw new Error('Kies een afgesloten meetdag.');
  const days = await dagRegels(env, dag), hours = await uurRegels(env, dag);
  if (!days.length) throw new Error('Op ' + dag + ' is niet gemeten.');
  if (actie === 'uitsluiten') {
    await noteerWijziging(env, { soort: 'uitgesloten', dagen: [dag] }, { days, hours });
    await env.DB.batch([env.DB.prepare('DELETE FROM days WHERE day = ?').bind(dag), env.DB.prepare('DELETE FROM hours WHERE hour >= ? AND hour < ?').bind(...dagUren(dag))]);
    await naWijziging(env, 'meetdag ' + dag + ' uitgesloten');
    return dagenInfo(env);
  }
  if (actie === 'verbeteren') {
    const tk = String(b.tk || TOTAL), nieuw = r2(Number(b.waarde));
    const rij = days.find((r) => r.ticker === tk), tot = days.find((r) => r.ticker === TOTAL);
    if (!rij) throw new Error(tk + ' is op ' + dag + ' niet gemeten.');
    if (!(nieuw > 0) || nieuw > 1e9) throw new Error('Vul een bedrag boven nul in.');
    // De dag krijgt één waarde; bij een aandeel schuift het totaal met het verschil mee
    const vast = (r, v) => Object.assign({}, r, { open: v, close: v, low: v, high: v, avg: v, range: 0, range_pct: 0, n: 0, close_price: r.close_price && r.close ? r.close_price * v / r.close : null });
    const na = [vast(rij, nieuw)];
    if (tk !== TOTAL && tot) na.push(vast(tot, r2(tot.close + nieuw - rij.close)));
    const tks = na.map((r) => r.ticker);
    await noteerWijziging(env, { soort: 'verbeterd', dagen: [dag], tk, oud: rij.close, nieuw }, { days: days.filter((r) => tks.includes(r.ticker)), hours: hours.filter((r) => tks.includes(r.ticker)) });
    const ins = voegToe(env, 'days'), del = env.DB.prepare('DELETE FROM hours WHERE hour >= ? AND hour < ? AND ticker = ?');
    await env.DB.batch(na.map(ins).concat(tks.map((x) => del.bind(...dagUren(dag), x))));
    await naWijziging(env, 'meetdag ' + dag + ' verbeterd (' + tk + ')');
    return dagenInfo(env);
  }
  throw new Error('Onbekende actie.');
}

async function dagTerug(env, id) {
  const log = await leesKv(env, 'dag_log', []);
  const i = log.findIndex((x) => x.id === id), x = log[i];
  if (!x || x.terug) throw new Error('Deze wijziging is er niet (meer).');
  if (log.slice(i + 1).some((y) => !y.terug && y.dagen.some((d) => x.dagen.includes(d)))) throw new Error('Draai eerst de latere wijziging van dezelfde dag terug.');
  let oud = null;
  try { oud = JSON.parse(await getBig(env, 'dagwijz_' + id)); } catch (e) { oud = null; }
  if (!oud || !Array.isArray(oud.days)) throw new Error('De oude waarden zijn niet meer te lezen; er is niets veranderd.');
  const st = [];
  if (x.soort === 'gat') x.dagen.forEach((d) => st.push(env.DB.prepare('DELETE FROM days WHERE day = ? AND n = 0').bind(d)));
  await batchChunks(env, st.concat(oud.days.map(voegToe(env, 'days')), oud.hours.map(voegToe(env, 'hours'))));
  x.terug = isoLocal(Date.now());
  await setKv(env, 'dag_log', JSON.stringify(log));
  await naWijziging(env, 'wijziging van ' + x.dagen.join(', ') + ' teruggedraaid');
  return dagenInfo(env);
}

// =====================================================================
// ---------- CSV-export van Trading 212 aanvragen en ophalen (idee 190) ----------
// Officiële documentatie: POST /equity/history/exports (1 per 30 s) geeft een reportId; GET (1 per minuut) geeft de status
// en, als hij klaar is, een downloadLink. Alleen adressen van Trading 212 zelf of van zijn opslag bij Amazon (het
// voorbeeld in hun documentatie is trading212-reports.s3.amazonaws.com) worden opgehaald, zonder de sleutel mee te sturen.
const CSV_HOST = /^(?:[a-z0-9-]+\.)*trading212\.com$|^trading212-reports\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/;
const CSV_MAX = 12e6;
async function t212Export(env, init) {
  if (!env.T212_KEY || !env.T212_SECRET) throw new Error('De Trading 212-sleutel is nog niet ingesteld.');
  const res = await fetch((env.T212_BASE || 'https://live.trading212.com') + '/api/v0/equity/history/exports',
    Object.assign({ headers: { Authorization: 'Basic ' + btoa(env.T212_KEY + ':' + env.T212_SECRET), 'Content-Type': 'application/json' } }, init || {}));
  if (res.status === 403) throw new Error('Je Trading 212-sleutel mist het recht om je geschiedenis te exporteren (403). Maak in de app een sleutel met leesrechten voor je geschiedenis.');
  if (res.status === 429) throw new Error('Trading 212 vraagt even te wachten; probeer het over een minuut opnieuw.');
  if (!res.ok) throw new Error('Trading 212 gaf status ' + res.status + '.');
  return res.json();
}
async function csvVraag(env, b) {
  const jaar = Number(b && b.jaar), nu = new Date();
  if (jaar && (jaar < 2010 || jaar > nu.getUTCFullYear())) throw new Error('Kies een jaar.');
  const van = jaar ? new Date(Date.UTC(jaar, 0, 1)) : new Date(nu.getTime() - 365 * 864e5);
  const tot = jaar ? new Date(Math.min(Date.UTC(jaar + 1, 0, 1) - 1000, nu.getTime())) : nu;
  const iso = (d) => d.toISOString().slice(0, 19) + 'Z';
  const r = await t212Export(env, { method: 'POST', body: JSON.stringify({ dataIncluded: { includeDividends: true, includeInterest: true, includeOrders: true, includeTransactions: true }, timeFrom: iso(van), timeTo: iso(tot) }) });
  if (!r || !r.reportId) throw new Error('Trading 212 gaf geen nummer voor de export terug.');
  const job = { id: r.reportId, at: isoLocal(Date.now()), jaar: jaar || null, kijk: Date.now() };
  await setKv(env, 't212_csv', JSON.stringify(job));
  return { job };
}
async function csvStand(env) {
  const job = await leesKv(env, 't212_csv', null);
  // Hooguit één vraag per minuut aan Trading 212
  if (!job || Date.now() - job.kijk < 61e3) return { job };
  job.kijk = Date.now();
  await setKv(env, 't212_csv', JSON.stringify(job));
  const r = ((await t212Export(env)) || []).find((x) => x.reportId === job.id);
  job.status = r ? r.status : 'Queued';
  if (job.status === 'Canceled' || job.status === 'Failed') { await setKv(env, 't212_csv', 'null'); throw new Error('Trading 212 kon de export niet maken. Vraag hem opnieuw aan.'); }
  if (job.status !== 'Finished') return { job };
  await setKv(env, 't212_csv', 'null');
  let u = null;
  try { u = new URL(r.downloadLink); } catch (e) { throw new Error('Trading 212 gaf geen geldig adres voor het bestand.'); }
  if (u.protocol !== 'https:' || u.port || u.username || !CSV_HOST.test(u.hostname)) throw new Error('Het bestand staat op een onverwacht adres (' + u.hostname.slice(0, 80) + '); het is niet opgehaald. Download het in de Trading 212-app en kies het hier.');
  const res = await fetch(u.href, { redirect: 'manual' });
  if (res.status !== 200) throw new Error('Het bestand kon niet worden opgehaald (status ' + res.status + ').');
  const csv = await res.text();
  if (csv.length > CSV_MAX) throw new Error('Het bestand is te groot. Vraag één jaar tegelijk aan.');
  return { job: null, csv };
}

// =====================================================================
// ---------- Jaararchief in R2 (idee 196) ----------
// Na de jaarwisseling één bestand jaar/<jaar>.json. Bestaat het al, dan blijft het zoals het is.
const JAAR_RE = /^20\d\d$/;
async function jaarArchief(env, at) {
  if (!env.BACKUP) return null;
  const jaar = String(Number(parts(at).day.slice(0, 4)) - 1), key = 'jaar/' + jaar + '.json';
  if ((await getKv(env, 'jaar_klaar')) === jaar) return null;
  const staat = ((await env.BACKUP.list({ prefix: key })).objects || []).length;
  if (!staat) {
    const van = jaar + '-01-01', tot = jaar + '-12-31';
    const q = async (sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results;
    await ensureOrdersTable(env);
    const weken = await q('SELECT * FROM weeks WHERE date >= ? AND date <= ? ORDER BY date', van, tot);
    const orders = await q('SELECT * FROM orders WHERE ts >= ? AND ts < ? ORDER BY ts', dagUren(van)[0], dagUren(tot)[1]);
    if (weken.length || orders.length) {
      const begin = (await q('SELECT * FROM weeks WHERE date < ? ORDER BY date DESC LIMIT 1', van))[0] || weken[0] || null;
      const eind = weken[weken.length - 1] || null;
      const inJaar = (l, k) => (Array.isArray(l) ? l : []).filter((x) => String(x[k]).slice(0, 4) === jaar);
      const dividend = inJaar((await leesKv(env, 'events', {})).received, 'date'), rente = inJaar(await leesKv(env, 'interest_csv', []), 'date');
      const som = (l) => r2(l.reduce((s, x) => s + (Number(x.amount) || 0), 0));
      const inleg = begin && eind ? r2(eind.net_deposits - begin.net_deposits) : null;
      await env.BACKUP.put(key, JSON.stringify({
        format: 'investeringstracker-jaar', jaar: Number(jaar), gemaakt: isoLocal(at.getTime()),
        samenvatting: { begin: begin && begin.account_value, eind: eind && eind.account_value, inleg, resultaat: begin && eind ? r2(eind.account_value - begin.account_value - inleg) : null, dividend: som(dividend), rente: som(rente), orders: orders.length },
        weken, dagen: await q('SELECT day, open, close, low, high FROM days WHERE ticker = ? AND day >= ? AND day <= ? ORDER BY day', TOTAL, van, tot),
        posities: eind ? await q('SELECT * FROM positions WHERE date = ?', eind.date) : [], orders, dividend, rente,
      }), { httpMetadata: { contentType: 'application/json' } });
    }
  }
  await setKv(env, 'jaar_klaar', jaar);
  return jaar;
}
async function jaarLees(env, jaar) {
  if (!env.BACKUP) return { on: false, jaren: [] };
  if (!jaar) return { on: true, jaren: ((await env.BACKUP.list({ prefix: 'jaar/' })).objects || []).map((o) => o.key.slice(5, 9)).filter((x) => JAAR_RE.test(x)).sort().reverse() };
  if (!JAAR_RE.test(jaar)) throw new Error('Kies een jaar.');
  const obj = await env.BACKUP.get('jaar/' + jaar + '.json');
  if (!obj) throw new Error('Van ' + jaar + ' is geen jaararchief.');
  return { on: true, archief: JSON.parse(await obj.text()) };
}

// =====================================================================
// ---------- Herstelproef (idee 198) ----------
// Eén keer per maand de nieuwste reservekopie uit R2 helemaal lezen en nakijken of hij terug te zetten is: elke regel
// past in de tabel van nu, geen dubbele sleutels en evenveel regels als er bij het maken in de database stonden.
// Er wordt niets in de database gezet en geen tabel gelezen (LIMIT 0 toetst alleen of de kolommen bestaan).
const SLEUTELS = { weeks: 1, positions: 2, days: 2, hours: 2, orders: 1, kv: 1 };
async function kopieFouten(env, j) {
  const fouten = [], tabellen = {};
  if (!j || j.format !== 'investeringstracker-backup' || !j.data || !j.tables) return { fouten: ['het bestand heeft niet de vorm van een reservekopie'], tabellen };
  for (const [t, cols] of Object.entries(BACKUP_TABLES)) {
    const rows = Array.isArray(j.data[t]) ? j.data[t] : null;
    if (!rows) { fouten.push(t + ' ontbreekt'); continue; }
    tabellen[t] = rows.length;
    try { await env.DB.prepare('SELECT ' + cols.join(', ') + ' FROM ' + t + ' LIMIT 0').all(); } catch (e) { fouten.push(t + ' past niet meer bij de database'); }
    const sleutel = (r) => r.slice(0, SLEUTELS[t]);
    const goed = rows.filter((r) => Array.isArray(r) && r.length === cols.length && sleutel(r).every((v) => v != null && v !== ''));
    if (goed.length < rows.length) fouten.push(t + ': ' + (rows.length - goed.length) + ' onvolledige regels');
    if (new Set(goed.map((r) => JSON.stringify(sleutel(r)))).size < goed.length) fouten.push(t + ': dubbele regels');
    if (rows.length < Number(j.tables[t] || 0)) fouten.push(t + ': ' + rows.length + ' van ' + j.tables[t] + ' regels');
    if (t === 'kv') goed.forEach((r) => { if (/#\d+$|^dagwijz_/.test(r[0])) return; try { JSON.parse(r[1]); } catch (e) { fouten.push('instelling ' + r[0] + ' is onleesbaar'); } });
  }
  if (!tabellen.kv) fouten.push('er staan geen instellingen in');
  return { fouten, tabellen };
}
async function herstelProef(env, at, nu) {
  if (!env.BACKUP) return null;
  const maand = parts(at).day.slice(0, 7), vorige = await leesKv(env, 'r2_proef', null);
  if (!nu && vorige && vorige.ok && vorige.maand === maand) return vorige;
  const kopie = (await r2Info(env)).copies.sort((a, b) => b.key.slice(-15).localeCompare(a.key.slice(-15)))[0];
  if (!kopie) return null;
  let uit = { fouten: ['het bestand is onleesbaar'], tabellen: {} };
  try { uit = await kopieFouten(env, JSON.parse(await (await env.BACKUP.get(kopie.key)).text())); } catch (e) { /* blijft onleesbaar */ }
  const dag = kopie.key.slice(-15, -5);
  if (dag < shiftDay(parts(at).day, -8)) uit.fouten.push('de nieuwste kopie is van ' + dag);
  const r = { maand, at: isoLocal(at.getTime()), kopie: dag, ok: !uit.fouten.length, fouten: uit.fouten.slice(0, 8), tabellen: uit.tabellen };
  await setKv(env, 'r2_proef', JSON.stringify(r));
  if (!r.ok && (await pushSubs(env)).length) await alertOnce(env, 'herstelproef|' + maand, { title: 'Je reservekopie is niet in orde', body: 'De herstelproef vond: ' + r.fouten[0] + '.', url: '#status', tag: 'herstelproef' }, at);
  return r;
}

export {
  WORKER_VERSIE, csvStand, csvVraag, dagActie, dagenInfo, gegevensVelden, herstelProef, jaarArchief, jaarLees, rekenDag,
};
