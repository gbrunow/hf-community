/**
 * Syncs the studio kiln log (a Google Sheet) into one Google Calendar per studio.
 *
 * Every non-empty studio cell becomes one all-day event per kiln activity it mentions
 * ("Reduction unloaded", "Bisque loading"). Anything at a clock time ("unload by ~4pm",
 * "unload 10/10 by 11am") becomes a timed event instead.
 * Gemini parses the free-form notes; each cell is parsed once and remembered by a hash
 * of its content, so an edited cell has its events replaced and a cleared cell has
 * them removed.
 *
 * Setup:
 *   1. Project Settings → Script properties → add SOURCE_SPREADSHEET_ID (the long id in
 *      the source sheet's URL) and GEMINI_API_KEY. Kept out of the code so pasting in a
 *      new version doesn't wipe them. Optional overrides:
 *        GEMINI_MODEL           replaces CONFIG.DEFAULT_GEMINI_MODEL, e.g. to pin one model.
 *        SYNC_INTERVAL_MINUTES  replaces CONFIG.DEFAULT_SYNC_INTERVAL_MINUTES; sync() picks
 *                               up a change on its next run.
 *        SYNC_MAX_DAYS_AHEAD    replaces CONFIG.DEFAULT_SYNC_MAX_DAYS_AHEAD.
 *        GEMINI_THINKING_LEVEL  replaces CONFIG.DEFAULT_GEMINI_THINKING_LEVEL; "default"
 *                               omits the setting, for models that don't accept it.
 *        GEMINI_PREVIEW_MODEL   used by preview() instead of the sync model, to try a
 *                               model out before switching GEMINI_MODEL to it.
 *   2. Project Settings → set the time zone to the studio's.
 *   3. Run preview() and check the log. Nothing is written.
 *   4. Run sync() once, then installTrigger().
 */

// The interval the current trigger was installed with; Apps Script can't report it.
const INSTALLED_INTERVAL_PROPERTY = 'trigger:intervalMinutes';

// The only intervals Apps Script time-based triggers support.
const ALLOWED_INTERVAL_MINUTES = [
  1, 5, 10, 15, 30, 60, 120, 240, 360, 480, 720,
];

/**
 * Logs what sync() would do, over a wider past window so there's more to look at.
 * Declared first so it's the editor's default Run target.
 */
function preview() {
  run_({ dryRun: true, pastDays: 14 });
}

/**
 * Like preview(), but parses every note again instead of skipping the ones already synced,
 * to see what a full re-parse would produce. Writes nothing.
 */
function previewAll() {
  run_({ dryRun: true, pastDays: 14, ignoreState: true });
}

function sync() {
  withLock_('sync', syncNow_);
}

function syncNow_() {
  reconcileTrigger_();
  run_({ dryRun: false, pastDays: CONFIG.WINDOW_PAST_DAYS });
}

/**
 * Deletes the events the script made and builds them again from the sheet, so a change to
 * how events are made shows on events that already exist. With no options it rebuilds both
 * calendars. `target` limits it to the "kiln" calendar (kiln notes, discard days and closures)
 * or the "classes" calendar, or an array of both; `start` limits it to the days from then on,
 * `range` to the days from its start through its end. Only the days rebuilt are read by
 * Gemini again, and only days the sync reads (from WINDOW_PAST_DAYS ago to the source's
 * look-ahead) are touched. Run it with
 * `npm run fn -- forceSync -p '[{"target":"kiln","start":"2026-12-06"}]'`.
 *
 * @param {ForceSyncOptions} [options]
 */
function forceSync(options = {}) {
  const scope = forceSyncScope_(options);
  withLock_('forceSync', () => {
    for (const source of scope.sources) clearScope_(source, scope);
    syncNow_();
  });
}

/**
 * Checks forceSync's options before anything is deleted.
 *
 * @param {ForceSyncOptions} options
 * @returns {{ sources: Source<any, any>[], start?: string, end?: string }}
 */
function forceSyncScope_({ target, start, range } = {}) {
  const calendars = target === undefined ? ['kiln', 'classes'] : [target].flat();
  for (const calendar of calendars) {
    if (calendar !== 'kiln' && calendar !== 'classes') {
      throw new Error(`No calendar named "${calendar}"; the calendars are kiln, classes`);
    }
  }
  const sources = sources_().filter((source) => calendars.includes(source.calendar));
  if (start !== undefined && range !== undefined) {
    throw new Error('Give either start or range, not both');
  }
  if (range !== undefined) {
    if (!range.start || !range.end) throw new Error('range needs a start and an end');
    const from = checkedDay_(range.start, 'start');
    const to = checkedDay_(range.end, 'end');
    if (to < from) throw new Error(`end is before start: ${to} < ${from}`);
    return { sources, start: from, end: to };
  }
  return { sources, start: start === undefined ? undefined : checkedDay_(start, 'start') };
}

/**
 * @param {string} value
 * @param {string} name
 * @returns {string}
 */
function checkedDay_(value, name) {
  if (typeof value !== 'string' || isoDate_(parseIsoDate_(value)) !== value) {
    throw new Error(`${name} must be a date like 2026-12-06`);
  }
  return value;
}

/**
 * Deletes a source's events and forgets its items inside forceSync's days, limited to the
 * days the sync reads, since an item outside them would not be rebuilt.
 *
 * @param {Source<any, any>} source
 * @param {{ start?: string, end?: string }} scope
 */
function clearScope_(source, { start, end }) {
  const props = PropertiesService.getScriptProperties();
  if (start === undefined) {
    const events = clearSource_(source, props);
    console.log(`Reset ${source.name}: deleted ${events} event(s).`);
    return;
  }
  const today = startOfDay_(new Date());
  const first = isoDate_(addDays_(today, -CONFIG.WINDOW_PAST_DAYS));
  const last = isoDate_(addDays_(today, source.lookaheadDays ?? syncMaxDaysAhead_()));
  const from = start < first ? first : start;
  const to = end === undefined || end > last ? last : end;
  if (from !== start || to !== (end ?? to)) {
    console.log(
      `${source.name}: part of the range is outside the sync window (${first} to ${last}); rebuilding ${from} to ${to}.`,
    );
  }
  const events = clearSource_(source, props, { start: from, end: to });
  console.log(`Reset ${source.name} ${from} to ${to}: deleted ${events} event(s).`);
}

function installTrigger() {
  const minutes = syncIntervalMinutes_();
  deleteSyncTriggers_();
  const builder = ScriptApp.newTrigger('sync').timeBased();
  (minutes < 60
    ? builder.everyMinutes(minutes)
    : builder.everyHours(minutes / 60)
  ).create();
  PropertiesService.getScriptProperties().setProperty(
    INSTALLED_INTERVAL_PROPERTY,
    String(minutes),
  );
  console.log(`Installed the sync trigger: every ${minutes} minutes.`);
}

/**
 * Stops the scheduled sync until installTrigger() runs again, for changes that must not
 * overlap a run, such as renaming a calendar.
 */
function pauseTrigger() {
  deleteSyncTriggers_();
  console.log('Paused the sync trigger. Run installTrigger() to resume it.');
}

function deleteSyncTriggers_() {
  for (const trigger of ScriptApp.getProjectTriggers()) {
    if (trigger.getHandlerFunction() === 'sync') ScriptApp.deleteTrigger(trigger);
  }
}

/**
 * Renames a calendar and the names the script has stored for it, so its events stay its
 * own: the script finds calendars by name. Pause the schedule first (pauseTrigger), and
 * deploy the new name in config.js before resuming it. Safe to run again after a failure.
 * Run it with `npm run fn -- renameCalendar -p '["Old name","New name"]'`.
 *
 * @param {string} oldName
 * @param {string} newName
 */
function renameCalendar(oldName, newName) {
  withLock_('renameCalendar', () => {
    const old = CalendarApp.getCalendarsByName(oldName)[0];
    const renamed = CalendarApp.getCalendarsByName(newName)[0];
    if (old && renamed) {
      throw new Error(`Both "${oldName}" and "${newName}" exist; can't rename onto another calendar.`);
    }
    if (!old && !renamed) throw new Error(`No calendar named "${oldName}" or "${newName}".`);
    if (old) old.setName(newName);

    const props = PropertiesService.getScriptProperties();
    let entries = 0;
    for (const source of sources_()) {
      for (const [key, entry] of Object.entries(loadState_(props, source.statePrefix))) {
        if (entry.calendarName !== oldName) continue;
        props.setProperty(
          source.statePrefix + key,
          JSON.stringify({ ...entry, calendarName: newName }),
        );
        entries++;
      }
    }
    console.log(`Renamed "${oldName}" to "${newName}" and updated ${entries} stored item(s).`);
  });
}

/** Reinstalls the trigger when SYNC_INTERVAL_MINUTES no longer matches it. */
function reconcileTrigger_() {
  const hasTrigger = ScriptApp.getProjectTriggers().some(
    (trigger) => trigger.getHandlerFunction() === 'sync',
  );
  if (!hasTrigger) return; // Never installed: sync() is being run by hand.
  const installed = Number(
    PropertiesService.getScriptProperties().getProperty(
      INSTALLED_INTERVAL_PROPERTY,
    ),
  );
  if (installed !== syncIntervalMinutes_()) installTrigger();
}

function syncIntervalMinutes_() {
  const value = PropertiesService.getScriptProperties().getProperty(
    'SYNC_INTERVAL_MINUTES',
  );
  const minutes = value ? Number(value) : CONFIG.DEFAULT_SYNC_INTERVAL_MINUTES;
  if (!ALLOWED_INTERVAL_MINUTES.includes(minutes)) {
    throw new Error(
      `SYNC_INTERVAL_MINUTES is "${value}"; it must be one of ${ALLOWED_INTERVAL_MINUTES.join(', ')}`,
    );
  }
  return minutes;
}

function syncMaxDaysAhead_() {
  const value = PropertiesService.getScriptProperties().getProperty(
    'SYNC_MAX_DAYS_AHEAD',
  );
  const days = value ? Number(value) : CONFIG.DEFAULT_SYNC_MAX_DAYS_AHEAD;
  if (!Number.isInteger(days) || days < 0 || days > 366) {
    throw new Error(
      `SYNC_MAX_DAYS_AHEAD is "${value}"; it must be a whole number from 0 to 366`,
    );
  }
  return days;
}

/**
 * Deletes every event this script created and forgets every cell, so the next sync()
 * rebuilds from scratch. Use after renaming calendars or changing how events look.
 */
function reset() {
  withLock_('reset', resetAll_);
}

function resetAll_() {
  const props = PropertiesService.getScriptProperties();
  const events = sources_().reduce((sum, source) => sum + clearSource_(source, props), 0);
  console.log(`Reset: deleted ${events} event(s). Run sync() to rebuild.`);
}

/**
 * Like reset(), for one source: deletes the events it created and forgets its items, so the
 * next sync() rebuilds just those. Run it with `npm run fn -- resetSource -p '["classes"]'`.
 *
 * @param {string} name a source's name, such as "kiln", "discard", "classes" or "closures"
 */
function resetSource(name) {
  withLock_('resetSource', () => resetOne_(name));
}

/** @param {string} name */
function resetOne_(name) {
  const events = clearSource_(sourceNamed_(name), PropertiesService.getScriptProperties());
  console.log(`Reset ${name}: deleted ${events} event(s). Run sync() to rebuild.`);
}

/**
 * @param {string} name a source's name
 * @returns {Source<any, any>}
 */
function sourceNamed_(name) {
  const source = sources_().find((s) => s.name === name);
  if (!source) {
    throw new Error(
      `No source named "${name}"; the sources are ${sources_().map((s) => s.name).join(', ')}`,
    );
  }
  return source;
}

/**
 * Deletes the events the script made but no stored item owns: leftovers of a failed run, or
 * copies from overlapping ones. Events made by hand are never touched. It covers the sync
 * window; run findUntrackedEvents() first to see what it would delete. Run it with
 * `npm run fn -- removeUntrackedEvents`.
 */
function removeUntrackedEvents() {
  withLock_('removeUntrackedEvents', () => {
    const { untracked } = scanCalendars_();
    for (const { event } of untracked) event.deleteEvent();
    console.log(`Removed ${untracked.length} untracked event(s) the script made.`);
  });
}

/**
 * Deletes a source's events and forgets its items: all of them, or only those dated inside
 * `range` (items without a date are never inside one). An event an item outside the range
 * still lists stays.
 *
 * @param {Source<any, any>} source
 * @param {ScriptProperties} props
 * @param {{ start: string, end: string }} [range] YYYY-MM-DD, both ends included
 * @returns {number} how many events were deleted
 */
function clearSource_(source, props, range) {
  const entries = Object.entries(loadState_(props, source.statePrefix));
  /** @param {SyncedEntry} entry */
  const inRange = (entry) =>
    !range || (!!entry.date && entry.date >= range.start && entry.date <= range.end);
  const stays = new Set(entries.filter(([, entry]) => !inRange(entry)).flatMap(([, entry]) => entry.ids));
  /** @type {Set<string>} */
  const handled = new Set(); // Several items can list one shared event.
  for (const [key, entry] of entries) {
    if (!inRange(entry)) continue;
    const ids = entry.ids.filter((id) => !handled.has(id) && !stays.has(id));
    for (const id of ids) handled.add(id);
    deleteEvents_(entry.calendarName, ids);
    props.deleteProperty(source.statePrefix + key);
  }
  return handled.size;
}
