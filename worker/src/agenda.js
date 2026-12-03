// Investeringstracker – kwartaalcijfers en dividenden.
import { mergeCsvDividends } from './beheer.js';
import { FINNHUB_BASE, getJson, refreshEtf } from './bronnen.js';
import { buildData } from './gegevens.js';
import { ETF_RE, FMP_BASE, SYMBOL_MAP, TZ, featureFlags, fetch, getKv, isoLocal, parts, setKv, srcBackup } from './kern.js';
import { countFmp, flushFmp, numOrNull, watchStocks } from './markt.js';
import { alertOnce, alertRules, pushSubs } from './meldingen.js';
import { num, r2, shortTicker, t212, t212All } from './meten.js';
import { saveDataCache } from './toegang.js';

// ---------- Eenmalig overnemen uit de Google Sheet ----------

// ---------- Aankomende gebeurtenissen (1x per dag) ----------

// Dividend verhoogd of verlaagd (idee 13) vanaf dit percentage tegenover de vorige uitkering
const DIV_CHG_MIN = 1;
// Meldingen uit de agenda: dividend verhoogd of verlaagd, en een aangekondigde splitsing (ideeën 12 en 13)
function splitText(x) {
  const r = (n) => String(Math.round(n * 1000) / 1000).replace('.', ',');
  return x.num >= x.den ? r(x.num / x.den) + ' nieuwe aandelen voor elk aandeel' : '1 nieuw aandeel voor elke ' + r(x.den / x.num) + ' (omgekeerde splitsing)';
}
async function alertEvents(env, out) {
  if (!(await pushSubs(env)).length) return 0;
  const rules = await alertRules(env);
  let n = 0;
  if (rules.divChange !== false) {
    for (const d of (out.dividends || []).filter((x) => x.announced && x.chgPct != null && !x.watch).slice(0, 5)) {
      const up = d.chgPct > 0, pct = Math.abs(d.chgPct).toFixed(1).replace('.', ',');
      const big = d.chgPct >= 100;
      await alertOnce(env, 'divchg|' + d.ticker + '|' + (d.exDate || d.payDate), {
        title: d.ticker + ': dividend ' + (up ? 'verhoogd' : 'verlaagd') + ' met ' + pct + '%',
        body: 'Van ' + d.prevPerShare + ' naar ' + d.perShare + ' per aandeel' + (d.chgEur != null ? ', voor jouw aantal ' + (up ? '+' : '−') + '€ ' + Math.abs(d.chgEur).toFixed(2).replace('.', ',') + ' per uitkering (bruto)' : '') + '.' +
          (big ? ' Een sprong als deze is soms een eenmalig extra dividend.' : ''),
        url: '#bedrijf/' + encodeURIComponent(d.ticker), tag: 'div-' + d.ticker,
      });
      n++;
    }
  }
  if (rules.corp !== false) {
    for (const x of (out.splits || []).slice(0, 5)) {
      const when = new Date(x.date + 'T12:00:00Z').toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', timeZone: TZ });
      await alertOnce(env, 'split|' + x.symbol + '|' + x.date, {
        title: x.ticker + ': aandelensplitsing op ' + when,
        body: splitText(x) + '. Je aantal en de koers veranderen, de waarde van je positie niet.' + (x.watch ? ' (volglijst)' : ''),
        url: '#bedrijf/' + encodeURIComponent(x.ticker), tag: 'split-' + x.symbol,
      });
      n++;
    }
  }
  return n;
}

// Ontvangen dividenden komen uit Trading 212. Aankomende kwartaalcijfers en dividenden komen van
// Financial Modeling Prep (gratis sleutel, 250 verzoeken per dag); per aandeel 2 verzoeken.
const EV_CALLS = 26, EV_DAYS = 3;   // verzoeken per ronde, en na hoeveel dagen een aandeel weer aan de beurt is
async function refreshEvents(env) {
  const today = parts(new Date()).day;
  const out = { updated: isoLocal(Date.now()), fmp: !!env.FMP_KEY, errors: [], received: [], earnings: [], dividends: [], lastEarnings: [], splits: [] };

  const positions = await t212(env, '/api/v0/equity/positions');
  const held = positions.map((p) => {
    const qty = num(p.quantity), price = num(p.currentPrice), value = num(p.walletImpact.currentValue);
    return {
      ticker: shortTicker(p.instrument.ticker), raw: p.instrument.ticker, name: p.instrument.name, qty, value,
      eurPerUnit: qty && price ? value / (qty * price) : null, // koers in eigen munt -> euro
      etf: ETF_RE.test(p.instrument.name || ''),
    };
  });

  try {
    const divs = await t212All(env, '/api/v0/equity/history/dividends?limit=50');
    out.received = divs.map((d) => ({
      ticker: shortTicker(d.ticker || (d.instrument && d.instrument.ticker) || ''),
      date: String(d.paidOn || '').slice(0, 10), amount: r2(num(d.amount)),
      perShare: num(d.grossAmountPerShare) || null, qty: num(d.quantity) || null,
    })).filter((d) => d.date).sort((a, b) => a.date.localeCompare(b.date));
  } catch (e) { out.errors.push('Dividendgeschiedenis: ' + e.message); }
  try { const dc = JSON.parse((await getKv(env, 'div_csv')) || '[]'); if (dc.length) out.received = mergeCsvDividends(out.received, dc); } catch (e) { /* geen CSV-dividenden */ }

  let prev = null;
  try { prev = JSON.parse((await getKv(env, 'events')) || 'null'); } catch (e) { prev = null; }
  const failed = new Set();
  // Hoogstens 50 externe verzoeken per aanroep: de aandelen die het langst niet aan de beurt waren eerst, de rest houdt
  // de vorige gegevens en komt de volgende ronde (events_meer, zie index.js)
  const at = Object.assign({}, prev && prev.at), tried = new Set();
  let left = EV_CALLS, fmpDown = false, reserve = 0;   // reserve: verzoeken die Finnhub hieronder nog nodig heeft
  const watchList = (await watchStocks(env)).filter((w) => !held.some((h) => (SYMBOL_MAP[h.ticker] || h.ticker) === w.symbol))
    .map((w) => ({ ticker: w.ticker, name: w.symbol, qty: 0, value: 0, eurPerUnit: null, etf: false, watch: true }));
  const stocks = held.filter((x) => !x.etf).concat(watchList).sort((a, b) => String(at[a.ticker] || '').localeCompare(String(at[b.ticker] || '')));
  if (env.FMP_KEY) {
    for (const h of stocks) {
      if (left - reserve < 2 || fmpDown) { failed.add(h.ticker); continue; }
      tried.add(h.ticker); at[h.ticker] = today; left--;
      const sym = SYMBOL_MAP[h.ticker] || h.ticker;
      try {
        const er = await fmp(env, '/earnings?symbol=' + encodeURIComponent(sym));
        const fut = er.filter((x) => x.date && x.date >= today).sort((a, b) => a.date.localeCompare(b.date));
        const past = er.filter((x) => x.date && x.date < today && x.epsActual != null).sort((a, b) => b.date.localeCompare(a.date));
        if (fut[0]) out.earnings.push({ ticker: h.ticker, symbol: sym, date: fut[0].date,
          epsEst: numOrNull(fut[0].epsEstimated), revEst: numOrNull(fut[0].revenueEstimated) });
        if (past[0]) out.lastEarnings.push({ ticker: h.ticker, date: past[0].date, eps: numOrNull(past[0].epsActual),
          epsEst: numOrNull(past[0].epsEstimated), rev: numOrNull(past[0].revenueActual), revEst: numOrNull(past[0].revenueEstimated) });
      } catch (e) {
        failed.add(h.ticker);
        // Niet in het gratis abonnement (402): het dividend dan ook niet, en Finnhub hieronder geeft de datum
        if (/402/.test(e.message)) { reserve++; continue; }
        out.errors.push(sym + ' cijfers: ' + e.message);
        if (/limiet|401|403/.test(e.message)) { fmpDown = true; continue; }
      }
      left--;
      try {
        const dv = await fmp(env, '/dividends?symbol=' + encodeURIComponent(sym));
        const per = (x) => numOrNull(x.dividend != null ? x.dividend : x.adjDividend);
        const up = dv.filter((x) => (x.paymentDate || x.date) >= today).sort((a, b) => String(a.date).localeCompare(String(b.date)));
        const last = dv.filter((x) => x.date && x.date < today).sort((a, b) => b.date.localeCompare(a.date))[0];
        for (const x of up.slice(0, 2)) {
          const ps = per(x);
          // Verhoogd of verlaagd (idee 13): tegenover de vorige uitkering bij FMP (zelfde munt), alleen bij dezelfde frequentie
          const prevX = dv.filter((y) => y.date && x.date && y.date < x.date && per(y) != null).sort((a, b) => b.date.localeCompare(a.date))[0];
          const pps = prevX && (!x.frequency || !prevX.frequency || x.frequency === prevX.frequency) ? per(prevX) : null;
          const chg = ps != null && pps ? (ps - pps) / pps * 100 : null;
          out.dividends.push(Object.assign({ ticker: h.ticker, symbol: sym, exDate: x.date || null, payDate: x.paymentDate || null,
            perShare: ps, frequency: x.frequency || null,
            estEur: ps != null && h.eurPerUnit ? r2(ps * h.qty * h.eurPerUnit) : null, announced: true },
          chg != null && Math.abs(chg) >= DIV_CHG_MIN ? { prevPerShare: pps, chgPct: r2(chg), chgEur: h.eurPerUnit && h.qty ? r2((ps - pps) * h.qty * h.eurPerUnit) : null, watch: !!h.watch } : {}));
        }
        if (!up.length && last && per(last) != null) {
          out.dividends.push({ ticker: h.ticker, symbol: sym, exDate: null, payDate: null, lastEx: last.date,
            perShare: per(last), frequency: last.frequency || null,
            estEur: h.eurPerUnit ? r2(per(last) * h.qty * h.eurPerUnit) : null, announced: false });
        }
      } catch (e) { failed.add(h.ticker); if (!/402/.test(e.message)) out.errors.push(sym + ' dividend: ' + e.message); if (/limiet|401|403/.test(e.message)) fmpDown = true; }
    }
  }
  // Aangekondigde aandelensplitsingen (idee 12): één verzoek voor de komende 75 dagen, alleen je aandelen en je volglijst
  if (env.FMP_KEY && !fmpDown) {
    try {
      const to = new Date(Date.now() + 75 * 864e5).toISOString().slice(0, 10);
      const want = new Map(held.concat(watchList).map((h) => [SYMBOL_MAP[h.ticker] || h.ticker, h]));
      const sp = await fmp(env, '/splits-calendar?from=' + today + '&to=' + to);
      out.splits = sp.filter((x) => x && want.has(x.symbol) && x.date && x.date >= today && num(x.numerator) > 0 && num(x.denominator) > 0)
        .map((x) => ({ ticker: want.get(x.symbol).ticker, symbol: x.symbol, date: String(x.date).slice(0, 10), num: num(x.numerator), den: num(x.denominator), watch: !!want.get(x.symbol).watch }))
        .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 20);
    } catch (e) {
      out.errors.push('Splitsingen: ' + e.message);
      out.splits = ((prev && prev.splits) || []).filter((x) => x.date >= today);
    }
  } else out.splits = ((prev && prev.splits) || []).filter((x) => x.date >= today);
  // Reserve: datum en verwachting van de volgende kwartaalcijfers van Finnhub, voor aandelen waarvoor FMP niets gaf
  if (env.FINNHUB_KEY) {
    const need = stocks.filter((h) => (!env.FMP_KEY || fmpDown || (tried.has(h.ticker) && failed.has(h.ticker))) && !out.earnings.some((e) => e.ticker === h.ticker)).slice(0, Math.min(15, left));
    const to = new Date(Date.now() + 100 * 864e5).toISOString().slice(0, 10);
    let used = 0;
    for (const h of need) {
      const sym = SYMBOL_MAP[h.ticker] || h.ticker;
      const r = await getJson(FINNHUB_BASE + '/calendar/earnings?from=' + today + '&to=' + to + '&symbol=' + encodeURIComponent(sym) + '&token=' + encodeURIComponent(env.FINNHUB_KEY));
      if (r.status === 429) break;
      at[h.ticker] = today;
      const list = ((r.ok && r.body && r.body.earningsCalendar) || []).filter((x) => x.date && x.date >= today).sort((a, b) => a.date.localeCompare(b.date));
      if (list[0]) {
        out.earnings.push({ ticker: h.ticker, symbol: sym, date: list[0].date, epsEst: numOrNull(list[0].epsEstimate), revEst: numOrNull(list[0].revenueEstimate), src: 'finnhub' });
        failed.delete(h.ticker); used++;
      }
    }
    if (used) await srcBackup(env, 'fmp', 'Finnhub (kwartaalcijfers)');
  }
  // Mislukt bij FMP (limiet of tijdelijke fout): houd de vorige gegevens van dat aandeel
  if (prev && failed.size) {
    ['earnings', 'dividends', 'lastEarnings'].forEach((k) => {
      (prev[k] || []).forEach((x) => { if (failed.has(x.ticker) && !out[k].some((y) => y.ticker === x.ticker && y.date === x.date)) out[k].push(x); });
    });
  }
  out.earnings = out.earnings.filter((x) => x.date >= today);
  out.at = Object.fromEntries(stocks.filter((h) => at[h.ticker]).map((h) => [h.ticker, at[h.ticker]]));
  const oud = parts(new Date(Date.now() - EV_DAYS * 864e5)).day;
  await setKv(env, 'events_meer', !fmpDown && stocks.some((h) => (at[h.ticker] || '') < oud) ? '1' : '');
  out.earnings.sort((a, b) => a.date.localeCompare(b.date));
  try {
    const last = (await getKv(env, 'etf_updated')) || '';
    // Fouten hier niet in de agenda tonen; de site legt bij de spreiding uit hoe je het bestand zelf toevoegt
    if ((await featureFlags(env)).etfAuto && last < new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10)) {
      const errs = await refreshEtf(env);
      await setKv(env, 'etf_updated', new Date().toISOString().slice(0, 10)); // hoe dan ook pas over een week opnieuw
      await setKv(env, 'etf_error', errs.join(' '));
    }
  } catch (e) { await setKv(env, 'etf_error', String(e.message || e)); }
  await flushFmp(env);
  await setKv(env, 'events', JSON.stringify(out));
  try { await alertEvents(env, out); } catch (e) { console.error('meldingen agenda', e); }
  // Data van eerdere kwartaalcijfers bewaren (FMP en Finnhub geven alleen de laatste), voor de koersreactie op de site
  try {
    const eh = JSON.parse((await getKv(env, 'earn_hist')) || '{}');
    (out.lastEarnings || []).forEach((e) => {
      if (!e || !e.ticker || !/^\d{4}-\d{2}-\d{2}/.test(e.date || '')) return;
      const l = eh[e.ticker] || [];
      const d = e.date.slice(0, 10);
      if (!l.includes(d)) { l.push(d); l.sort(); }
      eh[e.ticker] = l.slice(-12);
    });
    await setKv(env, 'earn_hist', JSON.stringify(eh));
  } catch (e) { /* niet erg */ }
  await saveDataCache(env, await buildData(env));
  return `Gebeurtenissen bijgewerkt: ${out.earnings.length} cijferdata, ${out.dividends.length} dividenden, ` +
    `${out.received.length} ontvangen dividenden${out.errors.length ? ' (' + out.errors.length + ' fouten)' : ''}.`;
}

async function fmp(env, path) {
  await countFmp(env);
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(FMP_BASE + path + sep + 'apikey=' + encodeURIComponent(env.FMP_KEY));
  if (res.status === 429) throw new Error('FMP-limiet bereikt');
  if (res.status === 402) throw new Error('FMP gaf 402 (niet in het gratis abonnement)');
  if (res.status === 401 || res.status === 403) throw new Error('FMP gaf ' + res.status + ' (sleutel of abonnement)');
  if (!res.ok) throw new Error('FMP gaf ' + res.status);
  const j = await res.json();
  if (j && !Array.isArray(j)) {
    const msg = j['Error Message'] || j.error || j.message;
    if (msg) throw new Error(/limit/i.test(msg) ? 'FMP-limiet bereikt' : String(msg).slice(0, 120));
    return [];
  }
  return j || [];
}

export {
  alertEvents, fmp, refreshEvents, splitText,
};
