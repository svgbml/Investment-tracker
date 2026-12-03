// Site en Worker samen: een nagebootste Trading 212, de echte Worker met een database in het geheugen, en de echte
// site die daar in een browser zijn gegevens ophaalt. Vangt fouten die de losse tests missen: een veld dat de Worker
// anders noemt dan de site leest, een geweigerde kop, of een pagina die alleen met voorbeeldgegevens werkt.
// Draaien: node tools/test-geheel.mjs
import assert from 'node:assert/strict';
import { serveDocs, playwright, realErrors } from './lib-browser.mjs';
import { D1 } from '../worker/test/d1.mjs';
import Worker from '../worker/src/index.js';

const TOKEN = 'test-web-token-1234567890';
const T212 = {
  '/api/v0/equity/positions': [
    { instrument: { ticker: 'AAPL_US_EQ', name: 'Apple', currency: 'USD', isin: 'US0378331005' }, quantity: 2, currentPrice: 230, averagePricePaid: 200, createdAt: '2026-01-02T10:00:00Z', walletImpact: { currency: 'EUR', currentValue: 420, totalCost: 370, unrealizedProfitLoss: 50, fxImpact: 1 } },
    { instrument: { ticker: 'VUAGl_EQ', name: 'Vanguard S&P 500 UCITS ETF (Acc)', currency: 'GBX', isin: 'IE00BFMXXD54' }, quantity: 5, currentPrice: 9000, averagePricePaid: 8500, createdAt: '2026-01-02T10:00:00Z', walletImpact: { currency: 'EUR', currentValue: 500, totalCost: 470, unrealizedProfitLoss: 30, fxImpact: 0 } },
  ],
  '/api/v0/equity/account/summary': { currency: 'EUR', totalValue: 1000, cash: { availableToTrade: 80, inPies: 0, reservedForOrders: 0 } },
  '/api/v0/equity/history/transactions': { items: [{ type: 'DEPOSIT', amount: 900, dateTime: '2026-01-01T10:00:00Z', reference: 'a' }], nextPagePath: null },
  '/api/v0/equity/history/orders': { items: [], nextPagePath: null },
  '/api/v0/equity/history/dividends': { items: [], nextPagePath: null },
};
const echt = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = new URL(String(url instanceof Request ? url.url : url));
  if (u.hostname === '127.0.0.1') return echt(url, init);
  const b = u.hostname === 't212.test' && T212[u.pathname];
  return b ? Response.json(b) : Response.json({ error: 'uit' }, { status: 503 });   // alle andere bronnen vallen weg
};

const site = await serveDocs();
const env = { DB: new D1(), WEB_TOKEN: TOKEN, T212_KEY: 'k-1234567890', T212_SECRET: 's-1234567890', T212_BASE: 'https://t212.test', ALLOWED_ORIGIN: site.base };
const apiBase = 'https://worker.test';

const run = await Worker.fetch(new Request(apiBase + '/api/run', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN } }), env);
assert.equal(run.status, 200, await run.text());

const browser = await playwright().chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, locale: 'nl-NL', timezoneId: 'Europe/Amsterdam' });
const errors = [], log = [];
page.on('console', (m) => log.push(m.type() + ' ' + m.text().slice(0, 200)));
page.on('requestfailed', (r) => log.push('mislukt ' + r.url().slice(0, 120) + ' ' + (r.failure() || {}).errorText));
page.on('pageerror', (e) => errors.push({ type: 'pageerror', text: String(e && e.stack || e) }));
// Niets mag deze computer verlaten; het adres van de Worker komt uit config.js
await page.route((u) => u.hostname !== '127.0.0.1', (r) => r.abort());
// Verzoeken aan de Worker gaan rechtstreeks naar de echte code, zonder netwerk
await page.route(apiBase + '/**', async (r) => {
  const q = r.request(), body = q.postDataBuffer();
  const a = await Worker.fetch(new Request(q.url(), { method: q.method(), headers: await q.allHeaders(), body: body || undefined }), env);
  await r.fulfill({ status: a.status, headers: Object.fromEntries(a.headers), body: Buffer.from(await a.arrayBuffer()) });
});
await page.route('**/config.js*', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.TRACKER_CONFIG = ' + JSON.stringify({ apiUrl: apiBase + '/api/data', refreshMinutes: 5 }) }));
await page.addInitScript((t) => { localStorage.setItem('tracker.token', t); localStorage.setItem('tracker.tour', '1'); localStorage.setItem('tracker.live', '0'); }, TOKEN);
let fout = 0;
try {
  await page.goto(site.base + '/index.html');
  await page.waitForFunction(() => typeof M !== 'undefined' && M && M.companies && M.companies.length === 2, null, { timeout: 20000 });
  const got = await page.evaluate(() => ({ tks: M.companies.map((c) => c.tk).sort(), som: M.companies.reduce((s, c) => s + c.value, 0), account: M.accountNow }));
  assert.deepEqual(got.tks, ['AAPL', 'VUAG']);
  assert.equal(got.som, 920, 'waarde van de posities');
  assert.equal(got.account, 1000, 'accountwaarde met vrij saldo');
  for (const h of ['#bedrijven', '#nieuws', '#analyse', '#plannen', '#bedrijf/AAPL', '#overzicht']) {
    await page.evaluate((x) => { location.hash = x; }, h);
    await page.waitForTimeout(900);
    const bad = await page.evaluate(() => (/\b(NaN|undefined|\[object Object\])\b/.exec(document.body.innerText) || [])[0]);
    assert.ok(!bad, h + ' toont "' + bad + '"');
  }
  const errs = realErrors(errors);
  assert.equal(errs.length, 0, errs.map((e) => e.text).join('\n'));
  console.log('Site en Worker werken samen: meting, posities, accountwaarde en zes pagina\'s.');
} catch (e) { if (process.env.DEBUG) console.log(log.join(String.fromCharCode(10)), await page.evaluate(() => ({ t: document.body.innerText.slice(0, 600), m: typeof M !== 'undefined' && M && M.companies && M.companies.map((c) => [c.tk, c.value]) })).catch(String)); fout = 1; console.log('  FOUT ' + (e && e.stack || e)); }
await browser.close(); await site.close();
process.exit(fout);
