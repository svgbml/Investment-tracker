// Terugkijken op momenten (js/55-momenten.js) en toeval of patroon (meanCi in js/03-model.js)
const moA = [1, 2, 3, 4, 5, 6, 7, 8], moC = meanCi(moA);
T('interval: t-waarde bij 8 waarnemingen (2,365)', (moC.hi - moC.v) / (stdev(moA) / Math.sqrt(8)), 2.3646, 0.003);
T('interval: t-waarde bij 31 waarnemingen (2,042)', (() => { const a = Array.from({ length: 31 }, (_, i) => i), c = meanCi(a); return (c.hi - c.v) / (stdev(a) / Math.sqrt(31)); })(), 2.0423, 0.001);
T('interval: alles ruim boven nul is geen toeval', moC.vaag, false);
T('interval: plus en min door elkaar kan toeval zijn', meanCi([1, -1, 2, -2, 1, -1, 2, -1]).vaag, true);
T('interval: bij zeven waarnemingen geen gemiddelde', meanCi(moA.slice(1)).v, null);

// VIX: drie soorten dagen, een dag zonder VIX telt niet mee
const moT = Array.from({ length: 11 }, (_, i) => new Date(2026, 2, 2 + i).getTime());
const moW = moWeather(moT.map((t) => ({ t, r: 0.01, e: 5 })), new Map(moT.slice(0, 10).map((t, i) => [dayKey(t), i < 8 ? 12 : i === 8 ? 25 : 15])));
T('weer: dagen per soort en de som in euro', moW.map((x) => [x.n, x.e]), [[8, 40], [1, 5], [1, 5]]);

// Omzetten: drie verkopen voor 300, dezelfde dag veertig aankopen van 6 (samen 240); de stukken verdubbelden, wat je kocht daalde 10%
const moB = [{ t: 0, tk: 'A', side: 'BUY', net: 500 }].concat(['A', 'B', 'C'].map((tk, i) => ({ t: 10 * DAY + i, tk, side: 'SELL', net: 100 })),
  Array.from({ length: 40 }, (_, i) => ({ t: 10 * DAY + 5000 + i, tk: 'P' + i, side: 'BUY', net: 6 })), [{ t: 20 * DAY, tk: 'Z', side: 'BUY', net: 50 }]);
const moS = moSwitches(moB, (x) => (x.side === 'SELL' ? x.net * 2 : x.net * 0.9), 1e9);
T('omzetten: alles samen één besluit', [moS.length, moS[0].sell.length, moS[0].buy.length], [1, 3, 40]);
T('omzetten: beide kanten, met de rest als saldo', [moS[0].old, Math.round(moS[0].now)], [600, 276]);
T('omzetten: zonder nieuwe aankopen is het geen omzetten', moSwitches(moB.slice(0, 4), () => 1, 1).length, 0);
T('omzetten: één kleine verkoop telt niet', moSwitches([moB[1], moB[4]], () => 1, 1e9).length, 0);
T('omzetten: meer gekocht dan verkocht telt tot de opbrengst', moSwitches([moB[1], { t: 10 * DAY + 9, tk: 'Q', side: 'BUY', net: 400 }], (x) => x.net * 1.1, 50).map((g) => [g.old, g.now])[0][1], 110, 1e-9);
T('orders binnen tien minuten zijn één moment', moMoments(moB), 3);

// Een jaar eerder: de koers ging van 50 naar 100 naar 200; inleg bij 100 is verdubbeld, een jaar eerder verviervoudigd
const moP = [0, 365, 730].map((d, i) => ({ t: d * DAY, v: 50 * 2 ** i }));
T('een jaar eerder: zelfde inleg tegen de koers van toen', [moShift(moP, [{ t: 365 * DAY, v: 10 }], 0), moShift(moP, [{ t: 365 * DAY, v: 10 }], 365 * DAY)], [20, 40]);

// In één keer of gespreid: koers 1, 2, 4. In één keer over twee maanden 4; de helft bij 1 en de helft bij 2 geeft 3
T('gespreid: gemiddeld over de koersen', moSpread([1, 2, 4], 2), [{ s: 0, once: 4, spread: 3 }]);
T('maandreeks: twaalf maanden geven precies het jaarcijfer', moMonthly([21])[12], 1.21, 1e-12);
T('gespreid: een startmaand per maand, zolang de reeks doorloopt', moSpread(moMonthly([5, 5]), 12).length, 13);
OK('groei sinds een storting: gelijk aan de tijdgewogen reeks', (() => { const D = twrSeries(TOTAL), k = D.length - 20, z = D.length - 2; return Math.abs(moGrow(moSteps(D[k].t + 5 * HOUR, D[z].t).r) - (D[z].v / D[k].v - 1)) < 1e-9; })(), 'zelfde groei');
T('groei van vóór de eerste meting is onbekend', moSteps(0, Infinity), null);
