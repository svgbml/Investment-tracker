// Terugblikken per positie en per dag (js/41-terugblik2.js)
const tcD0 = new Date(2026, 2, 2).getTime(), tcT = [0, 1, 2, 3, 4, 5, 6].map((n) => new Date(2026, 2, 2 + n).getTime());
const tcU = tcUnder(tcT, [90, 90, 110, 90, null, 90, 90], [100, 100, 100, 100, 100, 100, 100]);
T('onder water: een ontbrekende dag breekt de periode niet', [tcU.best.d, tcU.cur.d], [4, 4]);
T('onder water: weer boven water, dan loopt er niets meer', tcUnder(tcT.slice(0, 3), [90, 90, 110], [100, 100, 100]).cur, null);
// Gemiddelde kostprijs: 2 stuks voor 100, 1 eruit voor 80, dan is er 50 over; orderdag zelf telt niet
T('kostprijs: verkoop haalt naar verhouding weg', tcCost(tcT.slice(0, 4), [{ t: tcD0 + 1e6, side: 'BUY', qty: 2, net: 100 }, { t: tcT[2] + 1e6, side: 'SELL', qty: 1, net: 80 }]), [null, 100, null, 50]);
T('kleine posities: alleen onder de grens', tcSmall([{ v: 5, res: 2 }, { v: 4, res: -1 }, { v: 991, res: 50 }], 1000, 0.01), { n: 2, w: 0.009, res: 1 });
// De dollar wordt 10% duurder (1,10 naar 1,00 dollar per euro): 100 euro wordt 110, los van de koers
const tcF = tcFxMonths({ t: tcT.slice(0, 2), tk: ['A', 'B'], v: { A: [100, 250], B: [100, 100] } }, (tk) => (tk === 'A' ? 'USD' : 'EUR'), { USD: [1.1, 1] });
T('valuta-effect: waarde van gisteren maal de wisselkoers', tcF[0].by.USD, 10, 1e-9);
T('rendement na box 3: stappen tellen op', tcNet(80, 5, 0.03, 10, 1000).map((r) => r.v), [85, -5, 80, -30, -10, 40]);
T('rendement na box 3: zonder inflatiecijfers geen stap', tcNet(80, 5, null, 10, 1000)[3].v, null);
// Cijfers op zaterdag horen bij de maandag erna; twee data naast elkaar tellen een dag niet dubbel
const tcP5 = [1, 2, 4, 8].map((e, i) => ({ t: tcT[i], e }));
T('cijferdagen: dag zelf en de dag erna, nooit dubbel', tcEarn(tcP5, [tcT[0], tcT[1]]).map((x) => x.e), [3, 4]);
T('cijferdagen: in het weekend telt de volgende handelsdag', tcEarn(tcP5, [tcT[0] - 2 * DAY])[0].e, 3);
// Verkoop voor 100; daarna A voor 60 (nu 120 waard) en B voor 80 waarvan 40 uit de verkoop (nu de helft)
const tcS = tcProceeds([{ t: 0, tk: 'X', side: 'BUY', qty: 1, net: 50 }, { t: 1, tk: 'X', side: 'SELL', qty: 1, net: 100 }, { t: 2, tk: 'A', side: 'BUY', qty: 6, net: 60 }, { t: 3, tk: 'B', side: 'BUY', qty: 8, net: 80 }], (tk) => (tk === 'A' ? 20 : 5));
T('opbrengst: eerstvolgende aankopen, naar verhouding', [tcS[0].now, tcS[0].left, tcS[0].to], [140, 0, [['A', 60], ['B', 40]]]);
// Tijdmachine: nu 5 stuks, sindsdien 3 gekocht, dus toen 2; B is verkocht, C is nieuw
const tcR = tcThen({ t: [tcT[0]], total: [100], tk: ['A', 'B'], v: { A: [60], B: [40] } }, 0, new Map([['A', { qty: 5, value: 200 }], ['C', { qty: 1, value: 10 }]]),
  [{ t: tcT[2], tk: 'A', side: 'BUY', qty: 3 }, { t: tcT[2], tk: 'B', side: 'SELL', qty: 4 }, { t: tcT[0] + 1e6, tk: 'A', side: 'BUY', qty: 2 }]);
T('tijdmachine: aantal van toen uit latere orders', tcR.map((r) => [r.tk, r.q, r.what]), [['A', 2, 'meer'], ['B', 4, 'verkocht'], ['C', null, 'nieuw']]);
T('daling van 5%: pas opnieuw na een nieuwe top', tcDips([1, 0.94, 0.9, 0.96, 1.01, 0.95].map((v, t) => ({ t, v })), 0.05).map((x) => x.t), [1, 5]);
