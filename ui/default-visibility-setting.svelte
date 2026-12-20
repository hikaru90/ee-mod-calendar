<script lang="ts">
  import type { Visibility } from '../types'
  import { tick, untrack } from 'svelte'
  import { enhance, ErrorNotice, Field, Select } from 'eigen-sdk/official/ui'
  import type { ShownError } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { VISIBILITIES, VISIBILITY_COPY } from '../types'

  /**
   * What colleagues see of a new event by default (busy unless the person chose otherwise). A row in
   * Settings › New events (shadcn Field + Select); a pick saves at once with ?/preferences
   * (calendar.set_default_visibility).
   */
  let { visibility, error = null }: { visibility: Visibility; error?: ShownError | null } = $props()

  let value = $state<string>(untrack(() => visibility))
  let form = $state<HTMLFormElement | null>(null)
  async function save() {
    await tick()
    form?.requestSubmit()
  }
</script>

<form
  bind:this={form}
  method="POST"
  action="?/preferences"
  class="py-3"
  use:enhance={() =>
    async ({ update }) =>
      update({ reset: false })}
  data-testid="calendar-preferences"
>
  <Field.Field orientation="horizontal">
    <Field.Content>
      <Field.Label for="calendar-default-visibility">{m.calendar_dialog_visibility()}</Field.Label>
      <Field.Description>{VISIBILITY_COPY[value as Visibility].colleagues()}</Field.Description>
    </Field.Content>
    <Select.Root type="single" name="defaultVisibility" bind:value onValueChange={save}>
      <Select.Trigger id="calendar-default-visibility" class="w-44">{VISIBILITY_COPY[value as Visibility].label()}</Select.Trigger>
      <Select.Content class="z-[70]">
        {#each VISIBILITIES as v (v)}<Select.Item value={v} label={VISIBILITY_COPY[v].label()} />{/each}
      </Select.Content>
    </Select.Root>
  </Field.Field>
  {#if error}<ErrorNotice {...error} class="mt-2 text-xs" />{/if}
</form>
