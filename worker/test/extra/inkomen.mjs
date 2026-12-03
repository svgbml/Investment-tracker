// Dividend: uitgebleven, verlaagd en de SEC-cijfers (worker/src/inkomen.js)
import { divExpected, divLowered, divMissing, dividendDag, dividendSec, dividendVeld, dpsGrowth, lastFour } from '../../src/inkomen.js';

const d = (ticker, date, perShare, qty = 10) => ({ ticker, date, perShare, qty, amount: perShare * qty });
const f = (start, end, val, accn = 'a', form = '10-K') => ({ start, end, val, accn, form });

export default async ({ test, assert, env, kv, setKv, req, jsonOf, reply, nep }) => {
  await test('dividend: aangekondigd bedrag blijft staan na de ex-dividenddag, en vervalt als je eerder verkocht', async () => {
    const ann = [{ ticker: 'PG', announced: true, estEur: 5, exDate: '2026-05-10', payDate: '2026-05-20', perShare: 1 }];
    const e1 = divExpected([], ann, '2026-05-01');
    assert.equal(e1.length, 1);
    assert.equal(divExpected(e1, [], '2026-05-02').length, 0, 'verkocht vóór de ex-dividenddag');
    assert.equal(divExpected(e1, [], '2026-05-12').length, 1, 'daarna telt hij');
    assert.equal(divExpected([], ann, '2026-05-10').length, 0, 'pas op de ex-dividenddag gekocht: geen recht op dividend');
  });
  await test('dividend: uitgebleven alleen als het echt te laat is', async () => {
    const exp = [{ tk: 'PG', ex: '2026-05-10', pay: '2026-05-20', eur: 5 }];
    assert.deepEqual(divMissing(exp, [], [], '2026-05-25'), [], 'vijf dagen later: nog wachten');
    assert.equal(divMissing(exp, [], [], '2026-06-05')[0].tk, 'PG');
    assert.deepEqual(divMissing(exp, [d('PG', '2026-05-22', 0.5)], ['PG'], '2026-06-05'), []);
    // Zonder aankondiging: elk kwartaal betaald, en de uitkering van april ontbreekt
    const q = ['2025-01-15', '2025-04-15', '2025-07-15', '2025-10-15', '2026-01-15'].map((x) => d('KO', x, 0.5));
    assert.equal(divMissing([], q, ['KO'], '2026-04-30').length, 0);
    assert.equal(divMissing([], q, ['KO'], '2026-05-25')[0].date, '2026-04-15');
    assert.equal(divMissing([], q, [], '2026-05-25').length, 0, 'niet meer in bezit');
    assert.equal(divMissing([], q.concat(d('KO', '2026-04-20', 0.5)), ['KO'], '2026-05-25').length, 0);
  });
  await test('dividend: verlaagd, maar niet bij een tussendividend of een splitsing', async () => {
    assert.equal(divLowered([d('A', '2026-01-01', 1), d('A', '2026-04-01', 1), d('A', '2026-07-01', 0.5)], '2026-07-02').length, 1);
    assert.equal(divLowered([d('A', '2025-06-01', 1), d('A', '2025-12-01', 2), d('A', '2026-06-01', 1)], '2026-06-02').length, 0, 'tussendividend');
    assert.equal(divLowered([d('A', '2026-01-01', 1, 10), d('A', '2026-04-01', 1, 10), d('A', '2026-07-01', 0.5, 20)], '2026-07-02').length, 0, 'splitsing');
  });
  await test('dividend: vier kwartalen uit cijfers die per jaar oplopen', async () => {
    const body = { units: { USD: [f('2025-01-01', '2025-12-31', 100), f('2025-01-01', '2025-06-30', 40, 'b', '10-Q'), f('2026-01-01', '2026-06-30', 60, 'c', '10-Q')] } };
    assert.deepEqual(lastFour(body), { end: '2026-06-30', v: 120 });
  });
  await test('dividend: een splitsing telt niet als verlaging', async () => {
    const y = (n) => [n + '-01-01', n + '-12-31'];
    // Jaarverslag 2024: 4 -> 4,4 (voor de splitsing 4 op 1); jaarverslag 2025: 1,1 -> 1,21
    const body = { units: { 'USD/shares': [f(...y(2023), 4, 'v24'), f(...y(2024), 4.4, 'v24'), f(...y(2024), 1.1, 'v25'), f(...y(2025), 1.21, 'v25')] } };
    assert.deepEqual(dpsGrowth(body), [[2024, 0.1], [2025, 0.1]]);
  });
  await test('dividend: SEC-cijfers in stukken, hervat waar hij bleef, en een weigering stopt meteen', async () => {
    const old = ['events', 'sec_cik', 'div_in'].map((k) => [k, kv(k)]);
    const e = Object.assign({}, env, { SEC_CONTACT: 'test@example.test' });
    const now = new Date(), y = now.getFullYear() - 1;
    setKv('events', { received: [d('AAPL', now.toISOString().slice(0, 10), 1)], dividends: [] });
    setKv('sec_cik', { AAPL: '320193' });
    setKv('div_in', '{}');
    let n = 0;
    const ok = () => { n++; return reply({ units: { USD: [f((y - 1) + '-01-01', (y - 1) + '-12-31', 100), f(y + '-01-01', y + '-12-31', 110)] } }); };
    nep([[/PaymentsOfDividendsCommonStock/, () => { n++; return reply('', 404); }], [/data\.sec\.gov/, ok]]);
    assert.equal((await dividendSec(e, 2)).left, 1);
    assert.equal(n, 2);
    const r = await dividendSec(e, 10);
    assert.equal(r.left, 0);
    assert.equal(n, 6, 'één reeks bestond niet onder de eerste naam');
    assert.equal(r.sec.AAPL.paid.v, 110);
    assert.equal((await dividendVeld(e)).divIn.sec.AAPL.dps[0][1], 0.1);
    assert.equal((await dividendSec(e, 10)).left, 0);
    assert.equal(n, 6, 'binnen 85 dagen niet opnieuw');
    setKv('div_in', '{}');
    nep([[/data\.sec\.gov/, () => { n++; return reply('', 403); }]]);
    assert.match((await dividendSec(e, 10)).error, /403/);
    assert.equal(n, 7);
    await dividendDag(e, now);
    assert.ok(Array.isArray(JSON.parse(kv('div_in')).missing));
    nep([]);
    assert.equal((await jsonOf(await req('/api/dividend', { method: 'POST' }))).left, 0, 'zonder contactadres niets te doen');
    old.forEach(([k, v]) => setKv(k, v == null ? '' : v));
  });
};
