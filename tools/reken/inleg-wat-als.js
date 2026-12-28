// Andere inleg per maand (docs/js/43-inkomen.js): vooruit, wat een doel vraagt, en terug met je eigen rendement
{
  const was = M.settings.prefs, zonder = Object.assign({}, was, { realProj: false });
  M.settings.prefs = zonder;
  try {
    const o = { start: 1000, now: 100, amt: 150, up: 0, wait: 0, years: 2, r: 0 };
    T('inleg: zonder rendement is het een optelsom', ikInPath(o).end, 1000 + 24 * 150, 1e-9);
    T('inleg: later ingaan, tot dan je huidige inleg', ikInPath(Object.assign({}, o, { wait: 6 })).end, 1000 + 6 * 100 + 18 * 150, 1e-9);
    T('inleg: 10% erbij na elk vol jaar', ikInPath(Object.assign({}, o, { up: 10 })).paid, 12 * 150 + 12 * 165, 1e-9);
    T('inleg: verhoging telt vanaf de ingangsdatum', ikInPath(Object.assign({}, o, { up: 10, wait: 6 })).paid, 6 * 100 + 12 * 150 + 6 * 165, 1e-9);
    T('inleg: zelfde pad als de vooruitblik', ikInPath(Object.assign({}, o, { r: 0.07 })).end, plxEnd(plxPath({ start: 1000, monthly: 150, r: 0.07, months: 24 })), 1e-9);
    const p = Object.assign({}, o, { r: 0.07, up: 3, wait: 4, years: 10 }), n = ikInNeed(p, 50000);
    T('inleg: met het nodige bedrag kom je op het doel uit', ikInPath(Object.assign({}, p, { amt: n })).end, 50000, 1e-6);
    T('inleg: doel wordt al gehaald', ikInNeed(p, 500), 0);
    T('inleg: gaat pas na de looptijd in, dan kan het niet', ikInNeed(Object.assign({}, p, { wait: 120 }), 1e6), null);
    M.settings.prefs = Object.assign({}, was, { realProj: true });
    const rn = ikInNeed(p, 50000);
    T('inleg: doel in euro’s van vandaag', ikInPath(Object.assign({}, p, { amt: rn })).end, 50000, 1e-6);
    OK('inleg: met inflatie is er meer nodig', rn > n);
    M.settings.prefs = zonder;
    // Terug: account +10% tussen 15 januari en 20 februari, +20% tot 15 maart, storting van 100 telt niet als rendement
    const d = (m, dag) => new Date(2026, m, dag).getTime();
    const W = [{ t: d(0, 15), accountValue: 1000 }, { t: d(1, 20), accountValue: 1200, newDeposits: 100 }];
    const R = ikInBack(50, W, 1440, d(2, 15));
    T('inleg terug: twee keer de eerste van de maand', [R.n, R.paid], [2, 100]);
    T('inleg terug: elk bedrag groeit met het rendement erna', R.now, 50 * 1.1 * 1.2 + 50 * 1.2, 1e-9);
    T('inleg terug: minder inleggen is hetzelfde met een min', ikInBack(-50, W, 1440, d(2, 15)).now, -R.now, 1e-9);
    T('inleg terug: zonder weekmetingen niets', ikInBack(50, [], 1440, d(2, 15)), null);
  } finally { M.settings.prefs = was; }
}
