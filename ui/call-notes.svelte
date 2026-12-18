<script lang="ts">
  import type { CallNotes } from '../event-calls'
  import { Button, deserialize, ErrorNotice } from 'eigen-sdk/official/ui'
  import type { AgentReport } from 'eigen-sdk/official/ui'
  import { uiLocale } from 'eigen-sdk/official/ui/locale'
  import { m } from '../m'

  /**
   * A past event's call, right in the event (wish: "call summaries and transcripts in the
   * calendar"): "Summary and transcript" reads calendar.call_notes through the page's ?/callNotes
   * action — the call's shared recap, and its transcript with the chat (folded, it can be long).
   * Calls decides who reads what; a part this person may not read says so.
   */
  let { eventId, timeZone }: { eventId: string; timeZone: string } = $props()

  let notes = $state<CallNotes | null>(null)
  let loading = $state(false)
  let failure = $state<{ error: string; agent: AgentReport | null } | null>(null)

  async function show() {
    loading = true
    try {
      const body = new FormData()
      body.set('eventId', eventId)
      const response = await fetch('?/callNotes', {
        method: 'POST',
        body,
        headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
      })
      const result = deserialize(await response.text()) as { type: string; data?: Record<string, unknown> }
      if (result.type === 'success' && result.data?.notes) {
        failure = null
        notes = result.data.notes as CallNotes
      } else {
        failure = {
          error: typeof result.data?.error === 'string' ? result.data.error : m.calendar_call_notes_failed(),
          agent: (result.data?.agent as AgentReport | undefined) ?? null,
        }
      }
    } catch (err) {
      failure = { error: err instanceof Error ? err.message : String(err), agent: null }
    } finally {
      loading = false
    }
  }

  const clock = $derived(new Intl.DateTimeFormat(uiLocale(), { hour: '2-digit', minute: '2-digit', timeZone }))
</script>

<div class="grid gap-2" data-testid="event-call-notes">
  {#if notes === null}
    <div>
      <Button type="button" size="sm" variant="outline" disabled={loading} onclick={show} data-testid="event-call-notes-show"
        >{loading ? m.calendar_call_notes_loading() : m.calendar_call_notes_show()}</Button
      >
    </div>
  {:else}
    <section class="grid gap-1" aria-label={m.calendar_call_notes_summary()}>
      <h3 class="text-sm font-medium">{m.calendar_call_notes_summary()}</h3>
      {#if !notes.recap.readable}
        <p class="text-sm text-muted-foreground">{m.calendar_call_notes_summary_hidden()}</p>
      {:else if notes.recap.text === null}
        <p class="text-sm text-muted-foreground">{m.calendar_call_notes_no_summary()}</p>
      {:else}
        <p class="text-sm whitespace-pre-wrap" data-testid="event-call-recap">{notes.recap.text}</p>
      {/if}
    </section>
    {#if !notes.transcript.readable}
      <p class="text-sm text-muted-foreground">{m.calendar_call_notes_transcript_hidden()}</p>
    {:else if notes.transcript.lines.length === 0}
      <p class="text-sm text-muted-foreground">{m.calendar_call_notes_transcript_empty()}</p>
    {:else}
      <details class="rounded-md border border-border" data-testid="event-call-transcript">
        <summary class="cursor-pointer px-2 py-1.5 text-sm font-medium">{m.calendar_call_notes_transcript({ count: notes.transcript.lines.length })}</summary>
        <ol class="grid max-h-72 gap-1.5 overflow-y-auto border-t border-border px-2 py-2 text-sm">
          {#each notes.transcript.lines as line, i (i)}
            <li>
              <span class="text-xs text-muted-foreground tabular-nums">{clock.format(new Date(line.at))}</span>
              <span class="font-medium">{line.speakerName}</span>{#if line.kind === 'chat'}<span class="text-xs text-muted-foreground"> · {m.calendar_call_notes_chat()}</span>{/if}:
              {#if line.text}<span class="whitespace-pre-wrap">{line.text}</span>{/if}
              {#if line.image}<span class="text-muted-foreground">{m.calendar_call_notes_image()}</span>{/if}
            </li>
          {/each}
        </ol>
      </details>
    {/if}
  {/if}
  {#if failure}<ErrorNotice error={failure.error} agent={failure.agent} attempted="Reading the summary of an event’s call" />{/if}
</div>
