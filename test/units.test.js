const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld } = require('./harness');
const { TAB, kilnRows } = require('./fixture');

const world = createWorld({ tabs: { [TAB]: kilnRows() } });
// The real styles, to check the configuration itself rather than the pinned test ones.
const realStyles = createWorld({ tabs: {}, pinStyles: false });
const fn = world.fn;
const date = (y, m, d) => new world.context.Date(y, m - 1, d);
const iso = (d) => fn.isoDate_(d);
// Values built inside the script's sandbox have its own Array/Object prototypes.
const plain = (value) => JSON.parse(JSON.stringify(value));

test('parseRowDate_ reads the sheet date with or without a weekday', () => {
  assert.equal(iso(fn.parseRowDate_('Fri, Oct 9', 2026)), '2026-10-09');
  assert.equal(iso(fn.parseRowDate_('Oct 9', 2026)), '2026-10-09');
  assert.equal(iso(fn.parseRowDate_('Wed August 19', 2026)), '2026-08-19');
  assert.equal(iso(fn.parseRowDate_('  Thu, Dec 31 ', 2026)), '2026-12-31');
});

test('parseRowDate_ rejects rows that are not dates', () => {
  for (const value of ['', 'Date', '-- KILN NOTES 2026 --', 'Foo 12', 'Oct']) {
    assert.equal(fn.parseRowDate_(value, 2026), null, value);
  }
});

test("findYearTab_ matches the year's kiln tab loosely", () => {
  const sheets = (...names) => names.map((name) => ({ getName: () => name }));
  const real = ['DT Events 2026', 'JTown Events 2026', 'Show Prep Timeline'];
  const found = (names, year) => fn.findYearTab_(sheets(...names), year)?.getName();

  assert.equal(found([...real, 'Kiln Notes 2026'], 2026), 'Kiln Notes 2026');
  assert.equal(found([...real, 'KILN notes 2027 '], 2027), 'KILN notes 2027 ');
  assert.equal(found([...real, 'Kiln Notes 2026'], 2027), undefined);
  assert.throws(
    () => fn.findYearTab_(sheets('Kiln Notes 2026', 'Copy of Kiln Notes 2026'), 2026),
    /Several tabs match 2026/,
  );
});

test('cellsFromRows_ finds studio columns by header name, wherever they are', () => {
  const rows = [
    ['Date', '', 'Downtown', '# OX Carts', '', 'JTown'],
    ['Fri, Oct 9', '', 'Downtown note', '2', '', 'JTown note'],
  ];
  const cells = fn.cellsFromRows_(rows, 2026, date(2026, 10, 1), date(2026, 10, 31));
  assert.deepEqual(
    plain(cells.map((c) => [c.studio.header, c.text])),
    [
      ['Downtown', 'Downtown note'],
      ['JTown', 'JTown note'],
    ],
  );
});

test('cellsFromRows_ fails loudly when a studio column is missing', () => {
  const rows = [['Date', '', 'Downtown'], ['Fri, Oct 9', '', 'note']];
  assert.throws(
    () => fn.cellsFromRows_(rows, 2026, date(2026, 10, 1), date(2026, 10, 31)),
    /No "JTown" column/,
  );
  assert.throws(
    () => fn.cellsFromRows_([['Day'], ['Fri, Oct 9']], 2026, date(2026, 10, 1), date(2026, 10, 31)),
    /No header row/,
  );
});

test('cellsFromRows_ keeps only the window, skips blanks and normalizes spaces', () => {
  const cells = fn.cellsFromRows_(kilnRows(), 2026, date(2026, 9, 25), date(2026, 10, 23));
  const texts = cells.map((c) => c.text);
  assert.ok(!texts.includes('Before the window'));
  assert.ok(!texts.includes('After the window'));
  assert.ok(texts.includes('Reduction to be fired'), 'collapses runs of spaces');
  assert.equal(cells.length, 9);
});

test('cellsFromRows_ selects the whole row, up to the last column with a header', () => {
  const cells = fn.cellsFromRows_(kilnRows(), 2026, date(2026, 10, 9), date(2026, 10, 9));
  assert.deepEqual(
    plain(cells.map((c) => c.rowRange)),
    ['A7:E7', 'A7:E7'],
  );
  assert.equal(cells[0].dateLabel, 'Fri, Oct 9');
});

test('columnLetter_ converts zero-based indexes like a spreadsheet', () => {
  const letters = [0, 4, 25, 26, 27, 51, 52, 701, 702].map(fn.columnLetter_);
  assert.deepEqual(letters, ['A', 'E', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA']);
});

test('validateParsed_ drops malformed or implausibly distant timed items', () => {
  const cell = { date: date(2026, 10, 9), text: 'raw note' };
  const parsed = fn.validateParsed_(
    {
      events: [
        { title: '  Bisque loading ', date: '2026-10-09' },
        { title: '', date: '2026-10-09' },
        { title: 'Unload', date: '2026-10-10', time: '11:00' },
        { title: 'Bad time', date: '2026-10-10', time: '25:00' },
        { title: 'Bad date', date: 'Oct 10', time: '11:00' },
        { title: 'No date', time: '11:00' },
        { title: 'Too far', date: '2027-10-10', time: '11:00' },
      ],
    },
    cell,
  );
  assert.deepEqual(plain(parsed), {
    activities: [{ title: 'Bisque loading', date: '2026-10-09' }],
    timed: [{ title: 'Unload', date: '2026-10-10', time: '11:00' }],
  });
});

test("validateParsed_ keeps an all-day event's date within a week of the note's", () => {
  const cell = { date: date(2026, 10, 9), text: 'raw note' };
  const parsed = fn.validateParsed_(
    {
      events: [
        { title: 'Fire Bisque', date: '2026-10-10' },
        { title: 'Last week', date: '2026-10-02' },
        { title: 'No date' },
        { title: 'Bad date', date: 'Oct 10' },
        { title: 'Not a day', date: '2026-13-45' },
        { title: 'Too far', date: '2026-10-17' },
      ],
    },
    cell,
  );
  assert.deepEqual(plain(parsed.activities), [
    { title: 'Fire Bisque', date: '2026-10-10' },
    { title: 'Last week', date: '2026-10-02' },
    { title: 'No date', date: '2026-10-09' },
    { title: 'Bad date', date: '2026-10-09' },
    { title: 'Not a day', date: '2026-10-09' },
    { title: 'Too far', date: '2026-10-09' },
  ]);

  const endOfMonth = { date: date(2026, 10, 30), text: 'raw note' };
  const rolled = fn.validateParsed_({ events: [{ title: 'Fire Bisque', date: '2026-10-32' }] }, endOfMonth);
  assert.deepEqual(plain(rolled.activities), [{ title: 'Fire Bisque', date: '2026-10-30' }], 'no such day');
});

test('validateParsed_ counts days, not hours, across a clock change', () => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles'; // Clocks go back on Sun, Nov 1, 2026.
  try {
    const cell = { date: date(2026, 10, 28), text: 'raw note' };
    const parsed = fn.validateParsed_(
      {
        events: [
          { title: 'Fire Bisque', date: '2026-11-04' },
          { title: 'Unload Bisque', date: '2026-11-04', time: '11:00' },
          { title: 'Too far', date: '2026-11-05' },
        ],
      },
      cell,
    );
    assert.deepEqual(plain(parsed), {
      activities: [
        { title: 'Fire Bisque', date: '2026-11-04' },
        { title: 'Too far', date: '2026-10-28' },
      ],
      timed: [{ title: 'Unload Bisque', date: '2026-11-04', time: '11:00' }],
    });
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test('validateParsed_ falls back to the raw note, on its own day, when nothing usable is left', () => {
  const cell = { date: date(2026, 10, 9), text: 'raw note' };
  for (const reply of [{}, { events: [] }, { events: [{ title: '  ', date: '2026-10-10' }] }]) {
    assert.deepEqual(plain(fn.validateParsed_(reply, cell).activities), [
      { title: 'raw note', date: '2026-10-09' },
    ]);
  }
});

test('styleOf_ checks unloading before loading', () => {
  const stage = (title) => fn.styleOf_(title)?.name ?? null;
  assert.equal(stage('Bisque unloaded'), 'Unloading');
  assert.equal(stage('Reduction unload (late)'), 'Unloading');
  assert.equal(stage('Lowfire bisque unloading'), 'Unloading');
  assert.equal(stage('Bisque loaded'), 'Loading');
  assert.equal(stage('Oxidation to be loaded'), 'Loading');
});

test('styleOf_ recognizes every kiln stage and leaves the rest alone', () => {
  const stage = (title) => fn.styleOf_(title)?.name ?? null;
  assert.equal(stage('Studio closed for the holiday'), 'Closure');
  assert.equal(stage('Studio closes early'), 'Closure');
  assert.equal(stage('Reduction cooling'), 'Cooling');
  assert.equal(stage('Reduction to be fired'), 'Firing');
  assert.equal(stage('Fire bisque'), 'Firing');
  assert.equal(stage('Cart 3 introduced!'), null);
});

test('styleOf_ recognizes the action-first titles the prompt asks for', () => {
  const stage = (title) => fn.styleOf_(title)?.name ?? null;
  assert.equal(stage('Load Bisque'), 'Loading');
  assert.equal(stage('Unload Reduction'), 'Unloading');
  assert.equal(stage('Unload Reduction, possibly in the afternoon'), 'Unloading');
  assert.equal(stage('Fire Reduction'), 'Firing');
  assert.equal(stage('Reduction cooling'), 'Cooling');
  assert.equal(stage('Reduction stand by'), null);
});

test("describeParsed_ lists events with their style, dating those off the note's day", () => {
  const text = fn.describeParsed_(
    {
      activities: [
        { title: 'Load Bisque', date: '2026-10-09' },
        { title: 'Fire Bisque', date: '2026-10-10' },
      ],
      timed: [{ title: 'Unload Reduction', date: '2026-10-10', time: '11:00' }],
    },
    '2026-10-09',
  );
  assert.equal(
    text,
    'Load Bisque [Loading] · 2026-10-10 Fire Bisque [Firing] · 2026-10-10 11:00 Unload Reduction [Unloading]',
  );
});

test('cellKey_ changes with studio, date or text, and only those', () => {
  const studio = (header) => ({ header });
  const base = { studio: studio('Downtown'), date: date(2026, 10, 9), text: 'note', rowRange: 'A7:E7' };
  const key = fn.cellKey_(base);
  assert.equal(fn.cellKey_({ ...base, rowRange: 'A8:E8' }), key, 'moving rows is not an edit');
  assert.notEqual(fn.cellKey_({ ...base, studio: studio('JTown') }), key);
  assert.notEqual(fn.cellKey_({ ...base, date: date(2026, 10, 10) }), key);
  assert.notEqual(fn.cellKey_({ ...base, text: 'note!' }), key);
});

test('every configured style color is a valid legacy color ID', () => {
  for (const style of realStyles.eval('CONFIG.EVENT_STYLES')) {
    if (style.colorId === undefined) continue;
    assert.match(String(style.colorId), /^([1-9]|1[01])$/, style.name);
  }
});
