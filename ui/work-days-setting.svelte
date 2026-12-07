<script lang="ts">
  import { enhance } from '$app/forms'
  import ErrorNotice from '$lib/components/error-notice.svelte'
  import { Button } from '$lib/components/ui/button'
  import type { ShownError } from '$lib/errors/agent-report'
  import { m } from '$lib/paraglide/messages.js'
  import { WEEKDAYS, type Weekday } from '../recurrence'
  import { WEEKDAY_MIN, WEEKDAY_NAMES } from './layout'

  /**
   * The company's work days, for its owner and admins: what everyone's week
   * shows until they switch to the full week. Saved with ?/workDays
   * (calendar.set_work_days).
   */
  let { days, error = null }: { days: readonly Weekday[]; error?: ShownError | null } = $props()
</script>

<form
  method="POST"
  action="?/workDays"
  class="grid gap-2"
  use:enhance={() =>
    async ({ update }) =>
      update({ reset: false })}
  data-testid="calendar-work-days"
>
  <fieldset class="grid gap-2">
    <legend class="mb-2 text-sm font-semibold">{m.calendar_work_days_label()}</legend>
    <div class="flex flex-wrap gap-x-3 gap-y-2">
      {#each WEEKDAYS as day, i (day)}
        <label class="inline-flex items-center gap-1 text-[13px]">
          <input type="checkbox" name="day" value={day} checked={days.includes(day)} aria-label={WEEKDAY_NAMES[i]()} />
          <span aria-hidden="true">{WEEKDAY_MIN[i]()}</span>
        </label>
      {/each}
    </div>
  </fieldset>
  <div><Button type="submit" variant="outline" size="sm">{m.calendar_save()}</Button></div>
  <p class="text-xs text-muted-foreground">{m.calendar_work_days_hint()}</p>
  {#if error}<ErrorNotice {...error} class="text-xs" />{/if}
</form>
