// De dagelijkse controle: sluitende rekening (228), stille storing (229), rare sprongen (232) en wie er schrijft (271)
import { controleRonde, controleStatus, onderdelen, rekVolgende, sprongen } from '../../src/controle.js';
import { countingDb, flushCalls } from '../../src/kern.js';

export default async ({ test, assert, kv, setKv, DB, env, nep, reply, req, jsonOf }) => {
  const E = Object.assign(Object.create(env), { DISCORD_WEBHOOK: 'https://discord.com/api/webhooks/123456789012345678/' + 'a'.repeat(60) });
  const J = (k) => JSON.parse(kv(k) || 'null');
  const berichten = [];
  const discord = () => nep([[/discord\.com/, (u, init) => { JSON.parse(init.body).embeds.forEach((b) => berichten.push(b.title + ' ' + b.description)); return new Response(null, { status: 204 }); }]]);

  await test('rekening: een storting die een dag later binnenkomt is geen sprong, een blijvend verschil wel', async () => {
    let st = rekVolgende(null, 12, 25, 'd1');
    st = rekVolgende(st, 14, 25, 'd2');
    assert.deepEqual(st, { v: 14 }, 'kleine verschuiving telt gewoon mee');
    const wacht = rekVolgende(st, 514, 25, 'd3');
    assert.deepEqual(wacht, { v: 14, wacht: 514 });
    assert.deepEqual(rekVolgende(wacht, 15, 25, 'd4'), { v: 15 }, 'de volgende dag weer gewoon: geen melding');
    const echt = rekVolgende(wacht, 513, 25, 'd4');
    assert.deepEqual(echt, { v: 513, sprong: { dag: 'd4', van: 14, naar: 513 } });
    assert.equal(rekVolgende(echt, 513, 25, 'd5').sprong.dag, 'd4', 'één keer, daarna is dit de gewone stand');
    assert.deepEqual(rekVolgende({ v: 1 }, 900, Infinity, 'd2'), { v: 900 }, 'drempel 0: uit');
  });

  await test('controle: rekening en stille agenda, elk één melding, en een bericht bij herstel', async () => {
    discord();
    const oud = {};
    ['controle', 'cash_now', 'net_dep', 'orders_synced', 'pos_extra', 'events', 'interest_csv', 'settings', 'alerts_sent', 'stil_tot'].forEach((k) => { oud[k] = kv(k); });
    setKv('alerts_sent', '{}'); setKv('stil_tot', '0'); setKv('controle', '{}'); setKv('settings', '{}');
    setKv('pos_extra', { AAA: { cost: 900, cur: 'USD' } }); setKv('interest_csv', '[]');
    const real = DB.db.prepare('SELECT COALESCE(SUM(realised), 0) AS s FROM orders').get().s;
    const ronde = async (dag, o) => {
      for (const k of ['last_week_snapshot', 'dagtaken', 'orders_synced']) setKv(k, dag);
      setKv('cash_now', { cash: 100 + real + (o.extra || 0), at: dag + 'T09:00:00' }); setKv('net_dep', '1000');
      setKv('events', { updated: o.agenda + 'T06:17:00', received: [] });
      await controleRonde(E, new Date(dag + 'T08:10:00Z'));
      return J('controle');
    };
    try {
      let c = await ronde('2027-03-01', { agenda: '2027-03-01' });
      assert.equal(c.rek.v, 0, 'alles verklaard');
      assert.ok(!c.stil.some((x) => /Agenda/.test(x[0])));
      berichten.length = 0;
      c = await ronde('2027-03-02', { agenda: '2027-03-01', extra: 200 });
      assert.equal(c.rek.wacht, 200); assert.ok(!berichten.some((x) => /sluit niet/.test(x)), 'nog niet melden');
      c = await ronde('2027-03-03', { agenda: '2027-03-01', extra: 200 });
      assert.equal(c.rek.sprong.naar, 200);
      assert.equal(berichten.filter((x) => /sluit niet/.test(x)).length, 1);
      c = await ronde('2027-03-05', { agenda: '2027-03-01', extra: 200 });
      assert.equal(berichten.filter((x) => /Agenda/.test(x)).length, 1, 'agenda staat stil: ' + berichten.join(' | '));
      await ronde('2027-03-06', { agenda: '2027-03-01', extra: 200 });
      assert.equal(berichten.filter((x) => /Agenda/.test(x)).length, 1, 'niet elke dag opnieuw');
      await ronde('2027-03-07', { agenda: '2027-03-07', extra: 200 });
      assert.ok(berichten.some((x) => /Weer bijgewerkt/.test(x) && /Agenda/.test(x)));
      assert.equal(berichten.filter((x) => /sluit niet/.test(x)).length, 1, 'de rekening maar één keer');
      // Nog een keer op dezelfde dag doet niets, en vóór 8 uur ook niet
      const was = kv('controle');
      await controleRonde(E, new Date('2027-03-07T09:00:00Z')); await controleRonde(E, new Date('2027-03-08T04:00:00Z'));
      assert.equal(kv('controle'), was);
    } finally { Object.entries(oud).forEach(([k, v]) => (v == null ? DB.db.prepare('DELETE FROM kv WHERE key = ?').run(k) : setKv(k, v))); }
  });

  await test('stille storing: bezig met orders telt als de vorige keer, en wat uit staat doet niet mee', async () => {
    const was = kv('orders_synced');
    setKv('orders_synced', 'bezig');
    const L = await onderdelen(env, new Date('2027-03-10T09:00:00Z'), { orders: '2027-03-01' });
    assert.ok(L.find((x) => x.k === 'orders').laat);
    assert.ok(!L.some((x) => x.k === 'econ' || x.k === 'kopie'), 'zonder sleutel of R2 niet');
    if (was == null) DB.db.prepare("DELETE FROM kv WHERE key = 'orders_synced'").run(); else setKv('orders_synced', was);
  });

  await test('rare sprongen: koers naast de marktbron (omgerekend) en slotkoers naast je eigen order', async () => {
    const extra = kv('pos_extra'), fx = kv('fx');
    setKv('pos_extra', { SPA: { cur: 'USD', cost: 1 }, SPB: { cur: 'EUR', cost: 1 }, SPC: { cur: 'USD', cost: 1 } });
    setKv('fx', { rates: { USD: [['2027-04-01', 1.1]], GBP: [['2027-04-01', 0.85]] } });
    const uur = Date.parse('2027-04-06T19:00:00Z');   // 15:00 in New York (zomertijd)
    const h = DB.db.prepare('INSERT OR REPLACE INTO hours (hour, ticker, close_price) VALUES (?,?,?)'), p = DB.db.prepare('INSERT OR REPLACE INTO ext_prices (symbol, day, price) VALUES (?,?,?)');
    [['SPA', 100, 101], ['SPB', 100, 110], ['SPC', 87, 100]].forEach(([tk, e, b]) => { h.run(uur, tk, e); p.run(tk, '2027-04-06', b); });
    DB.db.prepare('INSERT OR REPLACE INTO days (day, ticker, close_price) VALUES (?,?,?)').run('2027-03-29', 'SPD', 50);
    DB.db.prepare("INSERT OR REPLACE INTO orders (id, ts, ticker, side, qty, price, kind) VALUES ('sp1', ?, 'SPD', 'BUY', 1, 57.5, 'TRADE')").run(Date.parse('2027-03-29T12:00:00Z'));
    setKv('orders_ver', 'sprongtest');
    const R = await sprongen(env, new Date('2027-04-07T08:00:00Z'));
    assert.equal(R.dag, '2027-04-06');
    assert.deepEqual(R.l.filter((x) => /^SP[A-D]$/.test(x[0])).map((x) => [x[0], x[1], x[5]]), [['SPD', 'order', -0.1304], ['SPC', 'koers', -0.13]], 'SPA en SPB kloppen');
    DB.db.exec("DELETE FROM orders WHERE id = 'sp1'; DELETE FROM ext_prices WHERE symbol LIKE 'SP_' AND day = '2027-04-06'; DELETE FROM days WHERE ticker = 'SPD'; DELETE FROM hours WHERE ticker IN ('SPA','SPB','SPC')");
    setKv('orders_ver', 'na sprongtest'); setKv('pos_extra', extra || '{}'); setKv('fx', fx || '{}');
  });

  await test('wie schrijft er: geschreven rijen per tabel en per soort kv-sleutel, in dezelfde regel als het dagtotaal', async () => {
    const nepDb = { prepare: (sql) => { const st = { bind: () => st, all: async () => ({ results: [], meta: {} }), run: async () => ({ meta: { rows_written: 2 } }) }; return st; }, batch: async (l) => l.map(() => ({ meta: { rows_written: 4 } })) };
    const was = kv('cf_usage'), D = countingDb(nepDb);
    await flushCalls(env); setKv('cf_usage', '{}');
    await D.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').bind('rs_AAPL', 'x').run();
    await D.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').bind('data_extra#2', 'x').run();
    const st = D.prepare('INSERT OR REPLACE INTO intraday (ts) VALUES (?)');
    await D.batch([st.bind(1), st.bind(2)]);
    await flushCalls(env);
    assert.deepEqual(J('cf_usage').w, { 'kv:rs_': 2, 'kv:data_extra': 2, intraday: 8 });
    assert.equal(J('cf_usage').d1_write, 12);
    const S = await controleStatus(env);
    assert.equal(S.schrijf.n, 12);
    assert.ok((await jsonOf(await req('/api/status'))).status.controle.delen.length, 'ook op /api/status');
    setKv('cf_usage', was || '{}');
  });
};
