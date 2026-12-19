<script lang="ts">
  import type { ReminderMinutes } from '../types'
  import { enhance, ErrorNotice, NativeSelect } from 'eigen-sdk/official/ui'
  import type { ShownError } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { REMINDER_CHOICES } from '../types'

  /**
   * The person's reminder setting (plan/calendar.md K3): a push to their phone this many minutes
   * before each of their events, or none. A row in Settings › New events; a pick saves at once with
   * ?/reminder (calendar.set_reminder).
   */
  let {
    minutes,
    error = null,
  }: {
    /** null = no reminders. */
    minutes: ReminderMinutes | null
    error?: ShownError | null
  } = $props()

  const label = (n: number) =>
    n === 0 ? m.calendar_reminder_at_start() : m.calendar_reminder_before({ minutes: n })
</script>

<form
  method="POST"
  action="?/reminder"
  class="grid gap-1 py-3"
  use:enhance={() =>
    async ({ update }) =>
      update({ reset: false })}
  data-testid="calendar-reminder"
>
  <div class="flex items-center justify-between gap-4">
    <label for="calendar-reminder-minutes" class="text-sm font-medium">{m.calendar_reminder_label()}</label>
    <NativeSelect
      id="calendar-reminder-minutes"
      name="reminderMinutes"
      class="w-44"
      value={minutes === null ? 'off' : String(minutes)}
      onchange={(e) => e.currentTarget.form?.requestSubmit()}
    >
      {#each REMINDER_CHOICES as n (n)}<option value={String(n)}>{label(n)}</option>{/each}
      <option value="off">{m.calendar_reminder_off()}</option>
    </NativeSelect>
  </div>
  <p class="text-xs text-muted-foreground">{m.calendar_reminder_hint()}</p>
  {#if error}<ErrorNotice {...error} class="text-xs" />{/if}
</form>
