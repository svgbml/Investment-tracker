/* Investeringstracker – Voorbeeldgegevens (?demo)
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

// ---------- Voorbeeldgegevens ----------
function makeDemoData() {
  let seed = 20261116;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const gauss = () => { let s = 0; for (let i = 0; i < 12; i++) s += rnd(); return s - 6; };
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':00';
  // De 25 grootste Amerikaanse bedrijven uit de S&P 500, naar gewicht in de index, samen 9600 euro ingelegd.
  // ticker, naam, gewicht in de S&P 500 (%), beweeglijkheid per dag, rendement sinds aankoop, koers in euro
  const INVEST = 9600;
  /** @type {[string, string, number, number, number, number][]} */
  const sp25 = [
    ['NVDA', 'NVIDIA', 7.9, 0.022, 0.142, 159], ['MSFT', 'Microsoft', 6.6, 0.012, -0.022, 438], ['AAPL', 'Apple', 6.4, 0.012, -0.014, 233],
    ['GOOGL', 'Alphabet (Class A)', 4.3, 0.015, 0.068, 251], ['AMZN', 'Amazon', 4.1, 0.016, -0.041, 205], ['META', 'Meta Platforms', 2.6, 0.017, -0.063, 612],
    ['AVGO', 'Broadcom', 2.5, 0.021, 0.096, 302], ['TSLA', 'Tesla', 2.0, 0.03, -0.087, 371], ['BRKB', 'Berkshire Hathaway (Class B)', 1.6, 0.008, 0.024, 427],
    ['JPM', 'JPMorgan Chase', 1.5, 0.011, 0.051, 263], ['LLY', 'Eli Lilly', 1.3, 0.016, -0.098, 701], ['V', 'Visa (Class A)', 1.0, 0.009, 0.018, 293],
    ['XOM', 'Exxon Mobil', 0.9, 0.012, -0.031, 99], ['ORCL', 'Oracle', 0.9, 0.022, 0.113, 198], ['WMT', 'Walmart', 0.9, 0.009, 0.047, 88],
    ['MA', 'Mastercard (Class A)', 0.8, 0.009, 0.022, 483], ['NFLX', 'Netflix', 0.8, 0.018, 0.064, 95], ['JNJ', 'Johnson & Johnson', 0.7, 0.008, 0.012, 168],
    ['PLTR', 'Palantir', 0.7, 0.03, 0.127, 152], ['COST', 'Costco', 0.7, 0.01, -0.016, 793], ['AMD', 'Advanced Micro Devices', 0.6, 0.026, 0.083, 207],
    ['ABBV', 'AbbVie', 0.6, 0.011, 0.029, 194], ['HD', 'Home Depot', 0.6, 0.011, -0.027, 319], ['BAC', 'Bank of America', 0.6, 0.012, 0.035, 45],
    ['PG', 'Procter & Gamble', 0.6, 0.007, 0.006, 129],
  ];
  const spW = sum(sp25.map((b) => b[2]));
  // waarde nu = inleg × (1 + rendement), zodat de kostprijs van alle posities samen INVEST is
  /** @type {[string, string, number, number, number, number][]} */
  const book = sp25.map(([tk, nm, w, vol, ret, price]) => [tk, nm, Math.round(INVEST * w / spW * (1 + ret) * 100) / 100, vol, ret, price]);
  book.push(['INTC', 'Intel', 110, 0.02, -0.05, 22]);   // vandaag verkocht, telt niet mee in de 25
  const SLOTS = 88;
  const now = new Date(); now.setSeconds(0, 0); now.setMinutes(Math.floor(now.getMinutes() / 10) * 10);
  const last = new Date(now); last.setHours(0, 0, 0, 0);
  while (last.getDay() === 0 || last.getDay() === 6) last.setDate(last.getDate() - 1);
  let lastSlots = SLOTS;
  if (dayKey(last.getTime()) === dayKey(now.getTime())) {
    const mins = (now.getHours() - 8) * 60 + now.getMinutes();
    lastSlots = mins < 0 ? 1 : Math.min(SLOTS, Math.floor(mins / 10) + 1);
  }
  const dates = [];
  const d0 = new Date(last);
  while (dates.length < 64) { if (d0.getDay() % 6) dates.unshift(new Date(d0)); d0.setDate(d0.getDate() - 1); }
  const nD = dates.length, buyDay = nD - 25;
  const cutoffH = new Date(last); cutoffH.setDate(cutoffH.getDate() - 30);
  const intraday = [], hours = [], days = [], today = [], positions = [];
  const tot = { intra: new Map(), hours: new Map(), days: new Map() };
  const add = (map, key, o) => { const x = map.get(key); if (!x) map.set(key, Object.assign({}, o)); else Object.keys(o).forEach((k) => { x[k] += o[k]; }); };
  const agg = (a) => ({ open: a[0], close: a[a.length - 1], low: Math.min(...a), high: Math.max(...a), avg: sum(a) / a.length });
  const r2 = (x) => Math.round(x * 100) / 100;
  /** @type {{ t: Date, net: number } | null} */
  let aaplBuy = null;
  /** @type {{ t: Date, net: number, qty: number } | null} */
  let intcSell = null;
  // Veranderingen van het vrije saldo op het moment dat de sprong in de metingen staat (cashNow.hist hieronder)
  /** @type {Array<{ t: number, d: number }>} */
  /** @type {{ t: number, d: number, dep?: boolean }[]} */
  const cashSteps = [];
  const slotT = (day, s) => { const t = new Date(day); t.setHours(8, s * 10, 0, 0); return t.getTime() - 60000; };

  book.forEach(([tk, name, target, vol, ret, price]) => {
    const path = [];
    let v = 1;
    const step = vol / Math.sqrt(SLOTS) * 1.2;
    dates.forEach((day, di) => {
      v *= 1 + gauss() * vol * 0.2;
      const n = di === nD - 1 ? lastSlots : SLOTS;
      const pts = [];
      for (let s = 0; s < n; s++) { v *= 1 + gauss() * step + 0.00004; pts.push(v); }
      path.push(pts);
    });
    const endV = path[nD - 1][path[nD - 1].length - 1];
    const scale = target / endV;
    let ath = -Infinity, atl = Infinity;
    const ranges = [];
    path.forEach((pts, di) => {
      const day = dates[di];
      // AAPL: bijgekocht eergisteren rond 13:00, zodat de detailgrafiek laat zien dat de aankoop niet als sprong in de lijn staat
      const aaplPre = (s) => tk === 'AAPL' && (di < nD - 2 || (di === nD - 2 && s < 30));
      // NVDA: vandaag rond 10:00 bijgekocht, nog zonder order in de geschiedenis (die komt later binnen);
      // het aantal stuks per meting laat zien dat de sprong een aankoop is en geen koersstijging
      const nvdaPre = (s) => tk === 'NVDA' && lastSlots > 14 && (di < nD - 1 || s < 12);
      const fac = (s) => (tk === 'PG' && (di < buyDay || (di === buyDay && s < 30)) ? 0.5 : aaplPre(s) ? 0.85 : nvdaPre(s) ? 0.6 : 1);
      // INTC: vandaag om ± 10:40 helemaal verkocht; daarna komt hij niet meer in de metingen voor
      const sold = tk === 'INTC' && di === nD - 1 && lastSlots > 18;
      const vals = pts.map((x, s) => r2(x * scale * fac(s))).filter((_, s) => !sold || s < 16);
      if (sold) { const t = new Date(day); t.setHours(10, 40, 0, 0); intcSell = { t, net: vals[vals.length - 1], qty: +(Number(target) / Number(price)).toFixed(6) }; cashSteps.push({ t: slotT(day, 16), d: intcSell.net }); }
      if (tk === 'AAPL' && di === nD - 2) { const t = new Date(day); t.setHours(12, 55, 0, 0); aaplBuy = { t, net: r2(pts[30] * scale * 0.15) }; cashSteps.push({ t: slotT(day, 30), d: -aaplBuy.net }); }
      if (tk === 'PG' && di === buyDay) cashSteps.push({ t: slotT(day, 30), d: -r2(pts[30] * scale * 0.5) });
      if (tk === 'NVDA' && di === nD - 1 && lastSlots > 14) cashSteps.push({ t: slotT(day, 12), d: -r2(pts[12] * scale * 0.4) });
      vals.forEach((x) => { ath = Math.max(ath, x); atl = Math.min(atl, x); });
      if (di >= nD - 3) vals.forEach((x, s) => { const t = new Date(day); t.setHours(8, s * 10, 0, 0); const k = iso(t); intraday.push([k, tk, x, +(Number(target) / Number(price) * fac(s)).toFixed(6)]); add(tot.intra, k, { v: x }); });
      if (day >= cutoffH) {
        for (let h = 0; h < 15; h++) {
          const seg = vals.slice(h * 6, h * 6 + 6);   // zoals de Worker: de laatste meting van het uur is het slot
          if (seg.length < 6 && !(h === 14 && seg.length >= 2)) break;
          const t = new Date(day); t.setHours(8 + h, 0, 0, 0);
          const o = agg(seg);
          hours.push([iso(t), tk, o.open, o.close, o.low, o.high, r2(o.avg)]);
          add(tot.hours, iso(t), o);
        }
      }
      if (di < nD - 1) {
        const o = agg(vals);
        ranges.push([o.high - o.low, (o.high - o.low) / o.avg]);
        days.push([iso(day), tk, o.open, o.close, o.low, o.high, r2(o.avg), r2(o.high - o.low), (o.high - o.low) / o.avg]);
        add(tot.days, iso(day), o);
      } else {
        const o = agg(vals);
        today.push({ ticker: tk, name, current: o.close, low: o.low, high: o.high, avg: r2(o.avg), open: o.open,
          change: r2(o.close - o.open), changePct: (o.close - o.open) / o.open, allTimeHigh: ath, allTimeLow: atl,
          avgRange: r2(mean(ranges.map((x) => x[0]))), avgRangePct: mean(ranges.map((x) => x[1])), days: ranges.length });
        const cost = r2(o.close / (1 + ret));
        if (!sold) positions.push({ ticker: tk, name, value: o.close, unrealized: r2(o.close - cost), cost, resultPct: ret, quantity: +(o.close / price).toFixed(6) });
      }
    });
  });

  const rows = (map, tk, f) => [...map.keys()].sort().map((k) => f(k, map.get(k)));
  rows(tot.intra, TOTAL, (k, o) => intraday.push([k, TOTAL, r2(o.v)]));
  rows(tot.hours, TOTAL, (k, o) => hours.push([k, TOTAL, r2(o.open), r2(o.close), r2(o.low), r2(o.high), r2(o.avg)]));
  rows(tot.days, TOTAL, (k, o) => days.push([k, TOTAL, r2(o.open), r2(o.close), r2(o.low), r2(o.high), r2(o.avg), r2(o.high - o.low), (o.high - o.low) / o.avg]));

  const lastKey = dayKey(last.getTime());
  const tSeries = intraday.filter((r) => r[1] === TOTAL && dayKey(new Date(r[0]).getTime()) === lastKey).map((r) => r[2]);
  const tDays = days.filter((r) => r[1] === TOTAL);
  const to = agg(tSeries);
  today.sort((a, b) => a.ticker.localeCompare(b.ticker));
  today.unshift({ ticker: TOTAL, name: 'Totaal beleggingen', current: to.close, low: to.low, high: to.high, avg: r2(to.avg), open: to.open,
    change: r2(to.close - to.open), changePct: (to.close - to.open) / to.open,
    allTimeHigh: Math.max(to.high, ...tDays.map((r) => r[5])), allTimeLow: Math.min(to.low, ...tDays.map((r) => r[4])),
    avgRange: r2(mean(tDays.map((r) => r[7]))), avgRangePct: mean(tDays.map((r) => r[8])), days: tDays.length });

  // Weken: zaterdag, met de slotwaarde van vrijdag
  const weeks = [];
  let cash = 50.37, deposits = null, prev = null;
  tDays.forEach((r, i) => {
    const day = new Date(r[0]);
    if (day.getDay() !== 5) return;
    const sat = new Date(day); sat.setDate(sat.getDate() + 1);
    const wi = weeks.length;
    let newDep = 0;
    if (wi === 3 || wi === 7 || wi === 11) { newDep = 50; cash += 50; cashSteps.push({ t: sat.getTime() - 6 * HOUR, d: 50, dep: true }); }
    if (prev && day.getTime() > dates[buyDay].getTime() && !weeks.some((w) => w.boughtKO)) { newDep += 20; }
    const acc = r2(r[3] + cash);
    if (deposits == null) deposits = r2(acc + 12);
    else deposits = r2(deposits + newDep);
    const w = { date: iso(sat), accountValue: acc, netDeposits: deposits, cash: r2(cash), costBasis: null,
      totalResult: r2(acc - deposits), totalResultPct: (acc - deposits) / deposits, source: 'Voorbeeld' };
    if (prev) {
      w.weekChange = r2(acc - prev.accountValue);
      w.newDeposits = r2(deposits - prev.netDeposits);
      w.weekResult = r2(w.weekChange - w.newDeposits);
      w.weekResultPct = w.weekResult / prev.accountValue;
    } else { w.weekChange = null; w.newDeposits = null; w.weekResult = null; w.weekResultPct = null; }
    if (newDep >= 20 && day.getTime() > dates[buyDay].getTime()) w.boughtKO = true;
    weeks.push(w);
    prev = w;
  });
  const unrealSum = sum(positions.map((p) => p.unrealized));
  weeks.forEach((w, i) => { w.unrealized = r2(unrealSum * (0.6 + 0.4 * (i + 1) / weeks.length)); delete w.boughtKO; });
  // Inleg zo verschuiven dat er nu INVEST in aandelen zit plus het vrije saldo; de weekverschillen blijven gelijk
  const depShift = weeks.length ? r2(INVEST + cash - weeks[weeks.length - 1].netDeposits) : 0;
  weeks.forEach((w) => { w.netDeposits = r2(w.netDeposits + depShift); w.totalResult = r2(w.accountValue - w.netDeposits); w.totalResultPct = w.totalResult / w.netDeposits; });

  // Agenda: datums ten opzichte van vandaag
  const dIn = (n) => { const d = new Date(now); d.setDate(d.getDate() + n); return iso(d).slice(0, 10); };
  const events = {
    updated: iso(now), fmp: true, errors: [],
    // ticker, dagen geleden, bruto per aandeel (dollar), aantal; netto = na 15% bronbelasting, omgerekend naar euro
    received: [
      ['PG', -375, 1.01, 0.44], ['PG', -320, 1.01, 0.44], ['PG', -229, 1.06, 0.44], ['PG', -138, 1.06, 0.44], ['PG', -47, 1.06, 0.87],
      ['MSFT', -341, 0.75, 2.8], ['MSFT', -250, 0.75, 2.8], ['MSFT', -160, 0.83, 2.8], ['MSFT', -68, 0.83, 2.8],
      ['AAPL', -372, 0.24, 5.2], ['AAPL', -190, 0.25, 5.2], ['AAPL', -99, 0.25, 5.2], ['AAPL', -8, 0.26, 5.2],
      ['JNJ', -370, 1.24, 0.78], ['JNJ', -120, 1.3, 0.78], ['JNJ', -30, 1.3, 0.78],
    ].map(([ticker, n, perShare, qty]) => ({ ticker, date: dIn(n), amount: Math.round(perShare * qty * 0.85 / 1.09 * 100) / 100, perShare, qty })),
    earnings: [['AAPL', 6, 2.35], ['MSFT', 9, 3.1], ['META', 12, 6.7], ['GOOGL', 15, 2.6], ['AMZN', 19, 1.9], ['NVDA', 23, 1.31], ['AVGO', 27, 1.95], ['PLTR', 34, 0.21], ['PG', 41, 1.9]]
      .map(([ticker, n, epsEst]) => ({ ticker, symbol: ticker, date: dIn(n), epsEst, revEst: null })),
    lastEarnings: [{ ticker: 'AAPL', date: dIn(-84), eps: 1.85, epsEst: 1.77 }, { ticker: 'MSFT', date: dIn(-81), eps: 3.46, epsEst: 3.66 }],
    dividends: [{ ticker: 'PG', exDate: dIn(10), payDate: dIn(29), perShare: 1.1, estEur: 0.71, announced: true, prevPerShare: 1.06, chgPct: 3.77, chgEur: 0.03 },
      { ticker: 'JPM', exDate: dIn(4), payDate: dIn(16), perShare: 1.5, estEur: 1.18, announced: true }],
    // Aangekondigde splitsing (voorbeeld)
    splits: [{ ticker: 'AVGO', symbol: 'AVGO', date: dIn(18), num: 4, den: 1, watch: false }],
  };

  // Markt: sectoren, branches en vergelijkbare bedrijven
  const META_INFO = {
    NVDA: ['Technology', 'Semiconductors', ['AMD', 'AVGO', 'INTC', 'TSM']], MSFT: ['Technology', 'Software - Infrastructure', ['ORCL', 'GOOGL', 'CRM', 'PLTR']],
    AAPL: ['Technology', 'Consumer Electronics', ['MSFT', 'SONY', 'DELL', 'HPQ']], GOOGL: ['Communication Services', 'Internet Content & Information', ['META', 'MSFT', 'AMZN', 'NFLX']],
    AMZN: ['Consumer Cyclical', 'Internet Retail', ['WMT', 'BABA', 'EBAY', 'SHOP']], META: ['Communication Services', 'Internet Content & Information', ['GOOGL', 'SNAP', 'PINS', 'RDDT']],
    AVGO: ['Technology', 'Semiconductors', ['NVDA', 'QCOM', 'MRVL', 'TXN']], TSLA: ['Consumer Cyclical', 'Auto - Manufacturers', ['GM', 'F', 'RIVN', 'TM']],
    BRKB: ['Financial Services', 'Insurance - Diversified', ['MKL', 'CB', 'AIG', 'L']], JPM: ['Financial Services', 'Banks - Diversified', ['BAC', 'WFC', 'C', 'GS']],
    LLY: ['Healthcare', 'Drug Manufacturers - General', ['JNJ', 'ABBV', 'MRK', 'NVO', 'AZN']], V: ['Financial Services', 'Credit Services', ['MA', 'AXP', 'PYPL']],
    XOM: ['Energy', 'Oil & Gas Integrated', ['CVX', 'SHEL', 'TTE', 'COP']], ORCL: ['Technology', 'Software - Infrastructure', ['MSFT', 'SAP', 'CRM', 'IBM']],
    WMT: ['Consumer Defensive', 'Discount Stores', ['COST', 'TGT', 'DG', 'AMZN']], MA: ['Financial Services', 'Credit Services', ['V', 'AXP', 'PYPL']],
    NFLX: ['Communication Services', 'Entertainment', ['DIS', 'WBD', 'SPOT', 'ROKU']], JNJ: ['Healthcare', 'Drug Manufacturers - General', ['PFE', 'MRK', 'ABBV', 'LLY']],
    PLTR: ['Technology', 'Software - Infrastructure', ['SNOW', 'CRWD', 'MSFT', 'ORCL']], COST: ['Consumer Defensive', 'Discount Stores', ['WMT', 'TGT', 'BJ']],
    AMD: ['Technology', 'Semiconductors', ['NVDA', 'INTC', 'QCOM', 'ARM']], ABBV: ['Healthcare', 'Drug Manufacturers - General', ['JNJ', 'MRK', 'PFE', 'BMY']],
    HD: ['Consumer Cyclical', 'Home Improvement Retail', ['LOW', 'FND', 'TSCO']], BAC: ['Financial Services', 'Banks - Diversified', ['JPM', 'WFC', 'C', 'USB']],
    PG: ['Consumer Defensive', 'Household & Personal Products', ['KO', 'PEP', 'CL', 'KMB']],
  };
  const mDays = [];
  const md = new Date(now); md.setDate(md.getDate() - 1);
  while (mDays.length < 25) { if (md.getDay() % 6) mDays.unshift(iso(md).slice(0, 10)); md.setDate(md.getDate() - 1); }
  // Land per voorbeeldbedrijf, zodat de doorkijk per land iets te laten zien heeft
  const CTRY = { ASML: 'NL', TSM: 'TW', SONY: 'JP', NVO: 'DK', AZN: 'GB', BABA: 'CN', SHOP: 'CA', NTES: 'CN', EBAY: 'US', SPCX: 'US' };
  const profiles = {}, prices = {}, peersMk = {}, symbols = {};
  const sectorOfSym = {};
  Object.entries(META_INFO).forEach(([tk, [sec, ind, prs]]) => { symbols[tk] = tk; peersMk[tk] = prs; sectorOfSym[tk] = [sec, ind]; prs.forEach((x) => { if (!sectorOfSym[x]) sectorOfSym[x] = [sec, ind]; }); });
  // Volglijst: niet in bezit, wel een profiel
  Object.assign(sectorOfSym, { ASML: ['Technology', 'Semiconductor Equipment & Materials'], LMT: ['Industrials', 'Aerospace & Defense'] });
  Object.entries(sectorOfSym).forEach(([sym, [sec, ind]], i) => {
    const price = 40 + rnd() * 600, lo = price * (0.55 + rnd() * 0.3), hi = price * (1.02 + rnd() * 0.4);
    profiles[sym] = { symbol: sym, name: (book.find((b) => b[0] === sym) || [0, sym + ' Corporation'])[1], price: +price.toFixed(2), currency: 'USD',
      marketCap: Math.round((0.02 + rnd() * 3) * 1e12), beta: +(0.4 + rnd() * 1.6).toFixed(2), range: lo.toFixed(2) + '-' + hi.toFixed(2),
      change: +(gauss() * 1.4).toFixed(2), sector: sec, industry: ind, exchange: i % 2 ? 'NYSE' : 'NASDAQ', country: CTRY[sym] || 'US', ipoDate: (1980 + Math.floor(rnd() * 40)) + '-06-15' };
    let v = price;
    const hist = i % 3 === 2 ? mDays.slice(-1) : mDays;
    prices[sym] = hist.slice().reverse().map((d) => { const out = [d, +v.toFixed(2)]; v /= 1 + gauss() * 0.015; return out; }).reverse();
  });
  // Sectorrotatie (idee 51) heeft een half jaar dagveranderingen nodig, dus een langere reeks dagen
  const rotDays = [];
  const rd = new Date(now); rd.setDate(rd.getDate() - 1);
  while (rotDays.length < 190) { if (rd.getDay() % 6) rotDays.unshift(iso(rd).slice(0, 10)); rd.setDate(rd.getDate() - 1); }
  const sectorsMk = {}, industriesMk = {};
  ['Technology', 'Healthcare', 'Industrials', 'Communication Services', 'Consumer Cyclical', 'Consumer Defensive', 'Financial Services', 'Energy', 'Basic Materials', 'Real Estate', 'Utilities']
    .forEach((sec) => { const drift = gauss() * 0.15; sectorsMk[sec] = { NASDAQ: rotDays.map((d) => [d, +(drift + gauss() * 0.8).toFixed(3)]), NYSE: rotDays.map((d) => [d, +(drift + gauss() * 0.7).toFixed(3)]) }; });
  new Set(Object.values(sectorOfSym).map((x) => x[1])).forEach((ind) => { const drift = gauss() * 0.2; industriesMk[ind] = { NASDAQ: mDays.map((d) => [d, +(drift + gauss() * 1.1).toFixed(3)]), NYSE: mDays.map((d) => [d, +(drift + gauss() * 1).toFixed(3)]) }; });
  // Waardering: koers-winstverhouding en dividendrendement, nu en per jaar (voorbeelden)
  const valuation = {};
  const DIV_DEMO = { PG: 0.025, JNJ: 0.031, ABBV: 0.032, XOM: 0.035, HD: 0.025, BAC: 0.022, JPM: 0.02, AVGO: 0.012, WMT: 0.01, ORCL: 0.009, V: 0.008,
    MSFT: 0.007, LLY: 0.007, MA: 0.005, COST: 0.005, AAPL: 0.0045, GOOGL: 0.004, META: 0.003, NVDA: 0.0003, ASML: 0.009 };
  Object.keys(profiles).forEach((sym) => {
    const base = 14 + rnd() * 40, dy = DIV_DEMO[sym] || 0;
    const yrs = [2021, 2022, 2023, 2024, 2025];
    // PLTR maakte tot 2022 verlies: dan geen koers-winstverhouding
    valuation[sym] = { updated: dIn(sym === 'PG' ? -14 : -3), pe: +(base * (0.85 + rnd() * 0.4)).toFixed(1), dy: dy || null,
      hist: yrs.map((y) => [String(y), sym === 'PLTR' && y < 2023 ? null : +(base * (0.7 + rnd() * 0.6)).toFixed(1), dy ? +(dy * (0.8 + rnd() * 0.4)).toFixed(4) : null]) };
  });
  const sectorPe = { date: mDays[mDays.length - 1], sectors: { Technology: 38.5, 'Communication Services': 24.1, Healthcare: 27.3, Industrials: 26.8, 'Consumer Cyclical': 29.9, 'Consumer Defensive': 22.4, 'Financial Services': 17.2, Energy: 13.1 } };
  const market = { symbols, peers: peersMk, profiles, prices, sectors: sectorsMk, industries: industriesMk, updated: mDays[mDays.length - 1], watch: ['ASML', 'LMT'], valuation, sectorPe };

  // Transacties, valuta en fondssamenstelling
  const orders = [], posExtra = {};
  const curOf = (tk) => (['VUAG', 'SXRV'].includes(tk) ? 'GBX' : tk === 'ASML' ? 'EUR' : 'USD');
  positions.forEach((pp, i) => {
    const cur = curOf(pp.ticker);
    const fxr = cur === 'USD' ? 1.08 + rnd() * 0.06 : 1;
    const nativeNow = cur === 'USD' ? pp.value / pp.quantity * 1.16 : cur === 'GBX' ? pp.value / pp.quantity * 85 : pp.value / pp.quantity;
    const fxImp = cur === 'USD' ? +(-pp.cost * (0.01 + rnd() * 0.03)).toFixed(2) : cur === 'GBX' ? +(pp.cost * (rnd() - 0.5) * 0.02).toFixed(2) : null;
    posExtra[pp.ticker] = { avg: +(nativeNow / (1 + pp.resultPct) * (cur === 'USD' ? 1.02 : 1)).toFixed(2), price: +nativeNow.toFixed(2), cur, fx: fxImp, cost: pp.cost };
    // Noteringen zoals OpenFIGI ze geeft (beurscodes); ASML noteert in Amsterdam en de VS, de fondsen alleen in Europa
    const FX_EX = { ASML: ['NA', 'US', 'UW', 'GY'], VUAG: ['LN', 'GY'], SXRV: ['GY', 'LN'] };
    posExtra[pp.ticker].figi = FX_EX[pp.ticker] ? { us: pp.ticker === 'ASML' ? 'ASML' : null, fund: pp.ticker !== 'ASML', type: pp.ticker === 'ASML' ? 'Common Stock' : 'Mutual Fund', ex: FX_EX[pp.ticker] }
      : { us: pp.ticker, fund: false, type: 'Common Stock', ex: ['US', 'UN', 'GY'] };
    const nBuys = 1 + (i % 3);
    for (let k = 0; k < nBuys; k++) {
      const d = new Date(dates[Math.max(0, nD - 60 + k * 17 + i)]); d.setHours(15, 30 + i, 0, 0);
      // Idee 55: de eerste aankoop van PG ligt ruim een half jaar terug, zodat de vraag "klopt je reden nog?" te zien is
      if (pp.ticker === 'PG' && k === 0) d.setDate(d.getDate() - 190);
      const q = pp.quantity / nBuys, net = +(pp.cost / nBuys).toFixed(2);
      orders.push([iso(d), pp.ticker, pp.name, 'BUY', +q.toFixed(6), +(posExtra[pp.ticker].avg).toFixed(2), cur, fxr, net, 0, cur === 'USD' ? +(net * 0.0015).toFixed(2) : 0, 0, 'TRADE']);
    }
  });
  const dSell = new Date(dates[nD - 20]); dSell.setHours(16, 5, 0, 0);
  orders.push([iso(new Date(dates[nD - 58])), 'CRM', 'Salesforce', 'BUY', 0.4, 252.5, 'USD', 1.09, 92.66, 0, 0.14, 0, 'TRADE']);
  orders.push([iso(dSell), 'CRM', 'Salesforce', 'SELL', 0.4, 279.6, 'USD', 1.12, 99.86, 7.2, 0.15, 0, 'TRADE']);
  const dSell2 = new Date(dates[nD - 9]); dSell2.setHours(17, 40, 0, 0);
  orders.push([iso(dSell2), 'PLTR', 'Palantir', 'SELL', 0.05, 158.2, 'USD', 1.15, 6.88, 0.71, 0.01, 0, 'TRADE']);
  if (aaplBuy && posExtra.AAPL) orders.push([iso(aaplBuy.t), 'AAPL', 'Apple', 'BUY', +(aaplBuy.net * 1.16 / posExtra.AAPL.price).toFixed(6), posExtra.AAPL.price, 'USD', 1.16, aaplBuy.net, 0, +(aaplBuy.net * 0.0015).toFixed(2), 0, 'TRADE']);
  if (intcSell) {
    const dBuy = new Date(dates[nD - 40]); dBuy.setHours(15, 45, 0, 0);
    orders.push([iso(dBuy), 'INTC', 'Intel', 'BUY', intcSell.qty, 25.1, 'USD', 1.1, 118.4, 0, 0.18, 0, 'TRADE']);
    orders.push([iso(intcSell.t), 'INTC', 'Intel', 'SELL', intcSell.qty, +(intcSell.net / intcSell.qty * 1.16).toFixed(2), 'USD', 1.16, intcSell.net, +(intcSell.net - 118.4).toFixed(2), 0.17, 0, 'TRADE']);
  }
  orders.sort((a, b) => a[0].localeCompare(b[0]));
  const etfRows = (list) => list.map(([tk, nm, sec, w]) => [tk, nm, sec, w]);
  const etf = {
    SP500: { label: 'S&P 500', fund: 'iShares Core S&P 500 UCITS ETF (CSPX)', asOf: '13/Nov/2026', count: 503, rows: etfRows([
      ['NVDA', 'NVIDIA CORP', 'Information Technology', 7.9], ['MSFT', 'MICROSOFT CORP', 'Information Technology', 6.6], ['AAPL', 'APPLE INC', 'Information Technology', 6.4],
      ['AMZN', 'AMAZON COM INC', 'Consumer Discretionary', 4.1], ['GOOGL', 'ALPHABET INC CLASS A', 'Communication', 2.4], ['META', 'META PLATFORMS INC CLASS A', 'Communication', 2.6],
      ['AVGO', 'BROADCOM INC', 'Information Technology', 2.5], ['GOOG', 'ALPHABET INC CLASS C', 'Communication', 1.9], ['TSLA', 'TESLA INC', 'Consumer Discretionary', 2.0],
      ['BRKB', 'BERKSHIRE HATHAWAY INC CLASS B', 'Financials', 1.6], ['JPM', 'JPMORGAN CHASE & CO', 'Financials', 1.5], ['LLY', 'ELI LILLY', 'Health Care', 1.3],
      ['V', 'VISA INC CLASS A', 'Financials', 1.0], ['XOM', 'EXXON MOBIL CORP', 'Energy', 0.9], ['PLTR', 'PALANTIR TECHNOLOGIES INC CLASS A', 'Information Technology', 0.7], ['KO', 'COCA-COLA', 'Consumer Staples', 0.4]]) },
    NDX: { label: 'Nasdaq-100', fund: 'iShares Nasdaq 100 UCITS ETF (CNDX)', asOf: '13/Nov/2026', count: 101, rows: etfRows([
      ['NVDA', 'NVIDIA CORP', 'Information Technology', 9.4], ['MSFT', 'MICROSOFT CORP', 'Information Technology', 8.2], ['AAPL', 'APPLE INC', 'Information Technology', 7.8],
      ['AMZN', 'AMAZON COM INC', 'Consumer Discretionary', 5.3], ['AVGO', 'BROADCOM INC', 'Information Technology', 4.9], ['META', 'META PLATFORMS INC CLASS A', 'Communication', 3.6],
      ['GOOGL', 'ALPHABET INC CLASS A', 'Communication', 3.1], ['GOOG', 'ALPHABET INC CLASS C', 'Communication', 2.9], ['TSLA', 'TESLA INC', 'Consumer Discretionary', 2.7],
      ['NFLX', 'NETFLIX INC', 'Communication', 1.6], ['COST', 'COSTCO WHOLESALE CORP', 'Consumer Staples', 1.9], ['PLTR', 'PALANTIR TECHNOLOGIES INC CLASS A', 'Information Technology', 1.7],
      ['ASML', 'ASML HOLDING ADR', 'Information Technology', 0.9], ['TTWO', 'TAKE TWO INTERACTIVE SOFTWARE INC', 'Communication', 0.3]]) },
  };

  // Onderzoek, bedrijfscijfers, wisselkoers en inflatie (voorbeelden)
  const research = {}, fin = {};
  book.filter((x) => !['VUAG', 'SXRV'].includes(x[0])).forEach(([tk, name], i) => {
    const day = (n) => { const d = new Date(now); d.setDate(d.getDate() - n); return d.getTime(); };
    const topic = ['stijgt na sterke cijfers', 'daalt na verlaagde verwachting', 'kondigt nieuw product aan', 'krijgt opwaardering van analist'];
    // Vier gewone berichten, en over het eerste onderwerp schrijven meteen drie bronnen (zo is het bundelen te zien)
    const sameEvent = ['Reuters', 'Bloomberg', 'CNBC'].map((src, k) => ({ t: day(1) - (k + 1) * 2.5 * HOUR,
      headline: 'Voorbeeld: ' + name + ' ' + topic[i % 4] + ' (geen echt nieuws)', source: src, url: '#bundel-' + tk + '-' + k,
      summary: 'Voorbeeldtekst van ' + src + ' over hetzelfde bericht.' }));
    research[tk] = {
      updated: tk === 'PG' ? dIn(-3) : iso(now),
      news: [1, 2, 4, 7].map((n, k) => ({ t: day(n), headline: 'Voorbeeld: ' + name + ' ' + topic[(k + i) % 4] + ' (geen echt nieuws)', source: 'Voorbeeldbron', url: '#' })).concat(sameEvent),
      rec: [0, 1, 2, 3].map((k) => ({ period: dIn(-30 * k).slice(0, 8) + '01', sb: 6 + ((i + k) % 5), b: 12 + ((i * 3 + k) % 7), h: 6 + (i % 6), s: (i + k) % 3, ss: (i % 4 === 0) ? 1 : 0 })),
      eps: [0, 1, 2, 3].map((k) => { const est = +(1 + rnd() * 3).toFixed(2); const pct = +((rnd() - 0.35) * 14).toFixed(1); return { period: dIn(-91 * k - 4 - (i % 25)), actual: +(est * (1 + pct / 100)).toFixed(2), estimate: est, pct }; }),
      insider: [3, 11, 25, 48, 77].map((n, k) => ({ name: ['Voorbeeld, A.', 'Voorbeeld, B.', 'Voorbeeld, C.'][k % 3], date: dIn(-n), code: ['S', 'M', 'S', 'P', 'F'][(k + i) % 5], change: (k + i) % 5 === 3 ? 800 : -1200 - k * 300, price: +(50 + rnd() * 300).toFixed(2), shares: 10000 })),
    };
    const base = (5 + rnd() * 300) * 1e9, margin = 0.05 + rnd() * 0.3;
    const yrs = [2020, 2021, 2022, 2023, 2024, 2025];
    let r = base;
    const rows = yrs.map((y) => { r *= 1 + (rnd() * 0.25 - 0.02); return [y, Math.round(r)]; });
    fin[tk] = { updated: tk === 'PG' ? dIn(-40) : dIn(-2), series: {
      rev: { unit: tk === 'TSM' ? 'TWD' : 'USD', rows: rows.map(([y, v]) => [y, tk === 'TSM' ? v * 30 : v]) },
      net: { unit: tk === 'TSM' ? 'TWD' : 'USD', rows: rows.map(([y, v], k) => [y, Math.round((tk === 'TSM' ? v * 30 : v) * (margin + (rnd() - 0.5) * 0.06) * (tk === 'PLTR' && k < 3 ? -0.4 : 1))]) },
      op: { unit: 'USD', rows: rows.map(([y, v]) => [y, Math.round(v * (margin + 0.05))]) },
      eps: { unit: 'USD/shares', rows: rows.map(([y], k) => [y, +(1 + k * 0.6 + rnd()).toFixed(2)]) },
    } };
  });
  // Koersdoel en nieuwsstemming, ook voor de volglijst (ASML, LMT)
  ['ASML', 'LMT'].forEach((tk, i) => { research[tk] = Object.assign({}, research.AAPL, { news: research.AAPL.news.map((n) => Object.assign({}, n, { headline: n.headline.replace('Apple', tk) })) }); fin[tk] = fin.MSFT; });
  fin.ASML = { updated: dIn(-2), none: 'Voorbeeld: geen SEC-gegevens voor dit bedrijf.' };
  Object.keys(research).forEach((tk) => {
    // Zelfde koers als de positie zelf, zodat koersdoel en koers bij elkaar passen
    const pr = (posExtra[tk] && posExtra[tk].price) || (profiles[tk] && profiles[tk].price) || (100 + rnd() * 300);
    research[tk].target = { mean: +(pr * (0.95 + rnd() * 0.3)).toFixed(2), median: +(pr * 1.05).toFixed(2), high: +(pr * 1.45).toFixed(2), low: +(pr * 0.7).toFixed(2), updated: dIn(-5) };
    // LMT (volglijst, defensie) positief, zodat de risicopagina een bedrijf toont dat de spreiding verbreedt
    const bull = tk === 'LMT' ? 0.68 : +(0.3 + rnd() * 0.5).toFixed(2);
    research[tk].sent = { bull, bear: +(1 - bull).toFixed(2), score: +(0.4 + rnd() * 0.5).toFixed(2), sector: 0.55, articles: Math.round(10 + rnd() * 80), buzz: 1 };
    // Koersen een jaar terug aanvullen (de voorbeeldmarkt heeft maar een paar weken), zodat de tijdlijn van
    // analisten en het scorebord van koersdoelen iets te tonen hebben
    const ph = prices[tk] || [];
    if (ph.length > 5) {
      const older = [];
      const d = new Date(ph[0][0]);
      let v = ph[0][1];
      for (let k = 0; k < 300; k++) {
        d.setDate(d.getDate() - 1);
        if (!(d.getDay() % 6)) continue;
        v /= 1 + gauss() * 0.013 + 0.0006;
        older.push([iso(d).slice(0, 10), +v.toFixed(2)]);
      }
      prices[tk] = older.reverse().concat(ph);
    }
    // Koersdoel-geschiedenis per week, voor de betrouwbaarheid en het scorebord van analisten
    const pl = prices[tk] || [];
    research[tk].targetHist = pl.length > 5 ? pl.filter((p, k) => k % 5 === 0).map(([d, v]) => ({ d, mean: +(v * (0.92 + rnd() * 0.26)).toFixed(2) })) : [];
    // Mening per dag (alleen dagen met een verandering), terug vanaf nu: [dag, sb, b, h, s, ss, koersdoel]
    const R0 = research[tk].rec[0], cur = [R0.sb, R0.b, R0.h, R0.s, R0.ss, research[tk].target.mean], rh = [];
    for (let n = tk.length % 3; n <= 110; n += 2 + Math.floor(rnd() * 8)) {
      rh.push([dIn(-n)].concat(cur));
      const k = Math.floor(rnd() * 4);
      if (k === 3) cur[5] = +(cur[5] * (1 + (rnd() - 0.4) * 0.06)).toFixed(2);
      else { const j = [0, 1, 2][k]; cur[j] = Math.max(0, cur[j] + (rnd() < 0.55 ? -1 : 1)); }
    }
    research[tk].recHist = rh.reverse();
  });
  // LMT laat zien hoe een aanvulling van Alpha Vantage eruitziet (koersdoel zonder bandbreedte, verkregen/afgestaan)
  if (research.LMT) {
    const L = research.LMT;
    L.target = { mean: L.target.mean, median: null, high: null, low: null, updated: dIn(-1) };
    L.insider = [{ name: 'Voorbeeld bestuurder', date: dIn(-12), code: 'DS', change: -1200, price: 470, shares: null }, { name: 'Voorbeeld directeur', date: dIn(-40), code: 'AQ', change: 3000, price: 0, shares: null }];
    L.src = { target: 'av', insider: 'av', news: 'av' };
  }
  // PLTR laat de reserves zonder Alpha Vantage zien: nieuws van Polygon, kwartaalwinst (zonder verwachting) en Form 4 van de SEC
  if (research.PLTR) {
    const P = research.PLTR;
    P.eps = P.eps.map((x, k) => ({ period: x.period, actual: +(0.21 - k * 0.03).toFixed(2), estimate: null, pct: null }));
    P.insider = [{ name: 'Voorbeeld, D.', date: dIn(-5), code: 'S', change: -15000, price: 148.2, shares: 420000 }, { name: 'Voorbeeld, E.', date: dIn(-19), code: 'P', change: 2000, price: 131.5, shares: 26000 },
      { name: 'Voorbeeld, D.', date: dIn(-33), code: 'M', change: 15000, price: 12.4, shares: 435000 }];
    P.src = { news: 'polygon', sent: 'polygon', eps: 'sec', insider: 'sec' };
  }
  // ASML laat het nieuws van GDELT zien (geen sleutel, geen stemming)
  if (research.ASML) research.ASML.src = Object.assign({}, research.ASML.src || {}, { news: 'gdelt' });
  const marketNews = { updated: iso(now), items: [1, 3, 5, 8, 12, 20, 26, 30].map((h, k) => ({ t: now.getTime() - h * HOUR,
    headline: ['Voorbeeld: centrale bank houdt rente gelijk', 'Voorbeeld: techaandelen stijgen na sterke cijfers', 'Voorbeeld: olieprijs daalt', 'Voorbeeld: euro sterker tegenover dollar',
      'Voorbeeld: chipmakers onder druk', 'Voorbeeld: inflatie in de VS lager dan verwacht', 'Voorbeeld: beurzen in Azië gemengd', 'Voorbeeld: overname in de zorgsector'][k] + ' (geen echt nieuws)',
    summary: 'Voorbeeldtekst; met een Finnhub-sleutel staat hier echt marktnieuws.', source: 'Voorbeeldbron', url: '#', related: '' })) };
  // Hetzelfde marktbericht bij meer bronnen, zodat het bundelen ook bij marktnieuws te zien is
  ['Reuters', 'Bloomberg', 'CNBC', 'FD', 'AP'].forEach((src, k) => marketNews.items.push({ t: now.getTime() - (1 + k) * 2 * HOUR,
    headline: 'Voorbeeld: centrale bank houdt rente gelijk (geen echt nieuws)', summary: 'Voorbeeldtekst van ' + src + ' over hetzelfde bericht.', source: src, url: '#bundel-markt-' + k, related: '' }));
  marketNews.items.sort((a, b) => b.t - a.t);
  events.earnings.push({ ticker: 'ASML', symbol: 'ASML', date: dIn(9), epsEst: 5.6 }, { ticker: 'LMT', symbol: 'LMT', date: dIn(17), epsEst: 6.8 });
  events.lastEarnings.push({ ticker: 'NVDA', date: dIn(-6), eps: 1.3, epsEst: 1.25 }, { ticker: 'PLTR', date: dIn(-13), eps: 0.19, epsEst: 0.21 });
  // Indexen (koersindex in dollars), 400 dagen
  const idxSer = (start, drift, vol) => { const out = []; let v = start; for (let k = 400; k >= 0; k--) { const d = new Date(now); d.setDate(d.getDate() - k); if (!(d.getDay() % 6)) continue; v *= 1 + drift + gauss() * vol; out.push([iso(d).slice(0, 10), +v.toFixed(2)]); } return out; };
  const fxRates = { USD: [], GBP: [] };
  let rU = 1.06, rG = 0.84;
  for (let k = 400; k >= 0; k--) { const d = new Date(now); d.setDate(d.getDate() - k); if (!(d.getDay() % 6)) continue; rU *= 1 + gauss() * 0.003 + 0.00012; rG *= 1 + gauss() * 0.002; fxRates.USD.push([iso(d).slice(0, 10), +rU.toFixed(4)]); fxRates.GBP.push([iso(d).slice(0, 10), +rG.toFixed(4)]); }
  const hser = (rate, end) => { const out = []; let v = end; const d = new Date(now); d.setDate(1); d.setMonth(d.getMonth() - 1); for (let k = 0; k < 72; k++) { out.unshift([d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), +v.toFixed(2)]); v /= 1 + rate / 12 + gauss() * 0.002; d.setMonth(d.getMonth() - 1); } return out; };
  const extraDemo = {
    research, fin,
    fx: { updated: iso(now), source: 'Voorbeeld', rates: fxRates },
    hicp: { updated: iso(now), source: 'Voorbeeld', series: { NL: hser(0.034, 101.9), U2: hser(0.026, 101.3) } },
    idx: { updated: iso(now), source: 'Voorbeeld', series: { SP500: idxSer(6100, 0.0004, 0.009), NASDAQ100: idxSer(21000, 0.0005, 0.012) } },
    features: { flags: { fx: true, inflation: true, sec: true, etfAuto: true, openfigi: true, gdelt: true, congress: true }, has: { fmp: true, finnhub: true, sec: true, tiingo: true, polygon: true, t212: true } },
  };

  // Marktoverzicht, maatstaven, deponeringen, 13F, economische agenda, pies, cijferdata en rente (voorbeelden)
  Object.assign(extraDemo.idx.series, { VIXCLS: idxSer(17, 0, 0).map(([d], k) => [d, +(16 + 4 * Math.sin(k / 9) + rnd() * 2).toFixed(2)]), DGS10: idxSer(4.3, 0, 0.006), ECBDFR: idxSer(2, 0, 0).map(([d]) => [d, 2]) });
  [['URTH', 160, 0.0003], ['VT', 125, 0.0003], ['VGK', 72, 0.0002], ['EWN', 52, 0.0002]].forEach(([sym, v0, dr]) => { market.prices[sym] = idxSer(v0, dr, 0.009); });
  // Verkochte aandelen (idee 11): een koers voor CRM en INTC, alsof ze op de volglijst staan
  [['CRM', 270, 0.0004], ['INTC', 26, -0.0002]].forEach(([sym, v0, dr]) => { if (!market.prices[sym]) market.prices[sym] = idxSer(v0, dr, 0.014); });
  // Stijl van je portefeuille (idee 17): vier fondsen die met de voorbeeldportefeuille meebewegen, met een kanteling
  // naar groei en grote bedrijven; in dollars (de site rekent ze met de wisselkoers terug naar euro)
  {
    const fxU = new Map(fxRates.USD);
    const st = { SPY: 520, IWF: 340, IWD: 180, IWM: 210 };
    Object.keys(st).forEach((k) => { market.prices[k] = []; });
    tDays.forEach((r, i) => {
      const day = String(r[0]).slice(0, 10), rate = fxU.get(day);
      const prev = tDays[i - 1];
      if (prev && prev[3] > 0) {
        const pr = r[3] / prev[3] - 1;
        const spy = 0.7 * pr + gauss() * 0.005, g = 0.6 * (pr - spy) + gauss() * 0.003, sz = -0.3 * (pr - spy) + gauss() * 0.003;
        st.SPY *= 1 + spy; st.IWF *= 1 + spy + g / 2; st.IWD *= 1 + spy - g / 2; st.IWM *= 1 + spy + sz;
      }
      if (rate) Object.keys(st).forEach((k) => market.prices[k].push([day, +(st[k] * rate).toFixed(2)]));
    });
  }
  const demoSyms = Object.keys(META_INFO);
  const forms = [['10-Q', '', -9], ['8-K', '2.02', -10], ['8-K', '5.02', -34], ['DEF 14A', '', -60], ['10-K', '', -110]];
  const filingsPer = {};
  demoSyms.slice(0, 5).forEach((tk, i) => { filingsPer[tk] = { checked: dIn(0), list: forms.map(([f, it, d], k) => ({ date: dIn(d - i * 3 - k), form: f, desc: f, items: it, url: 'https://www.sec.gov/' })) }; });
  // Tickers zoals de Worker ze via OpenFIGI bij de CUSIP zet (bekende pies op Plannen)
  const F13_TK = { 'APPLE INC': 'AAPL', 'AMERICAN EXPRESS CO': 'AXP', 'BANK AMER CORP': 'BAC', 'COCA COLA CO': 'KO', 'CHEVRON CORP NEW': 'CVX', 'OCCIDENTAL PETE CORP': 'OXY', 'MOODYS CORP': 'MCO', 'KRAFT HEINZ CO': 'KHC', 'CHUBB LIMITED': 'CB', 'ALPHABET INC': 'GOOGL',
    'UBER TECHNOLOGIES INC': 'UBER', 'BROOKFIELD CORP': 'BN', 'RESTAURANT BRANDS INTL INC': 'QSR', 'HILTON WORLDWIDE HLDGS INC': 'HLT', 'AMAZON COM INC': 'AMZN' };
  const f13top = (names) => names.map(([nm, pct, chg], k) => ({ name: nm, value: Math.round(pct * 2.6e11), shares: 1e6 * (20 - k), pct, chg, isNew: chg === null && k === names.length - 1, tk: F13_TK[nm] || null }));
  // Twee bestuurders die kort na elkaar zelf kopen (voor 'Insiders die samen kopen')
  if (research.MSFT) research.MSFT.insider = [{ name: 'Voorbeeld, D.', date: dIn(-6), code: 'P', change: 800, price: 410, shares: null }, { name: 'Voorbeeld, E.', date: dIn(-15), code: 'P', change: 1500, price: 402, shares: null }].concat(research.MSFT.insider || []);
  extraDemo.ext2 = {
    filings: { updated: iso(now), per: filingsPer },
    f13: { updated: dIn(-2), funds: [
      { cik: 1067983, label: 'Berkshire Hathaway (Warren Buffett)', period: (new Date().getFullYear()) + '-09-30', filed: dIn(-3), total: 2.6e11, n: 41, top: f13top([['APPLE INC', 0.22, -0.13], ['AMERICAN EXPRESS CO', 0.16, 0], ['BANK AMER CORP', 0.11, -0.07], ['COCA COLA CO', 0.1, 0], ['CHEVRON CORP NEW', 0.07, 0.04], ['OCCIDENTAL PETE CORP', 0.05, 0], ['MOODYS CORP', 0.04, 0], ['KRAFT HEINZ CO', 0.03, 0], ['CHUBB LIMITED', 0.03, 0.12], ['ALPHABET INC', 0.02, null]]), names: ['APPLE INC', 'COCA COLA CO', 'ALPHABET INC', 'AMERICAN EXPRESS CO', 'BANK OF AMERICA CORP'] },
      { cik: 1336528, label: 'Pershing Square (Bill Ackman)', period: (new Date().getFullYear()) + '-09-30', filed: dIn(-4), total: 1.4e10, n: 11, top: f13top([['UBER TECHNOLOGIES INC', 0.2, 0.05], ['BROOKFIELD CORP', 0.17, 0], ['ALPHABET INC', 0.15, -0.02], ['RESTAURANT BRANDS INTL INC', 0.13, 0], ['HILTON WORLDWIDE HLDGS INC', 0.11, -0.1], ['AMAZON COM INC', 0.08, null]]), names: ['ALPHABET INC', 'AMAZON COM INC', 'UBER TECHNOLOGIES INC'] }] },
    econ: { updated: iso(now), source: 'Voorbeeld', items: [[6, 'Consumer Price Index'], [9, 'Employment Situation'], [16, 'Gross Domestic Product'], [22, 'FOMC Press Release'], [30, 'Personal Income and Outlays']].map(([d, n]) => ({ date: dIn(d), name: n })) },
    pies: { updated: iso(now), list: [
      { id: 1, name: 'Dividend', invested: 330, value: 352.4, result: 22.4, resultPct: 0.0679, cash: 0.42, divGained: 9.8, progress: 0.35, goal: 1000, instruments: [{ tk: 'PG', target: 0.33, share: 0.32 }, { tk: 'JNJ', target: 0.34, share: 0.36 }, { tk: 'ABBV', target: 0.33, share: 0.32 }] },
      { id: 2, name: 'Chips', invested: 1700, value: 1873.1, result: 173.1, resultPct: 0.1018, cash: 0, divGained: 0.6, progress: null, goal: null, instruments: [{ tk: 'NVDA', target: 0.6, share: 0.61 }, { tk: 'AVGO', target: 0.3, share: 0.31 }, { tk: 'AMD', target: 0.1, share: 0.08 }] }] },
    earnHist: Object.fromEntries(demoSyms.slice(0, 6).map((tk, i) => [tk, [dIn(-12 - i * 2), dIn(-102 - i * 2), dIn(-193 - i * 2), dIn(-284 - i * 2)]])),
    interest: Array.from({ length: 10 }, (_, k) => ({ date: dIn(-30 * k - 2), amount: +(0.08 + rnd() * 0.12).toFixed(2) })).reverse(),
    // Politici volgen: verzonnen namen (geen echte personen); de site filtert in de demo zelf op de gevolgde namen
    congress: { updated: iso(now), checked: dIn(0), source: 'Voorbeeld', demoAll: [['Anna Voorbeeld', 'CA11', -4], ['Bram Proef', 'TX02', -2], ['Anna Voorbeeld', 'CA11', -31], ['Carla Testpersoon', 'NY14', -6],
      ['Daan Proef', 'FL07', -9], ['Anna Voorbeeld', 'CA11', -77], ['Bram Proef', 'TX02', -40], ['Eva Voorbeeld', 'OH03', -12], ['Carla Testpersoon', 'NY14', -55], ['Bea Voorbeeldsenator', 'Senaat', -5]].map(([name, state, d], k) =>
      ({ name, state, date: dIn(d), docId: String(20039000 + k), url: 'https://disclosures-clerk.house.gov/FinancialDisclosure',
        tx: k === 5 ? [] : [[['P', 'koop', 'NVDA', 'Voorbeeld: NVIDIA Corp', '$15,001 - $50,000'], ['S', 'verkoop', 'TSLA', 'Voorbeeld: Tesla Inc', '$1,001 - $15,000']], [['P', 'koop', 'MSFT', 'Voorbeeld: Microsoft Corp', '$50,001 - $100,000']], [['S (partial)', 'deels verkocht', 'AAPL', 'Voorbeeld: Apple Inc', '$100,001 - $250,000'], ['P', 'koop', 'AVGO', 'Voorbeeld: Broadcom Inc', '$1,001 - $15,000']]][k % 3]
          .map(([type, what, tk, asset, amount]) => ({ owner: k % 2 ? 'SP' : null, asset, tk, kind: 'ST', type, what, date: dIn(Number(d) - 3), amount })), why: k === 5 ? 'op papier ingediend (scan); open de PDF' : null })) },
  };

  // Aankoopdagboek en andere rekeningen (voorbeelden)
  const demoNotes = {};
  const firstBuy = (tk) => orders.find((o) => o[1] === tk && o[3] === 'BUY');
  [['NVDA', 'Grootste bedrijf in de S&P 500; gewogen naar marktwaarde, net als de index.'], ['PG', 'Rustig dividendaandeel als tegenwicht voor techniek.'],
    ['PLTR', 'Gok op groei in software voor overheden; klein gehouden.'], ['CRM', 'Korte termijn na de cijfers, verkocht met winst.'], ['MSFT', 'Cloud en kantoorsoftware, voor de lange termijn.']]
    .forEach(([tk, txt]) => { const o = firstBuy(tk); if (o) demoNotes[tk + '|' + new Date(o[0]).getTime()] = txt; });
  const demoAccounts = [{ id: 'demo1', name: 'Pensioenrekening', broker: 'Voorbeeldbroker', cash: 35.2, updated: dIn(-6),
    holdings: [{ name: 'iShares Core MSCI World', tk: 'IWDA', isin: 'IE00B4L5Y983', qty: 9, value: 912.4, cost: 801 },
      { name: 'Vanguard FTSE All-World', tk: 'VWRL', isin: 'IE00B3RBWM25', qty: 4, value: 488.1, cost: 452 },
      { name: 'ASML Holding', tk: 'ASML', isin: 'NL0010273215', qty: 0.5, value: 318, cost: 290 }] }];
  // Voorbeeldvoorkeuren voor de extra onderdelen op Plannen (gebeurtenissen, spaargeld, potjes per doel)
  const yNow0 = new Date().getFullYear();
  const demoPrefs = {
    stijl: true,
    // Aantekeningen in de grote grafiek (idee 21)
    chartNotes: [
      { id: 'dn1', day: dIn(-6).slice(0, 10), tekst: 'Voorbeeld: extra inleg na de daling' },
      { id: 'dn2', day: dIn(-20).slice(0, 10), tekst: 'Voorbeeld: cijfers Nvidia, flink hoger' },
      { id: 'dn3', day: dIn(-200).slice(0, 10), tekst: 'Voorbeeld: begonnen met maandelijks inleggen' },
    ],
    lifeEvents: [
      { id: 'dev1', name: 'Eigen bijdrage huis', date: (yNow0 + 6) + '-06', amount: 8000, pause: 0 },
      { id: 'dev2', name: 'Studie: even geen inleg', date: (yNow0 + 2) + '-09', amount: 0, pause: 12 },
      { id: 'dev3', name: 'Tweedehands auto', date: (yNow0 + 3) + '-04', amount: 2500, pause: 0 },
    ],
    banks: [
      { id: 'dbk1', name: 'Spaarrekening', kind: 'spaar', amount: 4200, rate: 1.7, updated: dIn(-70) },
      { id: 'dbk2', name: 'Betaalrekening', kind: 'betaal', amount: 680, rate: 0, updated: dIn(-2) },
      { id: 'dbk3', name: 'Contant (voorbeeld)', kind: 'contant', amount: 120, rate: null, updated: dIn(-95) },
    ],
    goalPos: { NVDA: 'huis', MSFT: 'huis', AAPL: 'huis', PG: 'buffer', JNJ: 'buffer' },
    rebDone: {},
    realProj: false,
    inlegDag: 25,
    volgPersonen: ['Anna Voorbeeld'],
    // Eigen pie (js/34-pies.js): een deel van drie posities hoort bij de pie
    pies: (() => {
      const part = (tk) => { const p = positions.find((x) => x.ticker === tk); return p ? { q: +(p.quantity * 0.3).toFixed(4), c: p.cost * 0.3 } : { q: 0, c: 0 }; };
      const sl = [['NVDA', 40], ['MSFT', 35], ['AAPL', 25]].map(([s2, w]) => Object.assign({ s: s2, w }, part(s2)));
      return [{ id: 'demo-pie1', name: 'Voorbeeld: techniek', src: { kind: 'own' }, auto: { eur: 75 }, made: dIn(-90).slice(0, 10), cost: +sum(sl.map((x) => x.c)).toFixed(2),
        slices: sl.map((x) => ({ s: x.s, w: x.w, q: x.q })), log: [{ t: dIn(-90).slice(0, 16), what: 'Koop', k: 'BUY', n: 3, fail: 0, eur: +sum(sl.map((x) => x.c)).toFixed(2) }] },
        // Overgenomen van een politicus (fictief, ext2.congress.demoAll); de gewichten wijken iets af, dus de site stelt nieuwe voor
        { id: 'demo-pie2', name: 'Voorbeeld: Anna Voorbeeld', src: { kind: 'pol', key: 'pol:anna voorbeeld' }, made: dIn(-40).slice(0, 10), cost: 0, log: [],
          slices: [{ s: 'NVDA', w: 70, q: 0 }, { s: 'AVGO', w: 30, q: 0 }] }];
    })(),
  };
  // Hoe vaak een bedrijfspagina is geopend (normaal per apparaat bijgehouden; hier een voorbeeld)
  const demoViews = {};
  demoViews[String(yNow0)] = { ASML: 23, NVDA: 17, MSFT: 12, PLTR: 9, PG: 5, AVGO: 4 };
  // Ideeën 56, 74 en 75: oefenboek, antwoorden op de vragenlijst en notities in het beslisdagboek
  const nvdaPr = (profiles.NVDA && profiles.NVDA.price) || 180;   // koersen uit de demo zelf, anders klopt het oefenresultaat niet
  const asmlPr = (posExtra.ASML && posExtra.ASML.price) || 636;
  const oefTrade = (id, dag, key, label, side, qty, pr, usd) => ({ id, t: dIn(dag) + (side === 'SELL' ? 'T11:30' : 'T10:12'), key, label, side, qty,
    eur: +(qty * pr / (usd ? 1.16 : 1)).toFixed(2), price: +pr.toFixed(2), cur: usd ? 'USD' : 'EUR' });
  const oefTrades = [oefTrade('oef1', -24, '~NVDA', 'NVDA', 'BUY', 1.2, nvdaPr * 0.94, true),
    oefTrade('oef2', -11, 'ASML', 'ASML', 'BUY', 0.3, asmlPr * 0.98, false),
    oefTrade('oef3', -4, '~NVDA', 'NVDA', 'SELL', 0.4, nvdaPr * 1.01, true)];
  const oefSaldo = oefTrades.reduce((v, x) => v + (x.side === 'SELL' ? x.eur : -x.eur), 1000);
  const demoTrade = {
    paper: { on: false, start: 1000, cash: +oefSaldo.toFixed(2), trades: oefTrades },
    sellCheck: { PG: { d: dIn(-9), a: { reden: 'ja', koop: 'ja', groot: 'ja', plan: 'weet', kosten: 'nee' } } },
    decisions: [
      { id: 'dec1', d: dIn(-6), key: 'PLTR', text: 'Een deel verkocht: de positie werd groter dan ik wilde en de waardering is hoog.' },
      { id: 'dec2', d: dIn(-52), key: 'MSFT', text: 'Bijgekocht na de daling; de reden van de eerste aankoop staat nog.' },
      { id: 'dec3', d: dIn(-400), key: '', text: 'Besloten elke maand hetzelfde bedrag in te leggen en niet meer op het nieuws te reageren.' },
    ],
  };
  const yNow = new Date().getFullYear();
  const peilDemo = [{ date: yNow + '-01-01', total: 8710.4, investments: 8661.05, cash: 49.35, positions: [] }, { date: (yNow - 1) + '-01-01', total: 6120.8, investments: 6079.1, cash: 41.7, positions: [] }];
  // Privacy en veiligheid: voorbeelden voor het meldingslogboek, het logboek, de apparaten en de vergelijking
  const demoPriv = {
    alerts: {
      rules: { move: 5, earnings: true, insider: true, drift: 5, quietFrom: 23, quietTo: 7, digest: false, digestHour: 18, ma: 200, maWatch: true, breakeven: true, dip: 15, top: true, rsi: false, trail: 15, gain: 25, conc: 30, pfDip: 10, divChange: true, corp: true, cashIdle: 14, pieDrift: 5, pieBuy: true, pieSrc: true },
      queue: [{ at: dIn(0), title: 'Voorbeeld: PLTR +6,1% vandaag' }],
      log: [
        { at: dIn(0), title: 'Voorbeeld: PLTR +6,1% vandaag', body: 'Palantir stijgt +6,1% sinds het slot van de vorige handelsdag.', mode: 'stille uren', devices: 0 },
        { at: dIn(-1), title: 'Voorbeeld: 3 meldingen van je tracker', body: '\u2022 AVGO +5,4% vandaag \u2022 MSFT: morgen kwartaalcijfers \u2022 Je verdeling wijkt af van je doel', mode: 'bundel', devices: 2, items: 3 },
        { at: dIn(-1), title: 'Voorbeeld: PG: dividend verhoogd met 3,8%', body: 'Van 1.06 naar 1.1 per aandeel, voor jouw aantal +€ 0,03 per uitkering (bruto).', mode: 'direct', devices: 2 },
        { at: dIn(-3), title: 'Voorbeeld: Portefeuille 10,4% onder de top', body: 'Je account staat 10,4% onder de hoogste stand, stortingen en opnames niet meegeteld. Je krijgt bericht als die stand weer is bereikt.', mode: 'direct', devices: 2 },
        { at: dIn(-2), title: 'Voorbeeld: AVGO: aandelensplitsing', body: '4 nieuwe aandelen voor elk aandeel. Je aantal en de koers veranderen, de waarde van je positie niet.', mode: 'direct', devices: 2 },
        { at: dIn(-2), title: 'Voorbeeld: NVDA: morgen kwartaalcijfers', body: 'Verwachte winst per aandeel 1,31.', mode: 'direct', devices: 2 },
        { at: dIn(-5), title: 'Voorbeeld: MSFT boven 440', body: 'Je koersalarm ging af.', mode: 'direct', devices: 1 },
      ],
    },
    audit: { log: [
      { at: dIn(0), kind: 'inloggen', msg: 'ingelogd met de Trading 212-sleutel' },
      { at: dIn(0), kind: 'apparaat', msg: 'eigen code gemaakt voor iPhone/iPad' },
      { at: dIn(-1), kind: 'order', msg: 'order geplaatst: BUY AAPL' },
      { at: dIn(-3), kind: 'link', msg: 'deel-link gemaakt' },
      { at: dIn(-3), kind: 'link', msg: 'deel-link verloopt op ' + dIn(27).slice(0, 10) },
      { at: dIn(-9), kind: 'sleutel', msg: 'ingevuld of vervangen: FINNHUB_KEY' },
      { at: dIn(-12), kind: 'inloggen', msg: 'mislukte poging met een Trading 212-sleutel (1e deze keer)' },
    ] },
    devices: { master: false, current: 'demo1', devices: [
      { id: 'demo1', label: 'Mac', at: dIn(-30), seen: dIn(0), until: null },
      { id: 'demo2', label: 'iPhone/iPad', at: dIn(-12), seen: dIn(-1), until: null },
    ] },
    friend: { pct: { week: 0.0062, month: 0.0184, ytd: 0.1142, total: 0.0917 }, since: dIn(-60), generated: dIn(0), weeks: 40 },
  };
  // Op deze dag (idee 2): ruim twee jaar eerdere dagstanden van het totaal, rustig oplopend en precies aansluitend op
  // de eerste dag hierboven. Alleen het totaal: posities, weken en orders blijven zoals ze zijn.
  {
    const first = days.find((r) => r[1] === TOTAL);
    if (first) {
      const older = [];
      const d = new Date(first[0]);
      let close = first[2];
      for (let i = 0; i < 820; i++) {
        d.setDate(d.getDate() - 1);
        if (d.getDay() === 0 || d.getDay() === 6) continue;
        const r = gauss() * 0.006 + 0.0003;
        const prevClose = close / (1 + r);
        const hi = Math.max(prevClose, close) * (1 + rnd() * 0.004), lo = Math.min(prevClose, close) * (1 - rnd() * 0.004);
        older.push([iso(d), TOTAL, r2(prevClose), r2(close), r2(lo), r2(hi), r2((prevClose + close) / 2), r2(hi - lo), (hi - lo) / ((prevClose + close) / 2)]);
        close = prevClose;
      }
      days.unshift(...older.reverse());
    }
  }
  // Officieel en geruchten (js/21-nieuwsplus.js): verzonnen berichten met de vorm die de Worker levert
  const newsFlash = [
    [40 / 60, 'NVDA', 'official', true, 'Business Wire', 'Voorbeeld: Nvidia benoemt een nieuwe financieel directeur'],
    [3, 'AAPL', 'rumour', true, 'Bloomberg', 'Voorbeeld: Apple zou in gesprek zijn over de overname van een chipontwerper, zeggen ingewijden'],
    [20, 'MSFT', 'official', false, 'PR Newswire', 'Voorbeeld: Microsoft presenteert op een investeerdersconferentie'],
    [44, 'AMZN', 'rumour', false, 'Reuters', 'Voorbeeld: Amazon overweegt naar verluidt de verkoop van een dochterbedrijf'],
    [70, 'TSLA', null, true, 'Reuters', 'Voorbeeld: toezichthouder opent onderzoek naar Tesla'],
  ].map(([h, tk, kind, breaking, source, headline], k) => Object.assign({ t: now.getTime() - Number(h) * HOUR, tk, source, headline: headline + ' (geen echt nieuws)', url: '#flash-' + k }, kind ? { kind } : {}, breaking ? { breaking } : {}));
  // Geld dat stilstaat (idee 6): het vrije saldo van de laatste week, al zeven weken minstens € 100
  const cashNow = weeks.length ? { cash: weeks[weeks.length - 1].cash, at: iso(now), parts: { free: r2(weeks[weeks.length - 1].cash * 0.8), pies: r2(weeks[weeks.length - 1].cash * 0.2), orders: 0 }, idle: { since: dIn(-47) + 'T09:10:00', low: r2(weeks[weeks.length - 1].cash * 0.9) } } : null;
  // Verloop van het vrije saldo (de Worker houdt het bij elke meting bij): terug vanaf het saldo nu, langs de
  // aankopen, verkopen en stortingen hierboven, zodat de grote grafiek bij een aan- of verkoop niet springt
  if (cashNow) {
    cashSteps.sort((a, b) => a.t - b.t);
    const firstDay = days.length ? new Date(days[0][0]).getTime() - DAY : now.getTime() - 900 * DAY;
    let c = r2(cashNow.cash - sum(cashSteps.map((x) => x.d)));
    const hist = [[firstDay, c]];
    cashSteps.forEach((x) => { c = r2(c + x.d); hist.push([x.t, c]); });
    cashNow.hist = hist;
    cashNow.dep = weeks[weeks.length - 1].netDeposits;
    // Stortingen met hun tijdstip (de Worker bewaart ze uit de transactiegeschiedenis van Trading 212): vrijdagavond vóór de weekmeting
    extraDemo.ext2.deposits = cashSteps.filter((x) => x.dep).map((x) => [x.t, x.d]);
  }
  const out = Object.assign({
    ok: true, generated: iso(now), currency: 'EUR', weeks, cashNow, positionsDate: iso(now), positions, today, events, market, marketNews, newsFlash, demoNotes, demoAccounts, demoPrefs, demoViews, demoPriv,
    orders: { columns: ['time', 'ticker', 'name', 'side', 'qty', 'price', 'currency', 'fxRate', 'net', 'realised', 'feeFx', 'feeOther', 'kind'], rows: orders },
    posExtra, etf, peil: peilDemo, settings: {}, demoTrade,
    intraday: { columns: ['time', 'ticker', 'value', 'qty'], rows: intraday },
    hours: { columns: ['hour', 'ticker', 'open', 'close', 'low', 'high', 'avg'], rows: hours },
    days: { columns: ['date', 'ticker', 'open', 'close', 'low', 'high', 'avg', 'range', 'rangePct'], rows: days },
  }, extraDemo);
  DEMO_ADD.forEach((f) => f(out));
  return out;
}
// Voorbeeldgegevens van latere onderdelen: DEMO_ADD.push((d) => { … }) vult de gegevens d aan
const DEMO_ADD = [];
// Terugblikken (js/40-terugblik.js): redenen bij een paar orders, en voor het net verkochte INTC een koers die bij de verkoop past
DEMO_ADD.push((d) => {
  const R = d.orders.rows, P = d.market.prices.INTC, s = R.filter((o) => o[1] === 'INTC' && o[3] === 'SELL').pop();
  if (P && P.length && s) { const k = s[5] / P[P.length - 1][1]; d.market.prices.INTC = P.map(([day, v]) => [day, +(v * k).toFixed(2)]); }
  [['AAPL', 'Maandelijkse inleg.'], ['GOOGL', 'Waardering lager dan bij de andere grote techbedrijven.'], ['JPM', 'Goed nieuws over de rente-inkomsten.'], ['JNJ', 'Maandelijkse inleg.']].forEach(([tk, txt]) => {
    const o = R.find((x) => x[1] === tk && x[3] === 'BUY');
    if (o) d.demoNotes[tk + '|' + new Date(o[0]).getTime()] = txt;
  });
});

// ---------- Storingen in de demo (idee 58) ----------
// ?demo&storing haalt willekeurig optionele bronnen weg, ?demo&storing=finnhub,fmp kiest zelf welke en
// ?demo&storing=alle haalt ze allemaal weg. De bronstatus toont dan fouten en een paar limieten op rood.
// Zo is te zien wat elke tegel zegt als een bron ontbreekt: uitleg, nooit NaN, undefined of een lege tegel.
// tools/check-demo.mjs draait ook ?demo&storing=alle.
const DEMO_STORING = {
  fmp: (d) => { d.market = null; d.fin = {}; if (d.events) Object.assign(d.events, { earnings: [], dividends: [], lastEarnings: [] }); if (d.ext2) { delete d.ext2.earnHist; delete d.ext2.econ; } },
  finnhub: (d) => { d.research = {}; d.newsFlash = []; d.marketNews = null; },
  sec: (d) => { if (d.ext2) { delete d.ext2.filings; delete d.ext2.f13; if (d.ext2.divIn) d.ext2.divIn.sec = {}; } },
  ecb: (d) => { d.fx = null; },
  inflatie: (d) => { d.hicp = null; },
  indexen: (d) => { d.idx = null; },
  ishares: (d) => { d.etf = {}; },
};
const DEMO_STORING_NAAM = { fmp: 'Financial Modeling Prep', finnhub: 'Finnhub', sec: 'SEC EDGAR', ecb: 'ECB-wisselkoersen', inflatie: 'Eurostat (inflatie)', indexen: 'FRED (indexen)', ishares: 'iShares' };
let demoStoringSet = new Set();
function demoStoring(d, which) {
  const all = Object.keys(DEMO_STORING);
  const pick = !which ? all.filter(() => Math.random() < 0.5) : which === 'alle' ? all : which.split(',').map((x) => x.trim().toLowerCase()).filter((x) => DEMO_STORING[x]);
  demoStoringSet = new Set(pick);
  pick.forEach((k) => DEMO_STORING[k](d));
  const has = d.features && d.features.has;
  if (has) pick.forEach((k) => { if (k in has) has[k] = false; });
  console.info('Voorbeeld met storing bij: ' + (pick.join(', ') || 'geen enkele bron'));
  return d;
}
// Bronstatus (/api/status en /api/health in de demo) met de gekozen storingen erin
function demoStoringStatus(kind, S) {
  if (!demoStoringSet.size) return S;
  const now = Date.now(), at = new Date(now - 40 * 60e3).toISOString();
  const msg = (k) => 'Voorbeeld: ' + DEMO_STORING_NAAM[k] + ' gaf een fout (503)';
  if (kind === 'status') {
    S.errors = Object.fromEntries([...demoStoringSet].map((k) => [k, { msg: msg(k), at }]));
    S.tickFails = 3;
    return S;
  }
  S.sources = Object.assign({}, S.sources, Object.fromEntries([...demoStoringSet].map((k) => [k, { fails: 3, msg: msg(k), at, until: now + 55 * 60e3, next: new Date(now + 55 * 60e3).toISOString() }])));
  S.errors = Object.fromEntries([...demoStoringSet].map((k) => [k, { msg: msg(k), at }]));
  const B = S.budgets || {};
  (B.cloudflare || []).forEach((b) => { if (b.src === 'd1_read') Object.assign(b, { used: 4.6e6, pct: 0.92 }); });
  (B.sources || []).forEach((b) => { if (demoStoringSet.has(b.src) && b.limit) Object.assign(b, { used: b.limit, pct: 1 }); });
  return S;
}

// Bedrijfspagina (js/45-bedrijf-cijfers.js): kwartalen, aantal aandelen, schuld, bedrijfsacties en bestuurswissels
DEMO_ADD.push((d) => {
  const day = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
  const Y = new Date().getFullYear(), eind = [];
  for (let k = 0; eind.length < 9; k++) { const t = new Date(Date.UTC(Y, Math.floor(new Date().getMonth() / 3) * 3 - 3 * k, 0)); if (t.getTime() < Date.now() - 20 * DAY) eind.unshift(t.toISOString().slice(0, 10)); }
  Object.values(d.fin || {}).forEach((f, i) => {
    const S = f.series;
    if (!S || !S.rev || S.shr) return;
    const map = (k, fn) => ({ unit: S.rev.unit, rows: S[k].rows.map(([y, v], j) => [y, Math.round(fn(v, j))]) });
    const last = (k) => S[k].rows[S[k].rows.length - 1][1] / 4;
    const kw = (k, up) => eind.map((e, j) => [e, Math.round(last(k) * (0.82 + j * up) * (1 + ((j * 7 + i) % 4) * 0.012))]);
    f.q = { rev: kw('rev', 0.022), net: kw('net', 0.028) };
    S.shr = { unit: 'shares', rows: S.rev.rows.map(([y], j) => [y, Math.round((2 + i % 5) * 1e9 * (1 + j * (i % 3 ? -0.012 : 0.02)))]) };
    S.ocf = map('net', (v) => v * 1.25); S.capex = map('net', (v) => Math.abs(v) * 0.3); S.debt = map('rev', (v, j) => v * (0.28 - j * 0.02));
  });
  const X = d.ext2 || (d.ext2 = {});
  X.corp = [{ kind: 'split', ticker: 'NVDA', ratio: 10, day: day(-140) }, { kind: 'naam', from: 'VRB', to: 'MSFT', day: day(-200) }];
  Object.values((X.filings && X.filings.per) || {}).forEach((p, i) => {
    p.acts = [[day(-34 - i * 3), '5.02,9.01', ''], [day(-120 - i * 9), '2.01,9.01', ''], [day(-210 - i * 5), '5.02', '']];
    if (!i) p.names = [[day(-2900), 'Voorbeeld Holding Inc']];
  });
});

// Terugblikken (js/41-terugblik2.js): weekkoersen van de sectorfondsen, inflatiedata, de volglijst en hoe vaak de app open was
DEMO_ADD.push((d) => {
  const day = (n) => new Date(Date.now() - n * DAY).toLocaleDateString('sv');
  const sec = {}, opens = {};
  ['XLK', 'XLV', 'XLF', 'XLY', 'XLP', 'XLC', 'XLI', 'XLE', 'XLB', 'XLRE', 'XLU'].forEach((s, i) => {
    sec[s] = Array.from({ length: 56 }, (_, k) => [day((55 - k) * 7 + 1), +(60 + 14 * i + k * (0.25 - i * 0.03) + 2.5 * Math.sin(k / 3 + i)).toFixed(2)]);
  });
  for (let n = 0; n < 130; n++) opens[day(n)] = 1 + (n * 7) % 4;
  // INTC is verkocht en staat niet op de volglijst: de koers komt uit de terugblikgegevens. LMT krijgt een koersverloop.
  if (d.market) {
    delete d.market.prices.INTC;
    d.market.prices.LMT = d.market.prices.ASML.map(([x, v], k) => [x, +(v * (0.7 + k * 0.0006)).toFixed(2)]);
  }
  d.ext2.terug = { px: { INTC: { d: day(1), v: 25.4 } }, sec, cpi: Array.from({ length: 24 }, (_, k) => day(12 + k * 30)).reverse(), since: { ASML: day(50), LMT: day(34) } };
  d.demoOpens = opens;
});

// Jaarbrief en Voor je naasten (js/50-leren.js): een paar ingevulde antwoorden
DEMO_ADD.push((d) => {
  d.demoPrefs.jaarbrief = { [new Date().getFullYear()]: { plan: 'Elke maand inleggen en niets verkopen om het nieuws. Dat lukte, op één maand na.' } };
  d.demoPrefs.naasten = { papieren: 'In de blauwe map in de kast op zolder.' };
});

// Dividend (js/43-inkomen.js): een eenmalige uitkering, een die uitbleef en verzonnen SEC-cijfers
DEMO_ADD.push((d) => {
  const day = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10), y = new Date().getFullYear();
  d.events.received.push({ ticker: 'MSFT', date: day(61), amount: 6.55, perShare: 3, qty: 2.8 });
  const sec = (paid, net, cfo, capex, g) => ({ at: day(3), todo: [], paid: { end: day(60), v: paid }, net: { end: day(60), v: net }, cfo: { end: day(60), v: cfo }, capex: { end: day(60), v: capex }, dps: g.map((x, i) => [y - g.length + i, x]) });
  d.ext2.divIn = { exp: [{ tk: 'PG', ex: day(60), pay: day(48), eur: 0.86, ps: 1.06 }], missing: [{ tk: 'JPM', date: day(16), eur: 1.1, why: 'aangekondigd' }],
    sec: { PG: sec(9.9e9, 15.8e9, 18.6e9, 3.6e9, [0.03, 0.06, 0.08, 0.05, 0.03, 0.06, 0.05]), MSFT: sec(24e9, 101e9, 136e9, 65e9, [0.1, 0.11, 0.1, 0.1]), AAPL: sec(15.3e9, 99e9, 110e9, 11e9, [0.05, 0, 0.04, 0.04]), JNJ: sec(12e9, 15e9, 23e9, 4.6e9, [0.05, 0.05, 0.04]) } };
});

// Eigen RSS-bron en het gevoel bij je laatste orders (js/47-nieuws-orders.js)
DEMO_ADD.push((d) => {
  const t = Date.now();
  d.ext2 = Object.assign({}, d.ext2, { rss: [{ id: 'demo', u: 'https://example.com/rss', n: 'Voorbeeld: centrale bank', tk: null, at: t - HOUR, err: null,
    items: [['Centrale bank houdt de rente gelijk', 5], ['Nieuwe cijfers over de inflatie', 29]].map(([h, uur]) => ({ t: t - Number(uur) * HOUR, headline: h + ' (geen echt nieuws)', url: 'https://example.com/' + uur, summary: '' })) }] });
  d.demoPrefs.orderFeel = d.orders.rows.slice(-18).map((o, i) => [Date.parse(o[0]), o[1], o[3] === 'SELL' ? 'S' : 'B', 'rrgrb'[i % 5]]);
});

// Risico en indexfondsen (js/42-risico-fondsen.js): thema's, scenario's, een olieprijs die licht meebeweegt met de
// portefeuille, een andere samenstelling van de fondsen en een voorbeeldfonds om met de index te vergelijken
DEMO_ADD.push((d) => {
  Object.assign(d.demoPrefs, {
    eigenThemas: { AI: ['NVDA', 'MSFT', 'GOOGL', 'AVGO', 'PLTR', 'ORCL'], Chips: ['NVDA', 'AVGO', 'AMD'], Betalen: ['V', 'MA', 'JPM'] },
    eigenScen: [{ n: 'Chipcrisis en zwakke dollar', r: [['s', 'Technology', -30], ['m', 'USD', -10]] }],
  });
  // Trading 212 geeft bij elke positie een ISIN; de eerste twee letters zijn het land
  Object.values(d.posExtra).forEach((x) => { if (!x.isin) x.isin = 'US0000000000'; });
  const tot = d.days.rows.filter((r) => r[1] === TOTAL);
  let v = 68;
  d.idx.series.DCOILWTICO = tot.slice(1).map((r, i) => {
    const m = r[3] / tot[i][3] - 1;
    v *= 1 + (Math.abs(m) < 0.03 ? 1.2 * m : 0) + 0.006 * Math.sin(i * 7.3);
    return [String(r[0]).slice(0, 10), +v.toFixed(2)];
  });
  const fx = new Map(d.fx.rates.USD);
  d.demoFonds = [{ tk: 'VUAG', name: 'Vanguard S&P 500 (Acc), voorbeeld', pts: d.idx.series.SP500.filter((x) => fx.has(x[0])).map((x, i) =>
    ({ t: ymd(x[0]), v: x[1] / fx.get(x[0]) * Math.exp(0.0093 * i / 252) * (1 + 0.0008 * Math.sin(i * 5.1)) })) }];
  d.ext2.fondsNieuw = {
    SP500: { van: '14/Aug/2026', tot: '13/Nov/2026', in: [['VBA', 'VOORBEELD AI INC', 0.12], ['VBB', 'VOORBEELD BANK CORP', 0.04]], uit: [['VBC', 'VOORBEELD CABLE INC', 0.02]], groei: [['PLTR', 'PALANTIR TECHNOLOGIES INC', 0.52, 0.7], ['AVGO', 'BROADCOM INC', 1.9, 2.5]] },
    NDX: { van: '14/Aug/2026', tot: '13/Nov/2026', in: [], uit: [], groei: [['PLTR', 'PALANTIR TECHNOLOGIES INC', 1.3, 1.7]] },
  };
});

// Meldingen per apparaat, leescodes en bezoeken aan de deel-link (js/48-apparaten.js)
DEMO_ADD.push((d) => {
  const t = Date.now(), iso = (h) => new Date(t - h * 36e5).toISOString();
  Object.assign(d.demoPriv, {
    kanalen: {
      soorten: [['koers', 'Koersen en koersalarmen'], ['bedrijf', 'Cijfers, dividend, analisten en insiders'], ['nieuws', 'Nieuws'], ['geld', 'Inleg, verdeling en pies'], ['pf', 'Je hele portefeuille'], ['week', 'Weekoverzicht'], ['tracker', 'Storingen van je tracker'], ['overig', 'Overige meldingen']],
      apparaten: [{ id: 'd1', label: 'Android', uit: ['week'], stand: true }, { id: 'd2', label: 'Windows', uit: ['koers', 'nieuws'] }],
      discord: { aan: true, uit: ['tracker'], bedragen: false }, stil: 0,
    },
    apparaten: { ruim: false, lees: [
      { id: 'l1', soort: 'kort', label: 'Tablet in de keuken', bedragen: false, seen: iso(1), until: null },
      { id: 'l2', soort: 'lees', label: 'Geleende laptop', bedragen: true, seen: iso(30), until: iso(-120) },
    ] },
    bezoek: { n: 3, keer: [t - 9 * 864e5, t - 4 * 864e5, t - 20 * 36e5] },
  });
});

// Aankopen uit twee pies en een reeks losse in dezelfde minuut, met één notitie voor een hele pie (js/56-orders.js)
DEMO_ADD.push((d) => {
  const R = d.orders.rows, t = new Date(Date.now() - 4 * 864e5), p2 = (n) => String(n).padStart(2, '0');
  while (t.getDay() % 6 === 0) t.setDate(t.getDate() - 1);
  const dag = t.getFullYear() + '-' + p2(t.getMonth() + 1) + '-' + p2(t.getDate()) + 'T15:31:';
  d.positions.forEach((p, i) => {
    const X = d.posExtra[p.ticker], per = p.value / p.quantity, net = 2 + (i % 5) / 4;
    if (X && per > 0) R.push([dag + p2(i), p.ticker, p.name, 'BUY', +(net / per).toFixed(6), X.price, X.cur, X.cur === 'USD' ? 1.16 : 1, net, 0, 0, 0, 'TRADE']);
  });
  R.sort((a, b) => a[0].localeCompare(b[0]));
  const pg = R.find((o) => o[1] === 'PG' && o[0].startsWith(dag));
  if (pg) d.demoNotes['@PG|' + new Date(pg[0]).getTime()] = 'Maandelijkse inleg in mijn dividendpie.';
});

// Delen en gegevens (js/51-delen-data.js)
DEMO_ADD.push((d) => {
  const dag = (n) => { const t = new Date(Date.now() - n * 864e5); while (t.getDay() % 6 === 0) t.setDate(t.getDate() - 1); return t.toISOString().slice(0, 10); };
  const tot = d.positions.reduce((s, p) => s + p.value, 0);
  d.ext2.workerV = DD_WORKER;
  d.ext2.dagen = { ver: 'demo', berekend: [dag(40), dag(12)] };
  d.demoDagen = { gaten: [{ dag: dag(33), totaal: tot * 0.97, deel: 0.94, n: d.positions.length }, { dag: dag(75), totaal: 0, deel: 0, n: 0 }], meer: 0, log: [
    { id: 'demo1', at: dag(11) + 'T10:12:00', soort: 'gat', dagen: [dag(40), dag(12)] },
    { id: 'demo2', at: dag(20) + 'T19:40:00', soort: 'verbeterd', dagen: [dag(21)], tk: 'NVDA', oud: 12, nieuw: 1204.5, terug: dag(19) + 'T08:00:00' }] };
  d.demoDeel = [{ token: 'voorbeeld1', soort: 'bedrijf', id: 'NVDA', result: true, until: dag(-20) + 'T12:00:00' }, { token: 'voorbeeld2', soort: 'doel', id: 'huis', until: null }];
  d.demoProef = { at: dag(3) + 'T06:17:00', kopie: dag(3), ok: true, fouten: [], tabellen: { weeks: 92, positions: 2300, days: 11800, hours: 9400, orders: 64, kv: 9 } };
  d.demoJaren = [String(new Date().getFullYear() - 1)];
  d.demoPriv.friend.samen = d.positions.slice(0, 3).map((p) => ({ ticker: p.ticker, name: p.name }));
});

// Politici en insiders achteraf, vragen voor de cijfers en een zin per positie (js/53-volgen.js)
DEMO_ADD.push((d) => {
  const dag = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const tx = (tk, naam, n, type) => ({ owner: null, asset: 'Voorbeeld: ' + naam, tk, kind: 'ST', type: type || 'P', what: type === 'S' ? 'verkoop' : 'koop', date: dag(n), amount: '$1,001 - $15,000' });
  // Meldingen die pas weken na de transactie kwamen; van het laatste aandeel is geen koers bekend
  [[18, [['AMZN', 'Amazon.com Inc', 52], ['MSFT', 'Microsoft Corp', 49], ['ZZZV', 'Verzonnen Bedrijf Inc', 47]]], [60, [['GOOGL', 'Alphabet Inc', 99], ['AAPL', 'Apple Inc', 96, 'S']]]].forEach(([meld, L], i) =>
    d.ext2.congress.demoAll.push({ name: 'Anna Voorbeeld', state: 'CA11', date: dag(Number(meld)), docId: String(20039900 + i), url: 'https://disclosures-clerk.house.gov/FinancialDisclosure', tx: /** @type {any[]} */ (L).map((x) => tx(x[0], x[1], x[2], x[3])), why: null }));
  ['AMZN', 'GOOGL', 'JNJ'].forEach((tk, i) => { const r = d.research[tk]; if (r) r.insider = (r.insider || []).concat([{ name: 'Voorbeeld, F.', date: dag(105 + i * 9), code: 'P', change: 900, price: 100, shares: 5000 }]); });
  // Hetzelfde artikel bij twee aandelen
  ['NVDA', 'AVGO'].forEach((tk) => { const r = d.research[tk]; if (r) r.news = r.news.concat([{ t: Date.now() - 5 * HOUR, headline: 'Voorbeeld: chipbedrijven investeren samen in nieuwe fabriek (geen echt nieuws)', source: 'Voorbeeldbron', url: 'https://example.com/voorbeeld-chips', summary: '' }]); });
  d.demoPrefs.cijferVragen = {
    NVDA: [{ d: dag(115), v: dag(98), r: dag(98), u: 'winst per aandeel 1,21 (4,3% boven verwachting); koers na de cijfers +2,1%', q: [['Komt er een nieuwe inkoop van eigen aandelen?', 'Ja, groter dan vorig jaar.']] },
      { d: dag(10), v: dag(6), q: [['Groeit de verkoop aan datacenters nog?', ''], ['Wat zegt het bedrijf over leveringen aan China?', '']] }],
    MSFT: [{ d: dag(3), v: null, q: [['Blijft de cloud harder groeien dan 25%?', '']] }],
  };
  Object.assign(d.events.lastEarnings.find((x) => x.ticker === 'NVDA') || {}, { rev: 57.1e9, revEst: 54.9e9 });
  d.demoNotes['BRKB|000000000'] = 'Veel verschillende bedrijven in één aandeel, voor de lange termijn.';
});

// Soorten beleggingen (js/52-soorten.js): de voorbeeldportefeuille heeft zelf geen fondsen
DEMO_ADD.push((d) => {
  d.demoSoorten = [['VUAG', 'Vanguard S&P 500 (Acc)', 900], ['DGRA', 'WisdomTree US Quality Dividend Growth (Acc)', 540], ['SPY4', 'SPDR S&P 400 U.S. Mid Cap (Acc)', 210], ['IDTL', 'iShares USD Treasury Bond 20+yr (Acc)', 420],
    ['IBTA', 'iShares USD Treasury Bond 1-3yr (Acc)', 310], ['JPEA', 'iShares JP Morgan USD EM Bond (Acc)', 160], ['PHAU', 'WisdomTree Physical Gold', 260], ['WCOA', 'WisdomTree Enhanced Commodity (Acc)', 120],
  ].map(([tk, name, value]) => ({ tk, name, value }));
  d.demoPrefs.obl = { IDTL: [15.9, 4.9] };
  d.etf.EIG_DGRA = { label: 'DGRA', fund: 'WisdomTree US Quality Dividend Growth (Acc)', eigen: true, asOf: new Date(Date.now() - 12 * DAY).toISOString().slice(0, 10), count: 298, rows: [
    ['MSFT', 'MICROSOFT CORP', 'Information Technology', 7.1, 'US'], ['AAPL', 'APPLE INC', 'Information Technology', 5.2, 'US'], ['NVDA', 'NVIDIA CORP', 'Information Technology', 4.8, 'US'],
    ['KO', 'COCA-COLA', 'Consumer Staples', 3.4, 'US'], ['JNJ', 'JOHNSON & JOHNSON', 'Health Care', 3.1, 'US'], ['PG', 'PROCTER & GAMBLE', 'Consumer Staples', 2.6, 'US']] };
});

// Momenten (js/55-momenten.js): een onrustige maand in de VIX, twee eigen hoofdstukken en een dag waarop drie kleine posities
// zijn verkocht en het geld naar twee andere ging
DEMO_ADD.push((d) => {
  const day = (n) => new Date(Date.now() - n * DAY).toLocaleDateString('sv'), R = d.orders.rows;
  if (d.idx.series.VIXCLS) d.idx.series.VIXCLS = d.idx.series.VIXCLS.map(([x, v]) => [x, x > day(150) && x < day(115) ? +(v + 11).toFixed(2) : v]);
  d.demoPrefs.hoofdstukken = [{ id: 'a', n: 'Alleen losse aandelen', a: day(330), z: day(121) }, { id: 'b', n: 'Met vaste inleg', a: day(120), z: '' }];
  const dag = new Date(Date.now() - 40 * DAY);
  while (dag.getDay() % 6 === 0) dag.setDate(dag.getDate() - 1);
  const t = R.find((o) => o[0] >= dag.toLocaleDateString('sv'))[0].replace(/T\d\d:\d\d/, 'T16:05');
  [['VBA', 'Voorbeeld Textiel', 0.9, 88, 81, 84], ['VBB', 'Voorbeeld Staal', 1.4, 60, 58, 55], ['VBC', 'Voorbeeld Energie', 3, 24, 27, 33]].forEach(([tk, nm, q, koop, verkoop, nu]) => {
    const o = (at, side, p, res) => R.push([at, tk, nm, side, q, +(Number(p) * 1.12).toFixed(2), 'USD', 1.12, +(Number(q) * Number(p)).toFixed(2), res, 0.1, 0, 'TRADE']);
    o(R[0][0], 'BUY', koop, 0); o(t, 'SELL', verkoop, +(Number(q) * (Number(verkoop) - Number(koop))).toFixed(2));
    d.ext2.terug.px[tk] = { d: day(1), v: nu };
  });
  R.filter((x) => x[3] === 'BUY' && x[0] > t && x[8] > 60 && x[8] < 130).slice(0, 2).forEach((x) => { x[0] = t.replace(/T\d\d:\d\d/, 'T16:20'); });
  R.sort((x, y) => x[0].localeCompare(y[0]));
});

// Controle van je gegevens (js/54-controle.js)
DEMO_ADD.push((d) => {
  const dag = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10), uur = (h) => new Date(Date.now() - h * 36e5).toISOString().slice(0, 19);
  d.ext2.controle = { dag: dag(0), rek: { v: 12.4 }, stil: [['Samenstelling van indexfondsen', dag(38)]], boek: { at: uur(50), n: d.positions.length, fout: 0, mist: 1 }, kopie: { op: dag(0), proef: true },
    sprong: { dag: dag(1), n: d.positions.length + 9, l: [['VOW', 'koers', dag(1), 108.2, 94.6, 0.1438], ['NVDA', 'order', dag(12), 171.3, 187.9, -0.0883], ['ASML', 'koers', dag(1), 1012.4, 978.3, 0.0349]] } };
  d.demoControle = {
    delen: [['Metingen van je posities', uur(0.1)], ['Orders en stortingen', dag(0)], ['Weekmeting', dag(3)], ['Agenda met kwartaalcijfers en dividend', uur(5)], ['Marktkoersen', dag(1)], ['Onderzoek per aandeel', uur(9)], ['Wisselkoersen', uur(9)],
      ['Pies van Trading 212', uur(9)], ['Samenstelling van indexfondsen', dag(38), true], ['Reservekopie', dag(0)]].map(([naam, op, laat]) => ({ naam, op, laat: !!laat })),
    schrijf: { dag: dag(0), n: 41230, w: { intraday: 19840, 'kv:data_core': 5310, hours: 4920, 'kv:cf_usage': 3880, ext_prices: 3100, 'kv:rs_': 1460, 'kv:market_cache': 1220, days: 640, 'kv:src_hist': 410 },
      hist: Array.from({ length: 9 }, (_, i) => [dag(9 - i), [52100, 54800, 18200, 12400, 55900, 57300, 53600, 56100, 54400][i], { intraday: 26000 }]), plan: 'gratis', limiet: 1e5 },
  };
  if (d.ext2.f13) d.ext2.f13.updated = dag(12);   // ouder dan verwacht: het bolletje achter de kop
});
