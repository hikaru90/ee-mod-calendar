<script lang="ts">
  import { WEEK_VIEWS, type WeekView } from '../types'
  import { m } from '../m'
  import { PillTabs } from 'eigen-sdk/official/ui'
  /**
   * The week view's "Work week | Full week" choice (wishes 50af80bb,
   * 7f900620): two segments next to the Day/Week/Month switch, so the weekend
   * is one obvious click away. It sits in the page's form: a segment posts
   * its value (`week=work|full`), remembered for the person
   * (calendar.set_week_view). It is the one sliding segmented control (core PillTabs,
   * submit items): the current choice is the white pill that slides.
   */
  let { week, fill = false }: { week: WeekView; /** Full width (in the filter popover). */ fill?: boolean } = $props()
  const LABELS: Record<WeekView, () => string> = { work: m.calendar_work_week, full: m.calendar_full_week }
</script>

<PillTabs
  {fill}
  role="group"
  name="week"
  label={m.calendar_week_days_nav()}
  testId="calendar-full-week"
  tabTestId={(w) => `calendar-week-${w}`}
  current={week}
  tabs={WEEK_VIEWS.map((w) => ({ id: w, label: LABELS[w](), title: w === 'full' ? m.calendar_full_week_show() : undefined }))}
/>
