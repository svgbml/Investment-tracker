// Cijfers op de bedrijfspagina (js/45-bedrijf-cijfers.js)
T('bzGroei: gelijke waardering en geen dividend geeft groei = rendement', bzGroei(20, 20, 0.08, 0, 10), 0.08, 1e-12);
T('bzGroei: waardering halveert in één jaar, dus winst ×2,16', bzGroei(40, 20, 0.08, 0, 1), 1.16, 1e-12);
T('bzDeel: 1.000 euro van 1 biljoen dollar', bzDeel(1000, 1e12, 'USD', 1.2), 1.2e-9, 1e-20);
T('bzDeel: onbekende munt geeft niets', bzDeel(1000, 1e12, 'TWD', 1.2), null);
const bzQ = [['2025-09-30', 10], ['2025-12-31', 10], ['2026-03-31', 10], ['2026-06-30', 10], ['2026-09-30', 20]];
T('bzKwartaal: tegenover hetzelfde kwartaal vorig jaar', bzKwartaal(bzQ).g, 1);
T('bzVierKwartalen: som van vier', bzVierKwartalen(bzQ).map((x) => x.v), [40, 50]);
T('bzVierKwartalen: met een gat geen som', bzVierKwartalen(bzQ.filter((x, i) => i !== 1)).length, 0);
const bzP = Array.from({ length: 130 }, (_, i) => ({ t: ymd('2026-06-30') + i * DAY, v: i < 129 ? 100 : 150 }));
const bzK = bzKoersWinst(bzP, bzQ);
T('bzKoersWinst: koers +50%, winst +25%, dus waardering +20%', [bzK.dk, bzK.dw, bzK.dv].map((v) => Math.round(v * 1e6) / 1e6), [0.5, 0.25, 0.2]);
const bzU = (s) => Date.parse(s);
const bzS = (k, s) => { const r = bzStand(BZ_BEURS[k], bzU(s)); return (r.open ? 'open tot ' : 'dicht tot ') + new Date(r.t).toISOString().slice(0, 16); };
T('beursklok: Thanksgiving-vrijdag sluit New York om 13:00', bzS('US', '2027-11-26T15:00:00Z'), 'open tot 2027-11-26T18:00');
T('beursklok: zomertijd in New York', bzS('US', '2027-07-06T13:00:00Z'), 'dicht tot 2027-07-06T13:30');
T('beursklok: na Goede Vrijdag pas dinsdag open in Amsterdam (zomertijd)', bzS('EN', '2027-03-26T10:00:00Z'), 'dicht tot 2027-03-30T07:00');
T('beursklok: Londen in de kerst', bzS('LN', '2026-12-24T13:00:00Z'), 'dicht tot 2026-12-29T08:00');
T('koopvragen: een gelijke vraag houdt zijn nummer', bzVragen('B?\nNieuw?\n\n', [[1, 'A?'], [2, 'B?']]), [[2, 'B?'], [3, 'Nieuw?']]);
