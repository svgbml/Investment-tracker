// Soorten fondsen (gelijk op de site en in de Worker) en een zelf ingelezen fondslijst
import { readFileSync } from 'node:fs';
import { soortGroep } from '../../src/fondsen.js';

export default async ({ test, assert, req, jsonOf, kv }) => {
  await test('soorten: de site en de Worker gebruiken dezelfde regels', () => {
    const regels = (p) => /SOORT_RE = [^\n]*\n([\s\S]*?)\n\]/.exec(readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r/g, ''))[1];
    assert.equal(regels('../../src/fondsen.js'), regels('../../../docs/js/05-portefeuille.js'));
    assert.equal(soortGroep('iShares USD Treasury Bond 1-3yr (Acc)'), 'Obligaties');
    assert.equal(soortGroep('WisdomTree Physical Gold'), 'Goud en edelmetaal');
    assert.equal(soortGroep('Vanguard S&P 500 (Acc)'), '@funds');
    assert.equal(soortGroep('Apple'), null);
    assert.equal(soortGroep('Apple', 'goud'), 'Goud en edelmetaal', 'de eigen keuze wint');
  });
  await test('fondslijst: bewaren, begrenzen en weghalen', async () => {
    const op = (body) => req('/api/fonds', { method: 'POST', body }).then(jsonOf);
    const rows = Array.from({ length: 1400 }, (_, i) => ['TK' + i, 'Bedrijf met een behoorlijk lange naam nummer ' + i, 'Information Technology', 0.07, 'US']);
    const r = await op({ tk: 'DGRA', naam: 'WisdomTree', rows });
    assert.equal(r.ok, true, JSON.stringify(r));
    const v = JSON.parse(kv('etf_EIG_DGRA'));
    assert.deepEqual([v.count, v.rows.length, v.eigen], [1400, 150, true]);
    assert.ok(kv('etf_EIG_DGRA').length < 15000, 'een lijst blijft klein: ' + kv('etf_EIG_DGRA').length);
    assert.equal((await jsonOf(await req('/api/data?part=extra'))).etf.EIG_DGRA.rows[0][4], 'US');
    assert.equal((await op({ tk: 'DGRA', rows: [['A', 'A', '', 90], ['B', 'B', '', 80]] })).ok, false, 'gewichten boven 110% zijn geen gewichten');
    assert.equal((await op({ tk: "x' OR 1", rows })).ok, false);
    assert.equal((await op({ tk: 'DGRA', weg: true })).ok, true);
    assert.equal((await jsonOf(await req('/api/data?part=extra'))).etf.EIG_DGRA, undefined);
  });
};
