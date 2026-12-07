<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- mailHref and calendarHref come from the page, built on resolve() */
  import type { ProposalDto } from '../types'
  import type { SubmitFunction } from '@sveltejs/kit'
  import CalendarPlus from '@lucide/svelte/icons/calendar-plus'
  import { enhance } from '$app/forms'
  import ErrorNotice from '$lib/components/error-notice.svelte'
  import { Button } from '$lib/components/ui/button'
  import { shownErrorOf, type ShownError } from '$lib/errors/agent-report'
  import { m } from '$lib/paraglide/messages.js'
  import { longDay } from './layout'

  /**
   * An appointment found agreed in a mail (plan/calendar.md §7, K7), on the
   * mail in the reader and in Calendar. Nothing is on the calendar or sent
   * until Accept: Accept adds the event and sends the invitation to the people
   * outside the company; Edit opens the event dialog prefilled (its Save
   * accepts); Dismiss closes it. Posts `?/acceptProposal` and
   * `?/dismissProposal` to the page it is on. A real invitation (its organizer
   * is set) is accepted without sending anything.
   */
  let {
    proposal,
    heading,
    onedit,
    editHref,
    mailHref,
    calendarHref,
  }: {
    proposal: ProposalDto
    heading?: string
    /** Edit in place (Calendar opens its dialog) … */
    onedit?: () => void
    /** … or on Calendar (from the mail). */
    editHref?: string
    /** The mail it was found in (shown in Calendar). */
    mailHref?: string
    /** Where an accepted one is (its day in Calendar). */
    calendarHref?: string
  } = $props()

  let busy = $state(false)
  let error = $state<ShownError | null>(null)

  const when = $derived(
    proposal.allDay
      ? proposal.localStart === proposal.localEnd
        ? longDay(proposal.localStart)
        : `${longDay(proposal.localStart)} – ${longDay(proposal.localEnd)}`
      : proposal.localStart.slice(0, 10) === proposal.localEnd.slice(0, 10)
      ? `${longDay(proposal.localStart.slice(0, 10))}, ${proposal.localStart.slice(11)} – ${proposal.localEnd.slice(11)}`
      : `${longDay(proposal.localStart.slice(0, 10))}, ${proposal.localStart.slice(11)} – ${longDay(proposal.localEnd.slice(0, 10))}, ${proposal.localEnd.slice(11)}`,
  )
  /** A real invitation (text/calendar): someone else organises it, so Accept sends nothing. */
  const invitation = $derived(proposal.organizer)
  const guests = $derived(proposal.attendees.map((g) => g.name ?? g.email))
  const headingId = $derived(`proposal-${proposal.id}`)

  const decide: SubmitFunction = () => {
    busy = true
    error = null
    return async ({ result, update }) => {
      busy = false
      if (result.type === 'failure') {
        error = shownErrorOf(result.data) ?? {
          error: String((result.data as { error?: unknown } | undefined)?.error),
          agent: null,
        }
        return
      }
      if (result.type === 'error') {
        error = {
          error: m.calendar_proposal_failed(),
          agent: null,
        }
        return
      }
      await update()
    }
  }
</script>

{#if proposal.state !== 'dismissed'}
  <section
    class="grid gap-2 rounded-lg border border-border bg-card px-3 py-3 text-sm"
    aria-labelledby={headingId}
    data-testid="calendar-proposal"
  >
    <h3 id={headingId} class="flex items-center gap-2 font-medium">
      <CalendarPlus class="size-4 shrink-0" aria-hidden="true" />
      {invitation ? m.calendar_invite_heading() : (heading ?? m.calendar_proposal_heading())}
    </h3>
    <dl class="grid gap-1">
      <div>
        <dt class="sr-only">{m.calendar_label_title()}</dt>
        <dd class="font-medium">{proposal.title}</dd>
      </div>
      <div>
        <dt class="sr-only">{m.calendar_label_when()}</dt>
        <dd>{when} <span class="text-muted-foreground">({proposal.timeZone})</span></dd>
      </div>
      {#if proposal.location}<div class="flex gap-1">
          <dt class="text-muted-foreground">{m.calendar_proposal_where()}</dt>
          <dd class="min-w-0 break-words">{proposal.location}</dd>
        </div>{/if}
      {#if proposal.call}<div class="flex gap-1">
          <dt class="text-muted-foreground">{m.calendar_proposal_call()}</dt>
          <dd class="min-w-0 break-all">{proposal.call}</dd>
        </div>{/if}
      <div class="flex gap-1">
        <dt class="text-muted-foreground">{invitation ? m.calendar_invite_organizer() : m.calendar_proposal_with()}</dt>
        <dd class="min-w-0 break-words">{invitation ? (invitation.name ?? invitation.email) : guests.join(', ')}</dd>
      </div>
      {#if mailHref}
        <div class="flex gap-1">
          <dt class="text-muted-foreground">{m.calendar_proposal_from_mail()}</dt>
          <dd class="min-w-0 truncate">
            <a class="underline underline-offset-4" href={mailHref}
              >{proposal.mail.subject || m.calendar_proposal_no_subject()}</a
            >
          </dd>
        </div>
      {/if}
    </dl>

    {#if proposal.state === 'accepted'}
      <p class="text-[13px]" role="status" data-testid="calendar-proposal-accepted">
        {invitation ? m.calendar_invite_accepted() : m.calendar_proposal_accepted({ guests: guests.join(', ') })}
        {#if calendarHref}<a class="underline underline-offset-4" href={calendarHref}
            >{m.calendar_proposal_open()}</a
          >{/if}
      </p>
    {:else}
      <p class="text-[13px] text-muted-foreground">
        {invitation
          ? proposal.replacesEventId
            ? m.calendar_invite_pending_moved()
            : m.calendar_invite_pending()
          : m.calendar_proposal_pending({ guests: guests.join(', ') })}
      </p>
      {#if error}<ErrorNotice
          {...error}
          attempted="Accepting or dismissing an appointment found in a mail"
          class="text-[13px]"
          testid="calendar-proposal-error"
        />{/if}
      <div class="flex flex-wrap items-center gap-2">
        <form method="POST" action="?/acceptProposal" use:enhance={decide}>
          <input type="hidden" name="proposalId" value={proposal.id} />
          <Button type="submit" size="sm" disabled={busy}>{m.calendar_accept()}</Button>
        </form>
        {#if onedit}
          <Button type="button" size="sm" variant="outline" disabled={busy} onclick={onedit}
            >{m.calendar_edit()}</Button
          >
        {:else if editHref}
          <Button href={editHref} size="sm" variant="outline">{m.calendar_edit()}</Button>
        {/if}
        <form method="POST" action="?/dismissProposal" use:enhance={decide}>
          <input type="hidden" name="proposalId" value={proposal.id} />
          <Button type="submit" size="sm" variant="ghost" disabled={busy}>{m.calendar_dismiss()}</Button>
        </form>
      </div>
    {/if}
  </section>
{/if}
