// Delen en exporteren: het foutpakket mag niets echts bevatten, en de exportformaten met bekende antwoorden
{
  // Herkenbare getallen en namen; geen enkele mag in het pakket terugkomen
  const dagen = [];
  for (let i = 0; i < 90; i++) dagen.push(new Date(Date.now() - (90 - i) * 864e5).toISOString().slice(0, 10) + 'T00:00:00');
  const ruw = {
    positions: [{ ticker: 'GEHEIM', name: 'Geheim BV', value: 4321.57, unrealized: -7777.13, cost: 5098.7, quantity: 17.531, price: 2460.51, resultPct: -0.1524 }],
    weeks: [{ date: dagen[5], accountValue: 5678.91, netDeposits: 5123.47, cash: 1357.93, costBasis: null }], cashNow: { cash: 1357.93 }, today: [],
    orders: { rows: [[dagen[40].replace('00:00:00', '11:22:33'), 'GEHEIM', 'Geheim BV', 'BUY', 17.531, 2460.51, 'USD', 1.1234, 4321.57, null, 0.37, 0, 'TRADE']] },
    days: { rows: dagen.slice(40).map((d) => [d, 'GEHEIM', 4321.57, 4321.57, 4320.11, 4330.19, 4325.43, 10.08, 0.002]).concat(dagen.map((d) => [d, 'TOTAAL', 9999.17, 9999.17, 0, 9999.17, 9999.17, null, 0])) },
    events: { received: [{ ticker: 'GEHEIM', date: dagen[50].slice(0, 10), amount: 13.57 }] },
    settings: { notes: { 'GEHEIM|1': 'mijn notitie' } }, research: { GEHEIM: 1 }, posExtra: { GEHEIM: { avg: 2000.01 } },
  };
  const p = ddPakket(ruw), js = JSON.stringify(p);
  ['GEHEIM', 'Geheim', 'notitie', '4321.57', '7777.13', '5098.7', '17.531', '2460.51', '5678.91', '5123.47', '1357.93', '9999.17', '2000.01', '1.1234', '11:22:33']
    .forEach((x) => OK('foutpakket bevat niet: ' + x, !js.includes(x)));
  OK('foutpakket: de aankoopdag is niet te zien aan de eerste meting', !p.data.days.rows.some((r) => r[1] !== 'TOTAAL' && r[0] <= dagen[41]));
  T('foutpakket: leeg blijft leeg, nul blijft nul, min blijft min', [p.data.weeks[0].costBasis, p.data.orders.rows[0][11], p.data.positions[0].unrealized < 0].join(), ',0,true');
  const kwaad = ddPakket({ positions: [{ ticker: '<img src=x>', name: '<b>', value: '<script>' }], orders: { rows: [['<i>', '<img src=x>', '', '<u>', '<s>', 1, '<q>']] }, days: { rows: [['<a>', 'TOTAAL', 1]] } });
  OK('foutpakket openen: geen tekst uit het bestand', !JSON.stringify(kwaad).includes('<'));

  const koop = { t: new Date(2026, 0, 5, 12).getTime(), tk: 'AAPL', name: 'Apple', side: 'BUY', qty: 2, price: 220, cur: 'USD', net: 401, feeFx: 1, feeOther: 0 };
  OK('Portfolio Performance: regel', ddPortfolioPerf([koop], { AAPL: { isin: 'US0378331005' } }).includes('2026-01-05,Buy,2,401,EUR,1,US0378331005,AAPL,Apple'));
  const g = ddGhostfolio([koop, Object.assign({}, koop, { tk: 'ASML', cur: 'EUR' }), Object.assign({}, koop, { tk: 'X', cur: 'EUR' })], { ASML: { t212: 'ASMLa_EQ' } });
  // 1 euro kosten bij 400 euro = 440 dollar is 1,10 dollar
  T('Ghostfolio: kosten in de munt van het aandeel', g.json.activities[0].fee, 1.1, 1e-9);
  T('Ghostfolio: symbolen, en wat niet zeker is valt af', g.json.activities.map((a) => a.symbol).join() + '|' + g.mist.join(), 'AAPL,ASML.AS|X');
  OK('Markdown: een notitie staat bij zijn bedrijf', ddMarkdown().some(([n, t]) => n.endsWith('/MSFT.md') && /Cloud/.test(t)));

  const c = parseAccountCsv('Product;Symbool/ISIN;Aantal;Slotkoers;Waarde in EUR\nASML;NL0010273215;2;600,50;1.201,00\nCASH EUR;;;;35,20\nleeg;;;;');
  T('CSV van een broker: herkend, saldo en overgeslagen', [c.holdings[0].value, c.cash, c.over.length, c.cols.filter((x) => !x.kolom).map((x) => x.k).join()].join('|'), '1201|35.2|1|Inleg');
}
