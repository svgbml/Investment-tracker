// Bedrijfscijfers uit de SEC: splitsing in het aantal aandelen, vierde kwartaal, schuld per boekjaar en bestuurswissels
import { balanceFrom, quarterGrowth, quartersFrom, secActs, sharesFrom, yearEnds } from '../../src/cijfers.js';

const fy = (y, val, filed, extra) => Object.assign({ start: y + '-01-01', end: y + '-12-31', val, fy: y, fp: 'FY', form: '10-K', filed, accn: filed }, extra);

export default async ({ test, assert, kv, setKv, req, reply, nep, calls, env }) => {
  const Y = new Date().getFullYear() - 1;
  const ends = [Y - 3, Y - 2, Y - 1, Y].map((y) => [y + '-12-31', y]);

  await test('aandelen per jaar: een splitsing telt niet als verwatering', () => {
    // 10:1 gesplitst vóór het laatste verslag; dat noemt alleen de laatste drie jaren opnieuw
    const c = { units: { shares: [fy(Y - 3, 100, 'a'), fy(Y - 2, 98, 'b'), fy(Y - 3, 100, 'b'), fy(Y - 2, 980, 'd'), fy(Y - 1, 970, 'd'), fy(Y, 960, 'd')] } };
    assert.deepEqual(sharesFrom(c, ends).rows, [[Y - 3, 1000], [Y - 2, 980], [Y - 1, 970], [Y, 960]]);
  });

  const rev = { units: { USD: [
    fy(Y - 1, 400, 'a', { frame: 'CY' + (Y - 1) }), fy(Y, 480, 'c', { frame: 'CY' + Y }),
    { start: Y - 1 + '-01-01', end: Y - 1 + '-09-30', val: 290, form: '10-Q', filed: 'a0' }, { start: Y + '-01-01', end: Y + '-09-30', val: 348, form: '10-Q', filed: 'b' },
    { start: Y + '-07-01', end: Y + '-09-30', val: 120, form: '10-Q', filed: 'b' }] } };
  await test('kwartalen: het vierde is het jaar min negen maanden, groei tegenover een jaar eerder', () => {
    const q = quartersFrom(rev);
    assert.deepEqual(q, [[Y - 1 + '-12-31', 110], [Y + '-09-30', 120], [Y + '-12-31', 132]]);
    assert.ok(Math.abs(quarterGrowth(q) - 0.2) < 1e-9);
    assert.equal(quarterGrowth([[Y - 1 + '-12-31', -5], [Y + '-12-31', 10]]), null, 'geen groei tegenover verlies');
  });
  await test('schuld: de stand op de dag waarop het boekjaar eindigt, ook bij een gebroken boekjaar', () => {
    const E = yearEnds({ units: { USD: [{ start: '2024-01-29', end: '2025-01-26', val: 1, frame: 'CY2024' }] } });
    assert.deepEqual(E, [['2025-01-26', 2024]]);
    assert.deepEqual(balanceFrom({ units: { USD: [{ end: '2025-01-26', val: 7, filed: 'a' }, { end: '2025-01-26', val: 8, filed: 'b' }, { end: '2025-04-27', val: 9, filed: 'b' }] } }, E).rows, [[2024, 8]]);
  });
  await test('deponeringen: alleen 8-K met een onderdeel over bestuur, overname of notering', () => {
    const f = { form: ['8-K', '8-K', '10-Q'], items: ['2.02,9.01', '5.02,9.01', ''], filingDate: ['2026-10-01', '2026-09-01', '2026-08-01'], accessionNumber: ['1-1', '1-2', '1-3'], primaryDocument: ['a', 'b', 'c'] };
    assert.deepEqual(secActs(f), [['2026-09-01', '5.02,9.01', '12/b']]);
  });

  await test('SEC-taak: kwartalen en extra reeksen, en de week erna alleen omzet en winst opnieuw', async () => {
    const e2 = Object.assign({}, env, { SEC_CONTACT: 'contact@example.com' });
    setKv('sec_cik', { ZZT: '77' }); setKv('filings', {}); setKv('src_health', {}); setKv('fin_ZZT', {});
    const shr = { units: { shares: [fy(Y - 1, 100, 'a'), fy(Y, 99, 'c')] } };
    const routes = [
      [/us-gaap\/(RevenueFromContract\w+|NetIncomeLoss|OperatingIncomeLoss|NetCashProvided\w+|PaymentsToAcquireProperty\w+)\.json/, () => reply(rev)],
      [/WeightedAverageNumberOfDiluted/, () => reply(shr)],
      [/us-gaap\/LongTermDebt\.json/, () => reply({ units: { USD: [{ end: Y + '-12-31', val: 50, filed: 'c' }] } })],
      [/data\.sec\.gov/, () => reply({}, 404)],
    ];
    const run = async () => { setKv('mkt_queue', ['sec:ZZT']); nep(routes); await req('/api/market', { method: 'POST', env: e2 }); return [JSON.parse(kv('fin_ZZT')), calls().filter((x) => /companyconcept/.test(x.url)).length]; };
    const [a, n1] = await run();
    assert.deepEqual(a.series.shr.rows, [[Y - 1, 100], [Y, 99]]);
    assert.deepEqual(a.series.debt.rows, [[Y, 50]]);
    assert.equal(a.q.rev.length, 3);
    assert.ok(n1 <= 11, 'hooguit elf verzoeken, was ' + n1);
    const [b, n2] = await run();
    assert.equal(n2, 2, 'de tweede keer alleen omzet en winst');
    assert.deepEqual(b.series.debt, a.series.debt);
    for (const k of ['fin_ZZT', 'sec_cik', 'filings']) setKv(k, {});
  });
};
