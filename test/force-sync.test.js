// forceSync() rebuilds everything; with options it rebuilds one or more sources, from a date on
// or between two dates, and only those notes are read again.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld } = require('./harness');
const { TAB, kilnRows, DISCARD_TAB_DT, discardRowsDT } = require('./fixture');

const DT = 'Higher Fire · Kiln Notes & Events';
const DAY = 86400000;

/**
 * Today is Fri, Oct 9. Downtown's notes in the window are Sep 25, Oct 8, Oct 9, Oct 12 and
 * Oct 21; its discard schedule is the second source.
 */
function syncedWorld() {
  const world = createWorld({
    tabs: { [TAB]: kilnRows(), [DISCARD_TAB_DT]: discardRowsDT() },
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

test('forceSync with no options rebuilds every source', () => {
  const world = syncedWorld();
  const before = kilnIds(world);

  world.fn.forceSync();

  assert.deepEqual(kept(before, world), []);
  assert.equal(Object.keys(kilnIds(world)).length, Object.keys(before).length);
});

test('a start date rebuilds that source from that day on and leaves the rest', () => {
  const world = syncedWorld();
  const before = kilnIds(world);
  const requests = world.requests.length;

  world.fn.forceSync({ target: 'kiln', start: '2026-10-09' });

  const keep = kept(before, world);
  assert.ok(keep.length > 0, 'the days before the start date keep their events');
  assert.ok(keep.every((key) => key < '2026-10-09'), `only days before the start date kept their ID: ${keep}`);
  assert.equal(Object.keys(kilnIds(world)).length, Object.keys(before).length, 'every event is back');
  assert.equal(world.requests.length, requests + 1, 'one request');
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

test('a target leaves the other sources alone', () => {
  const world = syncedWorld();
  const discard = (w) => w.events(DT).filter((e) => /discard/i.test(e.title)).map((e) => e.id).sort();
  const discardBefore = discard(world);
  assert.ok(discardBefore.length > 0);
  const discardRequests = world.requests.filter((r) => r.kind === 'discard').length;

  world.fn.forceSync({ target: 'kiln' });

  assert.deepEqual(discard(world), discardBefore);
  assert.equal(world.requests.filter((r) => r.kind === 'discard').length, discardRequests);
});

test('a target can name several sources', () => {
  const world = syncedWorld();
  const discard = (w) => w.events(DT).filter((e) => /discard/i.test(e.title)).map((e) => e.id).sort();
  const discardBefore = discard(world);
  const kilnBefore = kilnIds(world);

  world.fn.forceSync({ target: ['kiln', 'discard'] });

  assert.notDeepEqual(discard(world), discardBefore, 'discard rebuilt');
  assert.deepEqual(kept(kilnBefore, world), [], 'kiln rebuilt');
});

test('bad options are refused before anything is deleted', () => {
  const world = syncedWorld();
  const events = world.allEvents().length;
  const bad = [
    [{ target: 'nope' }, /No source named "nope"; the sources are kiln/],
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
