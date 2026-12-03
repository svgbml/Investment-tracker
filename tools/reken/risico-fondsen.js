// Risico en indexfondsen (js/42-risico-fondsen.js)
{
  const c = { tk: 'X' };
  T('rf scenario: sector -20% en munt -10% stapelen tot -28%', rfScenario([{ c, v: 100, s: 'Technology', m: 'USD' }, { c, v: 50, s: null, m: 'EUR' }], [['s', 'Technology', -20], ['m', 'USD', -10]]).impact, -28, 1e-9);
  T('rf helling: y = 2x + 1', rfSlope([1, 2, 3, 4], [3, 5, 7, 9]).b, 2, 1e-9);
  T('rf helling: zonder spreiding geen getal', rfSlope([1, 1, 1], [1, 2, 3]), null);
  // Een stukje van elke positie verliest niets: de stukjes tellen op tot de waarde, ook bij een fonds
  const fonds = [{ tk: 'VUAG', name: 'Vanguard S&P 500 (Acc)', value: 1000 }, { tk: 'VWRL', name: 'Vanguard FTSE All-World', value: 500 }, { tk: 'AAPL', name: 'Apple', value: 100, cur: 'USD' }];
  T('rf stukjes tellen op tot de waarde', sum(rfPieces(fonds).map((x) => x.v)), 1600, 1e-6);
  OK('rf: Nasdaq, Inc. is een bedrijf en geen fonds', !rfIsFonds({ tk: 'NDAQ', name: 'Nasdaq, Inc.' }));
  // Weken: maandag begint een nieuwe week, zondag hoort bij de vorige
  T('rf week: zondag en maandag', rfWeek(new Date(2026, 10, 30).getTime()) - rfWeek(new Date(2026, 10, 29).getTime()), 1);
  T('rf week: maandag en zondag erna', rfWeek(new Date(2026, 10, 30).getTime()) - rfWeek(new Date(2026, 11, 6).getTime()), 0);
  // Een fonds dat elk jaar 1% op de index wint
  const dg = Array.from({ length: 260 }, (_, i) => ymd('2026-01-01') + i * 1.4 * DAY);
  T('rf verschil met de index: 1% per jaar', rfVerschil(dg.map((t) => ({ t, v: 50 * Math.pow(1.01, (t - dg[0]) / YEAR_MS) })), dg.map((t) => ({ t, v: 50 }))).d, 0.01, 1e-6);
  OK('rf verschil met de index: te weinig dagen geeft geen getal', rfVerschil([{ t: dg[0], v: 1 }], [{ t: dg[0], v: 1 }]).d === undefined);
  T('rf dividendlek: Iers fonds op de S&P 500', rfLek('IE', 'S&P 500'), 0.0018, 1e-9);
  T('rf dividendlek: onbekend land geeft geen getal', rfLek('', 'S&P 500'), null);
  // Werkdagen met ±0,5% (klasse 4) en daarna ±2% (klasse 7): de klasse gaat alleen omhoog en eindigt op 7
  const wd = []; let d = new Date(2025, 0, 1);
  while (wd.length < 240) { if (d.getDay() % 6) wd.push(d.getTime()); d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1); }
  const rr = wd.map((t, i) => ({ t, v: 1, r: (i % 2 ? 1 : -1) * (i < 120 ? 0.005 : 0.02), e: 0 }));
  const K = rfKlassen(rr);
  T('rf klasse door de tijd: eindigt op 7', K.nu, 7);
  OK('rf klasse door de tijd: de eerste verandering is omhoog vanaf klasse 4', K.out.length > 0 && K.out[K.out.length - 1].from === 4 && K.out.every((x) => x.to > x.from));
  const W = rfWeken(rr.slice(0, 100), rr.map(() => ({ close: 1000 })));
  T('rf bandbreedte: 0,5% per dag op 1000 euro is ongeveer 11 euro per week', W[W.length - 1].band, 0.005 * Math.sqrt(5) * 1000, 0.15);
}
