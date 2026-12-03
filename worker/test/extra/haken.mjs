// De aanhaakpunten: een onbekend adres blijft 404, en elke haak is een functie
import { extraRoutes, naMeting, perDag, extraVelden } from '../../src/haken.js';
export default async ({ test, assert, req }) => {
  await test('aanhaakpunten: alleen functies, en een onbekend adres geeft 404', async () => {
    for (const f of [...Object.values(extraRoutes()), ...naMeting(), ...perDag(), ...extraVelden()]) assert.equal(typeof f, 'function');
    assert.equal((await req('/api/bestaat-niet')).status, 404);
  });
};
