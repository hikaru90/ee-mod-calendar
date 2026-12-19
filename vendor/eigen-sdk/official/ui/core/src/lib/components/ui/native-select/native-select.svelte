<script lang="ts">
  import type { HTMLSelectAttributes } from 'svelte/elements'
  import { cn, type WithElementRef } from '../../../utils.js'

  /**
   * The browser's own drop-down, dressed like every other field (owner 2026-12-19: "every input field
   * has a different height"): the Input's height, border, radius and text, and the one chevron every
   * native select gets (layout.css). For a short list of fixed choices; a long list to search
   * (time zones, countries) is a Combobox.
   */
  let {
    ref = $bindable(null),
    value = $bindable(),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLSelectAttributes, HTMLSelectElement> = $props()
</script>

<select
  bind:this={ref}
  bind:value
  data-slot="native-select"
  class={cn(
    'dark:bg-input/10 border-input focus-visible:border-ring focus-visible:ring-ring aria-invalid:border-destructive disabled:bg-input/50 h-8 w-full min-w-0 rounded-md border bg-transparent pl-3 text-base outline-hidden transition-colors focus-visible:ring-1 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
    className,
  )}
  {...restProps}
>
  {@render children?.()}
</select>
