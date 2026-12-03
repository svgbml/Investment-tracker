// Investeringstracker – eigen RSS-bronnen, zoeken in het nieuwsarchief, noodrem en meldingen over orders.
import { buildData } from './gegevens.js';
import { fetch, getKv, isoLocal, marketHours, noteExtError, saveMode, setKv } from './kern.js';
import { alertOnce, pushSubs } from './meldingen.js';
import { t212Send } from './orders.js';
import { robotsAllows } from './politici.js';
import { auditLog, saveDataCache } from './toegang.js';

const readKv = async (env, key, none) => { try { return JSON.parse((await getKv(env, key)) || '') || none; } catch (e) { return none; } };

// ---------- 141. Eigen RSS-bronnen ----------
// De Worker haalt adressen op die jij invoert. Daarom: alleen https op poort 443 en een gewone domeinnaam (geen
// IP-adres of interne naam), elke doorverwijzing opnieuw gecontroleerd, hoogstens 512 kB, en alleen de ontlede
// koppen gaan naar de site, nooit het antwoord zelf. Na een weigering (401, 403, 410, 451) vraagt hij niet opnieuw.
const RSS_MAX = 5, RSS_ITEMS = 15, RSS_BYTES = 512 * 1024, RSS_MS = 2 * 3600e3, RSS_HOPS = 3;
const RSS_REFUSED = new Set([401, 403, 410, 451]);
const RSS_LOCAL = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|private|test|invalid|example|onion|arpa)$/;
function feedUrl(text) {
  let u;
  try { u = new URL(String(text || '').trim()); } catch (e) { throw new Error('Dit is geen geldig adres.'); }
  if (u.protocol !== 'https:') throw new Error('Alleen adressen met https:// kunnen.');
  // new URL() schrijft elke vorm van een IPv4-adres (ook 2130706433 of 0x7f.1) om naar cijfers met punten
  const host = u.hostname.replace(/\.$/, '');
  if (u.username || u.password || u.port || u.href.length > 400 || !/^[a-z0-9.-]+\.([a-z]{2,}|xn--[a-z0-9-]+)$/.test(host) || RSS_LOCAL.test(host)) throw new Error('Dit adres kan niet: gebruik een gewone, openbare website.');
  u.hash = '';
  return u;
}
async function feedGet(from, headers) {
  let u = feedUrl(from);
  for (let i = 0; i < RSS_HOPS; i++) {
    const res = await fetch(u.href, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: Object.assign({ 'User-Agent': 'investment-tracker (persoonlijke tracker)' }, headers) });
    const to = res.status >= 300 && res.status < 400 && res.status !== 304 ? res.headers.get('Location') : null;
    if (!to) return res;
    if (res.body) res.body.cancel().catch(() => {});
    u = feedUrl(new URL(to, u).href);
  }
  throw new Error('Dit adres verwijst te vaak door.');
}
// Niet meer dan RSS_BYTES lezen; wat daarna komt zijn oudere berichten
async function feedText(res) {
  const rd = res.body ? res.body.getReader() : null, buf = new Uint8Array(RSS_BYTES);
  let n = 0;
  while (rd && n < RSS_BYTES) {
    const { done, value } = await rd.read();
    if (done) break;
    const part = value.subarray(0, RSS_BYTES - n);
    buf.set(part, n); n += part.length;
  }
  if (rd) rd.cancel().catch(() => {});
  const bytes = buf.subarray(0, n), head = new TextDecoder().decode(bytes.subarray(0, 200));
  const cs = /charset=["']?([\w-]+)/i.exec(res.headers.get('Content-Type') || '') || /encoding=["']([\w-]+)/i.exec(head);
  try { return new TextDecoder(cs ? cs[1] : 'utf-8').decode(bytes); } catch (e) { return new TextDecoder().decode(bytes); }
}
// XML lezen met indexOf: kost bij vreemde invoer nooit meer dan één keer door de tekst. Eigen entiteiten in het
// bestand worden niet uitgewerkt, alleen de vijf vaste en getallen.
const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unEnt = (s) => s.replace(/&(#x?[0-9a-f]{1,6}|[a-z]{2,5});/gi, (m, e) => {
  if (e[0] !== '#') return XML_ENT[e.toLowerCase()] || m;
  const c = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return c > 31 && c <= 0x10ffff ? String.fromCodePoint(c) : ' ';
});
// Het eerste element met deze naam: { a: kenmerken, t: inhoud, end: waar het ophoudt }
function xmlEl(x, name, from) {
  for (let i = x.indexOf('<' + name, from || 0); i >= 0; i = x.indexOf('<' + name, i + 1)) {
    const s = i + name.length + 1;
    if (!/[\s/>]/.test(x[s] || '')) continue;
    const gt = x.indexOf('>', s);
    if (gt < 0) return null;
    if (x[gt - 1] === '/') return { a: x.slice(s, gt - 1), t: '', end: gt + 1 };
    const e = x.indexOf('</' + name, gt);
    return e < 0 ? null : { a: x.slice(s, gt), t: x.slice(gt + 1, e), end: e + name.length + 2 };
  }
  return null;
}
function xmlText(x, names, max) {
  for (const name of names) {
    const el = xmlEl(x, name);
    if (!el) continue;
    const raw = el.t.slice(0, 4000).trim(), cd = /^<!\[CDATA\[/.test(raw);
    const plain = (cd ? raw.slice(9).replace(/\]\]>\s*$/, '') : unEnt(raw)).replace(/<[^<>]*>/g, ' ');
    const t = unEnt(plain).replace(/\s+/g, ' ').trim();
    if (t) return t.slice(0, max);
  }
  return '';
}
function parseFeed(x, now, prev) {
  const atom = /<feed[\s>]/.test(x) && !/<rss[\s>]/.test(x), kind = atom ? 'entry' : 'item';
  if (!atom && !/<(rss|rdf:RDF)[\s>]/.test(x)) throw new Error('Op dit adres staat geen RSS- of Atom-bron.');
  const had = new Map((prev || []).map((n) => [n.url, n.t])), items = [];
  let pos = 0, first = -1;
  while (items.length < RSS_ITEMS) {
    const el = xmlEl(x, kind, pos);
    if (!el) break;
    if (first < 0) first = x.indexOf('<' + kind, pos);
    pos = el.end;
    const it = el.t.slice(0, 20000), headline = xmlText(it, ['title'], 220);
    let link = xmlText(it, ['link', 'guid'], 500);
    for (let p = 0, l; !link && (l = xmlEl(it, 'link', p)); p = l.end) if (!/rel=["'](?!alternate)/.test(l.a)) link = unEnt((/href=["']([^"']+)/.exec(l.a) || [])[1] || '').slice(0, 500);
    if (!headline || !/^https:\/\//.test(link)) continue;
    // Zonder (bruikbare) datum telt het moment waarop de Worker het bericht voor het eerst zag
    const t = Date.parse(xmlText(it, ['pubDate', 'published', 'updated', 'dc:date'], 60));
    items.push({ t: t > 0 && t <= now ? t : had.get(link) || now, headline, url: link, summary: xmlText(it, ['description', 'summary'], 240) });
  }
  return { name: xmlText(first < 0 ? x : x.slice(0, first), ['title'], 60), items: items.sort((a, b) => b.t - a.t) };
}
// Eén bron ophalen en bijwerken; een fout staat daarna in f.err
async function feedRefresh(env, f, now) {
  const was = f.err;
  try {
    const res = await feedGet(f.u, Object.assign({ Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' }, f.etag ? { 'If-None-Match': f.etag } : {}));
    if (res.status !== 304) {
      if (!res.ok) { f.stop = RSS_REFUSED.has(res.status); throw new Error('De bron antwoordde met status ' + res.status + '.' + (f.stop ? ' De Worker vraagt hem niet meer op.' : '')); }
      const P = parseFeed(await feedText(res), now, f.items);
      Object.assign(f, { n: f.n || P.name || new URL(f.u).hostname, items: P.items, etag: (res.headers.get('ETag') || '').slice(0, 200) });
    }
    Object.assign(f, { at: now, err: null, fails: 0 });
  } catch (e) {
    f.err = /Timeout|Abort/.test(e.name || '') ? 'De bron antwoordde niet op tijd.' : String(e && e.message || e).slice(0, 160);
    f.fails = (f.fails || 0) + 1;
  }
  f.next = now + Math.min(864e5, RSS_MS * 2 ** (f.fails || 0));
  if (f.err !== was) await noteExtError(env, 'rss', f.err ? (f.n || new URL(f.u).hostname) + ': ' + f.err : null);
}
// Na elke meting hoogstens één bron, elk eens per twee uur
async function rssStep(env, at) {
  const list = await readKv(env, 'rss', []), now = at.getTime();
  const f = list.filter((x) => !x.stop && !(x.next > now)).sort((a, b) => (a.next || 0) - (b.next || 0))[0];
  if (!f) return;
  await feedRefresh(env, f, now);
  // Intussen kan de gebruiker de lijst hebben gewijzigd: alleen deze bron vervangen
  await setKv(env, 'rss', JSON.stringify((await readKv(env, 'rss', [])).map((x) => (x.id === f.id ? f : x))));
}
const feedPublic = ({ id, u, n, tk, at, err, items }) => ({ id, u, n, tk, at, err, items });
async function rssExtra(env) { return { rss: (await readKv(env, 'rss', [])).map(feedPublic) }; }
async function rssSave({ env, request }) {
  const b = await request.json().catch(() => ({}));
  let list = await readKv(env, 'rss', []);
  if (b.del) list = list.filter((f) => f.id !== b.del);
  else {
    const u = feedUrl(b.url);
    if (list.some((f) => f.u === u.href)) throw new Error('Deze bron staat er al in.');
    if (list.length >= RSS_MAX) throw new Error('Je kunt ' + RSS_MAX + ' eigen bronnen hebben; haal er eerst een weg.');
    const rob = await feedGet(u.origin + '/robots.txt').catch(() => null);
    if (rob && rob.ok && !robotsAllows(await feedText(rob), [u.pathname + u.search])) throw new Error('Deze website staat automatisch ophalen van dit adres niet toe (robots.txt).');
    const tk = String(b.tk || '').toUpperCase();
    const f = { id: crypto.randomUUID().slice(0, 8), u: u.href, tk: /^[A-Z0-9][A-Z0-9.\-]{0,14}$/.test(tk) ? tk : null, items: [] };
    await feedRefresh(env, f, Date.now());
    if (f.err) { const msg = f.err; await noteExtError(env, 'rss', null); throw new Error(msg); }
    list = (await readKv(env, 'rss', [])).concat(f).slice(0, RSS_MAX);
  }
  await setKv(env, 'rss', JSON.stringify(list));
  await saveDataCache(env, await buildData(env));
  return { rss: list.map(feedPublic) };
}

// ---------- 137. Zoeken in het nieuwsarchief ----------
// De periode begrenst hoeveel rijen D1 leest (index news_hist_t); het archief bewaart ruim een jaar
async function newsSearch({ env, url }) {
  if ((await getKv(env, 'news_schema')) !== '1') return { items: [], more: false };
  const q = url.searchParams, words = String(q.get('q') || '').trim().split(/\s+/).filter(Boolean).slice(0, 5).map((w) => w.slice(0, 30));
  const tk = String(q.get('tk') || '').toUpperCase().replace(/[^A-Z0-9.\-]/g, '').slice(0, 15);
  if (!words.length && !tk) throw new Error('Typ een woord of kies een aandeel.');
  if (await saveMode(env)) throw new Error('De Worker staat in de spaarstand; zoeken in het archief kan weer na middernacht (UTC).');
  const days = Math.max(1, Math.min(400, Number(q.get('dagen')) || 91));
  const sql = 'SELECT tk, t, headline, source, url, summary FROM news_hist WHERE t >= ?' + (tk ? ' AND tk = ?' : '') +
    words.map(() => " AND (headline || ' ' || IFNULL(summary, '') || ' ' || IFNULL(source, '')) LIKE ? ESCAPE '!'").join('') + ' ORDER BY t DESC LIMIT 61';
  const args = [Date.now() - days * 864e5].concat(tk ? [tk] : [], words.map((w) => '%' + w.replace(/[!%_]/g, '!$&') + '%'));
  const { results } = await env.DB.prepare(sql).bind(...args).all();
  return { items: results.slice(0, 60), more: results.length > 60 };
}

// ---------- 148. Noodrem: kopen en verkopen uit op alle apparaten ----------
// Staat los van de instellingen (een apparaat met oude instellingen kan hem er niet mee afzetten). Alles wat niet leeg
// is, telt als aan. Openstaande orders blijven staan; bekijken en annuleren blijft werken.
async function stopGuard(env) {
  if (await getKv(env, 'trade_stop')) throw new Error('De noodrem staat aan: er gaan geen orders naar Trading 212. Zet hem uit bij Analyse, Noodrem.');
}
async function stopState(env) { const at = await getKv(env, 'trade_stop'); return { on: !!at, at: at || null }; }
async function stopSet({ env, request }) {
  const b = await request.json().catch(() => ({}));
  if (b.on !== false) { if (!(await getKv(env, 'trade_stop'))) await setKv(env, 'trade_stop', isoLocal(Date.now())); }
  else {
    if (b.bevestig !== 'AANZETTEN') throw new Error('Typ AANZETTEN om kopen en verkopen weer toe te staan.');
    await setKv(env, 'trade_stop', '');
  }
  await auditLog(env, 'order', b.on !== false ? 'noodrem aangezet' : 'noodrem uitgezet').catch(() => {});
  return stopState(env);
}

// ---------- 31. Order uitgevoerd of vervallen ----------
// kv 'open_orders' houdt bij welke orders openstaan (geplaatst via de app, of 's nachts gevonden bij Trading 212).
// Is die lijst leeg, dan kost een meting niets extra; anders één verzoek, dat meteen de afloop geeft.
const ORDER_END = { FILLED: 'uitgevoerd', CANCELLED: 'vervallen', REJECTED: 'geweigerd', REPLACED: '' };
const orderRow = (o) => ({ id: String(o.id), tk: String(o.ticker || '').split('_')[0], qty: Number(o.quantity) || 0 });
async function ordersTrack(env, add, dropId) {
  const list = await readKv(env, 'open_orders', []);
  const next = list.filter((o) => o.id !== String(dropId));
  if (add && add.id != null && ORDER_END[add.status] == null && !next.some((o) => o.id === String(add.id))) next.push(orderRow(add));
  if (JSON.stringify(next) !== JSON.stringify(list)) await setKv(env, 'open_orders', JSON.stringify(next.slice(-50)));
}
async function orderTell(env, o, end, part, at) {
  const what = o.tk + ': ' + (o.qty < 0 ? 'verkoop' : 'koop') + (o.qty ? ' van ' + String(Math.abs(o.qty)).replace('.', ',') + ' stuks' : '');
  await alertOnce(env, 'order|' + o.id, { title: end ? 'Order ' + end : 'Order staat niet meer open', body: what + (end === 'vervallen' && part ? ', deels uitgevoerd.' : end ? '.' : '. Kijk in de Trading 212-app wat ermee gebeurd is.'), url: '#analyse', tag: 'order-' + o.id }, at);
}
// De afloop van de gevolgde orders; geeft terug welke nog open lijken
async function ordersEnded(env, list, at) {
  const r = await t212Send(env, 'GET', '/api/v0/equity/history/orders?limit=50');
  if (!r.ok) { console.error('orderstatus', r.status); return list; }
  const left = [];
  for (const o of list) {
    const hit = ((r.body && r.body.items) || []).map((x) => (x && x.order) || {}).find((x) => String(x.id) === o.id && ORDER_END[x.status] != null);
    if (!hit) left.push(o);
    else if (ORDER_END[hit.status]) await orderTell(env, o, ORDER_END[hit.status], Math.abs(Number(hit.filledQuantity)) > 0, at);
  }
  return left;
}
async function orderWatch(env, at) {
  const list = await readKv(env, 'open_orders', []);
  if (!list.length || !marketHours(at) || !(await pushSubs(env)).length) return;
  const left = await ordersEnded(env, list, at), keep = new Set(left.map((o) => o.id));
  for (const o of list) if (!keep.has(o.id)) await ordersTrack(env, null, o.id);
}
// Eén keer per dag: welke orders staan echt open (ook die uit de Trading 212-app)?
async function ordersDaily(env, at) {
  if (!env.T212_KEY || !env.T212_SECRET || !(await pushSubs(env)).length) return;
  const r = await t212Send(env, 'GET', '/api/v0/equity/orders');
  if (!r.ok || !Array.isArray(r.body)) return;   // een sleutel zonder recht om orders te lezen: dan alleen orders via de app
  const open = r.body.filter((o) => o && o.id != null).map(orderRow), ids = new Set(open.map((o) => o.id));
  const gone = (await readKv(env, 'open_orders', [])).filter((o) => !ids.has(o.id));
  if (gone.length) for (const o of await ordersEnded(env, gone, at)) await orderTell(env, o, '', false, at);
  await setKv(env, 'open_orders', JSON.stringify(open.slice(-50)));
}

export { feedUrl, newsSearch, orderWatch, ordersDaily, ordersTrack, parseFeed, rssExtra, rssSave, rssStep, stopGuard, stopSet, stopState };
