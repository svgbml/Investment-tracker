// Geweigerde orders: het volledige antwoord bewaren (zonder sleutels) en de reden in gewone taal

export default async ({ test, assert, req, jsonOf, kv, setKv, env, reply, calls, nep }) => {
  let nr = 0;
  const order = async (antwoord, meer) => {
    setKv('trade_day', {}); setKv('trade_log', []); setKv('open_orders', []);
    nep([[/equity\/orders\/(market|limit)/, antwoord]]);
    const r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: Object.assign({ side: 'BUY', type: 'market', ticker: 'VUAGl_EQ', quantity: 1.6, estEur: 20, clientId: 'weiger-' + String(++nr).padStart(4, '0') }, meer) }));
    return { r, log: JSON.parse(kv('trade_log'))[0] };
  };

  await test('geweigerde order: de reden staat soms alleen in clarification, en het hele antwoord gaat mee in het logboek', async () => {
    await req('/api/features', { method: 'POST', body: { features: { trading: true } } });
    const { r, log } = await order(() => reply({ code: 'UNDEFINED', clarification: 'InsufficientFreeForStocksException' }, 400));
    assert.equal(r.ok, false);
    assert.match(r.error, /InsufficientFreeForStocksException/); assert.match(r.error, /vrij saldo/);
    assert.equal(log.error, r.error); assert.match(log.raw, /"clarification":"InsufficientFreeForStocksException"/);
    assert.equal(calls().length, 1, 'geen tweede poging');
  });

  await test('geweigerde order: bekende redenen krijgen een uitleg, een leeg antwoord ook', async () => {
    const uit = async (b, status) => (await order(() => reply(b, status || 400))).r.error;
    assert.match(await uit({ type: '/api-errors/not-available-in-real-money-account', title: 'The action is not allowed in real money account' }, 403), /marktorder/);
    assert.match(await uit({ type: '/api-errors/invalid-request', title: 'The request is invalid', detail: 'Invalid payload' }), /tracker/);
    assert.match(await uit({ code: 'MinQuantityExceeded' }), /te klein/);
    assert.match(await uit({ message: 'iets nieuws' }), /^Trading 212 gaf 400: iets nieuws\.$/);
    assert.match(await uit({}, 403), /recht om orders te plaatsen/);
    assert.match(await uit(''), /zonder reden/);
    assert.match(await uit('', 408), /voordat je het opnieuw probeert/);
  });

  await test('geweigerde order: sleutels komen nooit in het logboek en lange antwoorden worden ingekort', async () => {
    const { log } = await order(() => reply({ detail: 'key ' + env.T212_KEY + ' ' + env.T212_SECRET + ' ' + btoa(env.T212_KEY + ':' + env.T212_SECRET) + ' ' + 'x'.repeat(5000) }, 400));
    [env.T212_KEY, env.T212_SECRET, btoa(env.T212_KEY + ':' + env.T212_SECRET)].forEach((k) => assert.ok(!kv('trade_log').includes(k), 'geen sleutel'));
    assert.ok(log.raw.length <= 600 && log.error.length < 600);
  });

  await test('daggrens: tegelijk versturen, een weggevallen antwoord en een weigering tellen goed', async () => {
    const inst = JSON.parse(kv('settings') || '{}').tradeLimits;
    await req('/api/settings', { method: 'POST', body: { tradeLimits: { perOrder: 500, perDay: 1000 } } });
    const koop = (id) => req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'NIEUW_US_EQ', quantity: 4, estEur: 400, clientId: id } }).then(jsonOf);
    const eur = () => JSON.parse(kv('trade_day')).eur;
    const tel = (antwoord) => { let n = 0; nep([[/equity\/orders\/market/, async (u, i) => { n++; return antwoord(n, i); }]]); return () => n; };
    try {
      setKv('trade_day', {}); setKv('open_orders', []);
      let n = tel(async (i) => { await new Promise((r) => setTimeout(r, 20)); return reply({ id: i, status: 'FILLED' }); });
      const uit = await Promise.all([1, 2, 3, 4, 5].map((i) => koop('tegelijk-' + i)));
      assert.equal(n(), 2, 'twee keer 400 past, de rest wordt niet verstuurd');
      assert.equal(uit.filter((r) => r.ok).length, 2); assert.equal(eur(), 800);
      assert.ok(uit.filter((r) => !r.ok).every((r) => /grens per dag/.test(r.error)));
      // Geen antwoord: de order kan er staan, dus het bedrag blijft meetellen
      setKv('trade_day', {}); n = tel(() => { throw new Error('time-out'); });
      for (let i = 0; i < 4; i++) await koop('wegval-' + i);
      assert.equal(n(), 2); assert.equal(eur(), 800);
      // Zeker geweigerd: het bedrag komt weer vrij
      setKv('trade_day', {}); n = tel(() => reply({ code: 'MinQuantityExceeded' }, 400));
      for (let i = 0; i < 4; i++) await koop('geweigerd-' + i);
      assert.equal(n(), 4); assert.equal(eur(), 0);
      // Naar beneden afgerond aantal: alleen wat echt is verstuurd telt
      setKv('trade_day', {}); n = tel((i) => (i === 1 ? reply({ type: 'quantity-precision-mismatch' }, 400) : reply({ id: 7, status: 'FILLED' })));
      const r = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'NIEUW_US_EQ', quantity: 1.25, estEur: 125, clientId: 'afronden-1' } }));
      assert.equal(r.qty, 1.2); assert.ok(Math.abs(eur() - 120) < 0.01, String(eur()));
      // De stand van gisteren telt vandaag niet mee
      setKv('trade_day', { day: '2020-01-01', eur: 999 }); tel(() => reply({ id: 8, status: 'FILLED' }));
      assert.equal((await koop('nieuwe-dag')).ok, true); assert.equal(eur(), 400);
      // Boven de grens geweigerd: hetzelfde order-id mag na het aanpassen van de grens alsnog
      setKv('trade_day', { day: JSON.parse(kv('trade_day')).day, eur: 900 });
      assert.match((await koop('later-wel')).error, /grens per dag/);
      setKv('trade_day', {}); assert.equal((await koop('later-wel')).ok, true);
      // Noodrem die net voor het versturen aangaat: niets verstuurd, dus niets geteld. In de tweede poging, na een weigering
      setKv('trade_day', {}); n = tel(() => { setKv('trade_stop', 'nu'); return reply({ type: 'quantity-precision-mismatch' }, 400); });
      const s = await jsonOf(await req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'NIEUW_US_EQ', quantity: 1.25, estEur: 125, clientId: 'noodrem-1' } }));
      assert.match(s.error, /noodrem/); assert.equal(n(), 1); assert.equal(eur(), 0);
    } finally {
      setKv('trade_stop', ''); setKv('trade_day', {}); setKv('open_orders', []);
      if (inst) await req('/api/settings', { method: 'POST', body: { tradeLimits: inst } });
    }
  });

  await test('order waarvan het antwoord wegvalt: één poging, in het logboek, met de waarschuwing om eerst te kijken', async () => {
    const { r, log } = await order(() => { throw new Error('network lost'); });
    assert.equal(r.ok, false); assert.match(r.error, /voordat je het opnieuw probeert/);
    assert.equal(log.ok, false); assert.equal(calls().length, 1);
    await req('/api/features', { method: 'POST', body: { features: { trading: false } } });
  });
};
