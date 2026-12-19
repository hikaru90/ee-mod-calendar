<script lang="ts">
  import type { Visibility } from '../types'
  import { enhance, ErrorNotice, NativeSelect } from 'eigen-sdk/official/ui'
  import type { ShownError } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { VISIBILITIES, VISIBILITY_COPY } from '../types'

  /**
   * What colleagues see of a new event by default (busy unless the person chose otherwise). A row in
   * Settings › New events; a pick saves at once with ?/preferences (calendar.set_default_visibility).
   */
  let { visibility, error = null }: { visibility: Visibility; error?: ShownError | null } = $props()
</script>

<form
  method="POST"
  action="?/preferences"
  class="grid gap-1 py-3"
  use:enhance={() =>
    async ({ update }) =>
      update({ reset: false })}
  data-testid="calendar-preferences"
>
  <div class="flex items-center justify-between gap-4">
    <label for="calendar-default-visibility" class="text-sm font-medium">{m.calendar_dialog_visibility()}</label>
    <NativeSelect
      id="calendar-default-visibility"
      name="defaultVisibility"
      class="w-44"
      value={visibility}
      onchange={(e) => e.currentTarget.form?.requestSubmit()}
    >
      {#each VISIBILITIES as v (v)}<option value={v}>{VISIBILITY_COPY[v].label()}</option>{/each}
    </NativeSelect>
  </div>
  <p class="text-xs text-muted-foreground">{VISIBILITY_COPY[visibility].colleagues()}</p>
  {#if error}<ErrorNotice {...error} class="text-xs" />{/if}
</form>
