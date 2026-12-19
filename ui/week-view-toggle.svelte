<script lang="ts">
  import { WEEK_VIEWS, type WeekView } from '../types'
  import { m } from '../m'
  /**
   * The week view's "Work week | Full week" choice (wishes 50af80bb,
   * 7f900620): two segments next to the Day/Week/Month switch, so the weekend
   * is one obvious click away. It sits in the page's form: a segment posts
   * its value (`week=work|full`), remembered for the person
   * (calendar.set_week_view).
   */
  let { week }: { week: WeekView } = $props()
  const LABELS: Record<WeekView, () => string> = { work: m.calendar_work_week, full: m.calendar_full_week }
</script>

<div class="flex h-8 items-center rounded-full border border-border p-0.5" role="group" aria-label={m.calendar_week_days_nav()} data-testid="calendar-full-week">
  {#each WEEK_VIEWS as w (w)}
    <button
      type="submit"
      name="week"
      value={w}
      aria-pressed={week === w}
      class="flex h-full items-center rounded-full px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none {week === w
        ? 'bg-foreground/[0.08] font-medium text-foreground'
        : 'text-muted-foreground hover:text-foreground'}"
      title={w === 'full' ? m.calendar_full_week_show() : undefined}
      data-testid="calendar-week-{w}">{LABELS[w]()}</button
    >
  {/each}
</div>
