// Crash naspelen: de waarde volgt je keuzes
const lrP = [1, 0.5, 1];
T('lrPlay: vasthouden volgt de koers', lrPlay(lrP, ['hold', 'hold']).out, [1, 0.5, 1]);
T('lrPlay: alles verkopen op het dieptepunt mist het herstel', lrPlay(lrP, ['hold', 'all']).out, [1, 0.5, 0.5]);
T('lrPlay: eerst verkopen en onderaan weer instappen verdubbelt', lrPlay(lrP, ['all', 'back']).out, [1, 1, 2]);
T('lrPath: half dollar, half onbekende munt volgt de Amerikaanse reeks', lrPath({ USD: [100, 50], EUR: [10, 10], ev: {} }, [{ cur: 'USD', w: 0.5 }, { cur: 'ev', w: 0.5 }]), [1, 0.5]);
T('lrPath: half dollar, half euro', lrPath({ USD: [100, 50], EUR: [10, 10] }, [{ cur: 'USD', w: 0.5 }, { cur: 'EUR', w: 0.5 }]), [1, 0.75]);
Object.values(LR_CRASH).forEach((s) => OK('crash ' + s.label + ': alle reeksen zijn even lang', ['EUR', 'GBP', 'JPY'].every((k) => s[k].length === s.USD.length)));

// Denkfouten: momenten uit bekende orders
const lrD = (n) => new Date(2025, 0, 1 + n, 15).getTime();
const lrO = (n, tk, side, price, realised) => ({ t: lrD(n), tk, side, qty: 1, price, net: price, realised: realised || 0 });
const lrRows = [lrO(0, 'A', 'BUY', 100), lrO(0, 'B', 'BUY', 100), lrO(10, 'A', 'SELL', 120, 20), lrO(40, 'B', 'BUY', 80), lrO(200, 'B', 'SELL', 70, -20)];
const lrB = lrBias(lrRows, () => []);
T('denkfouten: winst na 10 dagen, verlies na gemiddeld 180 dagen', [Math.round(lrB.win[0].v), Math.round(lrB.lossDays)], [10, 180]);
T('denkfouten: bijgekocht 20% onder het gemiddelde', lrB.anchor.map((x) => x.v.toFixed(2)), ['-0.20']);
const lrIdx = Array.from({ length: 60 }, (_, i) => ({ t: dayStart(lrD(i)), v: 1 + i * 0.01 }));
T('denkfouten: koop na een stijging in 30 dagen', lrBias([lrO(50, 'A', 'BUY', 1)], () => lrIdx).chase.map((x) => x.v.toFixed(3)), [(1.49 / 1.2 - 1).toFixed(3)]);
T('denkfouten: zonder metingen van vóór de order geen oordeel', lrBias([lrO(5, 'A', 'BUY', 1)], () => lrIdx).chase.length, 0);
OK('naasten: een wachtwoord wordt herkend, een gewone zin niet', lrSecret('Wachtwoord: geheim') && lrSecret('pin 1234') && !lrSecret('Wachtwoorden staan hier niet, vraag de notaris'));

// Waar komt dit getal vandaan: elke uitleg geeft een titel, waarde, bron en tijdstip zonder NaN of undefined
Object.keys(GX_SRC).forEach((k) => { const h = gxHtml(k); OK('herkomst ' + k, !/NaN|undefined|null|Infinity/.test(h) && /Bron/.test(h)); });
// De afbeelding zonder bedragen laat de instelling zelf met rust
T('zonder bedragen: alleen tijdens het tekenen', [withoutAmounts(() => /\d/.test(eur(12))), /\d/.test(eur(12))], [false, true]);
// Logaritmisch: even grote procentuele stappen zijn even hoog
const lrHost = document.createElement('div');
document.body.appendChild(lrHost);
lrHost._log = true;
lineChart(lrHost, [{ pts: [0, 200, 400].map((n, i) => ({ t: lrD(n), v: 100 * Math.pow(2, i) })), color: '#000' }], {});
T('log: van 100 naar 200 is even hoog als van 200 naar 400', lrHost._ax.Y(100) - lrHost._ax.Y(200), lrHost._ax.Y(200) - lrHost._ax.Y(400), 1e-9);
lrHost.remove();
