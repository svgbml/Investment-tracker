// Soorten beleggingen, obligaties, fondslijsten en active share (js/05-portefeuille.js en js/52-soorten.js)
{
  const so = (name, tk) => soortVan({ tk: tk || 'X', name });
  Object.entries({
    'iShares EUR Govt Bond 20yr Target Duration (Acc)': 'obligaties', 'iShares US Mortgage Backed Securities (Acc)': 'obligaties', 'iShares USD Treasury Bond 1-3yr (Acc)': 'obligaties', 'iShares USD Treasury Bond 20+yr (Acc)': 'obligaties',
    'iShares JP Morgan USD EM Bond (Acc)': 'obligaties', 'iShares EUR High Yield Corp Bond (Acc)': 'obligaties', 'WisdomTree Floating Rate Treasury Bond': 'obligaties',
    'WisdomTree Physical Gold': 'goud', 'WisdomTree Enhanced Commodity': 'grondstoffen', 'Vanguard S&P 500 (Acc)': 'fonds', 'SPDR S&P 400 U.S. Mid Cap (Acc)': 'fonds',
    'WisdomTree US Quality Dividend Growth (Acc)': 'fonds', 'SPDR S&P U.S. High Yield Dividend Aristocrats (Dist)': 'fonds', 'VanEck Gold Miners (Acc)': 'fonds', 'Xtrackers II EUR Overnight Rate Swap (Acc)': 'geldmarkt',
    'WisdomTree, Inc.': 'aandeel', 'Barrick Gold': 'aandeel', 'Nasdaq, Inc.': 'aandeel',
  }).forEach(([n, s]) => T('soort: ' + n, so(n), s));
  const D = (n) => { const d = stDuur(n, 2026.9); return d == null ? d : Math.round(d * 10) / 10; };
  T('looptijd: 1-3yr', D('iShares USD Treasury Bond 1-3yr (Acc)'), 1.9);
  T('looptijd: 20+yr', D('iShares USD Treasury Bond 20+yr (Acc)'), 15.6);
  T('looptijd: 20yr Target Duration', D('iShares EUR Govt Bond 20yr Target Duration (Acc)'), 20);
  T('looptijd: variabele rente', D('WisdomTree Floating Rate Treasury Bond'), 0);
  T('looptijd: iBonds dat in 2028 afloopt', D('iShares iBonds Dec 2028 Term USD Corp'), 1.9);
  T('looptijd: niets in de naam geeft geen getal', D('iShares JP Morgan USD EM Bond (Acc)'), null);

  // Fondslijsten van verschillende aanbieders
  const lees = (t, kol) => { const X = stTabel(t); return Object.assign(stRijen(X, kol || X.kol), { X }); };
  const a = lees('Fund X\nFund Holdings as of,"01/Dec/2026"\n\nTicker,Name,Sector,Asset Class,Market Value,Weight (%),Location\nAAPL,APPLE INC,Information Technology,Equity,"1,000",7.5,United States\nASML,ASML HOLDING NV,Information Technology,Equity,900,"2.25",Netherlands\nUSD,USD CASH,Cash,Cash,10,0.4,United States');
  T('fondslijst: iShares-vorm', JSON.stringify(a.rows), JSON.stringify([['AAPL', 'APPLE INC', 'Information Technology', 7.5, 'US'], ['ASML', 'ASML HOLDING NV', 'Information Technology', 2.25, 'NL']]));
  T('fondslijst: cash overgeslagen', a.over, 1);
  const b = lees('Naam;Gewicht\nApple Inc;0,6\nOnbekend Bedrijf BV;0,4');
  T('fondslijst: zonder tickers, met breuken', JSON.stringify(b.rows.map((r) => [r[0], Math.round(r[3])])), JSON.stringify([['AAPL', 60], ['Onbekend Bedrijf BV', 40]]));
  const c = lees('NVDA US\tNVIDIA Corp\t6,20%\nMSFT US\tMicrosoft Corp\t5,10%');
  T('fondslijst: geplakt zonder kop', JSON.stringify(c.rows.map((r) => [r[0], r[3]])), JSON.stringify([['NVDA', 6.2], ['MSFT', 5.1]]));
  OK('fondslijst: verkeerde kolom wordt gemeld', /tellen op tot/.test(stFout(lees('Name,Weight,Price\nA BV,5,900\nB BV,4,800', { n: 0, t: -1, w: 2, s: -1, l: -1 }))));
  const B = { naam: new Map([['BOEING', 'BA']]), tk: new Map([['BA', 'BOEING']]) };
  T('fondslijst: BA in Londen is niet Boeing', stTicker('BA LN', 'BAE Systems PLC', B), 'BAE Systems PLC');
  T('fondslijst: BA in New York wel', stTicker('BA UN', 'Boeing Co', B), 'BA');

  // Active share: een eigen S&P 500-fonds is 0% anders, de helft goud is 50% anders
  const P = (tk, name, value) => ({ tk, name, value });
  T('active share: alleen een S&P 500-fonds', stActief([P('VUAG', 'Vanguard S&P 500 (Acc)', 100)]).share, 0, 1e-9);
  const g = stActief([P('VUAG', 'Vanguard S&P 500 (Acc)', 100), P('PHAU', 'WisdomTree Physical Gold', 100)]);
  T('active share: half goud', g.share, 0.5, 1e-9);
  const o = stActief([P('SPY4', 'SPDR S&P 400 U.S. Mid Cap (Acc)', 100)]);
  OK('active share: onbekende samenstelling geeft een ondergrens', o.share === 1 && o.laag === 0 && o.onbekend === 1);
  // Een eigen lijst gaat voor die van de index en telt mee in de stukjes van de wereldkaart
  data.etf.EIG_TST = { eigen: true, rows: [['ASML', 'ASML', 'Information Technology', 40, 'NL']] };
  const st = rfPieces([P('TST', 'iShares Test (Acc)', 50)]);
  T('eigen fondslijst: land uit de lijst', st[0].l + ' ' + st[0].v, 'NL 20');
  T('eigen fondslijst: stukjes tellen op tot de waarde', sum(st.map((x) => x.v)), 50, 1e-9);
  delete data.etf.EIG_TST;
}
