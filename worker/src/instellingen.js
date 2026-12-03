// Investeringstracker – instellingen van de website.
import { buildData } from './gegevens.js';
import { FEATURE_DEFAULTS, getKv, isoLocal, setKv } from './kern.js';
import { WATCH_MAX } from './markt.js';
import { ALERT_DEFAULTS } from './meldingen.js';
import { TRADE_DEFAULTS } from './orders.js';
import { congressRefilter, followNames, senateWanted } from './politici.js';
import { saveDataCache } from './toegang.js';

// ---------- Instellingen van de website (streefverdeling, inleg, doel) ----------
async function getSettings(env) {
  try { return JSON.parse((await getKv(env, 'settings')) || '{}'); } catch (e) { return {}; }
}

async function saveSettings(env, body) {
  const cur = await getSettings(env);
  const clean = {};
  if (body && typeof body.targets === 'object' && body.targets) {
    clean.targets = {};
    Object.entries(body.targets).slice(0, 100).forEach(([k, v]) => {
      const n = Number(v);
      if (/^[A-Za-z0-9.@ _-]{1,40}$/.test(k) && isFinite(n) && n >= 0 && n <= 100) clean.targets[k] = Math.round(n * 10) / 10;
    });
  }
  ['monthly', 'goal', 'years'].forEach((k) => {
    if (body && body[k] !== undefined) { const n = Number(body[k]); if (isFinite(n) && n >= 0 && n < 1e9) clean[k] = n; }
  });
  if (body && typeof body.targetMode === 'string' && /^(position|sector)$/.test(body.targetMode)) clean.targetMode = body.targetMode;
  if (body && Array.isArray(body.watchlist)) {
    clean.watchlist = [...new Set(body.watchlist.map((x) => String(x || '').trim().toUpperCase()).filter((x) => /^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(x)))].slice(0, WATCH_MAX);
  }
  // Aankoopdagboek: korte notitie per aankoop (sleutel = ticker|tijdstip in ms)
  if (body && body.notes && typeof body.notes === 'object') {
    clean.notes = {};
    Object.entries(body.notes).slice(0, 400).forEach(([k, v]) => {
      const txt = String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 500);
      if (/^[A-Za-z0-9.@_-]{1,20}\|\d{9,14}$/.test(k) && txt) clean.notes[k] = txt;
    });
  }
  // Andere rekeningen of brokers, met de hand of uit een CSV ingevoerd
  if (body && Array.isArray(body.accounts)) {
    const n = (x, lo, hi) => { const v = Number(x); return isFinite(v) && v >= lo && v < hi ? Math.round(v * 1e6) / 1e6 : null; };
    const s = (x, len) => String(x == null ? '' : x).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, len);
    clean.accounts = body.accounts.slice(0, 10).map((a) => ({
      id: /^[a-z0-9]{1,16}$/.test(a && a.id) ? a.id : Math.random().toString(36).slice(2, 10),
      name: s(a && a.name, 40) || 'Rekening', broker: s(a && a.broker, 40), cash: n(a && a.cash, -1e9, 1e9) || 0,
      updated: /^\d{4}-\d{2}-\d{2}$/.test(a && a.updated) ? a.updated : null,
      holdings: (Array.isArray(a && a.holdings) ? a.holdings : []).slice(0, 80).map((h) => ({
        name: s(h && h.name, 60), tk: s(h && h.tk, 20).toUpperCase(), isin: s(h && h.isin, 12).toUpperCase(),
        qty: n(h && h.qty, 0, 1e9), value: n(h && h.value, 0, 1e9), cost: n(h && h.cost, 0, 1e9),
      })).filter((h) => h.name && h.value != null),
    }));
  }
  if (body && body.alerts && typeof body.alerts === 'object') {
    const a = body.alerts, num2 = (x, lo, hi) => { const v = Number(x); return isFinite(v) && v >= lo && v <= hi ? v : null; };
    const hr = (x) => { const v = Math.floor(Number(x)); return isFinite(v) && v >= 0 && v <= 23 ? v : 0; };
    clean.alerts = { move: num2(a.move, 0, 50), earnings: !!a.earnings, insider: !!a.insider, drift: num2(a.drift, 0, 50),
      quietFrom: hr(a.quietFrom), quietTo: hr(a.quietTo), digest: !!a.digest, digestHour: a.digestHour === undefined ? 18 : hr(a.digestHour), ratings: a.ratings !== false,
      news: ['all', 'official', 'off'].includes(a.news) ? a.news : 'all',
      ma: [0, 50, 100, 200].includes(Number(a.ma)) ? Number(a.ma) : ALERT_DEFAULTS.ma, maWatch: a.maWatch !== false, breakeven: a.breakeven !== false,
      // 0 = uit; een ontbrekend veld krijgt de standaard (oudere sites sturen het nog niet mee)
      dip: a.dip === undefined ? ALERT_DEFAULTS.dip : num2(a.dip, 0, 90) || 0, top: a.top !== false, rsi: a.rsi === true,
      trail: a.trail === undefined ? ALERT_DEFAULTS.trail : num2(a.trail, 0, 90) || 0, gain: a.gain === undefined ? ALERT_DEFAULTS.gain : num2(a.gain, 0, 1000) || 0,
      conc: a.conc === undefined ? ALERT_DEFAULTS.conc : num2(a.conc, 0, 100) || 0, cashIdle: a.cashIdle === undefined ? ALERT_DEFAULTS.cashIdle : num2(a.cashIdle, 0, 365) || 0,
      pieDrift: a.pieDrift === undefined ? ALERT_DEFAULTS.pieDrift : num2(a.pieDrift, 0, 50) || 0, pieBuy: a.pieBuy !== false, pieSrc: a.pieSrc !== false,
      pfDip: a.pfDip === undefined ? ALERT_DEFAULTS.pfDip : num2(a.pfDip, 0, 90) || 0, divChange: a.divChange !== false, corp: a.corp !== false,
      ath: a.ath !== false, week: a.week === true, rek: a.rek === undefined ? ALERT_DEFAULTS.rek : num2(a.rek, 0, 1e5) || 0 };
  }
  if (body && typeof body.mailAmounts === 'boolean') clean.mailAmounts = body.mailAmounts;
  if (body && typeof body.depositReminder === 'boolean') clean.depositReminder = body.depositReminder;
  // Grenzen voor kopen en verkopen (euro per order en per dag)
  if (body && body.tradeLimits && typeof body.tradeLimits === 'object') {
    const n = (x, d) => { const v = Number(x); return isFinite(v) && v > 0 && v <= 1e6 ? Math.round(v * 100) / 100 : d; };
    clean.tradeLimits = { perOrder: n(body.tradeLimits.perOrder, TRADE_DEFAULTS.perOrder), perDay: n(body.tradeLimits.perDay, TRADE_DEFAULTS.perDay) };
  }
  // Maatstaf om mee te vergelijken: een beurssymbool (koersen via dezelfde weg als de volglijst), leeg = geen
  if (body && typeof body.benchmark === 'string') {
    const b = body.benchmark.trim().toUpperCase();
    clean.benchmark = /^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(b) ? b : '';
  }
  // Voorkeuren van de site (labels en notities op de volglijst, bezittingen, grenzen, nieuwsfilters …):
  // alleen gegevens, nooit uitgevoerd; maximaal 40 kB
  if (body && body.prefs && typeof body.prefs === 'object' && !Array.isArray(body.prefs)) {
    const txt = JSON.stringify(body.prefs);
    if (txt.length <= 40000) clean.prefs = JSON.parse(txt);
  }
  if (body && Array.isArray(body.priceAlerts)) {
    clean.priceAlerts = body.priceAlerts.slice(0, 30).map((a) => ({
      id: /^[a-z0-9]{1,16}$/.test(a && a.id) ? a.id : Math.random().toString(36).slice(2, 10),
      sym: String((a && a.sym) || '').toUpperCase().slice(0, 12), op: a && (a.op === 'above' || a.op === 'top') ? a.op : 'below',
      price: Number(a && a.price), on: !!(a && a.on), hit: a && typeof a.hit === 'string' ? a.hit.slice(0, 25) : null,
      hitPrice: isFinite(Number(a && a.hitPrice)) ? Number(a.hitPrice) : null,
      ...(a && a.op === 'top' && Number(a.hi) > 0 ? { hi: Number(a.hi) } : {}),
    })).filter((a) => /^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(a.sym) && isFinite(a.price) && a.price > 0 && (a.op !== 'top' || a.price < 95));
  }
  if (body && Array.isArray(body.goals)) {
    clean.goals = body.goals.slice(0, 8).map((g) => ({
      id: /^[a-z0-9]{1,16}$/.test(g && g.id) ? g.id : Math.random().toString(36).slice(2, 10),
      name: String((g && g.name) || 'Doel').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 40) || 'Doel',
      target: Number(g && g.target), share: Math.max(0, Math.min(100, Number(g && g.share) || 0)),
      date: /^\d{4}-\d{2}(-\d{2})?$/.test(g && g.date) ? g.date : null,
    })).filter((g) => isFinite(g.target) && g.target > 0);
  }
  if (body && body.features && typeof body.features === 'object') {
    clean.features = Object.assign({}, cur.features || {});
    Object.keys(FEATURE_DEFAULTS).forEach((k) => { if (typeof body.features[k] === 'boolean') clean.features[k] = body.features[k]; });
  }
  const next = Object.assign({}, cur, clean, { updated: isoLocal(Date.now()) });
  await setKv(env, 'settings', JSON.stringify(next));
  // Andere namen om te volgen: de meldingen die de Worker al heeft opnieuw filteren (zonder iets op te halen)
  if (senateWanted(cur) !== senateWanted(next)) await setKv(env, 'senate', JSON.stringify({ checked: '' }));
  if (JSON.stringify(followNames(cur)) !== JSON.stringify(followNames(next)) || senateWanted(cur) !== senateWanted(next)) await congressRefilter(env, next).catch((e) => console.error('politici', e));
  await saveDataCache(env, await buildData(env));
  return next;
}

export {
  getSettings, saveSettings,
};
