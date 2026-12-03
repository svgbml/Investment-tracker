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

  await test('order waarvan het antwoord wegvalt: één poging, in het logboek, met de waarschuwing om eerst te kijken', async () => {
    const { r, log } = await order(() => { throw new Error('network lost'); });
    assert.equal(r.ok, false); assert.match(r.error, /voordat je het opnieuw probeert/);
    assert.equal(log.ok, false); assert.equal(calls().length, 1);
    await req('/api/features', { method: 'POST', body: { features: { trading: false } } });
  });
};
