// A kiln event belongs to a day, not to a note: notes that name the same event on the same
// day share one calendar event, which stays until no note names it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld } = require('./harness');
const { TAB } = require('./fixture');

const DT = 'Higher Fire · Kiln Notes & Events';
const JT = 'Higher Fire · JTown';
const FRI = '2026-10-09';
const SAT = '2026-10-10';
const SUN = '2026-10-11';

/** Today is Fri, Oct 9; each note is a key of `replies`, which says what Gemini returns for it. */
function sharedWorld(replies) {
  const world = createWorld({
    tabs: {
      [TAB]: [
        ['Date', '', 'Downtown', 'JTown', '# OX Carts'],
        ['Fri, Oct 9', '', '', '', ''],
        ['Sat, Oct 10', '', '', '', ''],
        ['Sun, Oct 11', '', '', '', ''],
      ],
    },
  });
  world.gemini.parse = (note) => {
    if (!replies[note.note]) throw new Error(`No reply for "${note.note}"`);
    return { id: note.id, events: replies[note.note] };
  };
  const rows = { [FRI]: 1, [SAT]: 2, [SUN]: 3 };
  world.note = (day, text, column = 2) => world.setCell(TAB, rows[day], column, text);
  return world;
}

const allDay = (title, date) => ({ title, date });

/** "title" for an all-day event on `iso`, "HH:MM title" for a timed one. */
function onDay(world, calendar, iso) {
  return world
    .events(calendar)
    .filter((e) => world.fn.isoDate_(e.allDay ? e.date : e.start) === iso)
    .map((e) => (e.allDay ? e.title : `${String(e.start.getHours()).padStart(2, '0')}:${String(e.start.getMinutes()).padStart(2, '0')} ${e.title}`))
    .sort();
}

const entries = (world) => world.state().map((name) => JSON.parse(world.props[name]));
const holders = (world, id) => entries(world).filter((entry) => entry.ids.includes(id)).length;
const eventId = (world, calendar, title) => world.events(calendar).find((e) => e.title === title).id;

const REPLIES = {
  'Load bisque, fire bisque tmro': [allDay('Load Bisque', FRI), allDay('Fire Bisque', SAT)],
  'Fire bisque': [allDay('Fire Bisque', SAT)],
  'FIRE BISQUE, unload reduction': [allDay('fire bisque ', SAT), allDay('Unload Reduction', SAT)],
  'Load bisque': [allDay('Load Bisque', FRI)],
  'Load ox, fire bisque, unload reduction': [
    allDay('Load Oxidation', SAT),
    allDay('Fire Bisque', SAT),
    allDay('Unload Reduction', SAT),
  ],
};

test("a note's event for another day goes on that day at once", () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');

  world.fn.sync();

  assert.deepEqual(onDay(world, DT, FRI), ['🔵 Load Bisque']);
  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque']);
});

test("that day's own note, added later, shares the event instead of copying it", () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.fn.sync();
  world.note(SAT, 'FIRE BISQUE, unload reduction');

  world.fn.sync();

  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque', '🟢 Unload Reduction'], 'titles compare case-insensitively');
  assert.equal(holders(world, eventId(world, DT, 'Fire Bisque')), 2, 'both notes list it');
  assert.match(world.summary(), /1 new \(1 events added\)/, 'only the event it made counts');
  assert.deepEqual([...world.fn.findDuplicateEvents()], ['No duplicates among 3 events.']);
  const scan = world.fn.scanCalendars_();
  assert.equal(scan.tracked, 3);
  assert.equal(scan.untracked.length, 0, 'removeUntrackedEvents would leave it alone');
});

test('two new notes in the same sync make the shared event once', () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.note(SAT, 'Fire bisque');

  world.fn.sync();

  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque']);
  assert.equal(holders(world, eventId(world, DT, 'Fire Bisque')), 2);
});

test('a shared event stays while any note names it, and goes with the last one', () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.note(SAT, 'Fire bisque');
  world.fn.sync();
  const fire = eventId(world, DT, 'Fire Bisque');

  world.note(FRI, 'Load bisque');
  world.fn.sync();
  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque'], "Saturday's note still names it");
  assert.equal(eventId(world, DT, 'Fire Bisque'), fire, 'the same event, not a new one');
  assert.match(
    world.summary(),
    /1 new \(1 events added\), 1 events removed/,
    "the edited note's own event is made again, quoting the new note",
  );

  world.note(SAT, '');
  world.fn.sync();
  assert.deepEqual(onDay(world, DT, SAT), []);
  assert.match(world.summary(), /1 events removed/);
});

test("clearing the day's own note keeps the event the day before still names", () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.note(SAT, 'Fire bisque');
  world.fn.sync();

  world.note(SAT, '');
  world.fn.sync();
  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque']);

  world.note(FRI, '');
  world.fn.sync();
  assert.deepEqual(world.events(DT), []);
});

test('notes clearing together in one sync delete their shared event', () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.note(SAT, 'Fire bisque');
  world.fn.sync();

  world.note(FRI, '');
  world.note(SAT, '');
  world.fn.sync();

  assert.deepEqual(world.events(DT), []);
  assert.match(world.summary(), /2 events removed/, 'the shared event counts once');
});

test('only the same title, day, time and calendar are shared', () => {
  const world = sharedWorld({
    'Friday note': [
      allDay('Fire Bisque', SAT),
      allDay('Load Reduction', SAT),
      { title: 'Unload Oxidation', date: SAT, time: '11:00' },
    ],
    'Saturday note': [
      allDay('Fire Bisque', SUN),
      allDay('Load Oxidation', SAT),
      { title: 'Unload Oxidation', date: SAT, time: '14:00' },
      allDay('Unload Oxidation', SAT),
    ],
    'JTown Friday note': [allDay('Fire Bisque', SAT)],
  });
  world.note(FRI, 'Friday note');
  world.note(SAT, 'Saturday note');
  world.note(FRI, 'JTown Friday note', 3);

  world.fn.sync();

  assert.deepEqual(onDay(world, DT, SAT), [
    '11:00 🟢 Unload Oxidation',
    '14:00 🟢 Unload Oxidation',
    'Fire Bisque',
    '🔵 Load Oxidation',
    '🔵 Load Reduction',
    '🟢 Unload Oxidation',
  ]);
  assert.deepEqual(onDay(world, DT, SUN), ['Fire Bisque']);
  assert.deepEqual(onDay(world, JT, SAT), ['Fire Bisque'], 'another calendar gets its own');
});

test('timed events at the same day and time are shared too', () => {
  const unload = { title: 'Unload Reduction', date: SAT, time: '11:00' };
  const world = sharedWorld({
    'Unload tmro by 11am': [allDay('Load Bisque', FRI), unload],
    'Unload by 11am': [{ ...unload, title: 'unload reduction' }],
  });
  world.note(FRI, 'Unload tmro by 11am');
  world.fn.sync();
  world.note(SAT, 'Unload by 11am');

  world.fn.sync();

  assert.deepEqual(onDay(world, DT, SAT), ['11:00 🟢 Unload Reduction']);
  assert.equal(holders(world, eventId(world, DT, '🟢 Unload Reduction')), 2);

  world.note(FRI, '');
  world.fn.sync();
  assert.deepEqual(onDay(world, DT, SAT), ['11:00 🟢 Unload Reduction']);
});

test('an entry saved without signatures never matches, and its events go when its note does', () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.fn.sync();
  for (const name of world.state()) {
    const { signatures, ...old } = JSON.parse(world.props[name]);
    assert.ok(signatures, 'new entries carry signatures');
    world.props[name] = JSON.stringify(old);
  }

  world.note(SAT, 'Fire bisque');
  world.fn.sync();
  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque', 'Fire Bisque'], 'no match with the old entry');

  world.note(FRI, '');
  world.fn.sync();
  assert.deepEqual(onDay(world, DT, FRI), []);
  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque'], "only Saturday's own event is left");
  assert.match(world.summary(), /2 events removed/);
});

test("a failure removes only the events the failing note made, not the one it shares", () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.fn.sync();
  const fire = eventId(world, DT, 'Fire Bisque');
  const calendar = world.calendars[DT];
  const create = calendar.createAllDayEvent;
  calendar.createAllDayEvent = (title, ...rest) => {
    if (title.includes('Unload')) throw new (world.eval('Error'))('quota');
    return create(title, ...rest);
  };
  world.note(SAT, 'Load ox, fire bisque, unload reduction');

  world.fn.sync();

  assert.ok(world.logs.some((l) => /creating its events failed \(quota\); removed the 1 already made/.test(l.text)));
  assert.deepEqual(world.events(DT).map((e) => e.id).sort(), [eventId(world, DT, '🔵 Load Bisque'), fire].sort());
  assert.equal(world.state().length, 1, 'the failed note is not recorded');
  assert.match(world.summary(), /1 failed/);

  calendar.createAllDayEvent = create;
  world.fn.sync();
  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque', '🔵 Load Oxidation', '🟢 Unload Reduction']);
  assert.equal(eventId(world, DT, 'Fire Bisque'), fire);
});

test('a preview shares events in memory and writes nothing', () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.fn.sync();
  world.note(SAT, 'Fire bisque');
  const before = JSON.stringify(world.props);
  const events = world.allEvents().length;

  world.fn.preview();

  assert.match(world.summary(), /1 new \(0 events to add\)/);
  assert.equal(JSON.stringify(world.props), before);
  assert.equal(world.allEvents().length, events);
  assert.ok(world.logs.some((l) => /Would add Downtown 2026-10-10 "Fire bisque"\n.*\n  shares 1 event\(s\) with other items/.test(l.text)));

  world.fn.previewAll();
  assert.ok(world.logs.some((l) => /Would add Downtown 2026-10-10 "Fire bisque"\n.*\n  shares 1 event\(s\) with other items/.test(l.text)));
  assert.equal(world.allEvents().length, events);
});

const DAY = 24 * 60 * 60 * 1000;
/** Stored IDs with no event behind them. */
const deadIds = (world) => {
  const live = new Set(world.allEvents().map((e) => e.id));
  return entries(world).flatMap((entry) => entry.ids).filter((id) => !live.has(id));
};

test('a note edited into new text that names the same events keeps them all on the calendar', () => {
  const world = sharedWorld({
    ...REPLIES,
    'Load bisque; fire bisque tomorrow': REPLIES['Load bisque, fire bisque tmro'],
  });
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.fn.sync();

  world.note(FRI, 'Load bisque; fire bisque tomorrow');
  world.fn.sync();

  assert.deepEqual(onDay(world, DT, FRI), ['🔵 Load Bisque']);
  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque']);
  assert.deepEqual(deadIds(world), []);
  assert.equal(world.state().length, 1);
});

test('a note edited but still naming an event another note shares keeps that one event', () => {
  const world = sharedWorld({
    ...REPLIES,
    'Load bisque, fire bisque tomorrow!': REPLIES['Load bisque, fire bisque tmro'],
  });
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.note(SAT, 'Fire bisque');
  world.fn.sync();
  const fire = eventId(world, DT, 'Fire Bisque');

  world.note(FRI, 'Load bisque, fire bisque tomorrow!');
  world.fn.sync();

  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque']);
  assert.equal(eventId(world, DT, 'Fire Bisque'), fire);
  assert.equal(holders(world, fire), 2);
  assert.deepEqual(deadIds(world), []);
});

test("a note aging out of the window still protects the event it shares", () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.note(SAT, 'Fire bisque');
  world.fn.sync();
  const fire = eventId(world, DT, 'Fire Bisque');

  world.nowMs += 15 * DAY; // The window now starts on Saturday: Friday's note ages out.
  world.note(SAT, '');
  world.fn.sync();

  assert.equal(eventId(world, DT, 'Fire Bisque'), fire, "aged-out notes keep their events");
  assert.match(world.summary(), /0 events removed/);
});

test('a note aging out of the window still lets a new note share its event', () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.fn.sync();
  const fire = eventId(world, DT, 'Fire Bisque');

  world.nowMs += 15 * DAY;
  world.note(SAT, 'Fire bisque');
  world.fn.sync();

  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque']);
  assert.equal(eventId(world, DT, 'Fire Bisque'), fire);
  assert.deepEqual(entries(world).map((entry) => entry.ids), [[fire]]);
});

test('a reset deletes a shared event once and counts it once', () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.note(SAT, 'Fire bisque');
  world.fn.sync();
  const calendar = world.calendars[DT];
  const lookups = [];
  const getEventById = calendar.getEventById;
  calendar.getEventById = (id) => {
    lookups.push(id);
    return getEventById(id);
  };

  world.fn.reset();

  assert.deepEqual(world.events(DT), []);
  assert.equal(lookups.length, 2, 'each event looked up and deleted once');
  assert.ok(world.logs.some((l) => l.text === 'Reset: deleted 2 event(s). Run sync() to rebuild.'));
});

test('an event deleted by hand is made again, not shared, by the next note naming it', () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.fn.sync();
  delete world.calendars[DT].events[eventId(world, DT, 'Fire Bisque')];

  world.note(SAT, 'Fire bisque');
  world.fn.sync();

  assert.deepEqual(onDay(world, DT, SAT), ['Fire Bisque']);
  const fire = eventId(world, DT, 'Fire Bisque');
  assert.equal(holders(world, fire), 1, "Saturday's note lists the new event");
  assert.match(world.summary(), /1 new \(1 events added\)/);
});

const descriptionOf = (world, calendar, title) =>
  world.events(calendar).find((e) => e.title === title).description;

test("a shared event quotes the note of the day it is on, whichever note made it first", () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.fn.sync();
  assert.match(descriptionOf(world, DT, 'Fire Bisque'), /Fri, Oct 9/, "made from Friday's note");

  world.note(SAT, 'Fire bisque');
  world.fn.sync();

  const description = descriptionOf(world, DT, 'Fire Bisque');
  assert.match(description, /Sat, Oct 10/);
  assert.doesNotMatch(description, /Fri, Oct 9/);
});

test("a note for another day does not take over the day's own description", () => {
  const world = sharedWorld(REPLIES);
  world.note(SAT, 'Fire bisque');
  world.fn.sync();

  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.fn.sync();

  const description = descriptionOf(world, DT, 'Fire Bisque');
  assert.match(description, /Sat, Oct 10/);
  assert.doesNotMatch(description, /Fri, Oct 9/);
  assert.equal(world.events(DT).filter((e) => e.title === 'Fire Bisque').length, 1);
});

test("two notes that are new together leave the event with the day's own description", () => {
  const world = sharedWorld(REPLIES);
  world.note(FRI, 'Load bisque, fire bisque tmro');
  world.note(SAT, 'Fire bisque');

  world.fn.sync();

  const description = descriptionOf(world, DT, 'Fire Bisque');
  assert.match(description, /Sat, Oct 10/);
  assert.doesNotMatch(description, /Fri, Oct 9/);
});
