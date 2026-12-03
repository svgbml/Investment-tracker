// Bronnen op aanvraag: bewaren, falen zonder iets te breken, en alleen de naam gaat naar buiten
import { risicoTekst, wikiAlinea, wikiWeken, korteNaam, BB_MAX_KEYS } from '../../src/extra-bronnen.js';
const p = (n, t) => Array.from({ length: n }, (_, i) => '<div><span>Risk ' + t + ' number ' + i + ' could harm our business &amp; results in several ways.</span></div>').join('');
export default async ({ test, assert, req, jsonOf, kv, DB, env, reply, nep, calls }) => {
  await test('10-K: Item 1A zonder inhoudsopgave en verwijzingen', () => {
    const html = '<table><tr><td>Item 1A.</td><td>Risk Factors</td></tr><tr><td>Item 1B.</td><td>Unresolved</td></tr></table>' +
      '<div>Business. For more, see <a href="#x">Item 1A. Risk Factors</a> below in this report.</div>' + p(5, 'business') +
      '<div><span style="x">Item&#160;1A.</span> <span>Risk Factors</span></div>' + p(60, 'echt') + '<div>As said in Item 1A above, this remains a risk for us.</div><p><b>Item 1B.</b> Unresolved Staff Comments</p>' + p(5, 'staf');
    const t = risicoTekst(html);
    assert.equal((t.match(/Risk echt/g) || []).length, 60);
    assert.ok(!/business number|staf/.test(t) && t.includes('business & results'));
    assert.equal(risicoTekst('<p>Geen kopjes</p>'), '');
  });
  await test('Wikipedia: eerste echte alinea, weken en korte naam', () => {
    assert.equal(wikiAlinea('<div class="mw-parser-output"><p>Kader</p><p><b>ASML</b><sup>[1]</sup> is een bedrijf dat machines maakt voor de productie van chips &amp; meer.</p>'), 'ASML is een bedrijf dat machines maakt voor de productie van chips & meer.');
    assert.deepEqual(wikiWeken(Array.from({ length: 15 }, (_, i) => ({ timestamp: '202601' + String(i + 1).padStart(2, '0') + '00', views: i < 8 ? 1 : 3 }))), [['2026-01-08', 1], ['2026-01-15', 3]]);
    assert.equal(korteNaam('Eli Lilly and Company'), 'Eli Lilly');
  });
  const en = '<link rel="canonical" href="https://en.wikipedia.org/wiki/Apple_Inc."><li class="interwiki-nl x"><a href="https://nl.wikipedia.org/wiki/Apple_Inc.">nl</a><th><a>Traded as</a></th><div class="mw-parser-output">';
  await test('Wikipedia via de Worker: één keer ophalen, daarna uit kv', async () => {
    nep([[/en\.wikipedia\.org/, reply(en)], [/nl\.wikipedia\.org/, reply('<div class="mw-parser-output"><p><b>Apple</b> is een Amerikaans bedrijf dat telefoons, computers en diensten maakt.</p>')], [/pageviews/, reply({ items: [] })]]);
    const u = '/api/bronnen?deel=wiki&sym=AAPL&naam=Apple';
    const a = await jsonOf(await req(u));
    assert.equal(a.taal, 'nl', JSON.stringify(a));
    const n = calls().length;
    assert.ok(n === 3 && calls().every((x) => !/\/api\/rest_v1\/page|api\.php/.test(x.url)));
    await req(u);
    assert.equal(calls().length, n);
  });
  await test('een bron die weigert geeft uitleg, en een oud antwoord blijft staan', async () => {
    nep([[/wikipedia/, reply('nee', 403)], [/api\.fda\.gov/, reply('nee', 429)]]);
    DB.db.prepare("UPDATE kv SET value = REPLACE(value, SUBSTR(value, 6, 13), '1000000000000') WHERE key = 'bb_wiki_AAPL'").run();
    assert.equal((await jsonOf(await req('/api/bronnen?deel=wiki&sym=AAPL&naam=Apple'))).oud, true);
    const r = await req('/api/bronnen?deel=fda&sym=PFE&naam=Pfizer');
    assert.equal(r.status, 400);
    assert.match((await jsonOf(r)).error, /429/);
    const n = calls().length;
    await req('/api/bronnen?deel=fda&sym=PFE&naam=Pfizer');
    assert.equal(calls().length, n, 'na een limiet niet opnieuw vragen');
    assert.equal((await req('/api/bronnen?deel=wiki&sym=../x&naam=Apple')).status, 400);
  });
  await test('openFDA en USAspending: omzetten en alleen de naam meesturen', async () => {
    DB.db.prepare("DELETE FROM kv WHERE key = 'src_health'").run();
    nep([[/drugsfda/, reply({ results: [{ application_number: 'NDA123', products: [{ brand_name: 'X' }], submissions: [{ submission_type: 'ORIG', submission_status: 'AP', submission_status_date: '20260102' }, { submission_type: 'SUPPL', submission_status: 'AP', submission_status_date: '20260303', submission_class_code_description: 'Labeling' }] }] })],
      [/enforcement/, reply({ error: {} }, 404)], [/usaspending/, reply({ results: [{ 'Award Amount': 5e6, 'Recipient Name': 'PALANTIR', generated_internal_id: 'CONT_1' }] })]]);
    const f = await jsonOf(await req('/api/bronnen?deel=fda&sym=PFE&naam=Pfizer%20Inc.'));
    assert.deepEqual([f.ok.length, f.ok[0].d, f.terug.length], [1, '2026-01-02', 0]);
    const o = await jsonOf(await req('/api/bronnen?deel=opdrachten&sym=PLTR&naam=Palantir%20Technologies%20Inc.'));
    assert.equal(o.lijst[0].usd, 5e6);
    assert.deepEqual(JSON.parse(calls().pop().init.body).filters.recipient_search_text, ['Palantir Technologies']);
  });
  await test('beursgangen: Finnhub, en FMP als reserve', async () => {
    const d = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10), e = (o) => ({ env: Object.assign({}, env, o) });
    nep([[/calendar\/ipo/, reply({}, 403)], [/ipos-calendar/, reply([{ symbol: 'NEW', date: d, company: 'Nieuw Inc.' }])]]);
    const a = await jsonOf(await req('/api/bronnen?deel=ipo', e({ FINNHUB_KEY: 'x', FMP_KEY: 'y' })));
    assert.equal(a.lijst && a.lijst[0].sym, 'NEW', JSON.stringify(a));
    DB.db.prepare("DELETE FROM kv WHERE key IN ('bb_ipo', 'src_health')").run();
    nep([[/calendar\/ipo/, reply({ ipoCalendar: [{ date: d, symbol: 'ABC', name: 'Abc', status: 'expected' }, { date: d, symbol: 'W', name: 'Weg', status: 'withdrawn' }] })]]);
    assert.equal((await jsonOf(await req('/api/bronnen?deel=ipo', e({ FINNHUB_KEY: 'x' })))).lijst.length, 1);
  });
  await test('10-K via de SEC: lijst, tekst per verslag, en opruimen tot het maximum', async () => {
    const f = { form: ['10-Q', '10-K', '10-K'], accessionNumber: ['1-1', '1-2', '1-3'], primaryDocument: ['q.htm', 'a.htm', 'b.htm'], filingDate: ['2026-05-01', '2026-02-01', '2025-02-01'], reportDate: ['', '2025-12-31', '2024-12-31'] };
    DB.db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('sec_cik', ?)").run(JSON.stringify({ TST: '0000000123' }));
    for (let i = 0; i < BB_MAX_KEYS + 10; i++) DB.db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run('bb_vul_' + i, '{"t":1000000000000,"d":{}}');
    nep([[/submissions\/CIK/, reply({ filings: { recent: f } })], [/Archives/, reply('<div>Item 1A. Risk Factors</div>' + p(50, 'x') + '<div>Item 1B. Geen</div>')]]);
    const e = { env: Object.assign({}, env, { SEC_CONTACT: 'a@b.test' }) };
    assert.deepEqual((await jsonOf(await req('/api/bronnen?deel=10k&sym=TST', e))).lijst.map((x) => x.jaar), ['2025', '2024']);
    assert.match((await jsonOf(await req('/api/bronnen?deel=10k&sym=TST&doc=1', e))).tekst, /Risk x number 49/);
    assert.ok(kv('bb_10k_13') && calls().pop().url.endsWith('/13/b.htm'));
    assert.equal(DB.db.prepare("SELECT COUNT(*) AS n FROM kv WHERE key > 'bb_' AND key < 'bb~'").get().n, BB_MAX_KEYS);
    assert.equal((await req('/api/bronnen?deel=10k&sym=TST')).status, 400);
  });
  DB.db.prepare("DELETE FROM kv WHERE key > 'bb_' AND key < 'bb~' OR key IN ('sec_cik', 'bronnen_tel', 'src_health')").run();
};
