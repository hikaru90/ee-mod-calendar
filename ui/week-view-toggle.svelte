<script lang="ts">
  import type { WeekView } from '../types'
  import { m } from '$lib/paraglide/messages.js'
  /**
   * The week view's "Full week" switch: the company's work days, or all seven
   * days. It sits in the page's form: a click posts the other one
   * (`week=work|full`), remembered for the person (calendar.set_week_view).
   */
  let { week }: { week: WeekView } = $props()
  const on = $derived(week === 'full')
</script>

<button
  type="submit"
  role="switch"
  aria-checked={on}
  aria-label={m.calendar_full_week_show()}
  name="week"
  value={on ? 'work' : 'full'}
  class="inline-flex h-8 items-center gap-2 rounded-md border border-border px-2.5 text-[13px] text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
  data-testid="calendar-full-week"
>
  <span
    class="relative inline-block h-4 w-7 shrink-0 rounded-full border border-border transition-colors {on
      ? 'bg-primary'
      : 'bg-muted'}"
    aria-hidden="true"
  >
    <span
      class="absolute top-0.5 size-3 rounded-full bg-background shadow-sm transition-[left] {on
        ? 'left-3.5'
        : 'left-0.5'}"
    ></span>
  </span>
  <span>{m.calendar_full_week()}</span>
</button>
