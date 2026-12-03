// De hele site met de vorm van een echte portefeuille: 56 posities (20 fondsen, veel kleine uit pies), ruim 115 orders
// waarvan 40 in één minuut, 17 meetdagen en 15 weken. Alle getallen zijn verzonnen. De voorbeeldweergave heeft juist
// 25 grote posities en jaren aan metingen, en mist daardoor fouten die alleen met korte reeksen en kleine bedragen
// optreden. Opent elke pagina met alle optionele Analyse-onderdelen aan, op computer en telefoon, en een paar detailpagina's.
// Faalt bij een fout in de console, een rekenfout in de tekst (NaN, undefined …), een lege pagina of overloop.
//
// Draaien:
//   node tools/test-vorm.mjs                 twee rondes: met alle optionele bronnen, en kaal (als anoniem foutpakket)
//   node tools/test-vorm.mjs pakket.json     met je eigen anonieme foutpakket (Instellingen > Privacy > Anoniem foutpakket)
import { readFile } from 'node:fs/promises';
import { serveDocs, playwright, PAGES, STUK, openSite, gotoPage, overflow, realErrors, tegels } from './lib-browser.mjs';

const bestand = process.argv.slice(2).find((a) => !a.startsWith('--'));
let pakket = null;
if (bestand) {
  pakket = JSON.parse(await readFile(bestand, 'utf8'));
  if (!pakket || pakket.kind !== 'investeringstracker-foutpakket' || !pakket.data) { console.error('Dit is geen foutpakket.'); process.exit(2); }
}

// Draait in de pagina: maakt van de voorbeeldgegevens de vorm hierboven en tekent de site opnieuw.
// kaal: daarna door ddPakket, net als een foutpakket dat je opent (zonder optionele bronnen, met verzonnen namen)
function zetVorm({ pak, kaal }) {
  /* global data:writable, M, render, ddPakket, sum, TOTAL, DAY, HOUR */
  const g = /** @type {any} */ (globalThis);
  if (pak) { data = Object.assign(data, ddPakket(pak).data); render(); return g.vorm = M.companies.length; }
  let zaad = 7;
  const rnd = (a, b) => { zaad = (zaad * 16807) % 2147483647; return a + (b - a) * zaad / 2147483647; };
  const r2 = (x) => Math.round(x * 100) / 100, p2 = (n) => String(n).padStart(2, '0');
  const iso = (t) => { const d = new Date(t); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + 'T' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()); };
  const FONDS = ['Vanguard FTSE All-World (Acc)', 'iShares Core MSCI World (Acc)', 'Vanguard S&P 500 (Dist)', 'iShares Core MSCI EM IMI (Acc)', 'iShares Physical Gold', 'Invesco Bloomberg Commodity (Acc)', 'iShares Core Global Aggregate Bond (Dist)',
    'Vanguard EUR Government Bond (Dist)', 'Xtrackers MSCI World Quality (Acc)', 'SPDR MSCI ACWI (Acc)', 'Amundi Nasdaq-100 (Acc)', 'iShares Global Clean Energy (Dist)', 'iShares S&P 500 Information Technology (Acc)',
    'WisdomTree Physical Silver', 'VanEck Semiconductor UCITS ETF', 'iShares STOXX Europe 600 (Dist)', 'Vanguard FTSE Developed Europe (Dist)', 'iShares EUR Corp Bond (Dist)', 'Xtrackers EUR Overnight Rate Swap (Acc)', 'iShares MSCI World Small Cap (Acc)'];
  const oud = data.positions.map((p) => [p.ticker, p.name]);
  const namen = oud.concat(Array.from({ length: 36 - oud.length }, (x, i) => ['KL' + (i + 1), 'Kleine onderneming ' + (i + 1)])).concat(FONDS.map((n, i) => ['FND' + (i + 1), n]));
  // Vier grote posities, acht van enkele tientjes, en verder € 2 tot € 10 uit pies
  const S = namen.map(([tk, name], i) => { const fonds = i >= 36, k = fonds ? i - 36 : i - 20; return { tk, name, v: r2(k >= 0 && k < 2 ? rnd(300, 900) : k >= 2 && k < 6 ? rnd(20, 90) : rnd(2, 10)), koers: rnd(4, 400), f: rnd(0, 6) }; });
  // Werkdagen, met als laatste de laatste meetdag van de voorbeeldweergave
  const nu = new Date(data.positionsDate).getTime(), T0 = M.lastT || nu, dagen = [];
  for (const d = new Date(T0); dagen.length < 17; d.setDate(d.getDate() - 1)) if (d.getDay() % 6) dagen.unshift(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime());
  const waarde = (a, t) => r2(a.v * (1 + 0.03 * Math.sin(t / DAY / 4 + a.f)) / (1 + 0.03 * Math.sin(T0 / DAY / 4 + a.f)));
  const tot = (t) => r2(sum(S.map((a) => waarde(a, t))));
  const reeks = (tijden, maak) => tijden.flatMap((t) => S.map((a) => maak(iso(t), a.tk, (x) => waarde(a, x), t, a)).concat([maak(iso(t), TOTAL, tot, t, null)]));
  const ohlc = (stap) => (d, tk, w, t) => { const o = w(t), c = w(t + stap - 6e5), lo = Math.min(o, c), hi = Math.max(o, c); return [d, tk, o, c, lo, hi, r2((o + c) / 2)].concat(stap === DAY ? [r2(hi - lo), (hi - lo) / Math.max(0.01, o)] : []); };
  const uren = dagen.flatMap((d) => Array.from({ length: 14 }, (x, h) => d + (8 + h) * HOUR)).filter((t) => t + HOUR <= T0);
  const tien = dagen.slice(-2).flatMap((d) => Array.from({ length: 88 }, (x, i) => d + 8 * HOUR + i * 6e5)).filter((t) => t <= T0);
  if (tien[tien.length - 1] !== T0) tien.push(T0);
  // Orders: 40 aankopen binnen één minuut (een pie), dezelfde pie een week later, en losse orders
  const orders = [];
  const koop = (t, a, deel, soort) => { const q = a.v / a.koers * deel, net = r2(a.v * deel); orders.push([iso(t), a.tk, a.name, soort, +q.toFixed(6), r2(a.koers), 'EUR', 1, Math.max(0.01, net), soort === 'SELL' ? r2(net * 0.04) : 0, 0, 0, 'TRADE']); };
  S.slice(0, 40).forEach((a, i) => koop(dagen[2] + 10 * HOUR + i * 1400, a, 0.6, 'BUY'));
  S.slice(0, 40).forEach((a, i) => koop(dagen[9] + 10 * HOUR + i * 1400, a, 0.4, 'BUY'));
  S.slice(40).forEach((a, i) => koop(dagen[0] - (i % 5) * 7 * DAY + 11 * HOUR + i * 6e4, a, 0.5, 'BUY'));
  S.slice(36).forEach((a, i) => koop(dagen[5] + 12 * HOUR + i * 6e4, a, 0.5, i % 9 === 8 ? 'SELL' : 'BUY'));
  orders.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const posities = S.map((a) => { const r = rnd(-0.12, 0.15), cost = r2(a.v / (1 + r)); return { ticker: a.tk, name: a.name, value: a.v, unrealized: r2(a.v - cost), cost, resultPct: (a.v - cost) / cost, quantity: +(a.v / a.koers).toFixed(6) }; });
  // 15 weken, dus veel langer dan er metingen per dag zijn; elke week een storting
  const zat = new Date(T0); zat.setHours(9, 0, 0, 0); while (zat.getDay() !== 6) zat.setDate(zat.getDate() - 1);
  let vorige = null;
  const weken = Array.from({ length: 15 }, (x, i) => {
    const t = zat.getTime() - (14 - i) * 7 * DAY, inv = r2(tot(t) * (0.3 + 0.7 * (i + 1) / 15)), acc = r2(inv + 12.4), dep = r2(acc * 0.98), w = { date: iso(t), accountValue: acc, netDeposits: dep, cash: 12.4, costBasis: r2(inv * 0.99), investmentsValue: inv, unrealized: r2(inv * 0.01),
      totalResult: r2(acc - dep), totalResultPct: (acc - dep) / dep, weekChange: null, newDeposits: null, weekResult: null, weekResultPct: null, source: 'Trading 212' };
    if (vorige) { w.weekChange = r2(acc - vorige.accountValue); w.newDeposits = r2(dep - vorige.netDeposits); w.weekResult = r2(w.weekChange - w.newDeposits); w.weekResultPct = w.weekResult / vorige.accountValue; }
    return vorige = w;
  });
  const dag0 = dagen[dagen.length - 1], vandaag = (tk, name, w) => { const o = w(dag0 + 8 * HOUR), c = w(T0); return { ticker: tk, name, current: c, open: o, low: Math.min(o, c), high: Math.max(o, c), avg: r2((o + c) / 2), change: r2(c - o), changePct: (c - o) / o }; };
  const nieuw = {
    positions: posities, weeks: weken, positionsDate: iso(T0), today: [vandaag(TOTAL, 'Totaal beleggingen', tot)].concat(S.map((a) => vandaag(a.tk, a.name, (t) => waarde(a, t)))),
    cashNow: { cash: 14.2, at: iso(T0), dep: r2(weken[14].netDeposits), hist: [[dagen[0], 14.2]] },
    orders: Object.assign({}, data.orders, { rows: orders }), posExtra: {},
    intraday: Object.assign({}, data.intraday, { rows: reeks(tien, (d, tk, w, t, a) => [d, tk, w(t), a ? +(a.v / a.koers).toFixed(6) : null]) }),
    hours: Object.assign({}, data.hours, { rows: reeks(uren, ohlc(HOUR)) }),
    days: Object.assign({}, data.days, { rows: reeks(dagen.slice(0, -1).map((d) => d), ohlc(DAY)) }),
  };
  data = Object.assign(data, nieuw, { ext2: Object.assign({}, data.ext2, { deposits: weken.slice(1).map((w) => [new Date(w.date).getTime() - 15 * HOUR, w.newDeposits]) }) });
  if (kaal) data = Object.assign(data, ddPakket(data).data);
  render();
  return M.companies.length;
}

// Wachten tot een pagina af is: Analyse laadt zijn scripts pas bij openen en tekent in stukken
async function klaar(page, sel) {
  for (let vorig = -1, i = 0; i < 40; i++) {
    const n = await page.evaluate((s) => document.querySelectorAll(s + ' .tile, ' + s + ' .m-card').length, sel);
    if (n && n === vorig) return;
    vorig = n;
    await page.waitForTimeout(250);
  }
}

const { chromium } = playwright();
const { base, close } = await serveDocs();
const browser = await chromium.launch({ args: ['--no-sandbox'] });
let fouten = 0, bekeken = 0;
const fail = (msg) => { fouten++; console.log('  FOUT ' + msg); };
const RONDES = pakket ? [{ naam: 'pakket', pak: pakket.data }] : [{ naam: 'vorm' }, { naam: 'kaal', kaal: true }];

await Promise.all(RONDES.flatMap((ronde) => ['desktop', 'telefoon'].map(async (size) => {
  const naam = ronde.naam + '/' + size;
  const { page, ctx, errors } = await openSite(browser, base, { size, alles: true });
  try {
    const n = await page.evaluate(zetVorm, { pak: ronde.pak || null, kaal: !!ronde.kaal });
    if (!pakket && n !== 56) fail(naam + ': ' + n + ' posities in plaats van 56');
    await page.waitForTimeout(600);
    for (const p of PAGES) {
      const sel = await gotoPage(page, size, p);
      await klaar(page, sel);
      const lijst = await tegels(page, sel);
      bekeken += lijst.length;
      if (!lijst.length) fail(naam + ' ' + p.key + ': geen tegels');
      lijst.forEach((f) => { const m = STUK.map((re) => f.alles.match(re)).find(Boolean); if (m) fail(naam + ' ' + p.key + ' tegel "' + f.kop + '": ' + m[0] + ' in "…' + f.alles.slice(Math.max(0, m.index - 60), m.index + 40) + '…"'); });
      const ov = await overflow(page);
      if (ov) fail(naam + ' ' + p.key + ': ' + ov.over + 'px te breed (' + ov.wide.join(', ') + ')');
    }
    // Detailpagina's: het grootste en het kleinste aandeel, een fonds, en de overzichten
    const keys = await page.evaluate(() => { const l = M.companies.slice().sort((a, b) => b.value - a.value); return [l[0].tk, l[l.length - 1].tk, (l.find((c) => isFundC(c)) || l[1]).tk, '@account', '@risk', '@result', '@deposits']; });
    for (const k of keys) {
      const tekst = await page.evaluate(async (key) => { openDetail(key, null); await new Promise((ok) => setTimeout(ok, 700)); return $('detail').innerText.replace(/\s+/g, ' '); }, k);
      bekeken++;
      const m = STUK.map((re) => tekst.match(re)).find(Boolean);
      if (m || tekst.length < 80) fail(naam + ' detail ' + k + ': ' + (m ? m[0] + ' in "…' + tekst.slice(Math.max(0, m.index - 60), m.index + 40) + '…"' : 'blijft leeg'));
      await page.keyboard.press('Escape');
      await page.waitForTimeout(350);
    }
  } catch (e) { fail(naam + ': ' + String(e && e.message || e).split('\n')[0]); }
  realErrors(errors).slice(0, 8).forEach((e) => fail(naam + ' console: ' + e.text.slice(0, 400)));
  await ctx.close();
})));
await browser.close();
await close();
console.log(fouten ? fouten + ' fouten met deze vorm' : 'De site werkt met deze vorm: ' + bekeken + ' tegels en detailpagina\'s bekeken.');
process.exit(fouten ? 1 : 0);
