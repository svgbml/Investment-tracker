// addTile: de tegel komt op zijn plek, en een fout in de ene tegel breekt de andere niet
const voor = TILES.length;
addTile('test-plek', 'kapot', () => { throw new Error('expres'); });
addTile('test-plek', 'goed', (c) => '<section class="tile">' + c + '</section>');
const wasErr = console.error; console.error = () => {};
T('slotTiles: alleen de goede tegel, met naam', slotTiles('test-plek', 'x').join(''), '<section data-tile="goed" class="tile">x</section>');
console.error = wasErr;
TILES.length = voor;
