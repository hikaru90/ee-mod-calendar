<script lang="ts">
  import type { MemberOption } from '../types'
  import Users from '@lucide/svelte/icons/users'
  import { Badge, Button, Popover } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import AvailabilityForm from './availability-form.svelte'

  /**
   * Who to compare availability with (free/busy only), from the toolbar: a button that opens the
   * colleagues to tick. The picks travel in the address (`?with=`), so the choice is a plain GET
   * form; the result shows beside the calendar (availability-panel) only while someone is picked.
   */
  let {
    members,
    selected,
    hidden,
  }: {
    members: readonly MemberOption[]
    selected: readonly string[]
    /** The address' other parameters (view, date), kept on submit. */
    hidden: Readonly<Record<string, string>>
  } = $props()
</script>

<Popover.Root>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button {...props} variant="outline" data-testid="calendar-availability-open">
        <Users aria-hidden="true" />
        {m.calendar_availability_button()}
        {#if selected.length > 0}<Badge variant="secondary" class="tabular-nums">{selected.length}</Badge>{/if}
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content align="end" class="w-80 gap-3 p-3" data-testid="availability">
    <AvailabilityForm {members} {selected} {hidden} />
  </Popover.Content>
</Popover.Root>
