<script lang="ts">
  import type { MemberOption, WeekView } from '../types'
  import ListFilter from '@lucide/svelte/icons/list-filter'
  import { enhance, Badge, Button, Heading, PillTabs, Popover } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import AvailabilityForm from './availability-form.svelte'
  import { VIEW_LABELS, VIEWS, type View } from './layout'
  import WeekViewToggle from './week-view-toggle.svelte'

  /**
   * What the calendar shows, behind one button (owner 2026-12-22: three rows of controls above a phone's calendar):
   * day / week / month, the week's days, and whose availability to compare. The wide toolbar shows the same controls
   * side by side; both use the same links and forms. It stays open while choosing.
   */
  let {
    view,
    hrefOf,
    week,
    members,
    selected,
    hidden,
  }: {
    view: View
    /** The address of a view on the day shown. */
    hrefOf: (view: View) => string
    /** The week's days, or null where there is nothing to choose (day, month, a seven-day work week). */
    week: WeekView | null
    members: readonly MemberOption[]
    selected: readonly string[]
    hidden: Readonly<Record<string, string>>
  } = $props()

  const keep = () =>
    async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
      update({ reset: false })
</script>

<Popover.Root>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button {...props} variant="outline" data-testid="calendar-filter-open">
        <ListFilter aria-hidden="true" />
        {m.calendar_filter()}
        {#if selected.length > 0}<Badge variant="secondary" class="tabular-nums">{selected.length}</Badge>{/if}
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content align="end" class="w-80 gap-4 p-4" data-testid="calendar-filter">
    <div class="grid gap-2">
      <Heading level={3}>{m.calendar_page_view_nav()}</Heading>
      <PillTabs
        fill
        role="group"
        resolved
        label={m.calendar_page_view_nav()}
        current={view}
        tabTestId={(v) => `calendar-filter-view-${v}`}
        tabs={VIEWS.map((v) => ({ id: v, label: VIEW_LABELS[v](), href: hrefOf(v) }))}
      />
    </div>
    {#if week}
      <div class="grid gap-2">
        <Heading level={3}>{m.calendar_week_days_nav()}</Heading>
        <form method="POST" action="?/weekView" use:enhance={keep}>
          <WeekViewToggle {week} fill />
        </form>
      </div>
    {/if}
    <AvailabilityForm {members} {selected} {hidden} />
  </Popover.Content>
</Popover.Root>
