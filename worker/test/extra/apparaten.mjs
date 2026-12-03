// Leescodes, QR-koppelen, korte route, meldingen per kanaal en Discord: ook wat NIET mag
export default async ({ test, assert, req, jsonOf, kv, setKv, env, WM, W, reply, cronRun, calls, nep }) => {
  const post = async (path, body, opts = {}) => { const r = await req(path, Object.assign({ method: 'POST', body }, opts)); return Object.assign(await jsonOf(r), { status: r.status }); };
  const met = (code) => ({ headers: { Authorization: 'Bearer ' + code } });
  const zonder = { headers: { Authorization: '' } };
  const leeg = () => { setKv('leescodes', '[]'); setKv('alerts_sent', '{}'); setKv('alert_queue', '[]'); setKv('stil_tot', '0'); setKv('koppel', ''); };
  const te = new TextEncoder(), b64 = (b) => Buffer.from(b).toString('base64url');
  const sub = async (naam, uit) => {
    const k = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    return { endpoint: 'https://push.test/' + naam, keys: { p256dh: b64(await crypto.subtle.exportKey('raw', k.publicKey)), auth: b64(crypto.getRandomValues(new Uint8Array(16))) }, label: naam, uit };
  };
  const HOOK = 'https://discord.com/api/webhooks/123456789012345678/' + 'a'.repeat(68);

  await test('leescode: alles geweigerd behalve de lijst, ook nieuwe en verzonnen adressen', async () => {
    leeg(); nep([]);
    const src = (await import('node:fs')).readFileSync(new URL('../../src/index.js', import.meta.url), 'utf8');
    const paden = [...new Set([...src.matchAll(/'(\/api\/[a-z0-9/-]+)'/g)].map((m) => m[1]))].concat(['/api/kanalen', '/api/apparaten', '/api/koppel/nieuw', '/api/bestaat-niet', '/api/data/', '/api//data', '/api/lees/x', '/API/kort'])
      .filter((p) => !['/api/login', '/api/koppel', '/api/stil'].includes(p));
    assert.ok(paden.length > 30);
    const MAG = { lees: ['GET /api/lees', 'GET /api/kort'], kort: ['GET /api/kort'], sync: ['GET /api/data'] };
    for (const soort of Object.keys(MAG)) {
      const { code } = await post('/api/apparaten', { soort, label: 'Test', bedragen: true });
      assert.ok(code && !kv('leescodes').includes(code), 'alleen de afdruk wordt bewaard');
      const voor = calls().length;
      for (const p of paden) for (const method of ['GET', 'POST', 'DELETE', 'PUT']) {
        const mag = MAG[soort].includes(method + ' ' + p);
        const r = await req(p, Object.assign({ method }, met(code)));
        assert.equal(r.status === 403, !mag, soort + ' ' + method + ' ' + p + ' gaf ' + r.status);
      }
      assert.equal(calls().length, voor, 'geen enkel verzoek naar buiten');
    }
  });

  await test('leescode: geen notities of instellingen, code in het adres alleen voor de korte route, en fresh mag niet', async () => {
    leeg();
    await post('/api/settings', { notes: { 'AAPL|1700000000000': 'geheime notitie' }, prefs: { geheim: 'voorkeur' } });
    const lees = (await post('/api/apparaten', { soort: 'lees', label: 'a', bedragen: true })).code, kort = (await post('/api/apparaten', { soort: 'kort', label: 'b' })).code;
    const sync = (await post('/api/apparaten', { soort: 'sync', label: 'c' })).code;
    const t = await (await req('/api/lees', met(lees))).text();
    assert.ok(JSON.parse(t).ok && JSON.parse(t).shared.amounts);
    assert.ok(!/geheime notitie|voorkeur|T212_KEY/.test(t));
    assert.equal((await req('/api/lees?token=' + lees, zonder)).status, 403);
    assert.equal((await req('/api/data?token=' + sync, zonder)).status, 403);
    assert.equal((await req('/api/data?part=core&fresh=1', met(sync))).status, 403);
    const k = await jsonOf(await req('/api/kort?token=' + kort, zonder));
    assert.ok(k.ok);
    assert.equal(k.waarde, null, 'zonder bedragen');
    assert.ok(!/€/.test(k.tekst));
  });

  await test('leescode: einddatum, intrekken en alles uitloggen', async () => {
    leeg();
    const a = await post('/api/apparaten', { soort: 'lees', label: 'a', dagen: 1 });
    assert.equal((await req('/api/lees', met(a.code))).status, 200);
    const l = JSON.parse(kv('leescodes')); l[0].until = Date.now() - 1; setKv('leescodes', l);
    assert.equal((await req('/api/lees', met(a.code))).status, 401);
    assert.equal(kv('leescodes'), '[]');
    const b = await post('/api/apparaten', { soort: 'kort', label: 'b' });
    await post('/api/apparaten', { intrek: b.id });
    assert.equal((await req('/api/kort', met(b.code))).status, 401);
    const c = await post('/api/apparaten', { soort: 'kort', label: 'c' });
    await post('/api/revoke', { devices: true });
    assert.equal((await req('/api/kort', met(c.code))).status, 401);
    assert.equal((await post('/api/apparaten', { soort: 'master' })).status, 400);
    assert.equal((await post('/api/apparaten', { soort: 'constructor' })).status, 400);
  });

  await test('QR-code: één keer, kort geldig, alleen de afdruk bewaard, en na vijf fouten weg', async () => {
    leeg();
    assert.equal((await post('/api/koppel/nieuw', { soort: 'vol' }, zonder)).status, 401, 'zonder toegang geen QR-code');
    const q = await post('/api/koppel/nieuw', { soort: 'vol', label: 'Telefoon' });
    assert.ok(q.code.length >= 22 && q.tot - Date.now() <= 5 * 60e3 && !kv('koppel').includes(q.code));
    // Twee verzoeken tegelijk: er mag er maar één lukken
    const r = await Promise.all([1, 2].map(() => post('/api/koppel', { code: q.code }, zonder)));
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 410]);
    const tok = r.find((x) => x.status === 200).token;
    assert.notEqual(tok, env.WEB_TOKEN);
    assert.equal((await req('/api/sessions', met(tok))).status, 200);
    assert.equal((await post('/api/koppel', { code: q.code }, zonder)).status, 410);
    // Verlopen
    const o = await post('/api/koppel/nieuw', { soort: 'lees' });
    setKv('koppel', Object.assign(JSON.parse(kv('koppel')), { tot: Date.now() - 1 }));
    assert.equal((await post('/api/koppel', { code: o.code }, zonder)).status, 410);
    // Raden
    const g = await post('/api/koppel/nieuw', { soort: 'vol' });
    for (let i = 0; i < 5; i++) assert.equal((await post('/api/koppel', { code: 'fout-' + i }, zonder)).status, 401);
    assert.equal((await post('/api/koppel', { code: g.code }, zonder)).status, 410);
    // Een QR-code om mee te kijken geeft geen volle toegang
    const m = await post('/api/koppel/nieuw', { soort: 'lees' });
    const mt = await post('/api/koppel', { code: m.code }, zonder);
    assert.equal(mt.soort, 'lees');
    assert.equal((await req('/api/settings', met(mt.token))).status, 403);
  });

  await test('Discord: alleen eigen adressen, nooit terug naar de browser, zonder bedragen en zonder @everyone', async () => {
    leeg();
    for (const fout of ['https://discord.com.kwaad.test/api/webhooks/123456789012345678/' + 'a'.repeat(68), 'http://discord.com/api/webhooks/123456789012345678/' + 'a'.repeat(68),
      'https://kwaad.test/?https://discord.com/api/webhooks/123456789012345678/' + 'a'.repeat(68), HOOK + '/../x', HOOK + '?wait=true', 'https://discord.com@kwaad.test/api/webhooks/1/a']) {
      const r = await post('/api/keys', { name: 'DISCORD_WEBHOOK', value: fout });
      assert.ok(!r.ok, fout);
    }
    const r = await req('/api/keys', { method: 'POST', body: { name: 'DISCORD_WEBHOOK', value: HOOK } });
    assert.equal(r.status, 200);
    for (const p of ['/api/features', '/api/kanalen', '/api/audit', '/api/status', '/api/backup?table=kv']) assert.ok(!(await (await req(p)).text()).includes('a'.repeat(68)), p);
    const uit = [];
    nep([[/discord\.com/, (u, i) => { uit.push(JSON.parse(i.body)); assert.equal(i.redirect, 'manual'); return new Response(null, { status: 204 }); }]]);
    const { sendPush } = await import('../../src/meldingen.js');
    setKv('push_subs', '[]');
    assert.equal(await sendPush(env, { title: '@everyone Pie: € 1.250,50 inleggen?', body: 'Nu +€ 3,10 en 4,2% [klik](https://kwaad.test). Al 1.500 euro.' }), 1);
    assert.deepEqual(uit[0].allowed_mentions, { parse: [] });
    assert.ok(!/1\.250|3,10|1\.500/.test(uit[0].content) && /4,2%/.test(uit[0].content), uit[0].content);
    assert.ok(!uit[0].content.includes('[klik]('));
    await post('/api/kanalen', { id: 'discord', uit: ['koers'], bedragen: true });
    assert.equal(await sendPush(env, { title: 'AAPL', body: 'x', soort: 'koers' }), 0);
    await sendPush(env, { title: 'Saldo € 5,00', body: 'x', soort: 'geld' });
    assert.match(uit[1].content, /€ 5,00/);
    assert.equal((await post('/api/kanalen/test', {})).ok, true);
    // De webhook is verwijderd in Discord: melden zonder het adres te noemen
    nep([[/discord\.com/, () => reply({ message: 'Unknown Webhook' }, 404)]]);
    const t = await post('/api/kanalen/test', {});
    assert.ok(!t.ok && /nieuwe/.test(t.error) && !t.error.includes('http'));
    await post('/api/keys', { name: 'DISCORD_WEBHOOK', value: '' });
    setKv('src_health', '{}'); setKv('ext_errors', '{}'); setKv('kanalen', '{}');
  });

  await test('meldingen: per apparaat kiezen, ook in de bundel, en een dag stil vanuit de melding', async () => {
    leeg();
    setKv('push_subs', [await sub('tel', ['week']), await sub('pc', ['koers'])]);
    setKv('self_origin', 'https://worker.test');
    const naar = [];
    nep([[/push\.test/, (u) => { naar.push(u.split('/').pop()); return reply('', 201); }]]);
    const { alertOnce, flushAlerts } = await import('../../src/meldingen.js');
    const at = new Date('2026-11-18T13:00:00Z');
    await post('/api/settings', { alerts: {} });
    await alertOnce(env, 'move|x|AAPL', { title: 'a', body: '' }, at);
    await alertOnce(env, 'week|x', { title: 'b', body: '' }, at);
    await alertOnce(env, 'onbekend|x', { title: 'c', body: '' }, at);
    assert.deepEqual(naar, ['tel', 'pc', 'tel', 'pc']);
    const K = await jsonOf(await req('/api/kanalen'));
    assert.deepEqual(K.apparaten.map((x) => x.uit), [['week'], ['koers']]);
    assert.ok(!JSON.stringify(K).includes('push.test'));
    // Dempen met de code uit de melding; een verkeerde code doet niets
    const code = kv('stil_code');
    assert.equal((await post('/api/stil', { code: code + 'x' }, zonder)).status, 404);
    assert.equal((await post('/api/stil', { code }, zonder)).status, 200);
    naar.length = 0;
    await alertOnce(env, 'price|1', { title: 'd', body: '' }, at);
    assert.equal(await flushAlerts(env, at), '');
    assert.equal(naar.length, 0);
    await post('/api/kanalen', { stil: false });
    await flushAlerts(env, at);
    assert.deepEqual(naar, ['tel'], 'pc wil geen koersen');
    // De dempcode kan verder niets
    assert.equal((await req('/api/data', met(code))).status, 401);
    setKv('push_subs', '[]');
  });

  await test('alarm vanaf de top: percentage onder de hoogste koers', async () => {
    leeg(); setKv('top_state', '{}');
    setKv('push_subs', [await sub('tel', [])]);
    nep([[/push\.test/, () => reply('', 201)]]);
    const mk = (hi, price) => [{ id: 'a1', sym: 'AAPL', op: 'top', price, on: true, hi }];
    await post('/api/settings', { priceAlerts: mk(200, 10) });
    const ronde = (p) => WM._test.checkPriceAlerts(env, [{ ticker: 'AAPL', price: p }], new Date('2026-11-18T13:00:00Z'));
    const nu = () => JSON.parse(kv('settings')).priceAlerts[0];
    await ronde(181); assert.equal(nu().on, true);
    await ronde(220); await ronde(199); assert.equal(nu().on, true, '9,5% onder 220');
    await ronde(198); assert.equal(nu().on, false, '10% onder de nieuwe top');
    assert.equal(nu().hi, 220);
    await post('/api/settings', { priceAlerts: mk(0, 150) });
    assert.deepEqual(JSON.parse(kv('settings')).priceAlerts, []);
    setKv('push_subs', '[]');
  });

  await test('nieuwe hoogste stand: hoogstens één keer per maand, en niet door de eerste meting', async () => {
    leeg(); setKv('top_maand', '');
    setKv('push_subs', [await sub('tel', [])]);
    const oud = kv('cash_now');
    let n = 0; nep([[/push\.test/, () => { n++; return reply('', 201); }]]);
    const { topStand } = await import('../../src/alarmen.js');
    const dag = async (d, peak) => { const at = new Date(d + 'T05:17:00Z'); setKv('cash_now', { cash: 1, dd: { peak, pv: 1000, pAt: at.getTime() - 36e5 } }); await topStand(env, at); };
    await dag('2027-03-01', 100); assert.equal(n, 0);
    await dag('2027-03-02', 100); assert.equal(n, 0);
    await dag('2027-03-03', 110); assert.equal(n, 1);
    await dag('2027-03-04', 120); assert.equal(n, 1);
    await dag('2027-04-01', 130); await dag('2027-04-02', 131); assert.equal(n, 2);
    setKv('cash_now', oud || 'null'); setKv('push_subs', '[]');
  });

  await test('te ruime sleutel: alleen vragen op verzoek, en niets als kopen en verkopen aanstaat', async () => {
    setKv('sleutel_recht', '');
    let n = 0;
    nep([[/orders\/0$/, (u, i) => { n++; assert.equal(i.method, 'DELETE'); return reply({}, 404); }]]);
    const vraag = async () => (await jsonOf(await req('/api/apparaten/sleutel', { method: 'POST' }))).ruim;
    assert.equal((await jsonOf(await req('/api/apparaten'))).ruim, null); assert.equal(n, 0, 'openen van de instellingen vraagt niets');
    assert.equal(await vraag(), true);
    assert.equal((await jsonOf(await req('/api/apparaten'))).ruim, true); assert.equal(n, 1);
    setKv('sleutel_recht', ''); nep([[/orders\/0$/, () => reply({}, 403)]]);
    assert.equal(await vraag(), false);
    setKv('sleutel_recht', ''); await post('/api/features', { features: { trading: true } });
    nep([]); assert.equal(await vraag(), null);
    assert.equal(calls().filter((c) => /orders\/0/.test(c.url)).length, 0);
    await post('/api/features', { features: { trading: false } });
  });

  await test('deel-link: telt bezoeken, geen verversingen, en niets over de bezoeker', async () => {
    setKv('deel_tel', '');
    const s = await post('/api/share', { action: 'on', amounts: false, days: 7 });
    const open = () => req('/share/' + s.token, zonder);
    await open(); await open();
    let g = await jsonOf(await req('/api/share'));
    assert.equal(g.bezoek.n, 1);
    assert.ok(g.until, 'ook de einddatum gaat mee');
    setKv('deel_tel', Object.assign(JSON.parse(kv('deel_tel')), { last: Date.now() - 31 * 60e3 }));
    await open();
    g = await jsonOf(await req('/api/share'));
    assert.equal(g.bezoek.n, 2);
    assert.deepEqual(Object.keys(JSON.parse(kv('deel_tel'))).sort(), ['keer', 'last', 'n', 't']);
    await post('/api/share', { action: 'rotate' });
    assert.equal((await jsonOf(await req('/api/share'))).bezoek.n, 0);
    await post('/api/share', { action: 'off' });
  });
};
