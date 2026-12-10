<script lang="ts">
  import type { EventDraft, RepeatForm } from '../form'
  import type { ParsedEvent } from '../event-parse'
  import { applyParsed } from '../form'
  import type { MemberOption, Visibility } from '../types'
  import { flushSync, untrack } from 'svelte'
  import { deserialize, enhance } from '$app/forms'
  import ErrorNotice from '$lib/components/error-notice.svelte'
  import { Button } from '$lib/components/ui/button'
  import * as Dialog from '$lib/components/ui/dialog'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'
  import EventFormSections from '$lib/components/event-form/event-form-sections.svelte'
  import type { AgentReport } from '$lib/errors/agent-report'
  import { m } from '$lib/paraglide/messages.js'
  import { WEEKDAYS, type Weekday } from '../recurrence'
  import { CALENDAR_LIMITS, VISIBILITIES, VISIBILITY_COPY } from '../types'
  import { longDay, WEEKDAY_MIN, WEEKDAY_NAMES } from './layout'

  /**
   * Create or change an event (plan/calendar.md K2): title, time (or all
   * day), time zone, location, repeat, who sees it — company, busy (the
   * default) or private — guests from the company, notes. For an instance of
   * a repeating event it asks first: this event or all events (the date
   * fields follow the choice). Guests of someone else's event see it read
   * only. Nothing is saved until Save.
   * Round 12-10: the form is the shared event form New call uses too (who,
   * title, when, where, notes): guests outside by address for any new event,
   * colleagues from a searchable list; the video call is a choice under where.
   * K3: a video call on the event — "With a video call" for a new one, Add a
   * video call / Remove call on a saved one, and Join (guests too).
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
  let guests = $state<string[]>([...start.guests])
  let external = $state([...start.externalGuests])
  let confirmDelete = $state(false)
  let withCall = $state(false)
  /** With a video call: another provider's link instead of ours (empty: our own call). */
  let callLink = $state('')
  let sections = $state<ReturnType<typeof EventFormSections> | null>(null)
  /** An address still typed in the guest field is a guest too: in the list (and the posted form) before Save posts. */
  function takeTypedGuests() {
    sections?.commitGuests()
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
  const fromMail = start.proposalId !== null
  const forOne = $derived(start.inSeries && scope === 'one')
  const title = fromMail
    ? m.calendar_dialog_from_mail()
    : isNew
      ? m.calendar_new_event()
      : start.canEdit
        ? m.calendar_dialog_edit_event()
        : m.calendar_dialog_event()

  /** "This event" shows the instance's time, "All events" the series' own. */
  function pickScope(next: 'one' | 'all') {
    scope = next
    const times = next === 'all' && start.series ? start.series : instance
    Object.assign(f, times)
  }

  function toggleDay(day: Weekday, on: boolean) {
    repeat.days = on
      ? WEEKDAYS.filter((d) => d === day || repeat.days.includes(d))
      : repeat.days.filter((d) => d !== day)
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
  const selectClass = 'border-input bg-background h-9 w-full rounded-md border px-2 text-sm'
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="max-h-[92dvh] w-[calc(100vw-2rem)] max-w-lg overflow-y-auto p-4 sm:p-6"
    data-testid="event-dialog"
  >
    <Dialog.Header>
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
            <dd>{start.guestLabels.join(', ')}</dd>
          </div>
        {/if}
        {#if start.notes}<div>
            <dt class="text-muted-foreground">{m.calendar_dialog_notes()}</dt>
            <dd class="whitespace-pre-wrap">{start.notes}</dd>
          </div>{/if}
        {#if start.joinUrl}<div>
            <dt class="text-muted-foreground">{m.calendar_call_label()}</dt>
            <dd><Button href={start.joinUrl} size="sm" data-testid="event-join-call">{m.calendar_call_join()}</Button></dd>
          </div>{/if}
      </dl>
      {#if error}<ErrorNotice {error} {agent} attempted="Changing an event in the calendar" />{/if}
    {:else}
      {#if isNew && !fromMail}
        <form
          method="POST"
          action="?/parse"
          class="grid gap-1.5"
          data-testid="event-describe"
          onsubmit={describe}
        >
          <Label for="event-describe">{m.calendar_describe_label()}</Label>
          <input type="hidden" name="timeZone" value={f.timeZone} />
          <div class="flex items-center gap-2">
            <Input
              id="event-describe"
              name="text"
              maxlength={300}
              placeholder={m.calendar_describe_placeholder()}
              containerClass="flex-1"
              bind:value={description}
            />
            <Button type="submit" variant="outline" size="sm" disabled={describing || description.trim() === ''}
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
      {/if}
      <form
        method="POST"
        action="?/save"
        class="grid gap-4"
        data-testid="event-form"
        onsubmitcapture={takeTypedGuests}
        use:enhance={saved}
      >
        {#if start.id}<input type="hidden" name="id" value={start.id} />{/if}
        {#if start.proposalId}<input
            type="hidden"
            name="proposalId"
            value={start.proposalId}
          />{/if}
        <EventFormSections
          bind:this={sections}
          idPrefix="event"
          people={members}
          bind:emails={external}
          bind:memberIds={guests}
          guestHint={m.calendar_dialog_guests_hint()}
          who={!forOne}
          bind:title={f.title}
          titleLabel={m.calendar_label_title()}
          titleRequired
          titleMax={CALENDAR_LIMITS.title}
          bind:notes={f.notes}
          notesMax={CALENDAR_LIMITS.notes}
          names={{ title: 'title', notes: 'notes', member: 'guest', email: 'guestEmail', emailName: 'guestEmailName' }}
        >
          {#snippet before()}
            {#if start.inSeries}
              <input type="hidden" name="scope" value={scope} />
              <input type="hidden" name="occurrenceStart" value={start.occurrenceStart} />
              <fieldset class="grid gap-1.5">
                <legend class="mb-1.5 text-sm font-medium">{m.calendar_dialog_scope_legend()}</legend>
                <div class="flex flex-wrap gap-4 text-sm">
                  <label class="flex items-center gap-2">
                    <input
                      type="radio"
                      name="scopeChoice"
                      value="one"
                      checked={scope === 'one'}
                      onchange={() => pickScope('one')}
                    />
                    {m.calendar_dialog_scope_one()}
                  </label>
                  <label class="flex items-center gap-2">
                    <input
                      type="radio"
                      name="scopeChoice"
                      value="all"
                      checked={scope === 'all'}
                      onchange={() => pickScope('all')}
                    />
                    {m.calendar_dialog_scope_all()}
                  </label>
                </div>
                {#if scope === 'all'}
                  <p class="text-xs text-muted-foreground">
                    {m.calendar_dialog_scope_all_hint()}
                  </p>
                {/if}
              </fieldset>
            {/if}
          {/snippet}
          {#snippet whenSection()}
            <label class="flex items-center gap-2 text-sm">
              <input type="checkbox" name="allDay" bind:checked={f.allDay} />
              {m.calendar_all_day()}
            </label>
            <div class="grid grid-cols-2 gap-3">
              <div class="grid gap-1.5">
                <Label for="event-start-day">{m.calendar_dialog_starts()}</Label>
                <Input
                  id="event-start-day"
                  name="startDay"
                  type="date"
                  required
                  bind:value={f.startDay}
                />
              </div>
              {#if !f.allDay}
                <div class="grid gap-1.5">
                  <Label for="event-start-time">{m.calendar_dialog_start_time()}</Label>
                  <Input
                    id="event-start-time"
                    name="startTime"
                    type="time"
                    required
                    bind:value={f.startTime}
                  />
                </div>
              {/if}
              <div class="grid gap-1.5">
                <Label for="event-end-day">{m.calendar_dialog_ends()}</Label>
                <Input id="event-end-day" name="endDay" type="date" required bind:value={f.endDay} />
              </div>
              {#if !f.allDay}
                <div class="grid gap-1.5">
                  <Label for="event-end-time">{m.calendar_dialog_end_time()}</Label>
                  <Input
                    id="event-end-time"
                    name="endTime"
                    type="time"
                    required
                    bind:value={f.endTime}
                  />
                </div>
              {/if}
            </div>
            <div class="grid gap-1.5">
              <Label for="event-zone">{m.calendar_label_time_zone()}</Label>
              <select id="event-zone" name="timeZone" class={selectClass} bind:value={f.timeZone}>
                {#each zones as zone (zone)}<option value={zone}>{zone.replaceAll('_', ' ')}</option
                  >{/each}
              </select>
            </div>
            {#if !forOne}
              <fieldset class="grid gap-2" data-testid="event-repeat">
                <legend class="mb-1.5 text-sm font-medium">{m.calendar_dialog_repeat()}</legend>
                <select name="repeat" aria-label={m.calendar_dialog_repeat()} class={selectClass} bind:value={repeatChoice}>
                  <option value="none">{m.calendar_dialog_repeat_none()}</option>
                  <option value="DAILY">{m.calendar_dialog_repeat_daily()}</option>
                  <option value="WEEKLY">{m.calendar_dialog_repeat_weekly()}</option>
                  <option value="MONTHLY">{m.calendar_dialog_repeat_monthly()}</option>
                  <option value="YEARLY">{m.calendar_dialog_repeat_yearly()}</option>
                  {#if start.repeat.custom}<option value="custom"
                      >{m.calendar_dialog_repeat_custom({ rule: start.repeat.custom })}</option
                    >{/if}
                </select>
                {#if start.repeat.custom}<input
                    type="hidden"
                    name="repeatCustom"
                    value={start.repeat.custom}
                  />{/if}
                {#if repeatChoice !== 'none' && repeatChoice !== 'custom'}
                  <label class="flex items-center gap-2 text-sm">
                    {m.calendar_dialog_every()}
                    <Input
                      name="repeatInterval"
                      type="number"
                      min="1"
                      max="999"
                      class="h-8 w-20"
                      bind:value={repeat.interval}
                      aria-label={m.calendar_dialog_repeat_every()}
                    />
                    {repeatChoice === 'DAILY'
                      ? m.calendar_dialog_unit_days()
                      : repeatChoice === 'WEEKLY'
                        ? m.calendar_dialog_unit_weeks()
                        : repeatChoice === 'MONTHLY'
                          ? m.calendar_dialog_unit_months()
                          : m.calendar_dialog_unit_years()}
                  </label>
                  {#if repeatChoice === 'WEEKLY'}
                    <div class="flex flex-wrap gap-1.5" role="group" aria-label={m.calendar_dialog_on_days()}>
                      {#each WEEKDAYS as day, i (day)}
                        <label
                          class="flex items-center gap-1 rounded border border-border px-2 py-1 text-xs"
                        >
                          <input
                            type="checkbox"
                            name="repeatDay"
                            value={day}
                            checked={repeat.days.includes(day)}
                            onchange={(e) => toggleDay(day, e.currentTarget.checked)}
                            aria-label={WEEKDAY_NAMES[i]()}
                          />
                          {WEEKDAY_MIN[i]()}
                        </label>
                      {/each}
                    </div>
                  {/if}
                  <div class="flex flex-wrap items-center gap-2 text-sm">
                    <select
                      name="repeatEnd"
                      aria-label={m.calendar_dialog_ends()}
                      class="{selectClass} w-auto"
                      bind:value={repeat.end}
                    >
                      <option value="never">{m.calendar_dialog_never_ends()}</option>
                      <option value="on">{m.calendar_dialog_ends_on()}</option>
                      <option value="after">{m.calendar_dialog_ends_after()}</option>
                    </select>
                    {#if repeat.end === 'on'}
                      <Input
                        name="repeatUntil"
                        type="date"
                        required
                        class="h-9 w-auto"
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
                        class="h-9 w-20"
                        bind:value={repeat.count}
                        aria-label={m.calendar_dialog_times()}
                      /> {m.calendar_dialog_times_suffix()}
                    {/if}
                  </div>
                {/if}
              </fieldset>
            {/if}
          {/snippet}
          {#snippet whereSection()}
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
            {#if isNew && !fromMail && !f.allDay && repeatChoice === 'none'}
              <label class="flex items-start gap-2 text-sm" data-testid="event-with-call">
                <input type="checkbox" name="withCall" class="mt-1" bind:checked={withCall} />
                <span
                  ><span class="font-medium">{m.calendar_call_with()}</span> —
                  <span class="text-muted-foreground">{m.calendar_call_add_hint()}</span></span
                >
              </label>
              {#if withCall}
                <div class="grid gap-1.5">
                  <Label for="event-call-link">{m.calls_form_external_label()}</Label>
                  <Input id="event-call-link" name="callLink" type="url" placeholder="https://" bind:value={callLink} />
                  <p class="text-xs text-muted-foreground">{m.calls_form_external_hint()}</p>
                </div>
              {/if}
            {/if}
          {/snippet}
          {#snippet extraSections()}
            <fieldset class="grid gap-2" data-testid="event-visibility">
              <legend class="mb-1.5 text-sm font-medium">{m.calendar_dialog_visibility()}</legend>
              {#each VISIBILITIES as v (v)}
                <label class="flex items-start gap-2 text-sm">
                  <input
                    type="radio"
                    name="visibility"
                    value={v}
                    class="mt-1"
                    bind:group={f.visibility}
                  />
                  <span
                    ><span class="font-medium">{VISIBILITY_COPY[v].label()}</span> —
                    <span class="text-muted-foreground">{VISIBILITY_COPY[v].colleagues()}</span></span
                  >
                </label>
              {/each}
            </fieldset>
          {/snippet}
        </EventFormSections>

        {#if error}<ErrorNotice
            {error}
            {agent}
            attempted="Saving an event in the calendar"
            testid="event-error"
          />{/if}

        <div class="flex flex-wrap items-center justify-end gap-2">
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

      {#if !isNew && !fromMail}
        <section class="grid gap-2 border-t border-border pt-3" data-testid="event-call">
          {#if start.joinUrl}
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-medium">{m.calendar_call_label()}</span>
              <Button href={start.joinUrl} size="sm" data-testid="event-join-call"
                >{m.calendar_call_join()}</Button
              >
              <form method="POST" action="?/removeCall" use:enhance={saved}>
                <input type="hidden" name="id" value={start.id} />
                <Button type="submit" variant="ghost" size="sm">{m.calendar_call_remove()}</Button>
              </form>
            </div>
            <p class="text-xs text-muted-foreground">{m.calendar_call_keeps_time()}</p>
          {:else if !start.allDay && !start.inSeries}
            <form method="POST" action="?/addCall" class="grid gap-1" use:enhance={saved}>
              <input type="hidden" name="id" value={start.id} />
              <Button type="submit" variant="outline" size="sm" class="justify-self-start"
                >{m.calendar_call_add()}</Button
              >
              <p class="text-xs text-muted-foreground">{m.calendar_call_add_hint()}</p>
            </form>
          {/if}
        </section>
      {/if}

      {#if !isNew}
        <form
          method="POST"
          action="?/delete"
          class="flex flex-wrap items-center gap-2 border-t border-border pt-3"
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
            <Button type="submit" variant="destructive" size="sm">{m.calendar_dialog_yes_delete()}</Button>
            <Button type="button" variant="ghost" size="sm" onclick={() => (confirmDelete = false)}
              >{m.calendar_dialog_keep()}</Button
            >
          {:else}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="text-destructive"
              onclick={() => (confirmDelete = true)}
            >
              {forOne ? m.calendar_dialog_delete_one() : start.inSeries ? m.calendar_dialog_delete_all() : m.calendar_dialog_delete()}
            </Button>
          {/if}
        </form>
      {/if}
    {/if}
  </Dialog.Content>
</Dialog.Root>
