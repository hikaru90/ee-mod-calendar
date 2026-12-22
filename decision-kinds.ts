import type { DecisionKindSpecFull } from 'eigen-sdk/official'

/**
 * Calendar's decision kinds (plan/phase-company-brain.md §5) — wish baf740d2, "describe an
 * event": the person says or types "next Tuesday from two to three, meeting with Ana" and the
 * event dialog fills in. Every field of an event is a closed set once its candidates are laid
 * out structurally (the next days of the calendar, the hours and quarters of a day, the repeat
 * choices, the people the person may invite, the word spans of what they said), so Clef decides
 * every one of them — never the chat model, never a keyword rule (owner decision, 2026-12-04).
 * event-parse.ts lays out the candidates and turns Clef's answers into the dialog's fields.
 *
 * Plain specs (calendar is on the SDK): the core's catalog (modules/decision-kinds.ts) makes them kinds,
 * checking `task` against its AI-usage tasks; the module asks through `decisionsOf(ctx)` (event-parse.ts).
 *
 * ENFORCED from the start: there is no current judge, and nothing is saved without the person —
 * the answers only prefill the dialog, which they review, change and save as before.
 *
 * The log never keeps what the person said (it is their own, maybe private, text); it keeps the
 * candidate the question was about (a day, a person's id, a span's position) — enough to review
 * agreement, nothing the owner or admins could not see anyway.
 */

/** What every question of a parse reads. */
export type EventTextInput = {
  /** Who described the event: billed to them and the subject of the decision. */
  userId: string
  /** What they said or typed. */
  text: string
  /** Their now, as words: "Friday, 4 December 2026, 15:20 (Europe/Berlin)". */
  now: string
}

const said = (i: EventTextInput) =>
  ['# What the person said to describe a calendar event', i.text, '', '# Their now', i.now].join('\n')

const INSTRUCTIONS =
  'A member describes a calendar event in their own words (typed or dictated, in any language) so the event form can be filled in for them; they review it before saving.'

const TASK = 'calendar.event_parse' as const

/** A spec, typed (identity): checked against the SDK's shape here, made a kind by the core's catalog. */
const spec = <I, C extends string>(def: DecisionKindSpecFull<I, C>): DecisionKindSpecFull<I, C> => def

// ─── The day ───

export type EventDayInput = EventTextInput & {
  /** `YYYY-MM-DD`. */
  day: string
  /** "Tuesday, 8 December 2026 — in 4 days, next week". */
  label: string
}

export const calendarEventDay = spec<EventDayInput, 'meant' | 'not_meant'>({
  id: 'calendar.event_day',
  module: 'calendar',
  title: 'Is this the day of the described event?',
  instructions: `${INSTRUCTIONS} Is the day below the day the event takes place on (its first day)?`,
  choices: ['meant', 'not_meant'],
  criteria: {
    meant: 'What the person said names or points to exactly this day — by date, weekday, or a word relative to their now (today, tomorrow, next week …).',
    not_meant: 'What the person said points to another day, or names no day at all.',
  },
  status: 'enforced',
  lowConfidence: 0,
  task: TASK,
  state: (i) => [said(i), '', `# The day this question is about\n${i.label}`].join('\n'),
  batch: { state: said, question: (i) => `# The day this question is about\n${i.label}` },
  logInput: (i) => ({ day: i.day }),
})

// ─── The time: hour, then quarter ───

export const HOURS = Array.from({ length: 24 }, (_, h) => `h${String(h).padStart(2, '0')}` as const)
export type HourChoice = (typeof HOURS)[number]
const twelve = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'am' : 'pm'}`
const hourCriteria = (verb: string) =>
  Object.fromEntries(
    HOURS.map((c, h) => [c, `The event ${verb} at ${String(h).padStart(2, '0')}:xx (${twelve(h)}) — read the hour as people usually mean it for an appointment of this kind.`]),
  ) as Record<HourChoice, string>

export type StartHourChoice = 'unsaid' | 'all_day' | HourChoice
export const calendarEventStartHour = spec<EventTextInput, StartHourChoice>({
  id: 'calendar.event_start_hour',
  module: 'calendar',
  title: 'At which hour does the described event start?',
  instructions: `${INSTRUCTIONS} At which hour of the day does the event start — or does it take the whole day, or is no time said?`,
  choices: ['unsaid', 'all_day', ...HOURS],
  criteria: {
    unsaid: 'The person names no start time and does not say the event takes the whole day.',
    all_day: 'The event takes the whole day (all day, a birthday, a holiday, a trip day …), with no start time.',
    ...hourCriteria('starts'),
  },
  status: 'enforced',
  lowConfidence: 0,
  task: TASK,
  state: said,
  logInput: () => ({}),
})

export type EndHourChoice = 'unsaid' | HourChoice
export const calendarEventEndHour = spec<EventTextInput, EndHourChoice>({
  id: 'calendar.event_end_hour',
  module: 'calendar',
  title: 'At which hour does the described event end?',
  instructions: `${INSTRUCTIONS} At which hour of the day does the event end? An event that ends after midnight ends at that hour of the next day.`,
  choices: ['unsaid', ...HOURS],
  criteria: {
    unsaid: 'The person names neither an end time nor a duration.',
    ...hourCriteria('ends (its start plus a said duration counts too)'),
  },
  status: 'enforced',
  lowConfidence: 0,
  task: TASK,
  state: said,
  logInput: () => ({}),
})

export const QUARTERS = ['m00', 'm15', 'm30', 'm45'] as const
export type QuarterChoice = (typeof QUARTERS)[number]
export type EventQuarterInput = EventTextInput & { which: 'start' | 'end'; hour: number }
const quarterState = (i: EventQuarterInput) =>
  [said(i), '', `# Known already\nThe event ${i.which === 'start' ? 'starts' : 'ends'} in the hour ${String(i.hour).padStart(2, '0')}:00–${String(i.hour).padStart(2, '0')}:59.`].join('\n')

export const calendarEventQuarter = spec<EventQuarterInput, QuarterChoice>({
  id: 'calendar.event_quarter',
  module: 'calendar',
  title: 'At which quarter of its hour does the described event start or end?',
  instructions: `${INSTRUCTIONS} The hour is known; at which minute of that hour (to the nearest quarter) does the event start or end, as the "Known already" part says?`,
  choices: QUARTERS,
  criteria: {
    m00: 'On the full hour, or no minutes are said.',
    m15: 'A quarter past the hour (:15, or the nearest quarter to the minutes said).',
    m30: 'Half past the hour (:30, or the nearest quarter to the minutes said).',
    m45: 'A quarter to the next hour (:45, or the nearest quarter to the minutes said).',
  },
  status: 'enforced',
  lowConfidence: 0,
  task: TASK,
  state: quarterState,
  logInput: (i) => ({ which: i.which, hour: i.hour }),
})

// ─── Repetition, visibility, a call ───

export const REPEATS = ['none', 'daily', 'weekdays', 'weekly', 'every_two_weeks', 'monthly', 'yearly'] as const
export type RepeatChoice = (typeof REPEATS)[number]
export const calendarEventRepeat = spec<EventTextInput, RepeatChoice>({
  id: 'calendar.event_repeat',
  module: 'calendar',
  title: 'Does the described event repeat, and how often?',
  instructions: `${INSTRUCTIONS} Does the event repeat, and how often?`,
  choices: REPEATS,
  criteria: {
    none: 'It happens once; nothing said makes it repeat.',
    daily: 'Every day.',
    weekdays: 'Every working day, Monday to Friday.',
    weekly: 'Every week on the same weekday.',
    every_two_weeks: 'Every other week on the same weekday.',
    monthly: 'Every month on the same date.',
    yearly: 'Every year on the same date (a birthday, an anniversary …).',
  },
  status: 'enforced',
  lowConfidence: 0,
  task: TASK,
  state: said,
  logInput: () => ({}),
})

export type VisibilityChoice = 'unsaid' | 'company' | 'busy' | 'private'
export const calendarEventVisibility = spec<EventTextInput, VisibilityChoice>({
  id: 'calendar.event_visibility',
  module: 'calendar',
  title: 'What may colleagues see of the described event?',
  instructions: `${INSTRUCTIONS} Does the person say what colleagues may see of the event?`,
  choices: ['unsaid', 'company', 'busy', 'private'],
  criteria: {
    unsaid: 'Nothing said is about who may see the event.',
    company: 'Colleagues may see the event with its title and details.',
    busy: 'Colleagues should only see that the person is busy then.',
    private: 'The event is private: colleagues see only that the person is away.',
  },
  status: 'enforced',
  lowConfidence: 0,
  task: TASK,
  state: said,
  logInput: () => ({}),
})

export const calendarEventCall = spec<EventTextInput, 'with_call' | 'without_call'>({
  id: 'calendar.event_call',
  module: 'calendar',
  title: 'Does the described event get a video call?',
  instructions: `${INSTRUCTIONS} Does the person want a video call for the event?`,
  choices: ['with_call', 'without_call'],
  criteria: {
    with_call: 'The person says the event is a video call or online meeting, or asks for a call link.',
    without_call: 'Nothing said asks for a video call (an in-person meeting, a phone call, or no word on it).',
  },
  status: 'enforced',
  lowConfidence: 0,
  task: TASK,
  state: said,
  logInput: () => ({}),
})

// ─── Guests ───

export type EventGuestInput = EventTextInput & {
  person: { key: string; label: string }
}
const guestQuestion = (i: EventGuestInput) => `# The person this question is about\n${i.person.label}`

export const calendarEventGuest = spec<EventGuestInput, 'invited' | 'not_invited'>({
  id: 'calendar.event_guest',
  module: 'calendar',
  title: 'Is this person a guest of the described event?',
  instructions: `${INSTRUCTIONS} Does the person name the one below as someone who takes part in the event (by name, first name, nickname or address)?`,
  choices: ['invited', 'not_invited'],
  criteria: {
    invited: 'What was said names this person as taking part (meeting with them, lunch with them, they join …).',
    not_invited: 'This person is not named, or named only in another role (the event is about them but they do not take part).',
  },
  status: 'enforced',
  lowConfidence: 0,
  task: TASK,
  state: (i) => [said(i), '', guestQuestion(i)].join('\n'),
  batch: { state: said, question: guestQuestion },
  logInput: (i) => ({ person: i.person.key }),
})

// ─── Title and place: spans of what was said ───

export type EventSpanInput = EventTextInput & {
  /** The span's words, as said. */
  span: string
  /** Its first word's position and its length in words (what the log keeps). */
  at: number
  words: number
}
const spanQuestion = (i: EventSpanInput) => `# The words this question is about\n"${i.span}"`

export const calendarEventSpan = spec<EventSpanInput, 'title' | 'place' | 'neither'>({
  id: 'calendar.event_span',
  module: 'calendar',
  title: 'Are these words the title or the place of the described event?',
  instructions: `${INSTRUCTIONS} Are exactly the words below, taken as they are, the best title for the event, or the place where it is — or neither?`,
  choices: ['title', 'place', 'neither'],
  criteria: {
    title: 'These words, and no more or fewer, name what the event is (e.g. "dentist", "lunch with Ana", "board meeting") — not its time, its repetition or filler words.',
    place: 'These words, and no more or fewer, name where the event takes place (an address, a room, a venue, a city).',
    neither: 'These words are the time, the day, the repetition, filler, or only a part or more than the title or place.',
  },
  status: 'enforced',
  lowConfidence: 0,
  task: TASK,
  state: (i) => [said(i), '', spanQuestion(i)].join('\n'),
  batch: { state: said, question: spanQuestion },
  logInput: (i) => ({ at: i.at, words: i.words }),
})

export const CALENDAR_DECISION_KINDS = [
  calendarEventDay,
  calendarEventStartHour,
  calendarEventEndHour,
  calendarEventQuarter,
  calendarEventRepeat,
  calendarEventVisibility,
  calendarEventCall,
  calendarEventGuest,
  calendarEventSpan,
] as const
