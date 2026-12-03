// Gegevens voor de terugblikken: koersen van verkochte aandelen en sectorfondsen, inflatiedata en de volglijstdatum
import { terugblikDag, terugblikVeld, weekly } from '../../src/terugblik.js';
export default async ({ test, assert, env, kv, setKv, reply, nep, calls }) => {
  await test('terugblik: weekkoersen houden de laatste dag van elke week', () => {
    assert.deepEqual(weekly([['2026-11-26', 1], ['2026-11-27', 2], ['2026-11-30', 3], ['2026-12-02', 4]]), [['2026-11-27', 2], ['2026-12-02', 4]]);
  });
  await test('terugblik: hooguit een paar koersverzoeken per dag, en de rest schuift door', async () => {
    const was = { o: kv('terugblik'), s: kv('settings'), v: kv('orders_ver'), c: kv('orders_cache'), sc: kv('orders_schema') };
    setKv('settings', { watchlist: ['ASML'] });
    setKv('orders_schema', '1'); setKv('orders_ver', 'tb');
    const ord = (tk, cur) => ['2026-11-01T10:00:00', tk, tk, 'SELL', 1, 10, cur, 1, 10, 0, 0, 0, 'TRADE'];
    setKv('orders_cache', { ver: 'tb', rows: [ord('ZZTA', 'USD'), ord('ZZEU', 'EUR')] });
    setKv('terugblik', { since: { ASML: '2026-10-01', WEG: '2026-10-01' } });
    nep([[/twelvedata/, () => reply({ values: [{ datetime: '2026-12-01', close: '12.5' }, { datetime: '2026-11-30', close: '12' }] })],
      [/release\/dates/, () => reply({ release_dates: [{ date: '2026-11-13' }, { date: '2026-10-14' }] })]]);
    const e = Object.assign({}, env, { TWELVEDATA_KEY: 'x', FRED_KEY: 'y' });
    await terugblikDag(e, new Date('2026-12-02T05:17:00Z'));
    const n = calls().length, t = (await terugblikVeld(e)).terug;
    assert.ok(n <= 5, n + ' verzoeken');
    assert.deepEqual(t.px, { ZZTA: { d: '2026-12-01', v: 12.5 } });   // geen euronotering: die ticker kan een ander bedrijf zijn
    assert.equal(Object.keys(t.sec).length, 3);
    assert.deepEqual(t.since, { ASML: '2026-10-01' });
    assert.deepEqual(t.cpi, ['2026-10-14', '2026-11-13']);
    await terugblikDag(e, new Date('2026-12-03T05:17:00Z'));
    assert.equal(Object.keys((await terugblikVeld(e)).terug.sec).length, 7);
    const back = (k, v) => setKv(k, v == null ? '' : v);
    back('terugblik', was.o); back('settings', was.s); back('orders_ver', was.v); back('orders_cache', was.c); back('orders_schema', was.sc);
  });
  await test('terugblik: zonder sleutels geen verzoeken en geen fout', async () => {
    nep([]);
    await terugblikDag(env, new Date('2026-12-02T05:17:00Z'));
    assert.equal(calls().length, 0);
  });
};
