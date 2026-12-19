<script lang="ts">
  import { WEEK_VIEWS, type WeekView } from '../types'
  import { Button, ButtonGroup } from 'eigen-sdk/official/ui'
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

<ButtonGroup.Root aria-label={m.calendar_week_days_nav()} data-testid="calendar-full-week">
  {#each WEEK_VIEWS as w (w)}
    <Button
      type="submit"
      name="week"
      value={w}
      variant={week === w ? 'secondary' : 'outline'}
      aria-pressed={week === w}
      title={w === 'full' ? m.calendar_full_week_show() : undefined}
      data-testid="calendar-week-{w}">{LABELS[w]()}</Button
    >
  {/each}
</ButtonGroup.Root>
