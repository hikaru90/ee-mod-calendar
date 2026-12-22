<script lang="ts">
  import type { MemberOption } from '../types'
  import { Button, Checkbox, Field } from 'eigen-sdk/official/ui'
  import { m } from '../m'

  /**
   * The colleagues to compare availability with (free/busy only), as a plain GET form: the picks travel in the
   * address (`?with=`). Inside the toolbar's Availability button (availability-picker) and, where the toolbar has no
   * room, inside the one Filter button (calendar-filter).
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
