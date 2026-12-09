// Investeringstracker – apparaten: codes met alleen leesrechten, inloggen met een QR-code, de korte route en de teller
// op de deel-link. Wat een leescode mag, staat in toegang.js (LEES_MAG); daar wordt het ook afgedwongen.
import { shareBody } from './delen.js';
import { ETF_RE, HOUR_MS, SYMBOL_MAP, TOTAL, featureFlags, fetch, getBig, getKv, hourStart, isoLocal, marketHours, parts, setKv } from './kern.js';
import { figiSyms } from './bronnen.js';
import { stilTot } from './kanalen.js';
import { lastRows } from './markt.js';
import { alertRules, b64u, inQuiet, naarApparaten, pushDevices } from './meldingen.js';
import { LEES_MAG, auditLog, json, leesList, newSession, safeEqual, sha256Hex } from './toegang.js';

const netjes = (t) => String(t || '').replace(/[^A-Za-z0-9 /+.()-]/g, '').trim().slice(0, 40);
const dagen = (d) => { const n = Math.floor(Number(d)); return n > 0 && n <= 400 ? n : 0; };

// ---------- Codes met alleen leesrechten (kv 'leescodes', apart van de gewone apparaatcodes) ----------
// Apart, zodat code die een leescode niet kent hem weigert in plaats van er volle toegang in te zien.
const LEES_MAX = 10;
async function nieuweLeesCode(env, b) {
  const soort = String((b && b.soort) || '');
  if (!Object.hasOwn(LEES_MAG, soort)) throw new Error('Onbekend soort code.');
  const list = await leesList(env);
  if (list.length >= LEES_MAX) throw new Error('Er zijn al ' + LEES_MAX + ' leescodes. Trek er eerst een in.');
  const code = b64u(crypto.getRandomValues(new Uint8Array(24))), now = Date.now(), d = dagen(b.dagen);
  const o = { id: b64u(crypto.getRandomValues(new Uint8Array(6))), hash: await sha256Hex(code), soort, label: netjes(b.label) || 'Meekijker', bedragen: b.bedragen === true,
    at: isoLocal(now), seen: null, until: d ? now + d * 864e5 : null };
  await setKv(env, 'leescodes', JSON.stringify(list.concat([o])));
  await auditLog(env, 'apparaat', 'leescode gemaakt voor ' + o.label);
  return { code, id: o.id };
}
async function trekIn(env, id) {
  const list = await leesList(env), weg = list.find((x) => x.id === id);
  if (!weg) throw new Error('Deze code bestaat niet meer.');
  await setKv(env, 'leescodes', JSON.stringify(list.filter((x) => x !== weg)));
  await auditLog(env, 'apparaat', 'leescode ingetrokken: ' + weg.label);
}

// Wat een meekijker ziet: dezelfde lijst toegestane velden als de deel-link (geen notities, sleutels of instellingen)
const leesBody = (env, auth) => shareBody(env, { amounts: auth.bedragen }, auth.bedragen ? 'lees1' : 'lees0');

// ---------- Inloggen met een QR-code ----------
// Eén code tegelijk, 5 minuten geldig, één keer te gebruiken. De Worker bewaart alleen de afdruk (SHA-256).
const KOPPEL_MS = 5 * 60e3, KOPPEL_FOUT = 5;
async function koppelMaak(env, b) {
  const soort = String((b && b.soort) || '');
  if (!['vol', 'lees', 'kort'].includes(soort)) throw new Error('Onbekend soort toegang.');
  const code = b64u(crypto.getRandomValues(new Uint8Array(16))), tot = Date.now() + KOPPEL_MS;
  await setKv(env, 'koppel', JSON.stringify({ hash: await sha256Hex(code), soort, label: netjes(b.label), dagen: dagen(b.dagen), bedragen: b.bedragen === true, tot, fout: 0 }));
  await auditLog(env, 'apparaat', 'QR-code gemaakt om een apparaat te koppelen');
  return { code, tot };
}
// Openbaar adres: ruilt de code uit de QR voor een eigen code van dit apparaat
async function koppelRuil(env, body, cors) {
  const weg = () => json({ ok: false, error: 'Deze QR-code is verlopen of al gebruikt. Maak een nieuwe op je andere apparaat.' }, 410, cors);
  const raw = await getKv(env, 'koppel');
  let k = null;
  try { k = JSON.parse(raw || 'null'); } catch (e) { k = null; }
  if (!k || !k.hash) return weg();
  const wis = async () => { const r = await env.DB.prepare('DELETE FROM kv WHERE key = ? AND value = ?').bind('koppel', raw).run(); return !!(r && r.meta && r.meta.changes === 1); };
  if (!(k.tot > Date.now())) { await wis(); return weg(); }
  const code = String((body && body.code) || '').slice(0, 60);
  if (!safeEqual(k.hash, await sha256Hex(code))) {
    k.fout = (k.fout || 0) + 1;
    if (k.fout >= KOPPEL_FOUT) { await wis(); await auditLog(env, 'inloggen', 'QR-code ongeldig gemaakt na ' + KOPPEL_FOUT + ' verkeerde pogingen'); }
    // Alleen bijwerken als de code er nog staat: anders zou een poging een net gebruikte code terugzetten
    else await env.DB.prepare('UPDATE kv SET value = ? WHERE key = ? AND value = ?').bind(JSON.stringify(k), 'koppel', raw).run();
    return json({ ok: false, error: 'Deze QR-code klopt niet. Maak een nieuwe op je andere apparaat.' }, 401, cors);
  }
  // Wie de regel echt weghaalt, krijgt de toegang: twee verzoeken tegelijk geven er dus maar één
  if (!(await wis())) return weg();
  const label = k.label || netjes(body && body.label);
  if (k.soort === 'vol') { const s = await newSession(env, label, k.dagen); return json({ ok: true, soort: 'vol', token: s.token }, 200, cors); }
  const c = await nieuweLeesCode(env, { soort: k.soort, label, dagen: k.dagen, bedragen: k.bedragen });
  return json({ ok: true, soort: k.soort, token: c.code }, 200, cors);
}

// ---------- Korte route: een paar getallen voor een widget, het dashboard aan de muur of een spreadsheet ----------
// Vandaag = koersbeweging van je huidige posities sinds de laatste meting van de vorige dag (aan- en verkopen tellen niet mee)
const r2 = (v) => Math.round(v * 100) / 100, r4 = (v) => Math.round(v * 1e4) / 1e4;
const pctTekst = (v) => (v == null ? '–' : (v < 0 ? '−' : '+') + (Math.abs(v) * 100).toFixed(2).replace('.', ',') + '%');
const regels = (l) => l.map(([tk, v]) => tk + ' ' + pctTekst(v)).join('\n');
// De lijn van de afgelopen week als SVG-pad voor een Shape van het type Path in KWGT. Kustom tekent een pad in een vlak
// van 100x100 en rekt het op tot de vorm: van rand tot rand, het hoogste punt bovenin en het laagste op 80, zodat er onder
// de lijn ruimte blijft voor het vlak. dicht: hetzelfde pad tot de onderrand gesloten, voor de vulling.
function widgetPad(v, dicht) {
  if (!v || v.length < 2) return '';
  const lo = Math.min(...v), hi = Math.max(...v), f = (n) => String(Math.round(n * 10) / 10);
  const d = v.map((x, i) => (i ? 'L' : 'M') + f(i / (v.length - 1) * 100) + ' ' + f(hi > lo ? 4 + (hi - x) / (hi - lo) * 76 : 50)).join(' ');
  return dicht ? d + ' L100 100 L0 100 Z' : d;
}
// De lijn als vorm voor de app: van 0 (laagste punt) tot 100 (hoogste), vlak = 50, hoogstens 60 punten (gelijkmatig uitgedund)
function vormReeks(v, max = 60) {
  if (!v || v.length < 2) return [];
  const w = v.length > max ? Array.from({ length: max }, (_, i) => v[Math.round(i * (v.length - 1) / (max - 1))]) : v;
  const lo = Math.min(...w), hi = Math.max(...w);
  return w.map((x) => (hi > lo ? Math.round((x - lo) / (hi - lo) * 1000) / 10 : 50));
}
// Kalenderdagen van vandaag (Amsterdamse tijd, JJJJ-MM-DD) tot een dag
const dagenTot = (dag, vandaag) => Math.round((Date.parse(String(dag).slice(0, 10) + 'T00:00:00Z') - Date.parse(vandaag + 'T00:00:00Z')) / 864e5);

// Lijn van de week zonder geldstromen: per uur alleen de koersbeweging van wat je op dat moment had, aan elkaar
// geketend. Is de hoeveelheid stukken van een positie veranderd (aan- of verkoop), dan telt alleen de koersverandering
// per stuk, zoals bij vandaag. Stortingen en het vrije saldo tellen dus niet mee. Bewaard in kv 'kort_groei' en elke
// keer alleen aangevuld met de nieuwe uren (het laatste uur opnieuw, dat kan nog veranderd zijn); bij een nieuwe
// series_ver (splitsing, herstel) opnieuw vanaf zeven dagen terug. Via de index op uur, zonder TOTAL.
async function groeiWeek(env) {
  const van = Date.now() - 7 * 864e5, ver = (await getKv(env, 'series_ver')) || '';
  let g = null;
  try { g = JSON.parse((await getKv(env, 'kort_groei')) || 'null'); } catch (e) { g = null; }
  if (!g || g.ver !== ver || !g.pts || !g.pts.length || g.pts[g.pts.length - 1][0] < van) g = { ver, pts: [], basis: null, idx: 1 };
  const vanaf = g.pts.length ? g.pts.pop()[0] : van;
  const { results } = await env.DB.prepare('SELECT hour, ticker, close, close_price FROM hours WHERE hour >= ? AND ticker != ? ORDER BY hour')
    .bind(vanaf, TOTAL).all();
  const uren = new Map();
  results.forEach((r) => { if (r.close > 0) { if (!uren.has(r.hour)) uren.set(r.hour, {}); uren.get(r.hour)[r.ticker] = [r.close, r.close_price]; } });
  let vorig = g.basis, idx = g.idx;
  for (const [h, nu] of uren) {
    const basis = vorig, basisIdx = idx;
    if (vorig) {
      let teller = 0, noemer = 0;
      for (const tk of Object.keys(nu)) {
        const o = vorig[tk];
        if (!o) continue;
        const [pv, pp] = o, [cv, cp] = nu[tk];
        // Zelfde aantal stukken (waarde per koers gelijk): de waarde zelf, dus ook de wisselkoers; anders alleen de koers
        const zelfde = pp > 0 && cp > 0 && Math.abs((cv / cp) / (pv / pp) - 1) < 0.005;
        const r = zelfde || !(pp > 0 && cp > 0) ? cv / pv : cp / pp;
        teller += pv * r; noemer += pv;
      }
      if (noemer > 0) idx *= teller / noemer;
    }
    g.pts.push([h, Math.round(idx * 1e6) / 1e6]);
    g.basis = basis; g.idx = basisIdx;
    vorig = nu;
  }
  g.pts = g.pts.filter((p) => p[0] >= van);
  await setKv(env, 'kort_groei', JSON.stringify(g));
  return g.pts.map((p) => p[1]);
}

// De eerstvolgende aangekondigde uitkering uit de agenda, en alle aangekondigde uitkeringen van deze maand (ook die al geweest zijn)
async function dividenden(env) {
  let ev = null;
  try { ev = JSON.parse((await getKv(env, 'events')) || 'null'); } catch (e) { ev = null; }
  const dag = (d) => String(d.payDate || d.exDate || ''), vandaag = parts(new Date()).day;
  const lijst = ((ev && ev.dividends) || []).filter((x) => x.announced && !x.watch && dag(x)).sort((a, b) => dag(a).localeCompare(dag(b)));
  const d = lijst.find((x) => dag(x) >= vandaag);
  return {
    volgend: d ? { tk: d.ticker, dag: dag(d), eur: d.estEur > 0 ? d.estEur : null } : null,
    maand: lijst.filter((x) => dag(x).slice(0, 7) === vandaag.slice(0, 7)).slice(0, 31).map((x) => ({ tk: x.ticker, dag: dag(x).slice(0, 10), eur: x.estEur > 0 ? x.estEur : null })),
  };
}
// Resultaat per handelsdag zonder geldstromen, zoals groeiWeek maar van slot tot slot: per positie de waarde, of bij een
// veranderd aantal stukken alleen de koers. Afgesloten dagen veranderen niet meer: bewaard in kv 'kort_dagen' tot er een
// nieuwe dag of een nieuwe series_ver is. Leest via de index op dag hooguit zo'n 100 dagen, zonder TOTAL. De laatste
// 64 afgesloten dagen gaan mee: 13 weken voor het dagenraster, de laatste 20 voor de staven.
async function dagResultaten(env, vandaag) {
  const ver = (await getKv(env, 'series_ver')) || '';
  let c = null;
  try { c = JSON.parse((await getKv(env, 'kort_dagen')) || 'null'); } catch (e) { c = null; }
  if (c && c.ver === ver && c.tot === vandaag && c.n === 64 && Array.isArray(c.r)) return c.r;
  const van = new Date(Date.parse(vandaag + 'T00:00:00Z') - 100 * 864e5).toISOString().slice(0, 10);
  const { results } = await env.DB.prepare('SELECT day, ticker, close, close_price FROM days WHERE day >= ? AND day < ? AND ticker != ? ORDER BY day')
    .bind(van, vandaag, TOTAL).all();
  const per = new Map();
  results.forEach((r) => { if (r.close > 0) { if (!per.has(r.day)) per.set(r.day, {}); per.get(r.day)[r.ticker] = [r.close, r.close_price]; } });
  const out = [];
  let vorig = null;
  for (const [dg, nu] of per) {
    if (vorig) {
      let teller = 0, noemer = 0;
      for (const tk of Object.keys(nu)) {
        const o = vorig[tk];
        if (!o) continue;
        const [pv, pp] = o, [cv, cp] = nu[tk];
        const zelfde = pp > 0 && cp > 0 && Math.abs((cv / cp) / (pv / pp) - 1) < 0.005;
        teller += pv * (zelfde || !(pp > 0 && cp > 0) ? cv / pv : cp / pp); noemer += pv;
      }
      if (noemer > 0) out.push([dg, r4(teller / noemer - 1)]);
    }
    vorig = nu;
  }
  const r = out.slice(-64);
  await setKv(env, 'kort_dagen', JSON.stringify({ ver, tot: vandaag, n: 64, r }));
  return r;
}
// Groei over de hele geschiedenis zonder geldstromen, per handelsdag (zoals dagResultaten): voor 'jaar tot nu' en de
// afstand tot je top. Bewaard in kv 'kort_top' en elke nieuwe dag alleen aangevuld; bij een nieuwe series_ver één keer
// opnieuw vanaf het begin (via de sleutel op dag, zonder TOTAL). Geeft de stand tot en met de dag voor 'vandaag'.
async function groeiTop(env, vandaag) {
  const ver = (await getKv(env, 'series_ver')) || '';
  let g = null;
  try { g = JSON.parse((await getKv(env, 'kort_top')) || 'null'); } catch (e) { g = null; }
  if (!g || g.ver !== ver) g = { ver, tot: '', vorig: null, idx: 1, top: 1, topDag: null, jaar: null };
  if (g.tot && g.tot >= vandaag) return g;
  const { results } = await env.DB.prepare('SELECT day, ticker, close, close_price FROM days WHERE day > ? AND day < ? AND ticker != ? ORDER BY day')
    .bind(g.tot || '0000', vandaag, TOTAL).all();
  const per = new Map();
  results.forEach((r) => { if (r.close > 0) { if (!per.has(r.day)) per.set(r.day, {}); per.get(r.day)[r.ticker] = [r.close, r.close_price]; } });
  for (const [dg, nu] of per) {
    const j = Number(dg.slice(0, 4));
    if (!g.jaar || g.jaar.j !== j) g.jaar = { j, basis: g.idx };   // de stand aan het eind van het vorige jaar
    if (g.vorig) {
      let teller = 0, noemer = 0;
      for (const tk of Object.keys(nu)) {
        const o = g.vorig[tk];
        if (!o) continue;
        const [pv, pp] = o, [cv, cp] = nu[tk];
        const zelfde = pp > 0 && cp > 0 && Math.abs((cv / cp) / (pv / pp) - 1) < 0.005;
        teller += pv * (zelfde || !(pp > 0 && cp > 0) ? cv / pv : cp / pp); noemer += pv;
      }
      if (noemer > 0) g.idx *= teller / noemer;
    }
    if (!g.topDag || g.idx > g.top) { g.top = g.idx; g.topDag = dg; }
    g.vorig = nu; g.tot = dg;
  }
  if (per.size) await setKv(env, 'kort_top', JSON.stringify(g));
  return g;
}
// Jaar tot nu en afstand tot de top, met vandaag erbij
async function jaarEnTop(env, vandaag, vandaagPct) {
  const g = await groeiTop(env, vandaag);
  if (!g.topDag) return { jaar: null, top: null };
  const nu = g.idx * (1 + (vandaagPct || 0)), j = Number(vandaag.slice(0, 4));
  const basis = g.jaar && g.jaar.j === j ? g.jaar.basis : g.idx;
  const opTop = nu >= g.top;
  return { jaar: { jaar: j, pct: r4(nu / basis - 1) }, top: { pct: opTop ? 0 : r4(nu / g.top - 1), dag: opTop ? vandaag : g.topDag } };
}
// De S&P 500 sinds de laatste slotkoers van vorig jaar, tot zijn laatste slotkoers
async function spJaar(env) {
  let x = null;
  try { x = JSON.parse((await getKv(env, 'idx')) || 'null'); } catch (e) { x = null; }
  const a = ((x && x.series && x.series.SP500) || []).filter((r) => r && r[1] > 0);
  if (a.length < 2) return null;
  const [dag, nu] = a[a.length - 1], begin = String(dag).slice(0, 4) + '-01-01';
  const voor = a.filter((r) => String(r[0]) < begin).pop();
  return voor ? { pct: r4(nu / voor[1] - 1), dag: String(dag).slice(0, 10) } : null;
}
// Spreiding over sectoren en landen, naar het deel van het geheel. Sector en land komen uit de bedrijfsprofielen; een
// fonds heet 'Fondsen', zonder profiel 'Onbekend'. De profielen per ticker één keer per dag uit ext_profile (op sleutel).
async function spreiding(env, pos, waarde) {
  if (!(waarde > 0) || !pos.length) return null;
  const dag = parts(new Date()).day, tks = pos.map((p) => p.ticker).sort();
  let c = null;
  try { c = JSON.parse((await getKv(env, 'kort_profiel')) || 'null'); } catch (e) { c = null; }
  if (!c || c.dag !== dag || c.tks !== tks.join(',')) {
    const fs = await figiSyms(env), m = {}, sym = (tk) => SYMBOL_MAP[tk] || tk;
    const syms = [...new Set(pos.map((p) => sym(p.ticker)))];
    let rijen = [];
    try {
      if ((await getKv(env, 'market_schema')) === '1' && syms.length) {
        rijen = (await env.DB.prepare('SELECT symbol, data FROM ext_profile WHERE symbol IN (' + syms.map(() => '?').join(',') + ')').bind(...syms).all()).results || [];
      }
    } catch (e) { rijen = []; }
    const prof = new Map(rijen.map((r) => { try { return [r.symbol, JSON.parse(r.data)]; } catch (e) { return [r.symbol, {}]; } }));
    pos.forEach((p) => {
      const pr = prof.get(sym(p.ticker)) || {}, fonds = ETF_RE.test(p.name || '') || (fs[p.ticker] && fs[p.ticker].fund) || pr.isEtf;
      m[p.ticker] = [fonds ? 'Fondsen' : pr.sector || 'Onbekend', fonds ? 'Fondsen' : pr.country || 'Onbekend'];
    });
    c = { dag, tks: tks.join(','), m };
    await setKv(env, 'kort_profiel', JSON.stringify(c));
  }
  const groep = (i) => {
    const t = new Map();
    pos.forEach((p) => { const k = (c.m[p.ticker] || ['Onbekend', 'Onbekend'])[i]; t.set(k, (t.get(k) || 0) + p.value / waarde); });
    const l = [...t].sort((a, b) => b[1] - a[1]);
    const top = l.slice(0, 3).map(([k, v]) => [k, r4(v)]), rest = l.slice(3).reduce((a, x) => a + x[1], 0);
    return rest > 0.00005 ? top.concat([['Overig', r4(rest)]]) : top;
  };
  return { sector: groep(0), land: groep(1) };
}
// Het nieuwste bericht over een van je posities uit het nieuwsarchief (via de index op tijd), zonder samenvatting
async function laatsteNieuws(env, tickers) {
  if ((await getKv(env, 'news_schema')) !== '1' || !tickers.length) return null;
  try {
    const { results } = await env.DB.prepare('SELECT tk, t, headline, source FROM news_hist WHERE t >= ? ORDER BY t DESC LIMIT 40').bind(Date.now() - 7 * 864e5).all();
    const wel = new Set(tickers), r = (results || []).find((x) => wel.has(x.tk));
    return r ? { tk: r.tk, t: isoLocal(r.t), kop: String(r.headline).slice(0, 160), bron: r.source ? String(r.source).slice(0, 40) : null } : null;
  } catch (e) { return null; }
}
// De laatste dagbeweging van de S&P 500 (slotkoers uit FRED, die één keer per dag komt), met de dag van die slotkoers
async function spLaatst(env) {
  let x = null;
  try { x = JSON.parse((await getKv(env, 'idx')) || 'null'); } catch (e) { x = null; }
  const a = ((x && x.series && x.series.SP500) || []).filter((r) => r && r[1] > 0);
  if (a.length < 2) return null;
  const [dag, nu] = a[a.length - 1], was = a[a.length - 2][1];
  return { pct: r4(nu / was - 1), dag: String(dag).slice(0, 10) };
}
async function kortBouw(env) {
  const d = JSON.parse((await getBig(env, 'data_core')) || 'null');
  if (!d || !d.ok) return null;
  const pos = (d.positions || []).filter((p) => p.value > 0), w = (d.weeks || []).filter((x) => x.accountValue > 0);
  const waarde = pos.reduce((a, p) => a + p.value, 0), lw = w[w.length - 1];
  const at = Date.parse(d.positionsDate || '') ? new Date(d.positionsDate) : null;
  let nu = 0, was = 0;
  const los = [];
  // positionsDate is Amsterdamse tijd; alleen de datum telt: middernacht van die dag
  if (at && pos.some((p) => p.quantity > 0)) {
    const noon = new Date(String(d.positionsDate).slice(0, 10) + 'T12:00:00Z'), midnight = hourStart(noon.getTime()) - parts(noon).hour * HOUR_MS;
    const oud = new Map(((await lastRows(env, midnight)) || []).filter((r) => r.qty > 0 && r.value > 0).map((r) => [r.ticker, r.value / r.qty]));
    pos.forEach((p) => { const o = oud.get(p.ticker); if (!o || !(p.quantity > 0) || p.ticker === TOTAL) return; nu += p.value; was += o * p.quantity; los.push([p.ticker, r4(p.value / p.quantity / o - 1)]); });
  }
  const cash = d.cashNow && isFinite(d.cashNow.cash) ? d.cashNow.cash : lw ? lw.cash || 0 : 0;
  const op = los.slice().sort((a, b) => b[1] - a[1]);
  // Altijd de 3 hoogste en de 3 laagste (ook als alles stijgt of daalt); de laagste eerst. Pas bij minder dan 6 posities minder dalers.
  const stijgers = op.slice(0, 3), dalers = op.slice(3).slice(-3).reverse();
  // Voor de heatmap: de 12 grootste posities met hun deel van het geheel (geen bedragen) en vandaag
  const pctVan = new Map(los), dag = String(d.positionsDate || '').slice(0, 10) || parts(new Date()).day, dv = await dividenden(env);
  const posities = pos.filter((p) => p.ticker !== TOTAL).sort((a, b) => b.value - a.value).slice(0, 12)
    .map((p) => [p.ticker, waarde > 0 ? r4(p.value / waarde) : 0, pctVan.has(p.ticker) ? pctVan.get(p.ticker) : null]);
  const dagen = (await dagResultaten(env, dag)).concat(was > 0 ? [[dag, r4(nu / was - 1)]] : []);
  const echt = pos.filter((p) => p.ticker !== TOTAL), jt = await jaarEnTop(env, dag, was > 0 ? nu / was - 1 : 0);
  los.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  return { gemeten: d.positionsDate, waarde: r2(waarde), rekening: r2(waarde + cash), vandaag: was > 0 ? r2(nu - was) : null, vandaagPct: was > 0 ? r4(nu / was - 1) : null,
    weekPct: lw && lw.weekResultPct != null ? r4(lw.weekResultPct) : null, bewegers: los.slice(0, 6), stijgers, dalers, sp: await spLaatst(env), posities, dagen, maand: dv.maand,
    jaar: jt.jaar ? Object.assign({}, jt.jaar, { sp: await spJaar(env) }) : null, top: jt.top, spreiding: await spreiding(env, echt, waarde),
    nieuws: await laatsteNieuws(env, echt.map((p) => p.ticker)),
    koersen: regels(op.filter((x) => x[1] > 0).slice(0, 3).concat(op.filter((x) => x[1] < 0).slice(-3))) || 'Geen beweging', div: dv.volgend, lijn: w.slice(-26).map((x) => r2(x.accountValue)),
    week: await groeiWeek(env) };
}
async function kort(env, bedragen) {
  let tags = {}, c = null;
  try { tags = JSON.parse((await getKv(env, 'data_etags')) || '{}'); } catch (e) { tags = {}; }
  const tag = tags.core ? '8' + tags.core : '';   // het cijfer ophogen als er velden bijkomen
  try { c = JSON.parse((await getKv(env, 'kort_cache')) || 'null'); } catch (e) { c = null; }
  if (!c || !tag || c.tag !== tag) {
    const o = await kortBouw(env);
    if (!o) throw new Error('Er is nog geen meting.');
    c = { tag, o };
    await setKv(env, 'kort_cache', JSON.stringify(c));
  }
  const o = Object.assign({}, c.o);
  if (!bedragen) { o.waarde = o.rekening = o.vandaag = null; const a = o.lijn[0]; o.lijn = a > 0 ? o.lijn.map((v) => r2(v / a * 100)) : []; }
  const eur = (v) => '€ ' + String(Math.round(v)).replace(/\B(?=(\d{3})+$)/g, '.');
  o.tekst = (bedragen ? eur(o.waarde) + '  ' : 'Vandaag ') + pctTekst(o.vandaagPct);
  const D = o.div, M = o.maand || [];
  delete o.div;
  // Deze maand: zonder bedragen alleen tickers en dagen
  const som = M.reduce((a, x) => a + (x.eur || 0), 0);
  o.maand = { maand: parts(new Date()).day.slice(0, 7), lijst: M.map((x) => ({ tk: x.tk, dag: x.dag, eur: bedragen && x.eur ? r2(x.eur) : null })), totaal: bedragen && som > 0 ? r2(som) : null };
  o.posities = o.posities || []; o.dagen = o.dagen || [];
  // Alleen de vorm van de lijn gaat mee, nooit de bedragen; de kleur volgt vandaag (groen, rood of grijs)
  o.pad = widgetPad(o.week, false); o.vlak = widgetPad(o.week, true); o.reeks = vormReeks(o.week);
  o.kleur = o.vandaagPct > 0 ? '#FF3FC285' : o.vandaagPct < 0 ? '#FFF0735F' : '#FFB4B2A9';
  delete o.week;
  o.dividend = !D ? 'Geen dividend aangekondigd' : D.tk + ' ' + new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(D.dag)) +
    (bedragen && D.eur ? '  € ' + D.eur.toFixed(2).replace('.', ',') : '');
  // Dezelfde uitkering in losse delen, voor de app
  o.div = D ? { tk: D.tk, dag: String(D.dag).slice(0, 10), dagen: dagenTot(D.dag, parts(new Date()).day), eur: bedragen && D.eur ? r2(D.eur) : null } : null;
  return o;
}

// ---------- Stand als vaste melding (staat standaard uit, per apparaat) ----------
// Elk uur tijdens de meettijden op werkdagen één stille melding die de vorige vervangt. Dit is geen alarm: hij komt niet in
// het logboek, de wachtrij of de dagbundel. In de stille uren en als alles een dag stilstaat, blijft hij weg.
// Het bedrag gaat apart mee (versleuteld, zoals de hele melding): de service worker toont het alleen als het oog openstaat.
async function standMelding(env, at) {
  const m = parts(at).minute;
  if (!marketHours(at) || m < 10 || m >= 20) return;   // niet in de eerste ronde van het uur: die heeft al het meeste werk
  if (!(await pushDevices(env)).some((s) => s.stand) || inQuiet(await alertRules(env), at) || await stilTot(env)) return;
  const k = await kort(env, true);
  if (!k.vandaagPct) return;   // niets bewogen (feestdag) of nog geen vergelijking
  const body = k.bewegers.slice(0, 3).map(([tk, v]) => tk + ' ' + pctTekst(v)).join(', ') + '. Gemeten om ' + String(k.gemeten).slice(11, 16) + '.';
  // Het bedrag is de accountwaarde (beleggingen plus vrij saldo), net als het grote bedrag op de site
  const geld = '€ ' + String(Math.round(k.rekening || k.waarde || 0)).replace(/\B(?=(\d{3})+$)/g, '.');
  const msg = { title: 'Vandaag ' + pctTekst(k.vandaagPct), body, geld, url: '#vandaag', tag: 'stand' };
  // Na een uur heeft deze stand geen zin meer; Topic laat de pushdienst een wachtende melding vervangen
  await naarApparaten(env, (s) => (s.stand ? msg : null), { TTL: '3600', Topic: 'stand' });
}

// ---------- Teller op de deel-link: alleen aantallen en tijden ----------
// Een open pagina ververst zichzelf elk kwartier; verzoeken binnen 30 minuten na het vorige horen bij hetzelfde bezoek.
async function deelTel(env, token) {
  const t = (await sha256Hex(token)).slice(0, 12), now = Date.now();
  let o = null;
  try { o = JSON.parse((await getKv(env, 'deel_tel')) || 'null'); } catch (e) { o = null; }
  if (!o || o.t !== t) o = { t, n: 0, last: 0, keer: [] };   // nieuwe link: opnieuw tellen
  if (now - o.last > 30 * 60e3) { o.n++; o.keer = o.keer.concat([now]).slice(-10); }
  else if (now - o.last < 5 * 60e3) return;                   // scheelt schrijven
  o.last = now;
  await setKv(env, 'deel_tel', JSON.stringify(o));
}
async function deelBezoek(env, token) {
  let o = null;
  try { o = JSON.parse((await getKv(env, 'deel_tel')) || 'null'); } catch (e) { o = null; }
  return o && token && o.t === (await sha256Hex(token)).slice(0, 12) ? { n: o.n, keer: o.keer } : { n: 0, keer: [] };
}

// ---------- Mag de Trading 212-sleutel meer dan nodig is? ----------
// Alleen als je er zelf om vraagt (nieuw = true) en kopen en verkopen uitstaat: vraag om order 0 in te trekken. Die bestaat nooit, dus
// er verandert niets; 403 betekent dat het orderrecht ontbreekt, 404 dat de sleutel orders zou mogen wijzigen.
async function sleutelRuim(env, nieuw) {
  if (!env.T212_KEY || !env.T212_SECRET || (await featureFlags(env)).trading) return null;
  const h = (await sha256Hex(env.T212_KEY)).slice(0, 12);
  let o = null;
  try { o = JSON.parse((await getKv(env, 'sleutel_recht')) || 'null'); } catch (e) { o = null; }
  if (!nieuw) return o && o.h === h ? !!o.ruim : null;   // null: nog niet gecontroleerd
  try {
    const res = await fetch((env.T212_BASE || 'https://live.trading212.com') + '/api/v0/equity/orders/0', { method: 'DELETE', headers: { Authorization: 'Basic ' + btoa(env.T212_KEY + ':' + env.T212_SECRET) } });
    if (res.status !== 403 && res.status !== 404) return null;   // zegt niets over het recht
    await setKv(env, 'sleutel_recht', JSON.stringify({ h, ruim: res.status === 404 }));
    return res.status === 404;
  } catch (e) { return null; }
}

const leesInfo = async (env) => (await leesList(env)).map((x) => ({ id: x.id, soort: x.soort, label: x.label, bedragen: !!x.bedragen, at: x.at, seen: x.seen, until: x.until ? isoLocal(x.until) : null }));
const apparatenInfo = async (env) => ({ lees: await leesInfo(env), ruim: await sleutelRuim(env) });

export {
  apparatenInfo, dagResultaten, dagenTot, groeiTop, jaarEnTop, deelBezoek, deelTel, groeiWeek, koppelMaak, koppelRuil, kort, leesBody, leesInfo, nieuweLeesCode, sleutelRuim, standMelding, trekIn, vormReeks,
};
