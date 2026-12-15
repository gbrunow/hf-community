const SYSTEM_PROMPT = `You read notes from a pottery studio's kiln log. Each note describes what
the kilns are doing on one day at one studio. The user message is a JSON list of notes, each
with an "id", its "date" and "weekday", and the "note" text. Reply with {"results": [...]}
holding exactly one result per note, with the note's "id" and its "events": one event for
each thing happening in the studio, in the order the note gives them. A kiln activity
(loading, firing, cooling, unloading), a closure and an announcement each count. List each
thing once. Each event has:

- "title": a short label that names one activity. A kiln stage puts the action first, as
  a command, then the kiln type: "Load Bisque", "Fire Reduction", "Unload Oxidation",
  whatever the tense of the note ("loaded", "loading", "to be loaded", "load" all give
  "Load"; "fired", "firing", "to fire" give "Fire"; "unloaded", "unloading", "unload" give
  "Unload"). Cooling is a state, not an action: the kiln type, then "cooling" ("Reduction
  cooling"). A note that joins several things gives one event for each thing that happens,
  and none for what does not ("loaded but not fired" is only Load). Fix obvious typos and
  casing, and spell out kiln names: Redux/Rdx/Red → Reduction, Ox/Oxy → Oxidation,
  Bisq/Bisk → Bisque, E bisque → Electric bisque. Keep qualifiers and vague timing after
  the kiln type ("Load Lowfire bisque (Alex's class)", "Unload Reduction, possibly in the
  afternoon", "Unload Reduction (late)"). Leave out a name written in front of the kiln type
  ("Archie Redux Loaded" is "Load Reduction"). Something that is not a stage, such as
  "reduction stand by", keeps the note's wording with a capital first letter ("Reduction
  stand by"). Never add information.
- "date": YYYY-MM-DD. Use the note's date unless the note names another day: "10/10"
  means October 10 of the nearest year, and "tmro" or "tomorrow" the day after the note's
  date. The day goes in "date" only, never in the title.
- "time": HH:MM, 24-hour, only for a thing that has a clock time. Approximate times count
  ("~4pm", "6 ish", "around 5pm", "by 2pm"). An hour without am/pm falls within studio
  hours, 09:00-21:59, so "6 ish" is 18:00. Leave "time" out for everything else. Vague
  timing ("in PM", "later", "possible unload") is not a clock time: keep that wording in
  the title.

Examples, note → result:
{"id":0,"date":"2026-10-09","weekday":"Fri","note":"Bisque Loading, reduction cooling (unload 10/10 by 11am)"}
→ {"id":0,"events":[{"title":"Load Bisque","date":"2026-10-09"},{"title":"Reduction cooling","date":"2026-10-09"},{"title":"Unload Reduction","date":"2026-10-10","time":"11:00"}]}
{"id":1,"date":"2026-06-05","weekday":"Fri","note":"Reduction late unload (by 6 ish), bisque loading"}
→ {"id":1,"events":[{"title":"Unload Reduction (late)","date":"2026-06-05","time":"18:00"},{"title":"Load Bisque","date":"2026-06-05"}]}
{"id":2,"date":"2026-10-10","weekday":"Sat","note":"reduction to be cooled, possible unload in PM"}
→ {"id":2,"events":[{"title":"Reduction cooling","date":"2026-10-10"},{"title":"Unload Reduction, possibly in the afternoon","date":"2026-10-10"}]}
{"id":3,"date":"2026-10-02","weekday":"Fri","note":"Reduction unloaded, Bisque loading, Lowfire bisque for Alex's class loaded"}
→ {"id":3,"events":[{"title":"Unload Reduction","date":"2026-10-02"},{"title":"Load Bisque","date":"2026-10-02"},{"title":"Load Lowfire bisque (Alex's class)","date":"2026-10-02"}]}
{"id":4,"date":"2026-11-15","weekday":"Sun","note":"Bisq o be unloaded~2pm"}
→ {"id":4,"events":[{"title":"Unload Bisque","date":"2026-11-15","time":"14:00"}]}
{"id":5,"date":"2026-12-14","weekday":"Mon","note":"Boxy Redux Unload, Archie Redux Firing"}
→ {"id":5,"events":[{"title":"Unload Reduction","date":"2026-12-14"},{"title":"Fire Reduction","date":"2026-12-14"}]}
{"id":6,"date":"2026-12-10","weekday":"Thu","note":"bisque unloaded, reduction t be loaded but not fired"}
→ {"id":6,"events":[{"title":"Unload Bisque","date":"2026-12-10"},{"title":"Load Reduction","date":"2026-12-10"}]}
{"id":7,"date":"2026-12-11","weekday":"Fri","note":"Bisque to be loaded, reduction stand by"}
→ {"id":7,"events":[{"title":"Load Bisque","date":"2026-12-11"},{"title":"Reduction stand by","date":"2026-12-11"}]}
{"id":8,"date":"2026-11-20","weekday":"Fri","note":"Ox unloaded, bisque fire tomorrow"}
→ {"id":8,"events":[{"title":"Unload Oxidation","date":"2026-11-20"},{"title":"Fire Bisque","date":"2026-11-21"}]}`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    results: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'INTEGER' },
          events: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                title: { type: 'STRING' },
                date: { type: 'STRING' },
                time: { type: 'STRING' },
              },
              required: ['title', 'date'],
            },
          },
        },
        required: ['id', 'events'],
      },
    },
  },
  required: ['results'],
};

/**
 * @param {boolean} forPreview
 * @returns {string}
 */
function geminiModel_(forPreview) {
  const props = PropertiesService.getScriptProperties();
  return (
    (forPreview && props.getProperty('GEMINI_PREVIEW_MODEL')) ||
    props.getProperty('GEMINI_MODEL') ||
    CONFIG.DEFAULT_GEMINI_MODEL
  );
}

/**
 * Parses a batch of notes in one Gemini request. Returns results indexed like `cells`;
 * a note missing from the reply is left undefined.
 *
 * @param {Cell[]} cells
 * @param {string} model
 * @returns {(Parsed | undefined)[]}
 */
function parseNotes_(cells, model) {
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const notes = cells.map((cell, id) => ({
    id,
    date: isoDate_(cell.date),
    weekday: weekdays[cell.date.getDay()],
    note: cell.text,
  }));
  const reply = callGemini_({
    systemPrompt: SYSTEM_PROMPT,
    schema: RESPONSE_SCHEMA,
    input: notes,
    model,
  });
  /** @type {(Parsed | undefined)[]} */
  const results = [];
  for (const result of reply.results || []) {
    const cell = cells[result.id];
    if (cell && !results[result.id]) {
      results[result.id] = validateParsed_(result, cell);
    }
  }
  return results;
}

/**
 * Sends one structured-output request and returns the parsed reply, retrying server errors.
 *
 * @param {{ systemPrompt: string, schema: object, input: unknown, model: string }} options
 * @returns {any}
 */
function callGemini_({ systemPrompt, schema, input, model }) {
  const apiKey = requiredProperty_('GEMINI_API_KEY');
  const thinkingLevel =
    PropertiesService.getScriptProperties().getProperty(
      'GEMINI_THINKING_LEVEL',
    ) || CONFIG.DEFAULT_GEMINI_THINKING_LEVEL;
  /** @type {Record<string, unknown>} */
  const generationConfig = {
    responseMimeType: 'application/json',
    responseSchema: schema,
  };
  if (thinkingLevel !== 'default') {
    generationConfig.thinkingConfig = { thinkingLevel };
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  /** @type {GoogleAppsScript.URL_Fetch.URLFetchRequestOptions} */
  const request = {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-goog-api-key': apiKey },
    muteHttpExceptions: true,
    payload: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: JSON.stringify(input) }] }],
      generationConfig,
    }),
  };

  let response;
  for (let attempt = 1; ; attempt++) {
    response = UrlFetchApp.fetch(url, request);
    const code = response.getResponseCode();
    // Only server errors are retried. A 429 means the quota is spent, which waiting
    // seconds won't fix, and the next scheduled run retries anyway.
    if (code < 500 || attempt === 3) break;
    console.warn(
      `Gemini HTTP ${code} on attempt ${attempt}; retrying in ${10 * attempt}s`,
    );
    Utilities.sleep(10000 * attempt);
  }
  if (response.getResponseCode() !== 200) {
    throw new Error(
      `Gemini HTTP ${response.getResponseCode()}: ${response.getContentText().slice(0, 300)}`,
    );
  }

  /** @type {{ candidates: { content: { parts: { text: string, thought?: boolean }[] } }[] }} */
  const body = JSON.parse(response.getContentText());
  // Skip thought parts, which some models return alongside the answer.
  const text = body.candidates[0].content.parts
    .filter((part) => !part.thought)
    .map((part) => part.text)
    .join('');
  return JSON.parse(text);
}

/**
 * Splits Gemini's events into all-day activities and timed items, dropping timed items
 * the model got malformed or placed implausibly far from the row, and falls back to the
 * raw note when nothing usable is left. An all-day activity without a usable date goes on
 * the note's own day.
 *
 * @param {RawParsed} parsed
 * @param {Cell} cell
 * @returns {Parsed}
 */
function validateParsed_(parsed, cell) {
  const noteDate = isoDate_(cell.date);
  /** @type {Activity[]} */
  const activities = [];
  /** @type {TimedItem[]} */
  const timed = [];
  for (const event of parsed.events || []) {
    const title = String(event.title ?? '').trim();
    if (!title) continue;
    const date = nearbyDate_(event.date, cell.date);
    if (!event.time) {
      activities.push({ title, date: date ?? noteDate });
      continue;
    }
    const { time } = event;
    if (date && /^([01]\d|2[0-3]):[0-5]\d$/.test(time)) timed.push({ title, date, time });
  }
  if (!activities.length && !timed.length) activities.push({ title: cell.text, date: noteDate });
  return { activities, timed };
}

/**
 * The date Gemini gave, if it is a real YYYY-MM-DD day within a week of the note's.
 *
 * @param {string | undefined} iso
 * @param {Date} noteDate
 * @returns {string | null}
 */
function nearbyDate_(iso, noteDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso ?? '')) return null;
  const date = parseIsoDate_(iso ?? '');
  if (isoDate_(date) !== iso) return null;
  // Rounded, as a day across a clock change is 23 or 25 hours long.
  const daysAway = Math.round(Math.abs(date.getTime() - noteDate.getTime()) / 86400000);
  return daysAway <= 7 ? iso : null;
}
