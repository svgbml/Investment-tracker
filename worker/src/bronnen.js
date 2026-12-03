// Investeringstracker – externe bronnen: koersen, nieuws, analisten en bedrijfscijfers.
import { fmp } from './agenda.js';
import { fondsBewaar } from './fondsen.js';
import { buildData } from './gegevens.js';
import { getSettings } from './instellingen.js';
import {
  SYMBOL_MAP, condHeaders, condOf, featureFlags, fetch, getBig, getKv, isoLocal, noteExtError, parts, setKv, srcBackup,
  srcDown, srcFail, srcOk } from './kern.js';
import { dayGap, econCalendar, fetchPies, numOrNull, refreshCompanies, twelveDaily } from './markt.js';
import { alertInsider, alertRatings } from './meldingen.js';
import { sleep } from './meten.js';
import { flashFromList } from './nieuws.js';
import { fetchInstruments, ordersCached } from './orders.js';
import { congressPdfStep, fetchCongress, fetchSenate } from './politici.js';
import { FIN_BASE, FIN_MAX_CALLS, alertQuarter, balanceFrom, finDue, quartersFrom, reportDates, sharesFrom, yearEnds } from './cijfers.js';
import { fetch13F, secFilings, xmlTag } from './sec.js';
import { saveDataCache } from './toegang.js';

// ---------- Samenstelling van indexfondsen (iShares publiceert de volledige lijst) ----------
// Voor ETF's op de S&P 500 en de Nasdaq-100 gebruiken we de lijst van het iShares-fonds op dezelfde index.
const ETF_SOURCES = {
  SP500: { label: 'S&P 500', fund: 'iShares Core S&P 500 UCITS ETF (CSPX)',
    page: 'https://www.ishares.com/uk/individual/en/products/253743/ishares-core-sp-500-ucits-etf-acc-fund',
    url: 'https://www.ishares.com/uk/individual/en/products/253743/ishares-core-sp-500-ucits-etf-acc-fund/latest-holdings.csv' },
  NDX: { label: 'Nasdaq-100', fund: 'iShares Nasdaq 100 UCITS ETF (CNDX)',
    page: 'https://www.ishares.com/uk/individual/en/products/253741/ishares-nasdaq-100-ucits-etf',
    url: 'https://www.ishares.com/uk/individual/en/products/253741/ishares-nasdaq-100-ucits-etf/latest-holdings.csv' },
};

function parseCsvLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

function parseHoldings(text) {
  const lines = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r?\n/);
  let asOf = null;
  const hIdx = lines.findIndex((l) => /^"?Ticker"?,/.test(l));
  if (hIdx < 0) return null;
  for (let i = 0; i < hIdx; i++) { const m = /as of[",\s]*"?([^",]+)/i.exec(lines[i]); if (m) { asOf = m[1].trim(); break; } }
  const head = parseCsvLine(lines[hIdx]).map((h) => h.toLowerCase());
  const col = (re) => head.findIndex((h) => re.test(h));
  const iT = col(/^ticker/), iN = col(/^name/), iS = col(/^sector/), iW = col(/^weight/), iC = col(/asset class/);
  const rows = [];
  for (let i = hIdx + 1; i < lines.length; i++) {
    const c = parseCsvLine(lines[i]);
    if (c.length < head.length - 2 || !c[iT]) break;
    if (iC >= 0 && c[iC] && !/equity/i.test(c[iC])) continue;
    const w = Number(String(c[iW]).replace(/,/g, ''));
    if (!isFinite(w) || w <= 0) continue;
    rows.push([c[iT], c[iN] || '', iS >= 0 ? c[iS] : '', Math.round(w * 1000) / 1000]);
  }
  rows.sort((a, b) => b[3] - a[3]);
  return rows.length ? { asOf, rows: rows.slice(0, 150), count: rows.length, alle: rows } : null;
}

async function refreshEtf(env) {
  const errs = [];
  for (const [key, src] of Object.entries(ETF_SOURCES)) {
    try {
      let old = null;
      try { old = JSON.parse((await getKv(env, 'etf_' + key)) || 'null'); } catch (e) { old = null; }
      const prev = old && old.cond && old.cond.url === src.url ? old.cond : null;
      const res = await fetch(src.url, { headers: condHeaders(prev, { 'User-Agent': 'Mozilla/5.0 (investment-tracker; persoonlijk gebruik)', Accept: 'text/csv,*/*' }) });
      if (res.status === 304 && prev) continue;   // zelfde lijst als de vorige keer: niets schrijven
      if (!res.ok) throw new Error('status ' + res.status);
      const text = await res.text();
      const parsed = parseHoldings(text);
      if (!parsed) throw new Error('geen lijst in het bestand (' + (res.headers.get('content-type') || '?') + ', ' + text.length + ' tekens, begint met: ' + text.slice(0, 160).replace(/\s+/g, ' ') + ')');
      await fondsBewaar(env, key, parsed);
      await setKv(env, 'etf_' + key, JSON.stringify(Object.assign({ label: src.label, fund: src.fund, cond: Object.assign({ url: src.url }, condOf(res)) }, parsed)));
    } catch (e) { errs.push('ETF ' + src.label + ': ' + e.message); }
  }
  if (!errs.length) await setKv(env, 'etf_updated', new Date().toISOString().slice(0, 10));
  return errs;
}

// Zelf gedownload bestand van de iShares-site (knop "Download latest fund holdings CSV data")
async function uploadEtf(env, key, csv) {
  const src = ETF_SOURCES[key];
  if (!src) throw new Error('Onbekend fonds.');
  if (typeof csv !== 'string' || csv.length > 3e6) throw new Error('Geen geldig bestand.');
  const parsed = parseHoldings(csv);
  if (!parsed) throw new Error('In dit bestand staat geen lijst met Ticker en Weight (%). Gebruik de holdings-CSV van iShares.');
  await fondsBewaar(env, key, parsed);
  await setKv(env, 'etf_' + key, JSON.stringify(Object.assign({ label: src.label, fund: src.fund, uploaded: true }, parsed)));
  await setKv(env, 'etf_error', '');
  await saveDataCache(env, await buildData(env));
  return `${src.label}: ${parsed.count} bedrijven ingelezen (stand ${parsed.asOf || 'onbekend'}).`;
}

async function extraData(env) {
  const out = { orders: [], posExtra: {}, peil: [], settings: {}, etf: {} };
  try { out.posExtra = JSON.parse((await getKv(env, 'pos_extra')) || '{}'); } catch (e) { /* leeg */ }
  // Noteringen per positie van OpenFIGI (beurzen, Amerikaanse ticker, fonds of aandeel), voor de bedrijfspagina
  try {
    const fs = JSON.parse((await getKv(env, 'figi_sym')) || '{}');
    Object.keys(out.posExtra).forEach((tk) => { const f = fs[tk]; if (f && !f.none) out.posExtra[tk].figi = { us: f.us || null, de: f.de || null, fund: !!f.fund, type: f.type || null, ex: f.ex || [] }; });
  } catch (e) { /* geen OpenFIGI-gegevens */ }
  out.settings = await getSettings(env);
  if ((await getKv(env, 'orders_schema')) === '1') out.orders = await ordersCached(env);
  out.research = {}; out.fin = {}; out.fx = null; out.hicp = null;
  // Deponeringen, 13F, economische agenda, pies en kwartaalcijferdata
  out.ext2 = {};
  try {
    const { results: e2 } = await env.DB.prepare("SELECT key, value FROM kv WHERE key IN ('filings', 'f13', 'econ', 'pies', 'earn_hist', 'interest_csv', 'congress', 'deposits')").all();
    e2.forEach((r) => { try { out.ext2[r.key === 'earn_hist' ? 'earnHist' : r.key === 'interest_csv' ? 'interest' : r.key] = JSON.parse(r.value); } catch (e) { /* overslaan */ } });
  } catch (e) { /* leeg */ }
  const { results: ext } = await env.DB.prepare("SELECT key, value FROM kv WHERE key LIKE 'rs\\_%' ESCAPE '\\' OR key LIKE 'fin\\_%' ESCAPE '\\' OR key IN ('fx', 'hicp', 'idx', 'market_news')").all();
  ext.forEach((r) => {
    try {
      const v = JSON.parse(r.value);
      if (r.key === 'market_news') out.marketNews = v;
      else if (r.key === 'fx') out.fx = v; else if (r.key === 'hicp') out.hicp = v; else if (r.key === 'idx') out.idx = v;
      else if (r.key.startsWith('rs_')) out.research[r.key.slice(3)] = v; else out.fin[r.key.slice(4)] = v;
    } catch (e) { /* overslaan */ }
  });
  out.flags = await featureFlags(env);
  out.has = { fmp: !!env.FMP_KEY, finnhub: !!env.FINNHUB_KEY, av: !!env.ALPHAVANTAGE_KEY, td: !!env.TWELVEDATA_KEY, tiingo: !!env.TIINGO_KEY, polygon: !!env.POLYGON_KEY, mx: !!env.MARKETAUX_KEY, sec: !!env.SEC_CONTACT, t212: !!(env.T212_KEY && env.T212_SECRET) };
  const { results: kvs } = await env.DB.prepare("SELECT key, value FROM kv WHERE key LIKE 'peil_%' OR key LIKE 'etf\\_%' ESCAPE '\\'").all();
  kvs.forEach((r) => {
    try {
      if (r.key.startsWith('peil_')) out.peil.push(JSON.parse(r.value));
      else if (r.key !== 'etf_updated' && r.key !== 'etf_error') out.etf[r.key.slice(4)] = JSON.parse(r.value);
    } catch (e) { /* overslaan */ }
  });
  out.peil.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}


// ---------- Extra bronnen: wisselkoers, inflatie, nieuws/analisten/insiders, bedrijfscijfers ----------
const FINNHUB_BASE = 'https://finnhub.io/api/v1';
const ymdUTC = (ms) => new Date(ms).toISOString().slice(0, 10);

async function getJson(url, headers) {
  const res = await fetch(url, { headers: headers || {} });
  if (!res.ok) return { status: res.status, ok: false, body: await res.text().catch(() => '') };
  try { return { status: res.status, ok: true, body: await res.json() }; } catch (e) { return { status: res.status, ok: false, body: '' }; }
}

// Geeft het aantal gebruikte externe verzoeken terug
async function externalTask(env, kind, arg) {
  if (kind === 'fx') {
    // ECB-referentiekoersen via Frankfurter, 400 dagen terug
    const since = ymdUTC(Date.now() - 400 * 864e5);
    const rates = { USD: [], GBP: [] };
    let source = 'ECB via Frankfurter';
    const r = (await srcDown(env, 'frankfurter')) ? { ok: false, status: 'reserve' } : await getJson('https://api.frankfurter.dev/v1/' + since + '..?from=EUR&to=USD,GBP');
    if (r.ok && r.body && r.body.rates) {
      Object.keys(r.body.rates).sort().forEach((d) => { const o = r.body.rates[d]; if (o.USD) rates.USD.push([d, o.USD]); if (o.GBP) rates.GBP.push([d, o.GBP]); });
      await srcOk(env, 'frankfurter');
    } else {
      // Reserve: dezelfde referentiekoersen rechtstreeks van het ECB Data Portal
      if (r.status !== 'reserve') await srcFail(env, 'frankfurter', 'Frankfurter gaf ' + r.status);
      const res = await fetch('https://data-api.ecb.europa.eu/service/data/EXR/D.USD+GBP.EUR.SP00.A?format=csvdata&startPeriod=' + since);
      if (!res.ok) { await noteExtError(env, 'fx', 'Frankfurter en het ECB Data Portal gaven geen koersen (' + r.status + ', ' + res.status + ')'); return 2; }
      const lines = (await res.text()).trim().split(/\r?\n/);
      const head = lines[0].split(',');
      const iC = head.indexOf('CURRENCY'), iT = head.indexOf('TIME_PERIOD'), iV = head.indexOf('OBS_VALUE');
      lines.slice(1).map((l) => l.split(',')).filter((c) => rates[c[iC]] && c[iT] && c[iV] !== '' && isFinite(Number(c[iV])))
        .sort((a, b) => a[iT].localeCompare(b[iT])).forEach((c) => rates[c[iC]].push([c[iT], Number(c[iV])]));
      source = 'ECB Data Portal (reserve voor Frankfurter)';
      await srcBackup(env, 'frankfurter', 'ECB Data Portal');
    }
    if (!rates.USD.length) { await noteExtError(env, 'fx', 'Geen koersen ontvangen.'); return 2; }
    await setKv(env, 'fx', JSON.stringify({ updated: isoLocal(Date.now()), source, rates }));
    await noteExtError(env, 'fx', null);
    return 1;
  }
  if (kind === 'hicp') {
    // HICP-index van de ECB (2025 = 100), Nederland en eurozone
    const start = new Date(); start.setFullYear(start.getFullYear() - 6);
    const out = { updated: isoLocal(Date.now()), source: 'ECB Data Portal, HICP', series: {}, cond: {} };
    let old = null;
    try { old = JSON.parse((await getKv(env, 'hicp')) || 'null'); } catch (e) { old = null; }
    let same = 0;
    for (const area of ['NL', 'U2']) {
      const url = 'https://data-api.ecb.europa.eu/service/data/HICP/M.' + area + '.N.000000.4D0.INX?format=csvdata&startPeriod=' + start.toISOString().slice(0, 7);
      // De index komt één keer per maand: met Last-Modified van de vorige keer antwoordt de ECB meestal 304 (niets nieuws)
      const prev = old && old.cond && old.cond[area] && old.cond[area].url === url && old.series && old.series[area] ? old.cond[area] : null;
      const res = await fetch(url, { headers: condHeaders(prev) });
      if (res.status === 304 && prev) { out.series[area] = old.series[area]; out.cond[area] = prev; same++; continue; }
      if (res.ok) {
        out.cond[area] = Object.assign({ url }, condOf(res));
        const lines = (await res.text()).trim().split(/\r?\n/);
        const head = lines[0].split(',');
        const iT = head.indexOf('TIME_PERIOD'), iV = head.indexOf('OBS_VALUE');
        out.series[area] = lines.slice(1).map((l) => l.split(',')).filter((c) => c[iT] && isFinite(Number(c[iV]))).map((c) => [c[iT], Number(c[iV])]);
        if (out.series[area].length) continue;
      }
      // Reserve: dezelfde HICP-index bij Eurostat (andere basis, 2015 = 100; de site rekent alleen met verhoudingen)
      const geo = area === 'U2' ? 'EA' : area;
      const es = await getJson('https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_midx?format=JSON&lang=EN&geo=' + geo + '&coicop=CP00&unit=I15&sinceTimePeriod=' + start.toISOString().slice(0, 7));
      const ti = es.ok && es.body && es.body.dimension && es.body.dimension.time && es.body.dimension.time.category && es.body.dimension.time.category.index;
      if (!ti) { await noteExtError(env, 'inflation', 'ECB gaf ' + res.status + ' en Eurostat gaf ' + es.status); continue; }
      out.series[area] = Object.entries(ti).sort((a, b) => a[1] - b[1]).map(([p, i]) => [p, numOrNull(es.body.value[i])]).filter((x) => x[1] != null);
      out.source = 'Eurostat (reserve voor de ECB), HICP 2015 = 100';
      await srcBackup(env, 'ecb_hicp', 'Eurostat');
    }
    if (same === 2) { await noteExtError(env, 'inflation', null); return 2; }   // niets nieuws: niets schrijven
    if (Object.keys(out.series).length) { await setKv(env, 'hicp', JSON.stringify(out)); await noteExtError(env, 'inflation', null); }
    return 2;
  }
  if (kind === 'idx') {
    // Dagkoersen van de S&P 500 en de Nasdaq-100 (koersindex, in dollars) uit FRED van de Federal Reserve Bank of St. Louis
    const out = { updated: isoLocal(Date.now()), source: 'FRED (Federal Reserve Bank of St. Louis)', series: {} };
    const since = ymdUTC(Date.now() - 400 * 864e5);
    // Ook de VIX, de Amerikaanse 10-jaarsrente en de ECB-depositorente, voor het marktoverzicht, en de olieprijs (WTI)
    for (const id of ['SP500', 'NASDAQ100', 'VIXCLS', 'DGS10', 'ECBDFR', 'DCOILWTICO']) {
      if (env.FRED_KEY) {
        // Officiële FRED-API (gratis sleutel)
        const res = await fetch('https://api.stlouisfed.org/fred/series/observations?series_id=' + id + '&observation_start=' + since + '&file_type=json&api_key=' + encodeURIComponent(env.FRED_KEY));
        if (!res.ok) { await noteExtError(env, 'indices', 'FRED-API gaf ' + res.status + (res.status === 400 ? ' (controleer de sleutel)' : '')); continue; }
        const j = await res.json().catch(() => null);
        out.series[id] = ((j && j.observations) || []).filter((o) => /^\d{4}-\d{2}-\d{2}$/.test(o.date) && o.value !== '.' && isFinite(Number(o.value))).map((o) => [o.date, Number(o.value)]);
        continue;
      }
      const res = await fetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=' + id + '&cosd=' + since,
        { headers: { 'User-Agent': 'investment-tracker (persoonlijke beleggingstracker)' } });
      if (!res.ok) { await noteExtError(env, 'indices', 'FRED gaf ' + res.status + ' op de downloadlink. Met een gratis FRED-sleutel (FRED_KEY) gebruikt de Worker de officiële API.'); break; }
      out.series[id] = (await res.text()).trim().split(/\r?\n/).slice(1).map((l) => l.split(','))
        .filter((c) => /^\d{4}-\d{2}-\d{2}$/.test(c[0]) && isFinite(Number(c[1])) && c[1] !== '').map((c) => [c[0], Number(c[1])]);
    }
    // Reserve: dezelfde indexen bij FMP (^GSPC en ^NDX), als FRED niets gaf en er een FMP-sleutel is
    const missing = ['SP500', 'NASDAQ100'].filter((id) => !(out.series[id] && out.series[id].length));
    if (missing.length && env.FMP_KEY && !(await srcDown(env, 'fmp'))) {
      for (const id of missing) {
        try {
          const rows = await fmp(env, '/historical-price-eod/light?symbol=' + (id === 'SP500' ? '%5EGSPC' : '%5ENDX') + '&from=' + since);
          out.series[id] = rows.filter((x) => x.date && isFinite(Number(x.price))).map((x) => [x.date, Number(x.price)]).sort((a, b) => a[0].localeCompare(b[0]));
        } catch (e) { /* ook FMP lukt niet: dan blijft de vorige reeks staan */ }
      }
      if (missing.some((id) => out.series[id] && out.series[id].length)) { out.source = 'FMP (reserve voor FRED)'; await srcBackup(env, 'fred', 'FMP'); }
    }
    if (!Object.keys(out.series).some((id) => out.series[id] && out.series[id].length)) return 6;
    // Lege extra reeksen (VIX, rentes) niet bewaren; de vorige blijven dan staan
    let prevIdx = null; try { prevIdx = JSON.parse((await getKv(env, 'idx')) || 'null'); } catch (e) { prevIdx = null; }
    ['VIXCLS', 'DGS10', 'ECBDFR', 'DCOILWTICO'].forEach((id) => { if (!(out.series[id] && out.series[id].length) && prevIdx && prevIdx.series && prevIdx.series[id]) out.series[id] = prevIdx.series[id]; });
    if (Object.keys(out.series).length) { await setKv(env, 'idx', JSON.stringify(out)); await noteExtError(env, 'indices', null); }
    return 6;
  }
  if (kind === 'filings') return secFilings(env);
  if (kind === 'f13') return fetch13F(env);
  if (kind === 'congress') return fetchCongress(env);
  if (kind === 'congresspdf') return congressPdfStep(env);
  if (kind === 'senate') return fetchSenate(env);
  if (kind === 'econ') return econCalendar(env);
  if (kind === 'pies') return fetchPies(env);
  if (kind === 'instr') return fetchInstruments(env);
  if (kind === 'figi') return figiTask(env);
  if (kind === 'fhnews') {
    // Algemeen marktnieuws voor de nieuwspagina. Eerst Finnhub (gratis sleutel); lukt dat niet, dan de reserves:
    // Polygon, Marketaux, GDELT (geen sleutel) en als laatste Alpha Vantage NEWS_SENTIMENT (klein dagbudget) (idee 153).
    const store = async (items, source) => {
      if (!items.length) return;
      await setKv(env, 'market_news', JSON.stringify({ updated: isoLocal(Date.now()), source, items }));
    };
    let calls = 0;
    if (env.FINNHUB_KEY && !(await srcDown(env, 'finnhub'))) {
      calls++;
      const r = await getJson(FINNHUB_BASE + '/news?category=general&token=' + encodeURIComponent(env.FINNHUB_KEY));
      if (r.status === 401) { await noteExtError(env, 'finnhub', 'Finnhub-sleutel ongeldig (401).'); }
      else if (r.status === 429) { await srcFail(env, 'finnhub', 'Finnhub-limiet (marktnieuws)', true); }
      else if (r.ok) {
        const items = (Array.isArray(r.body) ? r.body : []).filter((n) => n.headline && /^https:\/\//.test(n.url || '')).sort((a, c) => c.datetime - a.datetime).slice(0, 30)
          .map((n) => ({ t: n.datetime * 1000, headline: String(n.headline).slice(0, 220), summary: String(n.summary || '').slice(0, 300), source: n.source || '', url: n.url, related: String(n.related || '').slice(0, 60) }));
        if (items.length) { await store(items, 'Finnhub'); await noteExtError(env, 'marketnews', null); return calls; }
      } else await srcFail(env, 'finnhub', 'Finnhub gaf ' + r.status + ' (marktnieuws)');
    }
    // Reserves met ruimere limieten: Polygon (algemeen marktnieuws), dan Marketaux (3 berichten per verzoek)
    const backupName = env.FINNHUB_KEY ? 'reserve voor Finnhub' : 'zonder Finnhub';
    if (env.POLYGON_KEY && !(await srcDown(env, 'polygon'))) {
      const r = await polyGet(env, '/v2/reference/news?order=desc&sort=published_utc&limit=40');
      if (r.body) calls++;
      const items = r.body ? polyNewsItems(r.body.results).slice(0, 30).map((x) => ({ t: x.t, headline: x.headline, summary: x.summary, source: x.source, url: x.url, related: x.related })) : [];
      if (items.length) {
        await store(items, 'Polygon (' + backupName + ')');
        if (env.FINNHUB_KEY) await srcBackup(env, 'finnhub', 'Polygon (marktnieuws)');
        await noteExtError(env, 'marketnews', null);
        return calls;
      }
    }
    if (env.MARKETAUX_KEY) {
      const list = await mxNews(env, null);
      if (list) calls++;
      const items = (list || []).slice(0, 30).map((x) => ({ t: x.t, headline: x.headline, summary: x.summary, source: x.source, url: x.url, related: x.related }));
      if (items.length) {
        await store(items, 'Marketaux (' + backupName + ')');
        if (env.FINNHUB_KEY) await srcBackup(env, 'finnhub', 'Marketaux (marktnieuws)');
        await noteExtError(env, 'marketnews', null);
        return calls;
      }
    }
    // GDELT (geen sleutel): berichten over de aandelenmarkt
    if (env._gdelt) {
      const list = await gdeltNews(env, 'theme:ECON_STOCKMARKET sourcelang:english');
      if (list && !list.busy) calls++;
      const items = list && !list.busy ? list.slice(0, 30).map((x) => ({ t: x.t, headline: x.headline, summary: x.summary, source: x.source, url: x.url, related: x.related })) : [];
      if (items.length) {
        await store(items, 'GDELT (' + backupName + ')');
        if (env.FINNHUB_KEY) await srcBackup(env, 'finnhub', 'GDELT (marktnieuws)');
        await noteExtError(env, 'marketnews', null);
        return calls;
      }
    }
    if (!env.ALPHAVANTAGE_KEY) {
      if (!env.FINNHUB_KEY && !env.POLYGON_KEY && !env.MARKETAUX_KEY && !env._gdelt) return calls;
      await noteExtError(env, 'marketnews', 'Geen marktnieuws ontvangen. Met een gratis sleutel van Polygon of Marketaux heeft de Worker een reserve.');
      return calls;
    }
    if ((await avCount(env, 0)) < 1) { await noteExtError(env, 'marketnews', 'Geen marktnieuws ontvangen en het dagbudget van Alpha Vantage is op.'); return calls; }
    calls++;
    await avCount(env, 1);
    let b = {};
    try { b = await av(env, 'NEWS_SENTIMENT', 'topics=financial_markets&sort=LATEST&limit=50'); }
    catch (e) { await noteExtError(env, 'marketnews', 'Reservebron: ' + e.message); return calls; }
    if (b.premium || !Array.isArray(b.feed)) { await noteExtError(env, 'marketnews', 'De reservebron gaf geen nieuws terug.'); return calls; }
    const when = (x) => { const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/.exec(x || ''); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) : null; };
    const items = b.feed.map((a) => ({ t: when(a.time_published), a })).filter((x) => x.t && x.a.title && /^https?:\/\//.test(x.a.url || ''))
      .sort((x, y) => y.t - x.t).slice(0, 30)
      .map((x) => ({ t: x.t, headline: String(x.a.title).slice(0, 220), summary: String(x.a.summary || '').slice(0, 300), source: x.a.source || 'Alpha Vantage', url: x.a.url,
        related: String((x.a.ticker_sentiment || []).map((y) => y.ticker).slice(0, 4).join(',')).slice(0, 60) }));
    if (!items.length) { await noteExtError(env, 'marketnews', 'De reservebron gaf geen nieuws terug.'); return calls; }
    await store(items, 'Alpha Vantage (reserve voor Finnhub)');
    await srcBackup(env, 'finnhub', 'Alpha Vantage (marktnieuws)');
    await noteExtError(env, 'marketnews', null);
    return calls;
  }
  if (kind === 'companies') return refreshCompanies(env);
  if (kind === 'fh') return finnhubTask(env, arg);
  if (kind === 'fhhist') return newsHistTask(env, arg);
  if (kind === 'av') return avTask(env, arg);
  if (kind === 'alt') return altTask(env, arg);
  if (kind === 'sec') return secTask(env, arg);
  return 0;
}

// ---------- Alpha Vantage: reserve voor Finnhub ----------
// Gratis sleutel: 25 verzoeken per dag en 5 per minuut. Vult alleen aan wat Finnhub niet levert
// (geen sleutel, limiet, ontbrekend onderdeel in het abonnement of al dagen geen nieuwe gegevens).
const AV_BASE = 'https://www.alphavantage.co/query';
const AV_DAY_BUDGET = 24;
const AV_PARTS = ['rec', 'target', 'news', 'sent', 'eps', 'insider'];

async function avCount(env, n) {
  const day = parts(new Date()).day;
  let c = {};
  try { c = JSON.parse((await getKv(env, 'av_calls')) || '{}'); } catch (e) { c = {}; }
  const used = c.day === day ? c.n : 0;
  if (n === 0) return AV_DAY_BUDGET - used;
  await setKv(env, 'av_calls', JSON.stringify({ day, n: used + n }));
  return AV_DAY_BUDGET - used - n;
}

async function av(env, fn, params) {
  const url = AV_BASE + '?function=' + fn + '&' + params + '&apikey=' + encodeURIComponent(env.ALPHAVANTAGE_KEY);
  const r = await getJson(url);
  if (r.status === 429) throw new Error('Alpha Vantage-limiet bereikt');
  if (!r.ok) throw new Error('Alpha Vantage gaf ' + r.status);
  const b = r.body || {};
  const msg = b.Information || b.Note || b['Error Message'];
  if (msg) {
    if (/rate limit|requests per (day|minute)|frequency/i.test(msg)) throw new Error('Alpha Vantage-limiet bereikt');
    if (/premium/i.test(msg)) return { premium: true };
    if (b['Error Message']) return { unknown: true };
  }
  return b;
}

// Welke onderdelen Alpha Vantage moet aanvullen voor dit aandeel
function avNeeds(prev, finnhubOn) {
  const old = !prev.updated || prev.updated < isoLocal(Date.now() - 2 * 864e5);
  const denied = prev.denied || [];
  return AV_PARTS.filter((k) => !finnhubOn || old || denied.includes(k) || prev[k] == null);
}

async function avTask(env, tk) {
  if (!env.ALPHAVANTAGE_KEY) return 0;
  const sym = SYMBOL_MAP[tk] || tk;
  let prev = {};
  try { prev = JSON.parse((await getKv(env, 'rs_' + tk)) || '{}'); } catch (e) { prev = {}; }
  // Wat Polygon, Marketaux, de SEC of FMP vandaag al aanvulden, hoeft Alpha Vantage niet meer te doen
  const need = avNeeds(prev, !!env.FINNHUB_KEY && !(await srcDown(env, 'finnhub'))).filter((k) => !altFresh(prev, k));
  if (!need.length) return 0;
  const calls = [];
  if (need.includes('rec') || need.includes('target')) calls.push('OVERVIEW');
  if (need.includes('news') || need.includes('sent')) calls.push('NEWS_SENTIMENT');
  if (need.includes('eps')) calls.push('EARNINGS');
  if (need.includes('insider')) calls.push('INSIDER_TRANSACTIONS');
  if ((await avCount(env, 0)) < calls.length) throw new Error('Alpha Vantage-limiet bereikt (dagbudget)');
  const out = Object.assign({}, prev, { symbol: sym });
  const src = Object.assign({}, prev.src || {});
  const set = (k, v) => { if (v != null && need.includes(k)) { out[k] = v; src[k] = 'av'; } };
  let used = 0;
  try {
    for (const fn of calls) {
      if (used) await sleep(1200);
      used++;
      if (fn === 'OVERVIEW') {
        const b = await av(env, fn, 'symbol=' + encodeURIComponent(sym));
        if (b.premium || b.unknown || !b.Symbol) continue;
        const n = (k) => numOrNull(b[k]);
        const rec = { period: parts(new Date()).day.slice(0, 7) + '-01', sb: n('AnalystRatingStrongBuy'), b: n('AnalystRatingBuy'), h: n('AnalystRatingHold'), s: n('AnalystRatingSell'), ss: n('AnalystRatingStrongSell') };
        if ([rec.sb, rec.b, rec.h, rec.s, rec.ss].some((x) => x != null)) {
          // Eén momentopname per maand bewaren, nieuwste eerst (zoals bij Finnhub)
          const hist = (src.rec === 'av' && Array.isArray(prev.rec) ? prev.rec : []).filter((r) => r.period !== rec.period);
          set('rec', [rec].concat(hist).slice(0, 6));
        }
        const t = n('AnalystTargetPrice');
        if (t != null && t > 0) set('target', { mean: t, median: null, high: null, low: null, updated: parts(new Date()).day });
      } else if (fn === 'NEWS_SENTIMENT') {
        const b = await av(env, fn, 'tickers=' + encodeURIComponent(sym) + '&sort=LATEST&limit=50');
        if (b.premium || !Array.isArray(b.feed)) continue;
        const when = (s) => { const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/.exec(s || ''); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) : null; };
        const items = b.feed.map((a) => ({ a, t: when(a.time_published), ts: (a.ticker_sentiment || []).find((x) => x.ticker === sym) }))
          .filter((x) => x.t && x.a.title && /^https:\/\//.test(String(x.a.url || '')) && (!x.ts || Number(x.ts.relevance_score) >= 0.2));
        set('news', items.filter((x) => x.t >= Date.now() - 10 * 864e5).slice(0, 6)
          .map((x) => ({ t: x.t, headline: String(x.a.title).slice(0, 220), source: x.a.source || '', url: x.a.url })));
        const week = items.filter((x) => x.ts && x.t >= Date.now() - 7 * 864e5);
        const pos = week.filter((x) => /bullish/i.test(x.ts.ticker_sentiment_label)).length;
        const neg = week.filter((x) => /bearish/i.test(x.ts.ticker_sentiment_label)).length;
        if (pos + neg) set('sent', { bull: pos / (pos + neg), bear: neg / (pos + neg), score: null, sector: null, articles: week.length, buzz: null });
      } else if (fn === 'EARNINGS') {
        const b = await av(env, fn, 'symbol=' + encodeURIComponent(sym));
        if (b.premium || !Array.isArray(b.quarterlyEarnings)) continue;
        set('eps', b.quarterlyEarnings.filter((x) => numOrNull(x.reportedEPS) != null).slice(0, 4)
          .map((x) => ({ period: x.fiscalDateEnding, actual: numOrNull(x.reportedEPS), estimate: numOrNull(x.estimatedEPS), pct: numOrNull(x.surprisePercentage) })));
      } else if (fn === 'INSIDER_TRANSACTIONS') {
        const b = await av(env, fn, 'symbol=' + encodeURIComponent(sym));
        if (b.premium || !Array.isArray(b.data)) continue;
        const from = ymdUTC(Date.now() - 180 * 864e5);
        // Alpha Vantage zegt alleen verkregen (A) of afgestaan (D); kopen en toekenning zijn niet te scheiden
        set('insider', b.data.filter((x) => x.transaction_date && x.transaction_date >= from)
          .sort((a, c) => c.transaction_date.localeCompare(a.transaction_date)).slice(0, 25)
          .map((x) => {
            const sh = numOrNull(x.shares), d = x.acquisition_or_disposal === 'D';
            return { name: x.executive, date: x.transaction_date, code: d ? 'DS' : 'AQ', change: sh == null ? null : (d ? -sh : sh), price: numOrNull(x.share_price), shares: null };
          }));
      }
    }
  } finally {
    await avCount(env, used);
  }
  out.src = src;
  out.avAt = isoLocal(Date.now());
  if (!prev.updated) out.updated = out.avAt;
  noteOpinionDay(prev, out, ymdUTC(Date.now()));
  await setKv(env, 'rs_' + tk, JSON.stringify(out));
  await noteExtError(env, 'alphavantage', null);
  return used;
}

// Profiel in dezelfde vorm als bij FMP, uit Finnhub: profile2 (naam, branche, beurswaarde), quote (koers) en metric (beta, jaarbereik)
async function profileFromFinnhub(env, sym) {
  if (!env.FINNHUB_KEY) return null;
  const q = (path) => getJson(FINNHUB_BASE + path + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(env.FINNHUB_KEY));
  const pr = await q('/stock/profile2?symbol=' + encodeURIComponent(sym));
  const qt = await q('/quote?symbol=' + encodeURIComponent(sym));
  const mt = await q('/stock/metric?symbol=' + encodeURIComponent(sym) + '&metric=all');
  if (pr.status === 429 || qt.status === 429) { await srcFail(env, 'finnhub', 'Finnhub-limiet', true); throw new Error('Finnhub-limiet bereikt'); }
  const p = pr.ok ? pr.body || {} : {}, t = qt.ok ? qt.body || {} : {}, m = (mt.ok && mt.body && mt.body.metric) || {};
  if (!p.name && !numOrNull(t.c)) return null;
  const hi = numOrNull(m['52WeekHigh']), lo = numOrNull(m['52WeekLow']);
  return {
    symbol: sym, name: p.name || sym, price: numOrNull(t.c) || null, currency: p.currency || 'USD',
    marketCap: numOrNull(p.marketCapitalization) != null ? numOrNull(p.marketCapitalization) * 1e6 : null,
    beta: numOrNull(m.beta), lastDividend: numOrNull(m.dividendPerShareAnnual), range: lo != null && hi != null ? lo + '-' + hi : null,
    change: numOrNull(t.dp), sector: FINNHUB_SECTOR[p.finnhubIndustry] || p.finnhubIndustry || null, industry: p.finnhubIndustry || null,
    exchange: p.exchange || null, country: p.country || null, employees: null, ipoDate: p.ipo || null, isEtf: false, website: p.weburl || null, cik: null,
    source: 'Finnhub',
  };
}
// Finnhub-branches naar de sectornamen die de site (en FMP) gebruikt
const FINNHUB_SECTOR = {
  Technology: 'Technology', Semiconductors: 'Technology', Software: 'Technology', Communications: 'Communication Services', Media: 'Communication Services',
  Pharmaceuticals: 'Healthcare', Biotechnology: 'Healthcare', 'Health Care': 'Healthcare', 'Life Sciences Tools & Services': 'Healthcare',
  Banking: 'Financial Services', 'Financial Services': 'Financial Services', Insurance: 'Financial Services',
  Retail: 'Consumer Cyclical', Automobiles: 'Consumer Cyclical', 'Hotels, Restaurants & Leisure': 'Consumer Cyclical', 'Textiles, Apparel & Luxury Goods': 'Consumer Cyclical',
  Beverages: 'Consumer Defensive', 'Food Products': 'Consumer Defensive', 'Consumer products': 'Consumer Defensive', Tobacco: 'Consumer Defensive',
  'Aerospace & Defense': 'Industrials', Machinery: 'Industrials', Airlines: 'Industrials', Logistics: 'Industrials', 'Electrical Equipment': 'Industrials',
  Energy: 'Energy', 'Oil & Gas': 'Energy', Utilities: 'Utilities', 'Real Estate': 'Real Estate', Chemicals: 'Basic Materials', Metals: 'Basic Materials',
};

// Dagkoersen van Alpha Vantage (gratis: de laatste 100 handelsdagen); telt mee in het dagbudget
async function avDaily(env, sym) {
  if (!env.ALPHAVANTAGE_KEY) return [];
  await avCount(env, 1);
  const b = await av(env, 'TIME_SERIES_DAILY', 'symbol=' + encodeURIComponent(sym) + '&outputsize=compact');
  const ser = b && b['Time Series (Daily)'];
  if (!ser) return [];
  return Object.entries(ser).map(([d, o]) => [d, numOrNull(o['4. close'])]).filter((x) => x[1] != null).sort((a, b2) => a[0].localeCompare(b2[0]));
}

// ---------- Ruimere gratis bronnen: Tiingo, Polygon (Massive) en Marketaux ----------
// Tiingo (gratis: 50 verzoeken per uur, 1000 per dag, 500 verschillende symbolen per maand): dagkoersen, ook ver terug.
// Polygon, sinds 2025 Massive (gratis Stocks Basic: 5 verzoeken per minuut, slotkoersen, 2 jaar terug): dagkoersen,
//   nieuws met stemming per aandeel, marktnieuws en bedrijfsprofielen.
// Marketaux (gratis: 100 verzoeken per dag, 3 berichten per verzoek): nieuws met stemming per aandeel.
// Alle drie zijn optioneel en vallen zacht weg: zonder sleutel, bij een limiet of een fout neemt de volgende bron het over.
const TIINGO_BASE = 'https://api.tiingo.com';
const POLYGON_BASE = 'https://api.massive.com';
const MARKETAUX_BASE = 'https://api.marketaux.com/v1';
const TIINGO_DAY_BUDGET = 900, TIINGO_HOUR_BUDGET = 45;
const MX_DAY_BUDGET = 90;
// Polygon staat 5 verzoeken per minuut toe; een stap van de Worker duurt seconden en komt elke 10 minuten
const POLY_STEP_MAX = 4;

// Teller per dag (en eventueel per uur) in kv: { day, n, hour, h }. n = 0 vraagt alleen wat er over is.
async function quota(env, key, n, dayCap, hourCap) {
  const now = new Date();
  const day = parts(now).day, hour = now.toISOString().slice(0, 13);
  let c = {};
  try { c = JSON.parse((await getKv(env, key)) || '{}'); } catch (e) { c = {}; }
  const d = c.day === day ? Number(c.n) || 0 : 0, h = c.hour === hour ? Number(c.h) || 0 : 0;
  if (n) await setKv(env, key, JSON.stringify({ day, n: d + n, hour, h: h + n }));
  return Math.min(dayCap - d - n, hourCap ? hourCap - h - n : Infinity);
}

// Alleen Amerikaanse noteringen (eventueel met een aandelenklasse, BRK-B of BRK.B). Een beurs-achtervoegsel
// zoals ASML.AS of VOD.L kennen Tiingo en Polygon niet; daar vragen we dan ook niet naar.
const usSym = (sym) => /^[A-Z0-9]{1,6}([.-][A-C])?$/.test(String(sym || ''));
const tiingoSym = (sym) => String(sym).replace('.', '-').toLowerCase();
const polySym = (sym) => String(sym).replace('-', '.');

// Dagkoersen van Tiingo (gecorrigeerd voor splitsingen en dividend). null = niet geprobeerd of mislukt, [] = onbekend symbool.
async function tiingoDaily(env, sym) {
  const us = env.TIINGO_KEY ? await usTicker(env, sym) : null;
  if (!us || (await srcDown(env, 'tiingo'))) return null;
  if ((await quota(env, 'tiingo_calls', 0, TIINGO_DAY_BUDGET, TIINGO_HOUR_BUDGET)) < 1) return null;
  await quota(env, 'tiingo_calls', 1, TIINGO_DAY_BUDGET, TIINGO_HOUR_BUDGET);
  const r = await getJson(TIINGO_BASE + '/tiingo/daily/' + encodeURIComponent(tiingoSym(us)) + '/prices?startDate=' + ymdUTC(Date.now() - 400 * 864e5),
    { Authorization: 'Token ' + env.TIINGO_KEY, Accept: 'application/json' });
  const detail = String((r.body && r.body.detail) || (typeof r.body === 'string' ? r.body : '')).slice(0, 120);
  if (r.status === 429 || /limit|exceeded/i.test(detail)) { await srcFail(env, 'tiingo', 'Tiingo-limiet', true); return null; }
  if (r.status === 401 || r.status === 403) { await srcFail(env, 'tiingo', 'Tiingo weigert de sleutel (' + r.status + ')'); await noteExtError(env, 'tiingo', 'Tiingo weigert de sleutel (' + r.status + ').'); return null; }
  if (r.status === 404) return [];
  if (!r.ok || !Array.isArray(r.body)) { await srcFail(env, 'tiingo', 'Tiingo gaf ' + r.status + (detail ? ': ' + detail : '')); return null; }
  await srcOk(env, 'tiingo');
  await noteExtError(env, 'tiingo', null);
  return r.body.map((x) => [String(x.date || '').slice(0, 10), numOrNull(x.adjClose != null ? x.adjClose : x.close)])
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x[0]) && x[1] != null).sort((a, c) => a[0].localeCompare(c[0]));
}

// Eén verzoek bij Polygon, met de teller per stap. { busy } = stap vol, { body } = gelukt, anders mislukt.
async function polyGet(env, path) {
  if (!env.POLYGON_KEY) return { off: true };
  if ((env._polyN || 0) >= POLY_STEP_MAX) return { busy: true };
  env._polyN = (env._polyN || 0) + 1;
  const r = await getJson(POLYGON_BASE + path, { Authorization: 'Bearer ' + env.POLYGON_KEY, Accept: 'application/json' });
  if (r.status === 429) { await srcFail(env, 'polygon', 'Polygon-limiet (5 per minuut)', true); return { limit: true }; }
  if (r.status === 401 || r.status === 403) {
    await srcFail(env, 'polygon', 'Polygon weigert dit verzoek (' + r.status + ')');
    await noteExtError(env, 'polygon', 'Polygon weigert de sleutel of dit onderdeel zit niet in je abonnement (' + r.status + ').');
    return { denied: true };
  }
  if (!r.ok || !r.body) { await srcFail(env, 'polygon', 'Polygon gaf ' + r.status); return { fail: true }; }
  await srcOk(env, 'polygon');
  await noteExtError(env, 'polygon', null);
  return { body: r.body };
}

// Dagkoersen van Polygon (2 jaar terug in het gratis plan)
async function polyDaily(env, sym) {
  const us = env.POLYGON_KEY ? await usTicker(env, sym) : null;
  if (!us || (await srcDown(env, 'polygon'))) return null;
  const r = await polyGet(env, '/v2/aggs/ticker/' + encodeURIComponent(polySym(us)) + '/range/1/day/' + ymdUTC(Date.now() - 400 * 864e5) + '/' + ymdUTC(Date.now()) + '?adjusted=true&sort=asc&limit=500');
  if (!r.body) return r.busy ? { busy: true } : null;
  return (Array.isArray(r.body.results) ? r.body.results : []).map((x) => [ymdUTC(Number(x.t)), numOrNull(x.c)])
    .filter((x) => x[1] != null && /^\d{4}-\d{2}-\d{2}$/.test(x[0]));
}

// Nieuws van Polygon in één vorm: { t, headline, summary, source, url, related, tone (-1, 0, 1 of null) }
function polyNewsItems(list, sym) {
  const T = { positive: 1, negative: -1, neutral: 0 };
  return (Array.isArray(list) ? list : []).map((a) => {
    const ins = sym ? (a.insights || []).find((x) => x && x.ticker === sym) : null;
    return { t: Date.parse(a.published_utc || ''), headline: String(a.title || '').slice(0, 220), summary: String(a.description || '').slice(0, 300),
      source: String((a.publisher && a.publisher.name) || '').slice(0, 60), url: a.article_url || '', related: (a.tickers || []).slice(0, 4).join(',').slice(0, 60),
      tone: ins && ins.sentiment in T ? T[ins.sentiment] : null };
  }).filter((x) => isFinite(x.t) && x.headline && /^https:\/\//.test(x.url)).sort((a, c) => c.t - a.t);
}

// Nieuws van Marketaux (3 berichten per verzoek); stemming per aandeel van -1 tot 1
async function mxNews(env, sym) {
  if (!env.MARKETAUX_KEY || (await srcDown(env, 'marketaux'))) return null;
  if ((await quota(env, 'mx_calls', 0, MX_DAY_BUDGET)) < 1) return null;
  await quota(env, 'mx_calls', 1, MX_DAY_BUDGET);
  const q = sym ? 'symbols=' + encodeURIComponent(polySym(sym)) + '&filter_entities=true&must_have_entities=true' : 'countries=us&filter_entities=true';
  const r = await getJson(MARKETAUX_BASE + '/news/all?' + q + '&language=en&published_after=' + ymdUTC(Date.now() - 10 * 864e5) + '&api_token=' + encodeURIComponent(env.MARKETAUX_KEY));
  if (r.status === 402) { await srcFail(env, 'marketaux', 'Marketaux-daglimiet', true); return null; }
  if (r.status === 429) { await srcFail(env, 'marketaux', 'Marketaux: te veel verzoeken per minuut'); return null; }
  if (r.status === 401 || r.status === 403) { await srcFail(env, 'marketaux', 'Marketaux weigert de sleutel (' + r.status + ')'); await noteExtError(env, 'marketaux', 'Marketaux weigert de sleutel (' + r.status + ').'); return null; }
  if (!r.ok || !r.body || !Array.isArray(r.body.data)) { await srcFail(env, 'marketaux', 'Marketaux gaf ' + r.status); return null; }
  await srcOk(env, 'marketaux');
  await noteExtError(env, 'marketaux', null);
  const want = sym ? polySym(sym) : null;
  return r.body.data.map((a) => {
    const ent = want ? (a.entities || []).find((x) => x && x.symbol === want) : null;
    const sc = ent ? numOrNull(ent.sentiment_score) : null;
    return { t: Date.parse(a.published_at || ''), headline: String(a.title || '').slice(0, 220), summary: String(a.description || a.snippet || '').slice(0, 300),
      source: String(a.source || '').slice(0, 60), url: a.url || '', related: (a.entities || []).map((x) => x.symbol).filter(Boolean).slice(0, 4).join(',').slice(0, 60),
      tone: sc == null ? null : sc > 0.15 ? 1 : sc < -0.15 ? -1 : 0 };
  }).filter((x) => isFinite(x.t) && x.headline && /^https:\/\//.test(x.url)).sort((a, c) => c.t - a.t);
}

// ---------- OpenFIGI: welk beurssymbool hoort bij een ISIN (geen sleutel nodig) ----------
// Trading 212 geeft per positie een ISIN, maar een kale ticker zonder beurs. OpenFIGI (van Bloomberg, gratis) zegt per
// ISIN op welke beurzen het effect onder welke ticker noteert en of het een fonds is. Daarmee vraagt de Worker de
// Amerikaanse bronnen (Tiingo, Polygon, de SEC) alleen naar effecten die echt in de VS noteren, met de juiste ticker,
// in plaats van naar een Amerikaans bedrijf dat toevallig dezelfde letters heeft. Zonder sleutel: 25 verzoeken per
// minuut met 10 ISIN's per verzoek; met OPENFIGI_KEY (gratis) meer. Eén verzoek per stap; een ISIN eens per 30 dagen.
const OPENFIGI_URL = 'https://api.openfigi.com/v3/mapping';
const FIGI_MAX_AGE_DAYS = 30;
// Beurscodes van OpenFIGI voor de VS: US is het samengestelde symbool, de rest losse handelsplaatsen
const FIGI_US = new Set(['US', 'UN', 'UW', 'UQ', 'UA', 'UR', 'UP', 'UV', 'UF', 'UD', 'UT', 'UX', 'UB', 'UC', 'UM']);
const figiIsFund = (d) => /ETP|ETF|Fund|Unit/i.test(String((d && d.securityType) || '') + ' ' + String((d && d.securityType2) || ''));
async function figiMap(key, jobs) {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (key) h['X-OPENFIGI-APIKEY'] = key;
  const res = await fetch(OPENFIGI_URL, { method: 'POST', headers: h, body: JSON.stringify(jobs) });
  let body = null;
  try { body = await res.json(); } catch (e) { body = null; }
  return { status: res.status, ok: res.ok, body };
}
// Eén regel per ISIN: { d: dag, name, type, fund, us: Amerikaanse ticker of null, de: Duitse ticker of null, ex: [[beurscode, ticker], …] }
// of { d, none: true }. De Duitse ticker (samengesteld GR, anders Xetra, Frankfurt of München) is ook die van gettex: de site
// toont daarmee de live grafiek van TradingView in de snelle modus.
function figiRecord(item, day) {
  const data = item && Array.isArray(item.data) ? item.data : null;
  if (!data || !data.length) return { d: day, none: true };
  const seen = new Set(), ex = [];
  data.forEach((x) => { const k = x.exchCode + ':' + x.ticker; if (x.exchCode && x.ticker && !seen.has(k) && ex.length < 16) { seen.add(k); ex.push([String(x.exchCode), String(x.ticker)]); } });
  const usRow = data.find((x) => x.exchCode === 'US') || data.find((x) => FIGI_US.has(x.exchCode));
  const deRow = ['GR', 'GY', 'GF', 'GM'].map((c) => data.find((x) => x.exchCode === c && x.ticker)).find(Boolean);
  return { d: day, de: deRow && /^[A-Z0-9]{1,8}$/i.test(deRow.ticker) ? String(deRow.ticker).toUpperCase() : null, name: String(data[0].name || '').slice(0, 80) || null, type: String(data[0].securityType2 || data[0].securityType || '').slice(0, 40) || null,
    fund: data.some(figiIsFund), us: usRow && usRow.ticker ? String(usRow.ticker).replace('/', '-').toUpperCase() : null, ex };
}
async function figiTask(env) {
  let pe = {}, map = {};
  try { pe = JSON.parse((await getKv(env, 'pos_extra')) || '{}'); } catch (e) { pe = {}; }
  try { map = JSON.parse((await getKv(env, 'figi')) || '{}'); } catch (e) { map = {}; }
  const today = parts(new Date()).day;
  const isins = [...new Set(Object.values(pe).map((x) => x && x.isin).filter((x) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(String(x || ''))))];
  // CUSIP's van de grootste posities uit de 13F-opgaven (bekende pies): sleutel "C:" + CUSIP
  const cus = await f13Cusips(env);
  const keys = isins.concat(cus.map((c) => 'C:' + c));
  const todo = keys.filter((i) => figiStale(map[i], today)).sort((a, b) => (map[a] ? 1 : 0) - (map[b] ? 1 : 0));
  let calls = 0;
  if (todo.length && !(await srcDown(env, 'openfigi'))) {
    const batch = todo.slice(0, env.OPENFIGI_KEY ? 100 : 10);
    calls = 1;
    const r = await figiMap(env.OPENFIGI_KEY, batch.map((i) => (i.startsWith('C:') ? { idType: 'ID_CUSIP', idValue: i.slice(2) } : { idType: 'ID_ISIN', idValue: i })));
    if (r.status === 429) { await srcFail(env, 'openfigi', 'OpenFIGI-limiet (per minuut)', true); return calls; }
    if (r.status === 401 || r.status === 403) {
      await srcFail(env, 'openfigi', 'OpenFIGI weigert de sleutel (' + r.status + ')');
      await noteExtError(env, 'openfigi', 'OpenFIGI weigert de sleutel (' + r.status + '); zonder sleutel werkt het ook, alleen trager.');
      return calls;
    }
    if (!r.ok || !Array.isArray(r.body)) { await srcFail(env, 'openfigi', 'OpenFIGI gaf ' + r.status); return calls; }
    await srcOk(env, 'openfigi');
    await noteExtError(env, 'openfigi', null);
    batch.forEach((i, k) => { map[i] = figiRecord(r.body[k], today); });
    // ISIN's die je niet meer hebt, na een half jaar opruimen
    Object.keys(map).forEach((i) => { if (!keys.includes(i) && dayGap(today, map[i].d) > 180) delete map[i]; });
    await setKv(env, 'figi', JSON.stringify(map));
  }
  // Ook als er niets op te vragen was: een nieuwe opgave kan CUSIP's hebben die al bekend zijn
  if (cus.length) await f13Tickers(env, map);
  // Per ticker (en het symbool dat de bronnen gebruiken) de korte vorm voor de rest van de Worker en de site
  const bySym = {};
  Object.entries(pe).forEach(([tk, x]) => {
    const f = x && x.isin && map[x.isin];
    if (!f) return;
    const v = f.none ? { none: true } : { us: f.us, de: f.de || null, fund: !!f.fund, type: f.type, name: f.name, ex: f.ex.map((e) => e[0]).filter((c, k, a) => a.indexOf(c) === k).slice(0, 8) };
    bySym[tk] = v;
    if (SYMBOL_MAP[tk]) bySym[SYMBOL_MAP[tk]] = v;
  });
  await setKv(env, 'figi_sym', JSON.stringify(bySym));
  return calls;
}
// Moet de figi-taak vandaag draaien? (een ISIN of 13F-CUSIP zonder regel of met een regel van 30 dagen of ouder)
async function figiDue(env) {
  let pe = {}, map = {};
  try { pe = JSON.parse((await getKv(env, 'pos_extra')) || '{}'); } catch (e) { pe = {}; }
  try { map = JSON.parse((await getKv(env, 'figi')) || '{}'); } catch (e) { map = {}; }
  const today = parts(new Date()).day;
  return Object.values(pe).some((x) => x && x.isin && figiStale(map[x.isin], today)) || (await f13Cusips(env)).some((c) => figiStale(map['C:' + c], today));
}
// CUSIP's van de grootste posities in de 13F-opgaven die je volgt (kv f13)
async function f13Cusips(env) {
  let f = {};
  try { f = JSON.parse((await getKv(env, 'f13')) || '{}'); } catch (e) { f = {}; }
  return [...new Set((f.funds || []).flatMap((x) => (x.top || []).map((t) => t.cusip)).filter((c) => /^[A-Z0-9]{9}$/.test(String(c || ''))))];
}
// De Amerikaanse ticker bij elke 13F-positie zetten (voor de bekende pies op de site); alleen schrijven als er iets verandert
async function f13Tickers(env, map) {
  let f = {};
  try { f = JSON.parse((await getKv(env, 'f13')) || '{}'); } catch (e) { return; }
  let changed = false;
  (f.funds || []).forEach((x) => (x.top || []).forEach((t) => {
    const r = t.cusip && map['C:' + t.cusip];
    const tk = r && !r.none && r.us ? r.us : null;
    if (tk && t.tk !== tk) { t.tk = tk; changed = true; }
  }));
  if (changed) await setKv(env, 'f13', JSON.stringify(f));
}
// Opnieuw vragen: geen regel, een regel van 30 dagen of ouder, of een oude regel van voor de Duitse ticker
const figiStale = (f, today) => !f || dayGap(today, f.d) >= FIGI_MAX_AGE_DAYS || (!f.none && !('de' in f));
async function figiSyms(env) {
  if (env._figiSym) return env._figiSym;
  let m = {};
  try { m = JSON.parse((await getKv(env, 'figi_sym')) || '{}'); } catch (e) { m = {}; }
  env._figiSym = m;
  return m;
}
// Amerikaanse ticker voor de Amerikaanse bronnen, of null als het effect (volgens OpenFIGI) niet in de VS noteert.
// Zonder OpenFIGI-gegevens (volglijst, nieuwe positie, schakelaar uit) blijft de oude regel: alleen de vorm van het symbool.
async function usTicker(env, sym) {
  if (!usSym(sym)) return null;
  const f = (await figiSyms(env))[sym];
  if (!f || f.none) return sym;
  return f.us && usSym(f.us) ? f.us : null;
}

// Bedrijfsnaam voor een zoekvraag: uit het profiel (FMP, Finnhub of Polygon), anders uit OpenFIGI
async function nameOf(env, tk, sym) {
  const prof = await env.DB.prepare('SELECT data FROM ext_profile WHERE symbol = ?').bind(sym).first().catch(() => null);
  try { const n = prof && JSON.parse(prof.data).name; if (n) return n; } catch (e) { /* geen profiel */ }
  const f = (await figiSyms(env))[tk] || (await figiSyms(env))[sym];
  return f && f.name ? f.name : null;
}

// ---------- GDELT DOC 2.0: nieuws zonder sleutel, als laatste reserve vóór Alpha Vantage ----------
// GDELT volgt nieuwssites wereldwijd en is vrij te gebruiken; het vraagt hoogstens één verzoek per 5 seconden. De Worker
// doet er daarom hoogstens één per stap. Geen stemming per aandeel: alleen koppen, bron en link.
const GDELT_DOC = 'https://api.gdeltproject.org/api/v2/doc/doc';
// Zoekterm voor een bedrijf: de naam zonder rechtsvorm, als vaste woordgroep (een ticker alleen geeft te veel ruis)
function gdeltName(name) {
  const n = String(name || '').replace(/\([^)]*\)/g, ' ')
    .replace(/\b(incorporated|inc|corporation|corp|company|co|limited|ltd|plc|n\.?v|s\.?a|a\.?g|se|holdings?|group|class\s+[a-c]|the|adr|ord|shares?)\b\.?/gi, ' ')
    .replace(/[^\p{L}\p{N}&' .-]/gu, ' ').replace(/\s+/g, ' ').trim();
  return n.length >= 4 ? n.slice(0, 60) : null;
}
const gdeltWhen = (x) => { const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(String(x || '')); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN; };
// null = niet geprobeerd of mislukt, { busy } = deze stap al een verzoek, anders een lijst (mogelijk leeg)
async function gdeltNews(env, query) {
  if (env._gdelt === false) return null;
  if (env._gdeltN) return { busy: true };
  if (await srcDown(env, 'gdelt')) return null;
  env._gdeltN = 1;
  const res = await fetch(GDELT_DOC + '?query=' + encodeURIComponent(query) + '&mode=ArtList&format=json&maxrecords=50&timespan=10d&sort=DateDesc', { headers: { Accept: 'application/json' } });
  const txt = await res.text().catch(() => '');
  if (res.status === 429 || /limit requests|one every \d+ seconds/i.test(txt.slice(0, 300))) { await srcFail(env, 'gdelt', 'GDELT: te veel verzoeken', true); return null; }
  if (!res.ok) { await srcFail(env, 'gdelt', 'GDELT gaf ' + res.status); return null; }
  let b = null;
  try { b = JSON.parse(txt || '{}'); } catch (e) { await srcFail(env, 'gdelt', 'GDELT: ' + txt.replace(/\s+/g, ' ').slice(0, 100)); return null; }
  await srcOk(env, 'gdelt');
  await noteExtError(env, 'gdelt', null);
  return (Array.isArray(b && b.articles) ? b.articles : []).map((a) => ({ t: gdeltWhen(a.seendate), headline: String(a.title || '').slice(0, 220), summary: '',
    source: String(a.domain || '').slice(0, 60), url: a.url || '', related: '', tone: null }))
    .filter((x) => isFinite(x.t) && x.headline && /^https:\/\//.test(x.url)).sort((a, c) => c.t - a.t);
}

// Branche (SIC-code van de SEC) naar de sectornamen die de site gebruikt; grof, alleen voor de reserve
function sicSector(code) {
  const c = Number(code);
  if (!c) return null;
  const inR = (a, b) => c >= a && c <= b;
  if (inR(1311, 1389) || inR(2900, 2999)) return 'Energy';
  if (inR(2830, 2836) || inR(3841, 3851) || inR(8000, 8099)) return 'Healthcare';
  if (inR(3570, 3579) || inR(3600, 3699) || inR(7370, 7379)) return 'Technology';
  if (inR(4800, 4899) || inR(2710, 2799) || inR(7810, 7819)) return 'Communication Services';
  if (inR(4900, 4999)) return 'Utilities';
  if (inR(6500, 6553) || c === 6798) return 'Real Estate';
  if (inR(6000, 6799)) return 'Financial Services';
  if (inR(2000, 2199) || inR(5400, 5499)) return 'Consumer Defensive';
  if (inR(2200, 2399) || inR(3710, 3716) || inR(5200, 5999) || inR(7000, 7099)) return 'Consumer Cyclical';
  if (inR(1000, 1299) || inR(1400, 1499) || inR(2800, 2899) || inR(3300, 3399)) return 'Basic Materials';
  if (inR(1500, 1799) || inR(3400, 3569) || inR(3720, 3729) || inR(3810, 3829) || inR(4000, 4799) || inR(5000, 5199)) return 'Industrials';
  return null;
}
// Profiel in dezelfde vorm als bij FMP, uit Polygon (ticker overview); zonder koers, beta en jaarbereik
async function profileFromPolygon(env, sym) {
  const us = env.POLYGON_KEY ? await usTicker(env, sym) : null;
  if (!us || (await srcDown(env, 'polygon'))) return null;
  const r = await polyGet(env, '/v3/reference/tickers/' + encodeURIComponent(polySym(us)));
  const p = r.body && r.body.results;
  if (!p || !p.name) return r.busy ? { busy: true } : null;
  return {
    symbol: sym, name: p.name, price: null, currency: String(p.currency_name || 'usd').toUpperCase(), marketCap: numOrNull(p.market_cap),
    beta: null, lastDividend: null, range: null, change: null, sector: sicSector(p.sic_code), industry: p.sic_description || null,
    exchange: p.primary_exchange || null, country: p.locale === 'us' ? 'US' : null, employees: numOrNull(p.total_employees), ipoDate: p.list_date || null,
    isEtf: p.type === 'ETF', website: p.homepage_url || null, cik: p.cik || null, source: 'Polygon',
  };
}

// ---------- SEC: kwartaalwinst per aandeel en insiderhandel (Form 4), zonder sleutel ----------
async function secCikOf(env, sym) {
  let ciks = {};
  try { ciks = JSON.parse((await getKv(env, 'sec_cik')) || '{}'); } catch (e) { ciks = {}; }
  if (ciks[sym]) return String(ciks[sym]).padStart(10, '0');
  let list = [];
  try { list = JSON.parse((await getBig(env, 'companies')) || '[]'); } catch (e) { list = []; }
  const alt = sym.replace('-', '.');
  const hit = list.find((x) => x[0] === sym || x[0] === alt);
  return hit && hit[2] ? String(hit[2]).padStart(10, '0') : null;
}
// Kwartaalcijfers (verwaterde winst per aandeel) uit de XBRL-gegevens: alleen werkelijk, geen verwachting
function quarterlyEps(concept) {
  const u = concept && concept.units && (concept.units['USD/shares'] || Object.values(concept.units)[0]);
  if (!Array.isArray(u)) return null;
  const by = new Map();
  u.forEach((x) => { if (/^CY\d{4}Q[1-4]$/.test(x.frame || '') && isFinite(Number(x.val)) && x.end) by.set(x.frame, { period: x.end, actual: Number(x.val), estimate: null, pct: null }); });
  const rows = [...by.values()].sort((a, c) => c.period.localeCompare(a.period)).slice(0, 4);
  return rows.length ? rows : null;
}
// Waarde binnen een element van een Form 4 (<tag> ... <value>x</value> ... </tag>)
const f4Val = (block, tag) => {
  const m = new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'i').exec(block);
  const v = m && /<value>([^<]*)<\/value>/i.exec(m[1]);
  return v ? v[1].trim() : '';
};
function parseForm4(txt) {
  const name = xmlTag(txt, 'rptOwnerName');
  return (txt.match(/<nonDerivativeTransaction>[\s\S]*?<\/nonDerivativeTransaction>/gi) || []).map((b) => {
    const sh = numOrNull(f4Val(b, 'transactionShares')), d = f4Val(b, 'transactionAcquiredDisposedCode') === 'D';
    return { name, date: f4Val(b, 'transactionDate').slice(0, 10), code: xmlTag(b, 'transactionCode') || null,
      change: sh == null ? null : d ? -sh : sh, price: numOrNull(f4Val(b, 'transactionPricePerShare')), shares: numOrNull(f4Val(b, 'sharesOwnedFollowingTransaction')) };
  }).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.date));
}
const SEC_FORM4_MAX = 6;
// Insidertransacties van de laatste 6 maanden uit de Form 4-meldingen (hoogstens 6 meldingen per keer)
async function secInsider(env, cik) {
  const H = { 'User-Agent': 'investment-tracker (' + env.SEC_CONTACT + ')', Accept: 'application/json' };
  let calls = 1;
  const sub = await getJson('https://data.sec.gov/submissions/CIK' + cik + '.json', H);
  if (sub.status === 403) throw new Error('SEC weigerde (403); controleer het contactadres');
  const f = sub.ok && sub.body && sub.body.filings && sub.body.filings.recent;
  if (!f || !Array.isArray(f.form)) return { calls, list: null };
  const from = ymdUTC(Date.now() - 180 * 864e5);
  const idx = [];
  for (let i = 0; i < f.form.length && idx.length < SEC_FORM4_MAX; i++) if (f.form[i] === '4' && (f.filingDate[i] || '') >= from) idx.push(i);
  const list = [];
  for (const i of idx) {
    const doc = String((f.primaryDocument && f.primaryDocument[i]) || '').replace(/^xsl[^/]*\//i, '');
    if (!/\.xml$/i.test(doc)) continue;
    calls++;
    const res = await fetch('https://www.sec.gov/Archives/edgar/data/' + Number(cik) + '/' + String(f.accessionNumber[i]).replace(/-/g, '') + '/' + doc, { headers: { 'User-Agent': H['User-Agent'] } });
    if (!res.ok) continue;
    list.push(...parseForm4(await res.text()));
  }
  return { calls, list: list.filter((x) => x.date >= from).sort((a, c) => c.date.localeCompare(a.date)).slice(0, 25) };
}

// ---------- Aanvulling voor Finnhub zonder Alpha Vantage ----------
// Eerst de bronnen met ruime limieten: nieuws en stemming via Polygon of Marketaux, kwartaalwinst en insiderhandel
// uit de SEC-meldingen, analisten en koersdoel via FMP (hoogstens één keer per week per aandeel). Wat daarna
// nog ontbreekt, vult de av-taak aan binnen het kleine dagbudget van Alpha Vantage.
// env._gdelt zet de planning en de marktstap uit de schakelaar 'gdelt' (GDELT heeft geen sleutel)
const altKeys = (env) => !!(env.POLYGON_KEY || env.MARKETAUX_KEY || env.SEC_CONTACT || env.FMP_KEY || env._gdelt);
const OPINION_EVERY_DAYS = 7;
// Vandaag al door een andere reserve gevuld: Alpha Vantage hoeft dit onderdeel niet meer
const altFresh = (prev, k) => !!(prev.src && prev.src[k] && prev.src[k] !== 'av' && (prev.altAt || '').slice(0, 10) === isoLocal(Date.now()).slice(0, 10));

async function altTask(env, tk) {
  const sym = SYMBOL_MAP[tk] || tk;
  let prev = {};
  try { prev = JSON.parse((await getKv(env, 'rs_' + tk)) || '{}'); } catch (e) { prev = {}; }
  const fhOn = !!env.FINNHUB_KEY && !(await srcDown(env, 'finnhub'));
  const need = avNeeds(prev, fhOn).filter((k) => !altFresh(prev, k));
  if (!need.length) return 0;
  const out = Object.assign({}, prev, { symbol: sym });
  const src = Object.assign({}, prev.src || {});
  const got = new Set();
  const set = (k, v, s) => { if (v != null && need.includes(k)) { out[k] = v; src[k] = s; got.add(k); } };
  let calls = 0;
  // Nieuws en stemming: Polygon (geeft per bericht de stemming over dit aandeel), anders Marketaux
  if (need.includes('news') || need.includes('sent')) {
    let items = null, from = null;
    const usSymNow = await usTicker(env, sym);
    if (env.POLYGON_KEY && usSymNow && !(await srcDown(env, 'polygon'))) {
      const r = await polyGet(env, '/v2/reference/news?ticker=' + encodeURIComponent(polySym(usSymNow)) + '&published_utc.gte=' + ymdUTC(Date.now() - 10 * 864e5) + '&order=desc&sort=published_utc&limit=50');
      // Stap vol: liever later via Polygon dan nu het kleine budget van Marketaux gebruiken
      if (r.busy) throw new Error('Polygon: stap vol');
      calls++;
      if (r.body && Array.isArray(r.body.results)) { items = polyNewsItems(r.body.results, polySym(usSymNow)); from = 'polygon'; }
    }
    if (!items && env.MARKETAUX_KEY) {
      const list = await mxNews(env, usSymNow || sym);
      if (list) { calls++; items = list; from = 'marketaux'; }
    }
    // GDELT (geen sleutel): zoeken op de bedrijfsnaam; geeft geen stemming, dus alleen het nieuws
    if (!items && need.includes('news') && env._gdelt) {
      const q = gdeltName(await nameOf(env, tk, sym));
      if (q) {
        const list = await gdeltNews(env, '"' + q + '" (sourcelang:english OR sourcelang:dutch)');
        // Stap vol en nog niets anders geprobeerd: liever in een volgende stap dan Alpha Vantage laten invallen
        if (list && list.busy) { if (!calls) throw new Error('GDELT: stap vol'); }
        else if (list) { calls++; items = list; from = 'gdelt'; }
      }
    }
    if (items) {
      set('news', items.filter((x) => x.t >= Date.now() - 10 * 864e5).slice(0, 6).map((x) => ({ t: x.t, headline: x.headline, source: x.source, url: x.url })), from);
      const week = items.filter((x) => x.t >= Date.now() - 7 * 864e5);
      const pos = week.filter((x) => x.tone === 1).length, neg = week.filter((x) => x.tone === -1).length;
      if (pos + neg && from !== 'gdelt') set('sent', { bull: pos / (pos + neg), bear: neg / (pos + neg), score: null, sector: null, articles: week.length, buzz: null }, from);
      try { await storeNews(env, tk, items.map((x) => ({ headline: x.headline, url: x.url, datetime: Math.floor(x.t / 1000), source: x.source, summary: x.summary })), 100); } catch (e) { console.error('nieuwsarchief', e); }
    }
  }
  // Kwartaalwinst en insiderhandel uit de SEC-meldingen (alleen bedrijven die bij de SEC rapporteren)
  const secSym = (need.includes('eps') || need.includes('insider')) && env.SEC_CONTACT ? await usTicker(env, sym) : null;
  if (secSym) {
    const cik = (await secCikOf(env, sym)) || (secSym !== sym ? await secCikOf(env, secSym) : null);
    if (cik) {
      if (need.includes('eps')) {
        calls++;
        const r = await getJson('https://data.sec.gov/api/xbrl/companyconcept/CIK' + cik + '/us-gaap/EarningsPerShareDiluted.json', { 'User-Agent': 'investment-tracker (' + env.SEC_CONTACT + ')', Accept: 'application/json' });
        if (r.status === 403) throw new Error('SEC weigerde (403); controleer het contactadres');
        if (r.ok) set('eps', quarterlyEps(r.body), 'sec');
      }
      if (need.includes('insider')) {
        const r = await secInsider(env, cik);
        calls += r.calls;
        if (r.list) {
          set('insider', r.list, 'sec');
          try { await alertInsider(env, tk, prev.insider, r.list); } catch (e) { console.error('meldingen', e); }
        }
      }
    }
  }
  // Analisten en koersdoel via FMP, als het abonnement dat geeft (anders onthouden en niet meer vragen)
  const opinionOld = !prev.fmpOpAt || dayGap(isoLocal(Date.now()), prev.fmpOpAt) >= OPINION_EVERY_DAYS;
  if ((need.includes('rec') || need.includes('target')) && env.FMP_KEY && opinionOld && !(await srcDown(env, 'fmp')) && (await getKv(env, 'fmp_opinion_denied')) !== '1') {
    try {
      const today = isoLocal(Date.now()).slice(0, 10);
      if (need.includes('rec')) {
        calls++;
        const g = (await fmp(env, '/grades-consensus?symbol=' + encodeURIComponent(sym)))[0];
        const rec = g ? { period: today.slice(0, 7) + '-01', sb: numOrNull(g.strongBuy), b: numOrNull(g.buy), h: numOrNull(g.hold), s: numOrNull(g.sell), ss: numOrNull(g.strongSell) } : null;
        if (rec && [rec.sb, rec.b, rec.h, rec.s, rec.ss].some((x) => x)) {
          const hist = (src.rec === 'fmp' && Array.isArray(prev.rec) ? prev.rec : []).filter((r) => r.period !== rec.period);
          set('rec', [rec].concat(hist).slice(0, 6), 'fmp');
        }
      }
      if (need.includes('target')) {
        calls++;
        const t = (await fmp(env, '/price-target-consensus?symbol=' + encodeURIComponent(sym)))[0];
        if (t && numOrNull(t.targetConsensus) > 0) set('target', { mean: numOrNull(t.targetConsensus), median: numOrNull(t.targetMedian), high: numOrNull(t.targetHigh), low: numOrNull(t.targetLow), updated: today }, 'fmp');
      }
      out.fmpOpAt = today;
    } catch (e) {
      if (/402|403/.test(e.message)) await setKv(env, 'fmp_opinion_denied', '1');
      else if (!/limiet/.test(e.message)) throw e;
    }
  }
  if (!calls) return 0;
  out.src = src;
  out.altAt = isoLocal(Date.now());
  if (!prev.updated) out.updated = out.altAt;
  noteOpinionDay(prev, out, ymdUTC(Date.now()));
  await setKv(env, 'rs_' + tk, JSON.stringify(out));
  if (got.size && env.FINNHUB_KEY && !fhOn) {
    const names = { polygon: 'Polygon', marketaux: 'Marketaux', sec: 'SEC', fmp: 'FMP', gdelt: 'GDELT' };
    await srcBackup(env, 'finnhub', [...new Set([...got].map((k) => names[src[k]]))].join(', ') + ' (nieuws en analisten)');
  }
  return calls;
}

// Koershistorie als FMP niets geeft: Twelve Data, Tiingo, Polygon en als laatste Alpha Vantage.
// st houdt per stap bij hoeveel er al gebruikt is. Geeft { rows, src }, { wait: true } (later opnieuw) of { none: true }.
async function eodBackup(env, sym, st) {
  let busy = false;
  if (env.TWELVEDATA_KEY && !(await srcDown(env, 'twelvedata'))) {
    if (st.td < 6) {
      st.td++; st.calls++;
      let rows = null;
      try { rows = await twelveDaily(env, sym); } catch (e) { rows = null; }
      if (rows && rows.length) return { rows, src: 'Twelve Data' };
    } else busy = true;
  }
  if (env.TIINGO_KEY) {
    const rows = await tiingoDaily(env, sym);
    if (rows) st.calls++;
    if (rows && rows.length) return { rows, src: 'Tiingo' };
  }
  if (env.POLYGON_KEY) {
    const rows = await polyDaily(env, sym);
    if (rows && rows.busy) busy = true;
    else if (rows) { st.calls++; if (rows.length) return { rows, src: 'Polygon' }; }
  }
  if (env.ALPHAVANTAGE_KEY) {
    if (!st.av && (await avCount(env, 0)) > 4) {
      st.av = true; st.calls++;
      const rows = await avDaily(env, sym);
      if (rows && rows.length) return { rows, src: 'Alpha Vantage' };
    } else busy = true;
  }
  return busy ? { wait: true } : { none: true };
}
const eodBackupKeys = (env) => !!(env.TWELVEDATA_KEY || env.TIINGO_KEY || env.POLYGON_KEY || env.ALPHAVANTAGE_KEY);

// ---------- Nieuwsarchief: berichten per aandeel bewaren en een jaar terug aanvullen (Finnhub) ----------
const NEWS_KEEP_DAYS = 400;
async function ensureNewsTable(env) {
  if ((await getKv(env, 'news_schema')) === '1') return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS news_hist (tk TEXT NOT NULL, t INTEGER NOT NULL, headline TEXT NOT NULL, source TEXT, url TEXT NOT NULL, summary TEXT, PRIMARY KEY (tk, url))'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS news_hist_t ON news_hist (t)'),
  ]);
  await setKv(env, 'news_schema', '1');
}
// Hoogstens `cap` berichten, gelijkmatig over de periode verdeeld (drukke aandelen hebben honderden berichten per maand)
function newsRows(list, cap) {
  const ok = (Array.isArray(list) ? list : []).filter((n) => n && n.headline && /^https:\/\//.test(n.url || '') && n.datetime).sort((a, c) => c.datetime - a.datetime);
  if (ok.length <= cap) return ok;
  const out = [];
  const step = ok.length / cap;
  for (let i = 0; i < cap; i++) out.push(ok[Math.floor(i * step)]);
  return out;
}
async function storeNews(env, tk, list, cap) {
  const rows = newsRows(list, cap || 150);
  if (!rows.length) return 0;
  await ensureNewsTable(env);
  const st = env.DB.prepare('INSERT OR IGNORE INTO news_hist (tk, t, headline, source, url, summary) VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < rows.length; i += 50) {
    await env.DB.batch(rows.slice(i, i + 50).map((n) => st.bind(tk, n.datetime * 1000, String(n.headline).slice(0, 220), String(n.source || '').slice(0, 60), String(n.url).slice(0, 500), String(n.summary || '').slice(0, 300))));
  }
  return rows.length;
}
// Eén maand ouder nieuws voor één aandeel; na een jaar is dat aandeel klaar
async function newsHistTask(env, tk) {
  if (!env.FINNHUB_KEY) return 0;
  let cur = {};
  try { cur = JSON.parse((await getKv(env, 'news_hist_cur')) || '{}'); } catch (e) { cur = {}; }
  if (cur[tk] === 'klaar') return 0;
  // Twee keer dezelfde taak kan geen dubbele berichten geven (INSERT OR IGNORE op tk + url) en de teller
  // loopt alleen verder terug in de tijd, tot een jaar; daarna doet de taak niets meer (idee 155).
  const to = cur[tk] || ymdUTC(Date.now() - 9 * 864e5);
  const fromMs = Date.parse(to + 'T00:00:00Z') - 30 * 864e5;
  const from = ymdUTC(fromMs);
  const sym = SYMBOL_MAP[tk] || tk;
  const r = await getJson(FINNHUB_BASE + '/company-news?symbol=' + encodeURIComponent(sym) + '&from=' + from + '&to=' + to + '&token=' + encodeURIComponent(env.FINNHUB_KEY));
  if (r.status === 429) throw new Error('Finnhub-limiet bereikt');
  if (r.status === 401 || r.status === 403) { cur[tk] = 'klaar'; await setKv(env, 'news_hist_cur', JSON.stringify(cur)); return 1; }
  if (!r.ok) return 1;
  await storeNews(env, tk, r.body, 150);
  cur[tk] = fromMs < Date.now() - 365 * 864e5 ? 'klaar' : from;
  await setKv(env, 'news_hist_cur', JSON.stringify(cur));
  return 1;
}
// Ouder nieuws voor de site: per aandeel of alles, nieuwste eerst, in blokken
async function newsArchive(env, q) {
  await ensureNewsTable(env);
  const before = Number(q.get('before')) || Date.now() + 864e5;
  const limit = Math.max(1, Math.min(100, Number(q.get('limit')) || 40));
  const tk = String(q.get('tk') || '').toUpperCase().replace(/[^A-Z0-9.\-]/g, '').slice(0, 15);
  const sql = 'SELECT tk, t, headline, source, url, summary FROM news_hist WHERE t < ?' + (tk ? ' AND tk = ?' : '') + ' ORDER BY t DESC LIMIT ?';
  const { results } = await (tk ? env.DB.prepare(sql).bind(before, tk, limit + 1) : env.DB.prepare(sql).bind(before, limit + 1)).all();
  let cur = {};
  try { cur = JSON.parse((await getKv(env, 'news_hist_cur')) || '{}'); } catch (e) { cur = {}; }
  const busy = Object.values(cur).some((v) => v !== 'klaar');
  return { items: results.slice(0, limit), more: results.length > limit, filling: busy };
}

// Mening van analisten door de tijd: alleen een regel als aantallen of koersdoel veranderen, zodat de lijst klein blijft.
// Regel: [dag, sterk kopen, kopen, aanhouden, verkopen, sterk verkopen, gemiddeld koersdoel]; de stand op een dag is de laatste regel ervoor.
function noteOpinionDay(prev, out, day) {
  const r = Array.isArray(out.rec) && out.rec[0] ? out.rec[0] : null;
  const t = out.target && isFinite(Number(out.target.mean)) && Number(out.target.mean) > 0 ? Number(out.target.mean) : null;
  const h = (Array.isArray(prev.recHist) ? prev.recHist : []).filter((x) => Array.isArray(x) && x[0] < day);
  if (!r && t == null) { if (h.length) out.recHist = h; return; }
  const row = [day, r ? r.sb : null, r ? r.b : null, r ? r.h : null, r ? r.s : null, r ? r.ss : null, t];
  const last = h[h.length - 1];
  if (!last || row.slice(1).some((v, i) => v !== last[i + 1])) h.push(row);
  out.recHist = h.slice(-80);
}

async function finnhubTask(env, tk) {
  if (!env.FINNHUB_KEY) return 0;
  const sym = SYMBOL_MAP[tk] || tk;
  let denied = [];
  try { denied = JSON.parse((await getKv(env, 'fh_denied')) || '[]'); } catch (e) { denied = []; }
  const today = ymdUTC(Date.now());
  const q = (path) => FINNHUB_BASE + path + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(env.FINNHUB_KEY);
  const parts2 = {
    news: '/company-news?symbol=' + sym + '&from=' + ymdUTC(Date.now() - 10 * 864e5) + '&to=' + today,
    rec: '/stock/recommendation?symbol=' + sym,
    eps: '/stock/earnings?symbol=' + sym + '&limit=4',
    insider: '/stock/insider-transactions?symbol=' + sym + '&from=' + ymdUTC(Date.now() - 180 * 864e5) + '&to=' + today,
    target: '/stock/price-target?symbol=' + sym,
    sent: '/news-sentiment?symbol=' + sym,
  };
  let prev = {};
  try { prev = JSON.parse((await getKv(env, 'rs_' + tk)) || '{}'); } catch (e) { prev = {}; }
  const out = Object.assign({}, prev, { symbol: sym, updated: isoLocal(Date.now()) });
  let calls = 0;
  for (const [k, path] of Object.entries(parts2)) {
    if (denied.includes(k)) continue;
    calls++;
    const r = await getJson(q(path));
    if (r.status === 401) { await noteExtError(env, 'finnhub', 'Finnhub-sleutel ongeldig (401).'); throw new Error('Finnhub-sleutel ongeldig'); }
    if (r.status === 429) throw new Error('Finnhub-limiet bereikt');
    if (r.status === 403) { denied.push(k); await setKv(env, 'fh_denied', JSON.stringify(denied)); continue; }
    if (!r.ok) continue;
    const b = r.body;
    // Finnhub levert dit onderdeel weer zelf: de aanvulling van Alpha Vantage vervalt
    if (out.src && out.src[k]) { out.src = Object.assign({}, out.src); delete out.src[k]; }
    if (k === 'news') {
      out.news = (Array.isArray(b) ? b : []).filter((n) => n.headline && /^https:\/\//.test(String(n.url || ''))).sort((a, c) => c.datetime - a.datetime).slice(0, 6)
        .map((n) => ({ t: n.datetime * 1000, headline: String(n.headline).slice(0, 220), source: n.source || '', url: n.url }));
      // Alles bewaren in het archief, niet alleen de nieuwste zes
      try { await storeNews(env, tk, b, 100); } catch (e) { console.error('nieuwsarchief', e); }
      try { await flashFromList(env, tk, b, Date.now()); } catch (e) { console.error('nieuwslijst', e); }
    } else if (k === 'rec') {
      out.rec = (Array.isArray(b) ? b : []).slice(0, 6).map((x) => ({ period: x.period, sb: x.strongBuy, b: x.buy, h: x.hold, s: x.sell, ss: x.strongSell }));
    } else if (k === 'eps') {
      out.eps = (Array.isArray(b) ? b : []).slice(0, 4).map((x) => ({ period: x.period, actual: numOrNull(x.actual), estimate: numOrNull(x.estimate), pct: numOrNull(x.surprisePercent) }));
    } else if (k === 'insider') {
      const list = (b && Array.isArray(b.data) ? b.data : []).filter((x) => x.transactionDate);
      list.sort((a, c) => c.transactionDate.localeCompare(a.transactionDate));
      out.insider = list.slice(0, 25).map((x) => ({ name: x.name, date: x.transactionDate, code: x.transactionCode, change: numOrNull(x.change), price: numOrNull(x.transactionPrice), shares: numOrNull(x.share) }));
      try { await alertInsider(env, tk, prev.insider, out.insider); } catch (e) { console.error('meldingen', e); }
    } else if (k === 'target') {
      out.target = b && isFinite(Number(b.targetMean)) && Number(b.targetMean) > 0 ? { mean: numOrNull(b.targetMean), median: numOrNull(b.targetMedian), high: numOrNull(b.targetHigh), low: numOrNull(b.targetLow), updated: b.lastUpdated || null } : null;
    } else if (k === 'sent') {
      out.sent = b && b.sentiment ? { bull: numOrNull(b.sentiment.bullishPercent), bear: numOrNull(b.sentiment.bearishPercent), score: numOrNull(b.companyNewsScore),
        sector: numOrNull(b.sectorAverageNewsScore), articles: b.buzz ? numOrNull(b.buzz.articlesInLastWeek) : null, buzz: b.buzz ? numOrNull(b.buzz.buzz) : null } : null;
    }
  }
  out.denied = denied;
  // Koersdoel-geschiedenis (één per week), zodat de site later kan nagaan of koersdoelen uitkwamen
  if (out.target && isFinite(out.target.mean)) {
    const th = Array.isArray(prev.targetHist) ? prev.targetHist.slice() : [];
    const last = th[th.length - 1];
    if (!last || last.d <= ymdUTC(Date.now() - 6 * 864e5)) th.push({ d: today, mean: out.target.mean });
    out.targetHist = th.slice(-60);
  }
  noteOpinionDay(prev, out, today);
  try { await alertRatings(env, tk, out); } catch (e) { console.error('meldingen', e); }
  await setKv(env, 'rs_' + tk, JSON.stringify(out));
  await noteExtError(env, 'finnhub', null);
  return calls;
}

const SEC_TAGS = {
  rev: [['us-gaap', 'RevenueFromContractWithCustomerExcludingAssessedTax'], ['us-gaap', 'Revenues'], ['us-gaap', 'SalesRevenueNet'], ['ifrs-full', 'Revenue']],
  net: [['us-gaap', 'NetIncomeLoss'], ['ifrs-full', 'ProfitLossAttributableToOwnersOfParent'], ['ifrs-full', 'ProfitLoss']],
  op: [['us-gaap', 'OperatingIncomeLoss'], ['ifrs-full', 'ProfitLossFromOperatingActivities']],
  eps: [['us-gaap', 'EarningsPerShareDiluted'], ['ifrs-full', 'DilutedEarningsPerShare']],
  // Aantal aandelen, vrije kasstroom en schuld (ideeën 119 en 120); zie cijfers.js
  shr: [['us-gaap', 'WeightedAverageNumberOfDilutedSharesOutstanding'], ['ifrs-full', 'AdjustedWeightedAverageShares']],
  ocf: [['us-gaap', 'NetCashProvidedByUsedInOperatingActivities'], ['ifrs-full', 'CashFlowsFromUsedInOperatingActivities']],
  capex: [['us-gaap', 'PaymentsToAcquirePropertyPlantAndEquipment'], ['us-gaap', 'PaymentsToAcquireProductiveAssets'], ['ifrs-full', 'PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities']],
  debt: [['us-gaap', 'LongTermDebt'], ['us-gaap', 'LongTermDebtNoncurrent'], ['ifrs-full', 'Borrowings']],
};

function annualFrom(concept) {
  const units = concept && concept.units ? concept.units : {};
  const unit = units.USD ? 'USD' : units['USD/shares'] ? 'USD/shares' : Object.keys(units)[0];
  if (!unit) return null;
  const byYear = new Map();
  units[unit].forEach((x) => {
    if (!isFinite(Number(x.val))) return;
    const m = /^CY(\d{4})$/.exec(x.frame || '');
    if (m) { byYear.set(Number(m[1]), Number(x.val)); return; }
    // Zonder frame: jaarcijfer uit een jaarverslag (ongeveer 1 jaar lang)
    if (x.fp === 'FY' && /^(10-K|20-F|40-F)/.test(x.form || '') && x.start && x.end) {
      const days = (Date.parse(x.end) - Date.parse(x.start)) / 864e5;
      const y = Number(x.end.slice(0, 4));
      if (days > 330 && days < 400 && !byYear.has(y)) byYear.set(y, Number(x.val));
    }
  });
  const rows = [...byYear.entries()].sort((a, b) => a[0] - b[0]).slice(-6);
  return rows.length ? { unit, rows } : null;
}

async function secTask(env, tk) {
  if (!env.SEC_CONTACT) return 0;
  const sym = SYMBOL_MAP[tk] || tk;
  const H = { 'User-Agent': 'investment-tracker (' + env.SEC_CONTACT + ')', Accept: 'application/json' };
  let calls = 0;
  // CIK: uit het FMP-profiel, eerder opgezocht, of via EDGAR
  let ciks = {};
  try { ciks = JSON.parse((await getKv(env, 'sec_cik')) || '{}'); } catch (e) { ciks = {}; }
  let cik = ciks[sym];
  if (!cik) {
    const prof = await env.DB.prepare('SELECT data FROM ext_profile WHERE symbol = ?').bind(sym).first().catch(() => null);
    try { cik = prof && JSON.parse(prof.data).cik; } catch (e) { cik = null; }
  }
  if (!cik) {
    calls++;
    const res = await fetch('https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=' + encodeURIComponent(sym) + '&type=10-K&dateb=&owner=include&count=1&output=atom', { headers: H });
    const m = res.ok ? /<cik>\s*(\d+)\s*<\/cik>/i.exec(await res.text()) : null;
    cik = m ? m[1] : null;
  }
  if (!cik) { await setKv(env, 'fin_' + tk, JSON.stringify({ updated: ymdUTC(Date.now()), none: 'Geen SEC-gegevens gevonden (geen Amerikaanse jaarverslagen).' })); return calls; }
  cik = String(cik).padStart(10, '0');
  ciks[sym] = cik;
  await setKv(env, 'sec_cik', JSON.stringify(ciks));
  const out = { updated: ymdUTC(Date.now()), cik, series: {}, at: {}, q: {}, ends: [] };
  let taxonomy = null, prev = {};
  try { prev = JSON.parse((await getKv(env, 'fin_' + tk)) || '{}'); } catch (e) { prev = {}; }
  const report = (await reportDates(env)).get(sym) || '';
  for (const [k, list] of Object.entries(SEC_TAGS)) {
    // Jaarreeksen niet elke week opnieuw; te veel verzoeken in één taak: de extra reeksen volgen bij de volgende ronde
    const extra = !FIN_BASE.includes(k), due = finDue(prev, k, report);
    const keep = () => {
      if (prev.series && prev.series[k]) out.series[k] = prev.series[k];
      if (prev.at && prev.at[k]) out.at[k] = prev.at[k]; else delete out.at[k];
    };
    if (!due || (extra && (!out.ends.length || calls >= FIN_MAX_CALLS))) {
      if (due && out.ends.length) out.more = true;
      keep();
      continue;
    }
    out.at[k] = out.updated;
    let failed = false;
    for (const [tax, tag] of list) {
      if (taxonomy && tax !== taxonomy) continue;
      calls++;
      const r = await getJson('https://data.sec.gov/api/xbrl/companyconcept/CIK' + cik + '/' + tax + '/' + tag + '.json', H);
      if (r.status === 403) throw new Error('SEC weigerde (403); controleer het contactadres');
      if (!r.ok) { failed = failed || r.status !== 404; continue; }
      const a = k === 'shr' ? sharesFrom(r.body, out.ends) : k === 'debt' ? balanceFrom(r.body, out.ends) : annualFrom(r.body);
      if (a && a.rows[a.rows.length - 1][0] >= new Date().getFullYear() - 2) {
        out.series[k] = Object.assign({ tag }, a); taxonomy = tax;
        if (k === 'rev' || k === 'net') {
          out.q[k] = quartersFrom(r.body);
          if (!out.ends.length) out.ends = yearEnds(r.body);
        }
        break;
      }
    }
    if (failed && !out.series[k]) keep();   // storing bij de SEC: de vorige reeks houden
  }
  if (!Object.keys(out.series).length) out.none = 'Geen jaarcijfers gevonden in de SEC-gegevens.';
  await setKv(env, 'fin_' + tk, JSON.stringify(out));
  try { await alertQuarter(env, tk, out, prev); } catch (e) { console.error('meldingen', e); }
  await noteExtError(env, 'sec', null);
  return calls;
}

export {
  AV_BASE, AV_DAY_BUDGET, FINNHUB_BASE, MARKETAUX_BASE, MX_DAY_BUDGET, NEWS_KEEP_DAYS, POLYGON_BASE, TIINGO_BASE,
  TIINGO_DAY_BUDGET, altKeys, altTask, avNeeds, eodBackup, eodBackupKeys, externalTask, extraData, figiDue, figiMap,
  figiRecord, figiSyms, figiTask, gdeltName, getJson, newsArchive, newsHistTask, noteOpinionDay, parseForm4,
  polyNewsItems, profileFromFinnhub, profileFromPolygon, quarterlyEps, refreshEtf, sicSector, storeNews, uploadEtf,
  usSym, usTicker, ymdUTC,
};
