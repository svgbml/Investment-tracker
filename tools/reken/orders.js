// Decimalen, kleinste zinnige order, vooraf nakijken, voor en na, en orders uit één pie samen (js/56-orders.js)
T('decimalen per koers volgens de tabel van Trading 212', [0.05, 0.1, 0.99, 1, 9.99, 10, 99.9, 100, 999, 5000, null].map(ordDec), [0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 4]);
T('aantal altijd naar beneden, zonder koers op vier decimalen', [floorQty(1.61689, 50), floorQty(1.61689, 5), floorQty(1.61689), floorQty(0.3, 5), floorQty(1.15, 5)], [1.616, 1.61, 1.6168, 0.3, 1.15]);

const oI = { tk: null, sym: 'X', label: 'X', cur: 'EUR', t212: 'XX_CA_EQ', price: 50, eurPer: 50 };
const oSt = (last, v) => { const st = { type: 'market', validity: 'DAY', last, raw: { qty: '', eur: '', pct: '', [last]: v } }; st.qty = floorQty(last === 'eur' ? numIn(v) / 50 : numIn(v), 50); return st; };
const oChk = (st, cash, meer) => ordCheck(oI, st, Object.assign({ sell: false, amount: st.qty * 50, fee: 0, cash, live: true, paper: false }, meer));
const oHeeft = (R, re) => R.rows.some((r) => re.test(r[1]));
T('order: genoeg saldo mag door', oChk(oSt('eur', '100'), 500).stop, false);
T('order: duidelijk te weinig opgevraagd saldo wordt tegengehouden', oChk(oSt('eur', '100'), 80).stop, true);
T('order: een verschil binnen 1% of een oud saldo alleen een waarschuwing', [oChk(oSt('eur', '100'), 99.5).stop, oChk(oSt('eur', '100'), 80, { live: false }).stop], [false, false]);
OK('order: te veel decimalen geeft uitleg met het nieuwe aantal', oHeeft(oChk(oSt('qty', '1,61689'), 500), /Het worden 1,616 stuks/));
T('order: kleiner dan het kleinste aantal kan niet', oChk(oSt('eur', '0,01'), 500).stop, true);
T('kleinste zinnige order: vanaf € 3,33', [oHeeft(oChk(oSt('eur', '3'), 500), /^Kleine order/), oHeeft(oChk(oSt('eur', '3,5'), 500), /^Kleine order/)], [true, false]);
T('kleinste zinnige order: rest door afronden op stuks', [oHeeft(oChk(oSt('eur', '10,04'), 500), /blijft/), oHeeft(oChk(oSt('eur', '10'), 500), /blijft/)], [true, false]);
OK('order: verkopen kijkt niet naar saldo', !oHeeft(oChk(oSt('qty', '1'), 0, { sell: true }), /saldo/));

// Voor en na: verkopen tot nul en weer op honderd procent uitkomen
const oc = M.companies.slice().sort((a, b) => b.value - a.value)[0], oA = tradeAfter({ tk: oc.tk, label: oc.tk }, 'BUY', 100);
const oS = ordShares({ tk: oc.tk, label: oc.tk }, oA);
T('voor en na: de grootste positie groeit mee', oS.find((r) => r[0] === 'Grootste positie')[2], (oc.value + 100) / (M.totalValue + 100), 1e-9);
T('voor en na: dollaraandeel van een dollaraandeel', ordShares({ tk: null, sym: 'ZZ', label: 'ZZ', name: 'Zz', cur: 'USD' }, { delta: 100, sector: 'Onbekend' }).pop()[2], (curExpModel().usd + 100) / (M.totalValue + 100), 1e-9);

// Groepen: 40 orders van één pie, een tweede pie in dezelfde minuut, en een losse order een uur later
const oX = (tk, s, side) => ({ tk, t: 1e12 + s * 1000, side: side || 'BUY', net: 2 });
const oP = (name, tks) => ({ name, tks: new Set(tks) });
const o40 = Array.from({ length: 40 }, (_, i) => 'A' + i);
const oL = o40.map((tk, i) => oX(tk, i)).concat(['B1', 'B2', 'A0'].map((tk) => oX(tk, 20)), [oX('A1', 25), oX('A3', 3700), oX('C1', 5000), oX('C2', 5001)]);
const oG = ordGroups(oL, [oP('Klein', ['B1', 'B2', 'A0']), oP('Groot', o40)]), oN = (x) => (oG.get(x) || {}).name;
T('groepen: de pie met de meeste aandelen eerst, de tweede pie krijgt zijn eigen order van een gedeeld aandeel', [oG.get(oL[5]).list.length, oN(oL[5]), oG.get(oL[40]).list.length, oN(oL[40])], [41, 'Groot', 3, 'Klein']);
T('groepen: losse orders blijven los', [oN(oL[44]), oN(oL[45])], [undefined, undefined]);
T('groepen: vijf tegelijk zonder pie, en kopen en verkopen apart', (() => { const L = [1, 2, 3, 4, 5].map((i) => oX('D' + i, i)).concat(oX('D1', 3, 'SELL')), m = ordGroups(L, []); return [m.size, m.get(L[0]).name, m.has(L[5])]; })(), [5, '', false]);

// Een notitie bij de groep geldt voor elke order erin, behalve als die zelf een notitie heeft
const oRaw = M.settings.notes, oIt = ordItems(M.tx.trades).find((it) => it.g && it.list.length > 2);
if (oIt) {
  const [a, b] = oIt.g.list;
  M.settings.notes = { ['@' + noteKey(a)]: 'groep', [noteKey(b)]: 'eigen' };
  T('notitie: van de groep, en de eigen gaat voor', [notesMap()[noteKey(a)], notesMap()[noteKey(b)], notesMap()[noteKey(oIt.g.list[2])]], ['groep', 'eigen', 'groep']);
  T('notitie: een order met een eigen notitie staat los', ordItems(M.tx.trades, ordOwnNote).some((it) => !it.g && it.list[0] === b), true);
  M.settings.notes = oRaw;
} else SKIP('notitie bij een groep', 'geen groep in de voorbeeldgegevens');
