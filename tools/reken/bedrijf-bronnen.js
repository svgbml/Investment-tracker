// 10-K-vergelijking: gelijk valt weg, gewijzigd krijgt woordverschillen, de rest is nieuw of weg
const bv = await (async () => {
  await Promise.all(['detail'].map((n) => loadViewScripts(n)));
  return bbVerschil({ oud: 'alpha beta gamma delta epsilon zeta\nthis paragraph stays exactly equal\nold pandemic offices factories closed', nieuw: 'This paragraph stays exactly equal.\nalpha beta gamma delta epsilon theta\nartificial intelligence rules raise costs' });
})();
T('10-K: gelijk, gewijzigd, nieuw en weg', [bv.gelijk, bv.rijen.map((x) => x.soort).join()].join('|'), '1|anders,nieuw,weg');
T('10-K: verschil per woord', JSON.stringify(bv.rijen[0].d), '[[0,"alpha beta gamma delta epsilon"],[-1,"zeta"],[1,"theta"]]');
// Aandacht: koers en lezers allebei op 100 aan het begin; laatste vier weken tegenover ervoor
const ba = bbAandacht([100, 100, 100, 150, 150, 150, 150].map((n, i) => ['2026-01-0' + (i + 1), n]), []);
T('Wikipedia: laatste vier weken 50% hoger', [ba.v[6].v, ba.gem, Math.round(ba.verschil * 100)].join(), '150,150,50');
