// Een zin per positie staat bij de notities onder een vaste sleutel zonder tijdstip (docs/js/53-volgen.js)
export default async ({ test, assert, req, jsonOf }) => {
  await test('instellingen: een zin per positie blijft staan naast een notitie bij een aankoop', async () => {
    const notes = { 'VUAG|000000000': 'De basis.', 'VUAG|1767348000000': 'Maandelijkse inleg.' };
    const r = await jsonOf(await req('/api/settings', { method: 'POST', body: { notes } }));
    assert.deepEqual(r.settings.notes, notes);
    await req('/api/settings', { method: 'POST', body: { notes: {} } });
  });
};
