<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- day links are built by the page (dayHref), which resolves them */
  import type { OccurrenceDto } from '../types'
  import { onMount, untrack } from 'svelte'
  import type { Swipe } from 'eigen-sdk/official/ui'
  import { swipe, Button } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { localOf, weekdayOf } from '../time'
  import { equalWidths, fitWidths, isEqualWidths, KEY_STEP, minPercent, parseWidths, setWidth } from './column-widths'
  import { dayItems, isOver, isoWeek, longDay, MONTH_NAMES, minuteOn, placeTimed, WEEKDAY_MIN, WEEKDAY_NAMES, WEEKDAY_SHORT, type View } from './layout'

  /**
   * The calendar itself, phone-first (375 px): a day as an hour grid, a week
   * as the classic time grid — its days side by side, hours down, all-day
   * events on top (Contribute a02c5126) — a month as six weeks of days with the first events of each.
   * Everything in the viewer's time zone. Tapping an event opens it
   * (`onopen`); tapping an empty hour or "+" starts a new one (`oncreate`).
   * On touch screens a swipe left / right moves to the next / previous
   * period (`onshift`).
   * Wish 69364dbe: a narrow week (a phone, or a pane that small) shows every
   * one of its days too, as narrow columns: the weekday above the date, events
   * as compact blocks whose title wraps. Widths by container query, so the
   * page never pans sideways.
   * Contribute 9ae58a4e: with `weekNumbers` a month starts each week with its
   * ISO week; a whole week's days can be made wider or narrower by dragging
   * (or arrow-keying) the edges between their heads — remembered in this
   * browser under `columnsKey`; never in a narrow week.
   * Wish (upcoming in black, the past greyed out): the person's events still to come — or running —
   * are strong dark tiles (the foreground colour, inverted in dark mode); ended ones are muted,
   * still readable and still open. Past or not is the occurrence's end against now (`now`, kept
   * current each minute).
   * Wish 7ddbc30d: a thin line in the app's one accent marks now on today, in day and week. It
   * takes no clicks and moves with the same clock; the day marked today follows it past midnight.
   */
  let {
    view,
    days,
    month,
    timeZone,
    occurrences,
    dayHref,
    onopen,
    oncreate,
    onshift,
    weekNumbers = false,
    columnsKey,
  }: {
    view: View
    days: readonly string[]
    /** The month a month view is about (`YYYY-MM`): days outside it are dimmed. */
    month: string
    timeZone: string
    occurrences: readonly OccurrenceDto[]
    /** The day view of a day. */
    dayHref: (day: string) => string
    onopen: (occurrence: OccurrenceDto) => void
    oncreate: (day: string, time: string | null) => void
    /** The next (1) or previous (-1) day, week or month. */
    onshift: (direction: -1 | 1) => void
    /** Each month week starts with its ISO week number. */
    weekNumbers?: boolean
    /** Where this browser keeps the person's week column widths (localStorage); none: not remembered. */
    columnsKey?: string
  } = $props()

  const HOUR_PX = 48
  const MONTH_CHIPS = 3
  /** From this width (px, Tailwind's @xl container) a week has room for wide day heads and edges to drag. */
  const WIDE_PX = 576
  /** Now, for past vs upcoming; moves on each minute while the calendar is open. */
  let now = $state(Date.now())
  onMount(() => {
    const tick = () => (now = Date.now())
    const timer = setInterval(tick, 60_000)
    // A sleeping phone or hidden tab stops the timer: right again the moment it is looked at.
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  })
  const today = $derived(localOf(new Date(now), timeZone).day)

  /** The week's day widths in percent; the hour gutter is apart. */
  let widths = $state(untrack(() => equalWidths(days.length)))
  /** The work week and the full week keep their widths apart. */
  const widthsKey = $derived(columnsKey && (days.length === 7 ? columnsKey : `${columnsKey}.${days.length}`))
  /** The width of the week's head row in px (gutter included), for the minimum. */
  let headWidth = $state(0)
  const GUTTER_PX = 48
  const resizable = $derived(view === 'week' && headWidth >= WIDE_PX)
  const minWidth = $derived(minPercent(headWidth - GUTTER_PX, days.length))
  const shownWidths = $derived(resizable ? fitWidths(widths, minWidth) : equalWidths(days.length))

  onMount(() => {
    if (view === 'week' && widthsKey) {
      try {
        widths = parseWidths(localStorage.getItem(widthsKey), days.length) ?? widths
      } catch {
        // Storage blocked (private window): equal widths this visit.
      }
    }
  })

  /** The widths from now on, kept in this browser (equal ones: nothing kept). */
  function commit(next: number[]): void {
    widths = next
    if (!widthsKey) return
    try {
      if (isEqualWidths(next)) localStorage.removeItem(widthsKey)
      else localStorage.setItem(widthsKey, JSON.stringify(next))
    } catch {
      // Storage blocked: the widths last this visit.
    }
  }
  const resetWidths = () => commit(equalWidths(days.length))

  /** Edge `i` is day i's right edge: right widens it, left narrows it; Home makes all days equal. */
  function onEdgeKey(e: KeyboardEvent, i: number): void {
    const step = e.key === 'ArrowRight' ? KEY_STEP : e.key === 'ArrowLeft' ? -KEY_STEP : 0
    if (step !== 0) commit(setWidth(shownWidths, i, shownWidths[i] + step, minWidth))
    else if (e.key === 'Home') resetWidths()
    else return
    e.preventDefault()
  }

  function onEdgeDown(e: PointerEvent, i: number): void {
    if (e.button !== 0) return
    // The edge's drag, not a swipe to the next week.
    e.stopPropagation()
    e.preventDefault()
    const start = shownWidths
    const x0 = e.clientX
    const areaPx = headWidth - GUTTER_PX
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId || !(areaPx > 0)) return
      widths = setWidth(start, i, start[i] + ((ev.clientX - x0) / areaPx) * 100, minWidth)
    }
    const up = (u: PointerEvent) => {
      if (u.pointerId !== e.pointerId) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      commit(widths)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  // Swipe left = forward in time, like turning a page.
  function onswipe(s: Swipe): void {
    onshift(s.direction === 'left' ? 1 : -1)
  }

  const time = (iso: string) => localOf(iso, timeZone).time
  const span = (o: OccurrenceDto) => (o.allDay ? m.calendar_all_day() : `${time(o.start)} – ${time(o.end)}`)
  /** A colleague's event (shown read-only, cerberus d08fe8dc): their name, then the title, or "Busy" for a busy one. */
  const colleague = (o: OccurrenceDto) => o.view !== 'full'
  const shownTitle = (o: OccurrenceDto) =>
    colleague(o) ? m.calendar_views_colleague({ name: o.ownerName, title: o.view === 'busy' ? m.calendar_busy() : o.title }) : o.title
  /** An invitation the person declined (wish 17cd2907): it stays, muted and struck through. */
  const declined = (o: OccurrenceDto) => o.event?.myResponse === 'declined'
  const label = (o: OccurrenceDto) =>
    declined(o)
      ? m.calendar_event_declined({ title: shownTitle(o) })
      : o.status === 'tentative'
        ? m.calendar_views_tentative({ title: shownTitle(o) })
        : shownTitle(o)
  /** Only the person's own events and invitations open; a colleague's has nothing more to show. */
  const open = (o: OccurrenceDto) => {
    if (!colleague(o)) onopen(o)
  }
  /** Each colleague keeps one colour (from their id), so whose time it is reads at a glance. */
  const hueOf = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)
  const hours = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`)
  const chip =
    'block w-full truncate rounded px-1.5 py-0.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring'
  /** Ended (wish: the past greyed out); a running event still counts as upcoming. */
  const past = (o: OccurrenceDto) => isOver(o, now)
  const tone = (o: OccurrenceDto) =>
    colleague(o)
      ? `cursor-default border border-dashed border-border border-l-4 bg-muted/40 text-muted-foreground ${past(o) ? 'opacity-50' : 'opacity-80'}`
      : declined(o)
        ? 'border border-dashed border-border bg-background text-muted-foreground line-through opacity-60'
        : past(o)
          ? o.event?.canEdit === false
            ? 'border border-border bg-background text-muted-foreground hover:bg-muted/60'
            : 'bg-muted text-muted-foreground hover:bg-muted/70'
          : o.event?.canEdit === false
            ? 'border border-foreground bg-foreground/85 text-background hover:bg-foreground/75'
            : 'bg-foreground text-background hover:bg-foreground/85'
  /** The colleague's colour on the left edge (inline: one hue per person). */
  const accent = (o: OccurrenceDto) => (colleague(o) ? `border-left-color: hsl(${hueOf(o.ownerId)} 55% 55%);` : '')
  const eventBox = 'absolute overflow-hidden rounded px-1.5 py-0.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring'
  /** A week's own sizes: in a narrow week the smallest text and hardly any padding. */
  const weekText = 'text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded py-0.5 @max-xl:px-0.5 @max-xl:text-[0.6875rem] @max-xl:leading-[0.8125rem] @xl:px-1.5 @xl:text-xs'
  /** In a narrow week a title wraps, and ends on a whole line (13 px each): no "…", it would cost half of what fits. */
  const weekTitle = '@max-xl:block @max-xl:max-h-(--title) @max-xl:overflow-hidden @max-xl:hyphens-auto @max-xl:wrap-anywhere @xl:block @xl:truncate'
  const titleHeight = (px: number) => `--title: ${Math.max(1, Math.floor((px - 4) / 13)) * 13}px`
</script>

{#snippet nowLine(day: string, left: string)}
  {@const minute = minuteOn(day, now, timeZone)}
  {#if minute !== null}
    <!-- The hairline in the page's ground keeps the line readable across a dark event. -->
    <div
      class="pointer-events-none absolute right-0 h-0.5 -translate-y-1/2 bg-accent-wish shadow-[0_0_0_1px_var(--background)]"
      style="top: {(minute / 60) * HOUR_PX}px; left: {left}"
      data-testid="calendar-now"
    >
      <span class="absolute top-1/2 left-0 size-2 -translate-1/2 rounded-full bg-accent-wish"></span>
      <span class="sr-only">{m.calendar_views_now({ time: time(new Date(now).toISOString()) })}</span>
    </div>
  {/if}
{/snippet}

<div use:swipe={{ onswipe }} class="@container" style="touch-action: pan-y" data-testid="calendar-views">
  {#if view === 'day'}
    {@const day = days[0]}
    {@const items = dayItems(occurrences, day, timeZone)}
    <section aria-label={longDay(day)} data-testid="calendar-day">
      {#if items.allDay.length > 0}
        <ul class="mb-2 grid gap-1" aria-label={m.calendar_all_day()}>
          {#each items.allDay as o (o.key)}
            <li><button type="button" class="{chip} {tone(o)}" style={accent(o)} data-when={past(o) ? 'past' : 'upcoming'} onclick={() => open(o)}>{label(o)} · {m.calendar_all_day()}</button></li>
          {/each}
        </ul>
      {/if}
      <div class="relative overflow-clip rounded-md border border-border">
        <div class="relative" style="height: {24 * HOUR_PX}px">
          {#each hours as h, i (h)}
            <button
              type="button"
              class="absolute inset-x-0 flex items-start border-t border-border/60 pl-1 text-xs text-muted-foreground hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none"
              style="top: {i * HOUR_PX}px; height: {HOUR_PX}px"
              aria-label={m.calendar_views_new_at({ time: h })}
              onclick={() => oncreate(day, h)}>{h}</button
            >
          {/each}
          {#each placeTimed(items.timed, day, timeZone) as p (p.item.key)}
            {@const px = Math.max((p.height / 60) * HOUR_PX, 20)}
            <button
              type="button"
              class="{eventBox} {tone(p.item)}"
              style="{accent(p.item)} top: {(p.top / 60) * HOUR_PX}px; height: {px}px; left: calc(3rem + (100% - 3.25rem) * {p.column / p.columns}); width: calc((100% - 3.25rem) / {p.columns} - 2px)"
              data-testid="calendar-event"
              data-when={past(p.item) ? 'past' : 'upcoming'}
              onclick={() => open(p.item)}
            >
              <span class="block truncate font-medium">{label(p.item)}</span>
              <span class={px < 36 ? 'sr-only' : 'block truncate opacity-75'}>{span(p.item)}</span>
            </button>
          {/each}
          {@render nowLine(day, '3rem')}
        </div>
      </div>
    </section>
  {:else if view === 'week'}
    <!-- The grid is the view (inline, not a utility): the hour gutter, then the days side by side. -->
    {@const columns = `display: grid; grid-template-columns: var(--hours, 3rem) ${shownWidths.map((w) => `minmax(0, ${w}fr)`).join(' ')}`}
    {@const allDay = days.map((day) => dayItems(occurrences, day, timeZone).allDay)}
    <section aria-label={m.calendar_views_week()} class="@max-xl:[--hours:1.5rem]" data-testid="calendar-week" data-days={days.length}>
      <div class="relative overflow-clip rounded-md border border-border">
        <!-- The page is the only scroller (owner 2026-12-23): the days' heads and their all-day events stay at the pane's top
             while it scrolls. The box around them clips (overflow-clip); hidden or auto would hold the heads back. -->
        <div class="sticky top-0 z-10 border-b border-border bg-background">
          <div style={columns} bind:clientWidth={headWidth}>
            <div></div>
            {#each days as day, i (day)}
              <div class="relative flex min-w-0 items-center border-l border-border/60 py-1 @max-xl:justify-center @xl:justify-between @xl:gap-1 @xl:pr-0.5 @xl:pl-1.5" data-testid="calendar-week-head">
                <a href={dayHref(day)} class="flex min-w-0 items-center rounded text-xs hover:underline @max-xl:flex-1 @max-xl:flex-col @xl:gap-1" aria-current={day === today ? 'date' : undefined} aria-label={longDay(day)}>
                  <span class="truncate text-muted-foreground @max-xl:hidden">{WEEKDAY_SHORT[weekdayOf(day)]()}</span>
                  <span class="text-muted-foreground @xl:hidden" aria-hidden="true">{WEEKDAY_MIN[weekdayOf(day)]()}</span>
                  <span class="inline-flex size-6 shrink-0 items-center justify-center rounded-full font-medium {day === today ? 'bg-primary text-primary-foreground' : ''}"
                    >{Number(day.slice(8))}</span
                  >
                  <span class="sr-only">{MONTH_NAMES[Number(day.slice(5, 7)) - 1]()}</span>
                </a>
                <button type="button" class="shrink-0 rounded px-1 text-xs text-muted-foreground hover:bg-muted @max-xl:hidden" aria-label={m.calendar_views_new_on({ day: longDay(day) })} onclick={() => oncreate(day, null)}>+</button>
                {#if resizable && i < days.length - 1}
                  <!-- A focusable separator is a widget (the WAI-ARIA window splitter). -->
                  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
                  <div
                    role="separator"
                    tabindex="0"
                    aria-orientation="vertical"
                    aria-label={m.calendar_views_resize({ weekday: WEEKDAY_NAMES[weekdayOf(day)]() })}
                    aria-valuenow={Math.round(shownWidths[i])}
                    aria-valuemin={Math.round(minWidth)}
                    aria-valuemax={Math.round(100 - (days.length - 1) * minWidth)}
                    title={m.calendar_views_resize_hint()}
                    class="group absolute inset-y-0 -right-1.5 z-20 flex w-3 cursor-col-resize justify-center rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    style="touch-action: none"
                    onpointerdown={(e) => onEdgeDown(e, i)}
                    onkeydown={(e) => onEdgeKey(e, i)}
                    ondblclick={resetWidths}
                  >
                    <span class="h-full w-0.5 rounded-full bg-transparent group-hover:bg-border group-focus-visible:bg-ring"></span>
                  </div>
                {/if}
              </div>
            {/each}
          </div>
          {#if allDay.some((list) => list.length > 0)}
            <div class="border-t border-border/60" style={columns}>
              <div class="flex min-w-0 items-center justify-end px-1 py-1 text-right type-small text-muted-foreground"><span class="@max-xl:sr-only">{m.calendar_all_day()}</span></div>
              {#each days as day, d (day)}
                <ul class="grid min-w-0 content-start gap-0.5 border-l border-border/60 @max-xl:p-px @xl:p-0.5" aria-label={m.calendar_views_all_day_on({ day: longDay(day) })}>
                  {#each allDay[d] as o (o.key)}
                    <li class="min-w-0"><button type="button" class="block w-full {weekText} {tone(o)} {colleague(o) ? '@max-xl:border-l-2' : ''}" style={accent(o)} data-testid="calendar-event" data-when={past(o) ? 'past' : 'upcoming'} onclick={() => open(o)}><span class={weekTitle} style={titleHeight(30)}>{label(o)}</span></button></li>
                  {/each}
                </ul>
              {/each}
            </div>
          {/if}
        </div>
        <div style="{columns}; height: {24 * HOUR_PX}px">
          <div class="relative" aria-hidden="true">
            {#each hours as h, i (h)}
              {#if i > 0}
                <span class="absolute -translate-y-1/2 @max-xl:right-1 @xl:right-1.5 type-small text-muted-foreground tabular-nums" style="top: {i * HOUR_PX}px">{h.slice(0, 2)}<span class="@max-xl:hidden">{h.slice(2)}</span></span>
              {/if}
            {/each}
          </div>
          {#each days as day (day)}
            <div class="relative min-w-0 border-l border-border/60 {day === today ? 'bg-muted/30' : ''}" role="group" aria-label={longDay(day)} data-testid="calendar-week-day">
              {#each hours as h, i (h)}
                <!-- Out of the tab order (24 per day); the day's "+" starts an event by keyboard. -->
                <button
                  type="button"
                  tabindex="-1"
                  class="absolute inset-x-0 border-t border-border/60 hover:bg-muted/40 focus-visible:outline-none"
                  style="top: {i * HOUR_PX}px; height: {HOUR_PX}px"
                  aria-label={m.calendar_views_new_on_at({ day: longDay(day), time: h })}
                  onclick={() => oncreate(day, h)}
                ></button>
              {/each}
              {#each placeTimed(dayItems(occurrences, day, timeZone).timed, day, timeZone) as p (p.item.key)}
                {@const px = Math.max((p.height / 60) * HOUR_PX, 20)}
                <button
                  type="button"
                  class="absolute overflow-hidden @max-xl:flex @max-xl:flex-col {weekText} {tone(p.item)} {colleague(p.item) ? '@max-xl:border-l-2' : ''}"
                  style="{accent(p.item)} top: {(p.top / 60) * HOUR_PX}px; height: {px}px; left: {(p.column / p.columns) * 100}%; width: calc({100 / p.columns}% - 2px)"
                  data-testid="calendar-event"
                  data-when={past(p.item) ? 'past' : 'upcoming'}
                  onclick={() => open(p.item)}
                >
                  <span class="font-medium {weekTitle}" style={titleHeight(px)}>{label(p.item)}</span>
                  <span class={px < 36 ? 'sr-only' : 'block truncate opacity-75 @max-xl:sr-only'}>{span(p.item)}</span>
                </button>
              {/each}
              {@render nowLine(day, '0')}
            </div>
          {/each}
        </div>
      </div>
      {#if resizable && !isEqualWidths(widths)}
        <div class="mt-1 flex justify-end">
          <Button variant="link" class="h-auto px-0 text-muted-foreground hover:text-foreground" onclick={resetWidths}>{m.calendar_views_reset_widths()}</Button>
        </div>
      {/if}
    </section>
  {:else}
    <div
      class="grid gap-px overflow-hidden rounded-md border border-border bg-border"
      style="grid-template-columns: {weekNumbers ? '1.75rem ' : ''}repeat(7, minmax(0, 1fr))"
      role="grid"
      aria-label={m.calendar_views_month()}
      data-testid="calendar-month"
    >
      <div class="contents" role="row">
        {#if weekNumbers}
          <div role="columnheader" class="flex items-center justify-center bg-muted/60 py-1 type-small text-muted-foreground" aria-label={m.calendar_views_week()}>{m.calendar_views_week_short()}</div>
        {/if}
        {#each WEEKDAY_NAMES as name, i (i)}
          <div role="columnheader" class="bg-muted/60 py-1 text-center text-xs font-medium text-muted-foreground" aria-label={name()}>{WEEKDAY_MIN[i]()}</div>
        {/each}
      </div>
      {#each Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7)) as week (week[0])}
        <div class="contents" role="row">
          {#if weekNumbers}
            <div role="rowheader" class="flex justify-center bg-muted/30 pt-1.5 type-small text-muted-foreground tabular-nums" aria-label={m.calendar_week_label({ week: isoWeek(week[0]) })}>{isoWeek(week[0])}</div>
          {/if}
          {#each week as day (day)}
            {@const items = dayItems(occurrences, day, timeZone)}
            {@const list = [...items.allDay, ...items.timed]}
            <div role="gridcell" class="min-h-20 min-w-0 bg-background p-0.5 sm:min-h-24 sm:p-1 {day.slice(0, 7) === month ? '' : 'text-muted-foreground'}" aria-label={longDay(day)}>
              <div class="flex items-center justify-between">
                <Button
                  href={dayHref(day)}
                  variant={day === today ? 'default' : 'ghost'}
                  size="icon-xs"
                  class="rounded-full"
                  aria-current={day === today ? 'date' : undefined}>{Number(day.slice(8))}</Button
                >
                <button type="button" class="hidden rounded px-1 text-xs text-muted-foreground hover:bg-muted sm:inline" aria-label={m.calendar_views_new_on({ day: longDay(day) })} onclick={() => oncreate(day, null)}>+</button>
              </div>
              <ul class="mt-0.5 grid gap-0.5">
                {#each list.slice(0, MONTH_CHIPS) as o (o.key)}
                  <li><button type="button" class="{chip} {tone(o)}" style={accent(o)} data-testid="calendar-event" data-when={past(o) ? 'past' : 'upcoming'} onclick={() => open(o)}>{label(o)}</button></li>
                {/each}
              </ul>
              {#if list.length > MONTH_CHIPS}
                <a href={dayHref(day)} class="block px-1 text-xs text-muted-foreground hover:underline">{m.calendar_views_more({ count: list.length - MONTH_CHIPS })}</a>
              {/if}
            </div>
          {/each}
        </div>
      {/each}
    </div>
  {/if}
</div>
