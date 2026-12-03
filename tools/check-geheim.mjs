// Zoekt sleutels en persoonlijke gegevens in alles wat git bijhoudt. Deze repository is openbaar.
// Eigen woorden of bedragen die nooit mee mogen (één per regel) zet je in .git/info/geheim; dat bestand blijft op je computer.
//
// Draaien: node tools/check-geheim.mjs           alle bestanden
//          node tools/check-geheim.mjs --haak    ook vanzelf draaien vóór elke push (zet .git/hooks/pre-push neer)
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 64e6 }).trim();

if (process.argv.includes('--haak')) {
  const hook = git('rev-parse', '--path-format=absolute', '--git-path', 'hooks/pre-push');
  if (existsSync(hook)) { console.log('Er staat al een pre-push: ' + hook + '. Voeg daar zelf "node tools/check-geheim.mjs" aan toe.'); process.exit(1); }
  writeFileSync(hook, '#!/bin/sh\nexec node tools/check-geheim.mjs\n');
  chmodSync(hook, 0o755);
  console.log('Vóór elke push draait nu de controle op sleutels.');
  process.exit(0);
}

const REGELS = [
  ['Discord-webhook', /discord(?:app)?\.com\/api\/webhooks\/\d{15,}\/[\w-]{50,}/],
  ['Telegram-bot', /\b\d{8,10}:AA[\w-]{32,}\b/],
  ['Resend-sleutel', /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}\b/],
  ['GitHub-code', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{60,})\b/],
  ['privésleutel', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  // Een echte waarde achter een bekende sleutelnaam; testwaarden zoals 'k-1234567890' vallen hier buiten
  ['waarde bij een sleutelnaam', /\b(?:T212_KEY|T212_SECRET|WEB_TOKEN|[A-Z]+_KEY)\b['"]?\s*[:=]\s*['"](?=[^'"]*[a-z])(?=[^'"]*\d)(?!.*(?:test|voorbeeld|1234))[A-Za-z0-9_-]{20,}['"]/],
  ['e-mailadres', /\b[\w.+-]+@(?:gmail|outlook|hotmail|live|icloud|proton|protonmail|yahoo|ziggo|kpnmail)\.\w{2,3}\b/i],
];
const eigenPad = git('rev-parse', '--path-format=absolute', '--git-path', 'info/geheim');
const eigen = existsSync(eigenPad) ? readFileSync(eigenPad, 'utf8').split(/\r?\n/).map((x) => x.trim()).filter((x) => x.length > 2) : [];

let n = 0;
for (const f of git('ls-files', '-z').split('\0').filter(Boolean)) {
  if (!existsSync(join(root, f))) continue;
  const buf = readFileSync(join(root, f));
  if (buf.includes(0)) continue;   // afbeeldingen, lettertypen en pdf's
  buf.toString('utf8').split('\n').forEach((regel, i) => {
    const r = REGELS.find((x) => x[1].test(regel));
    const wat = r ? r[0] : eigen.some((x) => regel.includes(x)) ? 'iets uit .git/info/geheim' : null;
    if (wat) { n++; console.log('  FOUT ' + f + ':' + (i + 1) + ' bevat een ' + wat); }   // de waarde zelf niet tonen: dit komt in een openbaar logboek
  });
}
console.log(n ? n + ' keer iets geheims gevonden. Haal het weg en vervang de sleutel als hij al gepusht was.' : 'Geen sleutels of persoonlijke gegevens gevonden.');
process.exit(n ? 1 : 0);
