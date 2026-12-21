<script lang="ts">
  import type { FreeBusyDto } from '../types'
  import X from '@lucide/svelte/icons/x'
  import { Button, Heading, Text } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { localOf } from '../time'
  import { dayItems, longDay } from './layout'

  /**
   * Colleagues' availability side by side (free/busy only), beside the calendar while someone is
   * picked (the toolbar's Availability button picks them, availability-picker): per day when they are
   * busy, out of office, or in a company meeting (only a company-visible event shows its title).
   */
  let {
    people,
    days,
    timeZone,
    clearHref,
  }: {
    people: readonly FreeBusyDto[]
    /** The days shown. */
    days: readonly string[]
    timeZone: string
    /** The calendar's address without anyone picked (Hide availability). */
    clearHref: string
  } = $props()

  const time = (iso: string) => localOf(iso, timeZone).time
</script>

<section class="grid gap-3" aria-labelledby="availability-title" data-testid="availability-results">
  <div class="flex items-start justify-between gap-2">
    <div>
      <Heading level={3} as="h2" id="availability-title">{m.calendar_availability_title()}</Heading>
      <Text as="p" size="small" tone="muted">{m.calendar_availability_hint()}</Text>
    </div>
    <Button
      href={clearHref}
      variant="ghost"
      size="icon"
      class="shrink-0 text-muted-foreground"
      aria-label={m.calendar_availability_clear()}
      title={m.calendar_availability_clear()}
      data-testid="availability-clear"><X aria-hidden="true" /></Button
    >
  </div>
  {#each people as person (person.memberId)}
    <article class="rounded-md border border-border p-2" data-testid="availability-person" aria-label={person.name}>
      <Heading level={3} class="mb-1">{person.name}</Heading>
      <ul class="grid gap-1">
        {#each days as day (day)}
          {@const items = dayItems(person.blocks, day, timeZone)}
          {@const blocks = [...items.allDay, ...items.timed]}
          <li class="flex flex-wrap items-baseline gap-x-2 text-xs">
            {#if days.length > 1}<span class="w-28 shrink-0 text-muted-foreground">{longDay(day).split(',')[0]} {Number(day.slice(8))}</span>{/if}
            {#if blocks.length === 0}
              <span class="text-muted-foreground">{m.calendar_availability_free()}</span>
            {:else}
              {#each blocks as b, i (i)}
                <span class="rounded px-1.5 py-0.5 {b.kind === 'out_of_office' ? 'bg-muted text-foreground' : 'bg-primary/15'}" data-testid="availability-block">
                  {items.allDay.includes(b) ? m.calendar_all_day() : `${time(b.start)}–${time(b.end)}`}
                  · {b.kind === 'out_of_office' ? m.calendar_out_of_office() : (b.title ?? m.calendar_busy())}
                </span>
              {/each}
            {/if}
          </li>
        {/each}
      </ul>
    </article>
  {/each}
</section>
