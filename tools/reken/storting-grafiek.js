// Een storting is geen winst: de groeilijn blijft vlak, ook als het saldo en de storting niet tegelijk binnenkomen
{
  const KEYS = ['cash', 'cashAt', 'cashHist', 'tx', 'deposits', 'weeks', 'lastT', 'intra', '_cash', '_flows'];
  const keep = Object.fromEntries(KEYS.map((k) => [k, M[k]]));
  const MIN = 60e3, h0 = new Date(2026, 11, 30, 9).getTime();
  // Beleggingen blijven 1000 en het saldo 100, tot er 500 bij komt; dep: tijden van de storting, seen: wanneer het saldo hem toont
  const line = ({ dep, seen, step = HOUR, n = 10, cash = 600, last = h0 + n * HOUR - 10 * MIN, trades = [], inv = () => 1000 }) => {
    const intra = [];
    for (let t = h0; t <= last; t += 10 * MIN) intra.push({ t, v: inv(t) });
    Object.assign(M, { cash, cashAt: last, lastT: last, weeks: [], deposits: [{ t: h0 - 30 * DAY, v: 900 }].concat(dep == null ? [] : [{ t: dep, v: 500 }]), tx: { has: true, trades, byTk: new Map(), list: trades },
      cashHist: [{ t: h0 - DAY, c: 100 }, { t: seen, c: cash }], intra: new Map([[TOTAL, intra]]) });
    delete M._cash; delete M._flows;
    const pts = [];
    for (let t = h0; t <= last; t += step) pts.push({ t, v: inv(Math.min(t + (step === HOUR ? 50 * MIN : 0), last)) });
    return heroGrowth(withCash(pts), false).map((p) => p.v);
  };
  const top = (o) => Math.max(...line(o).map(Math.abs));
  try {
    const m = (uur, min) => h0 + uur * HOUR + min * MIN;
    T('storting in het laatste uur geeft geen piek', top({ dep: m(9, 18), seen: m(9, 20) }), 0, 1e-9);
    T('storting halverwege geeft geen piek', top({ dep: m(4, 18), seen: m(4, 20) }), 0, 1e-9);
    T('storting die uren later in het saldo staat', top({ dep: m(1, 5), seen: m(6, 30) }), 0, 1e-9);
    T('saldo dat eerder is dan de storting', top({ dep: m(5, 25), seen: m(4, 20) }), 0, 1e-9);
    T('metingen per 10 minuten, storting later in het saldo', top({ dep: m(3, 1), seen: m(3, 40), step: 10 * MIN }), 0, 1e-9);
    T('saldo er al, storting nog niet bekend bij Trading 212', top({ dep: null, seen: m(9, 20) }), 0, 1e-9);
    // Meteen belegd: het saldo verandert netto niet, de beleggingen wel
    T('storting die meteen belegd is', top({ dep: m(4, 18), seen: m(4, 20), cash: 100, trades: [{ t: m(4, 19), side: 'BUY', net: 500, tk: 'X' }], inv: (t) => (t >= m(4, 20) ? 1500 : 1000) }), 0, 1e-9);
    // Verkoop die nog niet in de orders staat: geld schuift van beleggingen naar saldo en is geen storting
    T('verkoop zonder order telt niet als storting', top({ dep: null, seen: m(4, 20), inv: (t) => (t >= m(4, 20) ? 500 : 1000) }), 0, 1e-9);
    // Echte koerswinst blijft staan
    T('koerswinst naast een storting blijft', line({ dep: m(4, 18), seen: m(4, 20), inv: (t) => (t >= m(7, 0) ? 1160 : 1000) }).pop(), 0.1, 1e-9);
    // Een klein bedrag (dividend, rente) is wel rendement
    T('dividend blijft rendement', line({ dep: null, seen: m(4, 20), cash: 105.5 }).pop(), 0.005, 1e-9);
  } finally { Object.assign(M, keep); if (keep._cash === undefined) delete M._cash; delete M._flows; }
}
