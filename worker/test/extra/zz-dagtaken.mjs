// De dagtaken draaien één keer per dag in een eigen ronde buiten de handelsuren, en een fout in de ene houdt de rest niet tegen
export default async ({ test, assert, kv, setKv, cronRun, nep, reply, DB }) => {
  await test('dagtaken: één keer per dag, in een eigen ronde, zonder fouten', async () => {
    nep([[/t212\.test/, () => reply({ items: [], nextPagePath: null })]]);
    const fouten = [], was = console.error;
    console.error = (...a) => fouten.push(a.join(' '));
    setKv('orders_synced', '2027-06-05'); setKv('dagtaken', '');
    const t = Date.parse('2027-06-05T03:00:00Z');   // zaterdagnacht
    try {
      await cronRun({ cron: '*/10 * * * *', scheduledTime: t });
      assert.equal(kv('dagtaken'), '2027-06-05');
      const n = DB.db.prepare("SELECT COUNT(*) AS n FROM kv WHERE key = 'terugblik'").get().n;
      assert.equal(n, 1, 'de taken hebben gedraaid');
    } finally { console.error = was; }
    assert.deepEqual(fouten.filter((x) => /dagtaak/.test(x)), []);
  });
};
