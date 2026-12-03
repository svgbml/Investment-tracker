// Investeringstracker – extra bronnen op aanvraag: Wikipedia, openFDA, USAspending, 10-K's bij de SEC en beursgangen.
// Er is geen taak op de achtergrond: pas als iemand de tegel opent haalt de Worker iets op, en bewaart dat in kv ('bb_…').
// Naar buiten gaat alleen de bedrijfsnaam of het symbool. Alle teksten zijn van derden: de site ontsnapt ze.
import { fmp } from './agenda.js';
import { FINNHUB_BASE, gdeltName, getJson } from './bronnen.js';
import { featureFlags, fetch, getBig, getKv, noteExtError, parts, setKv, shiftDay, srcBackup, srcDown, srcFail, srcOk } from './kern.js';
import { flushFmp } from './markt.js';

const DAG = 864e5;
const BB_MAX_KEYS = 80;         // zoveel antwoorden bewaren; de oudste gaan weg
const BB_MAX_TEKST = 250e3;     // tekens per antwoord
const BB_DAG_MAX = 150;         // zoveel keer per dag iets nieuws ophalen (elk hooguit 7 verzoeken)
// Bewust zonder naam, account of adres. Wikimedia heeft liever een contactadres en kan een algemene naam eerder afremmen
const UA = { 'User-Agent': 'investment-tracker/1.0 (persoonlijke beleggingstracker)' };

class BronFout extends Error { constructor(msg, limiet) { super(msg); this.limiet = !!limiet; } }
const weiger = (naam, status) => new BronFout(naam + ' gaf ' + status, status === 429);

// Uit kv, of ophalen en bewaren. Lukt ophalen niet, dan het oude antwoord (met oud: true).
async function bewaard(env, key, src, dagen, haal) {
  let oud = null;
  try { oud = JSON.parse((await getKv(env, 'bb_' + key)) || 'null'); } catch (e) { oud = null; }
  if (oud && Date.now() - oud.t < dagen * DAG) return oud.d;
  const anders = (msg) => { if (oud) return Object.assign({}, oud.d, { oud: true }); throw new Error(msg); };
  if (await srcDown(env, src)) return anders('De bron geeft even geen antwoord. De tracker probeert het later opnieuw.');
  const day = parts(new Date()).day;
  let tel = {};
  try { tel = JSON.parse((await getKv(env, 'bronnen_tel')) || '{}'); } catch (e) { tel = {}; }
  const n = tel.day === day ? tel.n : 0;
  if (n >= BB_DAG_MAX) return anders('Het dagmaximum voor extra bronnen is bereikt. Morgen kan het weer.');
  await setKv(env, 'bronnen_tel', JSON.stringify({ day, n: n + 1 }));
  let d;
  try { d = await haal(); } catch (e) {
    const msg = String(e && e.message || e).slice(0, 120);
    await srcFail(env, src, msg, e instanceof BronFout && e.limiet);
    await noteExtError(env, src, msg);
    return anders('Ophalen is niet gelukt (' + msg + ').');
  }
  await srcOk(env, src);
  await noteExtError(env, src, null);
  const v = JSON.stringify({ t: Date.now(), d });   // t vooraan: daarop ruimt de query hieronder op
  if (v.length <= BB_MAX_TEKST * 1.5) {
    await setKv(env, 'bb_' + key, v);
    await env.DB.prepare("DELETE FROM kv WHERE key IN (SELECT key FROM kv WHERE key > 'bb_' AND key < 'bb~' ORDER BY SUBSTR(value, 6, 13) DESC LIMIT 50 OFFSET ?)").bind(BB_MAX_KEYS).run();
  }
  return d;
}

// ---------- Tekst uit html ----------
// Alleen de eerste tekens van een antwoord lezen: het gratis plan van Cloudflare geeft 10 ms rekentijd per verzoek
async function leesBegin(res, max) {
  if (!res.body) return '';
  const r = res.body.getReader(), dec = new TextDecoder();
  let s = '';
  while (s.length < max) { const x = await r.read(); if (x.done) break; s += dec.decode(x.value, { stream: true }); }
  r.cancel().catch(() => {});
  return s;
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', bull: '•' };
const teken = (n) => (n > 31 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ');
const ontcijfer = (s) => s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (m, hex, dec, naam) => (hex ? teken(parseInt(hex, 16)) : dec ? teken(Number(dec)) : ENT[naam.toLowerCase()] || ' '));
const plat = (html) => ontcijfer(html.replace(/<(style|script|sup)\b[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

// ---------- Wikipedia: wat doet dit bedrijf, en hoe vaak wordt de pagina gelezen (ideeën 126 en 127) ----------
// Gewone artikelpagina's (/wiki/…): die staat robots.txt toe, de api-adressen niet. De leescijfers staan op wikimedia.org.
async function wikiPagina(adres) {
  const res = await fetch(adres, { headers: UA });
  if (res.status === 404) return null;
  if (!res.ok) throw weiger('Wikipedia', res.status);
  return leesBegin(res, 400e3);                 // een artikel kan 2 MB zijn, de inleiding staat vooraan
}
// De eerste alinea met het onderwerp in vet, in hele zinnen tot ongeveer 600 tekens
function wikiAlinea(html) {
  const re = /<p\b[^>]*>([\s\S]*?)<\/p>/g;
  re.lastIndex = Math.max(0, html.indexOf('mw-parser-output'));
  for (let k = 0, m; k < 40 && (m = re.exec(html)); k++) {
    const t = /<b\b/.test(m[1]) ? plat(m[1]) : '';
    if (t.length < 60) continue;
    if (t.length <= 600) return t;
    const kort = t.slice(0, 600), eind = [...kort.matchAll(/[a-z0-9)]{2}[.!?] (?=[A-Z])/g)].pop();
    return eind ? kort.slice(0, eind.index + 3) : kort + '…';
  }
  return null;
}
// Naam zonder rechtsvorm, voor zoeken
const korteNaam = (naam) => (gdeltName(naam) || naam).replace(/[\s,]+(and|&)$/i, '').trim();
const wikiAdres = (titel) => 'https://en.wikipedia.org/wiki/' + encodeURIComponent(titel.replace(/ /g, '_'));
async function wikiHaal(naam) {
  const kort = korteNaam(naam);
  let en = null;
  for (const t of [...new Set([naam, kort, kort + ' Inc.', kort + ' plc', kort + ' (company)'])]) {
    const h = await wikiPagina(wikiAdres(t));
    // 'Traded as' staat in het kader van een beursgenoteerd bedrijf: zo telt 'visa' of 'apple' (de vrucht) niet mee
    if (h && h.includes('>Traded as<')) { en = h; break; }
  }
  if (!en) return { geen: true };
  const canon = /<link rel="canonical" href="https:\/\/en\.wikipedia\.org\/wiki\/([^"?#]+)"/.exec(en);
  const nl = /interwiki-nl\b[^>]*>\s*<a href="(https:\/\/nl\.wikipedia\.org\/wiki\/[^"?#]+)"/.exec(en);
  const enUrl = canon ? 'https://en.wikipedia.org/wiki/' + canon[1] : wikiAdres(naam);
  const nlHtml = nl ? await wikiPagina(nl[1]) : null;
  const nlTekst = nlHtml ? wikiAlinea(nlHtml) : null;
  const out = { tekst: nlTekst || wikiAlinea(en), taal: nlTekst ? 'nl' : 'en', url: nlTekst ? nl[1] : enUrl, enUrl, week: [] };
  if (canon) {
    const d = (n) => shiftDay(new Date().toISOString().slice(0, 10), n).replace(/-/g, '');
    const r = await getJson('https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/' + encodeURIComponent(decodeURIComponent(canon[1])) + '/daily/' + d(-183) + '/' + d(-2), UA);
    if (r.ok && Array.isArray(r.body.items)) out.week = wikiWeken(r.body.items);
  }
  return out;
}
// Gemiddelde per dag in blokken van zeven dagen: [laatste dag van het blok, aantal]; een los begin van minder dan zeven dagen valt weg
function wikiWeken(items) {
  const l = items.map((x) => [String(x.timestamp).slice(0, 8).replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3'), Number(x.views) || 0]);
  const out = [];
  for (let i = l.length; i >= 7; i -= 7) out.unshift([l[i - 1][0], Math.round(l.slice(i - 7, i).reduce((a, x) => a + x[1], 0) / 7)]);
  return out;
}

// ---------- openFDA: goedkeuringen en terugroepacties (idee 124) ----------
const fdaDag = (s) => String(s || '').replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');
async function fdaHaal(naam) {
  const q = encodeURIComponent('"' + korteNaam(naam).replace(/"/g, '') + '"');
  const vraag = async (pad) => {
    const r = await getJson('https://api.fda.gov/drug/' + pad, UA);
    if (r.status === 404) return [];            // openFDA: niets gevonden
    if (!r.ok) throw weiger('openFDA', r.status);
    return r.body.results || [];
  };
  const apps = await vraag('drugsfda.json?search=openfda.manufacturer_name:' + q + '+AND+submissions.submission_type:ORIG&sort=submissions.submission_status_date:desc&limit=25');
  const recalls = await vraag('enforcement.json?search=recalling_firm:' + q + '&sort=report_date:desc&limit=20');
  const ok = [];
  apps.forEach((a) => (a.submissions || []).forEach((s) => {
    // Alleen een nieuw middel of een nieuwe toepassing; wijzigingen in de bijsluiter zijn er honderden
    const nieuw = s.submission_type === 'ORIG';
    if (s.submission_status !== 'AP' || !(nieuw || s.submission_class_code_description === 'Efficacy')) return;
    const p = (a.products || [])[0] || {};
    ok.push({ d: fdaDag(s.submission_status_date), naam: String(p.brand_name || a.application_number || '').slice(0, 60), nieuw,
      url: 'https://www.accessdata.fda.gov/scripts/cder/daf/index.cfm?event=overview.process&ApplNo=' + String(a.application_number || '').replace(/\D/g, '') });
  }));
  const gezien = new Set();
  return {
    ok: ok.sort((a, b) => b.d.localeCompare(a.d)).slice(0, 6),
    terug: recalls.filter((x) => !gezien.has(x.event_id) && gezien.add(x.event_id)).slice(0, 4)
      .map((x) => ({ d: fdaDag(x.report_date), klasse: String(x.classification || '').slice(0, 12), wat: String(x.product_description || '').slice(0, 90), reden: String(x.reason_for_recall || '').slice(0, 160) })),
  };
}

// ---------- USAspending: nieuwe contracten van de Amerikaanse overheid (idee 125) ----------
async function opdrachtenHaal(naam) {
  const tot = new Date().toISOString().slice(0, 10);
  const res = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_award/', {
    method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, UA),
    body: JSON.stringify({
      filters: { recipient_search_text: [korteNaam(naam)], award_type_codes: ['A', 'B', 'C', 'D'], time_period: [{ start_date: shiftDay(tot, -365), end_date: tot, date_type: 'new_awards_only' }] },
      fields: ['Award ID', 'Recipient Name', 'Award Amount', 'Description', 'Awarding Agency', 'Start Date', 'generated_internal_id'],
      sort: 'Award Amount', order: 'desc', limit: 8, page: 1,
    }),
  });
  if (!res.ok) throw weiger('USAspending', res.status);
  const j = await res.json();
  return { lijst: (j.results || []).map((x) => ({
    d: String(x['Start Date'] || '').slice(0, 10), usd: Number(x['Award Amount']) || 0, wie: String(x['Recipient Name'] || '').slice(0, 80),
    van: String(x['Awarding Agency'] || '').slice(0, 80), wat: String(x.Description || '').slice(0, 200), url: 'https://www.usaspending.gov/award/' + encodeURIComponent(x.generated_internal_id || ''),
  })) };
}

// ---------- 10-K: de risicoparagraaf van de laatste twee jaarverslagen (idee 122) ----------
// Het verslag zelf is vaak meer dan 5 MB; de Worker leest het begin en knipt er Item 1A uit (met indexOf), en de
// site vergelijkt de twee teksten. Eén verslag per verzoek.
const secKop = (env) => ({ 'User-Agent': 'investment-tracker (' + env.SEC_CONTACT + ')' });
async function tienkLijst(env, sym) {
  let cik = null;
  try { cik = JSON.parse((await getKv(env, 'sec_cik')) || '{}')[sym]; } catch (e) { cik = null; }
  if (!cik) { try { cik = (JSON.parse((await getBig(env, 'companies')) || '[]').find((x) => x[0] === sym) || [])[2]; } catch (e) { cik = null; } }
  if (!cik) return { lijst: [] };
  const n = Number(cik), H = secKop(env), out = [];
  const pak = (f) => {
    for (let i = 0; i < ((f && f.form) || []).length && out.length < 2; i++) {
      if (f.form[i] !== '10-K' || !/^[\w.-]+\.html?$/i.test(f.primaryDocument[i] || '')) continue;
      const acc = String(f.accessionNumber[i]).replace(/\D/g, '');
      out.push({ acc, d: f.filingDate[i], jaar: String((f.reportDate && f.reportDate[i]) || f.filingDate[i]).slice(0, 4), url: 'https://www.sec.gov/Archives/edgar/data/' + n + '/' + acc + '/' + f.primaryDocument[i] });
    }
  };
  const r = await getJson('https://data.sec.gov/submissions/CIK' + String(n).padStart(10, '0') + '.json', H);
  if (!r.ok) throw weiger('SEC', r.status);
  const F = r.body.filings || {};
  pak(F.recent);
  // Banken dienen zoveel stukken in dat het vorige jaarverslag op de volgende bladzijde staat
  for (const b of (F.files || []).slice(0, 2)) {
    if (out.length >= 2 || !/^CIK[\w-]+\.json$/.test(b.name || '')) break;
    const x = await getJson('https://data.sec.gov/submissions/' + b.name, H);
    if (x.ok) pak(x.body);
  }
  return { lijst: out };
}
// Item 1A uit de html: van de kop 'Item 1A' tot de kop 'Item 1B' (of 1C). De inhoudsopgave en verwijzingen in de
// lopende tekst hebben dezelfde woorden: alleen koppen aan het begin van een blok tellen, en het langste stuk wint.
function risicoTekst(html) {
  const koppen = (code) => {
    const out = [];
    for (const c of [code, code.toLowerCase()]) for (let i = html.indexOf(c); i >= 0; i = html.indexOf(c, i + 2)) {
      const voor = html.slice(Math.max(0, i - 3000), i);
      const item = /item(?:\s|&[#a-z0-9]{2,8};|<[^<>]*>)*$/i.exec(voor.slice(-600));
      if (!item) continue;
      const kop = voor.slice(0, voor.length - item[0].length);
      const blok = Math.max(...['<div', '<p', '<td', '<tr', '<h'].map((t) => kop.lastIndexOf(t)));
      if (blok >= 0 && !kop.slice(blok).replace(/<[^>]*>/g, '').replace(/&[#a-z0-9]{2,8};/gi, '').trim()) out.push(i - item[0].length);
    }
    return out;
  };
  const eind = [...koppen('1B'), ...koppen('1C')].sort((a, b) => a - b);
  let van = 0, tot = 0;
  koppen('1A').forEach((s) => { const e = eind.find((x) => x > s); if (e && e - s > tot - van) { van = s; tot = e; } });
  const ruw = html.slice(van, Math.min(tot, van + 3e6));
  const tekst = ontcijfer(ruw.replace(/<\/(?:div|p|tr|li|h\d)>/gi, '\n').replace(/<[^>]*>/g, ' ')).split('\n').map((x) => x.replace(/\s+/g, ' ').trim())
    // Paginanummers, kopregels en 'Table of contents' weglaten
    .filter((x) => x.length > 25 && !/^table of contents/i.test(x)).join('\n');
  return tekst.length > 2000 ? tekst : '';        // korter: de inhoudsopgave, of een klein bedrijf zonder risicoparagraaf
}
async function tienkTekst(env, x) {
  const res = await fetch(x.url, { headers: secKop(env) });
  if (!res.ok) throw weiger('SEC', res.status);
  const t = risicoTekst(await leesBegin(res, 4e6));
  return { tekst: t.slice(0, BB_MAX_TEKST), afgekapt: t.length > BB_MAX_TEKST };
}

// ---------- Beursgangen van de komende vier weken (idee 131): Finnhub, met FMP als reserve ----------
async function ipoHaal(env) {
  const van = new Date().toISOString().slice(0, 10), tot = shiftDay(van, 28);
  const net = (l) => ({ lijst: l.filter((x) => x.d >= van && x.naam).sort((a, b) => a.d.localeCompare(b.d)).slice(0, 40) });
  const s = (x, n) => String(x == null ? '' : x).slice(0, n);
  if (env.FINNHUB_KEY && !(await srcDown(env, 'finnhub'))) {
    const r = await getJson(FINNHUB_BASE + '/calendar/ipo?from=' + van + '&to=' + tot + '&token=' + encodeURIComponent(env.FINNHUB_KEY));
    if (r.ok && r.body && Array.isArray(r.body.ipoCalendar)) {
      return net(r.body.ipoCalendar.filter((x) => x.status !== 'withdrawn').map((x) => ({ d: s(x.date, 10), sym: s(x.symbol, 12), naam: s(x.name, 100), beurs: s(x.exchange, 40), prijs: s(x.price, 20), usd: Number(x.totalSharesValue) || null })));
    }
    if (!env.FMP_KEY) throw weiger('Finnhub', r.status);
  }
  if (!env.FMP_KEY) throw new Error('geen sleutel van Finnhub of FMP');
  try {
    const l = await fmp(env, '/ipos-calendar?from=' + van + '&to=' + tot);
    await srcBackup(env, 'finnhub', 'FMP (beursgangen)');
    return net(l.map((x) => ({ d: s(x.date, 10), sym: s(x.symbol, 12), naam: s(x.company, 100), beurs: s(x.exchange, 40), prijs: s(x.priceRange, 20), usd: Number(x.marketCap) || null })));
  } finally { await flushFmp(env); }
}

// GET /api/bronnen?deel=wiki|fda|opdrachten|10k|ipo&sym=…&naam=…  (10k: met doc=0 of doc=1 de tekst van dat verslag)
async function bronnenRoute({ env, url }) {
  const P = url.searchParams, deel = P.get('deel');
  if (deel === 'ipo') return bewaard(env, 'ipo', 'beursgangen', 0.5, () => ipoHaal(env));
  const F = await featureFlags(env);
  const sym = String(P.get('sym') || '').toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(sym)) throw new Error('Onbekend symbool.');
  if (deel === '10k') {
    if (!env.SEC_CONTACT || F.sec === false) throw new Error('SEC EDGAR staat uit. Zet het aan bij Koppelingen.');
    const L = await bewaard(env, '10k_' + sym, 'sec', 7, () => tienkLijst(env, sym));
    if (!P.has('doc')) return L;
    const x = L.lijst[Number(P.get('doc'))];
    if (!x) throw new Error('Dit jaarverslag is er niet.');
    return bewaard(env, '10k_' + x.acc, 'sec', 400, () => tienkTekst(env, x));
  }
  if (F.bedrijf === false) throw new Error('Extra bedrijfsinformatie staat uit. Zet het aan bij Koppelingen.');
  const naam = String(P.get('naam') || '').replace(/[^\p{L}\p{N}&'’.,() -]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (naam.length < 2) throw new Error('De bedrijfsnaam ontbreekt.');
  if (deel === 'wiki') return bewaard(env, 'wiki_' + sym, 'wikipedia', 3, () => wikiHaal(naam));
  if (deel === 'fda') return bewaard(env, 'fda_' + sym, 'openfda', 2, () => fdaHaal(naam));
  if (deel === 'opdrachten') return bewaard(env, 'opdr_' + sym, 'usaspending', 3, () => opdrachtenHaal(naam));
  throw new Error('Onbekend onderdeel.');
}

export { BB_MAX_KEYS, bronnenRoute, korteNaam, risicoTekst, wikiAlinea, wikiWeken };
