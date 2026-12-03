// Noodrem, meldingen over orders, eigen RSS-bronnen en zoeken in het nieuwsarchief
import { feedUrl, orderWatch, ordersDaily, parseFeed, rssStep } from '../../src/nieuws-extra.js';

const feed = (items) => '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Bank &amp; co</title>' + items + '</channel></rss>';
const item = (n, extra) => '<item><title><![CDATA[Kop ' + n + ' <b>vet</b>]]></title><link>https://bank.nl/p?a=1&amp;b=' + n + '</link>' + (extra || '<pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate>') + '</item>';
const weigert = async (assert, r, re) => { const j = JSON.parse(await (await r).text()); assert.equal(j.ok, false); assert.match(j.error, re); };

export default async ({ test, assert, req, jsonOf, kv, setKv, env, reply, calls, nep, DB }) => {
  const order = (id) => req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'AAPL_US_EQ', quantity: 1, estEur: 20, clientId: id } });
  const stop = (body) => req('/api/trade/stop', { method: 'POST', body });
  const opDag = new Date('2026-12-02T14:00:00Z');   // woensdagmiddag

  await test('noodrem: weigert elke order meteen, laat openstaande orders staan, en gaat alleen bewust weer uit', async () => {
    await req('/api/features', { method: 'POST', body: { features: { trading: true } } });
    setKv('trade_day', {}); setKv('trade_ids', {}); setKv('open_orders', []);
    const open = [[/equity\/orders$/, (u, i) => { assert.equal(i.method, 'GET', 'niets annuleren'); return reply([{ id: 5, ticker: 'AAPL_US_EQ', quantity: 1 }]); }]];
    nep(open);
    assert.equal((await jsonOf(await stop({ on: true }))).on, true);
    assert.equal(calls().length, 0, 'de noodrem zelf stuurt niets naar Trading 212');
    await weigert(assert, order('noodrem-0001'), /noodrem/);
    assert.equal(calls().length, 0);
    const o = await jsonOf(await req('/api/trade/orders'));
    assert.equal(o.open.length, 1); assert.equal(o.stop.on, true);
    // Instellingen of functies opslaan zet hem niet uit, en een half verzoek ook niet
    await req('/api/features', { method: 'POST', body: { features: { trading: true } } });
    await weigert(assert, stop({ on: false }), /AANZETTEN/);
    assert.equal((await jsonOf(await req('/api/trade/stop'))).on, true);
    assert.equal((await jsonOf(await stop({ on: false, bevestig: 'AANZETTEN' }))).on, false);
    nep([[/orders\/market/, reply({ id: 70, status: 'NEW' })]]);
    assert.equal((await jsonOf(await order('noodrem-0002'))).ok, true);
  });

  await test('noodrem: ook tussen twee pogingen van dezelfde order', async () => {
    setKv('trade_day', {}); setKv('open_orders', []);
    let n = 0;
    nep([[/orders\/market/, () => { n++; setKv('trade_stop', 'nu'); return reply({ type: 'quantity-precision-mismatch' }, 400); }]]);
    await weigert(assert, req('/api/trade/order', { method: 'POST', body: { side: 'BUY', type: 'market', ticker: 'AAPL_US_EQ', quantity: 1.2345, estEur: 20, clientId: 'noodrem-0003' } }), /noodrem/);
    assert.equal(n, 1);
    setKv('trade_stop', '');
  });

  await test('order uitgevoerd of vervallen: alleen een verzoek als er iets openstaat, en één melding per order', async () => {
    const subs = kv('push_subs');
    setKv('push_subs', [{ endpoint: 'https://push.test/a', keys: { p256dh: 'x', auth: 'y' } }]);
    setKv('settings', {}); setKv('alerts_sent', {}); setKv('open_orders', []);
    nep([]);
    await orderWatch(env, opDag);
    assert.equal(calls().length, 0, 'geen openstaande orders: geen verzoek');
    setKv('open_orders', [{ id: '1', tk: 'AAPL', qty: 2 }, { id: '2', tk: 'MSFT', qty: -1 }, { id: '3', tk: 'TSM', qty: 1 }]);
    const t212 = () => calls().filter((c) => /t212\.test/.test(c.url));
    nep([[/history\/orders/, reply({ items: [{ order: { id: 1, status: 'FILLED', filledQuantity: 2 }, fill: {} }, { order: { id: 2, status: 'CANCELLED' } }, { order: { id: 3, status: 'PARTIALLY_FILLED' } }] })], [/push/, reply('', 201)]]);
    await orderWatch(env, opDag);
    assert.equal(t212().length, 1, 'één verzoek per meting');
    assert.deepEqual(JSON.parse(kv('open_orders')).map((o) => o.id), ['3']);
    assert.deepEqual(Object.keys(JSON.parse(kv('alerts_sent'))).sort(), ['order|1', 'order|2']);
    assert.deepEqual(JSON.parse(kv('alert_log')).slice(-2).map((l) => l.title), ['Order uitgevoerd', 'Order vervallen']);
    // 's Nachts: order 3 is weg zonder bekende afloop, order 9 is in de Trading 212-app geplaatst
    nep([[/history\/orders/, reply({ items: [] })], [/equity\/orders$/, reply([{ id: 9, ticker: 'ASML_NL_EQ', quantity: 1 }])], [/push/, reply('', 201)]]);
    await ordersDaily(env, opDag);
    assert.deepEqual(JSON.parse(kv('open_orders')), [{ id: '9', tk: 'ASML', qty: 1 }]);
    assert.ok(JSON.parse(kv('alerts_sent'))['order|3']);
    setKv('push_subs', subs || '[]'); setKv('open_orders', []);
  });

  await test('eigen RSS: alleen openbare https-adressen', async () => {
    for (const u of ['http://bank.nl/rss', 'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://localhost/', 'https://router.local/', 'https://a.internal./x', 'https://intranet/',
      'https://bank.nl:8443/', 'https://ik:geheim@bank.nl/', 'file:///etc/passwd', 'https://10.0.0.1.', 'javascript:1', '']) assert.throws(() => feedUrl(u), undefined, u);
    assert.equal(feedUrl(' https://www.bank.nl/rss?x=1#y ').href, 'https://www.bank.nl/rss?x=1');
  });

  await test('eigen RSS: ontleden zonder entiteiten uit het bestand, zonder vastlopen, RSS en Atom', () => {
    const now = Date.parse('2026-12-02T12:00:00Z');
    const P = parseFeed('<!DOCTYPE x [<!ENTITY a "boem">]>' + feed(item(1) + item(2, '<description>&lt;p&gt;Tekst &a; &#x41;&lt;/p&gt;</description>') + '<item><title>Zonder link</title></item>'), now);
    assert.equal(P.name, 'Bank & co');
    assert.deepEqual(P.items.map((n) => n.headline), ['Kop 2 vet', 'Kop 1 vet']);
    assert.equal(P.items[0].t, now, 'zonder datum: nu gezien');
    assert.equal(P.items[0].summary, 'Tekst &a; A');
    assert.equal(P.items[1].url, 'https://bank.nl/p?a=1&b=1');
    const A = parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>Atoom</title><entry><title>Een</title><link rel="self" href="https://a.nl/self"/><link rel="alternate" href="https://a.nl/1"/><updated>2026-12-01T10:00:00Z</updated></entry></feed>', now);
    assert.equal(A.items[0].url, 'https://a.nl/1');
    assert.throws(() => parseFeed('<html><title>Hoi</title></html>', now), /geen RSS/);
    const t0 = Date.now();
    parseFeed('<rss>' + '<item><title>'.repeat(40000), now);
    assert.ok(Date.now() - t0 < 500, 'kapotte invoer kost geen rekentijd');
  });

  await test('eigen RSS: toevoegen, doorverwijzing controleren, te groot afkappen, en na een weigering niet opnieuw vragen', async () => {
    setKv('rss', []);
    const add = (url) => req('/api/rss', { method: 'POST', body: { url, tk: 'AAPL' } });
    nep([[/robots/, reply('', 404)], [/bank\.nl\/binnen/, reply('', 302, { Location: 'https://169.254.169.254/latest' })]]);
    await weigert(assert, add('https://bank.nl/binnen'), /openbare website/);
    assert.ok(!calls().some((c) => /169\.254/.test(c.url)));
    assert.ok(calls().every((c) => c.init.redirect === 'manual'));
    nep([[/robots/, reply('User-agent: *\nDisallow: /rss')]]);
    await weigert(assert, add('https://bank.nl/rss'), /robots/);
    nep([[/robots/, reply('', 404)], [/oud\.nl/, reply('', 301, { Location: 'https://bank.nl/rss' })], [/bank\.nl\/rss/, () => reply(feed(item(1) + '<!--' + 'x'.repeat(2e6) + '-->' + item(2)))]]);
    const r = await jsonOf(await add('https://oud.nl/rss'));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.rss[0].items.map((n) => n.headline), ['Kop 1 vet'], 'na 512 kB stopt het lezen');
    assert.equal(r.rss[0].tk, 'AAPL');
    assert.equal((await jsonOf(await req('/api/data?part=extra'))).ext2.rss[0].n, 'Bank & co');
    await weigert(assert, add('https://oud.nl/rss'), /staat er al/);
    // Binnen twee uur niets; daarna één verzoek; na een 403 nooit meer
    const later = (u) => new Date(Date.now() + u * 3600e3);
    nep([[/oud\.nl/, reply('', 403)]]);
    await rssStep(env, later(1)); assert.equal(calls().length, 0);
    await rssStep(env, later(3)); assert.equal(calls().length, 1);
    await rssStep(env, later(300)); assert.equal(calls().length, 1);
    assert.equal(JSON.parse(kv('rss'))[0].items.length, 1, 'eerdere koppen blijven');
    setKv('rss', Array.from({ length: 5 }, (_, i) => ({ id: 'x' + i, u: 'https://a.nl/' + i, items: [], stop: true })));
    await weigert(assert, add('https://bank.nl/rss'), /haal er eerst een weg/);
    assert.equal((await jsonOf(await req('/api/rss', { method: 'POST', body: { del: 'x1' } }))).rss.length, 4);
    setKv('rss', []);
  });

  await test('zoeken in het nieuwsarchief: alle woorden, aandeel en periode; leestekens tellen letterlijk', async () => {
    await req('/api/news');   // maakt de tabel
    const ins = DB.db.prepare('INSERT OR REPLACE INTO news_hist (tk, t, headline, source, url, summary) VALUES (?,?,?,?,?,?)');
    const dag = (d) => Date.now() - d * 864e5;
    ins.run('ZKA', dag(5), 'Omzet stijgt 10% door chips', 'Krant', 'https://z.nl/1', '');
    ins.run('ZKB', dag(6), 'Nieuwe chips van concurrent', 'Krant', 'https://z.nl/2', 'omzet onbekend');
    ins.run('ZKA', dag(200), 'Omzet en chips vorig jaar', 'Krant', 'https://z.nl/3', null);
    const zoek = async (q) => (await jsonOf(await req('/api/news/zoek?' + q))).items.map((n) => n.url.slice(-1)).join('');
    assert.equal(await zoek('q=CHIPS+omzet&dagen=31'), '12');
    assert.equal(await zoek('q=chips&tk=zka&dagen=366'), '13');
    assert.equal(await zoek('q=10%25+door&dagen=31'), '1');
    assert.equal(await zoek('q=chips+1%25d&dagen=31'), '');
    await weigert(assert, req('/api/news/zoek?q='), /Typ een woord/);
  });
};
