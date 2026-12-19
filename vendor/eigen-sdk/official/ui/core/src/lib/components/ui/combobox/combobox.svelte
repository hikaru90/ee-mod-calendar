<script lang="ts" module>
  /** One choice: what is posted, what is shown, and an optional quiet note on the right. */
  export type ComboboxItem = { value: string; label: string; hint?: string }
</script>

<script lang="ts">
  import { Combobox as ComboboxPrimitive } from 'bits-ui'
  import Check from '@lucide/svelte/icons/check'
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import { cn } from '../../../utils.js'
  import { fuzzyFilter } from '../../../search/fuzzy'

  /**
   * One choice out of a long list, found by typing (owner 2026-12-19: the time zone drop-down
   * "fills the whole screen; it has to be a combo box"). The field looks like every other field
   * (Input's height, border and radius) and shows the current choice; typing filters the list
   * (words in any order, accents ignored), ↑/↓ and Enter pick, Escape closes. The list opens under
   * the field at most 16rem high and scrolls. With `name` the choice is posted as a hidden input.
   * Above dialogs (z-[70]: a Dialog sits at z-[60]).
   */
  let {
    items,
    value = $bindable(''),
    name,
    id,
    placeholder,
    emptyText,
    label,
    class: className,
    testid,
    onchange,
  }: {
    items: readonly ComboboxItem[]
    value?: string
    /** The form field the choice is posted as. */
    name?: string
    id?: string
    placeholder?: string
    /** Shown when nothing matches what was typed. */
    emptyText: string
    /** The field's accessible name when no <Label for={id}> names it. */
    label?: string
    class?: string
    testid?: string
    onchange?: (value: string) => void
  } = $props()

  /** What was typed since the list opened ('' = show every choice). */
  let search = $state('')
  const shown = $derived(fuzzyFilter(search, items, (item) => [item.label, item.value, item.hint]))
  /** A long list renders its first matches; typing narrows it. */
  const LIMIT = 150
  const current = $derived(items.find((item) => item.value === value)?.label ?? '')
</script>

<ComboboxPrimitive.Root
  type="single"
  bind:value
  {name}
  items={items.map((item) => ({ value: item.value, label: item.label }))}
  onValueChange={(next) => onchange?.(next)}
  onOpenChange={(open) => {
    if (!open) search = ''
  }}
>
  <div class={cn('relative w-full', className)} data-slot="combobox" data-testid={testid}>
    <ComboboxPrimitive.Input
      {id}
      defaultValue={current}
      {placeholder}
      aria-label={label}
      autocomplete="off"
      class="dark:bg-input/10 border-input focus-visible:border-ring focus-visible:ring-ring h-8 w-full min-w-0 truncate rounded-md border bg-transparent py-1 pr-8 pl-3 text-base outline-hidden transition-colors placeholder:text-muted-foreground focus-visible:ring-1 md:text-sm"
      oninput={(e) => (search = e.currentTarget.value)}
      onfocus={(e) => e.currentTarget.select()}
    />
    <ComboboxPrimitive.Trigger
      class="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-muted-foreground hover:text-foreground"
      tabindex={-1}
    >
      <ChevronDown class="size-4" aria-hidden="true" />
    </ComboboxPrimitive.Trigger>
  </div>
  <ComboboxPrimitive.Portal>
    <ComboboxPrimitive.Content
      sideOffset={4}
      class="data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 ring-foreground/10 z-[70] max-h-64 w-(--bits-combobox-anchor-width) min-w-48 overflow-y-auto rounded-md bg-popover p-1 text-popover-foreground shadow-md ring-1 outline-hidden"
      data-testid={testid ? `${testid}-list` : undefined}
    >
      {#each shown.slice(0, LIMIT) as item (item.value)}
        <ComboboxPrimitive.Item
          value={item.value}
          label={item.label}
          class="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-highlighted:bg-muted"
        >
          {#snippet children({ selected })}
            <span class="min-w-0 flex-1 truncate">{item.label}</span>
            {#if item.hint}<span class="shrink-0 text-xs text-muted-foreground">{item.hint}</span>{/if}
            <Check class={cn('size-4 shrink-0', selected ? 'opacity-100' : 'opacity-0')} aria-hidden="true" />
          {/snippet}
        </ComboboxPrimitive.Item>
      {:else}
        <p class="px-2 py-1.5 text-sm text-muted-foreground">{emptyText}</p>
      {/each}
    </ComboboxPrimitive.Content>
  </ComboboxPrimitive.Portal>
</ComboboxPrimitive.Root>
