// Losse deel-links, meetdagen, CSV van Trading 212, jaararchief, herstelproef en de versie van de Worker
import { readFileSync } from 'node:fs';
import { WORKER_VERSIE, herstelProef, jaarArchief, rekenDag } from '../../src/gegevens-extra.js';

export default async ({ test, assert, req, jsonOf, kv, setKv, DB, D1, env, W, WM, reply, calls, nep }) => {
  const post = (p, body, e) => req(p, { method: 'POST', body, env: e || env });
  const los = (token, e) => W.fetch(new Request('https://worker.test/share/' + token), e || env);   // zonder toegangscode

  await test('losse deel-link: alleen het gedeelde onderdeel, niets anders (idee 188)', async () => {
    const mk = (b) => JSON.stringify(Object.assign({ ok: true, part: 'core', generated: '2026-11-20T10:00:00',
      positions: [{ ticker: 'AAPL', name: 'Apple', value: 4321.55, unrealized: 777.11, cost: 3544.44, resultPct: 0.21925, quantity: 17.5, price: 246.9 },
        { ticker: 'GEHEIM', name: 'Geheim BV', value: 9876.54, unrealized: -5, cost: 9881.54, resultPct: -0.0005, quantity: 3 }],
      weeks: [{ accountValue: 15555.5 }], cashNow: { cash: 1357.91 }, posExtra: { AAPL: { avg: 202.54 } },
      settings: { notes: { 'AAPL|1': 'prive-notitie' }, accounts: [{ name: 'Spaarpot' }],
        goals: [{ id: 'huis', name: 'Huis', target: 31111, share: 50, date: '2030-01' }],
        prefs: { pies: [{ id: 'p1', name: 'Chips', cost: 2468.1, log: [['prive-log']], slices: [{ s: 'NVDA', w: 3, q: 1.234 }, { s: 'TSM', w: 1, q: 9.876 }] }, { id: 'p2', name: 'Prive-pie', slices: [{ s: 'XYZQ', w: 1 }] }] } } }, b));
    setKv('data_core', mk());
    setKv('data_extra', JSON.stringify({ ok: true, part: 'extra', market: { symbols: { AAPL: 'AAPL', GEHEIM: 'GHM' }, prices: { AAPL: [['2026-11-19', 250]], GHM: [['2026-11-19', 12]] } }, orders: { rows: [['x', 'AAPL']] }, ext2: { deposits: [[1, 2]] } }));
    setKv('share', 'null');
    const maak = async (b) => { const l = (await jsonOf(await post('/api/deel', b))).links; return l[l.length - 1].token; };
    const zie = async (b) => { const r = await los(await maak(b)); assert.equal(r.status, 200); return jsonOf(r); };
    // deepEqual op het hele antwoord: elk extra veld laat deze test falen
    const basis = { ok: true, generated: '2026-11-20T10:00:00' };
    const koersen = [['2026-11-19', 250]];
    assert.deepEqual(await zie({ soort: 'bedrijf', id: 'AAPL' }), { ...basis, deel: { soort: 'bedrijf', ticker: 'AAPL', naam: 'Apple', koersen } });
    assert.deepEqual(await zie({ soort: 'bedrijf', id: 'AAPL', result: true }), { ...basis, deel: { soort: 'bedrijf', ticker: 'AAPL', naam: 'Apple', koersen, resultaat: 0.219 } });
    assert.deepEqual(await zie({ soort: 'pie', id: 'p1' }), { ...basis, deel: { soort: 'pie', naam: 'Chips', delen: [['NVDA', 0.75], ['TSM', 0.25]] } });
    assert.deepEqual(await zie({ soort: 'doel', id: 'huis' }), { ...basis, deel: { soort: 'doel', naam: 'Huis', datum: '2030-01', deel: 0.25 } });
    const lijst = await maak({ soort: 'lijst' });
    assert.deepEqual(await jsonOf(await los(lijst)), { ...basis, deel: { soort: 'lijst', bedrijven: [{ ticker: 'AAPL', name: 'Apple' }, { ticker: 'GEHEIM', name: 'Geheim BV' }] } });
    // Wat niet bestaat, kan niet gedeeld worden
    for (const b of [{ soort: 'bedrijf', id: 'TSLA' }, { soort: 'alles' }, { soort: 'doel', id: 'weg' }, {}]) assert.equal((await post('/api/deel', b)).status, 400);
    // De code van een los onderdeel geeft geen toegang tot iets anders, en een los onderdeel maakt geen gewone deel-link
    assert.equal((await W.fetch(new Request('https://worker.test/api/data', { headers: { Authorization: 'Bearer ' + lijst } }), env)).status, 401);
    assert.equal((await jsonOf(await req('/api/share'))).on, false);
    // Verkocht: niets meer te zien. Verlopen en ingetrokken: weg
    const apl = await maak({ soort: 'bedrijf', id: 'AAPL' });
    setKv('data_core', mk({ positions: [] }));
    assert.equal((await jsonOf(await los(apl))).deel, undefined);
    const c = JSON.parse(kv('share'));
    c.parts.find((p) => p.token === apl).until = '2020-01-01T00:00:00'; setKv('share', c);
    assert.equal((await los(apl)).status, 410);
    await post('/api/deel', { weg: lijst });
    assert.equal((await los(lijst)).status, 404);
    // De gewone deel-link uitzetten laat losse links staan; alles intrekken wist ook die
    const doel = await maak({ soort: 'doel', id: 'huis' });
    await post('/api/share', { action: 'off' });
    assert.equal((await los(doel)).status, 200);
    await post('/api/revoke', { links: true });
    assert.equal((await los(doel)).status, 404);
  });

  await test('overlap met een vriend: alleen de bedrijven die je allebei hebt (idee 189)', async () => {
    const url = 'https://vriend.test/share/' + 'a'.repeat(24);
    setKv('data_core', JSON.stringify({ ok: true, positions: [{ ticker: 'AAPL', name: 'Apple', value: 5, quantity: 1 }, { ticker: 'MSFT', name: 'Microsoft', value: 6 }] }));
    for (const antwoord of [{ ok: true, weeks: [], positions: [{ ticker: 'AAPL', name: 'x', value: 999 }, { ticker: 'ANDERS', name: 'Alleen van de ander' }] },
      { ok: true, deel: { soort: 'lijst', bedrijven: [{ ticker: 'AAPL', name: 'x' }, { ticker: 'ANDERS', name: 'Alleen van de ander' }] } }]) {
      nep([[/vriend\.test/, reply(antwoord)]]);
      const t = await (await post('/api/friend', { url })).text(), r = JSON.parse(t);
      assert.deepEqual(r.samen, [{ ticker: 'AAPL', name: 'Apple' }]);
      assert.ok(!/ANDERS|Alleen van|999/.test(t), 'niets wat alleen de ander heeft');
    }
    nep([[/vriend\.test/, reply({ ok: true, deel: { soort: 'doel', naam: 'Huis' } })]]);
    assert.equal((await post('/api/friend', { url })).status, 400, 'een link naar iets anders is niet te vergelijken');
    setKv('data_core', '');
  });

  await test('een ontbrekende dag berekenen: aantal uit de orders, koers uit de slotkoersen (idee 192)', () => {
    const rij = (close, close_price) => ({ name: 'x', close, close_price });
    // A: 10 stuks à 20 (wisselkoers 0,5 -> 100 euro); op de ontbrekende dag slot 22 -> 110. De externe bron rekent in een andere eenheid (x100).
    const px = { 'A|2026-03-02': 2000, 'A|2026-03-03': 2200, 'A|2026-03-04': 2400, 'B|2026-03-02': 10, 'B|2026-03-03': 10, 'B|2026-03-04': 10 };
    const koers = (tk, d) => px[tk + '|' + d] || null;
    const a = new Map([['A', rij(100, 20)], ['B', rij(50, 10)], ['TOTAAL', rij(150, null)]]);
    const b = new Map([['A', rij(120, 24)], ['B', rij(100, 10)], ['C', rij(40, 4)], ['TOTAAL', rij(260, null)]]);
    const r = rekenDag('2026-03-03', '2026-03-02', a, '2026-03-04', b, [['2026-03-03', 'B', 5], ['2026-03-04', 'C', 10]], koers);
    assert.deepEqual(r.rows.map((x) => [x.ticker, x.v]), [['A', 110], ['B', 100]], 'B is die dag bijgekocht, C pas de dag erna');
    assert.equal(r.totaal, 210); assert.equal(r.deel, 1);
    assert.equal(rekenDag('2026-03-03', '2026-03-02', a, '2026-03-04', b, [], () => null).deel, 0, 'zonder slotkoers niet te vullen');
  });

  await test('gaten vullen, verbeteren, uitsluiten en terugdraaien (ideeën 192 en 193)', async () => {
    const D = new D1();
    for (const { sql } of DB.db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC").all()) D.db.exec(sql);
    const e = Object.assign({}, env, { DB: D });
    const k = (key, v) => { D.db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(key, v); WM._test.kvMemoClear(); };
    // Drie opeenvolgende werkdagen, een paar weken terug: ma en wo gemeten, di niet
    const ma = new Date(); ma.setUTCHours(12, 0, 0, 0); ma.setUTCDate(ma.getUTCDate() - ((ma.getUTCDay() + 6) % 7) - 14);
    const dag = (n) => new Date(ma.getTime() + n * 864e5).toISOString().slice(0, 10);
    const ins = D.db.prepare('INSERT INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    [[0, 100, 10], [2, 120, 12]].forEach(([n, v, p]) => { ins.run(dag(n), 'AAPL', 'Apple', v, v, v - 1, v + 1, v, 2, 0.02, 60, p); ins.run(dag(n), 'TOTAAL', 'TOTAAL', v, v, v - 1, v + 1, v, 2, 0.02, 60, null); });
    D.db.prepare('INSERT INTO hours (hour, ticker, name, open, close, low, high, avg, n) VALUES (?,?,?,?,?,?,?,?,?)').run(ma.getTime() + 2 * 864e5, 'AAPL', 'Apple', 1, 1, 1, 1, 1, 6);
    [[0, 10], [1, 11], [2, 12]].forEach(([n, p]) => D.db.prepare('INSERT INTO ext_prices (symbol, day, price) VALUES (?,?,?)').run('AAPL', dag(n), p));
    k('last_day', dag(3));
    const alles = () => JSON.stringify([D.db.prepare('SELECT * FROM days ORDER BY day, ticker').all(), D.db.prepare('SELECT * FROM hours').all()]);
    const begin = alles();
    const g = await jsonOf(await req('/api/dagen', { env: e }));
    assert.deepEqual(g.gaten, [{ dag: dag(1), totaal: 110, deel: 1, n: 1 }]);
    assert.equal(alles(), begin, 'kijken verandert niets');
    const doe = async (b) => { const r = await post('/api/dagen', b, e); const j = await jsonOf(r); assert.equal(r.status, 200, j.error); return j; };
    const ver = () => D.db.prepare("SELECT value FROM kv WHERE key = 'series_ver'").get();
    const s = await doe({ actie: 'vullen', dagen: [dag(1), dag(0), '2020-01-01'] });
    assert.ok(ver().value, 'invalidateSeries is aangeroepen');
    assert.deepEqual(s.gaten, []);
    assert.equal(D.db.prepare('SELECT n FROM days WHERE day = ? AND ticker = ?').get(dag(1), 'TOTAAL').n, 0, 'herkenbaar als berekend');
    const x = (await jsonOf(await req('/api/data?part=extra&fresh=1', { env: e }))).ext2;
    assert.deepEqual(x.dagen.berekend, [dag(1)]); assert.equal(x.workerV, WORKER_VERSIE);
    // Verbeteren: het totaal schuift mee, en het uur van die dag gaat mee in de bewaarde oude waarden
    const v = await doe({ actie: 'verbeteren', dag: dag(2), tk: 'AAPL', waarde: 90 });
    assert.equal(v.log[0].oud, 120);
    assert.equal(D.db.prepare('SELECT close FROM days WHERE day = ? AND ticker = ?').get(dag(2), 'TOTAAL').close, 90);
    const u = await doe({ actie: 'uitsluiten', dag: dag(2) });
    assert.equal((await post('/api/dagen', { actie: 'terug', id: v.log[0].id }, e)).status, 400, 'eerst de latere wijziging van dezelfde dag');
    await doe({ actie: 'terug', id: u.log[0].id });
    await doe({ actie: 'terug', id: v.log[0].id });
    const t = await doe({ actie: 'terug', id: s.log[0].id });
    assert.equal(alles(), begin, 'alles staat weer precies zoals het was');
    assert.equal(t.log.length, 3, 'het logboek blijft');
    for (const b of [{ actie: 'verbeteren', dag: dag(2), tk: 'AAPL', waarde: -1 }, { actie: 'uitsluiten', dag: dag(9) }, { actie: 'uitsluiten', dag: '2020-01-01' }, { actie: 'terug', id: s.log[0].id }, {}]) assert.equal((await post('/api/dagen', b, e)).status, 400);
    assert.equal(alles(), begin);
    WM._test.kvMemoClear();
  });

  await test('CSV van Trading 212: aanvragen, wachten en alleen van een verwacht adres ophalen (idee 190)', async () => {
    let link = 'https://trading212-reports.s3.amazonaws.com/x.csv?sig=1', status = 'Processing';
    nep([[/history\/exports/, (u, i) => (i && i.method === 'POST' ? reply({ reportId: 7 }) : reply([{ reportId: 7, status, downloadLink: link }]))], [/amazonaws|evil|trading212\.com/, () => reply('Action,Time')]]);
    const wacht = () => { const j = JSON.parse(kv('t212_csv')); j.kijk -= 120e3; setKv('t212_csv', j); };
    const vraag = () => req('/api/t212-csv');
    await post('/api/t212-csv', { jaar: 2025 });
    const body = JSON.parse(calls()[0].init.body);
    assert.deepEqual([body.timeFrom, body.timeTo], ['2025-01-01T00:00:00Z', '2025-12-31T23:59:59Z']);
    const n = calls().length;
    assert.equal((await jsonOf(await vraag())).job.id, 7);
    assert.equal(calls().length, n, 'binnen een minuut geen nieuwe vraag aan Trading 212');
    wacht(); assert.equal((await jsonOf(await vraag())).job.status, 'Processing');
    status = 'Finished';
    wacht(); assert.equal((await jsonOf(await vraag())).csv, 'Action,Time');
    const dl = calls()[calls().length - 1];
    assert.ok(/amazonaws/.test(dl.url) && !(dl.init.headers && dl.init.headers.Authorization), 'de sleutel gaat niet mee naar de opslag');
    for (const l of ['https://evil.test/x.csv', 'http://trading212-reports.s3.amazonaws.com/x', 'https://trading212.com.evil.test/x', 'https://evil.s3.amazonaws.com/x', 'https://trading212-reports.s3.amazonaws.com@evil.test/', 'nee']) {
      link = l; await post('/api/t212-csv', {}); wacht();
      const m = calls().length;
      assert.equal((await vraag()).status, 400, l);
      assert.equal(calls().length, m + 1, 'niet opgehaald: ' + l);
    }
    nep([[/history\/exports/, reply({}, 403)]]);
    assert.match((await jsonOf(await post('/api/t212-csv', {}))).error, /mist het recht/);
  });

  const emmer = () => {
    const s = new Map();
    return { s, get: async (k) => (s.has(k) ? { text: async () => s.get(k) } : null), put: async (k, v) => { s.set(k, String(v)); }, delete: async (k) => { s.delete(k); },
      list: async (o) => ({ objects: [...s.keys()].filter((k) => k.startsWith(o.prefix || '')).map((key) => ({ key })) }) };
  };
  await test('jaararchief: één keer per jaar, en een bestaand archief verandert nooit (idee 196)', async () => {
    const B = emmer(), e = Object.assign(Object.create(env), { BACKUP: B });
    DB.db.prepare('INSERT OR REPLACE INTO weeks (date, account_value, net_deposits, cash, cost_basis) VALUES (?,?,?,?,?)').run('2018-12-29', 100, 90, 1, 1);
    DB.db.prepare('INSERT OR REPLACE INTO weeks (date, account_value, net_deposits, cash, cost_basis) VALUES (?,?,?,?,?)').run('2019-12-28', 250, 190, 1, 1);
    const at = new Date('2020-01-01T05:17:00Z');
    assert.equal(await jaarArchief(e, at), '2019');
    const a = (await jsonOf(await req('/api/jaararchief?jaar=2019', { env: e }))).archief;
    assert.deepEqual([a.samenvatting.begin, a.samenvatting.eind, a.samenvatting.inleg, a.samenvatting.resultaat], [100, 250, 100, 50]);
    const eerst = B.s.get('jaar/2019.json');
    DB.db.prepare("UPDATE weeks SET account_value = 1 WHERE date = '2019-12-28'").run();
    setKv('jaar_klaar', '');
    await jaarArchief(e, at);
    assert.equal(B.s.get('jaar/2019.json'), eerst);
    assert.deepEqual((await jsonOf(await req('/api/jaararchief', { env: e }))).jaren, ['2019']);
    assert.equal((await req('/api/jaararchief?jaar=../x', { env: e })).status, 400);
    assert.equal((await jsonOf(await req('/api/jaararchief'))).on, false, 'zonder R2 uit');
    DB.db.prepare("DELETE FROM weeks WHERE date < '2020-01-01'").run();
  });

  await test('herstelproef: een goede kopie slaagt, een kapotte niet, en de database verandert niet (idee 198)', async () => {
    const B = emmer(), e = Object.assign(Object.create(env), { BACKUP: B });
    const at = new Date('2026-12-03T05:17:00Z');
    setKv('settings', '{}'); setKv('r2_last', '');
    await WM._test.r2Backup(e, at);
    const tel = () => ['weeks', 'days', 'hours', 'positions', 'orders'].map((t) => DB.db.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n).join();
    const voor = tel();
    const r = await herstelProef(e, at);
    assert.ok(r.ok, JSON.stringify(r.fouten)); assert.equal(tel(), voor);
    assert.equal((await jsonOf(await req('/api/status', { env: e }))).status.r2Proef.kopie, '2026-12-03');
    const key = 'dag/2026-12-03.json', goed = JSON.parse(B.s.get(key));
    const kapot = async (f, re) => { const j = JSON.parse(JSON.stringify(goed)); f(j); B.s.set(key, JSON.stringify(j)); const p = await herstelProef(e, at, true); assert.equal(p.ok, false); assert.match(p.fouten.join(), re); };
    await kapot((j) => { j.data.days = j.data.days.slice(1); }, /days: \d+ van \d+/);
    await kapot((j) => { delete j.data.weeks; }, /weeks ontbreekt/);
    await kapot((j) => { j.data.days[0].pop(); }, /onvolledige/);
    await kapot((j) => { j.data.days.push(j.data.days[0]); }, /dubbele/);
    B.s.set(key, '{"half":'); assert.equal((await herstelProef(e, at)).ok, false, 'na een mislukte proef de volgende dag opnieuw');
  });

  await test('de site en de Worker verwachten dezelfde versie (idee 199)', () => {
    const site = /const DD_WORKER = (\d+)/.exec(readFileSync(new URL('../../../docs/js/51-delen-data.js', import.meta.url), 'utf8'));
    assert.equal(Number(site && site[1]), WORKER_VERSIE);
  });
};
