// Politici en insiders achteraf, nieuws bundelen, vragen voor de cijfers en een zin per positie (js/53-volgen.js, js/21-nieuwsplus.js)
const vgP = [['2026-08-03', 100], ['2026-08-04', 102], ['2026-09-04', 110], ['2026-10-02', 121], ['2026-11-02', 130]].map(([d, v]) => ({ t: ymd(d), v }));
const vgR2 = (x) => (x == null ? null : Math.round(x * 1000) / 10);
T('politici: koers tot de melding en daarna', Object.values(vgLag(vgP, '2026-08-03', '2026-09-04')).map(vgR2), [10, 18.2]);
T('politici: melding in het weekend telt vanaf vrijdag', vgR2(vgLag(vgP, '2026-08-03', '2026-09-06').voor), 10);
T('politici: geen koers in de buurt van de transactie', vgLag(vgP, '2026-08-25', '2026-09-04').voor, null);
T('politici: geen koersen', vgLag([], '2026-08-03', '2026-09-04'), { voor: null, na: null });
T('politici: melding van vandaag heeft nog geen vervolg', vgLag(vgP, '2026-08-03', '2026-11-02').na, null);
const vgTx = (tk, type) => ({ tk, type, date: '2026-08-03' });
const vgS = vgLagSom([{ date: '2026-09-04', tx: [vgTx('A', 'P'), vgTx('A', 'P'), vgTx('B', 'S'), vgTx('C', 'P'), vgTx('D', 'E')] }], (s) => (s === 'C' ? [] : vgP));
T('politici: dubbele regel, ruil en ontbrekende koers', [vgS.koop.length, vgS.verkoop.length, vgS.mist], [1, 1, 1]);
const vgI = vgInsider([{ code: 'P', date: '2026-08-04' }, { code: 'P', date: '2026-08-04' }, { code: 'S', date: '2026-08-04' }, { code: 'P', date: '2026-10-03' }], vgP, ymd('2026-11-03'));
T('insiders: één moment per dag, na een en drie maanden', vgI.map((x) => [vgR2(x.m1), vgR2(x.m3)]), [[null, 27.5], [7.4, null]]);

// Bundelen: steeds twee koppen, en of ze bij elkaar horen
const vgB = (a, b, tk, uur) => newsClusters([a, b].map((h, i) => ({ headline: h, source: 'B' + i, url: '#' + i, tk: tk === undefined ? 'AAPL' : tk, t: 1e12 - i * (uur || 2) * HOUR }))).length === 1;
[['Apple to cut 14,000 jobs in services unit', 'Apple cuts 14,000 jobs in its services business'],
  ['FDA approves Apple watch sensor for blood pressure', 'Apple wins FDA approval for blood pressure sensor'],
  ['Apple beats earnings expectations in fourth quarter', 'Apple earnings beat expectations for the quarter'],
  ['Apple koopt chipontwerper voor 2 miljard', 'Overname: Apple koopt een chipontwerper'],
].forEach(([a, b]) => OK('bundelen: zelfde verhaal, ' + a, vgB(a, b)));
[['Morgan Stanley raises Apple price target to $250', 'Goldman Sachs raises Apple price target to $240'],
  ['Morgan Stanley raises Apple price target to $250', 'Morgan Stanley raises Apple price target to $270'],
  ['Apple stock falls', 'Apple stock falls after China bans iPhones in government offices'],
  ['Apple shares rise on China export approval', 'Apple shares fall on China export ban'],
  ['Apple earnings preview: what to expect this quarter', 'Apple beats earnings expectations and raises dividend'],
  ['Apple to cut 14,000 jobs', 'Apple to cut 30,000 jobs'],
  ['Apple opens new store in Amsterdam', 'Apple opens new factory in India'],
  ['Why Apple is a buy right now', 'Why Apple is a sell right now'],
  ['Apple sued over App Store fees in Europe', 'Apple sued over battery life of older phones'],
].forEach(([a, b]) => OK('bundelen: ander verhaal, ' + a, !vgB(a, b)));
OK('bundelen: twee dagen later is een nieuw bericht', !vgB('Apple wins FDA approval for sensor', 'FDA approval for Apple sensor', 'AAPL', 49));
const vgN = (tk, url) => ({ headline: 'Chipmakers build factory together', source: 'X', url, tk, t: 1e12 });
T('bundelen: hetzelfde artikel bij twee aandelen', newsClusters([vgN('AAPL', 'https://x.nl/1'), vgN('MSFT', 'https://x.nl/1')]).map((c) => c.tks), [['AAPL', 'MSFT']]);
T('bundelen: zelfde kop, andere link en ander aandeel blijft apart', newsClusters([vgN('AAPL', 'https://x.nl/1'), vgN('MSFT', 'https://x.nl/2')]).length, 2);

// Jouw geld eerst
const vgOud = vgNieuws.orde, vgTop = M.companies.filter((c) => !isFundC(c)).sort((a, b) => vgGeld(b.tk).tot - vgGeld(a.tk).tot);
const vgC = (tk, t) => ({ lead: { tk, t }, tks: tk ? [tk] : [] });
vgNieuws.orde = 'geld';
T('nieuws: meeste geld eerst, markt achteraan', vgNieuwsOrde([vgC(null, 9), vgC(vgTop[3].tk, 8), vgC(vgTop[0].tk, 1), vgC(vgTop[0].tk, 2)]).map((c) => [c.lead.tk, c.lead.t]), [[vgTop[0].tk, 2], [vgTop[0].tk, 1], [vgTop[3].tk, 8], [null, 9]]);
vgNieuws.orde = vgOud;

// Vragen voor de cijfers
const vgQ = { d: '2026-11-01', v: '2026-11-19' };
T('vragen: cijfers van vóór de vragen tellen niet', vgCijferDag(vgQ, ['2026-08-20'], '2026-11-19', '2026-11-10'), null);
T('vragen: de eerste cijfers erna', vgCijferDag(vgQ, ['2027-02-18', '2026-11-20', '2026-08-20'], null, '2027-03-01'), '2026-11-20');
T('vragen: op de dag zelf nog niet', vgCijferDag(vgQ, ['2026-11-20'], null, '2026-11-20'), null);
T('vragen: zonder bron telt de verwachte dag', vgCijferDag(vgQ, [], '2027-02-18', '2026-11-25'), '2026-11-19');
T('vragen: verschoven cijfers, dus nog wachten', vgCijferDag(vgQ, [], '2026-12-02', '2026-11-25'), null);
T('vragen: per bedrijf drie oude rondes en de open ronde', vgOpruimen({ A: [1, 2, 3, 4, 5].map((i) => ({ d: '', r: '2026-0' + i + '-01' })).concat({ d: 'x' }), B: [] }), { A: [{ d: '', r: '2026-03-01' }, { d: '', r: '2026-04-01' }, { d: '', r: '2026-05-01' }, { d: 'x' }] });

// Waarom heb ik dit: posities die vooral in een pie zitten
const vgCo = [['A', 10], ['B', 10], ['C', 10], ['D', 100]].map(([tk, value]) => ({ tk, value, qty: 10 }));
T('zinnen: posities per pie, een groot los deel blijft los', vgPies(vgCo, [{ name: 'X', instruments: [{ tk: 'A', value: 10 }, { tk: 'Bl', value: 9 }, { tk: 'D', value: 5 }] }], [{ name: 'Y', slices: [{ s: 'C', q: 9 }, { s: 'A', q: 2 }] }], (c) => (c.tk === 'B' ? 'Bl' : '')),
  [{ naam: 'X', tks: ['A', 'B'] }, { naam: 'Y', tks: ['C'] }]);
