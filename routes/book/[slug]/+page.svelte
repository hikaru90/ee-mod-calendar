<script lang="ts">
  import type { actions, load } from './+page.server'
  import { enhance } from '$app/forms'
  import ErrorNotice from '$lib/components/error-notice.svelte'
  import { Button } from '$lib/components/ui/button'
  import { shownErrorOf } from '$lib/errors/agent-report'
  import type { PageProps } from '$lib/module-kit/types'
  import { docTitle } from '$lib/shell/title'

  /** A member's public booking page (Contribute 70ec4809): pick a free slot, give name and email. */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()

  let busy = $state(false)
  const shown = $derived(shownErrorOf(form))
  const booked = $derived(form && 'booked' in form ? form.booked : null)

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

<svelte:head>
  <title>{docTitle(data.view ? data.view.title : 'Booking')}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="mx-auto flex min-h-screen max-w-xl flex-col gap-6 px-4 py-10">
  {#if data.limited}
    <p class="text-muted-foreground">Too many requests from here. Try again in a few minutes.</p>
  {:else if !data.view}
    <h1 class="text-2xl font-semibold">This booking page does not exist</h1>
    <p class="text-muted-foreground">The link may be mistyped, or the page was switched off.</p>
  {:else if booked}
    <h1 class="text-2xl font-semibold">Booked</h1>
    <p>
      {data.view.title} with {data.view.hostName} on {dayLabel(booked.start, data.view.timeZone)}, {timeLabel(booked.start, data.view.timeZone)}–{timeLabel(
        booked.end,
        data.view.timeZone,
      )} ({data.view.timeZone}).
    </p>
    <p class="text-muted-foreground">A confirmation with the video-call link goes to {booked.email}.</p>
  {:else}
    <header class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold">{data.view.title}</h1>
      <p class="text-muted-foreground">
        With {data.view.hostName} · {data.view.durationMinutes} minutes · video call · times in {data.view.timeZone}
      </p>
    </header>
    {#if shown}<ErrorNotice {...shown} />{/if}
    {#if days.length === 0}
      <p class="text-muted-foreground">No free times right now. Check back later.</p>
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
          <legend class="mb-2 font-medium">Pick a time</legend>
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
          Your name
          <input class="rounded-md border px-3 py-2" name="name" autocomplete="name" required maxlength="200" />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          Your email
          <input class="rounded-md border px-3 py-2" name="email" type="email" autocomplete="email" required maxlength="320" />
        </label>
        <Button type="submit" disabled={busy}>{busy ? 'Booking…' : 'Book'}</Button>
      </form>
    {/if}
  {/if}
</main>
