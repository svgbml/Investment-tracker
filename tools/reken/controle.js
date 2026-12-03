// Controle van je gegevens (js/54-controle.js) en voorlopige dagen (openOrders in js/03-model.js)
const echtM = M, uurT = (d, h) => new Date(2026, 10, d, h).getTime();
const nepOrders = (trades) => {
  const byTk = new Map();
  trades.forEach((x) => byTk.set(x.tk, (byTk.get(x.tk) || []).concat(x)));
  return { has: true, byTk };
};
const meet = (tk, l) => [tk, l.map(([d, h, q, v]) => ({ t: uurT(d, h), q, v }))];
const open = (meetingen, trades) => {
  M = { intra: new Map([meet(TOTAL, [[3, 10, null, 1], [4, 10, null, 1], [4, 12, null, 1]]), ...meetingen]), tx: nepOrders(trades) };
  const uit = [...openOrders()].map(([d, m]) => [d, [...m].map(([tk, v]) => [tk, Math.round(v * 100) / 100])]);
  M = echtM;
  return uit;
};
const d4 = dayKey(uurT(4, 10));
T('voorlopig: bijgekocht zonder order telt als geldstroom van die dag', open([meet('A', [[3, 10, 2, 200], [4, 12, 3, 330]])], [{ tk: 'B', t: uurT(4, 11), side: 'BUY', qty: 1 }]), [[d4, [['A', 110]]]]);
T('voorlopig: met de order erbij niet', open([meet('A', [[3, 10, 2, 200], [4, 12, 3, 330]])], [{ tk: 'A', t: uurT(4, 11), side: 'BUY', qty: 1 }]), []);
T('voorlopig: nieuwe positie en alles verkocht', open([meet('A', [[4, 12, 1, 50]]), meet('B', [[3, 10, 4, 80]])], []), [[d4, [['A', 50], ['B', -80]]]]);
T('voorlopig: een order die nog niet in de meting zit, is geen verkoop', open([meet('A', [[3, 10, 2, 200], [4, 12, 2, 220]])], [{ tk: 'A', t: uurT(4, 13), side: 'BUY', qty: 1 }]), []);
T('voorlopig: kleine afronding van fracties telt niet', open([meet('A', [[3, 10, 2, 2000], [4, 12, 2.004, 2010]])], []), []);

// In de voorbeeldgegevens is NVDA vandaag bijgekocht zonder order: de dag is voorlopig en geen record
const laatst = twrSeries(TOTAL).slice(-1)[0];
if (openOrders().size) {
  OK('voorlopige dag: niet bij de dagresultaten, wel een schatting', laatst.r === null && isNum(laatst.rv) && isNum(laatst.v));
  OK('voorlopige dag: een aankoop is geen dagwinst', Math.abs(laatst.rv) < 0.03, 'klein: ' + laatst.rv);
  OK('voorlopige dag: niet de beste of slechtste dag', [statsFor(TOTAL).best, statsFor(TOTAL).worst].every((d) => d && !d.open));
} else SKIP('voorlopige dag', 'geen metingen van vandaag');

// Sluitende rekening: de delen zijn samen precies de accountwaarde
const rk = ctRekening();
T('rekening: alle delen samen zijn de accountwaarde', M.netDep + rk.unreal + rk.real + rk.div + rk.rente - rk.kosten + rk.rest, M.accountNow, 1e-6);
// Kosten: alleen apart als je meer betaalde dan de aankoopprijs van je posities
const kost = (cost) => {
  const x = { tk: 'A', side: 'BUY', qty: 1, net: 100.15, feeFx: 0.15, feeOther: 0 };
  M = { companies: [{ tk: 'A', qty: 1, cost, unreal: 0 }], tx: { has: true, realised: 0, byTk: new Map([['A', [x]]]), buys: [x] }, ev: { received: [] }, result: 0 };
  const r = ctRekening().kosten;
  M = echtM;
  return r;
};
T('rekening: kosten buiten de aankoopprijs', kost(100), 0.15, 1e-9);
T('rekening: kosten in de aankoopprijs tellen niet nog eens', kost(100.15), 0);

// Hoe vers is dit: alleen een bolletje als het ouder is dan verwacht
T('vers: geen bolletje', ageTag(Date.now() - 5 * HOUR, 72), '');
OK('oud: een knop met de datum', /^<button type="button" class="age" data-age="van .*4 d oud"/.test(ageTag(Date.now() - 96 * HOUR, 72)));
