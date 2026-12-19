<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { enhance, ErrorNotice, Field, ToggleGroup } from 'eigen-sdk/official/ui'
  import type { ShownError } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { WEEKDAYS, type Weekday } from '../recurrence'
  import { WEEKDAY_MIN, WEEKDAY_NAMES } from './layout'

  /**
   * The company's work days, for its owner and admins: what everyone's week shows until they switch
   * to the full week. Settings › Company (shadcn Field + Toggle Group); each day saves at once with
   * ?/workDays (calendar.set_work_days).
   */
  let { days, error = null }: { days: readonly Weekday[]; error?: ShownError | null } = $props()

  let value = $state<string[]>(untrack(() => [...days]))
  let form = $state<HTMLFormElement | null>(null)
  async function save() {
    await tick()
    form?.requestSubmit()
  }
</script>

<form
  bind:this={form}
  method="POST"
  action="?/workDays"
  class="py-3"
  use:enhance={() =>
    async ({ update }) =>
      update({ reset: false })}
  data-testid="calendar-work-days"
>
  <Field.Field>
    <Field.Label>{m.calendar_work_days_label()}</Field.Label>
    <ToggleGroup.Root type="multiple" variant="outline" bind:value onValueChange={save} class="w-fit">
      {#each WEEKDAYS as day, i (day)}
        <ToggleGroup.Item value={day} aria-label={WEEKDAY_NAMES[i]()} class="min-w-10">{WEEKDAY_MIN[i]()}</ToggleGroup.Item>
      {/each}
    </ToggleGroup.Root>
    <Field.Description>{m.calendar_work_days_hint()}</Field.Description>
  </Field.Field>
  {#each WEEKDAYS.filter((d) => value.includes(d)) as day (day)}<input type="hidden" name="day" value={day} />{/each}
  {#if error}<ErrorNotice {...error} class="mt-2 text-xs" />{/if}
</form>
