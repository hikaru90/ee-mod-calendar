<script lang="ts">
  import type { ReminderMinutes } from '../types'
  import { tick, untrack } from 'svelte'
  import { enhance, ErrorNotice, Field, Select } from 'eigen-sdk/official/ui'
  import type { ShownError } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { REMINDER_CHOICES } from '../types'

  /**
   * The person's reminder setting (plan/calendar.md K3): a push to their phone this many minutes
   * before each of their events, or none. A row in Settings › New events (shadcn Field + Select); a
   * pick saves at once with ?/reminder (calendar.set_reminder).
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
  const CHOICES = $derived([
    ...REMINDER_CHOICES.map((n) => ({ value: String(n), label: label(n) })),
    { value: 'off', label: m.calendar_reminder_off() },
  ])
  let value = $state(untrack(() => (minutes === null ? 'off' : String(minutes))))
  let form = $state<HTMLFormElement | null>(null)
  async function save() {
    await tick()
    form?.requestSubmit()
  }
</script>

<form
  bind:this={form}
  method="POST"
  action="?/reminder"
  class="py-3"
  use:enhance={() =>
    async ({ update }) =>
      update({ reset: false })}
  data-testid="calendar-reminder"
>
  <Field.Field orientation="horizontal">
    <Field.Content>
      <Field.Label for="calendar-reminder-minutes">{m.calendar_reminder_label()}</Field.Label>
      <Field.Description>{m.calendar_reminder_hint()}</Field.Description>
    </Field.Content>
    <Select.Root type="single" name="reminderMinutes" bind:value onValueChange={save}>
      <Select.Trigger id="calendar-reminder-minutes" class="w-44">{CHOICES.find((c) => c.value === value)?.label}</Select.Trigger>
      <Select.Content class="z-[70]">
        {#each CHOICES as c (c.value)}<Select.Item value={c.value} label={c.label} />{/each}
      </Select.Content>
    </Select.Root>
  </Field.Field>
  {#if error}<ErrorNotice {...error} class="mt-2 text-xs" />{/if}
</form>
