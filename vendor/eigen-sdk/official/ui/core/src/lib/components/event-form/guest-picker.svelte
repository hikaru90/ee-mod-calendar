<script lang="ts" module>
  // In a .ts file so a plain TypeScript import (the SDK's UI kit) reaches it; re-exported for Svelte importers.
  import { isEmail as isEmailAddress, type EmailGuest as Guest, type GuestSuggestion } from './email-guest'
  export type EmailGuest = Guest
  export const isEmail = isEmailAddress
  /** A colleague who can be invited. */
  export type PickablePerson = { id: string; name: string; email?: string | null; image?: string | null }
  export type { GuestSuggestion } from './email-guest'
</script>

<script lang="ts">
  import Mail from '@lucide/svelte/icons/mail'
  import UserPlus from '@lucide/svelte/icons/user-plus'
  import X from '@lucide/svelte/icons/x'
  import { Label } from '../ui/label'
  import UserAvatar from '../user-avatar.svelte'
  import { m } from '../../paraglide/messages.js'
  import { fuzzyFilter } from '../ui/combobox/fuzzy'

  /**
   * "Who" of the shared event form (Calls' New call, the Calendar's New event). One field (owner
   * 2026-12-19: "why are guests and colleagues two separate things? I want a combo box"): type a
   * name or an address and pick from what is found — colleagues (`people`), then the contacts and
   * people you mailed with (`suggest`, when given) — or invite a new address as typed. Picks are
   * chips: colleagues with their picture, guests outside with a mail mark (a malformed address is a
   * red chip). Enter, comma or semicolon also turn a typed address into a chip; Backspace in an empty
   * field removes the last chip. `fieldNames` renders the picks as hidden inputs for a natively posted
   * form (the calendar's ?/save).
   */
  let {
    people,
    emails = $bindable([]),
    memberIds = $bindable([]),
    idPrefix,
    hint,
    label,
    suggest,
    fieldNames,
  }: {
    people: readonly PickablePerson[]
    emails?: EmailGuest[]
    memberIds?: string[]
    /** Element ids and test ids start with it (`new-call`, `event`). */
    idPrefix: string
    /** Under the field: what guests outside get. */
    hint?: string
    /** The field's label (default "Guests"). */
    label?: string
    /** Contacts and people mailed with, for what was typed (e.g. email.recipient_suggest through the page). */
    suggest?: (query: string) => Promise<GuestSuggestion[]>
    fieldNames?: { member: string; email: string; emailName: string }
  } = $props()

  type Option =
    | { kind: 'member'; person: PickablePerson }
    | { kind: 'contact'; s: GuestSuggestion }
    | { kind: 'new'; email: string }

  let draft = $state('')
  let open = $state(false)
  let active = $state(0)
  let found = $state<GuestSuggestion[]>([])
  let input = $state<HTMLInputElement | null>(null)
  let timer: ReturnType<typeof setTimeout> | null = null
  let asked = 0
  const DEBOUNCE_MS = 150
  /** At most this many colleagues and this many contacts in the list. */
  const SHOWN = 6

  const listId = $derived(`${idPrefix}-guests-list`)
  const picked = $derived(memberIds.map((id) => people.find((p) => p.id === id)).filter((p): p is PickablePerson => !!p))
  const typed = $derived(draft.trim().toLowerCase())

  const colleagues = $derived(
    fuzzyFilter(
      draft,
      people.filter((p) => !memberIds.includes(p.id)),
      (p) => [p.name, p.email],
    ).slice(0, SHOWN),
  )
  const contacts = $derived.by(() => {
    const taken = new Set([
      ...emails.map((g) => g.email.toLowerCase()),
      ...people.map((p) => p.email?.toLowerCase()).filter(Boolean),
    ])
    return found.filter((s) => s.source !== 'member' && !taken.has(s.address.toLowerCase())).slice(0, SHOWN)
  })
  /** A whole address typed that is nobody listed: invite it as typed. */
  const fresh = $derived(
    isEmail(typed) &&
      !emails.some((g) => g.email === typed) &&
      !contacts.some((s) => s.address.toLowerCase() === typed) &&
      !people.some((p) => p.email?.toLowerCase() === typed)
      ? typed
      : null,
  )
  const options = $derived<Option[]>([
    ...colleagues.map((person) => ({ kind: 'member' as const, person })),
    ...contacts.map((s) => ({ kind: 'contact' as const, s })),
    ...(fresh ? [{ kind: 'new' as const, email: fresh }] : []),
  ])
  const SOURCE: Record<GuestSuggestion['source'], () => string> = {
    member: m.email_inbox_recipient_member,
    contact: m.email_inbox_recipient_contact,
    history: m.email_inbox_recipient_history,
  }

  /** Move what was typed into the list: addresses separated by commas, semicolons or spaces. */
  export function commit() {
    const parts = draft
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
    if (parts.length === 0) return
    addEmails(parts.map((email) => ({ email, name: null })))
    draft = ''
    found = []
  }

  function addEmails(next: EmailGuest[]) {
    const known = new Set(emails.map((g) => g.email))
    emails = [...emails, ...next.filter((g) => !known.has(g.email))]
  }

  function choose(option: Option) {
    if (option.kind === 'member') memberIds = [...memberIds, option.person.id]
    else if (option.kind === 'contact') addEmails([{ email: option.s.address.toLowerCase(), name: option.s.name }])
    else addEmails([{ email: option.email, name: null }])
    draft = ''
    found = []
    active = 0
    input?.focus()
  }

  function ask(query: string) {
    if (timer) clearTimeout(timer)
    const ticket = ++asked
    if (!suggest || query.trim().length < 2) {
      found = []
      return
    }
    timer = setTimeout(async () => {
      try {
        const answer = await suggest(query.trim())
        if (ticket === asked) found = answer
      } catch (err) {
        // The colleagues still show; the contacts' search failing is reported, not hidden.
        console.error('guest picker: contacts search failed', err)
        if (ticket === asked) found = []
      }
    }, DEBOUNCE_MS)
  }

  function oninput() {
    open = true
    active = 0
    ask(draft)
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      open = true
      if (options.length > 0) active = (active + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const option = open ? options[active] : undefined
      if (option) choose(option)
      else commit()
    } else if (e.key === ',' || e.key === ';') {
      e.preventDefault()
      commit()
    } else if (e.key === 'Escape' && open) {
      // Close the list, not the dialog around it.
      e.preventDefault()
      e.stopPropagation()
      open = false
    } else if (e.key === 'Backspace' && draft === '') {
      if (emails.length > 0) emails = emails.slice(0, -1)
      else if (memberIds.length > 0) memberIds = memberIds.slice(0, -1)
    }
  }

  function onfocusout(e: FocusEvent) {
    const next = e.relatedTarget as Node | null
    if (!next || !(e.currentTarget as HTMLElement).contains(next)) open = false
  }

  const removeEmail = (email: string) => (emails = emails.filter((g) => g.email !== email))
  const removeMember = (id: string) => (memberIds = memberIds.filter((x) => x !== id))
  const chip = 'inline-flex h-6 max-w-full items-center gap-1 rounded-full pr-1.5 text-xs'
</script>

<div class="flex flex-col gap-1.5" data-testid="{idPrefix}-who">
  <Label for="{idPrefix}-guests">{label ?? m.event_people_label()}</Label>
  <div class="relative" {onfocusout}>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -- a click on the field's padding focuses its input; the input has the keys -->
    <div
      class="flex min-h-8 cursor-text flex-wrap items-center gap-1 rounded-md border border-input px-1 py-[3px] transition-colors focus-within:border-ring focus-within:ring-1 focus-within:ring-ring dark:bg-input/10"
      onclick={() => input?.focus()}
    >
      {#each picked as p (p.id)}
        <span class="{chip} bg-foreground/[0.06] pl-0.5" data-testid="{idPrefix}-person-chip" data-member={p.id}>
          <UserAvatar name={p.name} image={p.image ?? null} size="xs" />
          <span class="truncate">{p.name}</span>
          <button
            type="button"
            class="rounded-full opacity-60 hover:opacity-100"
            aria-label={m.calls_form_remove({ email: p.name })}
            onclick={() => removeMember(p.id)}><X class="size-3" /></button
          >
        </span>
      {/each}
      {#each emails as g (g.email)}
        <span
          class={[chip, 'pl-2', isEmail(g.email) ? 'bg-foreground/[0.06]' : 'bg-destructive/10 text-destructive']}
          data-testid="{idPrefix}-guest"
          data-email={g.email}
          data-valid={isEmail(g.email) ? 'true' : 'false'}
          title={g.name ? g.email : undefined}
        >
          <Mail class="size-3 shrink-0 opacity-60" aria-hidden="true" />
          <span class="truncate">{g.name ?? g.email}</span>
          <button
            type="button"
            class="rounded-full opacity-60 hover:opacity-100"
            aria-label={m.calls_form_remove({ email: g.email })}
            onclick={() => removeEmail(g.email)}><X class="size-3" /></button
          >
          {#if fieldNames}
            <input type="hidden" name={fieldNames.email} value={g.email} />
            <input type="hidden" name={fieldNames.emailName} value={g.name ?? ''} />
          {/if}
        </span>
      {/each}
      <input
        bind:this={input}
        id="{idPrefix}-guests"
        type="text"
        role="combobox"
        aria-expanded={open && options.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        autocomplete="off"
        class="h-6 min-w-40 flex-1 bg-transparent px-1.5 text-base outline-none placeholder:text-muted-foreground md:text-sm"
        placeholder={picked.length + emails.length === 0 ? m.event_people_placeholder() : ''}
        bind:value={draft}
        {oninput}
        onfocus={() => (open = true)}
        onkeydown={onKey}
        data-testid="{idPrefix}-guests-input"
      />
    </div>
    {#if open && (options.length > 0 || typed !== '')}
      <ul
        id={listId}
        role="listbox"
        class="absolute inset-x-0 top-full z-[70] mt-1 max-h-72 overflow-y-auto rounded-md bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10"
        data-testid="{idPrefix}-guests-list"
      >
        {#each options as option, i (option.kind === 'member' ? `m:${option.person.id}` : option.kind === 'contact' ? `c:${option.s.address}` : `n:${option.email}`)}
          {#if i === 0 && option.kind === 'member'}
            <li role="presentation" class="px-2 pt-1 pb-0.5 text-[11px] font-medium text-muted-foreground">{m.event_people_colleagues()}</li>
          {:else if option.kind === 'contact' && (i === 0 || options[i - 1].kind === 'member')}
            <li role="presentation" class="px-2 pt-1.5 pb-0.5 text-[11px] font-medium text-muted-foreground">{m.event_people_contacts()}</li>
          {/if}
          <li
            id="{listId}-{i}"
            role="option"
            aria-selected={i === active}
            class="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm {i === active ? 'bg-muted' : ''}"
            onmousedown={(e) => e.preventDefault()}
            onclick={() => choose(option)}
            onmousemove={() => (active = i)}
            data-testid="{idPrefix}-guests-option"
            data-kind={option.kind}
          >
            {#if option.kind === 'member'}
              <UserAvatar name={option.person.name} image={option.person.image ?? null} size="sm" />
              <span class="min-w-0 flex-1 truncate">{option.person.name}</span>
            {:else if option.kind === 'contact'}
              <span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06]"><Mail class="size-3.5" aria-hidden="true" /></span>
              <span class="min-w-0 flex-1 truncate">
                {option.s.name ?? option.s.address}
                {#if option.s.name}<span class="text-muted-foreground"> · {option.s.address}</span>{/if}
              </span>
              <span class="shrink-0 text-xs text-muted-foreground">{SOURCE[option.s.source]()}</span>
            {:else}
              <span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06]"><UserPlus class="size-3.5" aria-hidden="true" /></span>
              <span class="min-w-0 flex-1 truncate">{m.event_people_invite({ email: option.email })}</span>
            {/if}
          </li>
        {/each}
        {#if options.length === 0}
          <li role="presentation" class="px-2 py-1.5 text-sm text-muted-foreground">{m.event_people_none()}</li>
        {/if}
      </ul>
    {/if}
  </div>
  {#if hint}<p class="text-xs text-muted-foreground">{hint}</p>{/if}
</div>

{#if fieldNames}
  {#each memberIds as id (id)}<input type="hidden" name={fieldNames.member} value={id} />{/each}
{/if}
