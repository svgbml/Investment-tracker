// Leescodes, QR-koppelen, korte route, meldingen per kanaal en Discord: ook wat NIET mag
export default async ({ test, assert, req, jsonOf, kv, setKv, DB, env, WM, W, reply, cronRun, calls, nep }) => {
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
    const alles = JSON.stringify(uit[0]);
    assert.ok(!/1\.250|3,10|1\.500/.test(alles) && /4,2%/.test(alles), alles);
    assert.ok(!alles.includes('[klik]('));
    assert.ok(!uit[0].embeds[0].url, 'zonder bekend adres van de site geen link');
    await post('/api/kanalen', { id: 'discord', uit: ['koers'], bedragen: true });
    assert.equal(await sendPush(env, { title: 'AAPL', body: 'x', soort: 'koers' }), 0);
    await sendPush(env, { title: 'Saldo € 5,00', body: 'x', soort: 'geld' });
    assert.match(uit[1].embeds[0].title, /€ 5,00/);
    assert.equal((await post('/api/kanalen/test', {})).ok, true);
    // De webhook is verwijderd in Discord: melden zonder het adres te noemen
    nep([[/discord\.com/, () => reply({ message: 'Unknown Webhook' }, 404)]]);
    const t = await post('/api/kanalen/test', {});
    assert.ok(!t.ok && /nieuwe/.test(t.error) && !t.error.includes('http'));
    await post('/api/keys', { name: 'DISCORD_WEBHOOK', value: '' });
    setKv('src_health', '{}'); setKv('ext_errors', '{}'); setKv('kanalen', '{}');
  });

  await test('Discord: blokken met kleur en link naar de eigen site, binnen de grenzen van Discord', async () => {
    leeg(); setKv('push_subs', '[]'); setKv('kanalen', '{}'); setKv('discord_tel', '{}'); setKv('site_adres', '');
    await req('/api/keys', { method: 'POST', body: { name: 'DISCORD_WEBHOOK', value: HOOK } });
    const was = env.ALLOWED_ORIGIN;
    env.ALLOWED_ORIGIN = 'https://ik.example';
    for (const fout of ['https://kwaad.test/x/', 'http://ik.example/x/', 'javascript:alert(1)', 'https://ik.example@kwaad.test/', 'https://a:b@ik.example/', 'x']) {
      await req('/api/kanalen?site=' + encodeURIComponent(fout));
      assert.equal(kv('site_adres'), '', fout);
    }
    await req('/api/kanalen?site=' + encodeURIComponent('https://ik.example/tracker/index.html?demo#x'));
    assert.equal(kv('site_adres'), 'https://ik.example/tracker/');
    const uit = [];
    nep([[/discord\.com/, (u, i) => { uit.push(JSON.parse(i.body)); return new Response(null, { status: 204 }); }]]);
    const { sendPush } = await import('../../src/meldingen.js');
    await sendPush(env, { title: 'NVDA +5%', body: 'x', soort: 'koers', url: '#bedrijf/NVDA' });
    const a = uit[0].embeds[0];
    assert.equal(a.url, 'https://ik.example/tracker/#bedrijf/NVDA');
    assert.ok(a.color > 0 && a.footer.text && uit[0].flags == null, 'flags 4 zou het blok verbergen');
    await sendPush(env, { title: 'a', body: 'x', url: 'https://kwaad.test' });
    assert.ok(!uit[1].embeds[0].url);
    // Tien lange meldingen met alleen tekens die een streepje krijgen: samen onder 6000; elf worden één samenvatting
    const lang = (n) => Array.from({ length: n }, () => ({ title: '*'.repeat(300), body: '*'.repeat(3000) + '€ 5,00', soort: 'bedrijf' }));
    await sendPush(env, lang(10)); await sendPush(env, lang(11)); await sendPush(env, lang(1));
    assert.deepEqual(uit.slice(2).map((x) => x.embeds.length), [10, 1, 1]);
    for (const x of uit) {
      assert.ok(x.embeds.reduce((n, e) => n + e.title.length + e.description.length + (e.footer ? e.footer.text.length : 0), 0) <= 6000);
      assert.ok(x.embeds.every((e) => e.title.length <= 256 && e.description.length <= 4096));
    }
    env.ALLOWED_ORIGIN = was;
    await post('/api/keys', { name: 'DISCORD_WEBHOOK', value: '' });
    setKv('kanalen', '{}'); setKv('site_adres', ''); setKv('discord_tel', '{}');
  });

  await test('vaste stand: alleen op verzoek, één keer per uur, niet in stille uren, en buiten het logboek', async () => {
    leeg(); setKv('alert_log', '[]'); setKv('discord_tel', '{}');
    setKv('push_subs', [await sub('tel', []), await sub('pc', [])]);
    const naar = [];
    nep([[/push\.test/, (u, i) => { naar.push([u.split('/').pop(), i.headers]); return reply('', 201); }]]);
    const { standMelding, kort } = await import('../../src/apparaten.js');
    const at = (t) => new Date('2026-11-18T' + t + ':00Z');   // woensdag, wintertijd: een uur later in Amsterdam
    // Een stand met een beweging, zodat er iets te melden is
    await kort(env, true);
    const c = JSON.parse(kv('kort_cache')); c.o.vandaagPct = 0.0123; c.o.bewegers = [['NVDA', 0.02]]; setKv('kort_cache', c);
    await standMelding(env, at('13:10')); assert.equal(naar.length, 0, 'standaard uit');
    const id = (await jsonOf(await req('/api/kanalen'))).apparaten[0].id;
    const K = await post('/api/kanalen', { id, uit: [], stand: true });
    assert.deepEqual(K.apparaten.map((x) => x.stand), [true, false]);
    assert.equal((await post('/api/kanalen', { id, uit: [] })).apparaten[0].stand, true, 'een oude site zet hem niet uit');
    for (const t of ['13:00', '13:20', '13:50', '03:10', '22:10']) await standMelding(env, at(t));
    await standMelding(env, new Date('2026-11-21T13:10:00Z')); assert.equal(naar.length, 0, 'zaterdag');
    await standMelding(env, at('13:10'));
    assert.deepEqual(naar.map((x) => x[0]), ['tel']);
    assert.equal(naar[0][1].Topic, 'stand'); assert.equal(naar[0][1].TTL, '3600');
    await post('/api/settings', { alerts: { quietFrom: 13, quietTo: 16 } });
    await standMelding(env, at('13:10')); assert.equal(naar.length, 1, 'stille uren');
    await post('/api/settings', { alerts: {} });
    setKv('stil_tot', String(Date.now() + 1e6)); await standMelding(env, at('13:10')); assert.equal(naar.length, 1, 'een dag stil');
    c.o.vandaagPct = 0; setKv('kort_cache', c); setKv('stil_tot', '0');
    await standMelding(env, at('13:10')); assert.equal(naar.length, 1, 'niets bewogen');
    assert.equal(kv('alert_log'), '[]'); assert.equal(kv('alert_queue'), '[]');
    setKv('push_subs', '[]'); setKv('kort_cache', '');
  });

  await test('widget: koersen en het volgende dividend, zonder bedragen als de code dat niet mag', async () => {
    leeg(); setKv('kort_cache', '');
    const ev = kv('events');
    const over = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
    const div = (tk, n, o) => Object.assign({ ticker: tk, payDate: over(n), exDate: over(n - 9), estEur: 1.5, announced: true }, o);
    setKv('events', { dividends: [div('LATER', 20), div('AAPL', 5), div('OUD', -5), div('VOLG', 2, { watch: true }), div('GOK', 1, { announced: false })] });
    const met1 = (await post('/api/apparaten', { soort: 'kort', label: 'b', bedragen: true })).code, zonder1 = (await post('/api/apparaten', { soort: 'kort', label: 'c' })).code;
    const a = await jsonOf(await req('/api/kort?token=' + met1, zonder)), b = await jsonOf(await req('/api/kort?token=' + zonder1, zonder));
    assert.match(a.dividend, /^AAPL \d+ \S+ {2}€ 1,50$/); assert.match(b.dividend, /^AAPL \d+ \S+$/);
    assert.ok(typeof a.koersen === 'string' && a.koersen && !/€/.test(a.koersen));
    assert.deepEqual(a.div, { tk: 'AAPL', dag: over(5), dagen: 5, eur: 1.5 });
    assert.equal(b.div.eur, null, 'zonder bedragen geen bedrag'); assert.equal(b.div.dagen, 5);
    setKv('events', { dividends: [] }); setKv('kort_cache', '');
    const geen = await jsonOf(await req('/api/kort?token=' + met1, zonder));
    assert.equal(geen.dividend, 'Geen dividend aangekondigd'); assert.equal(geen.div, null);
    setKv('events', ev || 'null'); setKv('kort_cache', '');
  });

  await test('widget: altijd de 3 hoogste en de 3 laagste, de S&P 500 en het saldo in de rekening', async () => {
    leeg(); setKv('kort_cache', '');
    const idx = kv('idx');
    setKv('idx', { series: { SP500: [['2026-12-03', 6000], ['2026-12-04', 6030]] } });
    try {
      const code = (await post('/api/apparaten', { soort: 'kort', label: 's', bedragen: true })).code;
      const k = await jsonOf(await req('/api/kort?token=' + code, zonder));
      assert.deepEqual(k.sp, { pct: 0.005, dag: '2026-12-04' });
      const st = k.stijgers.map((x) => x[1]), da = k.dalers.map((x) => x[1]);
      assert.deepEqual(st, st.slice().sort((a, b) => b - a), 'stijgers: hoogste eerst');
      assert.deepEqual(da, da.slice().sort((a, b) => a - b), 'dalers: laagste eerst');
      assert.ok(!k.stijgers.some(([tk]) => k.dalers.some((d) => d[0] === tk)), 'geen ticker in beide lijsten');
      if (da.length) assert.equal(st.length, 3, 'eerst 3 stijgers, dan pas dalers');
      if (st.length && da.length) assert.ok(Math.min(...st) >= Math.max(...da));
      if (k.waarde != null) assert.ok(k.rekening >= k.waarde - 0.01, 'rekening = posities + vrij saldo');
      // Alles stijgt: toch 3 dalers (de 3 laagste stijgers)
      const { kort } = await import('../../src/apparaten.js');
      const c = JSON.parse(kv('kort_cache'));
      const op = [['A', 0.06], ['B', 0.05], ['C', 0.04], ['D', 0.03], ['E', 0.02], ['F', 0.01], ['G', 0.005]];
      const st2 = op.slice(0, 3), da2 = op.slice(3).slice(-3).reverse();
      c.o.stijgers = st2; c.o.dalers = da2; setKv('kort_cache', c);
      const o = await kort(env, true);
      assert.deepEqual(o.dalers.map((x) => x[0]), ['G', 'F', 'E']);
      setKv('idx', '');
      setKv('kort_cache', '');
      assert.equal((await jsonOf(await req('/api/kort?token=' + code, zonder))).sp, null, 'zonder indexreeks geen S&P');
    } finally {
      setKv('idx', idx || ''); setKv('kort_cache', '');
    }
  });

  await test('widget: de lijn van de week als pad van rand tot rand, zonder bedragen, met de kleur van vandaag', async () => {
    leeg(); setKv('kort_cache', '');
    const code = (await post('/api/apparaten', { soort: 'kort', label: 'w' })).code;
    const k = await jsonOf(await req('/api/kort?token=' + code, zonder));
    assert.ok(!('week' in k), 'de bedragen per uur gaan niet mee');
    assert.match(k.kleur, /^#FF[0-9A-F]{6}$/);
    if (k.pad) {
      assert.match(k.pad, /^M0 [\d.]+( L[\d.]+ [\d.]+)+$/); assert.match(k.pad, / L100 [\d.]+$/);
      assert.ok(k.pad.split(/[ML ]+/).filter(Boolean).map(Number).every((n) => n >= 0 && n <= 100));
      assert.equal(k.vlak, k.pad + ' L100 100 L0 100 Z');
    } else assert.equal(k.vlak, '');
    const { kort } = await import('../../src/apparaten.js');
    const c = JSON.parse(kv('kort_cache'));
    c.o.week = [100, 110, 105]; c.o.vandaagPct = -0.01; setKv('kort_cache', c);
    const o = await kort(env, false);
    assert.equal(o.pad, 'M0 80 L50 4 L100 42'); assert.equal(o.kleur, '#FFF0735F');
    c.o.week = [7, 7]; c.o.vandaagPct = 0.02; setKv('kort_cache', c);
    const p = await kort(env, true);
    assert.equal(p.pad, 'M0 50 L100 50', 'een vlakke lijn in het midden'); assert.equal(p.kleur, '#FF3FC285');
    setKv('kort_cache', '');
  });

  await test('app: reeks van 0 tot 100 met hoogstens 60 punten, en het aftellen naar het dividend over een maandgrens', async () => {
    const { vormReeks, dagenTot } = await import('../../src/apparaten.js');
    const lang = Array.from({ length: 170 }, (_, i) => 1000 + Math.sin(i / 9) * 50 + i);
    const r = vormReeks(lang);
    assert.equal(r.length, 60);
    assert.ok(r.every((x) => x >= 0 && x <= 100));
    assert.equal(Math.min(...r), 0); assert.equal(Math.max(...r), 100);
    assert.deepEqual(vormReeks([5, 5, 5]), [50, 50, 50]);
    assert.deepEqual(vormReeks([5]), []);
    assert.deepEqual(vormReeks([1, 3, 2]), [0, 100, 50]);
    assert.equal(dagenTot('2026-02-02', '2026-01-30'), 3);
    assert.equal(dagenTot('2026-03-01', '2026-02-28'), 1);
    assert.equal(dagenTot('2026-04-01T00:00:00', '2026-03-29'), 3, 'over de zomertijd ook hele dagen');
    assert.equal(dagenTot('2026-03-10', '2026-03-10'), 0);
  });

  await test('app: resultaat per dag zonder geldstromen, de heatmap zonder bedragen en de dividenden van deze maand', async () => {
    leeg(); setKv('kort_cache', ''); setKv('kort_dagen', '');
    const ins = DB.db.prepare('INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const zet = (dg, tk, waarde, koers) => ins.run(dg, tk, tk, waarde, waarde, waarde, waarde, waarde, 0, 0, 6, koers);
    // AAA: op dag 3 koop je er evenveel bij (waarde verdubbelt, koers gelijk). BBB stijgt 2% per dag. TOTAAL telt niet mee.
    const dagen = ['2031-01-06', '2031-01-07', '2031-01-08', '2031-01-09'];
    dagen.forEach((dg, i) => { const b = 100 * Math.pow(1.02, i); zet(dg, 'AAA', i < 2 ? 100 : 200, 10); zet(dg, 'BBB', b, b / 4); zet(dg, 'TOTAAL', 99999, null); });
    zet('2031-01-10', 'AAA', 500, 50);   // vandaag zelf telt niet: dat is vandaagPct
    try {
      const { dagResultaten, kort } = await import('../../src/apparaten.js');
      const r = await dagResultaten(env, '2031-01-10');
      assert.deepEqual(r.map((x) => x[0]), dagen.slice(1));
      // dag 2: AAA staat stil, BBB +2% met gewicht 100/200: +1%
      assert.ok(Math.abs(r[0][1] - 0.01) < 1e-4, JSON.stringify(r));
      // dag 3 (de aankoop): AAA telt alleen de koers (0%), dus weer ongeveer +1%, geen sprong
      assert.ok(r[1][1] > 0 && r[1][1] < 0.011, JSON.stringify(r));
      assert.deepEqual(await dagResultaten(env, '2031-01-10'), r, 'uit de cache');
      // Zonder bedragen: geen bedragen in de maand, wel tickers; de heatmap heeft alleen delen van het geheel
      const over = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
      const ev = kv('events');
      setKv('events', { dividends: [{ ticker: 'KO', payDate: over(0), announced: true, estEur: 2.5 }, { ticker: 'X', payDate: over(40), announced: true, estEur: 1 }] });
      setKv('kort_cache', '');
      const zonder1 = await kort(env, false), met1 = await kort(env, true);
      assert.deepEqual(zonder1.maand.lijst, [{ tk: 'KO', dag: over(0), eur: null }]); assert.equal(zonder1.maand.totaal, null);
      assert.equal(met1.maand.totaal, 2.5); assert.equal(met1.maand.maand, over(0).slice(0, 7));
      assert.ok(Array.isArray(zonder1.posities) && zonder1.posities.length <= 12);
      zonder1.posities.forEach(([tk, g, p]) => { assert.equal(typeof tk, 'string'); assert.ok(g >= 0 && g <= 1); assert.ok(p === null || Math.abs(p) < 1); });
      assert.ok(Array.isArray(zonder1.dagen));
      setKv('events', ev || 'null');
    } finally {
      DB.db.prepare("DELETE FROM days WHERE day >= '2031-01-01'").run();
      setKv('kort_cache', ''); setKv('kort_dagen', '');
    }
  });

  await test('app: jaar tot nu en afstand tot de top zonder geldstromen, spreiding en nieuws zonder bedragen', async () => {
    leeg(); setKv('kort_cache', ''); setKv('kort_top', ''); setKv('kort_profiel', '');
    const ins = DB.db.prepare('INSERT OR REPLACE INTO days (day, ticker, name, open, close, low, high, avg, range, range_pct, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const zet = (dg, tk, waarde, koers) => ins.run(dg, tk, tk, waarde, waarde, waarde, waarde, waarde, 0, 0, 6, koers);
    // +10% op 31 december, −10% op 2 januari, dan een aankoop (waarde verdubbelt) en +11,1% koers op 3 januari
    zet('2030-12-30', 'ZZA', 100, 10); zet('2030-12-31', 'ZZA', 110, 11); zet('2031-01-02', 'ZZA', 99, 9.9); zet('2031-01-03', 'ZZA', 220, 11);
    try {
      const { groeiTop, jaarEnTop, kort } = await import('../../src/apparaten.js');
      const a = await jaarEnTop(env, '2031-01-06', 0);
      assert.equal(a.jaar.jaar, 2031);
      assert.ok(Math.abs(a.jaar.pct) < 1e-3, 'de aankoop telt niet: ' + JSON.stringify(a));
      assert.ok(Math.abs((await jaarEnTop(env, '2031-01-06', 0.05)).jaar.pct - 0.05) < 1e-3, 'vandaag telt mee');
      assert.ok(a.top.pct <= 0 && /^\d{4}-\d{2}-\d{2}$/.test(a.top.dag));
      const g = await groeiTop(env, '2031-01-06');
      assert.equal(g.tot, '2031-01-03');
      assert.deepEqual(await groeiTop(env, '2031-01-06'), g, 'uit de cache, niets opnieuw gelezen');
      // Via de korte route: alleen percentages, nooit bedragen
      setKv('kort_cache', '');
      const k = await kort(env, false);
      if (k.spreiding) for (const l of [k.spreiding.sector, k.spreiding.land]) {
        assert.ok(l.length <= 4); assert.ok(Math.abs(l.reduce((s, x) => s + x[1], 0) - 1) < 0.01, JSON.stringify(l));
        l.forEach(([naam, deel]) => { assert.equal(typeof naam, 'string'); assert.ok(deel > 0 && deel <= 1); });
      }
      if (k.nieuws) { assert.equal(typeof k.nieuws.kop, 'string'); assert.ok(k.nieuws.kop.length <= 160); assert.ok(!('summary' in k.nieuws)); }
      if (k.jaar) assert.ok(typeof k.jaar.pct === 'number' && 'sp' in k.jaar);
    } finally {
      DB.db.prepare("DELETE FROM days WHERE ticker = 'ZZA'").run();
      setKv('kort_cache', ''); setKv('kort_top', ''); setKv('kort_profiel', '');
    }
  });

  await test('app: een aankoop of storting midden in de week geeft geen sprong, en er gaan geen bedragen mee', async () => {
    leeg(); setKv('kort_cache', ''); setKv('kort_groei', '');
    const H = 3600e3, nu = Math.floor(Date.now() / H) * H, van = nu - 7 * 864e5;
    const oud = DB.db.prepare('SELECT * FROM hours WHERE hour >= ?').all(van);
    DB.db.prepare('DELETE FROM hours WHERE hour >= ?').run(van);
    const ins = DB.db.prepare('INSERT INTO hours (hour, ticker, name, open, close, low, high, avg, n, close_price) VALUES (?,?,?,?,?,?,?,?,?,?)');
    const zet = (h, tk, waarde, koers) => ins.run(h, tk, tk, waarde, waarde, waarde, waarde, waarde, 6, koers);
    // Zes uren. AAA staat stil op 10 per stuk; in uur 3 koop je er 10 bij (waarde verdubbelt, de koers niet).
    // BBB stijgt 1% per uur. het totaal springt door de aankoop, de groeilijn mag dat niet.
    for (let i = 0; i < 6; i++) {
      const h = nu - (6 - i) * H, bbb = 100 * Math.pow(1.01, i);
      zet(h, 'AAA', i < 3 ? 100 : 200, 10); zet(h, 'BBB', bbb, bbb / 2); zet(h, 'TOTAAL', (i < 3 ? 100 : 200) + bbb + (i < 3 ? 0 : 500), null);
    }
    try {
      const { groeiWeek, kort } = await import('../../src/apparaten.js');
      const g = await groeiWeek(env);
      assert.equal(g.length, 6);
      for (let i = 1; i < 6; i++) assert.ok(g[i] > g[i - 1] && g[i] / g[i - 1] < 1.01, 'geen sprong bij uur ' + i + ': ' + g.join(', '));
      // Nog een keer: alleen het laatste uur wordt opnieuw gelezen, en de uitkomst blijft gelijk
      assert.deepEqual(await groeiWeek(env), g);
      zet(nu, 'AAA', 200, 10); zet(nu, 'BBB', 200, 50);
      const g2 = await groeiWeek(env);
      assert.deepEqual(g2.slice(0, 6), g); assert.equal(g2.length, 7);
      // BBB halveert per stuk maar de hoeveelheid verdubbelt: alleen de koers (50 / 52,55) telt, AAA staat stil
      const b5 = 100 * Math.pow(1.01, 5);
      assert.ok(Math.abs(g2[6] / g2[5] - (200 + b5 * (50 / (b5 / 2))) / (200 + b5)) < 1e-5, g2.join(', '));
      setKv('kort_cache', '');
      const code = (await post('/api/apparaten', { soort: 'kort', label: 'app' })).code;
      const k = await jsonOf(await req('/api/kort?token=' + code, zonder));
      assert.equal(k.reeks.length, 7); assert.equal(k.reeks[0], 0); assert.equal(k.reeks[5], 100); assert.ok(k.reeks[6] < 100);
      assert.equal(k.waarde, null); assert.equal(k.vandaag, null); assert.equal(k.rekening, null);
      assert.ok(!('week' in k));
      const t = JSON.stringify(k);
      assert.ok(!/(100|200|500|105\.1)/.test(JSON.stringify(k.reeks.slice(1, 6))), 'geen bedragen in de reeks');
      assert.ok(!t.includes('€'), t);
      const o = await kort(env, true);
      assert.deepEqual(o.reeks, k.reeks, 'met bedragen dezelfde vorm');
    } finally {
      DB.db.prepare('DELETE FROM hours WHERE hour >= ?').run(van);
      oud.forEach((r) => ins.run(r.hour, r.ticker, r.name, r.open, r.close, r.low, r.high, r.avg, r.n, r.close_price));
      setKv('kort_cache', ''); setKv('kort_groei', '');
    }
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
