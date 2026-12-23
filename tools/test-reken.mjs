// Tests voor het rekenwerk en de opmaak van getallen, met bekende antwoorden.
// De site bestaat uit gewone scripts die één bereik delen; losse functies zijn daardoor niet uit Node te
// importeren. Daarom draaien deze tests in de pagina zelf (?demo, zonder netwerk), waar alle functies bestaan.
// Zo blijft de code waar hij staat (AGENTS.md: niets verplaatsen) en wordt toch precies gerekend.
//
// Wat getest wordt:
//   XIRR, TWR, drawdown, risicoklasse (srri), samenhang (correlatie), kwantiel,
//   Monte Carlo (mcSimulate), box 3, het geschiedenismodel (histModel), eigenschappen met 500 willekeurige gevallen (XIRR, TWR, FIFO, vrij saldo door de tijd) en de opmaakhulpjes eur, seur, spct, spct1, money, PCT0, P1, esc en tpl.
//
// Draaien: node tools/test-reken.mjs
//          node tools/test-reken.mjs --alles    ook de geslaagde tests tonen
import { serveDocs, playwright, openSite, realErrors } from './lib-browser.mjs';

const showAll = process.argv.includes('--alles');
const { chromium } = playwright();
const { base, close } = await serveDocs();
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const { page, ctx, errors } = await openSite(browser, base, { size: 'desktop', theme: 'light' });

// Het geschiedenismodel laadt lui (alleen Analyse heeft het nodig): eerst inladen
await page.evaluate(() => Promise.all(Object.keys(VIEW_SCRIPTS).map(loadViewScripts)));

const results = await page.evaluate(() => {
  // Bij een mislukte saldotest de gegevens van dat geval meegeven, zodat het na te rekenen is
  globalThis.SALDO_DEBUG = true;
  const out = [];
  const near = (a, b, eps) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= (eps == null ? 1e-9 : eps);
  // Intl zet een vast spatieteken tussen munt en getal; voor het vergelijken maken we dat een gewone spatie
  const nb = (v) => (typeof v === 'string' ? v.replace(/[\u00a0\u202f\u2060]/g, ' ').replace(/\s+/g, ' ') : v);
  const T = (naam, got, want, eps) => {
    const ok = typeof want === 'number' && typeof got === 'number' ? near(got, want, eps) : JSON.stringify(nb(got)) === JSON.stringify(nb(want));
    out.push({ naam, ok, got: String(got), want: String(want) });
  };
  const OK = (naam, cond, uitleg) => out.push({ naam, ok: !!cond, got: cond ? 'ja' : 'nee', want: uitleg || 'ja' });
  // Overgeslagen: de voorbeeldgegevens hebben hier niet genoeg voor. Geen fout, wel een melding.
  const SKIP = (naam, waarom) => out.push({ naam, ok: true, skip: waarom, got: '-', want: '-' });

  // ================= XIRR (geldgewogen rendement) =================
  const Y = YEAR_MS;
  T('xirr: 1000 inleg, 1100 na een jaar = 10% per jaar', xirrOf([{ t: 0, v: -1000 }, { t: Y, v: 1100 }]), 0.10, 1e-6);
  T('xirr: 1000 inleg, 1210 na twee jaar = 10% per jaar', xirrOf([{ t: 0, v: -1000 }, { t: 2 * Y, v: 1210 }]), 0.10, 1e-6);
  T('xirr: verlies, 1000 inleg en 900 na een jaar = −10%', xirrOf([{ t: 0, v: -1000 }, { t: Y, v: 900 }]), -0.10, 1e-6);
  // Meerdere stortingen: de netto contante waarde bij het gevonden rendement hoort nul te zijn
  const flows = [{ t: 0, v: -1000 }, { t: Y / 2, v: -500 }, { t: Y, v: 1650 }];
  const r3 = xirrOf(flows);
  const npv = (r) => flows.reduce((s, x) => s + x.v / Math.pow(1 + r, (x.t - flows[0].t) / Y), 0);
  OK('xirr: meerdere stortingen geven netto contante waarde nul', Math.abs(npv(r3)) < 1e-4, 'npv ≈ 0 (' + npv(r3).toFixed(8) + ')');
  T('xirr: alleen stortingen (geen opbrengst) kan niet', xirrOf([{ t: 0, v: -100 }, { t: Y, v: -100 }]), null);
  T('xirr: één stroom kan niet', xirrOf([{ t: 0, v: -100 }]), null);
  T('xirr: lege lijst kan niet', xirrOf([]), null);
  T('xirr: NaN-stromen worden overgeslagen', xirrOf([{ t: 0, v: -1000 }, { t: Y / 2, v: NaN }, { t: Y, v: 1100 }]), 0.10, 1e-6);

  // ================= TWR (tijdgewogen rendement) =================
  T('perYear: 21% over twee jaar is 10% per jaar', perYear(0.21, 2), 0.1, 1e-12);
  T('perYear: onder een jaar geeft niets', perYear(0.21, 0.5), null);
  const tw = accountTwr();
  if (tw) {
    // Zelfde som, los nagerekend: stortingen tellen niet als rendement
    const W = M.weeks.filter((w) => isNum(w.accountValue));
    let idx = 1;
    W.slice(1).forEach((w, i) => {
      const prev = W[i].accountValue, dep = isNum(w.newDeposits) ? w.newDeposits : 0;
      if (prev > 0) { const r = (w.accountValue - dep) / prev - 1; if (Math.abs(r) < 0.5) idx *= 1 + r; }
    });
    const last = W[W.length - 1];
    if (last.accountValue > 0 && M.accountNow > 0) { const r = M.accountNow / last.accountValue - 1; if (Math.abs(r) < 0.5) idx *= 1 + r; }
    T('twr account: gelijk aan de los nagerekende reeks', tw.total, idx - 1, 1e-12);
    OK('twr account: periode is een positief aantal jaren', tw.years > 0, '> 0');
  } else SKIP('twr account', 'te weinig weekmetingen in de voorbeeldgegevens');
  const ts = twrSeries(TOTAL);
  OK('twr reeks: begint op 1', ts.length > 1 && ts[0].v === 1, 'eerste waarde 1');
  OK('twr reeks: index is het product van de dagrendementen', (() => {
    let p = 1; ts.forEach((x) => { if (isNum(x.r)) p *= 1 + x.r; });
    return Math.abs(p - ts[ts.length - 1].v) < 1e-9;
  })(), 'product klopt');
  OK('twr reeks: eerste dag heeft geen rendement', ts[0].r === null, 'null');

  // ================= Drawdown (grootste daling vanaf een top) =================
  const D = drawdownModel(TOTAL);
  if (D) {
    let peak = -Infinity, worst = 0;
    twrSeries(TOTAL).forEach((p) => { peak = Math.max(peak, p.v); worst = Math.min(worst, p.v / peak - 1); });
    T('drawdown: gelijk aan de los nagerekende grootste daling', D.maxDd, worst, 1e-12);
    OK('drawdown: nooit positief', D.maxDd <= 0 && D.dd.every((x) => x.v <= 1e-12), '≤ 0');
    OK('drawdown: huidige daling niet erger dan de grootste', D.cur >= D.maxDd - 1e-12, 'cur ≥ maxDd');
    OK('drawdown: langste periode onder de top is een geheel aantal dagen', Number.isInteger(D.longest) && D.longest >= 0, 'geheel getal');
  } else SKIP('drawdown', 'te weinig dagen metingen in de voorbeeldgegevens');

  // ================= Risicoklasse (SRRI, CESR/10-673) =================
  [[0, 1], [0.004, 1], [0.005, 2], [0.0199, 2], [0.02, 3], [0.049, 3], [0.05, 4], [0.0999, 4], [0.10, 5], [0.1499, 5], [0.15, 6], [0.2499, 6], [0.25, 7], [1.5, 7]]
    .forEach(([vol, cls]) => T('srri: beweeglijkheid ' + vol + ' is klasse ' + cls, srri(vol), cls));
  T('srri: zonder beweeglijkheid geen klasse', srri(null), null);
  T('srri: NaN geeft geen klasse', srri(NaN), null);

  // ================= Kwantiel en spreidingsmaten =================
  T('kwantiel: midden van 1,2,3,4 is 2,5', quantile([1, 2, 3, 4], 0.5), 2.5);
  T('kwantiel: 0 geeft de laagste', quantile([3, 1, 2], 0), 1);
  T('kwantiel: 1 geeft de hoogste', quantile([3, 1, 2], 1), 3);
  T('kwantiel: lege lijst geeft niets', quantile([], 0.5), null);
  T('gemiddelde van 1..4', mean([1, 2, 3, 4]), 2.5);
  T('gemiddelde van niets', mean([]), null);
  T('standaardafwijking (steekproef) van 2,4,4,4,5,5,7,9', stdev([2, 4, 4, 4, 5, 5, 7, 9]), 2.13808993529939, 1e-12);
  T('standaardafwijking: één waarde geeft niets', stdev([5]), null);

  // ================= Samenhang (correlatie en beta) =================
  const tk = (M.companies.find((c) => statsFor(c.tk).corr != null) || {}).tk;
  if (tk) {
    const s = statsFor(tk);
    const tm = new Map(dailyReturns(TOTAL).map((d) => [dayKey(d.t), d.pct]));
    const pairs = dailyReturns(tk).map((d) => [d.pct, tm.get(dayKey(d.t))]).filter((p) => isNum(p[1]));
    const mx = mean(pairs.map((p) => p[0])), my = mean(pairs.map((p) => p[1]));
    let sxy = 0, sxx = 0, syy = 0;
    pairs.forEach(([x, y]) => { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; });
    T('correlatie ' + tk + ': gelijk aan de los nagerekende Pearson', s.corr, sxy / Math.sqrt(sxx * syy), 1e-12);
    T('beta ' + tk + ': gelijk aan covariantie gedeeld door variantie', s.beta, sxy / syy, 1e-12);
    OK('correlatie ligt tussen −1 en 1', s.corr >= -1 && s.corr <= 1, '−1…1');
  } else SKIP('correlatie', 'geen positie met genoeg dagen in de voorbeeldgegevens');
  T('correlatie van de hele portefeuille met zichzelf wordt niet gegeven', statsFor(TOTAL).corr, null);
  T('corrText: 0,8 is sterk', corrText(0.8, 99).split(' ')[0], 'sterk');
  T('corrText: 0,5 is matig', corrText(0.5, 99).split(' ')[0], 'matig');
  T('corrText: 0,2 is zwak', corrText(0.2, 99).split(' ')[0], 'zwak');
  T('corrText: 0 is geen', corrText(0, 99).split(' ')[0], 'geen');
  T('corrText: −0,5 is tegengesteld', corrText(-0.5, 99).split(' ')[0], 'tegengesteld');

  // ================= Monte Carlo (mcSimulate) =================
  // Zonder beweeglijkheid is de uitkomst de gewone samengestelde groei: dat is de bekende waarde.
  const mc1 = mcSimulate({ seed: 1, start: 1000, monthly: 0, months: 12, mu: 0.07, sigma: 0, runs: 10, targets: [] });
  T('monte carlo: zonder beweeglijkheid 1000 euro naar 1070 na een jaar', mc1.band[mc1.band.length - 1].p50, 1070, 1e-6);
  T('monte carlo: band houdt elke drie maanden een punt', mc1.band.length, 5);
  T('monte carlo: start staat vooraan', mc1.band[0].p50, 1000, 1e-9);
  OK('monte carlo: zonder beweeglijkheid liggen p10, p50 en p90 gelijk',
    near(mc1.band[4].p10, mc1.band[4].p90, 1e-6), 'p10 = p90');
  const mc2 = mcSimulate({ seed: 2, start: 0, monthly: 100, months: 24, mu: 0, sigma: 0, runs: 5, targets: [] });
  T('monte carlo: alleen inleg van 100 per maand geeft 2400 na twee jaar', mc2.band[mc2.band.length - 1].p50, 2400, 1e-6);
  const mc3 = mcSimulate({ seed: 3, start: 1000, monthly: 0, months: 12, mu: 0.07, sigma: 0, runs: 10,
    targets: [{ name: 'haalbaar', amount: 1050, share: 1, month: 12 }, { name: 'onhaalbaar', amount: 5000, share: 1, month: 12 }] });
  T('monte carlo: haalbaar doel krijgt kans 1', mc3.probs[0], 1);
  T('monte carlo: onhaalbaar doel krijgt kans 0', mc3.probs[1], 0);
  const mc4a = mcSimulate({ seed: 42, start: 1000, monthly: 50, months: 60, mu: 0.07, sigma: 0.18, runs: 300, targets: [] });
  const mc4b = mcSimulate({ seed: 42, start: 1000, monthly: 50, months: 60, mu: 0.07, sigma: 0.18, runs: 300, targets: [] });
  T('monte carlo: zelfde beginwaarde geeft precies dezelfde uitkomst', mc4a.band[20].p50, mc4b.band[20].p50, 0);
  OK('monte carlo: p10 ≤ p50 ≤ p90 in elk punt', mc4a.band.every((b) => b.p10 <= b.p50 + 1e-9 && b.p50 <= b.p90 + 1e-9), 'oplopend');
  OK('monte carlo: met beweeglijkheid lopen p10 en p90 uiteen', mc4a.band[20].p90 > mc4a.band[20].p10, 'spreiding');

  // ================= Box 3 =================
  // Elk jaar zijn eigen bedragen; wat je zelf bewaarde gaat voor
  const prefsWas = JSON.stringify(userPrefs().box3 || null);
  const metPrefs = (b, Y) => { const P = userPrefs(), was = P.box3; P.box3 = b; const r = box3Params(Y); if (was === undefined) delete P.box3; else P.box3 = was; return r; };
  T('box 3 2025: heffingsvrij vermogen', metPrefs(undefined, 2025).hv, 57684, 0);
  T('box 3 2025: forfait', metPrefs(undefined, 2025).forfait, 5.88, 0);
  T('box 3 2026: heffingsvrij vermogen', metPrefs(undefined, 2026).hv, 59357, 0);
  T('box 3 2026: forfait', metPrefs(undefined, 2026).forfait, 6, 0);
  T('box 3 2027: heffingsvrij vermogen', metPrefs(undefined, 2027).hv, 60280, 0);
  T('box 3: een later jaar neemt het laatst bekende jaar', metPrefs(undefined, 2031).hv, 60280, 0);
  T('box 3: oude bewaarde standaardwaarde houdt het nieuwe bedrag niet tegen', metPrefs({ forfait: 6, hv: 57684, tarief: 36, hvRes: 1800 }, 2026).hv, 59357, 0);
  T('box 3: zelf aangepast bedrag van vroeger blijft gelden', metPrefs({ forfait: 6, hv: 50000, tarief: 36, hvRes: 1800 }, 2026).hv, 50000, 0);
  T('box 3: eigen bedrag geldt voor zijn jaar', metPrefs({ jaar: { 2026: { hv: 51000 } } }, 2026).hv, 51000, 0);
  T('box 3: en niet voor een ander jaar', metPrefs({ jaar: { 2026: { hv: 51000 } } }, 2025).hv, 57684, 0);
  OK('box 3: voorkeuren terug zoals ze waren', JSON.stringify(userPrefs().box3 || null) === prefsWas, 'gelijk');
  const bp = box3Params();
  OK('box 3: standaardwaarden zijn gevuld', isNum(bp.forfait) && isNum(bp.hv) && isNum(bp.tarief) && isNum(bp.hvRes), 'getallen');
  const jaar = box3Years().find((y) => box3Compare(y)) || box3Years()[0];
  const B = box3Compare(jaar);
  if (B) {
    const p = B.p;
    T('box 3 ' + jaar + ': forfaitaire heffing los nagerekend', B.nowTax, Math.max(0, B.start - p.hv) * p.forfait / 100 * p.tarief / 100, 1e-9);
    T('box 3 ' + jaar + ': heffing over werkelijk rendement los nagerekend', B.newTax, Math.max(0, B.actual - p.hvRes) * p.tarief / 100, 1e-9);
    T('box 3 ' + jaar + ': werkelijk rendement is eind − begin − stortingen', B.actual, B.end - B.start - B.dep, 1e-9);
    OK('box 3: heffing is nooit negatief', B.nowTax >= 0 && B.newTax >= 0, '≥ 0');
    // Met fiscaal partner verdubbelt het heffingsvrije vermogen
    anState.b3Partner = true;
    const B2 = box3Compare(jaar);
    anState.b3Partner = false;
    T('box 3: met partner verdubbelt het heffingsvrije vermogen', B2.nowTax, Math.max(0, B.start - p.hv * 2) * p.forfait / 100 * p.tarief / 100, 1e-9);
    OK('box 3: met partner is de heffing niet hoger', B2.nowTax <= B.nowTax + 1e-9, '≤ zonder partner');
  } else SKIP('box 3', 'geen jaar met begin- en eindstand in de voorbeeldgegevens');

  // ================= Eigenschappen met willekeurige gevallen (idee 60) =================
  // Een vaste reeks willekeurige orders en koersen (zaadwaarde ZAAD, dus een fout is herhaalbaar). Per eigenschap
  // komt hooguit het eerste mislukte geval in de uitvoer, met het nummer om het na te rekenen.
  const ZAAD = 20261124, GEVALLEN = 500;
  const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const sign = (x) => (x > 1e-9 ? 1 : x < -1e-9 ? -1 : 0);
  const geen = (v) => v === undefined || (typeof v === 'number' && !isFinite(v));
  const eigenschap = (naam, fn) => {
    let fout = null;
    for (let i = 0; i < GEVALLEN && !fout; i++) {
      try { const r = fn(rng(ZAAD + i * 7919), i); if (r !== true) fout = 'geval ' + i + ': ' + r; }
      catch (e) { fout = 'geval ' + i + ': ' + (e && e.message || e); }
    }
    out.push({ naam: naam + ' (' + GEVALLEN + ' gevallen)', ok: !fout, got: fout || 'alles klopt', want: 'alles klopt' });
  };
  const echtM = M;
  try {
    // Weekstanden: een koers per week (stappen tot ±8%) en stortingen die tegen die koers stukken kopen
    const weekReeks = (R) => {
      const WK = 7 * DAY, n = 3 + Math.floor(R() * 150), t0 = Date.now() - (n + 1) * WK;
      let p = 10 + R() * 90, units = 0, inleg = 0;
      const weeks = [], prices = [];
      const geenStort = R() < 0.25;
      for (let i = 0; i < n; i++) {
        if (i) p *= 1 + (R() - 0.5) * 0.16;
        const dep = i === 0 ? 100 + R() * 5000 : !geenStort && R() < 0.3 ? Math.round(R() * 2000) : 0;
        units += dep / p; inleg += dep;
        prices.push(p);
        weeks.push({ t: t0 + i * WK, accountValue: units * p, newDeposits: i ? dep : null });
      }
      return { weeks, prices, inleg, eind: units * p, geenStort };
    };
    eigenschap('xirr: zelfde teken als het resultaat (eind − inleg), nooit NaN', (R) => {
      const w = weekReeks(R);
      M = { weeks: w.weeks, weeksNow: w.weeks, accountNow: w.eind };
      const f = accountFlows(), x = xirrOf(f);
      if (geen(x)) return 'xirr is ' + x;
      const res = w.eind - w.inleg;
      if (Math.abs(res) < 0.01 * w.inleg) return true;   // vrijwel nul: teken zegt dan niets
      return x === null ? 'geen xirr bij resultaat ' + res.toFixed(2) : sign(x) === sign(res) || 'xirr ' + x + ' bij resultaat ' + res.toFixed(2);
    });
    eigenschap('twr: gelijk aan het koersrendement, wat je ook stort; zonder stortingen zelfde teken als het resultaat', (R) => {
      const w = weekReeks(R);
      M = { weeks: w.weeks, weeksNow: w.weeks, accountNow: w.eind };
      const tw = accountTwr();
      if (!tw || geen(tw.total)) return 'twr is ' + (tw && tw.total);
      const koers = w.prices[w.prices.length - 1] / w.prices[0] - 1;
      if (Math.abs(tw.total - koers) > 1e-9) return 'twr ' + tw.total + ', koersrendement ' + koers;
      if (w.geenStort && Math.abs(w.eind - w.inleg) > 1e-6 && sign(tw.total) !== sign(w.eind - w.inleg)) return 'teken twr ' + tw.total + ' tegen resultaat ' + (w.eind - w.inleg);
      return true;
    });
    // Orders: aankopen tegen wisselende prijzen en verkopen van hooguit wat je hebt; soms alles verkopen
    const orderReeks = (R) => {
      const n = 1 + Math.floor(R() * 40), t0 = Date.now() - 400 * DAY;
      const list = [];
      let held = 0, p = 20 + R() * 200;
      const zelfdePrijs = R() < 0.2;
      for (let i = 0; i < n; i++) {
        if (!zelfdePrijs) p *= 1 + (R() - 0.5) * 0.3;
        const t = t0 + i * DAY * (1 + Math.floor(R() * 5));
        if (held > 1e-6 && R() < 0.3) {
          const qty = R() < 0.3 ? held : Math.round(held * R() * 1e6) / 1e6;
          if (qty > 0) { list.push({ t, side: 'SELL', qty, price: p, cur: 'USD', net: qty * p, kind: 'TRADE' }); held -= qty; }
        } else {
          const qty = Math.round((0.01 + R() * 10) * 1e6) / 1e6;
          list.push({ t, side: 'BUY', qty, price: p, cur: 'USD', net: qty * p * (1 + R() * 0.002), kind: 'TRADE' });
          held += qty;
        }
      }
      if (R() < 0.25 && held > 0) { list.push({ t: t0 + 300 * DAY, side: 'SELL', qty: held, price: p, cur: 'USD', net: held * p, kind: 'TRADE' }); held = 0; }
      return { list, held, zelfdePrijs };
    };
    // Los nagerekend: een rij aankopen, verkopen nemen de oudste eerst
    const fifoRef = (list) => {
      const q = [];
      list.forEach((x) => {
        if (x.side === 'BUY') q.push({ left: x.qty, per: x.net / x.qty });
        else { let rest = x.qty; while (rest > 1e-12 && q.length) { const take = Math.min(q[0].left, rest); q[0].left -= take; rest -= take; if (q[0].left <= 1e-12) q.shift(); } }
      });
      return { qty: sum(q.map((o) => o.left)), cost: sum(q.map((o) => o.left * o.per)) };
    };
    eigenschap('lotsModel: FIFO gelijk aan een losse berekening, aantallen kloppen, nooit NaN', (R) => {
      const o = orderReeks(R);
      M = { tx: { byTk: new Map([['PROEF', o.list]]) } };
      const L = lotsModel({ tk: 'PROEF' });
      if (!L) return 'geen model bij ' + o.list.length + ' orders';
      for (const k of ['sold', 'totQty', 'totNet', 'openQty', 'fifoCost', 'avgEur', 'fifoEur']) if (geen(L[k])) return k + ' is ' + L[k];
      const ref = fifoRef(o.list);
      if (Math.abs(L.openQty - o.held) > 1e-6) return 'aantal ' + L.openQty + ', verwacht ' + o.held;
      if (Math.abs(L.fifoCost - ref.cost) > 1e-6 * Math.max(1, ref.cost)) return 'FIFO-kostprijs ' + L.fifoCost + ', los nagerekend ' + ref.cost;
      if (L.fifoCost < -1e-9 || L.fifoCost > L.totNet + 1e-6) return 'FIFO-kostprijs ' + L.fifoCost + ' buiten 0…' + L.totNet;
      // Alles verkocht: van geen van beide methoden blijft kostprijs over
      if (o.held <= 1e-9 && (Math.abs(L.fifoCost) > 1e-6 || L.fifoEur !== null)) return 'alles verkocht, toch FIFO-kostprijs ' + L.fifoCost;
      // Elke aankoop tegen dezelfde prijs per stuk: beide methoden geven dezelfde kostprijs per stuk
      const perStuk = o.list.filter((x) => x.side === 'BUY').map((x) => x.net / x.qty);
      if (o.held > 1e-6 && Math.max(...perStuk) - Math.min(...perStuk) < 1e-9 && Math.abs(L.fifoEur - L.avgEur) > 1e-6) return 'zelfde prijs, toch FIFO ' + L.fifoEur + ' en gemiddeld ' + L.avgEur;
      return true;
    });
  } finally { M = echtM; }

  // ================= Vrij saldo door de tijd (cashModel, idee 25) =================
  // Willekeurige aankopen, verkopen en stortingen over 10 weken met vaste koersen. Dan geldt: de lijn beleggingen plus
  // vrij saldo springt niet bij een aan- of verkoop, het saldo komt nooit onder nul, en een storting is wel een sprong.
  // M wordt tijdelijk vervangen door de verzonnen gegevens en daarna teruggezet.
  {
    const KEYS = ['cash', 'cashAt', 'cashHist', 'tx', 'deposits', 'weeks', 'lastT', '_cash'];
    const keep = Object.fromEntries(KEYS.map((k) => [k, M[k]]));
    const W7 = 7 * DAY, t0 = Date.UTC(2026, 0, 5, 9);
    const geval = (r, metTijd, metVerloop) => {
      const ev = [];   // { t, kind: 'dep'|'buy'|'sell', v }
      let cash = 0, inv = 0;
      ev.push({ t: t0, kind: 'dep', v: 1000 }); cash = 1000;
      for (let i = 1; i < 60; i++) {
        const t = t0 + i * DAY + Math.floor(r() * 8) * HOUR + 30 * 60000;
        const x = r();
        if (x < 0.12) { const v = Math.round(50 + r() * 450); ev.push({ t, kind: 'dep', v }); cash += v; }
        else if (x < 0.55 && cash > 10) { const v = Math.round(cash * (0.2 + r() * 0.8) * 100) / 100; ev.push({ t, kind: 'buy', v }); cash -= v; inv += v; }
        else if (x < 0.8 && inv > 10) { const v = Math.round(inv * (0.1 + r() * 0.6) * 100) / 100; ev.push({ t, kind: 'sell', v }); cash += v; inv -= v; }
      }
      const end = t0 + 62 * DAY;
      const state = (t) => { let c = 0, iv = 0, nd = 0; ev.forEach((e) => { if (e.t <= t) { if (e.kind === 'dep') { c += e.v; nd += e.v; } else if (e.kind === 'buy') { c -= e.v; iv += e.v; } else { c += e.v; iv -= e.v; } } }); return { c, iv, nd }; };
      const weeks = [];
      for (let t = t0 + 5 * DAY; t < end; t += W7) { const st = state(t); weeks.push({ t, cash: Math.round(st.c * 100) / 100, netDeposits: st.nd }); }
      const trades = ev.filter((e) => e.kind !== 'dep').map((e) => ({ t: e.t, net: e.v, side: e.kind === 'sell' ? 'SELL' : 'BUY' }));
      Object.assign(M, {
        cash: Math.round(state(end).c * 100) / 100, cashAt: end, lastT: end, weeks,
        tx: { has: true, trades, list: trades, byTk: new Map() },
        deposits: metTijd ? ev.filter((e) => e.kind === 'dep').map((e) => ({ t: e.t, v: e.v })) : [],
        // Met het verloop van de Worker: elke verandering van het saldo (oplopend in tijd, zoals deriveModel het zet)
        cashHist: metVerloop ? ev.map((e) => ({ t: e.t, c: Math.round(state(e.t).c * 100) / 100 })) : [],
      });
      delete M._cash;
      const K = cashModel();
      if (!K) return 'geen model';
      const line = (t) => state(t).iv + K.at(t);
      for (const e of ev) {
        if (e.t === t0) continue;
        const jump = line(e.t + 1) - line(e.t - 1);
        if (e.kind !== 'dep' && Math.abs(jump) > 0.02) return e.kind + ' op dag ' + Math.round((e.t - t0) / DAY) + ' geeft een sprong van ' + jump.toFixed(2) + (globalThis.SALDO_DEBUG ? ' ' + JSON.stringify({ e, voor: K.at(e.t - 1), na: K.at(e.t + 1), echt: [state(e.t - 1).c, state(e.t + 1).c], weeks: weeks.map((w) => [Math.round((w.t - t0) / DAY), w.cash]), ev: ev.map((x) => [((x.t - t0) / DAY).toFixed(2), x.kind, x.v]).slice(0, 40) }) : '');
        if (e.kind === 'dep' && metTijd && Math.abs(jump - e.v) > 0.02) return 'storting van ' + e.v + ' geeft een sprong van ' + jump.toFixed(2);
      }
      for (let t = t0 - DAY; t <= end; t += 3 * HOUR) if (K.at(t) < 0) return 'saldo onder nul op ' + new Date(t).toISOString();
      if (metTijd) for (let t = t0; t <= end; t += 5 * HOUR) { const d = K.at(t) - state(t).c; if (Math.abs(d) > 0.02) return 'saldo wijkt ' + d.toFixed(2) + ' af op ' + new Date(t).toISOString(); }
      // Zonder tijdstippen van stortingen: na de eerste weekmeting komt elke storting ergens terug als sprong, samen
      // even groot (daarvoor rekent het model terug langs de orders en blijft wat over is als beginsaldo staan)
      if (!metTijd) { const a = weeks[0].t; const tot = line(end) - line(a); const want = state(end).nd - state(a).nd; if (Math.abs(tot - want) > 0.05) return 'na de eerste weekmeting ' + tot.toFixed(2) + ' tegenover gestort ' + want; }
      return true;
    };
    try {
      eigenschap('saldoverloop met stortingen met tijdstip: geen sprong bij aan- en verkoop, storting wel', (r) => geval(r, true, false));
      eigenschap('saldoverloop zonder tijdstip van stortingen: geen sprong bij aan- en verkoop, nooit onder nul', (r) => geval(r, false, false));
      eigenschap('saldoverloop met het verloop van de Worker', (r) => geval(r, true, true));
    } finally {
      KEYS.forEach((k) => { if (keep[k] === undefined) delete M[k]; else M[k] = keep[k]; });
      delete M._cash; if (keep._cash !== undefined) M._cash = keep._cash;
    }
  }

  // ================= Geschiedenismodel (bouwsteen fase 3) =================
  {
    const H = histModel();
    if (H && H.t.length) {
      const totMap = new Map((M.days.get(TOTAL) || []).map((d) => [d.t, d.close]));
      let wBad = null, vBad = null;
      H.t.forEach((t, k) => {
        if (!(H.total[k] > 0)) return;
        const ws = H.tk.reduce((a, tk) => a + (histWeight(H, tk, k) || 0), 0);
        if (Math.abs(ws - 1) > 1e-9 && !wBad) wBad = new Date(t).toISOString().slice(0, 10) + ': ' + ws;
        const tv = totMap.get(t);
        if (isNum(tv) && Math.abs(tv - H.total[k]) > 0.05 * H.tk.length && !vBad) vBad = new Date(t).toISOString().slice(0, 10) + ': posities ' + H.total[k] + ', totaal ' + tv;
      });
      OK('geschiedenis: gewichten tellen elke dag op tot 100%', !wBad, wBad || 'elke dag 1');
      OK('geschiedenis: waarde per dag gelijk aan de totaalreeks', !vBad, vBad || 'gelijk');
      OK('geschiedenis: geen NaN', H.total.every((x) => isNum(x)), 'getallen');
    } else SKIP('geschiedenismodel', 'geen dagstanden per positie in de voorbeeldgegevens');
    // Klein geval met de hand: twee aankopen en een verkoop
    const D = 864e5, d0 = Date.UTC(2026, 0, 5);
    const G = histCompute({ pos: { A: [[d0, 100], [d0 + D, 110], [d0 + 2 * D, 60]], B: [[d0 + D, 90], [d0 + 2 * D, 140]] },
      ord: [[d0 + 3600e3, 'A', 'BUY', 2, 100], [d0 + D + 3600e3, 'B', 'BUY', 1, 90], [d0 + 2 * D + 3600e3, 'A', 'SELL', 1, 55]], dayMs: D });
    T('geschiedenis: dagen', G.t.length, 3);
    T('geschiedenis: totaal per dag', JSON.stringify(G.total), JSON.stringify([100, 200, 200]));
    T('geschiedenis: aantal A na de verkoop', G.q.A[2], 1);
    T('geschiedenis: inleg A na de verkoop (100 − 55)', G.i.A[2], 45);
    T('geschiedenis: B nog niet in bezit op dag 1', G.v.B[0], null);
    T('geschiedenis: gewicht B op dag 3', histWeight(G, 'B', 2), 0.7, 1e-12);
  }

  // ================= Opmaak van getallen =================
  // Deze hulpjes staan in docs/js/01-basis.js (eur, seur, spct, spct1, P1, P2, N2, NI),
  // 05-portefeuille.js (money) en 09-weergaven.js (PCT0). Zie tools/README.md voor de tabel.
  const hadHide = hideAmounts;
  hideAmounts = false;
  T('eur: NaN geeft een streepje', eur(NaN), '–');
  T('eur: null geeft een streepje', eur(null), '–');
  T('eur: undefined geeft een streepje', eur(undefined), '–');
  T('eur: Infinity geeft een streepje', eur(Infinity), '–');
  T('eur: tekst geeft een streepje', eur('1000'), '–');
  T('eur: nul', eur(0), '€ 0,00');
  T('eur: min nul toont geen minteken', eur(-0), '€ 0,00');
  T('eur: afronden op centen', eur(1234.567), '€ 1.234,57');
  T('eur: negatief bedrag', eur(-12.5), '€ -12,50');
  T('eur: miljard blijft leesbaar', eur(1e9), '€ 1.000.000.000,00');
  OK('eur: heel groot getal geeft geen fout', /^€\s[\d.]+,\d\d$/.test(eur(1e15)), 'getal met centen (' + eur(1e15).slice(0, 24) + '…)');
  T('seur: positief krijgt een plus', seur(2.5).replace(/⁠/g, ''), '+€ 2,50');
  T('seur: negatief krijgt een minteken', seur(-2.5).replace(/⁠/g, ''), '−€ 2,50');
  T('seur: nul krijgt geen teken', seur(0).replace(/⁠/g, ''), '€ 0,00');
  T('seur: min nul krijgt geen teken', seur(-0).replace(/⁠/g, ''), '€ 0,00');
  T('seur: NaN geeft een streepje', seur(NaN), '–');
  T('spct: 12,34%', spct(0.1234).replace(/⁠/g, ''), '+12,34%');
  T('spct: negatief', spct(-0.005).replace(/⁠/g, ''), '−0,50%');
  T('spct: nul', spct(0).replace(/⁠/g, ''), '0,00%');
  T('spct: NaN geeft een streepje', spct(NaN), '–');
  T('spct1: één decimaal', spct1(0.1234).replace(/⁠/g, ''), '+12,3%');
  T('PCT0: hele procenten', PCT0.format(0.1234), '12%');
  T('P1: één decimaal', P1.format(0.1234), '12,3%');
  T('N2: twee decimalen', N2.format(1234.5), '1.234,50');
  T('NI: hele getallen', NI.format(1234.5), '1.235');
  T('money: euro gaat via eur', money(12.5, 'EUR'), eur(12.5));
  T('money: zonder munt gaat via eur', money(12.5, null), eur(12.5));
  T('money: dollar krijgt het dollarteken', money(12.5, 'USD'), '$12,50');
  T('money: NaN geeft een streepje', money(NaN, 'USD'), '–');
  T('money: min nul toont geen minteken', money(-0, 'USD'), '$0,00');
  T('tone: positief, negatief, nul', [tone(1), tone(-1), tone(0), tone(NaN)].join(','), 'gain,loss,,');
  T('days: enkelvoud en meervoud', [days(1), days(2)].join(' / '), '1 dag / 2 dagen');
  // Bedragen verbergen (privacyknop) moet door eur en seur heen werken
  hideAmounts = true;
  T('bedragen verbergen: eur toont puntjes', eur(1234), HIDDEN);
  T('bedragen verbergen: seur houdt het teken', seur(-1234), '−' + HIDDEN);
  T('bedragen verbergen: NaN blijft een streepje', eur(NaN), '–');
  T('bedragen verbergen: procenten blijven zichtbaar', spct(0.1234).replace(/⁠/g, ''), '+12,34%');
  hideAmounts = hadHide;

  // ================= Tekst veilig invoegen =================
  T('esc: haakjes en aanhalingstekens', esc('<b>"a"&\'b\'</b>'), '&lt;b&gt;&quot;a&quot;&amp;&#39;b&#39;&lt;/b&gt;');
  T('esc: null wordt leeg', esc(null), '');
  T('escHtml doet hetzelfde als esc', escHtml('<a>&'), esc('<a>&'));
  T('safeUrl: https blijft staan', safeUrl('https://voorbeeld.nl/a?b=1'), 'https://voorbeeld.nl/a?b=1');
  T('safeUrl: javascript-link wordt #', safeUrl('javascript:alert(1)'), '#');
  T('safeUrl: ook met hoofdletters en spaties', safeUrl(' JaVaScRiPt:alert(1)'), '#');
  T('safeUrl: data-link wordt #', safeUrl('data:text/html,x'), '#');
  T('safeUrl: leeg wordt #', safeUrl(null), '#');
  T('tpl: ingevoegde waarde wordt ontsnapt', String(tpl`<p>${'<script>'}</p>`), '<p>&lt;script&gt;</p>');
  T('tpl: raw blijft staan', String(tpl`<p>${raw('<b>x</b>')}</p>`), '<p><b>x</b></p>');
  T('tpl: null en false worden leeg', String(tpl`a${null}b${false}c`), 'abc');
  T('tpl: een lijst wordt aan elkaar geplakt', String(tpl`${['a', 'b']}`), 'ab');

  return out;
});

// Tests van losse onderdelen: elk bestand in tools/reken/ draait in de pagina met T, OK en SKIP (zie hierboven)
const { readdirSync, readFileSync } = await import('node:fs');
const extraDir = new URL('./reken/', import.meta.url);
for (const f of readdirSync(extraDir).filter((x) => x.endsWith('.js')).sort()) {
  results.push(...await page.evaluate(`(async () => {
    const out = [];
    const nb = (v) => (typeof v === 'string' ? v.replace(/[\\u00a0\\u202f\\u2060\\s]+/g, ' ') : v);
    const T = (naam, got, want, eps) => out.push({ naam, got: String(got), want: String(want), ok: typeof want === 'number' && typeof got === 'number' ? Math.abs(got - want) <= (eps == null ? 1e-9 : eps) : JSON.stringify(nb(got)) === JSON.stringify(nb(want)) });
    const OK = (naam, cond, uitleg) => out.push({ naam, ok: !!cond, got: cond ? 'ja' : 'nee', want: uitleg || 'ja' });
    const SKIP = (naam, waarom) => out.push({ naam, ok: true, skip: waarom, got: '-', want: '-' });
    try { ${readFileSync(new URL(f, extraDir), 'utf8')}
    } catch (e) { OK(${JSON.stringify(f)} + ' draait', false, String(e && e.stack || e).slice(0, 400)); }
    return out;
  })()`));
}
const errs = realErrors(errors);
await ctx.close();
await browser.close();
await close();

let failed = 0, skipped = 0;
results.forEach((r) => {
  if (r.skip) { skipped++; console.log('  over ' + r.naam + ': ' + r.skip); return; }
  if (r.ok) { if (showAll) console.log('  ok  ' + r.naam); return; }
  failed++;
  console.log('  FOUT ' + r.naam + '\n       verwacht: ' + r.want + '\n       gekregen: ' + r.got);
});
errs.slice(0, 5).forEach((e) => { failed++; console.log('  FOUT console: ' + e.text.split('\n')[0].slice(0, 200)); });
console.log(failed ? failed + ' van ' + results.length + ' tests mislukt' : 'Rekenwerk en opmaak in orde: ' + (results.length - skipped) + ' tests geslaagd' + (skipped ? ', ' + skipped + ' overgeslagen' : '') + '.');
process.exit(failed ? 1 : 0);
