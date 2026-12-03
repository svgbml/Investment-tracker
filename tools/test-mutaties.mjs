// Vinden de tests een rekenfout? Dit script zet steeds één kleine fout in het rekenwerk (een plus wordt een min) en
// draait tools/test-reken.mjs. Slaagt die toch, dan mist er een test. Duurt een paar minuten, dus niet bij elke push.
// Draaien: node tools/test-mutaties.mjs            alle functies hieronder
//          node tools/test-mutaties.mjs xirrOf     één functie
import { cpSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FUNCTIES = ['xirrOf', 'twrSeries', 'lotsModel', 'mcSimulate', 'histCompute', 'histWeight', 'cashModel'];
const RUILEN = [[' + ', ' - '], [' - ', ' + '], [' * ', ' / '], [' / ', ' * '], [' < ', ' >= '], [' > ', ' <= '], [' && ', ' || ']];
const PER_FUNCTIE = 3;

const root = fileURLToPath(new URL('..', import.meta.url));
const kopie = '_mutatie', js = root + kopie + '/js/';
rmSync(root + kopie, { recursive: true, force: true });
cpSync(root + 'docs', root + kopie, { recursive: true });
const draai = () => spawnSync(process.execPath, ['tools/test-reken.mjs'], { cwd: root, env: { ...process.env, SITE: kopie }, encoding: 'utf8' }).status;

let gemist = 0, totaal = 0;
try {
  if (draai() !== 0) throw new Error('de tests falen al zonder fout erin; los dat eerst op');
  const kies = process.argv.slice(2);
  for (const naam of kies.length ? kies : FUNCTIES) {
    const file = readdirSync(js).find((f) => f.endsWith('.js') && new RegExp('^(?:async )?function ' + naam + '\\(', 'm').test(readFileSync(js + f, 'utf8')));
    if (!file) { console.log('  over ' + naam + ': functie niet gevonden'); continue; }
    const src = readFileSync(js + file, 'utf8');
    const van = src.search(new RegExp('^(?:async )?function ' + naam + '\\(', 'm'));
    const tot = src.slice(van).search(/\r?\n}/) + van;
    const regels = src.slice(van, tot);
    // Plekken verspreid over de functie, niet in commentaar
    const plekken = [];
    for (const [a, b] of RUILEN) for (let i = regels.indexOf(a); i >= 0; i = regels.indexOf(a, i + 1)) {
      if (!regels.slice(regels.lastIndexOf('\n', i), i).includes('//')) plekken.push([i, a, b]);
    }
    plekken.sort((x, y) => x[0] - y[0]);
    const stap = Math.max(1, Math.floor(plekken.length / PER_FUNCTIE));
    for (const [i, a, b] of plekken.filter((_, k) => k % stap === 0).slice(0, PER_FUNCTIE)) {
      writeFileSync(js + file, src.slice(0, van + i) + b + src.slice(van + i + a.length));
      totaal++;
      const gevonden = draai() !== 0;
      if (!gevonden) gemist++;
      const regel = src.slice(0, van + i).split('\n').length;
      console.log((gevonden ? '  ok   ' : '  MIST ') + naam + ' (' + file + ':' + regel + ')' + a + '→' + b);
    }
    writeFileSync(js + file, src);
  }
} finally { rmSync(root + kopie, { recursive: true, force: true }); }
console.log(totaal - gemist + ' van ' + totaal + ' ingebouwde fouten gevonden.');
