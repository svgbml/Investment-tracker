// Investeringstracker – wie er binnen mag: toegangscode, apparaatcodes, inloggen en het logboek.
import { SERIES_KEYS } from './beheer.js';
import { HOUR_MS, bigStmts, ensureSchema, featureStatus, getKv, isoLocal, setBig, setKv, withKeys } from './kern.js';
import { b64u } from './meldingen.js';

// ---------- HTTP-hulp ----------

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGIN || '*').split(',').map((s) => s.trim());
  const allow = allowed.includes('*') ? '*' : (allowed.includes(origin) ? origin : allowed[0]);
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
    'Access-Control-Expose-Headers': 'ETag, X-Tracker-Save',
    'Vary': 'Origin',
  };
}

// ---------- Opgebouwde gegevens bewaren (in twee delen, met een vingerafdruk per deel) ----------
// 'core' haalt de site elke paar minuten op, 'extra' alleen als het veranderde (ETag, anders 304).
// Alles wat hoogstens een keer per dag verandert hoort daarom in 'extra': events (1x per dag),
// orders (alleen bij een aankoop of verkoop) en peil (1x per jaar, voor box 3).
const EXTRA_KEYS = ['market', 'research', 'fin', 'idx', 'hicp', 'fx', 'marketNews', 'etf', 'ext2', 'events', 'orders', 'peil'];

async function sha256Hex(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Het overzicht bewaren in twee delen (core en extra). De reeksen staan apart (seriesFull) en worden niet bij elke
// opbouw opnieuw geschreven; hun vingerafdruk blijft staan. De deel-link wordt pas opgebouwd als iemand hem opent.
async function saveDataCache(env, data) {
  const core = {}, extra = { ok: true, part: 'extra' };
  Object.keys(data).forEach((k) => { if (EXTRA_KEYS.includes(k)) extra[k] = data[k]; else if (!SERIES_KEYS.includes(k)) core[k] = data[k]; });
  core.part = 'core';
  const cs = JSON.stringify(core), es = JSON.stringify(extra);
  // generated verandert bij elke opbouw; zonder dat veld is de vingerafdruk alleen anders als de inhoud anders is
  const tagOf = async (o) => '"' + (await sha256Hex(JSON.stringify(Object.assign({}, o, { generated: null })))).slice(0, 24) + '"';
  let old = {};
  try { old = JSON.parse((await getKv(env, 'data_etags')) || '{}'); } catch (e) { old = {}; }
  await env.DB.batch([
    ...bigStmts(env, 'data_core', cs),
    ...bigStmts(env, 'data_extra', es),
    env.DB.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').bind('data_etags', JSON.stringify({ core: await tagOf(core), extra: await tagOf(extra), series: old.series || null, seriesStamp: old.seriesStamp || '', at: Date.now() })),
    env.DB.prepare('DELETE FROM kv WHERE key = ?').bind('data_cache'),
  ]);
  return data;
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(headers || {}) },
  });
}

// Geeft de toegangscode terug als sleutel én secret gelijk zijn aan die van Trading 212 in deze Worker.
// Zo hoef je op een nieuw apparaat de toegangscode niet te weten: alle andere koppelingen staan al in de Worker.
// Maximaal 10 mislukte pogingen per uur per verbinding (IP-adres, alleen als vingerafdruk bewaard) en 100 voor de
// hele Worker samen, tegen raden vanaf veel adressen. De sleutel wordt nergens bewaard.
async function loginWithT212(request, envIn, cors) {
  await ensureSchema(envIn);
  const body = await request.json().catch(() => ({}));
  const key = String((body && body.key) || '').trim(), secret = String((body && body.secret) || '').trim();
  const hour = new Date().toISOString().slice(0, 13);
  const who = (await sha256Hex('ip:' + (request.headers.get('CF-Connecting-IP') || 'onbekend'))).slice(0, 16);
  let lim = {};
  try { lim = JSON.parse((await getKv(envIn, 'login_fail')) || '{}'); } catch (e) { lim = {}; }
  if (lim.h !== hour) lim = { h: hour, total: 0, ips: {} };
  lim.ips = lim.ips || {}; lim.total = lim.total || 0;
  const fails = lim.ips[who] || 0;
  if (fails >= 10 || lim.total >= 100) return json({ ok: false, error: 'Te veel mislukte pogingen. Probeer het over een uur opnieuw, of gebruik je toegangscode.' }, 429, cors);
  const env = await withKeys(envIn);
  if (!env.T212_KEY || !env.T212_SECRET) return json({ ok: false, error: 'In deze Worker staat nog geen Trading 212-sleutel. Log in met je toegangscode en voeg de sleutel toe bij Koppelingen.' }, 409, cors);
  const ok = key.length > 8 && secret.length > 8 && safeEqual(String(env.T212_KEY), key) && safeEqual(String(env.T212_SECRET), secret);
  if (!ok) {
    lim.ips[who] = fails + 1; lim.total++;
    await setKv(envIn, 'login_fail', JSON.stringify(lim));
    await auditLog(envIn, 'inloggen', 'mislukte poging met een Trading 212-sleutel (' + (fails + 1) + 'e deze keer)');
    return json({ ok: false, error: 'Deze sleutel en secret horen niet bij deze Worker. Controleer ze, en het adres van de Worker.' }, 401, cors);
  }
  await auditLog(envIn, 'inloggen', 'ingelogd met de Trading 212-sleutel');
  // Dit apparaat krijgt zijn eigen code, zodat de toegangscode zelf niet in de browser hoeft (idee 157).
  // Oudere versies van de site gebruiken 'token'; die blijft werken.
  // Oudere versies van de site lezen 'token'; ook daar staat de code van dit apparaat, nooit de toegangscode zelf.
  // Anders kon iemand met alleen een apparaatcode via een eigen Trading 212-sleutel (Koppelingen) de vaste
  // toegangscode ophalen, die Alles intrekken niet ongeldig maakt.
  let device = null;
  try { device = await newSession(envIn, (body && body.label) || 'Nieuw apparaat', (body && body.days) || 0); } catch (e) { console.error('apparaatcode', e); }
  if (!device) return json({ ok: false, error: 'De sleutel klopt, maar dit apparaat kon geen eigen code krijgen. Probeer het opnieuw.' }, 500, cors);
  return json({ ok: true, token: device.token, session: device.token, device: device.session, features: await featureStatus(env, envIn) }, 200, cors);
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Agenda met kwartaalcijfers en dividenden (aangekondigd) als iCalendar-bestand
async function buildIcs(env) {
  let ev = null;
  try { ev = JSON.parse((await getKv(env, 'events')) || 'null'); } catch (e) { ev = null; }
  const esc2 = (t) => String(t).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const d8 = (s) => String(s).slice(0, 10).replace(/-/g, '');
  const next = (s) => { const d = new Date(String(s).slice(0, 10) + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10).replace(/-/g, ''); };
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//investment-tracker//NL', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Beleggingen', 'X-WR-TIMEZONE:Europe/Amsterdam', 'REFRESH-INTERVAL;VALUE=DURATION:PT12H', 'X-PUBLISHED-TTL:PT12H'];
  const add = (uid, date, summary, desc) => {
    lines.push('BEGIN:VEVENT', 'UID:' + uid + '@investment-tracker', 'DTSTAMP:' + stamp, 'DTSTART;VALUE=DATE:' + d8(date), 'DTEND;VALUE=DATE:' + next(date),
      'SUMMARY:' + esc2(summary), 'DESCRIPTION:' + esc2(desc), 'TRANSP:TRANSPARENT', 'END:VEVENT');
  };
  if (ev) {
    (ev.earnings || []).forEach((e) => add('earn-' + e.ticker + '-' + e.date, e.date, 'Kwartaalcijfers ' + e.ticker,
      'Verwachte winst per aandeel: ' + (e.epsEst != null ? e.epsEst : 'onbekend') + '. Bron: Financial Modeling Prep.'));
    (ev.dividends || []).filter((d) => d.announced).forEach((d) => {
      if (d.exDate) add('exdiv-' + d.ticker + '-' + d.exDate, d.exDate, 'Ex-dividend ' + d.ticker, 'Wie het aandeel vóór deze dag heeft, krijgt het dividend' + (d.estEur != null ? ' (ongeveer €' + d.estEur.toFixed(2) + ' bruto).' : '.'));
      if (d.payDate) add('pay-' + d.ticker + '-' + d.payDate, d.payDate, 'Dividend ' + d.ticker + (d.estEur != null ? ' ≈ €' + d.estEur.toFixed(2) : ''), 'Uitbetaling van het dividend. Bron: Financial Modeling Prep.');
    });
  }
  lines.push('END:VCALENDAR');
  // Regels van max. 75 tekens (iCalendar)
  return lines.map((l) => { let out = '', rest = l; while (rest.length > 74) { out += rest.slice(0, 74) + '\r\n '; rest = rest.slice(74); } return out + rest; }).join('\r\n') + '\r\n';
}

// De meegestuurde code: bij voorkeur in de Authorization-kop, ?token= blijft voor oude clients
function givenToken(request, url) {
  const h = request.headers.get('Authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7) : (url.searchParams.get('token') || '');
}

function authorized(request, url, env) {
  const want = env.WEB_TOKEN || '';
  if (!want) return false;
  const given = givenToken(request, url);
  if (given.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

// Toegang: de toegangscode (WEB_TOKEN, geheim bij Cloudflare) of een apparaatcode die via de site is
// gemaakt. Van een apparaatcode bewaart de Worker alleen de SHA-256, dus de code zelf staat nergens.
async function authCheck(request, url, envIn) {
  if (authorized(request, url, envIn)) return { ok: true, kind: 'master' };
  const given = givenToken(request, url);
  if (given.length < 20 || given.length > 120) return { ok: false };
  try {
    await ensureSchema(envIn);
    const list = await sessionList(envIn);
    const hash = await sha256Hex(given);
    const i = list.findIndex((x) => x && typeof x.hash === 'string' && safeEqual(x.hash, hash));
    if (i < 0) return await leesCheck(request, url, envIn, hash);
    const s = list[i];
    const now = Date.now();
    if (s.until && Date.parse(s.until) < now) {
      list.splice(i, 1);
      await setKv(envIn, 'sessions', JSON.stringify(list));
      return { ok: false, error: 'De code van dit apparaat is verlopen. Log opnieuw in.' };
    }
    // Laatst gezien hoogstens één keer per uur wegschrijven
    if (!s.seen || now - Date.parse(s.seen) > HOUR_MS) { s.seen = isoLocal(now); await setKv(envIn, 'sessions', JSON.stringify(list)); }
    return { ok: true, kind: 'session', id: s.id };
  } catch (e) { return { ok: false }; }
}

// ---------- Codes met alleen leesrechten ----------
// Dit is de enige plek die bepaalt wat zo'n code mag. Alles wat hier niet staat, wordt geweigerd: ook elk adres dat
// later bijkomt. Een leescode komt dus nooit bij orders, sleutels, instellingen, reservekopieën, apparaten of links.
//   lees  meekijken met een afgeschermde kopie van de portefeuille
//   kort  een paar getallen (dashboard aan de muur, widget); alleen deze mag in het adres staan
//   sync  het eigen apparaat dat op de achtergrond de stand ophaalt (service worker)
const LEES_MAG = {
  lees: ['GET /api/lees', 'GET /api/kort'],
  kort: ['GET /api/kort'],
  sync: ['GET /api/data'],
};
async function leesList(env) { try { const l = JSON.parse((await getKv(env, 'leescodes')) || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } }
async function leesCheck(request, url, env, hash) {
  const list = await leesList(env), now = Date.now();
  const s = list.find((x) => x && typeof x.hash === 'string' && safeEqual(x.hash, hash));
  if (!s) return { ok: false };
  if (s.until && !(s.until > now)) {
    await setKv(env, 'leescodes', JSON.stringify(list.filter((x) => x !== s)));
    return { ok: false, error: 'Deze leescode is verlopen. Vraag de eigenaar om een nieuwe.' };
  }
  const mag = Object.hasOwn(LEES_MAG, s.soort) ? LEES_MAG[s.soort] : [];
  const inAdres = !(request.headers.get('Authorization') || '').startsWith('Bearer ');
  if (!mag.includes(request.method + ' ' + url.pathname) || (inAdres && s.soort !== 'kort') || url.searchParams.has('fresh')) {
    return { ok: false, status: 403, error: 'Deze code mag alleen meekijken.' };
  }
  if (!s.seen || now - Date.parse(s.seen) > HOUR_MS) { s.seen = isoLocal(now); await setKv(env, 'leescodes', JSON.stringify(list)); }
  return { ok: true, kind: 'lees', id: s.id, soort: s.soort, bedragen: s.bedragen === true };
}

// =====================================================================
// ---------- Logboek en apparaatcodes ----------

// Logboek: wat er met je tracker gebeurde (sleutels gewijzigd, inloggen, orders, deel-links, apparaatcodes).
// Alleen korte beschrijvingen: nooit een sleutel, code, bedrag of e-mailadres.
async function auditList(env) { try { const l = JSON.parse((await getKv(env, 'audit')) || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } }
async function auditLog(env, kind, msg) {
  try {
    const list = await auditList(env);
    list.push({ at: isoLocal(Date.now()), kind: String(kind || '').slice(0, 24), msg: String(msg == null ? '' : msg).replace(/[\u0000-\u001f]/g, ' ').slice(0, 160) });
    await setKv(env, 'audit', JSON.stringify(list.slice(-100)));
  } catch (e) { console.error('logboek', e); }
}

// kv 'sessions' = [{ id, hash, label, at, seen, until }]
const SESSION_MAX = 10;
async function sessionList(env) { try { const l = JSON.parse((await getKv(env, 'sessions')) || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } }
const sessionPublic = (s) => ({ id: s.id, label: s.label, at: s.at, seen: s.seen, until: s.until || null });

async function newSession(env, label, days) {
  const list = await sessionList(env);
  const token = b64u(crypto.getRandomValues(new Uint8Array(24)));
  const d = Number(days);
  const now = Date.now();
  const s = {
    id: b64u(crypto.getRandomValues(new Uint8Array(6))),
    hash: await sha256Hex(token),
    label: (String(label || '').replace(/[^A-Za-z0-9 /+.()-]/g, '').trim().slice(0, 40)) || 'Apparaat',
    at: isoLocal(now), seen: isoLocal(now),
    until: d > 0 && d <= 400 ? isoLocal(now + d * 864e5) : null,
  };
  await setKv(env, 'sessions', JSON.stringify(list.concat([s]).slice(-SESSION_MAX)));
  await auditLog(env, 'apparaat', 'eigen code gemaakt voor ' + s.label);
  return { token, session: sessionPublic(s) };
}

async function revokeThings(env, body) {
  const out = { devices: 0, links: [] };
  if (body && body.devices) {
    out.devices = (await sessionList(env)).length + (await leesList(env)).length;
    // Ook de leescodes, een openstaande QR-code en de knop "Een dag stil" in oude meldingen
    for (const [k, v] of [['sessions', '[]'], ['leescodes', '[]'], ['koppel', ''], ['stil_code', '']]) await setKv(env, k, v);
    await auditLog(env, 'apparaat', 'alle apparaatcodes ingetrokken (' + out.devices + ')');
  }
  if (body && body.links) {
    if (await getKv(env, 'share')) { await setKv(env, 'share', 'null'); await setBig(env, 'data_share', ''); out.links.push('deel-link'); }
    if (await getKv(env, 'cal_token')) { await setKv(env, 'cal_token', ''); out.links.push('agenda-link'); }
    if (out.links.length) await auditLog(env, 'link', 'ingetrokken: ' + out.links.join(' en '));
  }
  return out;
}

export {
  LEES_MAG, auditList, auditLog, authCheck, buildIcs, corsHeaders, json, leesList, loginWithT212, newSession, revokeThings, safeEqual,
  saveDataCache, sessionList, sessionPublic, sha256Hex,
};
