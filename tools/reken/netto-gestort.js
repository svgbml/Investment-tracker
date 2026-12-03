// Netto gestort: het bedrag van nu telt een storting van na de weekmeting mee, en de lijn werkt met weinig metingen
{
  const D = M.deposits, laatste = D[D.length - 1], nu = Date.now();
  T('netto gestort nu', netDepAt(nu), M.netDep, 0.001);
  T('netto gestort vóór de laatste storting', netDepAt(laatste.t - 1), M.netDep - laatste.v, 0.001);
  T('resultaat is accountwaarde min netto gestort', M.result, M.accountNow - M.netDep, 0.001);
  const was = heroCmp;
  heroCmp = 'dep';
  const L = heroCmpSets([17, 8, 0].map((n) => ({ t: nu - n * DAY, v: 1 })), '1m').sets;
  heroCmp = was;
  OK('lijn Netto gestort bij 17 dagen metingen', L.length === 1 && L[0].pts.every((p) => isNum(p.v)));
}
