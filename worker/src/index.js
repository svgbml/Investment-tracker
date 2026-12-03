/**
 * Investeringstracker – Cloudflare Worker (versie zonder Google Sheets)
 *
 * Wat hij doet:
 *  - Elke 10 minuten op werkdagen, de hele dag (Amsterdam): posities ophalen uit de Trading 212 API
 *    en opslaan in de tabel `intraday` (plus een regel TOTAAL).
 *  - Eén keer per uur: afgeronde uren samenvatten in `hours`, afgeronde dagen in `days`,
 *    en metingen ouder dan 3 dagen verwijderen (pas als hun uur in `hours` staat).
 *  - Zaterdag rond 09:00: weeksnapshot (accountwaarde, netto stortingen, cash, kostprijs, posities).
 *  - GET /api/data levert dezelfde JSON als de Apps Script-versie, zodat de website ongewijzigd werkt.
 *
 *  - Eén keer per dag (aparte cron): ontvangen dividenden uit Trading 212 en, als FMP_KEY is ingesteld,
 *    aankomende kwartaalcijfers en dividenden van Financial Modeling Prep (kv 'events').
 *
 * Nodig: alleen WEB_TOKEN als geheim bij Cloudflare. De Trading 212-sleutel en de sleutels voor extra functies
 * (FMP_KEY, FINNHUB_KEY, SEC_CONTACT) kunnen ook als geheim bij Cloudflare staan, of via de website worden ingevuld
 * (Instellingen > Koppelingen); ze worden dan in de database van de Worker bewaard en nooit teruggestuurd.
 * De tabellen maakt de Worker zelf aan.
 */

import { alertEvents, refreshEvents, splitText } from './agenda.js';
import { alertHoldings, checkPriceAlerts, isoWeek, maCross, rsiLast, yearRange } from './alarmen.js';
import {
  backupPart, budgetInfo, dbWatch, healthInfo, importCsv, logSiteError, r2Backup, r2Info, r2Preview, restorePart,
  seriesDelta, statusInfo, testKey, tickFailed, tickOk } from './beheer.js';
import {
  altTask, eodBackup, figiRecord, figiTask, gdeltName, newsArchive, newsHistTask, noteOpinionDay, parseForm4,
  polyNewsItems, quarterlyEps, refreshEtf, sicSector, storeNews, uploadEtf, usSym, usTicker } from './bronnen.js';
import { friendCompare, shareAction, shareBody, shareConf, shareExpired } from './delen.js';
import { buildData, invalidateOrders, invalidateSeries, seriesFull, seriesRows, todayState } from './gegevens.js';
import { getSettings, saveSettings } from './instellingen.js';
import {
  CALL_COUNTS, EVENTS_CRON, QUOTES, cfTrend, countedEnv, countingDb, dayOf, ensureIndexes, ensureSchema, featureStatus,
  flushCalls, getBig, getKv, hourStart, isLive, isoLocal, kvMemoClear, marketHours, noteExtError, parts, saveKey, saveMode, setBig,
  setKv, shiftDay, srcFail, srcHistState, srcOk, srcPause, srcState, tradingDay, usTradingDay, weekdayOf, withKeys } from './kern.js';
import {
  bumpMarket, ensureMarketTables, extraStocks, heldStocks, importFromSheet, isDst, lastRows, marketData,
  marketDataCached, marketStep, piePrefSyms, planMarket, planResearch, searchCompanies, uniqTasks } from './markt.js';
import { alertEarnings, alertQueue, alertRules, pushDevices, sendPush, vapidKeys, weeklyMail } from './meldingen.js';
import {
  addPending, alertDrawdown, archiveHours, buildAllowed, cashHistNext, checkPositions, cleanupOld, ddNext, depositRows,
  getPending, hoursArchive, housekeeping, saveDeposits, shortTicker, splitRatio, tick, weeklySnapshot } from './meten.js';
import { flashBreakingNow, flashMerge, morningPush, newsBreaking, newsKind, newsWatch } from './nieuws.js';
import {
  WQ, cancelOrder, fetchInstruments, ledgerCheck, liveCheck, liveQuotes, openOrders, placeOrder, searchInstruments,
  syncOrders, t212Companies, t212Symbol, watchQuotes } from './orders.js';
import { congressParse, pdfText, ptrRows, robotsAllows, senateIndex, senatePtrRows, unzipEntry } from './politici.js';
import { alertTenders, f13Extra, parse13F } from './sec.js';
import {
  auditList, auditLog, authCheck, buildIcs, corsHeaders, json, loginWithT212, newSession, revokeThings, safeEqual,
  saveDataCache, sessionList, sessionPublic } from './toegang.js';
// Als laatste: losse onderdelen mogen de laadvolgorde van de modules hierboven (die elkaar in een kring importeren) niet veranderen
import { deelBezoek, deelTel, koppelRuil, leesBody } from './apparaten.js';
import { extraRoutes, naMeting, perDag } from './haken.js';
import { stilMetCode } from './kanalen.js';

let flushedAt = 0;

const WORKER = {
  async scheduled(event, envIn, ctx) {
    envIn = countedEnv(envIn);
    await ensureSchema(envIn);
    const env = await withKeys(envIn);
    if (event.cron === EVENTS_CRON) {
      const fail = async (what, e) => {
        console.error(what, e);
        try { await setKv(env, 'last_error', new Date().toISOString() + ' ' + what + ': ' + String(e && e.message || e)); } catch (_) {}
      };
      ctx.waitUntil((async () => {
        if (env.T212_KEY && env.T212_SECRET) { try { await refreshEvents(env); } catch (e) { await fail('events', e); } }
        try { await planMarket(env); } catch (e) { await fail('plan', e); }
        try { await cleanupOld(env, new Date(event.scheduledTime)); } catch (e) { await fail('opruimen', e); }
        try { await dbWatch(env, true); } catch (e) { await fail('database', e); }
        try { await alertEarnings(env); } catch (e) { await fail('meldingen', e); }
        try { await r2Backup(env, new Date(event.scheduledTime)); } catch (e) { await fail('reservekopie', e); }
        await flushCalls(env);
      })());
      return;
    }
    const at = new Date(event.scheduledTime);
    ctx.waitUntil(tick(env, at, false)
      .then(() => tickOk(env))
      .then(() => setKv(env, 'last_cron', new Date().toISOString()))
      .then(async () => { for (const f of naMeting()) { try { await f(env, at); } catch (e) { console.error(f.name, e); } } })
      .then(() => morningPush(env, at).catch((e) => console.error('ochtend', e)))
      .then(() => newsWatch(env, at.getTime()).catch((e) => console.error('nieuwswacht', e)))
      .then(async () => {
        if (env.T212_KEY && (await getKv(env, 'orders_synced')) === '') { await setKv(env, 'orders_synced', 'bezig'); return syncOrders(env); }   // net iets gekocht of verkocht; lukt het niet, dan na de handelsuren
        if (marketHours(at)) return null;
        // Buiten de handelsuren: eerst (1x per dag) de orders, anders een portie marktgegevens
        if (env.T212_KEY && (await getKv(env, 'orders_synced')) !== parts(at).day) return syncOrders(env);
        // Dagtaken van losse onderdelen: in een eigen ronde, want per aanroep zijn er maar 50 externe verzoeken
        if ((await getKv(env, 'dagtaken')) !== parts(at).day) {
          await setKv(env, 'dagtaken', parts(at).day);
          for (const f of perDag()) { try { await f(env, at); } catch (e) { console.error('dagtaak ' + f.name, e); await noteExtError(env, 'dagtaak', f.name + ': ' + String(e && e.message || e).slice(0, 120)); } }
          return 'Dagtaken klaar.';
        }
        if ((await getKv(env, 'events_meer')) === '1') return refreshEvents(env);   // de rest van de agenda, in porties
        if (await saveMode(env)) return 'Spaarstand: marktgegevens wachten tot na middernacht (UTC).';
        return marketStep(env);
      })
      .catch(async (e) => {
        console.error('tick', e);
        try { await setKv(env, 'last_error', new Date().toISOString() + ' ' + String(e && e.message || e)); } catch (_) {}
        try { await tickFailed(env, at, e); } catch (_) {}
      })
      .finally(() => flushCalls(env)));
  },

  async fetch(request, envIn, ctx) {
    const env0 = countedEnv(envIn);
    CALL_COUNTS.set('worker_req', (CALL_COUNTS.get('worker_req') || 0) + 1);
    const res = await WORKER.handleFetch(request, env0);
    // Tellingen van dit verzoek (bronnen, D1-rijen) wegschrijven nadat het antwoord weg is. Live koersen komen elke
    // paar seconden: die tellingen hoogstens eens per minuut wegschrijven, anders kost elk verzoek een schrijfactie.
    // shortcut: tellingen van live koersen gaan verloren als Cloudflare de Worker binnen die minuut stopt; klein verschil.
    const quiet = new URL(request.url).pathname === '/api/quotes' && Date.now() - flushedAt < 60e3;
    if (!quiet && ctx && typeof ctx.waitUntil === 'function') { flushedAt = Date.now(); ctx.waitUntil(flushCalls(env0).catch(() => {})); }
    return res;
  },

  async handleFetch(request, envIn) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, envIn);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    // Agenda-abonnement: eigen code in het adres (Google Agenda kan geen kopregels meesturen)
    const cal = /^\/cal\/([A-Za-z0-9_-]{20,80})\.ics$/.exec(url.pathname);
    if (cal && request.method === 'GET') {
      await ensureSchema(envIn);
      const want = (await getKv(envIn, 'cal_token')) || '';
      if (!want || !safeEqual(want, cal[1])) return new Response('Niet gevonden', { status: 404 });
      return new Response(await buildIcs(envIn), { status: 200, headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'max-age=3600' } });
    }
    const shr = /^\/share\/([A-Za-z0-9_-]{20,80})$/.exec(url.pathname);
    if (shr && request.method === 'GET') {
      await ensureSchema(envIn);
      const c = await shareConf(envIn, shr[1]);
      if (!c || !c.token || !safeEqual(c.token, shr[1])) return json({ ok: false, error: 'Deze deel-link werkt niet (meer).' }, 404, cors);
      if (shareExpired(c)) return json({ ok: false, error: 'Deze deel-link is verlopen op ' + String(c.until).slice(0, 10) + '.' }, 410, cors);
      const body = await shareBody(envIn, c);
      if (!c.part) await deelTel(envIn, c.token).catch((e) => console.error('deelteller', e));
      return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors } });
    }
    if (!envIn.WEB_TOKEN) {
      return json({ ok: false, error: 'De Worker heeft nog geen WEB_TOKEN. Voeg die toe als geheim bij Cloudflare (Settings > Variables and Secrets).' }, 401, cors);
    }
    // Inloggen op een nieuw apparaat met de Trading 212-sleutel die al in deze Worker staat
    if (url.pathname === '/api/login' && request.method === 'POST') {
      try { return await loginWithT212(request, envIn, cors); }
      catch (err) { return json({ ok: false, error: String(err && err.message || err) }, 500, cors); }
    }

    // Een apparaat koppelen met de eenmalige code uit een QR-code, en meldingen dempen met de code uit de melding zelf
    if ((url.pathname === '/api/koppel' || url.pathname === '/api/stil') && request.method === 'POST') {
      try {
        await ensureSchema(envIn);
        const b = await request.json().catch(() => ({}));
        if (url.pathname === '/api/koppel') return await koppelRuil(envIn, b, cors);
        const tot = await stilMetCode(envIn, b);
        return tot ? json({ ok: true, tot }, 200, cors) : json({ ok: false, error: 'Deze melding kan niet meer dempen.' }, 404, cors);
      } catch (err) { return json({ ok: false, error: String(err && err.message || err) }, 400, cors); }
    }

    // Een code met alleen leesrechten komt hier alleen voorbij op de adressen die hij mag (LEES_MAG in toegang.js)
    const auth = await authCheck(request, url, envIn);
    if (!auth.ok) {
      return json({ ok: false, error: auth.error || 'Ongeldige of ontbrekende toegangscode.' }, auth.status || 401, cors);
    }
    try {
      await ensureSchema(envIn);
      const env = await withKeys(envIn);
      if (url.pathname === '/api/calendar' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        let tok = await getKv(env, 'cal_token');
        if (!tok || (body && body.rotate)) {
          const bytes = crypto.getRandomValues(new Uint8Array(24));
          tok = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
          await setKv(env, 'cal_token', tok);
        }
        if (body && body.off) { await setKv(env, 'cal_token', ''); await auditLog(env, 'link', 'agenda-link uitgezet'); return json({ ok: true, url: null }, 200, cors); }
        if (body && body.rotate) await auditLog(env, 'link', 'nieuwe agenda-link gemaakt');
        return json({ ok: true, url: url.origin + '/cal/' + tok + '.ics' }, 200, cors);
      }
      // Eigen adres onthouden (voor meldingen en de link in de weekmail)
      if (url.pathname === '/api/features' || url.pathname === '/api/push/subscribe') {
        if ((await getKv(env, 'self_origin')) !== url.origin) await setKv(env, 'self_origin', url.origin);
        // Adres van de website (voor de link in de weekmail), uit de Referer: alles tot en met de laatste /
        const base = /^https:\/\/[^/?#]+\/[^?#]*/.exec(request.headers.get('Referer') || '');
        const site = base ? base[0].replace(/[^/]*$/, '') : null;
        if (site && (await getKv(env, 'site_origin')) !== site) await setKv(env, 'site_origin', site);
      }
      if (url.pathname === '/api/lees' && request.method === 'GET') {
        return new Response(await leesBody(env, auth), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors } });
      }
      if (url.pathname === '/api/status' && request.method === 'GET') {
        return json({ ok: true, status: await statusInfo(env, envIn) }, 200, cors);
      }
      if (url.pathname === '/api/health' && request.method === 'GET') {
        return json({ ok: true, health: await healthInfo(env) }, 200, cors);
      }
      if (url.pathname === '/api/keytest' && request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        try { return json({ ok: true, result: await testKey(env, b && b.name, b && b.value) }, 200, cors); }
        catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 400, cors); }
      }
      if (url.pathname === '/api/r2') {
        try {
          if (request.method === 'GET') {
            const key = url.searchParams.get('preview');
            return json(Object.assign({ ok: true }, key ? await r2Preview(env, key) : await r2Info(env)), 200, cors);
          }
          if (request.method === 'POST') {
            const day = await r2Backup(env, new Date(), true);
            return json({ ok: true, made: day, list: (await r2Info(env)).copies }, 200, cors);
          }
        } catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 400, cors); }
      }
      if (url.pathname === '/api/backup' && request.method === 'GET') {
        return json(Object.assign({ ok: true }, await backupPart(env, url.searchParams.get('table'), url.searchParams.get('offset'))), 200, cors);
      }
      if (url.pathname === '/api/restore' && request.method === 'POST') {
        return json(Object.assign({ ok: true }, await restorePart(env, await request.json().catch(() => ({})))), 200, cors);
      }
      if (url.pathname === '/api/news' && request.method === 'GET') {
        return json(Object.assign({ ok: true }, await newsArchive(env, url.searchParams)), 200, cors);
      }
      if (url.pathname === '/api/search' && request.method === 'GET') {
        const results = await searchCompanies(env, url.searchParams.get('q'), url);
        await flushCalls(env);
        return json({ ok: true, results }, 200, cors);
      }
      if (url.pathname === '/api/trade/order' && request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        try {
          const out = await placeOrder(env, b);
          await auditLog(env, 'order', 'order geplaatst: ' + String((b && b.side) || '?') + ' ' + String((b && b.ticker) || '?'));
          return json(Object.assign({ ok: true }, out), 200, cors);
        } catch (e) {
          await auditLog(env, 'order', 'order geweigerd: ' + String(e && e.message || e).slice(0, 100));
          return json({ ok: false, error: String(e && e.message || e) }, 400, cors);
        }
      }
      if (url.pathname === '/api/trade/orders' && request.method === 'GET') {
        try { return json(Object.assign({ ok: true }, await openOrders(env)), 200, cors); }
        catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 400, cors); }
      }
      if (url.pathname === '/api/trade/cancel' && request.method === 'POST') {
        try { const b = await request.json().catch(() => ({})); const out = await cancelOrder(env, b.id); await auditLog(env, 'order', 'order ingetrokken'); return json(Object.assign({ ok: true }, out), 200, cors); }
        catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 400, cors); }
      }
      if (url.pathname === '/api/live' && request.method === 'GET') {
        try { return json(Object.assign({ ok: true }, await liveCheck(env, url.searchParams.get('tk'))), 200, cors); }
        catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 400, cors); }
      }
      if (url.pathname === '/api/uren' && request.method === 'GET') {
        try { return json(Object.assign({ ok: true }, await hoursArchive(env, url.searchParams.get('maand'), url.searchParams.get('tk'))), 200, cors); }
        catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 400, cors); }
      }
      if (url.pathname === '/api/watchquotes' && request.method === 'GET') {
        return json(Object.assign({ ok: true }, await watchQuotes(env, url.searchParams.get('syms'))), 200, cors);
      }
      if (url.pathname === '/api/quotes' && request.method === 'GET') {
        try { return json(Object.assign({ ok: true }, await liveQuotes(env, url.searchParams.get('fast'), url.searchParams.has('us'))), 200, cors); }
        catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 400, cors); }
      }
      if (url.pathname === '/api/trade/instruments' && request.method === 'GET') {
        try { return json({ ok: true, results: await searchInstruments(env, url.searchParams.get('q')) }, 200, cors); }
        catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 400, cors); }
      }
      if (url.pathname === '/api/log' && request.method === 'POST') {
        return json({ ok: true, kept: await logSiteError(env, await request.json().catch(() => ({}))) }, 200, cors);
      }
      if (url.pathname === '/api/push/key' && request.method === 'GET') {
        return json({ ok: true, key: (await vapidKeys(env)).pub, devices: (await pushDevices(env)).length, rules: await alertRules(env) }, 200, cors);
      }
      if (url.pathname === '/api/push/subscribe' && request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const sub = b && b.sub;
        if (!sub || !/^https:\/\//.test(sub.endpoint || '') || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return json({ ok: false, error: 'Ongeldig abonnement.' }, 400, cors);
        const all = await pushDevices(env), list = all.filter((x) => x.endpoint !== sub.endpoint), was = all.find((x) => x.endpoint === sub.endpoint);
        list.push({ uit: (was && was.uit) || [], endpoint: String(sub.endpoint).slice(0, 600), keys: { p256dh: String(sub.keys.p256dh).slice(0, 200), auth: String(sub.keys.auth).slice(0, 60) }, added: isoLocal(Date.now()), label: String((b && b.label) || '').slice(0, 60) });
        await setKv(env, 'push_subs', JSON.stringify(list.slice(-10)));
        return json({ ok: true, devices: Math.min(list.length, 10) }, 200, cors);
      }
      if (url.pathname === '/api/push/unsubscribe' && request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const list = (await pushDevices(env)).filter((x) => !b || !b.endpoint || x.endpoint !== b.endpoint);
        await setKv(env, 'push_subs', JSON.stringify(b && b.endpoint ? list : []));
        return json({ ok: true, devices: b && b.endpoint ? list.length : 0 }, 200, cors);
      }
      if (url.pathname === '/api/push/test' && request.method === 'POST') {
        const n = await sendPush(env, { title: 'Testmelding', body: 'Meldingen van je Investeringstracker werken.', url: '#overzicht', tag: 'test' });
        return json({ ok: true, sent: n }, 200, cors);
      }
      if (url.pathname === '/api/mail/test' && request.method === 'POST') {
        return json({ ok: true, message: await weeklyMail(env, true) }, 200, cors);
      }
      // Meldingslogboek en wachtrij (ideeën 65, 66, 67)
      if (url.pathname === '/api/alerts' && request.method === 'GET') {
        let log = [];
        try { log = JSON.parse((await getKv(env, 'alert_log')) || '[]'); } catch (e) { log = []; }
        const q = await alertQueue(env);
        return json({ ok: true, log: log.slice(-60).reverse(), queue: q.map((x) => ({ at: x.at, title: x.title })), rules: await alertRules(env) }, 200, cors);
      }
      // Logboek van je tracker (idee 161)
      if (url.pathname === '/api/audit' && request.method === 'GET') {
        return json({ ok: true, log: (await auditList(env)).slice(-100).reverse() }, 200, cors);
      }
      // Apparaatcodes (idee 157)
      if (url.pathname === '/api/sessions' && request.method === 'GET') {
        return json({ ok: true, devices: (await sessionList(env)).map(sessionPublic), current: auth.kind === 'session' ? auth.id : null, master: auth.kind === 'master' }, 200, cors);
      }
      if (url.pathname === '/api/sessions' && request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const made = await newSession(env, b && b.label, b && b.days);
        return json({ ok: true, session: made.token, device: made.session }, 200, cors);
      }
      // Alles intrekken: deel-link, agenda-link en de codes van alle apparaten (ideeën 68, 157)
      if (url.pathname === '/api/revoke' && request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        return json(Object.assign({ ok: true }, await revokeThings(env, b)), 200, cors);
      }
      // Vergelijken met een gedeelde link van iemand anders, alleen percentages (idee 84)
      if (url.pathname === '/api/friend' && request.method === 'POST') {
        try { return json(Object.assign({ ok: true }, await friendCompare(env, await request.json().catch(() => ({})))), 200, cors); }
        catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 400, cors); }
      }
      if (url.pathname === '/api/share' && request.method === 'GET') {
        const c = await shareConf(env);
        return json({ ok: true, on: !!(c && c.token), token: c && c.token, amounts: !!(c && c.amounts), since: c && c.since, until: (c && c.until) || null, bezoek: await deelBezoek(env, c && c.token) }, 200, cors);
      }
      if (url.pathname === '/api/share' && request.method === 'POST') {
        return json(Object.assign({ ok: true }, await shareAction(env, await request.json().catch(() => ({})))), 200, cors);
      }
      if (url.pathname === '/api/import-csv' && request.method === 'POST') {
        return json(Object.assign({ ok: true }, await importCsv(env, await request.json().catch(() => ({})))), 200, cors);
      }
      if (url.pathname === '/api/features' && request.method === 'GET') {
        return json({ ok: true, features: await featureStatus(env, envIn) }, 200, cors);
      }
      if (url.pathname === '/api/keys' && request.method === 'POST') {
        const body = await request.json();
        await saveKey(envIn, body && body.name, body && body.value);
        return json({ ok: true, features: await featureStatus(await withKeys(envIn), envIn) }, 200, cors);
      }
      if (url.pathname === '/api/features' && request.method === 'POST') {
        const body = await request.json();
        await saveSettings(env, { features: body && body.features });
        return json({ ok: true, features: await featureStatus(env, envIn) }, 200, cors);
      }
      if (url.pathname === '/api/data' && request.method === 'GET') {
        // Het overzicht wordt na elke meting opgebouwd en bewaard, in twee delen: 'core' (metingen, posities, weken;
        // verandert elke 10 minuten) en 'extra' (markt, onderzoek, koersen; verandert een paar keer per dag).
        // Met ?part=core of ?part=extra en If-None-Match geeft de Worker 304 als er niets veranderd is.
        const part = url.searchParams.get('part');
        const jh = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', ...cors };
        // Alleen de reeksregels die na ?since= zijn bijgekomen (rechtstreeks uit de database)
        if (part === 'series' && url.searchParams.has('since')) {
          const d = await seriesDelta(env, url.searchParams.get('since'));
          if (d) return new Response(JSON.stringify(d), { status: 200, headers: jh });
        }
        // In de spaarstand: de site ververst dan minder vaak (kop X-Tracker-Save)
        if (await saveMode(env)) jh['X-Tracker-Save'] = '1';
        // Heeft de site deze versie al (If-None-Match), dan alleen de vingerafdrukken lezen: één rij in plaats van vier
        const inm = request.headers.get('If-None-Match');
        if (inm && (part === 'core' || part === 'extra') && !url.searchParams.has('fresh')) {
          let t0 = {};
          try { t0 = JSON.parse((await getKv(env, 'data_etags')) || '{}'); } catch (e) { t0 = {}; }
          const split0 = url.searchParams.get('split') === '1';
          const tag0 = part === 'core' && !split0 ? (t0.core && t0.series ? '"' + t0.core.slice(1, 13) + t0.series.slice(1, 13) + '"' : null) : t0[part];
          if (tag0 && inm === tag0) return new Response(null, { status: 304, headers: { ...jh, ETag: tag0 } });
        }
        let core = await getBig(env, 'data_core'), extra = await getBig(env, 'data_extra');
        if (!core || !extra || url.searchParams.has('fresh')) {
          await saveDataCache(env, await buildData(env));
          core = await getBig(env, 'data_core'); extra = await getBig(env, 'data_extra');
        }
        // De volledige reeksen alleen voor wie ze vraagt (nieuw apparaat, oude versie van de site)
        const split = url.searchParams.get('split') === '1';
        const sf = part === 'series' || (part !== 'extra' && part !== 'research' && !split) ? await seriesFull(env) : null;
        const series = sf ? sf.body : '';
        const glue = (a, b) => a.slice(0, -1) + ',' + b.slice(1);
        // De site vanaf versie 38 vraagt core zonder reeksen (split=1); oudere versies krijgen core met reeksen
        // Eén aandeel uit het onderzoek (koersdoelen, profiel, cijfers), voor een bedrijfspagina:
        // veel kleiner dan het hele 'extra'-deel ophalen.
        if (part === 'research') {
          const tk = String(url.searchParams.get('tk') || '').toUpperCase();
          if (!/^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(tk)) return json({ ok: false, error: 'Geef een ticker mee (?part=research&tk=…).' }, 400, cors);
          let tags0 = {};
          try { tags0 = JSON.parse((await getKv(env, 'data_etags')) || '{}'); } catch (e) { tags0 = {}; }
          const tag = tags0.extra ? '"rs-' + tk + '-' + String(tags0.extra).replace(/"/g, '') + '"' : null;
          const h = { ...jh, ...(tag ? { ETag: tag } : {}) };
          if (tag && request.headers.get('If-None-Match') === tag) return new Response(null, { status: 304, headers: h });
          let ex = {};
          try { ex = JSON.parse(extra || '{}'); } catch (e) { ex = {}; }
          const body = { ok: true, part: 'research', tk, research: (ex.research || {})[tk] || null, fin: (ex.fin || {})[tk] || null };
          return new Response(JSON.stringify(body), { status: 200, headers: h });
        }
        if (part === 'core' || part === 'extra' || part === 'series') {
          let tags = {};
          try { tags = JSON.parse((await getKv(env, 'data_etags')) || '{}'); } catch (e) { tags = {}; }
          if (sf) tags.series = sf.tag;
          const tag = part === 'core' && !split ? (tags.core && tags.series ? '"' + tags.core.slice(1, 13) + tags.series.slice(1, 13) + '"' : null) : tags[part];
          const h = { ...jh, ...(tag ? { ETag: tag } : {}) };
          if (tag && request.headers.get('If-None-Match') === tag) return new Response(null, { status: 304, headers: h });
          const body = part === 'extra' ? extra : part === 'series' ? series : split ? core : glue(series, core);
          return new Response(body, { status: 200, headers: h });
        }
        // Zonder part (oudere versies van de site): alles samen
        return new Response(glue(glue(series, core), extra), { status: 200, headers: { ...jh, 'Cache-Control': 'no-store' } });
      }
      if (url.pathname === '/api/run' && request.method === 'POST') {
        return json({ ok: true, message: await tick(env, new Date(), true) }, 200, cors);
      }
      if (url.pathname === '/api/snapshot' && request.method === 'POST') {
        return json({ ok: true, message: await weeklySnapshot(env, new Date(), true) }, 200, cors);
      }
      if (url.pathname === '/api/pending') {
        if (request.method === 'GET') return json({ ok: true, pending: await getPending(env) }, 200, cors);
        if (request.method === 'DELETE') { await setKv(env, 'pending', '[]'); return json({ ok: true }, 200, cors); }
        if (request.method === 'POST') {
          const body = await request.json();
          return json({ ok: true, pending: await addPending(env, Number(body.amount)) }, 200, cors);
        }
      }
      if (url.pathname === '/api/etf' && request.method === 'POST') {
        const errs = await refreshEtf(env);
        await saveDataCache(env, await buildData(env));
        return json({ ok: !errs.length, message: errs.length ? errs.join(' ') : 'Samenstelling van de fondsen bijgewerkt.' }, 200, cors);
      }
      if (url.pathname === '/api/etf-upload' && request.method === 'POST') {
        const body = await request.json();
        return json({ ok: true, message: await uploadEtf(env, body && body.key, body && body.csv) }, 200, cors);
      }
      if (url.pathname === '/api/orders' && request.method === 'POST') {
        return json({ ok: true, message: await syncOrders(env) }, 200, cors);
      }
      if (url.pathname === '/api/settings') {
        if (request.method === 'GET') return json({ ok: true, settings: await getSettings(env) }, 200, cors);
        if (request.method === 'POST') {
          const body = await request.json();
          const saved = await saveSettings(env, body);
          return json({ ok: true, settings: saved }, 200, cors);
        }
      }
      if (url.pathname === '/api/market' && request.method === 'POST') {
        // Eén stap per aanroep: Cloudflare staat 50 externe verzoeken per aanroep toe
        const msgs = [];
        if (url.searchParams.has('plan')) msgs.push(await planMarket(env));
        msgs.push(await marketStep(env));
        await flushCalls(env);
        return json({ ok: true, message: msgs.join(' ') }, 200, cors);
      }
      if (url.pathname === '/api/events' && request.method === 'POST') {
        return json({ ok: true, message: await refreshEvents(env) }, 200, cors);
      }
      if (url.pathname === '/api/import' && request.method === 'POST') {
        const body = await request.json();
        return json({ ok: true, imported: await importFromSheet(env, body.url, body.token) }, 200, cors);
      }
      const extra = extraRoutes()[request.method + ' ' + url.pathname];
      if (extra) {
        try { return json(Object.assign({ ok: true }, await extra({ env, url, request, auth })), 200, cors); }
        catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 400, cors); }
      }
      return json({ ok: false, error: 'Onbekend adres.' }, 404, cors);
    } catch (err) {
      console.error(err);
      return json({ ok: false, error: String(err && err.message || err) }, 500, cors);
    }
  },
};
export default WORKER;

export const _test = { alertHoldings, maCross, rsiLast, yearRange, isoWeek, f13Extra, piePrefSyms, figiTask, congressParse, unzipEntry, pdfText, ptrRows, robotsAllows, senateIndex, senatePtrRows, parts, isLive, marketHours, shortTicker, isoLocal, isDst, hourStart, dayOf, newsHistTask, storeNews, noteOpinionDay, figiRecord, gdeltName, usTicker, heldStocks,
  tradingDay, usTradingDay, shiftDay, weekdayOf, srcPause, srcFail, srcOk, srcState, srcHistState, checkPositions, splitRatio,
  planResearch, uniqTasks, dbWatch, testKey, r2Backup, r2Info, r2Preview, healthInfo, budgetInfo, buildData, bumpMarket, ensureMarketTables, ensureIndexes, countingDb, flushCalls, srcFail, searchCompanies, t212Symbol, t212Companies, fetchInstruments, checkPriceAlerts, saveMode, buildAllowed, seriesRows, todayState, seriesFull, newsKind, newsBreaking, flashBreakingNow, flashMerge, newsWatch, marketDataCached, marketData, invalidateSeries, cfTrend, setBig, getBig, invalidateOrders,
  housekeeping, lastRows, ledgerCheck, cashHistNext, depositRows, saveDeposits, extraStocks, ddNext, alertDrawdown, alertEvents, splitText, alertTenders, archiveHours, cleanupOld, watchQuotes, wqClear: () => WQ.clear(), usSym, QUOTES, kvMemoClear, sicSector, parseForm4, quarterlyEps, polyNewsItems, altTask, eodBackup, planMarket };
export { parse13F };
export { _setPieWait } from './markt.js';
