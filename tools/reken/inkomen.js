// Dividend, opnameplannen en de luchtige tegels (docs/js/43-inkomen.js en 44-leuk.js)
const ikD = (n, perShare, t0) => ({ ticker: 'X', t: (t0 || 0) + n * DAY, perShare, qty: 1, amount: perShare });
const ikX = (l) => { markExtraDivs(l); return l.map((d) => (d.extra ? 1 : 0)).join(''); };
T('extra dividend: een uitschieter tussen gewone kwartalen', ikX([ikD(0, 1), ikD(91, 1), ikD(182, 5), ikD(273, 1)]), '0010');
T('extra dividend: vlak naast de gewone uitkering', ikX([ikD(0, 1), ikD(91, 1), ikD(182, 1), ikD(185, 0.5)]), '0001');
T('extra dividend: tussen- en slotdividend zijn gewoon', ikX([ikD(0, 1), ikD(182, 2), ikD(365, 1), ikD(547, 2)]), '0000');
T('extra dividend: een blijvende verdubbeling is gewoon', ikX([ikD(0, 1), ikD(91, 1), ikD(182, 2), ikD(273, 2)]), '0000');
T('verwacht: naar het nieuwe aantal, een eenmalige uitkering telt niet als basis', ikDivRows([ikD(0, 1), Object.assign(ikD(50, 9), { extra: true }), Object.assign(ikD(91, 1), { qty: 2, amount: 2 })], []).map((x) => x.want), [null, null, 2]);
T('jaren op rij verhoogd stopt bij een gelijk jaar', ikRaises([[2021, 0.1], [2022, 0], [2023, 0.05], [2024, 0.02]]), 2);
T('jaren op rij verhoogd stopt bij een gat', ikRaises([[2020, 0.1], [2022, 0.1]]), 1);
T('opnemen: 25 keer 4% zonder rendement is precies op', ikRun('vast', 100, 4, Array(25).fill(0)).empty, 25);
T('opnemen: vast percentage raakt nooit op', ikRun('deel', 100, 10, Array(50).fill(-0.05)).empty, null);
T('opnemen: rem geldt alleen na een verliesjaar', ikRun('rem', 100, 10, [-0.1, 0.1, 0]).min, 9);
T('opnemen: alle reeksen even lang', [IK_SP.length, IK_BOND.length, IK_CPI.length - 1].join(), '98,98,98');
// 4% over 30 jaar, alleen aandelen: hield in verreweg de meeste startjaren stand, 1966 hoort bij de slechtste
const ikM = ikLiveModel({ cap: 1e6, amt: 4e4, years: 30, mix: 100 });
OK('opnemen: 4%-regel hield in minstens 85% van de startjaren', ikM.plans[0].ok / ikM.n > 0.85 && ikM.plans[0].ok < ikM.n, ikM.plans[0].ok + ' van ' + ikM.n);
OK('opnemen: de jaren 60 horen bij de slechtste startjaren', ikM.bad.some((x) => x.y >= 1965 && x.y <= 1969), ikM.bad.map((x) => x.y).join());

const lkP = (l) => l.map((v, i) => ({ t: i, v }));
T('geduld: een daling van 10% die weer is ingehaald', lkSatOut(lkP([100, 88, 95, 101]), []), 1);
T('geduld: niet als je onderweg verkocht, en niet als de daling nog loopt', lkSatOut(lkP([100, 88, 101, 80]), [1.5]), 0);
T('krant: telt vanaf de laatste keer dat het doel gehaald werd', lkReached(lkP([90, 101, 95, 102, 103]), 100), 3);
T('bingo: een rij en een diagonaal', lkLines([1, 1, 1, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), 2);
T('beursweer: gelijk voor een stijging en een daling', lkSky(Array(20).fill(0.01).concat(-0.05)).key + lkSky(Array(20).fill(0.01).concat(0.05)).key, 'stormstorm');
