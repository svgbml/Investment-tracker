// Investeringstracker – transactiemeldingen van Amerikaanse politici.
import { alertPieSource } from './alarmen.js';
import { ymdUTC } from './bronnen.js';
import { getSettings } from './instellingen.js';
import { fetch, getBig, getKv, isoLocal, noteExtError, parts, setBig, setKv, srcDown, srcFail, srcOk } from './kern.js';
import { heldStocks } from './markt.js';
import { alertOnce, alertRules, pushSubs } from './meldingen.js';

// ---------- Politici volgen: transactiemeldingen van leden van het Amerikaanse Huis ----------
// Leden van het Huis melden aandelentransacties binnen 45 dagen in een Periodic Transaction Report (PTR).
// De griffie (Clerk of the House) publiceert per jaar een zip met een index van alle meldingen (naam, district,
// datum, documentnummer); de transacties zelf staan in de PDF van elke melding. Geen sleutel, één verzoek per dag
// (in januari ook het vorige jaar). Weigert de griffie, dan stopt de Worker voor die dag en meldt het onder Koppelingen.
const CONGRESS_ZIP = (y) => 'https://disclosures-clerk.house.gov/public_disc/financial-pdfs/' + y + 'FD.zip';
const congressPdf = (y, id) => 'https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/' + y + '/' + id + '.pdf';
const CONGRESS_FOLLOW_MAX = 20;
const followNames = (s) => [...new Set(((s && s.prefs && Array.isArray(s.prefs.volgPersonen)) ? s.prefs.volgPersonen : [])
  .map((x) => String(x || '').replace(/[^\p{L} .'-]/gu, ' ').replace(/\s+/g, ' ').trim()).filter((x) => x.length >= 2))].slice(0, CONGRESS_FOLLOW_MAX);
// "pelosi" en "Nancy Pelosi" passen allebei bij Nancy Pelosi
const congressHit = (q, p) => { const full = (p.first + ' ' + p.last).toLowerCase(); return q.toLowerCase().split(' ').every((w) => full.includes(w)); };
// Eén bestand uit een zip halen (alleen opgeslagen of deflate, zoals in het jaarbestand van de griffie)
async function unzipEntry(buf, nameRe) {
  const b = new Uint8Array(buf), v = new DataView(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('geen geldige zip');
  const count = v.getUint16(eocd + 10, true);
  let at = v.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let n = 0; n < count && at + 46 <= b.length; n++) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error('zip-inhoud onleesbaar');
    const method = v.getUint16(at + 10, true), size = v.getUint32(at + 20, true);
    const nl = v.getUint16(at + 28, true), xl = v.getUint16(at + 30, true), cl = v.getUint16(at + 32, true), local = v.getUint32(at + 42, true);
    const name = dec.decode(b.subarray(at + 46, at + 46 + nl));
    at += 46 + nl + xl + cl;
    if (!nameRe.test(name)) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = b.subarray(start, start + size);
    if (method === 0) return dec.decode(data);
    if (method !== 8) throw new Error('onbekende zip-compressie ' + method);
    const out = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    return dec.decode(out);
  }
  return null;
}
// De index lezen: tekstbestand met tabs (kop: Prefix Last First Suffix FilingType StateDst Year FilingDate DocID)
// of XML met dezelfde velden. Alleen transactiemeldingen (FilingType P).
function congressParse(text) {
  const out = [];
  const isoOf = (d) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(d || '').trim()); return m ? m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0') : null; };
  const add = (o) => {
    if (String(o.FilingType || '').trim() !== 'P') return;
    const docId = String(o.DocID || '').trim(), date = isoOf(o.FilingDate), year = String(o.Year || '').trim();
    if (!/^\d{5,12}$/.test(docId) || !date || !/^\d{4}$/.test(year)) return;
    out.push({ first: String(o.First || '').trim().slice(0, 40), last: String(o.Last || '').trim().slice(0, 40), state: String(o.StateDst || '').trim().slice(0, 6), date, year, docId });
  };
  const t = String(text || '').replace(/^﻿/, '');
  if (/<Member>/i.test(t)) {
    const tag = (blk, k) => { const m = new RegExp('<' + k + '>([^<]*)</' + k + '>', 'i').exec(blk); return m ? m[1].replace(/&amp;/g, '&').replace(/&apos;|&#39;/g, "'") : ''; };
    for (const m of t.matchAll(/<Member>([\s\S]*?)<\/Member>/gi)) {
      const o = {}; ['Last', 'First', 'FilingType', 'StateDst', 'Year', 'FilingDate', 'DocID'].forEach((k) => { o[k] = tag(m[1], k); }); add(o);
    }
    return out;
  }
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  const head = (lines.shift() || '').split('\t').map((x) => x.trim());
  if (!head.includes('DocID') || !head.includes('FilingType')) return null;
  lines.forEach((l) => { const c = l.split('\t'); const o = {}; head.forEach((k, i) => { o[k] = c[i]; }); add(o); });
  return out;
}
// Uit alle meldingen: die van de mensen die je volgt (laatste 12 maanden) en de nieuwste van iedereen
function congressView(all, names, txMap) {
  const T = txMap || {};
  const since = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const withUrl = (p) => ({ name: (p.first + ' ' + p.last).trim(), state: p.state, date: p.date, docId: p.docId, url: p.url || congressPdf(p.year, p.docId), chamber: p.chamber === 'S' ? 'S' : 'H' });
  // Uitgelezen transacties (hoogstens 25 regels per melding) bij de meldingen van wie je volgt
  const withTx = (p, i) => { const o = withUrl(p), t = T[p.docId]; if (t && i < 12) Object.assign(o, { tx: t.rows ? t.rows.slice(0, 25) : [], more: t.rows && t.rows.length > 25 ? t.rows.length - 25 : 0, why: t.why || null }); else if (t) o.tx = []; return o; };
  const sorted = all.slice().sort((a, b) => b.date.localeCompare(a.date) || b.docId.localeCompare(a.docId));
  const people = names.map((q) => {
    const hits = sorted.filter((p) => congressHit(q, p));
    const who = [...new Set(hits.map((p) => (p.first + ' ' + p.last).trim()))];
    return { q, name: who.length ? who.slice(0, 3).join(', ') + (who.length > 3 ? ' en ' + (who.length - 3) + ' anderen' : '') : null, names: who.slice(0, 10), count: hits.filter((p) => p.date >= since).length, items: hits.filter((p) => p.date >= since).slice(0, 12).map(withTx) };
  });
  return { people, latest: sorted.slice(0, 15).map(withUrl), total: all.length };
}
async function congressRefilter(env, s) {
  let all = [];
  try { all = JSON.parse((await getBig(env, 'congress_all')) || '[]'); } catch (e) { all = []; }
  all = all.concat(await senateAll(env));
  let cur = {};
  try { cur = JSON.parse((await getKv(env, 'congress')) || '{}'); } catch (e) { cur = {}; }
  let se = null; try { se = JSON.parse((await getKv(env, 'senate')) || 'null'); } catch (e) { se = null; }
  await setKv(env, 'congress', JSON.stringify(Object.assign({}, cur, congressView(all, followNames(s), await congressTxMap(env)),
    { senate: { on: senateWanted(s), updated: (se && se.updated) || null, why: (se && se.why) || null } })));
}
async function congressTxMap(env) { try { return JSON.parse((await getBig(env, 'congress_tx')) || '{}'); } catch (e) { return {}; } }
// ---------- Transacties uit de PDF van een melding (PTR) ----------
// Elektronisch ingediende PTR's zijn PDF's met tekst; per regel: (eigenaar) omschrijving (TICKER) [soort],
// transactie (P koop, S verkoop, S (partial) deels verkocht, E ruil), datum, datum van melden en een bedragklasse.
// Op papier ingediende meldingen zijn scans zonder tekst: die blijven bij de link naar de PDF.
const latin1 = (u8) => { let t = ''; for (let i = 0; i < u8.length; i += 8192) t += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return t; };
async function inflatePdf(u8) {
  try { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()); }
  catch (e) { return null; }
}
// Alle objecten van een PDF: { nr: { dict, data } } (data = uitgepakte stroom), ook die in objectstromen (ObjStm)
async function pdfObjects(buf) {
  const u8 = new Uint8Array(buf), txt = latin1(u8), objs = {};
  const re = /(\d+)\s+\d+\s+obj\b/g;
  let m;
  while ((m = re.exec(txt))) {
    const start = re.lastIndex, end = txt.indexOf('endobj', start);
    if (end < 0) break;
    const body = txt.slice(start, end);
    const si = body.search(/stream\r?\n/);
    if (si < 0) { objs[m[1]] = { dict: body, data: null }; continue; }
    const dict = body.slice(0, si);
    const off = start + si + (body[si + 6] === '\r' ? 8 : 7);
    let stop = txt.lastIndexOf('endstream', end);
    while (stop > off && (txt[stop - 1] === '\n' || txt[stop - 1] === '\r')) stop--;
    let data = u8.subarray(off, stop);
    if (/\/FlateDecode/.test(dict)) data = await inflatePdf(data);
    objs[m[1]] = { dict, data };
    re.lastIndex = end;
  }
  for (const o of Object.values(objs)) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.data) continue;
    const t = latin1(o.data), first = Number((/\/First\s+(\d+)/.exec(o.dict) || [])[1]), n = Number((/\/N\s+(\d+)/.exec(o.dict) || [])[1]);
    const nums = t.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const a = first + nums[2 * i + 1], b = i + 1 < n ? first + nums[2 * i + 3] : t.length;
      if (!objs[nums[2 * i]]) objs[nums[2 * i]] = { dict: t.slice(a, b), data: null };
    }
  }
  return objs;
}
// ToUnicode-tabel (bfchar en bfrange) van een lettertype
function pdfCmap(t) {
  const map = new Map();
  const hex = (h) => parseInt(h, 16), uni = (h) => { let s = ''; for (let i = 0; i + 4 <= h.length; i += 4) s += String.fromCharCode(hex(h.slice(i, i + 4))); return s; };
  for (const blk of t.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const x of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(hex(x[1]), uni(x[2]));
  for (const blk of t.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const x of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      const a = hex(x[1]), b = hex(x[2]);
      if (x[4] != null) { const base = hex(x[4]); for (let c = a; c <= b && c - a < 5000; c++) map.set(c, String.fromCharCode(base + c - a)); }
      else [...x[5].matchAll(/<([0-9a-fA-F]+)>/g)].forEach((y, k) => map.set(a + k, uni(y[1])));
    }
  }
  const w = (/begincodespacerange\s*<([0-9a-fA-F]+)>/.exec(t) || [])[1];
  return { map, bytes: w ? Math.max(1, w.length / 2) : 1 };
}
// Tekst van alle pagina's, regel voor regel
async function pdfText(buf) {
  const objs = await pdfObjects(buf);
  const ref = (d, k) => { const m = new RegExp('/' + k + '\\s+(\\d+)\\s+\\d+\\s+R').exec(d || ''); return m ? m[1] : null; };
  const fonts = {};
  for (const o of Object.values(objs)) {
    const fd = (/\/Font\s*<<([\s\S]*?)>>/.exec(o.dict || '') || [])[1];
    if (!fd) continue;
    for (const x of fd.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
      if (fonts[x[1]]) continue;
      const f = objs[x[2]], tu = f && ref(f.dict, 'ToUnicode');
      fonts[x[1]] = tu && objs[tu] && objs[tu].data ? pdfCmap(latin1(objs[tu].data)) : null;
    }
  }
  const pages = Object.values(objs).filter((o) => /\/Type\s*\/Page\b/.test(o.dict || ''));
  const contents = [];
  for (const pg of pages) {
    const one = ref(pg.dict, 'Contents'), arr = (/\/Contents\s*\[([^\]]*)\]/.exec(pg.dict) || [])[1];
    const ids = arr ? [...arr.matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => x[1]) : one ? [one] : [];
    contents.push(ids.map((id) => (objs[id] && objs[id].data ? latin1(objs[id].data) : '')).join('\n'));
  }
  let out = '', font = null;
  const decode = (bytes) => {
    if (!font) return bytes;
    let r = '';
    for (let i = 0; i + font.bytes <= bytes.length; i += font.bytes) {
      let c = 0; for (let k = 0; k < font.bytes; k++) c = c * 256 + bytes.charCodeAt(i + k);
      r += font.map.has(c) ? font.map.get(c) : font.bytes === 1 ? String.fromCharCode(c) : '';
    }
    return r;
  };
  for (const c of contents) {
    const stack = [];
    let i = 0;
    while (i < c.length) {
      const ch = c[i];
      if (ch === '(') {
        let depth = 1, j = i + 1, str = '';
        while (j < c.length && depth) {
          const d = c[j];
          if (d === '\\') {
            const e = c[j + 1];
            if (/[0-7]/.test(e)) { const oc = /^[0-7]{1,3}/.exec(c.slice(j + 1, j + 4))[0]; str += String.fromCharCode(parseInt(oc, 8)); j += 1 + oc.length; continue; }
            str += ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' })[e] || (e === '\r' || e === '\n' ? '' : e); j += 2; continue;
          }
          if (d === '(') depth++; else if (d === ')') { depth--; if (!depth) break; }
          str += d; j++;
        }
        stack.push({ s: str }); i = j + 1; continue;
      }
      if (ch === '<' && c[i + 1] !== '<') {
        const j = c.indexOf('>', i); const h = c.slice(i + 1, j).replace(/\s+/g, '');
        let str = ''; for (let k = 0; k + 1 < h.length; k += 2) str += String.fromCharCode(parseInt(h.slice(k, k + 2), 16));
        stack.push({ s: str }); i = j + 1; continue;
      }
      if (ch === '[' || ch === ']') { stack.push({ op: ch }); i++; continue; }
      if (/\s/.test(ch)) { i++; continue; }
      const m = /^[^\s()<>\[\]{}/%]+|^\/[^\s()<>\[\]{}/%]*/.exec(c.slice(i, i + 64));
      if (!m) { i++; continue; }
      const tok = m[0]; i += tok.length;
      if (tok[0] === '/') { stack.push({ name: tok.slice(1) }); continue; }
      if (/^[-+.\d]/.test(tok)) { stack.push({ n: Number(tok) }); continue; }
      // Operator
      if (tok === 'Tf') { const nm = stack.filter((x) => x.name).pop(); font = nm && fonts[nm.name] ? fonts[nm.name] : null; }
      else if (tok === 'Tj' || tok === "'" || tok === '"') { const x = stack.filter((y) => y.s != null).pop(); if (tok !== 'Tj') out += '\n'; if (x) out += decode(x.s); }
      else if (tok === 'TJ') {
        const at = stack.map((x) => x.op).lastIndexOf('[');
        for (const x of stack.slice(at + 1)) { if (x.s != null) out += decode(x.s); else if (x.n != null && x.n < -250) out += ' '; }
      } else if (tok === 'Td' || tok === 'TD') { const ns = stack.filter((x) => x.n != null); out += ns.length && Math.abs(ns[ns.length - 1].n) > 0.5 ? '\n' : ' '; }
      else if (tok === 'T*' || tok === 'Tm' || tok === 'ET') out += '\n';
      stack.length = 0;
    }
    out += '\n';
  }
  return out;
}
const PTR_TYPES = { P: 'koop', S: 'verkoop', 'S (partial)': 'deels verkocht', E: 'ruil' };
// Regels van een PTR uit de tekst halen
function ptrRows(text) {
  const t = String(text || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').replace(/[ \t]+/g, ' ');
  // Tekenafstand (kerning) kan losse spaties geven: tussen cijfers en in datums weghalen
  const flat = t.replace(/\s*\n\s*/g, ' ')
    .replace(/\b\d ?\d? ?\/ ?\d ?\d ?\/ ?\d ?\d ?\d ?\d\b/g, (x) => x.replace(/ /g, ''))
    .replace(/\$\d[\d,]*(?: \d[\d,]*)*(?= |$)/g, (x) => (/^\$[\d,]+$/.test(x.replace(/ /g, '')) && /,\d{3}$/.test(x.replace(/ /g, '')) ? x.replace(/ /g, '') : x));
  const re = /(?:\b(SP|JT|DC)\s+)?([^()\[\]$]{2,160}?)\s*\(([A-Z][A-Z0-9.\-]{0,9})\)\s*\[([A-Z]{2})\]\s*(S \(partial\)|P|S|E)\s+(\d{2}\/\d{2}\/\d{4})\s+(\d{2}\/\d{2}\/\d{4})\s+(\$[\d,]+\s*-\s*\$[\d,]+|Over \$[\d,]+|\$[\d,]+)/g;
  const iso = (d) => d.slice(6) + '-' + d.slice(0, 2) + '-' + d.slice(3, 5);
  const rows = [];
  for (const m of flat.matchAll(re)) {
    let asset = m[2].trim().replace(/^.*\b(Gains >|Amount|Notification Date)\s*/i, '').replace(/^\$?200\??\s*/, '').replace(/^X\s+/, '');
    const ow = /^(SP|JT|DC)\s+/.exec(asset);
    if (ow) asset = asset.slice(ow[0].length);
    // Losse letters door tekenafstand ("V oorbeeld") weer aan het woord plakken
    asset = asset.replace(/\b([A-Z]) (?=[a-z]{2})/g, '$1').trim().slice(-90);
    rows.push({ owner: m[1] || (ow && ow[1]) || null, asset, tk: m[3], kind: m[4], type: m[5], what: PTR_TYPES[m[5]] || m[5], date: iso(m[6]), amount: m[8].replace(/\s+/g, ' ') });
  }
  return rows;
}
// Per stap hoogstens drie PDF's van mensen die je volgt; de nieuwste eerst
async function congressPdfStep(env) {
  let cg = {};
  try { cg = JSON.parse((await getKv(env, 'congress')) || '{}'); } catch (e) { cg = {}; }
  const tx = await congressTxMap(env);
  const todo = [];
  const whoOf = new Map();   // documentnummer → de naam waarop je volgt (voor de bron van een pie)
  (cg.people || []).forEach((P) => (P.items || []).forEach((it) => { if (!whoOf.has(it.docId)) whoOf.set(it.docId, P); if (!tx[it.docId] && !todo.some((x) => x.docId === it.docId)) todo.push(it); }));
  todo.sort((a, b) => b.date.localeCompare(a.date));
  let used = 0;
  const S = await getSettings(env);
  const own = new Set((await heldStocks(env)).map((h) => h.symbol).concat((S.watchlist || []).map(String)));
  let efd = null;
  for (const it of todo.slice(0, 3)) {
    if (it.chamber === 'S') {
      // Senaat: een melding op papier is een scan; een elektronische melding is een HTML-pagina met een tabel
      if (/\/paper\//.test(it.url)) { tx[it.docId] = { at: parts(new Date()).day, rows: [], why: 'op papier ingediend (scan); open de melding' }; continue; }
      try {
        if (!efd) { efd = await efdSession(env); used += 2; }
        const r = await fetch(it.url, { headers: efd.H({ Referer: EFD + '/search/' }) }); used++;
        if (r.status === 403 || r.status === 429) { await srcFail(env, 'senate', 'Senaat weigerde (' + r.status + ')', true); await noteExtError(env, 'senate', 'Melding ' + it.docId + ': geweigerd (' + r.status + ')'); break; }
        const rows = r.ok ? senatePtrRows(await r.text()) : [];
        tx[it.docId] = { at: parts(new Date()).day, rows: rows.slice(0, 60), why: r.ok ? (rows.length ? null : 'geen transacties herkend; open de melding') : 'melding niet gevonden (' + r.status + ')' };
        await congressAlert(env, it, rows, own);
      } catch (e) { await noteExtError(env, 'senate', String(e && e.message || e)); break; }
      continue;
    }
    used++;
    let res;
    try { res = await fetch(it.url, { headers: { 'User-Agent': 'investment-tracker (persoonlijke tracker)', Accept: 'application/pdf' } }); }
    catch (e) { await srcFail(env, 'house', 'PDF niet bereikbaar: ' + String(e && e.message || e)); break; }
    if (res.status === 403 || res.status === 429) { await srcFail(env, 'house', 'Griffie weigerde de PDF (' + res.status + ')', true); await noteExtError(env, 'house', 'PDF van melding ' + it.docId + ': geweigerd (' + res.status + ')'); break; }
    if (!res.ok) { tx[it.docId] = { at: parts(new Date()).day, rows: [], why: 'PDF niet gevonden (' + res.status + ')' }; continue; }
    let rows = [], why = null;
    try {
      const text = await pdfText(await res.arrayBuffer());
      rows = ptrRows(text);
      if (!rows.length) why = text.replace(/\s+/g, '').length < 40 ? 'op papier ingediend (scan); open de PDF' : 'geen transacties herkend; open de PDF';
    } catch (e) { why = 'PDF niet te lezen; open de PDF'; }
    tx[it.docId] = { at: parts(new Date()).day, rows: rows.slice(0, 60), why };
    await congressAlert(env, it, rows, own);
    const who = whoOf.get(it.docId);
    if (who && rows.length) { try { await alertPieSource(env, 'pol:' + String(who.q || who.name).toLowerCase(), { id: it.docId, text: (it.name || who.name) + ' meldde ' + rows.length + (rows.length === 1 ? ' transactie' : ' transacties') + ' (' + it.date + ').' }); } catch (e) { console.error('pie-bron', e); } }
  }
  // Oude uitgelezen meldingen opruimen (hoogstens 300)
  const keys = Object.keys(tx).sort((a, b) => String(tx[b].at).localeCompare(String(tx[a].at)));
  keys.slice(300).forEach((k) => delete tx[k]);
  await setBig(env, 'congress_tx', JSON.stringify(tx));
  await congressRefilter(env, S);
  return used;
}
// Melding: nieuw (ingediend in de afgelopen week), met de aandelen en of je ze zelf hebt of volgt
async function congressAlert(env, it, rows, own) {
  if (!(it.date >= ymdUTC(Date.now() - 7 * 864e5)) || !(await pushSubs(env)).length || !(await alertRules(env)).insider) return;
  const tks = [...new Set(rows.map((r) => r.tk).filter(Boolean))];
  const mine = tks.filter((k) => own.has(k));
  const line = rows.length ? rows.slice(0, 4).map((r) => r.what + ' ' + (r.tk || r.asset)).join(', ') + (rows.length > 4 ? ' en ' + (rows.length - 4) + ' meer' : '') : 'details in de melding';
  await alertOnce(env, 'congress|' + it.docId, { title: it.name + ': ' + (mine.length ? mine.join(', ') + ' (heb of volg je)' : 'nieuwe transacties'), body: it.name + ' (' + (it.chamber === 'S' ? 'Senaat' : it.state) + ') meldde op ' + it.date + ': ' + line + '.', url: '#nieuws', tag: 'congress-' + it.docId });
}

// ---------- Senaat: transactiemeldingen via eFD (efdsearch.senate.gov) ----------
// Alleen als je bij Politici volgen de verklaring van de Senaat hebt aangevinkt (settings.prefs.senaatAkkoord): de site
// vraagt bij elk bezoek te verklaren dat je de meldingen niet gebruikt voor een onwettig of commercieel doel, voor
// iemands kredietwaardigheid of om geld in te zamelen. De Worker bevestigt die verklaring namens jou en houdt zich aan
// robots.txt van de Senaat (één keer per dag gecontroleerd): verbiedt die het zoeken, dan haalt hij niets op.
// Eén zoekopdracht per dag naar transactiemeldingen van de afgelopen 90 dagen; per stap hoogstens drie meldingen uitlezen.
const EFD = 'https://efdsearch.senate.gov';
const EFD_UA = 'investment-tracker (persoonlijke tracker)';
const senateWanted = (s) => !!(s && s.prefs && s.prefs.senaatAkkoord === true);
async function senateAll(env) { try { return JSON.parse((await getBig(env, 'senate_all')) || '[]'); } catch (e) { return []; } }
// robots.txt: mag een willekeurige robot (User-agent: *) de zoekpagina's van eFD gebruiken?
function robotsAllows(txt, paths) {
  const groups = [];
  let cur = null, lastWasAgent = false;
  String(txt || '').split(/\r?\n/).forEach((line) => {
    const l = line.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(l);
    if (!m) return;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent') { if (!lastWasAgent) { cur = { agents: [], dis: [], allow: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); lastWasAgent = true; return; }
    lastWasAgent = false;
    if (!cur) return;
    if (k === 'disallow' && v) cur.dis.push(v);
    if (k === 'allow' && v) cur.allow.push(v);
  });
  const g = groups.filter((x) => x.agents.includes('*'));
  const hit = (list, path) => list.filter((r) => path.startsWith(r.replace(/\*.*$/, ''))).reduce((a, r) => Math.max(a, r.length), -1);
  return paths.every((path) => { const d = Math.max(-1, ...g.map((x) => hit(x.dis, path))), a = Math.max(-1, ...g.map((x) => hit(x.allow, path))); return d < 0 || a >= d; });
}
async function efdRobots(env) {
  const day = parts(new Date()).day;
  let st = null; try { st = JSON.parse((await getKv(env, 'efd_robots')) || 'null'); } catch (e) { st = null; }
  if (st && st.day === day) return st;
  const r = await fetch(EFD + '/robots.txt', { headers: { 'User-Agent': EFD_UA } });
  st = r.status === 404 ? { day, ok: true, why: 'geen robots.txt' }
    : !r.ok ? { day, ok: false, why: 'robots.txt niet op te halen (' + r.status + '); vandaag niets opgehaald' }
    : robotsAllows(await r.text(), ['/search/home/', '/search/report/data/', '/search/view/ptr/']) ? { day, ok: true, why: null }
    : { day, ok: false, why: 'robots.txt van de Senaat verbiedt automatisch zoeken; de Worker haalt niets op' };
  await setKv(env, 'efd_robots', JSON.stringify(st));
  return st;
}
// Sessie: de verklaring bevestigen (zoals op de site met het vinkje), daarna mag je zoeken. Cookies houdt de Worker zelf bij.
async function efdSession(env) {
  const jar = {};
  const take = (res) => {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : String(res.headers.get('set-cookie') || '').split(/,(?=\s*[A-Za-z0-9_-]+=)/);
    list.forEach((c) => { const m = /^\s*([^=;\s]+)=([^;]*)/.exec(c); if (m) jar[m[1]] = m[2]; });
  };
  const H = (extra) => Object.assign({ 'User-Agent': EFD_UA, Cookie: Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ') }, extra || {});
  let r = await fetch(EFD + '/search/home/', { headers: H() });
  take(r);
  if (!r.ok) throw new Error('Senaat gaf ' + r.status + ' op de startpagina');
  const tok = (/name=["']csrfmiddlewaretoken["']\s+value=["']([^"']+)["']/.exec(await r.text()) || [])[1];
  if (!tok) throw new Error('verklaring van de Senaat niet gevonden op de startpagina (formaat veranderd?)');
  r = await fetch(EFD + '/search/home/', { method: 'POST', redirect: 'manual', headers: H({ 'Content-Type': 'application/x-www-form-urlencoded', Referer: EFD + '/search/home/' }),
    body: 'prohibition_agreement=1&csrfmiddlewaretoken=' + encodeURIComponent(tok) });
  take(r);
  if (r.status >= 400) throw new Error('Senaat gaf ' + r.status + ' bij de verklaring');
  return { H, csrf: () => jar.csrftoken || tok };
}
// Zoekresultaat: [voornaam, achternaam, functie, link (HTML), datum mm/dd/jjjj]
function senateIndex(rows) {
  const out = [];
  (Array.isArray(rows) ? rows : []).forEach((x) => {
    if (!Array.isArray(x) || x.length < 5) return;
    const href = (/href=["']([^"']+)["']/.exec(String(x[3])) || [])[1];
    const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(x[4]).trim());
    const id = href && (/\/(ptr|paper)\/([0-9a-fA-F-]{8,40})\/?/.exec(href) || []);
    if (!href || !d || !id || !id[2]) return;
    out.push({ first: String(x[0]).trim().slice(0, 40), last: String(x[1]).trim().slice(0, 40), state: 'Senaat', date: d[3] + '-' + d[1] + '-' + d[2], year: d[3],
      docId: 'S' + id[2], url: EFD + (href.startsWith('/') ? href : '/' + href), chamber: 'S', paper: id[1] === 'paper' });
  });
  return out;
}
// Tabel van een elektronische PTR: #, transactiedatum, eigenaar, ticker, omschrijving, soort, transactie, bedrag, opmerking
const SENATE_TYPES = { purchase: ['P', 'koop'], 'sale (full)': ['S', 'verkoop'], sale: ['S', 'verkoop'], 'sale (partial)': ['S (partial)', 'deels verkocht'], exchange: ['E', 'ruil'] };
function senatePtrRows(html) {
  const txt = (h) => String(h).replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
  const rows = [];
  for (const tr of String(html || '').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const c = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => txt(m[1]));
    if (c.length < 8) continue;
    const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(c[1]);
    if (!d) continue;
    const t = SENATE_TYPES[c[6].toLowerCase()] || [c[6].slice(0, 20), c[6].toLowerCase().slice(0, 20)];
    const tk = /^[A-Z][A-Z0-9.\-]{0,9}$/.test(c[3]) ? c[3] : null;
    const owner = /^spouse/i.test(c[2]) ? 'SP' : /^joint/i.test(c[2]) ? 'JT' : /^(child|dependent)/i.test(c[2]) ? 'DC' : null;
    rows.push({ owner, asset: c[4].slice(0, 90), tk, kind: /option/i.test(c[5]) ? 'OP' : 'ST', type: t[0], what: t[1], date: d[3] + '-' + d[1] + '-' + d[2], amount: c[7].slice(0, 40) });
  }
  return rows;
}
async function fetchSenate(env) {
  const day = parts(new Date()).day;
  const save = async (o) => { let cur = {}; try { cur = JSON.parse((await getKv(env, 'senate')) || '{}'); } catch (e) { cur = {}; } await setKv(env, 'senate', JSON.stringify(Object.assign(cur, { checked: day }, o))); };
  if (!senateWanted(await getSettings(env))) { await save({ why: 'staat uit' }); return 0; }
  if (await srcDown(env, 'senate')) return 0;
  let used = 1;
  const rb = await efdRobots(env);
  if (!rb.ok) { await save({ why: rb.why }); await noteExtError(env, 'senate', rb.why); await congressRefilter(env, await getSettings(env)); return used; }
  try {
    const S = await efdSession(env); used += 2;
    const since = new Date(Date.now() - 90 * 864e5);
    const mdY = (x) => String(x.getUTCMonth() + 1).padStart(2, '0') + '/' + String(x.getUTCDate()).padStart(2, '0') + '/' + x.getUTCFullYear();
    let list = [];
    for (let page = 0; page < 3; page++) {
      const body = new URLSearchParams({ start: String(page * 100), length: '100', report_types: '[11]', filer_types: '[]', submitted_start_date: mdY(since) + ' 00:00:00',
        submitted_end_date: '', candidate_state: '', senator_state: '', office_id: '', first_name: '', last_name: '' });
      const r = await fetch(EFD + '/search/report/data/', { method: 'POST', headers: S.H({ 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRFToken': S.csrf(), Referer: EFD + '/search/' }), body: body.toString() });
      used++;
      if (r.status === 403 || r.status === 429) { await srcFail(env, 'senate', 'Senaat weigerde het zoeken (' + r.status + ')', true); throw new Error('Senaat weigerde het zoeken (' + r.status + '); morgen opnieuw'); }
      let j = null; try { j = await r.json(); } catch (e) { j = null; }
      if (!r.ok || !j || !Array.isArray(j.data)) throw new Error('zoekresultaat van de Senaat niet herkend (' + r.status + ')');
      list = list.concat(senateIndex(j.data));
      if (j.data.length < 100) break;
    }
    // Oudere meldingen bewaren (tot 400 dagen), nieuwe erbij
    const prev = (await senateAll(env)).filter((p) => p.date >= ymdUTC(Date.now() - 400 * 864e5) && !list.some((x) => x.docId === p.docId));
    await setBig(env, 'senate_all', JSON.stringify(prev.concat(list)));
    await srcOk(env, 'senate');
    await noteExtError(env, 'senate', null);
    await save({ updated: isoLocal(Date.now()), why: null, n: list.length });
  } catch (e) {
    const msg = String(e && e.message || e).slice(0, 200);
    await noteExtError(env, 'senate', msg);
    await save({ why: msg });
  }
  await congressRefilter(env, await getSettings(env));
  return used;
}
async function fetchCongress(env) {
  if (await srcDown(env, 'house')) return 0;
  const now = new Date(), y = now.getUTCFullYear();
  let prev = {}, prevAll = [];
  try { prev = JSON.parse((await getKv(env, 'congress')) || '{}'); } catch (e) { prev = {}; }
  try { prevAll = JSON.parse((await getBig(env, 'congress_all')) || '[]'); } catch (e) { prevAll = []; }
  // Het vorige jaar ook in januari (meldingen van december komen dan nog binnen) en als het nog ontbreekt
  const years = now.getUTCMonth() === 0 || !prevAll.some((p) => Number(p.year) === y - 1) ? [y - 1, y] : [y];
  let all = prevAll.filter((p) => !years.includes(Number(p.year)) && p.date >= ymdUTC(Date.now() - 400 * 864e5));
  let used = 0, ok = false;
  for (const yr of years) {
    used++;
    let res;
    try { res = await fetch(CONGRESS_ZIP(yr), { headers: { 'User-Agent': 'investment-tracker (persoonlijke tracker)', Accept: 'application/zip' } }); }
    catch (e) { await srcFail(env, 'house', 'Griffie niet bereikbaar: ' + String(e && e.message || e)); break; }
    if (!res.ok) {
      const msg = 'Griffie van het Huis gaf ' + res.status + (res.status === 403 || res.status === 429 ? ' (geweigerd; morgen opnieuw)' : '');
      await srcFail(env, 'house', msg, res.status === 403 || res.status === 429);
      await noteExtError(env, 'house', msg);
      break;
    }
    try {
      const buf = await res.arrayBuffer();
      const txt = (await unzipEntry(buf, /FD\.txt$/i)) || (await unzipEntry(buf, /FD\.xml$/i));
      const list = txt == null ? null : congressParse(txt);
      if (!list) throw new Error('index niet gevonden of onbekend formaat');
      all = all.filter((p) => Number(p.year) !== yr).concat(list);
      ok = true;
    } catch (e) { await noteExtError(env, 'house', 'Jaarbestand ' + yr + ': ' + String(e && e.message || e)); }
  }
  const today = parts(now).day;
  if (!ok) { await setKv(env, 'congress', JSON.stringify(Object.assign({}, prev, { checked: today }))); return used; }
  await srcOk(env, 'house');
  await noteExtError(env, 'house', null);
  if (JSON.stringify(all) !== JSON.stringify(prevAll)) await setBig(env, 'congress_all', JSON.stringify(all));
  const s = await getSettings(env);
  const view = congressView(all.concat(await senateAll(env)), followNames(s), await congressTxMap(env));
  let se = null; try { se = JSON.parse((await getKv(env, 'senate')) || 'null'); } catch (e) { se = null; }
  await setKv(env, 'congress', JSON.stringify(Object.assign({ updated: isoLocal(Date.now()), checked: today, source: 'Clerk of the U.S. House' }, view,
    { senate: { on: senateWanted(s), updated: (se && se.updated) || null, why: (se && se.why) || null } })));
  return used;
}

export {
  congressParse, congressPdfStep, congressRefilter, fetchCongress, fetchSenate, followNames, pdfText, ptrRows,
  robotsAllows, senateIndex, senatePtrRows, senateWanted, unzipEntry,
};
