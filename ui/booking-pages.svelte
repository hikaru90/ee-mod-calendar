<script lang="ts">
  import type { BookingDto, BookingPageDto } from '../booking'
  import { enhance } from '$app/forms'
  import ErrorNotice from '$lib/components/error-notice.svelte'
  import { Button } from '$lib/components/ui/button'
  import type { ShownError } from '$lib/errors/agent-report'
  import { m } from '$lib/paraglide/messages.js'
  import { weekdayRows } from '../booking-form'
  import { WEEKDAY_NAMES, WEEKDAY_SHORT } from './layout'

  /**
   * The person's booking pages (Contribute 70ec4809): each page's windows per weekday, slot
   * length and on/off switch, its public link to copy, and the times guests booked. The forms post
   * ?/createBookingPage, ?/updateBookingPage, ?/setBookingActive — the same service calls as
   * calendar.create_booking_page / calendar.update_booking_page.
   */
  let {
    pages,
    bookings,
    origin,
    timeZone,
    error = null,
  }: {
    pages: BookingPageDto[]
    bookings: BookingDto[]
    origin: string
    /** The person's zone: a new page starts in it. */
    timeZone: string
    error?: ShownError | null
  } = $props()

  /** Which page's form is open: a page id, 'new', or none. */
  let open = $state<string | null>(null)
  let copied = $state<string | null>(null)

  const link = (p: BookingPageDto) => `${origin.replace(/\/$/, '')}${p.path}`
  async function copy(p: BookingPageDto) {
    await navigator.clipboard.writeText(link(p))
    copied = p.id
  }
  const when = (iso: string, tz: string) =>
    new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: tz }).format(new Date(iso))
  const summary = (p: BookingPageDto) =>
    p.windows.map((w) => `${WEEKDAY_SHORT[w.weekday]!()} ${w.start}–${w.end}`).join(', ')
  const upcoming = (p: BookingPageDto) => bookings.filter((b) => b.pageId === p.id)

  const done = () =>
    async ({ update, result }: { update: (o?: { reset?: boolean }) => Promise<void>; result: { type: string } }) => {
      await update({ reset: false })
      if (result.type === 'success') open = null
    }
  const input = 'border-input bg-background h-8 rounded-md border px-2 text-sm'
</script>

{#snippet pageForm(p: BookingPageDto | null)}
  <form
    method="POST"
    action={p ? '?/updateBookingPage' : '?/createBookingPage'}
    class="grid gap-3 rounded-md border bg-muted/30 p-4"
    use:enhance={done}
    data-testid="booking-page-form"
  >
    {#if p}<input type="hidden" name="id" value={p.id} />{/if}
    <label class="grid gap-1 text-sm">
      {m.calendar_label_title()}
      <input class={input} name="title" required maxlength="300" value={p?.title ?? m.calendar_booking_default_title()} />
    </label>
    <div class="flex flex-wrap gap-3">
      <label class="grid gap-1 text-sm">
        {m.calendar_booking_slot_length()}
        <input class="{input} w-28" type="number" name="durationMinutes" min="10" max="240" required value={p?.durationMinutes ?? 30} />
      </label>
      <label class="grid gap-1 text-sm">
        {m.calendar_booking_days_ahead()}
        <input class="{input} w-24" type="number" name="horizonDays" min="1" max="60" value={p?.horizonDays ?? 14} />
      </label>
      <label class="grid gap-1 text-sm">
        {m.calendar_booking_notice()}
        <input class="{input} w-28" type="number" name="noticeMinutes" min="0" max="10080" value={p?.noticeMinutes ?? 120} />
      </label>
      <label class="grid gap-1 text-sm">
        {m.calendar_label_time_zone()}
        <input class="{input} w-48" name="timeZone" required value={p?.timeZone ?? timeZone} />
      </label>
    </div>
    <fieldset class="grid gap-1.5">
      <legend class="mb-1 text-sm font-medium">{m.calendar_booking_bookable_times()}</legend>
      {#each weekdayRows(p ? p.windows : null) as row, i (i)}
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <label class="flex w-32 items-center gap-2">
            <input type="checkbox" name="w{i}on" checked={row.on} />
            {WEEKDAY_NAMES[i]!()}
          </label>
          <input class={input} type="time" name="w{i}start" value={row.start} aria-label={m.calendar_booking_from({ weekday: WEEKDAY_NAMES[i]!() })} />
          <span class="text-muted-foreground">–</span>
          <input class={input} type="time" name="w{i}end" value={row.end} aria-label={m.calendar_booking_to({ weekday: WEEKDAY_NAMES[i]!() })} />
        </div>
      {/each}
    </fieldset>
    <div class="flex gap-2">
      <Button type="submit" size="sm">{p ? m.calendar_save() : m.calendar_booking_create()}</Button>
      <Button type="button" variant="ghost" size="sm" onclick={() => (open = null)}>{m.calendar_cancel()}</Button>
    </div>
  </form>
{/snippet}

<section class="grid gap-4" data-testid="booking-pages">
  <div class="flex items-center justify-between gap-3">
    <p class="text-sm text-muted-foreground">
      {m.calendar_booking_intro()}
    </p>
    {#if open !== 'new'}
      <Button size="sm" onclick={() => (open = 'new')} data-testid="booking-new">{m.calendar_booking_new()}</Button>
    {/if}
  </div>
  {#if error}<ErrorNotice {...error} class="text-xs" />{/if}
  {#if open === 'new'}{@render pageForm(null)}{/if}

  {#if pages.length === 0 && open !== 'new'}
    <p class="text-sm text-muted-foreground">{m.calendar_booking_empty()}</p>
  {/if}

  {#each pages as p (p.id)}
    <article class="grid gap-3 rounded-md border p-4" data-testid="booking-page">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="grid gap-0.5">
          <h2 class="font-medium">
            {p.title}
            {#if !p.active}<span class="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">{m.calendar_booking_off()}</span>{/if}
          </h2>
          <p class="text-xs text-muted-foreground">{m.calendar_booking_duration({ minutes: p.durationMinutes })} · {summary(p)} · {p.timeZone}</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onclick={() => copy(p)}>{copied === p.id ? m.calendar_booking_copied() : m.calendar_booking_copy_link()}</Button>
          <Button variant="outline" size="sm" onclick={() => (open = open === p.id ? null : p.id)}>{m.calendar_edit()}</Button>
          <form method="POST" action="?/setBookingActive" use:enhance={done}>
            <input type="hidden" name="id" value={p.id} />
            <input type="hidden" name="active" value={p.active ? 'false' : 'true'} />
            <Button type="submit" variant="ghost" size="sm">{p.active ? m.calendar_booking_switch_off() : m.calendar_booking_switch_on()}</Button>
          </form>
        </div>
      </div>
      <code class="truncate text-xs text-muted-foreground" data-testid="booking-link">{link(p)}</code>
      {#if open === p.id}{@render pageForm(p)}{/if}
      <div class="grid gap-1">
        <h3 class="text-xs font-medium text-muted-foreground">{m.calendar_booking_upcoming()}</h3>
        {#each upcoming(p) as b (b.id)}
          <p class="text-sm" data-testid="booking-row">{when(b.start, p.timeZone)} · {b.guestName} <span class="text-muted-foreground">({b.guestEmail})</span></p>
        {:else}
          <p class="text-sm text-muted-foreground">{m.calendar_booking_none_yet()}</p>
        {/each}
      </div>
    </article>
  {/each}
</section>
