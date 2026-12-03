// Investeringstracker – alarmen na een meting.
import { FINNHUB_BASE, getJson } from './bronnen.js';
import { getSettings } from './instellingen.js';
import { SYMBOL_MAP, TOTAL, getKv, isoLocal, parts, setKv, srcBackup, srcDown, srcFail } from './kern.js';
import { numOrNull } from './markt.js';
import { alertOnce, alertRules, nlEur, pushSubs } from './meldingen.js';
import { cashNowOf } from './meten.js';

// =====================================================================
// ---------- Koersalarmen per aandeel ----------
// settings.priceAlerts = [{ id, sym, op: 'below' | 'above' | 'top', price, on, hit, hi }]; koers in de munt van het aandeel.
// Bij 'top' is price een percentage onder de hoogste koers. Die hoogste koers komt van de site (hi, het afgelopen jaar)
// en loopt hier mee omhoog (kv top_state). shortcut: een aandelensplitsing na het zetten van het alarm telt als daling.
async function checkPriceAlerts(env, rows, now) {
  const s = await getSettings(env);
  const list = Array.isArray(s.priceAlerts) ? s.priceAlerts : [];
  const active = list.filter((a) => a.on && isFinite(a.price));
  if (!active.length || !(await pushSubs(env)).length) return '';
  const held = new Map(rows.filter((r) => r.ticker !== TOTAL && r.price).map((r) => [r.ticker, r.price]));
  const price = new Map();
  let quotes = 0, tdQuotes = 0;
  for (const a of active) {
    if (held.has(a.sym)) { price.set(a.sym, held.get(a.sym)); continue; }
    if (price.has(a.sym)) continue;
    if (env.FINNHUB_KEY && quotes < 10 && !(await srcDown(env, 'finnhub'))) {
      quotes++;
      const r = await getJson(FINNHUB_BASE + '/quote?symbol=' + encodeURIComponent(a.sym) + '&token=' + encodeURIComponent(env.FINNHUB_KEY));
      if (r.ok && r.body && r.body.c > 0) { price.set(a.sym, r.body.c); continue; }
      if (r.status === 429) await srcFail(env, 'finnhub', 'Finnhub-limiet (koersalarm)', true);
    }
    if (env.TWELVEDATA_KEY && tdQuotes < 5 && !(await srcDown(env, 'twelvedata'))) {
      // Reserve voor Finnhub: actuele koers van Twelve Data (1 van de 800 verzoeken per dag)
      tdQuotes++;
      const r = await getJson('https://api.twelvedata.com/price?symbol=' + encodeURIComponent(a.sym) + '&apikey=' + encodeURIComponent(env.TWELVEDATA_KEY));
      const v = r.ok && r.body ? numOrNull(r.body.price) : null;
      if (v > 0) { price.set(a.sym, v); await srcBackup(env, 'finnhub', 'Twelve Data (koersalarm)'); continue; }
      if (r.status === 429 || (r.body && r.body.code === 429)) await srcFail(env, 'twelvedata', 'Twelve Data-limiet', true);
    }
    const p = await env.DB.prepare('SELECT data FROM ext_profile WHERE symbol = ?').bind(a.sym).first().catch(() => null);
    try { const d = p && JSON.parse(p.data); if (d && d.price > 0) price.set(a.sym, d.price); } catch (e) { /* geen profiel */ }
  }
  let tops = {};
  if (active.some((a) => a.op === 'top')) try { tops = JSON.parse((await getKv(env, 'top_state')) || '{}'); } catch (e) { tops = {}; }
  const tops2 = {};
  let hits = 0;
  for (const a of active) {
    const p = price.get(a.sym);
    const hi = a.op === 'top' ? Math.max(Number(tops[a.id]) || 0, Number(a.hi) || 0, p || 0) : 0;
    if (hi) tops2[a.id] = hi;
    if (!(p > 0) || !(a.op === 'top' ? p <= hi * (1 - a.price / 100) : a.op === 'below' ? p <= a.price : p >= a.price)) continue;
    hits++;
    a.on = false; a.hit = isoLocal(Date.now()); a.hitPrice = p;
    if (hi) a.hi = hi;
    await alertOnce(env, 'price|' + a.id + '|' + a.hit.slice(0, 10), { title: hi ? a.sym + ' ' + (100 - p / hi * 100).toFixed(1).replace('.', ',') + '% onder zijn hoogste koers' : a.sym + (a.op === 'below' ? ' onder ' : ' boven ') + String(a.price).replace('.', ','),
      body: 'Koers nu ' + String(Math.round(p * 100) / 100).replace('.', ',') + '. Het alarm staat nu uit; zet het opnieuw aan op de pagina van het aandeel.', url: held.has(a.sym) ? '#bedrijf/' + encodeURIComponent(a.sym) : '#volg/' + encodeURIComponent(a.sym), tag: 'price-' + a.sym, urgent: true }, now);
  }
  if (JSON.stringify(tops2) !== JSON.stringify(tops)) await setKv(env, 'top_state', JSON.stringify(tops2));
  if (hits) { const cur = await getSettings(env); cur.priceAlerts = list; await setKv(env, 'settings', JSON.stringify(cur)); }
  return hits ? hits + ' koersalarmen.' : '';
}

// ---------- Nieuwe hoogste stand van je portefeuille (hoogstens één melding per maand) ----------
// Draait één keer per dag: een storting staat dan al in kv 'deposits' en telt niet meer als winst. De top zelf houdt
// ddNext (meten.js) bij; hier alleen of die hoger is dan bij het begin van de maand (kv 'top_maand').
async function topStand(env, at) {
  if (!(await alertRules(env)).ath || !(await pushSubs(env)).length) return '';
  const c = await cashNowOf(env), dd = c && c.dd;
  if (!dd || !isFinite(dd.peak)) return '';
  let st = null;
  try { st = JSON.parse((await getKv(env, 'top_maand')) || 'null'); } catch (e) { st = null; }
  const m = parts(at).day.slice(0, 7);
  if (!st || st.m !== m) { await setKv(env, 'top_maand', JSON.stringify({ m, peak: dd.peak })); return ''; }
  if (!(dd.peak > st.peak + 0.01) || st.klaar || at.getTime() - dd.pAt > 2 * 864e5) return '';
  await setKv(env, 'top_maand', JSON.stringify({ m, peak: dd.peak, klaar: 1 }));
  await alertOnce(env, 'ath|' + m, { title: 'Nieuwe hoogste stand', body: 'Je account stond nog niet eerder zo hoog, stortingen en opnames niet meegeteld. Deze maand krijg je hier verder geen bericht over.', url: '#overzicht', tag: 'ath' }, at);
  return 'Nieuwe hoogste stand gemeld.';
}

// ---------- Break-even: een positie die weer boven je aankoopprijs komt ----------
// Per positie onthouden of hij minstens BE_ARM onder de inleg stond (kv be_state); komt hij daarna weer op of boven
// de inleg, dan één melding. Pas na een nieuwe daling van BE_ARM kan er weer een komen. Alleen schrijven als iets verandert.
const BE_ARM = 0.02;
async function alertBreakEven(env, rows, now) {
  if (!(await alertRules(env)).breakeven || !(await pushSubs(env)).length) return '';
  let st = {};
  try { st = JSON.parse((await getKv(env, 'be_state')) || '{}'); } catch (e) { st = {}; }
  const next = {}, hits = [];
  for (const r of rows) {
    if (r.ticker === TOTAL || !(r.value > 0) || r.unrealized == null) continue;
    const cost = r.value - r.unrealized;
    if (!(cost > 0)) continue;
    const pct = r.unrealized / cost;
    if (pct <= -BE_ARM) next[r.ticker] = 1;
    else if (st[r.ticker] && pct >= 0) hits.push({ r, pct });
    else if (st[r.ticker]) next[r.ticker] = 1;
  }
  for (const h of hits.slice(0, 5)) {
    await alertOnce(env, 'be|' + h.r.ticker + '|' + parts(now).day, {
      title: h.r.ticker + ' staat weer boven je aankoopprijs',
      body: (h.r.name || h.r.ticker) + ' is weer ' + nlEur(h.r.value) + ' waard, ' + (h.pct * 100).toFixed(1).replace('.', ',') + '% boven wat je erin stak. Geen advies om te verkopen of bij te kopen.',
      url: '#bedrijf/' + encodeURIComponent(h.r.ticker), tag: 'be-' + h.r.ticker,
    }, now);
  }
  if (JSON.stringify(next) !== JSON.stringify(st)) await setKv(env, 'be_state', JSON.stringify(next));
  return hits.length ? hits.length + ' meldingen over break-even.' : '';
}

// ---------- Voortschrijdend gemiddelde: de slotkoers kruist het gemiddelde van de laatste N dagen ----------
// Uit de dagkoersen die de marktgegevens al hebben (geen extra rijen of verzoeken). Eén keer per nieuwe koersdag
// (kv ma_checked); alleen een kruising op de laatste dag geeft een melding.
function maCross(pts, n) {
  if (!Array.isArray(pts) || pts.length < n + 1) return null;
  const c = pts.map((p) => Number(p[1]));
  const avg = (end) => { let a = 0; for (let i = end - n + 1; i <= end; i++) a += c[i]; return a / n; };
  const L = c.length - 1;
  const now = c[L] - avg(L), before = c[L - 1] - avg(L - 1);
  if (!isFinite(now) || !isFinite(before)) return null;
  if (before < 0 && now > 0) return { dir: 'up', day: pts[L][0], price: c[L], ma: avg(L) };
  if (before > 0 && now < 0) return { dir: 'down', day: pts[L][0], price: c[L], ma: avg(L) };
  return null;
}
// RSI over n dagen (Wilder), voor de laatste en de voorlaatste dag
function rsiLast(pts, n) {
  if (!Array.isArray(pts) || pts.length < n + 3) return null;
  const c = pts.map((p) => Number(p[1]));
  let up = 0, dn = 0;
  for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; if (d > 0) up += d; else dn -= d; }
  up /= n; dn /= n;
  const val = () => (dn === 0 ? 100 : 100 - 100 / (1 + up / dn));
  let prev = null, cur = val();
  for (let i = n + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    up = (up * (n - 1) + Math.max(0, d)) / n; dn = (dn * (n - 1) + Math.max(0, -d)) / n;
    prev = cur; cur = val();
  }
  return isFinite(cur) && isFinite(prev) ? { now: cur, before: prev, day: pts[pts.length - 1][0] } : null;
}
// Hoogste en laagste slot van de laatste 252 handelsdagen (ongeveer een jaar), en waar de laatste slot staat
function yearRange(pts) {
  if (!Array.isArray(pts) || pts.length < 60) return null;
  const c = pts.slice(-252).map((p) => Number(p[1])).filter((v) => isFinite(v) && v > 0);
  if (c.length < 60) return null;
  const hi = Math.max(...c), lo = Math.min(...c), last = c[c.length - 1];
  return { hi, lo, last, fromHi: last / hi - 1, day: pts[pts.length - 1][0] };
}
// Koerssignalen uit de dagkoersen (gemiddelde, dip en top, RSI). Eén keer per nieuwe koersdag (kv ma_checked);
// dip en top alleen bij het binnenkomen van die toestand (kv hl_state), zodat een lange daling niet elke dag meldt.
async function alertMa(env, market, now) {
  if (!market || !market.prices) return '';
  const rules = await alertRules(env);
  const n = Number(rules.ma), dip = Number(rules.dip) || 0;
  if (!(n > 0) && !(dip > 0) && !rules.top && !rules.rsi) return '';
  const held = Object.entries(market.symbols || {}).map(([tk, sym]) => ({ tk, sym, own: true }));
  // Alleen je eigen volglijst (market.watch bevat ook de maatstaf en de aandelen uit je pies)
  const wl = new Set(((await getSettings(env)).watchlist || []).map(String));
  const watch = rules.maWatch ? (market.watch || []).filter((x) => wl.has(x) && !held.some((h) => h.sym === x)).map((x) => ({ tk: x, sym: x, own: false })) : [];
  const list = [...held, ...watch];
  const last = list.map((h) => { const p = market.prices[h.sym]; return p && p.length ? p[p.length - 1][0] : ''; }).sort().pop() || '';
  const sig = last + '|' + n + '|' + dip + '|' + (rules.top ? 1 : 0) + '|' + (rules.rsi ? 1 : 0);
  if (!last || (await getKv(env, 'ma_checked')) === sig) return '';
  await setKv(env, 'ma_checked', sig);
  if (!(await pushSubs(env)).length) return '';
  let hl = {};
  try { hl = JSON.parse((await getKv(env, 'hl_state')) || '{}'); } catch (e) { hl = {}; }
  const hl2 = {};
  let sent = 0;
  const f = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
  const pc = (v) => (v * 100).toFixed(1).replace('.', ',') + '%';
  const send = async (key, msg) => { if (sent >= 8) return; sent++; await alertOnce(env, key, msg, now); };
  for (const h of list) {
    const pts = market.prices[h.sym];
    const where = h.own ? '' : ' (volglijst)';
    const url = h.own ? '#bedrijf/' + encodeURIComponent(h.tk) : '#volg/' + encodeURIComponent(h.sym);
    if (n > 0) {
      const x = maCross(pts, n);
      if (x && x.day === last) {
        await send('ma|' + h.sym + '|' + x.day + '|' + x.dir, { title: h.tk + (x.dir === 'up' ? ' boven' : ' onder') + ' het ' + n + '-daags gemiddelde',
          body: 'Slotkoers ' + f(x.price) + ', gemiddelde van de laatste ' + n + ' handelsdagen ' + f(x.ma) + where + '. Een rekensignaal, geen advies.', url, tag: 'ma-' + h.sym });
      }
    }
    const R = yearRange(pts);
    if (R) {
      const st = dip > 0 && R.fromHi <= -dip / 100 ? 'dip' : rules.top && R.last >= R.hi * 0.99 ? 'top' : '';
      if (st) hl2[h.sym] = st;
      if (st && hl[h.sym] !== st && R.day === last) {
        await send('hl|' + h.sym + '|' + st + '|' + R.day, st === 'dip'
          ? { title: h.tk + ' ' + pc(-R.fromHi) + ' onder het hoogste punt van het jaar', body: 'Slotkoers ' + f(R.last) + ', hoogste slot in een jaar ' + f(R.hi) + where + '. Een daling zegt niet dat het aandeel goedkoop is; geen advies.', url, tag: 'hl-' + h.sym }
          : { title: h.tk + ' op het hoogste punt van het jaar', body: 'Slotkoers ' + f(R.last) + ', hoogste slot in een jaar ' + f(R.hi) + where + '. Geen advies om te verkopen of bij te kopen.', url, tag: 'hl-' + h.sym });
      }
    }
    if (rules.rsi) {
      const r = rsiLast(pts, 14);
      if (r && r.day === last && ((r.before >= 30 && r.now < 30) || (r.before <= 70 && r.now > 70))) {
        const low = r.now < 30;
        await send('rsi|' + h.sym + '|' + r.day, { title: h.tk + ': RSI ' + Math.round(r.now) + (low ? ' (onder 30)' : ' (boven 70)'),
          body: 'De RSI over 14 dagen ' + (low ? 'zakte onder 30: de koers daalde de laatste weken sterk' : 'kwam boven 70: de koers steeg de laatste weken sterk') + where + '. Een rekensignaal, geen advies.', url, tag: 'rsi-' + h.sym });
      }
    }
  }
  if (JSON.stringify(hl2) !== JSON.stringify(hl)) await setKv(env, 'hl_state', JSON.stringify(hl2));
  return sent ? sent + ' meldingen over koerssignalen.' : '';
}

// ---------- Na een meting: winstdoel, trailing stop, concentratie, stilstaand geld en je pies ----------
// Toestand in kv hold_state: { gain: {tk: 1}, trail: {tk: {hi, done}} , q: {tk: aantal} }; alleen schrijven als die verandert.
async function alertHoldings(env, rows, now) {
  if (!(await pushSubs(env)).length) return '';
  const rules = await alertRules(env);
  let st = {};
  try { st = JSON.parse((await getKv(env, 'hold_state')) || '{}'); } catch (e) { st = {}; }
  const next = { gain: {}, trail: {} };
  const day = parts(now).day;
  const pos = rows.filter((r) => r.ticker !== TOTAL && r.value > 0);
  const total = pos.reduce((a, r) => a + r.value, 0);
  let n = 0;
  const pc = (v) => (v * 100).toFixed(1).replace('.', ',') + '%';
  for (const r of pos) {
    const url = '#bedrijf/' + encodeURIComponent(r.ticker);
    // Winstdoel: één keer als de positie het doel haalt; opnieuw pas na een terugval van 5 procentpunt
    const cost = r.unrealized != null ? r.value - r.unrealized : null;
    if (rules.gain > 0 && cost > 0) {
      const g = r.unrealized / cost;
      const was = (st.gain || {})[r.ticker];
      if (g >= rules.gain / 100) {
        next.gain[r.ticker] = 1;
        if (!was) { n++; await alertOnce(env, 'gain|' + r.ticker + '|' + day, { title: r.ticker + ' ' + pc(g) + ' boven je inleg', body: (r.name || r.ticker) + ' haalde je winstdoel van ' + rules.gain + '%. Geen advies om te verkopen.', url, tag: 'gain-' + r.ticker }, now); }
      } else if (was && g >= rules.gain / 100 - 0.05) next.gain[r.ticker] = 1;
    }
    // Trailing stop: hoogste koers sinds je de positie hebt (per stuk, in de munt van het aandeel); één melding per daling
    if (rules.trail > 0 && r.price > 0) {
      const t = (st.trail || {})[r.ticker] || null;
      const hi = t && t.hi > 0 ? Math.max(t.hi, r.price) : r.price;
      const done = !!(t && t.done) && r.price < hi;
      const o = { hi, done };
      if (!done && r.price <= hi * (1 - rules.trail / 100)) {
        o.done = true; n++;
        await alertOnce(env, 'trail|' + r.ticker + '|' + day, { title: r.ticker + ' ' + pc(1 - r.price / hi) + ' onder het hoogste punt sinds aankoop',
          body: (r.name || r.ticker) + ' daalde meer dan ' + rules.trail + '% vanaf de hoogste koers die de tracker sinds je aankoop mat. Alleen een melding: er wordt niets verkocht.', url, tag: 'trail-' + r.ticker }, now);
      }
      next.trail[r.ticker] = o;
    }
    // Concentratie: hoogstens één melding per positie per week
    if (rules.conc > 0 && total > 0 && pos.length > 1 && r.value / total >= rules.conc / 100) {
      n++;
      await alertOnce(env, 'conc|' + r.ticker + '|' + isoWeek(now), { title: r.ticker + ' is ' + pc(r.value / total) + ' van je beleggingen',
        body: 'Meer dan je grens van ' + rules.conc + '% in één aandeel. Spreiding vind je op Analyse; geen advies.', url, tag: 'conc-' + r.ticker }, now);
    }
  }
  // Geld dat stilstaat (cash_now.idle, bijgehouden bij elke meting)
  if (rules.cashIdle > 0) {
    const c = await cashNowOf(env);
    const idle = c && c.idle;
    if (idle && idle.since && (now.getTime() - Date.parse(idle.since)) >= rules.cashIdle * 864e5) {
      n++;
      await alertOnce(env, 'cash|' + idle.since, { title: 'Er staat al ' + rules.cashIdle + ' dagen geld stil', body: 'Sinds ' + String(idle.since).slice(0, 10) + ' staat er minstens ' + nlEur(idle.low) + ' vrij op je rekening (nu ' + nlEur(c.cash) + ').', url: '#plannen', tag: 'cash' }, now);
    }
  }
  n += await alertPies(env, rows, rules, now);
  if (JSON.stringify(next) !== JSON.stringify({ gain: st.gain || {}, trail: st.trail || {} })) await setKv(env, 'hold_state', JSON.stringify(next));
  return n ? n + ' meldingen over je posities.' : '';
}
// Weeknummer (ISO) als sleutel voor meldingen die hoogstens één keer per week komen
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const wd = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - wd);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return t.getUTCFullYear() + '-W' + Math.ceil(((t - y0) / 864e5 + 1) / 7);
}
// Je pies (settings.prefs.pies): inleggen op je inlegdag en afwijking van de doelgewichten
async function alertPies(env, rows, rules, now) {
  const s = await getSettings(env);
  const pies = s && s.prefs && Array.isArray(s.prefs.pies) ? s.prefs.pies.filter((p) => p && Array.isArray(p.slices)) : [];
  if (!pies.length) return 0;
  const p = parts(now);
  const per = new Map();
  rows.forEach((r) => { if (r.ticker !== TOTAL && r.qty > 0 && r.value > 0) { per.set(r.ticker, r.value / r.qty); if (SYMBOL_MAP[r.ticker]) per.set(SYMBOL_MAP[r.ticker], r.value / r.qty); } });
  const inleg = Number(s.prefs.inlegDag);
  let n = 0;
  for (const P of pies.slice(0, 8)) {
    const name = String(P.name || 'pie').slice(0, 40);
    const url = '#plannen/pie/' + encodeURIComponent(String(P.id || ''));
    // Inleggen: vanaf je inlegdag één keer per maand een vraag; de site opent het orderscherm, jij bevestigt
    const eur = Number(P.auto && P.auto.eur);
    if (rules.pieBuy && eur > 0 && inleg >= 1 && inleg <= 28 && Number(p.day.slice(8, 10)) >= inleg) {
      n++;
      await alertOnce(env, 'piebuy|' + P.id + '|' + p.day.slice(0, 7), { title: name + ': ' + nlEur(eur) + ' inleggen?', body: 'Je inlegdag is er. Tik om het orderoverzicht te openen; er wordt niets gekocht voordat je zelf bevestigt.', url: url + '/koop', tag: 'piebuy-' + P.id }, now);
    }
    // Afwijking: grootste verschil tussen doel en nu, met de koersen van deze meting
    if (rules.pieDrift > 0) {
      const sl = P.slices.map((x) => ({ s: String(x.s || ''), w: Number(x.w) || 0, v: (Number(x.q) || 0) * (per.get(String(x.s || '')) || 0) }));
      const tot = sl.reduce((a, x) => a + x.v, 0);
      if (tot >= 10) {
        const big = sl.map((x) => ({ s: x.s, d: x.v / tot * 100 - x.w })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0];
        if (big && Math.abs(big.d) >= rules.pieDrift) {
          n++;
          await alertOnce(env, 'piedrift|' + P.id + '|' + isoWeek(now), { title: name + ' wijkt af van de doelgewichten', body: big.s + ' ' + (big.d > 0 ? '+' : '−') + Math.abs(big.d).toFixed(1).replace('.', ',') + ' procentpunt. Herbalanceren kan op Plannen, bij Pies.', url, tag: 'piedrift-' + P.id }, now);
        }
      }
    }
  }
  return n;
}
// Nieuwe opgave of melding van de bron van een pie (13F-fonds of politicus): de gewichten kunnen veranderen
async function alertPieSource(env, key, what) {
  const rules = await alertRules(env);
  if (!rules.pieSrc || !(await pushSubs(env)).length) return;
  const s = await getSettings(env);
  const pies = s && s.prefs && Array.isArray(s.prefs.pies) ? s.prefs.pies : [];
  for (const P of pies.filter((x) => x && x.src && x.src.key === key).slice(0, 4)) {
    await alertOnce(env, 'piesrc|' + P.id + '|' + what.id, { title: String(P.name || 'Je pie').slice(0, 40) + ': nieuwe gegevens van de bron', body: what.text + ' Open de pie om de nieuwe gewichten te zien; er verandert niets vanzelf.', url: '#plannen/pie/' + encodeURIComponent(String(P.id || '')), tag: 'piesrc-' + P.id });
  }
}

// ---------- Inleg deze maand: herinnering vanaf de 25e ----------
async function depositsThisMonth(env, now) {
  const p = parts(now);
  const monthStart = p.day.slice(0, 8) + '01';
  const { results: wk } = await env.DB.prepare('SELECT date, net_deposits FROM weeks ORDER BY date').all();
  const before = wk.filter((w) => w.date < monthStart).pop();
  const last = wk[wk.length - 1];
  if (!before || !last || last.date < monthStart) return { month: p.day.slice(0, 7), deposited: 0, known: !!before };
  return { month: p.day.slice(0, 7), deposited: Math.round((last.net_deposits - before.net_deposits) * 100) / 100, known: true, asOf: last.date };
}
async function depositReminder(env, now) {
  const p = parts(now);
  if (Number(p.day.slice(8, 10)) < 25 || p.hour !== 9) return '';
  const s = await getSettings(env);
  if (!(s.monthly > 0) || s.depositReminder === false || !(await pushSubs(env)).length) return '';
  const D = await depositsThisMonth(env, now);
  if (!D.known || D.deposited >= s.monthly * 0.9) return '';
  await alertOnce(env, 'deposit|' + D.month, { title: 'Inleg deze maand', body: 'Tot nu toe ' + nlEur(D.deposited) + ' van de ' + nlEur(s.monthly) + ' die je per maand wilt inleggen (stand weekmeting ' + (D.asOf || '') + ').', url: '#plannen', tag: 'deposit' }, now);
  return 'Herinnering inleg verstuurd.';
}

export {
  alertBreakEven, alertHoldings, alertMa, alertPieSource, checkPriceAlerts, depositReminder, isoWeek, maCross, rsiLast,
  topStand, yearRange,
};
