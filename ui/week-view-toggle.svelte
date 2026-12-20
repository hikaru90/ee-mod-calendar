<script lang="ts">
  import { WEEK_VIEWS, type WeekView } from '../types'
  import { m } from '../m'
  /**
   * The week view's "Work week | Full week" choice (wishes 50af80bb,
   * 7f900620): two segments next to the Day/Week/Month switch, so the weekend
   * is one obvious click away. It sits in the page's form: a segment posts
   * its value (`week=work|full`), remembered for the person
   * (calendar.set_week_view). It wears the house pill track (PageHeader's
   * tabs): the current choice is the white pill on the muted track.
   */
  let { week }: { week: WeekView } = $props()
  const LABELS: Record<WeekView, () => string> = { work: m.calendar_work_week, full: m.calendar_full_week }
</script>

<div class="flex w-fit gap-0.5 rounded-full bg-muted p-1" role="group" aria-label={m.calendar_week_days_nav()} data-testid="calendar-full-week">
  {#each WEEK_VIEWS as w (w)}
    <button
      type="submit"
      name="week"
      value={w}
      aria-pressed={week === w}
      class="rounded-full px-3 py-1 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring {week ===
      w
        ? 'bg-card font-medium text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.08)]'
        : 'text-muted-foreground hover:text-foreground'}"
      title={w === 'full' ? m.calendar_full_week_show() : undefined}
      data-testid="calendar-week-{w}">{LABELS[w]()}</button
    >
  {/each}
</div>
