<script lang="ts">
  import { tick } from 'svelte'
  import { Field, Switch } from 'eigen-sdk/official/ui'

  /**
   * One on/off setting as a row, from shadcn's Field (horizontal) and Switch: what it is and what it
   * does on the left, the switch on the right. It sits in the setting's form; flipping it posts
   * `name=on|off` at once (the form's own action and registry tool).
   */
  let {
    on,
    name,
    label,
    hint,
    ariaLabel,
    testid,
  }: {
    on: boolean
    /** The form field the change posts. */
    name: string
    label: string
    hint?: string
    /** The switch's accessible name (default: the label). */
    ariaLabel?: string
    testid?: string
  } = $props()

  let input = $state<HTMLInputElement | null>(null)
  const id = $derived(`setting-${name}`)

  async function change(next: boolean) {
    if (!input) return
    input.value = next ? 'on' : 'off'
    await tick()
    input.form?.requestSubmit()
  }
</script>

<Field.Field orientation="horizontal" class="py-3">
  <Field.Content>
    <Field.Label for={id}>{label}</Field.Label>
    {#if hint}<Field.Description>{hint}</Field.Description>{/if}
  </Field.Content>
  <Switch {id} checked={on} onCheckedChange={change} aria-label={ariaLabel ?? label} data-testid={testid} />
  <input type="hidden" bind:this={input} {name} value={on ? 'on' : 'off'} />
</Field.Field>
