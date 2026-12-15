// forceSync() rebuilds everything; with options it rebuilds the kiln calendar (kiln notes,
// discard days and closures) or the classes calendar, from a date on or between two dates, and
// only those days are read again.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld } = require('./harness');
const { TAB, kilnRows, DISCARD_TAB_DT, discardRowsDT, eventsTabs } = require('./fixture');

const DT = 'Higher Fire · Kiln Notes & Events';
const CLASSES = 'Higher Fire · Classes';
const DAY = 86400000;

/**
 * Today is Fri, Oct 9. Downtown's notes in the window are Sep 25, Oct 8, Oct 9, Oct 12 and
 * Oct 21; it also has a discard schedule and an events tab (classes and closures).
 */
function syncedWorld() {
  const world = createWorld({
    tabs: { ...eventsTabs(), [DISCARD_TAB_DT]: discardRowsDT() },
  });
  world.eval('CONFIG.STUDIOS.forEach((studio) => { studio.enabled = studio.header === "Downtown"; })');
  world.fn.sync();
  return world;
}

/** The ID of each kiln-note event (not the discard days) by "YYYY-MM-DD title". */
function kilnIds(world) {
  return Object.fromEntries(
    world.events(DT).filter((e) => !/discard day/i.test(e.title)).map((e) => [`${world.fn.isoDate_(e.allDay ? e.date : e.start)} ${e.title}`, e.id]),
  );
}

/** Which of the events in `before` are still there with the same ID. */
function kept(before, world) {
  const now = kilnIds(world);
  return Object.keys(before).filter((key) => now[key] === before[key]).sort();
}

const notesSentToGemini = (world) =>
  world.requests.filter((r) => r.kind === 'kiln').flatMap((r) => r.notes.map((n) => n.date));

/** The IDs of the classes calendar's events. */
const classIds = (world) => world.events(CLASSES).map((e) => e.id).sort();
/** The IDs of the discard days and closures, which share the kiln calendar. */
const otherIds = (world) =>
  world.events(DT).filter((e) => /discard day|clos/i.test(e.title)).map((e) => e.id).sort();

test('forceSync with no options rebuilds every calendar', () => {
  const world = syncedWorld();
  const before = kilnIds(world);
  const classes = classIds(world);
  assert.ok(classes.length > 0);

  world.fn.forceSync();

  assert.deepEqual(kept(before, world), []);
  assert.equal(Object.keys(kilnIds(world)).length, Object.keys(before).length);
  assert.equal(classIds(world).length, classes.length);
  assert.ok(classIds(world).every((id) => !classes.includes(id)), 'classes rebuilt');
});

test('a start date rebuilds that source from that day on and leaves the rest', () => {
  const world = syncedWorld();
  const before = kilnIds(world);
  const kilnRequests = world.requests.filter((r) => r.kind === 'kiln').length;

  world.fn.forceSync({ target: 'kiln', start: '2026-10-09' });

  const keep = kept(before, world);
  assert.ok(keep.length > 0, 'the days before the start date keep their events');
  assert.ok(keep.every((key) => key < '2026-10-09'), `only days before the start date kept their ID: ${keep}`);
  assert.equal(Object.keys(kilnIds(world)).length, Object.keys(before).length, 'every event is back');
  assert.equal(world.requests.filter((r) => r.kind === 'kiln').length, kilnRequests + 1, 'one request');
  assert.deepEqual(
    notesSentToGemini(world).slice(-3),
    ['2026-10-09', '2026-10-12', '2026-10-21'],
    'only the notes from the start date on were read again',
  );
});

test('a range rebuilds only the days between its two dates', () => {
  const world = syncedWorld();
  const before = kilnIds(world);

  world.fn.forceSync({ target: 'kiln', range: { start: '2026-10-08', end: '2026-10-09' } });

  const keep = kept(before, world);
  assert.ok(keep.some((key) => key.startsWith('2026-09-25')), 'before the range: kept');
  assert.ok(keep.some((key) => key.startsWith('2026-10-12')), 'after the range: kept');
  assert.ok(keep.some((key) => key.startsWith('2026-10-21')), 'after the range: kept');
  assert.ok(!keep.some((key) => key.startsWith('2026-10-08') || key.startsWith('2026-10-09')), 'in the range: rebuilt');
  assert.deepEqual(notesSentToGemini(world).slice(-2), ['2026-10-08', '2026-10-09']);
  assert.equal(Object.keys(kilnIds(world)).length, Object.keys(before).length, 'every event is back');
});

test('the kiln target rebuilds the kiln calendar and leaves the classes calendar alone', () => {
  const world = syncedWorld();
  const classes = classIds(world);
  const others = otherIds(world);
  assert.ok(others.length > 0, 'there are discard days and closures');
  const classRequests = world.requests.filter((r) => r.kind === 'classes').length;

  world.fn.forceSync({ target: 'kiln' });

  assert.deepEqual(classIds(world), classes);
  assert.equal(world.requests.filter((r) => r.kind === 'classes').length, classRequests);
  assert.ok(otherIds(world).every((id) => !others.includes(id)), 'discard days and closures rebuilt');
});

test('the classes target rebuilds the classes calendar and leaves the kiln calendar alone', () => {
  const world = syncedWorld();
  const kiln = world.events(DT).map((e) => e.id).sort();
  const classes = classIds(world);
  const kilnRequests = world.requests.filter((r) => r.kind !== 'classes').length;

  world.fn.forceSync({ target: 'classes' });

  assert.deepEqual(world.events(DT).map((e) => e.id).sort(), kiln);
  assert.ok(classIds(world).every((id) => !classes.includes(id)), 'classes rebuilt');
  assert.equal(classIds(world).length, classes.length);
  assert.equal(world.requests.filter((r) => r.kind !== 'classes').length, kilnRequests);
});

test('a target can name both calendars', () => {
  const world = syncedWorld();
  const classes = classIds(world);
  const kilnBefore = kilnIds(world);

  world.fn.forceSync({ target: ['kiln', 'classes'] });

  assert.deepEqual(kept(kilnBefore, world), []);
  assert.ok(classIds(world).every((id) => !classes.includes(id)));
});

test('bad options are refused before anything is deleted', () => {
  const world = syncedWorld();
  const events = world.allEvents().length;
  const bad = [
    [{ target: 'nope' }, /No calendar named "nope"; the calendars are kiln, classes/],
    [{ target: ['kiln', 'discard'] }, /No calendar named "discard"/],
    [{ start: 'soon' }, /start must be a date like 2026-12-06/],
    [{ start: '2026-02-31' }, /start must be a date like 2026-12-06/],
    [{ range: { start: '2026-10-09' } }, /range needs a start and an end/],
    [{ range: { end: '2026-10-09' } }, /range needs a start and an end/],
    [{ range: { start: '2026-10-10', end: '2026-10-09' } }, /end is before start/],
    [{ start: '2026-10-09', range: { start: '2026-10-09', end: '2026-10-10' } }, /either start or range/],
    [{ range: { start: '2026-10-09', end: 'later' } }, /end must be a date like 2026-12-06/],
  ];
  for (const [options, message] of bad) {
    assert.throws(() => world.fn.forceSync(options), message, JSON.stringify(options));
  }
  assert.equal(world.allEvents().length, events);
  assert.equal(world.lock.held, false, 'the lock is released');
});

test('a range reaching before the sync window leaves the older events alone', () => {
  const world = syncedWorld();
  world.nowMs += 20 * DAY; // Today is Oct 29: the window now starts Oct 15.
  const before = kilnIds(world);

  world.fn.forceSync({ target: 'kiln', start: '2026-09-01' });

  const keep = kept(before, world);
  for (const day of ['2026-09-25', '2026-10-08', '2026-10-09', '2026-10-12']) {
    assert.ok(keep.some((key) => key.startsWith(day)), `${day} kept`);
  }
  assert.ok(!keep.some((key) => key.startsWith('2026-10-21')), 'inside the window: rebuilt');
  assert.ok(world.logs.some((l) => /outside the sync window/.test(l.text)));
});

test('an event another note outside the range still names is kept', () => {
  const world = createWorld({
    tabs: {
      [TAB]: [
        ['Date', '', 'Downtown', 'JTown', '# OX Carts'],
        ['Fri, Oct 9', '', 'plan', '', ''],
        ['Sat, Oct 10', '', 'again', '', ''],
      ],
    },
  });
  world.eval('CONFIG.STUDIOS.forEach((studio) => { studio.enabled = studio.header === "Downtown"; })');
  const replies = {
    plan: [{ title: 'Fire Bisque', date: '2026-10-10' }],
    again: [{ title: 'Fire Bisque', date: '2026-10-10' }],
  };
  world.gemini.parse = (note) => ({ id: note.id, events: replies[note.note] });
  world.fn.sync();
  const [event] = world.events(DT);

  world.fn.forceSync({ target: 'kiln', range: { start: '2026-10-10', end: '2026-10-10' } });

  assert.equal(world.events(DT).length, 1);
  assert.equal(world.events(DT)[0].id, event.id, "Friday's note still names it");
});

test('forceSync with options takes the lock once', () => {
  const world = syncedWorld();

  const waits = world.lockWaits.length;

  world.fn.forceSync({ target: 'kiln', start: '2026-10-09' });

  assert.equal(world.lockWaits.length, waits + 1);
  assert.equal(world.lock.held, false);
});
