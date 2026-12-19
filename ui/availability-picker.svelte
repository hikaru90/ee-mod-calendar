<script lang="ts">
  import type { MemberOption } from '../types'
  import Users from '@lucide/svelte/icons/users'
  import { Button, Checkbox, Field, Popover } from 'eigen-sdk/official/ui'
  import { m } from '../m'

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
        {#if selected.length > 0}<span class="rounded-full bg-foreground/10 px-1.5 text-[11px] tabular-nums">{selected.length}</span>{/if}
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content align="end" class="w-80 gap-3 p-3" data-testid="availability">
    <div>
      <p class="text-sm font-semibold">{m.calendar_availability_title()}</p>
      <p class="text-xs text-muted-foreground">{m.calendar_availability_hint()}</p>
    </div>
    {#if members.length === 0}
      <p class="text-xs text-muted-foreground">{m.calendar_availability_empty()}</p>
    {:else}
      <form method="GET" class="grid gap-3" data-testid="availability-form">
        {#each Object.entries(hidden) as [name, value] (name)}<input type="hidden" {name} {value} />{/each}
        <div class="grid max-h-60 gap-0.5 overflow-y-auto">
          {#each members as member (member.id)}
            <Field.Field orientation="horizontal" class="px-1.5 py-1">
              <Checkbox id="availability-{member.id}" name="with" value={member.id} checked={selected.includes(member.id)} />
              <Field.Label for="availability-{member.id}" class="font-normal">{member.name}</Field.Label>
            </Field.Field>
          {/each}
        </div>
        <Button type="submit">{m.calendar_availability_show()}</Button>
      </form>
    {/if}
  </Popover.Content>
</Popover.Root>
