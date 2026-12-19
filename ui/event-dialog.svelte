<script lang="ts">
  import type { EventDraft, RepeatForm } from '../form'
  import type { ParsedEvent } from '../event-parse'
  import { applyParsed, monthlyWeekdayOf } from '../form'
  import type { MemberOption, Response, Rsvp, Visibility } from '../types'
  import { flushSync, untrack } from 'svelte'
  import Sparkles from '@lucide/svelte/icons/sparkles'
  import Video from '@lucide/svelte/icons/video'
  import X from '@lucide/svelte/icons/x'
  import {
    AgendaField,
    agendaInput,
    deserialize,
    enhance,
    resolve,
    ErrorNotice,
    Button,
    Checkbox,
    Combobox,
    Dialog,
    Input,
    Label,
    GuestPicker,
    NativeSelect,
    Textarea,
  } from 'eigen-sdk/official/ui'
  import type { AgendaRow, AgentReport, GuestSuggestion } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { movedEnd } from '../form'
  import { WEEKDAYS, type Weekday } from '../recurrence'
  import { callAgendaPath, CALENDAR_LIMITS, VISIBILITIES, VISIBILITY_COPY } from '../types'
  import { longDay, shiftDate, WEEKDAY_MIN, WEEKDAY_NAMES } from './layout'
  import CallNotes from './call-notes.svelte'

  /**
   * Create or change an event (plan/calendar.md K2): title, time (or all
   * day), time zone, location, repeat, who sees it — company, busy (the
   * default) or private — guests from the company, notes. For an instance of
   * a repeating event it asks first: this event or all events (the date
   * fields follow the choice). Guests of someone else's event see it read
   * only. Nothing is saved until Save.
   * Wish 69d2a3f1 (Ony): title and description first as one block, then
   * who (the shared GuestPicker: colleagues from a list, guests outside by
   * address), when, where, visibility. Where takes a room, an address or
   * another provider's call link; next to it "Video call in our workspace"
   * (new and saved events alike): Save books it (calendar.create_event
   * with_call / calendar.add_call) and the guests outside get the link by
   * email; unticking it on a saved event runs calendar.remove_call.
   * Owner 2026-12-19 (Google Calendar as the model, every field one height): "Describe the event" is
   * the AI's (yellow, like everything the AI does), then "or fill in yourself"; title and description;
   * one guest field (colleagues, contacts, any address); when as one row — the day, then the times —
   * with All day, Several days (shows the end day) and Repeats (shows how often) as ticks and the time
   * zone a searchable list; "Add video call", then the location; what colleagues see as a drop-down
   * (the person's default, busy unless they chose otherwise). A new start keeps the event's length.
   */
  let {
    open = $bindable(false),
    draft,
    members,
    timeZones,
    error = null,
    agent = null,
    onsaved,
  }: {
    open?: boolean
    draft: EventDraft
    /** Colleagues who can be invited (not the person themselves). */
    members: readonly MemberOption[]
    /** IANA zones to offer. */
    timeZones: readonly string[]
    /** The last save's or delete's failure, from the page's form result. */
    error?: string | null
    /** The server's agent report for `error` ("Copy agent instructions"). */
    agent?: AgentReport | null
    /** After a successful save or delete (the page data is already refreshed). */
    onsaved?: () => void
  } = $props()

  const start = untrack(() => draft)
  /** One day's end: the same day, or the next when the end time is before the start (23:00 – 01:00). */
  const oneDayEnd = (day: string, startTime: string, endTime: string, allDay: boolean): string =>
    !allDay && endTime < startTime ? shiftDate('day', day, 1) : day
  const zones = untrack(() =>
    timeZones.includes(start.timeZone) ? timeZones : [start.timeZone, ...timeZones],
  )
  const instance = {
    startDay: start.startDay,
    startTime: start.startTime,
    endDay: start.endDay,
    endTime: start.endTime,
  }

  let scope = $state<'one' | 'all'>('one')
  let f = $state({
    title: start.title,
    allDay: start.allDay,
    ...instance,
    timeZone: start.timeZone,
    location: start.location,
    notes: start.notes,
    visibility: start.visibility as Visibility,
  })
  let repeat = $state<RepeatForm>({ ...start.repeat, days: [...start.repeat.days] })
  let repeatChoice = $state<string>(start.repeat.custom ? 'custom' : start.repeat.freq)
  /** "Several days": the end day shows; off, the event ends the day it starts (or the night after). */
  let multiDay = $state(start.endDay !== oneDayEnd(start.startDay, start.startTime, start.endTime, start.allDay))
  const repeats = $derived(repeatChoice !== 'none')
  const postedEndDay = $derived(multiDay ? f.endDay : oneDayEnd(f.startDay, f.startTime, f.endTime, f.allDay))
  let guests = $state<string[]>([...start.guests])
  let external = $state([...start.externalGuests])
  let confirmDelete = $state(false)
  /** "Video call in our workspace" (wish 69d2a3f1): on for a saved event that has one; Save adds or removes it. */
  const hadCall = start.joinUrl !== null
  let withCall = $state(hadCall)
  /** A call booked on Save: its agenda (itinerary), booked with it — the same field Calls' New call has. */
  let agendaRows = $state<AgendaRow[]>([])
  let picker = $state<ReturnType<typeof GuestPicker> | null>(null)
  /** An address still typed in the guest field is a guest too: in the list (and the posted form) before Save posts. */
  function takeTypedGuests() {
    picker?.commit()
    flushSync()
  }

  /** "Describe the event" (wish baf740d2): what the person said or typed, Jev's fill-in, its failure. */
  let description = $state('')
  let describing = $state(false)
  let describeError = $state<{ error: string; agent: AgentReport | null } | null>(null)

  function fill(parsed: ParsedEvent) {
    const next = applyParsed({ ...f, repeatChoice, repeat, guests, external, withCall }, parsed)
    f.title = next.title
    f.allDay = next.allDay
    f.startDay = next.startDay
    f.startTime = next.startTime
    f.endDay = next.endDay
    f.endTime = next.endTime
    f.location = next.location
    f.visibility = next.visibility
    repeatChoice = next.repeatChoice
    repeat = next.repeat
    multiDay = next.endDay !== oneDayEnd(next.startDay, next.startTime, next.endTime, next.allDay)
    guests = next.guests
    external = next.external
    withCall = next.withCall
  }

  /** calendar.event_parse through the page's ?/parse action; the form fills in, nothing is saved. */
  async function describe(event: SubmitEvent) {
    event.preventDefault()
    const form = event.currentTarget as HTMLFormElement
    describing = true
    try {
      const response = await fetch(form.action, {
        method: 'POST',
        body: new FormData(form),
        headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
      })
      const result = deserialize(await response.text()) as { type: string; data?: Record<string, unknown> }
      if (result.type === 'success' && result.data?.parsed) {
        describeError = null
        fill(result.data.parsed as ParsedEvent)
      } else {
        describeError = {
          error: typeof result.data?.error === 'string' ? result.data.error : m.calendar_describe_failed(),
          agent: (result.data?.agent as AgentReport | undefined) ?? null,
        }
      }
    } catch (err) {
      describeError = { error: err instanceof Error ? err.message : String(err), agent: null }
    } finally {
      describing = false
    }
  }

  const isNew = start.id === null
  /** A saved event whose call is over (this occurrence ended): its summary and transcript show in the dialog. */
  const callOver = start.id !== null && start.callId !== null && start.ends !== null && Date.parse(start.ends) <= Date.now()
  const fromMail = start.proposalId !== null
  const forOne = $derived(start.inSeries && scope === 'one')
  /** Our call has one booked time and someone to call: a timed, non-repeating event with a guest. */
  const callPossible = $derived(
    !f.allDay && repeatChoice === 'none' && !start.inSeries && (guests.length > 0 || external.length > 0),
  )
  const title = fromMail
    ? m.calendar_dialog_from_mail()
    : isNew
      ? m.calendar_new_event()
      : start.canEdit
        ? m.calendar_dialog_edit_event()
        : m.calendar_dialog_event()

  /**
   * "This event" shows the instance's time, "All events" the series' own (wish 0c0b55be: a capture
   * listener sits on the radio itself, not delegated to the document — the delegated onchange did not
   * reach the dialog in the live calendar, and neither choice could be picked).
   */
  function pickScope(next: 'one' | 'all') {
    scope = next
    const times = next === 'all' && start.series ? start.series : instance
    Object.assign(f, times)
  }

  /** The weekly days, Monday first (a capture listener like the scope radios). */
  function toggleDay(day: Weekday, on: boolean) {
    repeat.days = on
      ? WEEKDAYS.filter((d) => d === day || repeat.days.includes(d))
      : repeat.days.filter((d) => d !== day)
  }

  /** A new start day or time: the end moves with it, the event keeps its length. */
  function setStart(day: string, time: string) {
    const end = movedEnd(f, day, time)
    f.startDay = day
    f.startTime = time
    if (!end) return
    f.endDay = end.endDay
    f.endTime = end.endTime
    if (end.endDay !== oneDayEnd(day, time, end.endTime, f.allDay)) multiDay = true
  }

  function setMultiDay(on: boolean) {
    multiDay = on
    if (!on) f.endDay = oneDayEnd(f.startDay, f.startTime, f.endTime, f.allDay)
  }

  /** Repeats ticked: weekly on the start's weekday to start with (how often is picked right under it). */
  function setRepeats(on: boolean) {
    repeatChoice = on ? (start.repeat.custom ? 'custom' : start.repeat.freq !== 'none' ? start.repeat.freq : 'WEEKLY') : 'none'
    if (on && repeat.days.length === 0 && /^\d{4}-\d{2}-\d{2}$/.test(f.startDay)) repeat.days = [monthlyWeekdayOf(f.startDay).day]
  }

  /** The guest field's contacts, as you type: the page's ?/people (email.recipient_suggest as you). */
  async function suggestGuests(query: string): Promise<GuestSuggestion[]> {
    const body = new FormData()
    body.set('q', query)
    const response = await fetch(`${resolve('/m/calendar')}?/people`, {
      method: 'POST',
      body,
      headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
    })
    const result = deserialize(await response.text()) as { type: string; data?: Record<string, unknown> }
    if (result.type === 'success' && Array.isArray(result.data?.suggestions)) return result.data.suggestions as GuestSuggestion[]
    throw new Error(typeof result.data?.error === 'string' ? result.data.error : `people search: ${result.type}`)
  }

  const saved =
    () =>
    async ({
      result,
      update,
    }: {
      result: { type: string }
      update: (o?: { reset?: boolean }) => Promise<void>
    }) => {
      await update({ reset: false })
      if (result.type === 'success') {
        open = false
        onsaved?.()
      }
    }

  const when = $derived(
    start.allDay
      ? start.startDay === start.endDay
        ? m.calendar_dialog_when_all_day({ day: longDay(start.startDay) })
        : m.calendar_dialog_when_all_day_range({ from: longDay(start.startDay), to: longDay(start.endDay) })
      : `${longDay(start.startDay)}, ${start.startTime} – ${start.endDay === start.startDay ? '' : `${longDay(start.endDay)}, `}${start.endTime}`,
  )
  const zoneItems = zones.map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') }))
  /** "Every 2 weeks": the unit follows the number. */
  const UNITS: Array<{ value: string; one: () => string; many: () => string }> = [
    { value: 'DAILY', one: m.calendar_dialog_unit_day, many: m.calendar_dialog_unit_days },
    { value: 'WEEKLY', one: m.calendar_dialog_unit_week, many: m.calendar_dialog_unit_weeks },
    { value: 'MONTHLY', one: m.calendar_dialog_unit_month, many: m.calendar_dialog_unit_months },
    { value: 'YEARLY', one: m.calendar_dialog_unit_year, many: m.calendar_dialog_unit_years },
  ]
  /** The ticks under the time (All day, Several days, Repeats, Add video call): one look. */
  const tick = 'flex items-center gap-2 text-sm select-none'

  /** Monthly (wish 0dcca583): "On the 2nd Tuesday" (the default) or "On day 14", from the start day. */
  const NTH: Record<string, () => string> = { '1': m.calendar_nth_1, '2': m.calendar_nth_2, '3': m.calendar_nth_3, '4': m.calendar_nth_4, '-1': m.calendar_nth_last }
  const monthlyLabels = $derived.by(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.startDay)) return null
    const w = monthlyWeekdayOf(f.startDay)
    return {
      weekday: m.calendar_dialog_monthly_on_weekday({ nth: NTH[String(w.nth)](), weekday: WEEKDAY_NAMES[WEEKDAYS.indexOf(w.day)]() }),
      day: m.calendar_dialog_monthly_on_day({ day: Number(f.startDay.slice(8, 10)) }),
    }
  })

  /** A guest's answer as the organiser reads it (wish 17cd2907). */
  const RSVP_LABEL: Record<Rsvp, () => string> = {
    needs_action: m.calendar_rsvp_needs_action,
    accepted: m.calendar_rsvp_accepted,
    tentative: m.calendar_rsvp_tentative,
    declined: m.calendar_rsvp_declined,
  }
  const RESPOND: Array<{ value: Response; label: () => string }> = [
    { value: 'accepted', label: m.calendar_respond_accept },
    { value: 'tentative', label: m.calendar_respond_maybe },
    { value: 'declined', label: m.calendar_respond_decline },
  ]
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="max-h-[92dvh] w-[calc(100vw-2rem)] max-w-xl gap-5 overflow-y-auto p-5 sm:max-w-xl sm:p-6"
    data-testid="event-dialog"
  >
    <Dialog.Header class="pr-8">
      <Dialog.Title>{title}</Dialog.Title>
      <Dialog.Description>
        {#if !start.canEdit}
          {m.calendar_dialog_readonly({ owner: String(start.ownerName) })}
        {:else if fromMail}
          {m.calendar_dialog_from_mail_hint()}
        {:else}
          {m.calendar_dialog_own_hint()}
        {/if}
      </Dialog.Description>
    </Dialog.Header>

    {#if !start.canEdit}
      <dl class="grid gap-2 text-sm" data-testid="event-readonly">
        <div>
          <dt class="sr-only">{m.calendar_label_title()}</dt>
          <dd class="font-medium">{start.title}</dd>
        </div>
        <div>
          <dt class="sr-only">{m.calendar_label_when()}</dt>
          <dd>{when} <span class="text-muted-foreground">({start.timeZone})</span></dd>
        </div>
        {#if start.location}<div>
            <dt class="text-muted-foreground">{m.calendar_dialog_where()}</dt>
            <dd>{start.location}</dd>
          </div>{/if}
        {#if start.guestLabels.length > 0}
          <div>
            <dt class="text-muted-foreground">{m.calendar_dialog_guests()}</dt>
            <dd data-testid="event-guest-answers">
              {start.guestLabels.map((name, i) => `${name} (${RSVP_LABEL[start.guestRsvps[i]]()})`).join(', ')}
            </dd>
          </div>
        {/if}
        {#if start.notes}<div>
            <dt class="text-muted-foreground">{m.calendar_dialog_notes()}</dt>
            <dd class="whitespace-pre-wrap">{start.notes}</dd>
          </div>{/if}
        {#if start.joinUrl}<div>
            <dt class="text-muted-foreground">{m.calendar_call_label()}</dt>
            <dd class="flex flex-wrap items-center gap-2">
              <Button href={start.joinUrl} size="sm" data-testid="event-join-call">{m.calendar_call_join()}</Button>
              {#if start.callId}<Button href={callAgendaPath(start.callId)} size="sm" variant="outline" data-testid="event-call-agenda-link"
                  >{m.calendar_call_set_agenda()}</Button
                >{/if}
            </dd>
          </div>{/if}
        {#if callOver && start.id}<div>
            <dt class="sr-only">{m.calendar_call_notes_show()}</dt>
            <dd><CallNotes eventId={start.id} timeZone={start.timeZone} /></dd>
          </div>{/if}
      </dl>
      {#if start.myResponse !== null}
        <!-- Wish 17cd2907: a colleague invited you — Accept, Maybe or Decline (calendar.respond). -->
        <form method="POST" action="?/respond" class="flex flex-wrap items-center gap-2 border-t border-border pt-3" use:enhance={saved} data-testid="event-respond">
          <input type="hidden" name="eventId" value={start.id} />
          <span class="text-sm text-muted-foreground">{m.calendar_respond_label()}</span>
          {#each RESPOND as r (r.value)}
            <Button
              type="submit"
              name="response"
              value={r.value}
              size="sm"
              variant={start.myResponse === r.value ? 'default' : 'outline'}
              aria-pressed={start.myResponse === r.value}>{r.label()}</Button
            >
          {/each}
        </form>
      {/if}
      {#if error}<ErrorNotice {error} {agent} attempted="Changing an event in the calendar" />{/if}
    {:else}
      {#if isNew && !fromMail}
        <!-- The AI's part, in the AI's yellow (everything the AI does is marked yellow): describe it, the form fills in. -->
        <form
          method="POST"
          action="?/parse"
          class="grid gap-2 rounded-xl border border-[color-mix(in_oklab,var(--tone-yellow)_55%,transparent)] bg-[color-mix(in_oklab,var(--tone-yellow)_12%,var(--background))] p-3"
          data-testid="event-describe"
          onsubmit={describe}
        >
          <div class="flex items-center gap-2">
            <span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-(--tone-yellow) text-black" aria-hidden="true"
              ><Sparkles class="size-3.5" /></span
            >
            <Label for="event-describe" class="text-sm font-semibold">{m.calendar_describe_label()}</Label>
          </div>
          <input type="hidden" name="timeZone" value={f.timeZone} />
          <div class="flex items-center gap-2">
            <Input
              id="event-describe"
              name="text"
              maxlength={300}
              placeholder={m.calendar_describe_placeholder()}
              class="bg-background dark:bg-background"
              containerClass="flex-1"
              bind:value={description}
            />
            <Button type="submit" disabled={describing || description.trim() === ''}
              >{describing ? m.calendar_describe_filling() : m.calendar_describe_fill()}</Button
            >
          </div>
          <p class="text-xs text-muted-foreground">{m.calendar_describe_hint()}</p>
          {#if describeError}<ErrorNotice
              error={describeError.error}
              agent={describeError.agent}
              attempted="Filling in an event from a description"
              testid="event-describe-error"
            />{/if}
        </form>
        <div class="flex items-center gap-3 text-xs text-muted-foreground" data-testid="event-manual">
          <span class="h-px flex-1 bg-border" aria-hidden="true"></span>
          {m.calendar_dialog_or_manual()}
          <span class="h-px flex-1 bg-border" aria-hidden="true"></span>
        </div>
      {/if}
      <form
        method="POST"
        action="?/save"
        class="grid gap-5"
        data-testid="event-form"
        onsubmitcapture={takeTypedGuests}
        use:enhance={saved}
      >
        {#if start.id}<input type="hidden" name="id" value={start.id} />{/if}
        {#if hadCall}<input type="hidden" name="hadCall" value="on" />{/if}
        {#if start.proposalId}<input type="hidden" name="proposalId" value={start.proposalId} />{/if}

        {#if start.inSeries}
          <input type="hidden" name="scope" value={scope} />
          <input type="hidden" name="occurrenceStart" value={start.occurrenceStart} />
          <fieldset class="grid gap-1.5">
            <legend class="mb-1.5 text-sm font-medium">{m.calendar_dialog_scope_legend()}</legend>
            <div class="flex h-8 w-fit items-center rounded-full border border-border p-0.5 text-xs">
              {#each [{ value: 'one' as const, label: m.calendar_dialog_scope_one() }, { value: 'all' as const, label: m.calendar_dialog_scope_all() }] as choice (choice.value)}
                <label
                  class="flex h-full cursor-pointer items-center rounded-full px-3 has-checked:bg-foreground/[0.08] has-checked:font-medium has-focus-visible:ring-2 has-focus-visible:ring-ring"
                >
                  <input
                    type="radio"
                    name="scopeChoice"
                    value={choice.value}
                    class="sr-only"
                    checked={scope === choice.value}
                    onchangecapture={() => pickScope(choice.value)}
                  />
                  {choice.label}
                </label>
              {/each}
            </div>
            {#if scope === 'all'}<p class="text-xs text-muted-foreground">{m.calendar_dialog_scope_all_hint()}</p>{/if}
          </fieldset>
        {/if}

        <div class="grid gap-1.5" data-testid="event-section-title">
          <Label for="event-title">{m.calendar_label_title()}</Label>
          <Input id="event-title" name="title" bind:value={f.title} required maxlength={CALENDAR_LIMITS.title} />
          <Label for="event-notes" class="sr-only">{m.calendar_label_description()}</Label>
          <Textarea
            id="event-notes"
            name="notes"
            rows={3}
            maxlength={CALENDAR_LIMITS.notes}
            placeholder={m.calendar_label_description()}
            bind:value={f.notes}
          />
        </div>

        {#if !forOne}
          <section class="grid gap-1.5" data-testid="event-section-who">
            <GuestPicker
              bind:this={picker}
              idPrefix="event"
              people={members}
              bind:emails={external}
              bind:memberIds={guests}
              suggest={suggestGuests}
              hint={m.calendar_dialog_guests_hint()}
              fieldNames={{ member: 'guest', email: 'guestEmail', emailName: 'guestEmailName' }}
            />
            {#if !isNew && start.guestLabels.length > 0}
              <!-- Wish 17cd2907: who comes — each guest's answer, for the organiser. -->
              <p class="text-xs" data-testid="event-guest-answers">
                <span class="text-muted-foreground">{m.calendar_dialog_responses()}:</span>
                {start.guestLabels.map((name, i) => `${name} (${RSVP_LABEL[start.guestRsvps[i]]()})`).join(', ')}
              </p>
            {/if}
          </section>
        {/if}

        <section class="grid gap-2.5" data-testid="event-section-when">
          <span class="text-sm font-medium" id="event-when-label">{m.calendar_label_when()}</span>
          <div class="flex flex-wrap items-center gap-2" role="group" aria-labelledby="event-when-label">
            <!-- Each day stays beside its time: with several days the end pair wraps as one. -->
            <span class="flex items-center gap-2">
              <Label for="event-start-day" class="sr-only">{multiDay ? m.calendar_dialog_starts() : m.calendar_dialog_date()}</Label>
              <Input
                id="event-start-day"
                name="startDay"
                type="date"
                required
                class="w-[9.5rem]"
                value={f.startDay}
                onchange={(e) => setStart(e.currentTarget.value, f.startTime)}
              />
              {#if !f.allDay}
                <Label for="event-start-time" class="sr-only">{m.calendar_dialog_start_time()}</Label>
                <Input
                  id="event-start-time"
                  name="startTime"
                  type="time"
                  required
                  class="w-[6.5rem]"
                  value={f.startTime}
                  onchange={(e) => setStart(f.startDay, e.currentTarget.value)}
                />
              {/if}
            </span>
            <span class="flex items-center gap-2">
              {#if multiDay || !f.allDay}<span class="text-sm text-muted-foreground">{m.calendar_dialog_time_to()}</span>{/if}
              {#if multiDay}
                <Label for="event-end-day" class="sr-only">{m.calendar_dialog_end_date()}</Label>
                <Input id="event-end-day" type="date" required class="w-[9.5rem]" min={f.startDay} bind:value={f.endDay} />
              {/if}
              {#if !f.allDay}
                <Label for="event-end-time" class="sr-only">{m.calendar_dialog_end_time()}</Label>
                <Input id="event-end-time" name="endTime" type="time" required class="w-[6.5rem]" bind:value={f.endTime} />
              {/if}
            </span>
            <input type="hidden" name="endDay" value={postedEndDay} />
          </div>
          <div class="flex flex-wrap items-center gap-x-5 gap-y-2">
            <label class={tick}>
              <Checkbox bind:checked={f.allDay} data-testid="event-all-day" />
              {m.calendar_all_day()}
            </label>
            {#if f.allDay}<input type="hidden" name="allDay" value="on" />{/if}
            <label class={tick}>
              <Checkbox checked={multiDay} onCheckedChange={setMultiDay} data-testid="event-multi-day" />
              {m.calendar_dialog_multiple_days()}
            </label>
            {#if !forOne}
              <label class={tick}>
                <Checkbox checked={repeats} onCheckedChange={setRepeats} data-testid="event-repeats" />
                {m.calendar_dialog_repeats()}
              </label>
            {/if}
          </div>

          {#if !forOne}
            {#if !repeats}<input type="hidden" name="repeat" value="none" />{/if}
            {#if start.repeat.custom}<input type="hidden" name="repeatCustom" value={start.repeat.custom} />{/if}
            {#if repeats}
              <fieldset class="grid gap-3 rounded-lg border border-border p-3" data-testid="event-repeat">
                <legend class="sr-only">{m.calendar_dialog_repeat()}</legend>
                <div class="flex flex-wrap items-center gap-2 text-sm">
                  {#if repeatChoice !== 'custom'}
                    <span>{m.calendar_dialog_every()}</span>
                    <Input
                      name="repeatInterval"
                      type="number"
                      min="1"
                      max="999"
                      class="w-16"
                      bind:value={repeat.interval}
                      aria-label={m.calendar_dialog_repeat_every()}
                    />
                  {/if}
                  <NativeSelect name="repeat" aria-label={m.calendar_dialog_repeat()} class="w-auto" bind:value={repeatChoice}>
                    {#each UNITS as unit (unit.value)}<option value={unit.value}
                        >{Number(repeat.interval) === 1 ? unit.one() : unit.many()}</option
                      >{/each}
                    {#if start.repeat.custom}<option value="custom">{m.calendar_dialog_repeat_custom({ rule: start.repeat.custom })}</option>{/if}
                  </NativeSelect>
                  {#if repeatChoice === 'MONTHLY' && monthlyLabels}
                    <NativeSelect
                      name="repeatMonthlyBy"
                      aria-label={m.calendar_dialog_monthly_by()}
                      class="w-auto"
                      bind:value={repeat.monthlyBy}
                      data-testid="event-repeat-monthly-by"
                    >
                      <option value="weekday">{monthlyLabels.weekday}</option>
                      <option value="day">{monthlyLabels.day}</option>
                    </NativeSelect>
                  {/if}
                </div>
                {#if repeatChoice === 'WEEKLY'}
                  <div class="flex flex-wrap items-center gap-1.5 text-sm" role="group" aria-label={m.calendar_dialog_on_days()}>
                    <span class="mr-1">{m.calendar_dialog_on_weekdays()}</span>
                    {#each WEEKDAYS as day, i (day)}
                      <label
                        class="inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-input text-xs transition-colors select-none has-checked:border-primary has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring"
                      >
                        <input
                          type="checkbox"
                          name="repeatDay"
                          value={day}
                          class="sr-only"
                          checked={repeat.days.includes(day)}
                          onchangecapture={(e) => toggleDay(day, e.currentTarget.checked)}
                          aria-label={WEEKDAY_NAMES[i]()}
                        />
                        <span aria-hidden="true">{WEEKDAY_MIN[i]()}</span>
                      </label>
                    {/each}
                  </div>
                {/if}
                {#if repeatChoice !== 'custom'}
                  <div class="flex flex-wrap items-center gap-2 text-sm">
                    <NativeSelect name="repeatEnd" aria-label={m.calendar_dialog_ends()} class="w-auto" bind:value={repeat.end}>
                      <option value="never">{m.calendar_dialog_never_ends()}</option>
                      <option value="on">{m.calendar_dialog_ends_on()}</option>
                      <option value="after">{m.calendar_dialog_ends_after()}</option>
                    </NativeSelect>
                    {#if repeat.end === 'on'}
                      <Input
                        name="repeatUntil"
                        type="date"
                        required
                        class="w-[9.5rem]"
                        bind:value={repeat.until}
                        aria-label={m.calendar_dialog_last_day()}
                      />
                    {:else if repeat.end === 'after'}
                      <Input
                        name="repeatCount"
                        type="number"
                        min="1"
                        max="1000"
                        required
                        class="w-20"
                        bind:value={repeat.count}
                        aria-label={m.calendar_dialog_times()}
                      />
                      {m.calendar_dialog_times_suffix()}
                    {/if}
                  </div>
                {/if}
              </fieldset>
            {/if}
          {/if}

          <div class="grid gap-1.5">
            <Label for="event-zone" class="text-xs font-normal text-muted-foreground">{m.calendar_label_time_zone()}</Label>
            <Combobox
              id="event-zone"
              name="timeZone"
              items={zoneItems}
              bind:value={f.timeZone}
              emptyText={m.calendar_dialog_time_zone_none()}
              class="max-w-72"
              testid="event-zone"
            />
          </div>
        </section>

        <section class="grid gap-4 border-t border-border pt-5" data-testid="event-section-where">
          {#if !fromMail && !forOne}
            <div class="grid gap-1.5" data-testid="event-with-call">
              <label class={tick}>
                <Checkbox bind:checked={withCall} disabled={!withCall && !callPossible} data-testid="event-call-add" />
                <Video class="size-4 text-muted-foreground" aria-hidden="true" />
                <span class="font-medium">{m.calendar_call_add()}</span>
              </label>
              {#if withCall}<input type="hidden" name="withCall" value="on" />{/if}
              {#if withCall && start.joinUrl}
                <div class="flex flex-wrap items-center gap-2 pl-6">
                  <Button href={start.joinUrl} data-testid="event-join-call">{m.calendar_call_join()}</Button>
                  {#if start.callId}<Button href={callAgendaPath(start.callId)} variant="outline" data-testid="event-call-agenda-link"
                      >{m.calendar_call_set_agenda()}</Button
                    >{/if}
                </div>
                <p class="pl-6 text-xs text-muted-foreground">{m.calendar_call_keeps_time()}</p>
                {#if callOver && start.id}<div class="pl-6"><CallNotes eventId={start.id} timeZone={start.timeZone} /></div>{/if}
              {:else if withCall}
                <p class="pl-6 text-xs text-muted-foreground" data-testid="event-call-info">{m.calendar_call_workspace_hint()}</p>
                <div class="grid gap-1.5 pl-6" data-testid="event-call-agenda">
                  <span class="text-sm font-medium">{m.calendar_call_agenda()}</span>
                  <AgendaField bind:rows={agendaRows} />
                  <input type="hidden" name="agenda" value={JSON.stringify(agendaInput(agendaRows))} />
                </div>
              {:else if !callPossible}
                <p class="pl-6 text-xs text-muted-foreground">{m.calendar_call_workspace_needs()}</p>
              {/if}
            </div>
          {/if}
          <div class="grid gap-1.5">
            <Label for="event-location">{m.calendar_dialog_location()}</Label>
            <Input
              id="event-location"
              name="location"
              maxlength={CALENDAR_LIMITS.location}
              placeholder={m.calendar_dialog_location_placeholder()}
              bind:value={f.location}
            />
          </div>
          <div class="grid gap-1.5" data-testid="event-visibility">
            <Label for="event-visibility">{m.calendar_dialog_visibility()}</Label>
            <NativeSelect id="event-visibility" name="visibility" class="max-w-72" bind:value={f.visibility}>
              {#each VISIBILITIES as v (v)}<option value={v}>{VISIBILITY_COPY[v].label()}</option>{/each}
            </NativeSelect>
            <p class="text-xs text-muted-foreground">{VISIBILITY_COPY[f.visibility].colleagues()}</p>
          </div>
        </section>

        {#if error}<ErrorNotice {error} {agent} attempted="Saving an event in the calendar" testid="event-error" />{/if}

        <div class="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="ghost" onclick={() => (open = false)}>{m.calendar_cancel()}</Button>
          <Button type="submit"
            >{fromMail
              ? external.length > 0
                ? m.calendar_dialog_save_and_send()
                : m.calendar_save()
              : m.calendar_save()}</Button
          >
        </div>
      </form>
      {#if !isNew}
        <form
          method="POST"
          action="?/delete"
          class="-mt-2 flex flex-wrap items-center gap-2"
          use:enhance={saved}
        >
          <input type="hidden" name="id" value={start.id} />
          {#if forOne}<input
              type="hidden"
              name="occurrenceStart"
              value={start.occurrenceStart}
            />{/if}
          {#if confirmDelete}
            <span class="text-sm"
              >{forOne
                ? m.calendar_dialog_delete_one_confirm()
                : start.inSeries
                  ? m.calendar_dialog_delete_series_confirm()
                  : m.calendar_dialog_delete_one_confirm()}</span
            >
            <Button type="submit" variant="destructive">{m.calendar_dialog_yes_delete()}</Button>
            <Button type="button" variant="ghost" onclick={() => (confirmDelete = false)}
              >{m.calendar_dialog_keep()}</Button
            >
          {:else}
            <Button
              type="button"
              variant="ghost"
             
              class="text-destructive"
              onclick={() => (confirmDelete = true)}
            >
              {forOne ? m.calendar_dialog_delete_one() : start.inSeries ? m.calendar_dialog_delete_all() : m.calendar_dialog_delete()}
            </Button>
          {/if}
        </form>
      {/if}
    {/if}
    <!-- Last in the dialog: opening it focuses the first field, not the close button. -->
    <Dialog.Close
      class="absolute top-3 right-3 flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
      aria-label={m.calendar_close()}><X class="size-4" aria-hidden="true" /></Dialog.Close
    >
  </Dialog.Content>
</Dialog.Root>
