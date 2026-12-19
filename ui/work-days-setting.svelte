<script lang="ts">
  import { enhance, ErrorNotice } from 'eigen-sdk/official/ui'
  import type { ShownError } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { WEEKDAYS, type Weekday } from '../recurrence'
  import { WEEKDAY_MIN, WEEKDAY_NAMES } from './layout'

  /**
   * The company's work days, for its owner and admins: what everyone's week shows until they switch
   * to the full week. A row in Settings › Company; each day is a toggle that saves at once with
   * ?/workDays (calendar.set_work_days).
   */
  let { days, error = null }: { days: readonly Weekday[]; error?: ShownError | null } = $props()
</script>

<form
  method="POST"
  action="?/workDays"
  class="grid gap-2 py-3"
  use:enhance={() =>
    async ({ update }) =>
      update({ reset: false })}
  data-testid="calendar-work-days"
>
  <fieldset class="grid gap-2">
    <legend class="mb-2 text-sm font-medium">{m.calendar_work_days_label()}</legend>
    <div class="flex flex-wrap gap-1.5">
      {#each WEEKDAYS as day, i (day)}
        <label
          class="inline-flex h-8 min-w-10 cursor-pointer items-center justify-center rounded-full border border-input px-3 text-xs transition-colors select-none has-checked:border-primary has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring"
        >
          <input
            type="checkbox"
            name="day"
            value={day}
            class="sr-only"
            checked={days.includes(day)}
            aria-label={WEEKDAY_NAMES[i]()}
            onchange={(e) => e.currentTarget.form?.requestSubmit()}
          />
          <span aria-hidden="true">{WEEKDAY_MIN[i]()}</span>
        </label>
      {/each}
    </div>
  </fieldset>
  <p class="text-xs text-muted-foreground">{m.calendar_work_days_hint()}</p>
  {#if error}<ErrorNotice {...error} class="text-xs" />{/if}
</form>
