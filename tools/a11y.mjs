// Toegankelijkheidscontrole met axe-core op de voorbeeldweergave: elke pagina, licht en donker,
// gewoon en kleurenblindvriendelijk, op bureaublad- en telefoonformaat. Voorlopig niet blokkerend (zie .github/workflows/kwaliteit.yml):
// het geeft een lijst met bevindingen zodat ze stap voor stap opgelost kunnen worden.
//
// Draaien:  npm i --no-save axe-core && node tools/a11y.mjs
//           node tools/a11y.mjs --strict       stop met 1 bij ernstige bevindingen
//           node tools/a11y.mjs --json bestand schrijf de bevindingen weg
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { serveDocs, playwright, PAGES, openSite, gotoPage, VAST_MOMENT } from './lib-browser.mjs';

// Wachten tot er 300 ms niets meer op de pagina verandert (hoogstens 5 s). Op een drukke machine tekent Analyse nog door
// na gotoPage, en de site loopt pas een beeld later na wat met Tab bereikbaar moet zijn (a11yPass).
const uitgetekend = (page) => page.evaluate(() => new Promise((klaar) => {
  let t = 0;
  const stop = () => { mo.disconnect(); clearTimeout(t); klaar(true); };
  const opnieuw = () => { clearTimeout(t); t = setTimeout(stop, 300); };
  const mo = new MutationObserver(opnieuw);
  mo.observe(document.body, { childList: true, subtree: true });
  setTimeout(stop, 5000);
  opnieuw();
}));

const require = createRequire(import.meta.url);
let axePath = null;
try { axePath = require.resolve('axe-core/axe.min.js'); } catch (e) {
  console.error('axe-core ontbreekt. Installeer het eenmalig: npm i --no-save axe-core');
  process.exit(2);
}
const strict = process.argv.includes('--strict');
const jsonAt = process.argv.indexOf('--json');

const { chromium } = playwright();
const { base, close } = await serveDocs();
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const all = [];

// Elk thema ook in de kleurenblindvriendelijke weergave, die eigen kleuren heeft. Vier groepen (formaat en thema) lopen tegelijk.
await Promise.all(['desktop', 'telefoon'].flatMap((size) => ['light', 'dark'].map(async (theme) => {
  for (const cb of [false, true]) {
    const weergave = theme + (cb ? '-cb' : '');
    // Vaste klok: anders verschuiven de voorbeeldgegevens en verschilt de uitslag per keer
    const { page, ctx } = await openSite(browser, base, { size, theme, cb, bypassCSP: true, fixedTime: VAST_MOMENT });
    // Secties buiten beeld krijgen met content-visibility een geschatte hoogte. axe ziet ze dan over elkaar liggen en
    // meet contrast tegen de achtergrond van een andere sectie: voor de meting alles echt opmaken.
    await page.addStyleTag({ content: '* { content-visibility: visible !important; }' });
    await page.waitForTimeout(300);
    await page.addScriptTag({ path: axePath });
    for (const p of PAGES) {
      const sel = await gotoPage(page, size, p);
      await uitgetekend(page);
      const res = await page.evaluate(async (s) => {
        // Alleen de zichtbare pagina; de verborgen weergaven zijn niet te gebruiken en tellen niet mee
        const r = await window.axe.run(s, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
        return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, n: v.nodes.length, waar: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
      }, sel);
      res.forEach((v) => all.push(Object.assign({ size, theme: weergave, pagina: p.key }, v)));
    }
    await ctx.close();
  }
})));
await browser.close();
await close();

// Dezelfde bevinding op meerdere pagina's één keer tonen
const per = new Map();
all.forEach((v) => {
  const o = per.get(v.id) || { id: v.id, impact: v.impact, help: v.help, n: 0, waar: new Set(), pagina: new Set() };
  o.n += v.n; v.waar.forEach((w) => o.waar.add(w)); o.pagina.add(v.pagina + '/' + v.size + '/' + v.theme);
  per.set(v.id, o);
});
const RANK = { critical: 0, serious: 1, moderate: 2, minor: 3 };
const list = [...per.values()].sort((a, b) => (RANK[a.impact] || 9) - (RANK[b.impact] || 9));
if (jsonAt > 0 && process.argv[jsonAt + 1]) writeFileSync(process.argv[jsonAt + 1], JSON.stringify(list.map((o) => ({ ...o, waar: [...o.waar], pagina: [...o.pagina] })), null, 2) + '\n');

console.log('Toegankelijkheid (axe-core, WCAG 2.1 A en AA) op ' + PAGES.length + ' pagina\'s, 2 formaten, 2 thema\'s, elk ook kleurenblindvriendelijk:');
if (!list.length) console.log('Geen bevindingen.');
list.forEach((o) => {
  console.log('  ' + String(o.impact || 'onbekend').padEnd(8) + ' ' + o.id + ': ' + o.help + ' (' + o.n + 'x, bijv. ' + [...o.waar].slice(0, 2).join(' | ') + ')');
  console.log('           pagina\'s: ' + [...o.pagina].join(', '));
  if (process.env.GITHUB_ACTIONS) console.log('::warning::axe ' + o.id + ' (' + o.impact + '): ' + o.help + ' — ' + o.n + ' plekken');
});
const ernstig = list.filter((o) => o.impact === 'critical' || o.impact === 'serious').length;
console.log(list.length + ' soort(en) bevindingen, waarvan ' + ernstig + ' ernstig.');
process.exit(strict && ernstig ? 1 : 0);
