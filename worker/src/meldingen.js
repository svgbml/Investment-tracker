// Investeringstracker – meldingen op telefoon en computer, en de weekmail.
import { soortGroep } from './fondsen.js';
import { ymdUTC } from './bronnen.js';
import { getSettings } from './instellingen.js';
import { DISCORD_BLOKKEN, discordAdres, kanaalConf, siteAdres, soortVan, stilCode, stilTot, stuurDiscord, wil } from './kanalen.js';
import {
  ETF_RE, HOUR_MS, SYMBOL_MAP, TOTAL, featureFlags, fetch, getKv, hourStart, isoLocal, noteExtError, parts, setKv,
  srcBackup, srcFail, srcOk } from './kern.js';
import { ensureMarketTables, lastRows } from './markt.js';

// =====================================================================
// ---------- Meldingen op je telefoon of computer (Web Push, zonder externe dienst) ----------
// De Worker maakt zelf een sleutelpaar (VAPID) en versleutelt elke melding volgens RFC 8291 (aes128gcm).
// Abonnementen (een adres van de pushdienst van je browser) staan in kv 'push_subs'.
const b64u = (buf) => { const a = new Uint8Array(buf); let s = ''; for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = (s) => { let t = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (t.length % 4) t += '='; return Uint8Array.from(atob(t), (c) => c.charCodeAt(0)); };
const concatBytes = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; a.forEach((x) => { o.set(x, i); i += x.length; }); return o; };
async function hmacSha256(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
// HKDF met één blok (genoeg voor sleutels tot 32 bytes)
async function hkdf(salt, ikm, info, len) {
  const prk = await hmacSha256(salt, ikm);
  return (await hmacSha256(prk, concatBytes(info, new Uint8Array([1])))).slice(0, len);
}

async function vapidKeys(env) {
  let v = null;
  try { v = JSON.parse((await getKv(env, 'vapid')) || 'null'); } catch (e) { v = null; }
  if (v && v.jwk && v.pub) return v;
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  v = { jwk: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) };
  await setKv(env, 'vapid', JSON.stringify(v));
  return v;
}

async function vapidHeader(env, endpoint) {
  const v = await vapidKeys(env);
  const te = new TextEncoder();
  const enc = (o) => b64u(te.encode(JSON.stringify(o)));
  const sub = (await getKv(env, 'self_origin')) || 'https://github.com/svgbml/Investment-tracker';
  const unsigned = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub });
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(unsigned));
  return 'vapid t=' + unsigned + '.' + b64u(sig) + ', k=' + v.pub;
}

// Versleutel een bericht voor één abonnement (RFC 8291, één record)
async function encryptPush(sub, text) {
  const te = new TextEncoder();
  const uaPub = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(auth, shared, concatBytes(te.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concatBytes(te.encode(text), new Uint8Array([2]))));
  return concatBytes(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPub.length]), asPub, ct);
}

async function pushDevices(env) { try { return JSON.parse((await getKv(env, 'push_subs')) || '[]'); } catch (e) { return []; } }
// Iedereen die meldingen krijgt: apparaten en, als de webhook is ingevuld, Discord. Alleen om te zien of er iemand
// luistert (.length); wie de lijst wil wijzigen gebruikt pushDevices.
async function pushSubs(env) {
  const list = await pushDevices(env);
  return list.length || !(await discordAdres(env)) ? list : [{ discord: true }];
}

// Eén bericht van een lijst meldingen: één gaat zoals hij is, meer worden samengevat
function bundel(items) {
  if (items.length < 2) return items[0] || null;
  return { title: items.length + ' meldingen van je tracker', body: items.map((x) => '\u2022 ' + x.title).join('\n').slice(0, 290), url: '#overzicht', tag: 'bundel' };
}
// Stuurt een melding (of een lijst) naar alle apparaten en kanalen die deze soort willen; verlopen abonnementen
// (404/410) worden opgeruimd
async function sendPush(env, msgs) {
  const items = [].concat(msgs);
  let sent = 0;
  try {
    const D = (await kanaalConf(env)).discord, l = items.filter((x) => wil(D, x.soort));
    if (l.length) sent += await stuurDiscord(env, l.length > DISCORD_BLOKKEN ? bundel(l) : l);
  } catch (e) { console.error('discord', e); }
  if (!(await pushDevices(env)).length) return sent;
  // Voor de knop "Een dag stil" in de melding (zie stilCode in kanalen.js)
  const origin = await getKv(env, 'self_origin'), stil = origin ? { u: origin + '/api/stil', c: await stilCode(env) } : null;
  return sent + await naarApparaten(env, (s) => {
    const msg = bundel(items.filter((x) => wil(s, x.soort)));
    return msg && { title: String(msg.title || 'Investeringstracker').slice(0, 80), body: String(msg.body || '').slice(0, 300), url: msg.url || '', tag: msg.tag || '', urgent: !!msg.urgent, ...(stil ? { stil } : {}) };
  });
}
// Versleutelt en stuurt per apparaat wat maak(apparaat) teruggeeft (niets: dat apparaat overslaan)
async function naarApparaten(env, maak, kop) {
  const subs = await pushDevices(env), keep = [];
  let sent = 0;
  for (const s of subs) {
    const msg = maak(s);
    if (!msg) { keep.push(s); continue; }
    try {
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: msg.urgent ? 'high' : 'normal', Authorization: await vapidHeader(env, s.endpoint), ...kop },
        body: await encryptPush(s, JSON.stringify(msg)),
      });
      if (res.status === 404 || res.status === 410) continue;
      keep.push(s);
      if (res.ok) sent++; else await noteExtError(env, 'push', 'De pushdienst gaf ' + res.status + '.');
    } catch (e) { keep.push(s); await noteExtError(env, 'push', String(e.message || e)); }
  }
  if (keep.length !== subs.length) await setKv(env, 'push_subs', JSON.stringify(keep));
  if (sent) await noteExtError(env, 'push', null);
  return sent;
}

// Stille uren staan uit (quietFrom gelijk aan quietTo) en meldingen gaan los, niet gebundeld
const ALERT_DEFAULTS = { move: 5, earnings: true, insider: true, drift: 5, quietFrom: 0, quietTo: 0, digest: false, digestHour: 18, ratings: true, news: 'all', ma: 200, maWatch: true, breakeven: true,
  dip: 15, top: true, rsi: false, trail: 0, gain: 0, conc: 0, cashIdle: 0, pieDrift: 5, pieBuy: true, pieSrc: true, pfDip: 10, divChange: true, corp: true, ath: true, week: false, rek: 25 };
async function alertRules(env) { const s = await getSettings(env); return Object.assign({}, ALERT_DEFAULTS, (s && s.alerts) || {}); }

// Eén keer per sleutel (bijvoorbeeld "move|2026-11-17|AAPL"); de laatste 400 sleutels worden onthouden.
// 'at' is het moment van de meting: stille uren en de dagbundel worden daaraan afgemeten, niet aan de klok
// op het moment dat deze functie toevallig draait (die lopen in de cron gelijk, maar in tests niet).
async function alertOnce(env, key, msg, at) {
  let sent = {};
  try { sent = JSON.parse((await getKv(env, 'alerts_sent')) || '{}'); } catch (e) { sent = {}; }
  if (sent[key]) return false;
  const rules = await alertRules(env);
  const now = at ? new Date(at) : new Date();
  // Stille uren en de dagbundel gelden voor alle meldingen, ook de dringende: anders is "stil" niet stil.
  // Wat wacht, gaat als één melding uit zodra het weer mag (flushAlerts).
  const quiet = inQuiet(rules, now) || !!(await stilTot(env));
  const bundle = !!rules.digest;
  let n = 0;
  msg = Object.assign({ soort: soortVan(key) }, msg);
  if (quiet || bundle) await queueAlert(env, msg, quiet ? 'stille uren' : 'dagbundel');
  else { n = await sendPush(env, msg); await alertLogAdd(env, { title: msg.title, body: String(msg.body || '').slice(0, 160), mode: 'direct', devices: n }); }
  sent[key] = isoLocal(Date.now());
  const keys = Object.keys(sent);
  if (keys.length > 400) keys.slice(0, keys.length - 400).forEach((k) => { delete sent[k]; });
  await setKv(env, 'alerts_sent', JSON.stringify(sent));
  return n > 0;
}

// Na een meting: posities (en het totaal) die vandaag meer bewegen dan de drempel
async function alertMoves(env, rows, now) {
  if (!(await pushSubs(env)).length) return '';
  const rules = await alertRules(env);
  const lim = Number(rules.move);
  if (!(lim > 0)) return '';
  const day = parts(now).day;
  const { results } = await env.DB.prepare('SELECT ticker, close FROM days WHERE day = (SELECT MAX(day) FROM days WHERE day < ?)').bind(day).all();
  const prev = new Map(results.map((r) => [r.ticker, r.close]));
  // Waarde per stuk bij de laatste meting van vóór vandaag: dan telt alleen de koers, niet wat je bijkocht of verkocht
  const per = new Map();
  try {
    const midnight = hourStart(now.getTime()) - parts(now).hour * HOUR_MS;
    const pq = (await lastRows(env, midnight)) || [];
    pq.forEach((p) => { if (p.qty > 0 && p.value > 0) per.set(p.ticker, p.value / p.qty); });
  } catch (e) { /* dan zoals voorheen tegen het dagslot */ }
  // Totaal: je huidige posities tegen hun koers van gisteren
  let totNow = 0, totPrev = 0, totVal = 0;
  rows.forEach((r) => { if (r.ticker === TOTAL || !(r.value > 0)) return; totVal += r.value; if (per.has(r.ticker) && r.qty > 0) { totNow += r.value; totPrev += per.get(r.ticker) * r.qty; } });
  const hits = [];
  for (const r of rows) {
    const c = prev.get(r.ticker);
    let ch = null;
    if (r.ticker === TOTAL) { if (totPrev > 0 && totNow >= totVal * 0.8) ch = totNow / totPrev - 1; }
    else if (per.has(r.ticker) && r.qty > 0 && r.value > 0) ch = r.value / r.qty / per.get(r.ticker) - 1;
    if (ch == null) { if (!(c > 0) || !(r.value > 0)) continue; ch = r.value / c - 1; }
    const need = r.ticker === TOTAL ? lim / 2 : lim;
    // Meer dan 25% is bijna altijd een aankoop of verkoop, geen koersbeweging
    if (Math.abs(ch) * 100 >= need && Math.abs(ch) < 0.25) hits.push({ r, ch });
  }
  for (const h of hits.slice(0, 5)) {
    const tot = h.r.ticker === TOTAL;
    const pct = (h.ch > 0 ? '+' : '−') + (Math.abs(h.ch) * 100).toFixed(1).replace('.', ',') + '%';
    await alertOnce(env, 'move|' + day + '|' + h.r.ticker + '|' + (h.ch > 0 ? 'u' : 'd'), {
      title: (tot ? 'Je portefeuille' : h.r.ticker) + ' ' + pct + ' vandaag',
      body: tot ? 'Je beleggingen bewegen vandaag meer dan gewoonlijk.' : (h.r.name || h.r.ticker) + ' ' + (h.ch > 0 ? 'stijgt' : 'daalt') + ' ' + pct + ' sinds het slot van de vorige handelsdag.',
      url: tot ? '#overzicht' : '#bedrijf/' + encodeURIComponent(h.r.ticker), tag: 'move-' + h.r.ticker, urgent: Math.abs(h.ch) >= lim * 2 / 100,
    }, now);
  }
  return hits.length ? hits.length + ' meldingen over koersbewegingen.' : '';
}

// Elke ochtend: kwartaalcijfers van je aandelen die morgen komen
async function alertEarnings(env) {
  if (!(await pushSubs(env)).length) return '';
  const rules = await alertRules(env);
  if (!rules.earnings) return '';
  let ev = null;
  try { ev = JSON.parse((await getKv(env, 'events')) || 'null'); } catch (e) { ev = null; }
  const tomorrow = parts(new Date(Date.now() + 864e5)).day;
  const list = ((ev && ev.earnings) || []).filter((e) => e.date === tomorrow);
  for (const e of list.slice(0, 5)) {
    await alertOnce(env, 'earn|' + e.date + '|' + e.ticker, { title: e.ticker + ': morgen kwartaalcijfers', body: 'Verwachte winst per aandeel ' + (e.epsEst != null ? String(e.epsEst).replace('.', ',') : 'onbekend') + '.', url: '#bedrijf/' + encodeURIComponent(e.ticker), tag: 'earn-' + e.ticker });
  }
  return list.length ? list.length + ' meldingen over kwartaalcijfers.' : '';
}

// Je eigen aandelen met hun naam: uit de laatste meting, anders uit de laatste weekmeting; fondsen tellen niet mee
async function heldNamed(env) {
  let rows = (await lastRows(env)) || [];
  if (!rows.length) ({ results: rows } = await env.DB.prepare('SELECT ticker, name FROM positions WHERE date = (SELECT MAX(date) FROM positions)').all());
  return rows.filter((r) => !ETF_RE.test(r.name || ''));
}
// Zit dit aandeel in je portefeuille? (Meldingen over insiders, 13F en aanbevelingen gaan alleen over je eigen posities.)
async function isHeldTicker(env, tk) {
  try { return (await heldNamed(env)).some((r) => r.ticker === tk); } catch (e) { return false; }
}

// Na het ophalen bij Finnhub: nieuwe aankopen door bestuurders (alleen kopen met eigen geld, code P), alleen voor je posities
async function alertInsider(env, tk, prevList, newList) {
  if (!(await pushSubs(env)).length) return;
  const rules = await alertRules(env);
  if (!rules.insider) return;
  if (!(await isHeldTicker(env, tk))) return;
  const seen = new Set((prevList || []).map((x) => x.date + '|' + x.name + '|' + x.change));
  const since = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
  const month = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const buyers = new Set((newList || []).filter((y) => y.code === 'P' && y.date >= month).map((y) => y.name)).size;
  for (const x of (newList || []).filter((y) => y.code === 'P' && y.date >= since && !seen.has(y.date + '|' + y.name + '|' + y.change)).slice(0, 2)) {
    await alertOnce(env, 'ins|' + tk + '|' + x.date + '|' + x.name, {
      title: tk + ': bestuurder koopt aandelen',
      body: (x.name || 'Een bestuurder') + ' kocht ' + (x.change || '?') + ' aandelen' + (x.price ? ' à $' + x.price : '') + ' op ' + x.date + '.' +
        (buyers > 1 ? ' ' + buyers + ' bestuurders kochten deze maand.' : ''),
      url: '#bedrijf/' + encodeURIComponent(tk), tag: 'ins-' + tk,
    });
  }
}

// Melding als analisten binnen een week duidelijk van mening veranderen over een aandeel dat je hebt.
// Pas vanaf 7 dagen geschiedenis (recHist), anders lijkt de eerste meting zelf een verschuiving.
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
async function alertRatings(env, tk, out) {
  if (!(await pushSubs(env)).length) return;
  const rules = await alertRules(env);
  if (rules.ratings === false) return;
  const H = (Array.isArray(out.recHist) ? out.recHist : []).filter((x) => Array.isArray(x) && x[0]);
  if (H.length < 2 || !(dayDiff(H[0][0], H[H.length - 1][0]) >= 7)) return;
  const cur = H[H.length - 1];
  const old = H.filter((x) => x[0] <= ymdUTC(Date.now() - 7 * 864e5)).pop();
  if (!old || old === cur) return;
  const pos = (x) => (x[1] || 0) + (x[2] || 0);
  const tot = (x) => (x[1] || 0) + (x[2] || 0) + (x[3] || 0) + (x[4] || 0) + (x[5] || 0);
  const d = pos(cur) - pos(old);
  if (Math.abs(d) < 2) return;
  if (!(await isHeldTicker(env, tk))) return;
  const t0 = Number(old[6]), t1 = Number(cur[6]);
  const dT = isFinite(t0) && isFinite(t1) && t0 > 0 ? t1 / t0 - 1 : null;
  const n = Math.abs(d);
  await alertOnce(env, 'rat|' + tk + '|' + Math.floor(Date.now() / (7 * 864e5)) + '|' + (d > 0 ? 'u' : 'd'), {
    title: tk + ': ' + n + ' analist' + (n === 1 ? '' : 'en') + (d > 0 ? ' meer' : ' minder') + ' positief deze week',
    body: 'Nu zegt ' + pos(cur) + ' van de ' + tot(cur) + ' analisten kopen (was ' + pos(old) + ' van ' + tot(old) + ').' +
      (dT != null && Math.abs(dT) >= 0.02 ? ' Het gemiddelde koersdoel ging ' + (dT > 0 ? 'omhoog' : 'omlaag') + ' met ' + Math.round(Math.abs(dT) * 100) + '%.' : ''),
    url: '#bedrijf/' + encodeURIComponent(tk), tag: 'rat-' + tk,
  });
}

// Namen uit een 13F-opgave naast je eigen posities leggen: "APPLE INC" hoort bij Apple
const f13Name = (s) => String(s || '').toUpperCase().replace(/[^A-Z ]+/g, ' ')
  .replace(/\b(INC|CORP|CORPORATION|CO|COMPANY|LTD|PLC|NEW|CL|CLASS|HLDGS|HOLDING|HOLDINGS|GROUP|THE|SA|NV|AG|ADR|COM|SHS|TR|LLC|LP)\b/g, ' ')
  .replace(/\s+/g, ' ').trim();
// Melding als een grote belegger in een aandeel stapt dat jij ook hebt, of zijn positie flink wijzigt
async function alert13F(env, label, cik, acc, top, before) {
  if (!(await pushSubs(env)).length) return;
  const rules = await alertRules(env);
  if (!rules.insider) return;
  const held = (await heldNamed(env)).map((r) => ({ tk: r.ticker, key: f13Name(r.name) })).filter((x) => x.key.length >= 3);
  if (!held.length) return;
  const was = new Map((before || []).map((x) => [x.name, x]));
  const who = String(label).split(' (')[0];
  for (const x of top) {
    const key = f13Name(x.name);
    const hit = held.find((h) => key === h.key || key.startsWith(h.key + ' ') || h.key.startsWith(key + ' '));
    if (!hit) continue;
    const p = was.get(x.name);
    const chg = p && p.shares ? x.shares / p.shares - 1 : null;
    if (p && !(chg != null && Math.abs(chg) >= 0.2)) continue;
    const pct = Math.round((x.pct || 0) * 100);
    await alertOnce(env, 'f13|' + cik + '|' + acc + '|' + hit.tk, {
      title: hit.tk + ': ' + who + (!p ? ' stapte in' : chg > 0 ? ' kocht bij' : ' bouwde af'),
      body: who + ' meldt ' + (!p ? 'een nieuwe positie' : 'een wijziging van ' + (chg > 0 ? '+' : '−') + Math.round(Math.abs(chg) * 100) + '%') +
        ' in ' + x.name + ' (' + pct + '% van hun portefeuille), volgens de kwartaalopgave bij de SEC.',
      url: '#bedrijf/' + encodeURIComponent(hit.tk), tag: 'f13-' + hit.tk,
    });
  }
}

// Na de weeksnapshot: verdeling wijkt te veel af van je streefverdeling
async function alertDrift(env, day) {
  if (!(await pushSubs(env)).length) return '';
  const s = await getSettings(env);
  const rules = await alertRules(env);
  const lim = Number(rules.drift);
  const t = (s && s.targets) || {};
  if (!(lim > 0) || !Object.keys(t).length) return '';
  const { results: pos } = await env.DB.prepare('SELECT ticker, name, value FROM positions WHERE date = ?').bind(day).all();
  const total = pos.reduce((n, p) => n + (p.value || 0), 0);
  if (!total) return '';
  const g = new Map();
  if (s.targetMode === 'sector') {
    await ensureMarketTables(env);
    const { results: pr } = await env.DB.prepare('SELECT symbol, data FROM ext_profile').all();
    const sec = new Map(pr.map((r) => { try { return [r.symbol, JSON.parse(r.data).sector]; } catch (e) { return [r.symbol, null]; } }));
    pos.forEach((p) => { const k = soortGroep(p.name, ((s.prefs || {}).soorten || {})[p.ticker]) || sec.get(SYMBOL_MAP[p.ticker] || p.ticker) || '@unknown'; g.set(k, (g.get(k) || 0) + p.value); });
  } else pos.forEach((p) => g.set(p.ticker, (g.get(p.ticker) || 0) + p.value));
  const diffs = Object.entries(t).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, (g.get(k) || 0) / total * 100 - Number(v)]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const big = diffs.filter((d) => Math.abs(d[1]) >= lim);
  if (!big.length) return '';
  const txt = big.slice(0, 3).map(([k, d]) => (k === '@funds' ? 'fondsen' : k) + ' ' + (d > 0 ? '+' : '−') + Math.abs(d).toFixed(1).replace('.', ',') + ' pp').join(', ');
  await alertOnce(env, 'drift|' + day, { title: 'Je verdeling wijkt af van je doel', body: txt + '. De inleg-assistent op Plannen laat zien wat je met nieuwe inleg kunt kopen.', url: '#plannen', tag: 'drift' });
  return 'Melding: verdeling wijkt af (' + txt + ').';
}

// =====================================================================
// ---------- Weekoverzicht per e-mail (optioneel, via Resend) ----------
// Staat standaard uit (functie 'weeklyMail'). Nodig: RESEND_KEY en MAIL_TO; MAIL_FROM is optioneel.
// Lukt mailen niet, dan gaat het overzicht als melding naar je telefoon (als je meldingen aan hebt).
async function weekSummary(env) {
  const { results: wk } = await env.DB.prepare('SELECT date, account_value, net_deposits FROM weeks ORDER BY date DESC LIMIT 2').all();
  if (!wk.length) return null;
  const [w1, w0] = wk;
  const res = w0 ? (w1.account_value - w0.account_value) - (w1.net_deposits - w0.net_deposits) : null;
  const pct = w0 && w0.account_value ? res / w0.account_value : null;
  const from = new Date(new Date(w1.date + 'T12:00:00Z').getTime() - 8 * 864e5).toISOString().slice(0, 10);
  const { results: dr } = await env.DB.prepare('SELECT ticker, day, close FROM days WHERE day >= ? AND day <= ? AND ticker != ? ORDER BY day').bind(from, w1.date, TOTAL).all();
  const by = new Map();
  dr.forEach((r) => { const o = by.get(r.ticker) || { a: r.close, b: r.close }; o.b = r.close; by.set(r.ticker, o); });
  const movers = [...by.entries()].map(([tk, o]) => [tk, o.a > 0 ? o.b / o.a - 1 : null]).filter((x) => x[1] != null && Math.abs(x[1]) < 0.4).sort((a, b) => b[1] - a[1]);
  return { date: w1.date, account: w1.account_value, deposits: w1.net_deposits, res, pct, up: movers.slice(0, 3), down: movers.slice(-3).reverse().filter((m) => !movers.slice(0, 3).includes(m)) };
}

const nlPct = (v) => (v == null ? '–' : (v >= 0 ? '+' : '−') + (Math.abs(v) * 100).toFixed(1).replace('.', ',') + '%');
const nlEur = (v) => (v == null ? '–' : (v < 0 ? '−' : '') + '€ ' + Math.abs(v).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.'));

// Hetzelfde overzicht als melding, voor wie geen e-mail wil (regel 'week'); één keer per weekmeting
async function weekPush(env) {
  if (!(await alertRules(env)).week || !(await pushSubs(env)).length) return false;
  const S = await weekSummary(env);
  if (!S || S.pct == null) return false;
  const top = (l) => l.map(([tk, v]) => tk + ' ' + nlPct(v)).join(', ');
  await alertOnce(env, 'week|' + S.date, { title: 'Je week: ' + nlPct(S.pct), url: '#overzicht', tag: 'week',
    body: [(await getSettings(env)).mailAmounts !== false ? 'Resultaat ' + nlEur(S.res) + '.' : '', S.up.length ? 'Stijgers: ' + top(S.up) + '.' : '', S.down.length ? 'Dalers: ' + top(S.down) + '.' : ''].filter(Boolean).join(' ') });
  return true;
}
async function weeklyMail(env, test) {
  const flags = await featureFlags(env);
  const pushed = !test && await weekPush(env).catch((e) => { console.error('weekmelding', e); return false; });
  if (!test && !flags.weeklyMail) return '';
  if (!env.RESEND_KEY || !env.MAIL_TO) { if (test) throw new Error('Vul bij Koppelingen een Resend-sleutel en je e-mailadres in.'); return ''; }
  const S = await weekSummary(env);
  if (!S) { if (test) throw new Error('Er is nog geen weekmeting om te versturen.'); return ''; }
  const amounts = (await getSettings(env)).mailAmounts !== false;
  const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const lines = ['Rendement deze week: ' + nlPct(S.pct) + (amounts ? ' (' + nlEur(S.res) + ')' : '')];
  if (amounts) lines.push('Accountwaarde: ' + nlEur(S.account) + ', netto gestort ' + nlEur(S.deposits));
  if (S.up.length) lines.push('Stijgers: ' + S.up.map(([tk, v]) => tk + ' ' + nlPct(v)).join(', '));
  if (S.down.length) lines.push('Dalers: ' + S.down.map(([tk, v]) => tk + ' ' + nlPct(v)).join(', '));
  const site = await siteAdres(env);
  const subject = 'Weekoverzicht ' + S.date + ': ' + nlPct(S.pct);
  const text = lines.join('\n') + (site ? '\n\nBekijk alles: ' + site : '') + '\n\nJe ontvangt deze mail omdat het weekoverzicht per e-mail aanstaat in je tracker (Instellingen > Koppelingen).';
  const html = '<div style="font-family:system-ui,sans-serif;font-size:15px;color:#14181F;max-width:520px">' +
    '<p style="color:#5B6472;margin:0">Weekoverzicht tot ' + esc(S.date) + '</p>' +
    '<p style="font-size:34px;font-weight:700;margin:6px 0;color:' + ((S.pct || 0) >= 0 ? '#0B7A4B' : '#B4311F') + '">' + esc(nlPct(S.pct)) + '</p>' +
    lines.slice(amounts ? 1 : 0).map((l) => '<p style="margin:4px 0">' + esc(l) + '</p>').join('') +
    (site ? '<p style="margin-top:16px"><a href="' + esc(site) + '" style="color:#2B5BD7">Open de tracker</a></p>' : '') +
    '<p style="color:#5B6472;font-size:12px">Je ontvangt deze mail omdat het weekoverzicht per e-mail aanstaat in je tracker. Uitzetten: Instellingen &gt; Koppelingen.</p></div>';
  let err = null;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM || 'Investeringstracker <onboarding@resend.dev>', to: [env.MAIL_TO], subject, html, text }),
    });
    if (!res.ok) { const b = await res.json().catch(() => ({})); err = 'Resend gaf ' + res.status + (b && b.message ? ': ' + String(b.message).slice(0, 120) : ''); }
  } catch (e) { err = String(e.message || e); }
  if (err) {
    await noteExtError(env, 'mail', err);
    await srcFail(env, 'resend', err);
    // Reserve: dezelfde samenvatting als melding
    const n = pushed ? 0 : await sendPush(env, { title: subject, body: lines.join(' · '), url: '#overzicht', tag: 'week', soort: 'week' });
    if (n) await srcBackup(env, 'resend', 'pushmelding');
    if (test) throw new Error(err + (n ? '. Het overzicht is wel als melding verstuurd.' : ''));
    return 'Weekmail mislukt' + (n ? ', als melding verstuurd' : '') + '.';
  }
  await noteExtError(env, 'mail', null);
  await srcOk(env, 'resend');
  return 'Weekmail verstuurd naar ' + env.MAIL_TO.replace(/(.).*(@.*)/, '$1…$2') + '.';
}

// ---------- Meldingen: stille uren, dagbundel en een kort logboek ----------
// alerts: { quietFrom, quietTo (uur, 0-23; gelijk = uit), digest (bundelen), digestHour } – zie ALERT_DEFAULTS
function inQuiet(rules, now) {
  const f = Math.floor(Number(rules.quietFrom)), t = Math.floor(Number(rules.quietTo));
  if (!(f >= 0 && f <= 23) || !(t >= 0 && t <= 23) || f === t) return false;
  const h = Number(parts(now).hm.slice(0, 2));
  return f < t ? h >= f && h < t : h >= f || h < t;
}

async function alertLogAdd(env, o) {
  try {
    let list = [];
    try { list = JSON.parse((await getKv(env, 'alert_log')) || '[]'); } catch (e) { list = []; }
    list.push(Object.assign({ at: isoLocal(Date.now()) }, o));
    await setKv(env, 'alert_log', JSON.stringify(list.slice(-60)));
  } catch (e) { console.error('meldingslog', e); }
}
async function alertQueue(env) { try { const l = JSON.parse((await getKv(env, 'alert_queue')) || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } }

// Een melding die nu niet mag (stille uren) of die gebundeld wordt, gaat in de wachtrij
async function queueAlert(env, msg, why) {
  const q = await alertQueue(env);
  q.push({ at: isoLocal(Date.now()), title: msg.title, body: msg.body, url: msg.url || '', tag: msg.tag || '', soort: msg.soort });
  await setKv(env, 'alert_queue', JSON.stringify(q.slice(-30)));
  await alertLogAdd(env, { title: msg.title, body: String(msg.body || '').slice(0, 160), mode: why, devices: 0 });
}

// Stuurt de wachtrij als één melding zodra het weer mag (na de stille uren, of in de dagbundel één keer per dag)
async function flushAlerts(env, now) {
  const q = await alertQueue(env);
  if (!q.length) return '';
  const rules = await alertRules(env);
  if (inQuiet(rules, now) || await stilTot(env)) return '';
  const day = parts(now).day;
  if (rules.digest) {
    if ((await getKv(env, 'digest_day')) === day) return '';
    const h = Number(parts(now).hm.slice(0, 2));
    const want = Math.min(23, Math.max(0, Math.floor(Number(rules.digestHour)) || 18));
    if (h < want) return '';
    await setKv(env, 'digest_day', day);
  }
  await setKv(env, 'alert_queue', '[]');
  const msg = bundel(q);
  const n = await sendPush(env, q.map((x) => Object.assign({}, x, { tag: 'bundel' })));
  await alertLogAdd(env, { title: msg.title, body: String(msg.body || '').slice(0, 160), mode: 'bundel', devices: n, items: q.length });
  return q.length + (q.length === 1 ? ' melding' : ' meldingen') + ' uit de wachtrij verstuurd.';
}

export {
  ALERT_DEFAULTS, alert13F, alertDrift, alertEarnings, alertInsider, alertMoves, alertOnce, alertQueue, alertRatings,
  alertRules, b64u, flushAlerts, inQuiet, naarApparaten, nlEur, pushDevices, pushSubs, sendPush, vapidKeys, weeklyMail,
};
