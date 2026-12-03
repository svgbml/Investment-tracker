// Koers na een bericht, de andere kant, openingstijden en gevoel bij orders
const noD = (s) => ymd(s), noRow = (L) => L.map(([d, v]) => ({ t: noD(d), v }));
const noP = noRow([['2026-11-19', 100], ['2026-11-20', 110], ['2026-11-23', 121], ['2026-11-24', 99], ['2026-11-27', 130], ['2026-11-30', 150]]);
const noNow = noD('2026-12-02') + 12 * HOUR;
// Bericht op vrijdag: van het slot van donderdag (100) naar maandag (121) en naar vrijdag een week later (130)
T('koers na bericht: vrijdag, dag erna is maandag', noAfter(noP, noD('2026-11-20') + 15 * HOUR, noNow).map((x) => Math.round(x * 100)).join(), '21,30');
T('koers na bericht: in het weekend telt het slot van vrijdag', Math.round(noAfter(noP, noD('2026-11-22') + 9 * HOUR, noNow)[0] * 100), 10);
T('koers na bericht: nog geen slot na een week', noAfter(noP, noD('2026-11-27') + 9 * HOUR, noNow)[1], null);
T('koers na bericht: geen koersen', noAfter([], noNow, noNow), [null, null]);
const noN = (h, s, i) => ({ headline: h, source: s, tk: 'XX', t: noNow - i * HOUR, url: 'https://x.nl/' + i, summary: '' });
const noGood = ['Koers stijgt na recordwinst', 'Omzet groeit sterk boven verwachting', 'Analyst upgrade: strong growth'].map((h, i) => noN(h, 'A', i));
const noBad = noN('Winstwaarschuwing: aandeel daalt hard door verlies', 'B', 9);
T('andere kant: de negatieve kop bij overwegend positief nieuws', (noOther(noGood.concat(noBad)) || { n: {} }).n.headline, noBad.headline);
T('andere kant: gemengd nieuws heeft er geen', noOther([noGood[0], noBad]), null);
T('beurs: New York open om 15:00 UTC, dicht om 22:00 UTC en in het weekend', ['2026-12-02T15:00Z', '2026-12-02T22:00Z', '2026-12-05T15:00Z'].map((d) => noMarketOpen('AAPL_US_EQ', Date.parse(d))), [true, false, false]);
T('beurs: Europa 09:00 tot 17:30 Nederlandse tijd, zomer en winter', ['2026-12-02T08:00Z', '2026-12-02T07:59Z', '2026-07-01T07:00Z', '2026-07-01T15:30Z'].map((d) => noMarketOpen('ASMLa_EQ', Date.parse(d))), [true, false, true, false]);
T('beurs: onbekende beurs blijft onbekend', noMarketOpen('X_CA_EQ', noNow), null);
// Na meer dan een jaar telt de stand van een jaar na de order, niet die van nu
const noYr = noRow([['2025-01-02', 100], ['2026-01-02', 120], ['2026-11-02', 300]]);
const noF = noFeelRows([[noD('2025-01-02'), 'X', 'B', 'r'], [noD('2026-01-02'), 'X', 'S', 'b']], () => noYr, noNow);
T('gevoel: koers tot een jaar na de order', noF.map((r) => [r.n, r.old, r.buy == null ? null : Math.round(r.buy * 100), r.sell == null ? null : Math.round(r.sell * 100)]), [[1, 1, 20, null], [0, 0, null, null], [1, 0, null, 150]]);
