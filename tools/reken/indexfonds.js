// Jij tegenover een indexfonds: dezelfde stortingen op dezelfde dagen, met dividend en kosten, en de munt van een symbool
{
  const oud = { dep: M.deposits, nd: M.netDep, wn: M.weeksNow, acc: M.accountNow, sp: data.idx.series.SP500, usd: data.fx.rates.USD, gbp: data.fx.rates.GBP, net: anState.benchNet, px: M.mk.prices, pr: M.mk.prof };
  // 400 dagen: de index stijgt 1 punt per dag vanaf 1000, een euro is steeds 2 dollar waard (dus 500 euro aan het begin)
  const D0 = dayStart(Date.now()) - 400 * DAY, dag = (i) => { const d = new Date(D0); d.setDate(d.getDate() + i); return d.getTime(); };
  const N = Array.from({ length: 401 }, (_, i) => i), koers = (i) => (1000 + i) / 2, laatst = koers(400);
  const uur = (i, h) => dag(i) + h * HOUR;
  data.idx.series.SP500 = N.map((i) => [dayKey(dag(i)), 1000 + i]);
  data.fx.rates.USD = N.map((i) => [dayKey(dag(i)), 2]);
  const week = (i, dep, nieuw) => ({ t: dag(i), accountValue: dep, netDeposits: dep, newDeposits: nieuw });
  const zet = (deps, nd, W) => { M.deposits = deps; M.netDep = nd; M.weeksNow = W; M.accountNow = 1000; };
  try {
    anState.benchNet = false;
    // Alles bekend: storting op dag 10 om 15.00 uur, op dag 105, en een opname op dag 200
    zet([{ t: uur(10, 15), v: 500 }, { t: uur(105, 9), v: 300 }, { t: uur(200, 20), v: -100 }], 700, [week(20, 500, null), week(110, 800, 300), week(210, 700, -100)]);
    const wil = (500 / koers(10) + 300 / koers(105) - 100 / koers(200)) * laatst;
    let B = benchModel('SP500');
    T('indexfonds: elke storting tegen de koers van die dag', B.now, wil, 1e-9);
    T('indexfonds: begint bij de eerste storting', B.kind + ' ' + dayKey(B.from), 'alles ' + dayKey(dag(10)));
    T('indexfonds: lijn op een weekmeting', B.line[1].v, (500 / koers(10) + 300 / koers(105)) * koers(110), 1e-9);
    T('indexfonds: Plannen geeft hetzelfde bedrag als Analyse', whatIf('SP500').now, B.now, 1e-9);
    // Eerste storting van voor de weekmetingen onbekend: begin bij de accountwaarde
    zet([{ t: uur(105, 9), v: 300 }], 800, [week(20, 500, null), week(110, 800, 300)]);
    B = benchModel('SP500');
    T('indexfonds: vanaf de eerste weekmeting, storting op de dag zelf', [B.kind, Math.round(B.now * 1e6)], ['dag', Math.round((500 / koers(20) + 300 / koers(105)) * laatst * 1e6)]);
    // Stortingen die niet kloppen met netto gestort tellen niet mee: weekbedragen
    zet([{ t: uur(105, 9), v: 40 }], 800, [week(20, 500, null), week(110, 800, 300)]);
    B = benchModel('SP500');
    T('indexfonds: onvolledige stortingen, dan de weekbedragen', [B.kind, Math.round(B.now * 1e6)], ['week', Math.round((500 / koers(20) + 300 / koers(110)) * laatst * 1e6)]);
    // Als fonds: 1,2% dividend na 15% belasting min 0,07% kosten is 0,95% per jaar over de tijd dat het geld erin zit
    zet([{ t: uur(10, 9), v: 500 }], 500, [week(20, 500, null), week(110, 500, 0)]);
    const kaal = benchModel('SP500').now;
    anState.benchNet = true;
    B = benchModel('SP500');
    T('indexfonds: dividend min kosten van de S&P 500', benchExtra('SP500'), 0.0095, 1e-12);
    T('indexfonds: groeit mee over de tijd', B.now, kaal * Math.pow(1.0095, (dag(400) - dag(10)) / YEAR_MS), 1e-6);
    T('indexfonds: eigen symbool zonder schatting', [benchExtra('IWDA.AS'), benchAdjOn('IWDA.AS')], [null, false]);
    // Munten
    data.fx.rates.GBP = N.map((i) => [dayKey(dag(i)), 0.8]);
    M.mk.prices = () => [{ day: dayKey(dag(5)), t: dag(5), v: 80 }];
    const inMunt = (sym, currency) => { M.mk.prof = () => (currency ? { currency } : null); return benchPts(sym).map((p) => Math.round(p.v * 1e6) / 1e6); };
    T('maatstaf in euro wordt niet omgerekend', [inMunt('IWDA.AS', 'EUR'), inMunt('IWDA.AS', null)], [[80], [80]]);
    T('maatstaf in dollar, pond en pence', [inMunt('X', 'USD'), inMunt('X', 'GBP'), inMunt('X', 'GBp')], [[40], [100], [1]]);
    T('maatstaf in een munt zonder wisselkoers geeft niets', [inMunt('X', 'SEK'), inMunt('X.L', null)], [[], []]);
  } finally {
    M.deposits = oud.dep; M.netDep = oud.nd; M.weeksNow = oud.wn; M.accountNow = oud.acc; data.idx.series.SP500 = oud.sp; data.fx.rates.USD = oud.usd; data.fx.rates.GBP = oud.gbp;
    anState.benchNet = oud.net; M.mk.prices = oud.px; M.mk.prof = oud.pr;
  }
}
