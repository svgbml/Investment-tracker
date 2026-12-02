// Maakt docs/bedrijven.json uit worker/src/bedrijven.js: de site zoekt in dezelfde lijst als de Worker
// wanneer ze zelf moet zoeken (voorbeeld zonder sleutel, geen of een oudere Worker).
// Draaien na een wijziging in worker/src/bedrijven.js: node tools/bedrijven.mjs
// tools/check-site.mjs controleert dat beide gelijk zijn.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EXTRA_COMPANIES } from '../worker/src/bedrijven.js';

export const bedrijvenJson = () => JSON.stringify(EXTRA_COMPANIES) + '\n';
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(fileURLToPath(new URL('../docs/bedrijven.json', import.meta.url)), bedrijvenJson());
  console.log('docs/bedrijven.json: ' + EXTRA_COMPANIES.length + ' bedrijven');
}
