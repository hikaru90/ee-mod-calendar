<script lang="ts">
  /**
   * One on/off setting as a row (owner 2026-12-19: the calendar's settings live in one place, a row
   * each): what it is and what it does on the left, the switch on the right. The switch is a submit
   * button inside the setting's form: a click posts the opposite of what is shown (`name=on|off`).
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
    /** The form field the click posts. */
    name: string
    label: string
    hint?: string
    /** The switch's accessible name (default: the label). */
    ariaLabel?: string
    testid?: string
  } = $props()
</script>

<div class="flex items-center justify-between gap-4 py-3">
  <div class="min-w-0">
    <p class="text-sm font-medium">{label}</p>
    {#if hint}<p class="text-xs text-muted-foreground">{hint}</p>{/if}
  </div>
  <button
    type="submit"
    role="switch"
    aria-checked={on}
    aria-label={ariaLabel ?? label}
    {name}
    value={on ? 'off' : 'on'}
    class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none {on
      ? 'bg-primary'
      : 'bg-input'}"
    data-testid={testid}
  >
    <span
      class="absolute top-0.5 size-4 rounded-full bg-background shadow-sm transition-[left] {on ? 'left-[1.125rem]' : 'left-0.5'}"
      aria-hidden="true"
    ></span>
  </button>
</div>
