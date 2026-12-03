<script lang="ts">
  import type { PublicBookingView } from '../booking'
  import { enhance } from '$app/forms'
  import ErrorNotice from '$lib/components/error-notice.svelte'
  import { Button } from '$lib/components/ui/button'
  import type { ShownError } from '$lib/errors/agent-report'
  import { m } from '$lib/paraglide/messages.js'

  /**
   * A member's public booking page (Contribute 70ec4809): pick a free slot, give name and email;
   * posts ?/book. `view` null: no such page (or switched off); `limited`: too many looks from here.
   */
  let {
    view,
    limited = false,
    booked = null,
    shown = null,
  }: {
    view: PublicBookingView | null
    limited?: boolean
    booked?: { start: string; end: string; email: string } | null
    shown?: ShownError | null
  } = $props()
  const data = $derived({ view, limited })

  let busy = $state(false)

  const dayLabel = (iso: string, tz: string) =>
    new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: tz }).format(new Date(iso))
  const timeLabel = (iso: string, tz: string) =>
    new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(new Date(iso))

  /** The slots grouped by day in the page's zone. */
  const days = $derived.by(() => {
    const view = data.view
    if (!view) return []
    const out: Array<{ label: string; slots: string[] }> = []
    for (const s of view.slots) {
      const label = dayLabel(s, view.timeZone)
      const last = out.at(-1)
      if (last && last.label === label) last.slots.push(s)
      else out.push({ label, slots: [s] })
    }
    return out
  })
</script>


<main class="mx-auto flex min-h-screen max-w-xl flex-col gap-6 px-4 py-10">
  {#if data.limited}
    <p class="text-muted-foreground">{m.calendar_public_limited()}</p>
  {:else if !data.view}
    <h1 class="text-2xl font-semibold">{m.calendar_public_missing_title()}</h1>
    <p class="text-muted-foreground">{m.calendar_public_missing_hint()}</p>
  {:else if booked}
    <h1 class="text-2xl font-semibold">{m.calendar_public_booked()}</h1>
    <p>
      {m.calendar_public_booked_summary({
        title: data.view.title,
        host: data.view.hostName,
        day: dayLabel(booked.start, data.view.timeZone),
        from: timeLabel(booked.start, data.view.timeZone),
        to: timeLabel(booked.end, data.view.timeZone),
        zone: data.view.timeZone,
      })}
    </p>
    <p class="text-muted-foreground">{m.calendar_public_confirmation({ email: booked.email })}</p>
  {:else}
    <header class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold">{data.view.title}</h1>
      <p class="text-muted-foreground">
        {m.calendar_public_meta({ host: data.view.hostName, minutes: data.view.durationMinutes, zone: data.view.timeZone })}
      </p>
    </header>
    {#if shown}<ErrorNotice {...shown} />{/if}
    {#if days.length === 0}
      <p class="text-muted-foreground">{m.calendar_public_no_times()}</p>
    {:else}
      <form
        method="POST"
        action="?/book"
        class="flex flex-col gap-5"
        use:enhance={() => {
          busy = true
          return async ({ update }) => {
            await update({ reset: false })
            busy = false
          }
        }}
      >
        <fieldset class="flex flex-col gap-4">
          <legend class="mb-2 font-medium">{m.calendar_public_pick()}</legend>
          {#each days as day (day.label)}
            <div class="flex flex-col gap-2">
              <span class="text-sm font-medium">{day.label}</span>
              <div class="flex flex-wrap gap-2">
                {#each day.slots as slot (slot)}
                  <label class="cursor-pointer rounded-md border px-3 py-1.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/10">
                    <input class="sr-only" type="radio" name="start" value={slot} required />
                    {timeLabel(slot, data.view.timeZone)}
                  </label>
                {/each}
              </div>
            </div>
          {/each}
        </fieldset>
        <label class="flex flex-col gap-1 text-sm">
          {m.calendar_public_name()}
          <input class="rounded-md border px-3 py-2" name="name" autocomplete="name" required maxlength="200" />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          {m.calendar_public_email()}
          <input class="rounded-md border px-3 py-2" name="email" type="email" autocomplete="email" required maxlength="320" />
        </label>
        <Button type="submit" disabled={busy}>{busy ? m.calendar_public_booking() : m.calendar_public_book()}</Button>
      </form>
    {/if}
  {/if}
</main>
