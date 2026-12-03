// Terugblikken (docs/js/40-terugblik.js): bekende antwoorden
const D0 = new Date(2026, 8, 7).getTime(), dag = (n) => new Date(2026, 8, 7 + n).getTime();
const reeks = (a) => a.map((close, i) => ({ t: dag(i), close }));

// Een order is geen rendement: 100 wordt 110 (+10%), dan koop je voor 50 bij en blijft de koers gelijk
const st = tbStepsOf(reeks([100, 110, 160]), new Map([[dayKey(dag(2)), 50]]));
T('terugblik: koersresultaat zonder de aankoop', st.map((s) => s.e || 0).join(), '0,10,0');
T('terugblik: kleine bijkoop op een dag met daling telt goed', tbStepsOf(reeks([100, 101]), new Map([[dayKey(dag(1)), 5]]))[1].e, -4);
T('terugblik: de dag van de eerste aankoop telt mee', tbStepsOf(reeks([104]), new Map([[dayKey(dag(0)), 100]]))[0].e, 4);

// 15: de stappen komen elke maand precies op de eindwaarde uit, en de maanden sluiten op elkaar aan
const Ms = tbMonths();
OK('waterval: som van de stappen is de eindwaarde', Ms.length > 1 && Ms.every((m) => Math.abs(m.begin + m.inleg + m.koers + m.fx + m.div + m.kosten + m.rest - m.end) < 1e-6));
OK('waterval: eind van een maand is het begin van de volgende', Ms.every((m, i) => !i || m.begin === Ms[i - 1].end));
OK('waterval: overig blijft klein in het voorbeeld', Ms.every((m) => Math.abs(m.rest) < 0.01 * m.end), 'onder 1% (' + Ms.map((m) => m.rest.toFixed(2)).join(' ') + ')');
T('waterval: dollar 10% zwakker kost 100 dollaraandelen van € 110 tien euro',
  tbFxEffect([{ t: dag(0), r: null, p: null }, { t: dag(1), r: 0, p: 110 }], [{ t: dag(0), v: 1 }, { t: dag(1), v: 1.1 }])[1], -10, 1e-9);

// 77: pas een kantelpunt als er ook inleg was
const kp = tbTipping([{ t: 1, inleg: 0, koers: 50, fx: 0 }, { t: 2, inleg: 100, koers: 90, fx: 0 }, { t: 3, inleg: 100, koers: 90, fx: 20 }]);
T('kantelpunt: eerste maand met meer winst dan inleg', kp.first.t, 3);

// 75
const bd = tbBestDays([{ r: 0.1 }, { r: -0.1 }, { r: 0 }], 1);
T('beste dagen: zonder de beste blijft −10% over', bd.noBest, -0.1, 1e-12);
T('beste dagen: zonder de slechtste blijft +10% over', bd.noWorst, 0.1, 1e-12);

// 76: bij gelijke rendementen maakt de verdeling niets uit; anders ligt het midden bij gelijke gewichten
T('geluk: zelfde rendement, zelfde uitkomst', tbLuckRun({ n: 2, runs: 50, days: [[[0, 0.1, 5], [1, 0.1, 1]]] }).med, 0.1, 1e-12);
const lk = tbLuckRun({ n: 2, runs: 1000, days: [[[0, 0.2, 1], [1, 0, 0]]] });
T('geluk: alles in de beste verslaat alle willekeurige verdelingen', lk.below, 1);
T('geluk: het midden ligt bij half om half', lk.med, 0.1, 0.01);

// 78: slot 100, opening 105, slot 103; de dag met een order telt niet
const uur = (d, h, close) => ({ t: new Date(2026, 8, 7 + d, h).getTime(), close });
const nh = [uur(0, 9, 99), uur(0, 17, 100), uur(1, 9, 105), uur(1, 17, 103), uur(2, 9, 150), uur(2, 17, 160)];
const nd = tbNightOf(nh, (t) => new Date(t).getHours() === 9, new Map([[dayKey(dag(2)), 47]]));
T('nacht en dag: +5 en −2, zonder de orderdag', [nd.night, nd.day, nd.n].join(), '5,-2,1');

// 79: koers staat op de 1e op 1 en op de 10e op 2, nu 2: inleg op de 1e verdubbelt
const X = Array.from({ length: 40 }, (_, i) => ({ t: new Date(2026, 8, 1 + i).getTime(), v: i < 9 ? 1 : 2 }));
const dd = tbDepositDays(X, [{ t: new Date(2026, 8, 15, 12).getTime(), v: 100 }]);
T('inlegdag: 1e tegenover 10e, 20e en 25e', dd.days.concat(dd.own).join(), '200,100,100,100,100');
T('inlegdag: een halve maand telt niet', tbDepositDays(X, [{ t: new Date(2026, 9, 5).getTime(), v: 100 }]), null);

// 80 en 73: koop 10 stuks voor 100, verkoop er 4 voor 60, koers nu 12: samen het echte resultaat
const L = { now: 12, pts: [{ t: D0, v: 10 }] };
const koop = tbEffect({ t: D0, side: 'BUY', qty: 10, net: 100 }, L), verk = tbEffect({ t: D0, side: 'SELL', qty: 4, net: 60 }, { now: 12, pts: [] });
T('beslissing: koop +20', koop.diff, 20);
T('beslissing: koop en verkoop samen zijn waarde plus opbrengst min inleg', koop.diff + verk.diff, 6 * 12 + 60 - 100);
T('beslissing: na een splitsing 10 voor 1 telt de groei', tbEffect({ t: D0, side: 'BUY', qty: 1, net: 100 }, L).diff, 20);
T('vijf beslissingen: de andere richting komt ook aan bod', tbTop5([9, 8, 7, 6, 5, 4, -1].map((diff) => ({ diff }))).map((x) => x.diff).join(), '9,8,7,6,-1');

// 74
const hp = tbHits([{ realised: 10 }, { realised: 20 }, { realised: -30 }, { realised: 0 }]);
T('raakpercentage: 2 van de 3', [hp.win, hp.n, hp.avgW, hp.avgL].join(), '2,3,15,-30');

// 11: koers 10 tot en met 14 (gemiddeld 12), gekocht op 10 en 14 voor hetzelfde aantal: precies gemiddeld
const E = tbEntry([{ t: dag(0), qty: 1, net: 10 }, { t: dag(4) + HOUR, qty: 1, net: 14 }], { now: 14, pts: [10, 11, 12, 13, 14].map((v, i) => ({ t: dag(i), v })) });
T('instapmoment: eigen prijs tegenover de gemiddelde koers', [E.own, E.avg, E.diff].join(), '12,12,0');

// 72: in het voorbeeld is begin plus eigen resultaat gelijk aan bevroren plus handelen
const F = tbFrozen();
T('bevroren portefeuille: verschil is echt min bevroren', F.diff, F.real - F.frozen, 1e-9);
T('reden uit de notitie', ['Maandelijkse inleg.', 'Goed nieuws', 'Waardering laag', 'Zomaar', ''].map(tbWhy).join(), 'Maandelijkse inleg,Nieuws en cijfers,Waardering,Anders,Geen reden');
