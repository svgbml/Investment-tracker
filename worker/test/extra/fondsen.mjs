// Nieuw in je fonds: de eerste lijst is het ijkpunt, een latere lijst geeft wat erbij kwam, verdween en groeide
import { fondsVerschil } from '../../src/fondsen.js';
export default async ({ test, assert, req, jsonOf, kv, setKv }) => {
  await test('fondsen: verschil tussen twee lijsten, een andere ticker met dezelfde naam telt niet als nieuw', () => {
    const v = fondsVerschil([['A', 'Alfa', '', 5], ['B', 'Beta', '', 1], ['FB', 'Meta', '', 2]], [['A', 'Alfa', '', 5.1], ['C', 'Gamma', '', 3], ['META', 'Meta', '', 2]]);
    assert.deepEqual(v, { in: [['C', 'Gamma', 3]], uit: [['B', 'Beta', 1]], groei: [] });
    assert.deepEqual(fondsVerschil([['A', 'Alfa', '', 1]], [['A', 'Alfa', '', 1.25]]).groei, [['A', 'Alfa', 1, 1.25]]);
  });
  await test('fondsen: upload bewaart de lijst en zet het verschil in ext2.fondsNieuw', async () => {
    setKv('fonds_oud', {}); setKv('fonds_nieuw', {});
    const csv = (dag, rows) => ['Fund Holdings as of,"' + dag + '"', '', 'Ticker,Name,Sector,Asset Class,Weight (%)', ...rows, ''].join('\n');
    const op = (c) => req('/api/etf-upload', { method: 'POST', body: { key: 'SP500', csv: c } }).then(jsonOf);
    const r1 = await op(csv('20/Aug/2026', ['AAPL,APPLE INC,IT,Equity,7', 'OUD,OUD BV,IT,Equity,1']));
    assert.equal(r1.ok, true, JSON.stringify(r1));
    assert.equal(JSON.parse(kv('fonds_oud')).SP500.length, 1);
    assert.equal(JSON.parse(kv('etf_SP500')).alle, undefined, 'de volledige lijst gaat niet naar de site');
    await op(csv('20/Nov/2026', ['AAPL,APPLE INC,IT,Equity,7', 'NIEUW,NIEUW BV,IT,Equity,1']));
    const x = (await jsonOf(await req('/api/data?part=extra'))).ext2.fondsNieuw.SP500;
    assert.deepEqual([x.van, x.tot, x.in[0][0], x.uit[0][0]], ['20/Aug/2026', '20/Nov/2026', 'NIEUW', 'OUD']);
  });
};
