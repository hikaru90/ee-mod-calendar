<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- view/date links add a query string to resolve() */
  import type { EventDraft } from '../../../form'
  import type { OccurrenceDto, Visibility } from '../../../types'
  import type { actions, load } from './+page.server'
  import PanelRightClose from '@lucide/svelte/icons/panel-right-close'
  import PanelRightOpen from '@lucide/svelte/icons/panel-right-open'
  import { onMount } from 'svelte'
  import { enhance } from '$app/forms'
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import ErrorNotice from '$lib/components/error-notice.svelte'
  import PageFrame from '$lib/components/page/page-frame.svelte'
  import PageHeader from '$lib/components/page/page-header.svelte'
  import { Button } from '$lib/components/ui/button'
  import { shownErrorOf } from '$lib/errors/agent-report'
  import type { PageProps as ModulePageProps } from '$lib/module-kit/types'
  import { m } from '$lib/paraglide/messages.js'
  import { docTitle } from '$lib/shell/title'
  import { editDraft, newDraft, proposalDraft } from '../../../form'
  import { VISIBILITIES, VISIBILITY_COPY } from '../../../types'
  import AvailabilityPanel from '../../../ui/availability-panel.svelte'
  import CalendarViews from '../../../ui/calendar-views.svelte'
  import EventDialog from '../../../ui/event-dialog.svelte'
  import {
    isoWeek,
    shiftDate,
    VIEW_LABELS,
    VIEWS,
    type View,
  } from '../../../ui/layout'
  import ProposalCard from '../../../ui/proposal-card.svelte'
  import ReminderSetting from '../../../ui/reminder-setting.svelte'
  import { parseSidePanelHidden, sidePanelKey, sidePanelValue } from '../../../ui/side-panel'
  import SyncSettings from '../../../ui/sync-settings.svelte'
  import WeekNumbersToggle from '../../../ui/week-numbers-toggle.svelte'
  import WeekViewToggle from '../../../ui/week-view-toggle.svelte'
  import ShowColleaguesToggle from '../../../ui/show-colleagues-toggle.svelte'
  import WorkDaysSetting from '../../../ui/work-days-setting.svelte'

  /**
   * /m/calendar: your calendar by day, week or month; the event dialog;
   * colleagues' availability; appointments found in your mail (K7) to accept,
   * edit or dismiss (?proposal=<id> opens one in the dialog).
   */
  type PageProps = ModulePageProps<typeof load, typeof actions>
  let { data, form }: PageProps = $props()

  const base = resolve('/m/calendar')
  /** The signed-in person (the core layout's data, as page.data gives it to a module page). */
  const me = $derived(page.data.user as { id: string } | null | undefined)

  /** The address for a view and day, keeping the people picked for availability. */
  function href(view: View, date: string): string {
    const q = [
      `view=${view}`,
      `date=${date}`,
      ...data.availability.selected.map((id) => `with=${encodeURIComponent(id)}`),
    ]
    return `${base}?${q.join('&')}`
  }

  let draft = $state<EventDraft | null>(null)
  let dialogOpen = $state(false)
  /** Bumped per opening, so the dialog starts fresh from its draft. */
  let opened = $state(0)

  /** The form result when the dialog opened: an older failure is not this dialog's. */
  let formAtOpen = $state<PageProps['form']>(null)

  function show(next: EventDraft) {
    draft = next
    formAtOpen = form
    opened += 1
    dialogOpen = true
  }
  /** A colleague's event (read-only, view company/busy) has nothing to open. */
  const onopen = (o: OccurrenceDto) => {
    if (o.view === 'full') show(editDraft(o))
  }
  const inbox = resolve('/m/email/inbox')
  /** The mail in Email › Inbox (its ?box= and ?m=, as the inbox reads them). */
  const mailHrefOf = (mail: { mailboxId: string; messageId: string }): string =>
    `${inbox}?${new URLSearchParams({ box: mail.mailboxId, m: mail.messageId })}`
  function editProposal(id: string) {
    const p = data.proposals.find((x) => x.id === id)
    if (p) show(proposalDraft(p, data.defaultVisibility as Visibility))
  }

  /** Wish 81f565fd: the right-hand panel hidden for a calendar-only view (this browser, per person). */
  let sidePanelHidden = $state(false)
  function toggleSidePanel() {
    sidePanelHidden = !sidePanelHidden
    if (me) localStorage.setItem(sidePanelKey(me.id), sidePanelValue(sidePanelHidden))
  }

  // Edit from the mail (a link with ?proposal=): the dialog opens once the page shows.
  onMount(() => {
    if (me) sidePanelHidden = parseSidePanelHidden(localStorage.getItem(sidePanelKey(me.id)))
    if (data.editProposal) editProposal(data.editProposal)
  })
  const oncreate = (day: string, time: string | null) =>
    show(
      newDraft({
        day,
        time,
        timeZone: data.timeZone,
        visibility: data.defaultVisibility as Visibility,
      }),
    )

  const dialogError = $derived(
    dialogOpen &&
      form !== formAtOpen &&
      form &&
      'action' in form &&
      (form.action === 'save' ||
        form.action === 'delete' ||
        form.action === 'addCall' ||
        form.action === 'removeCall')
      ? shownErrorOf(form)
      : null,
  )
  const prefsError = $derived(
    form && 'action' in form && form.action === 'preferences' ? shownErrorOf(form) : null,
  )
  const reminderError = $derived(
    form && 'action' in form && form.action === 'reminder' ? shownErrorOf(form) : null,
  )
  const syncError = $derived(
    form && 'action' in form && form.action === 'sync' ? shownErrorOf(form) : null,
  )
  const weekNumbersError = $derived(
    form && 'action' in form && form.action === 'weekNumbers' ? shownErrorOf(form) : null,
  )
  const showColleaguesError = $derived(
    form && 'action' in form && form.action === 'showColleagues' ? shownErrorOf(form) : null,
  )
  const weekViewError = $derived(
    form && 'action' in form && form.action === 'weekView' ? shownErrorOf(form) : null,
  )
  const workDaysError = $derived(
    form && 'action' in form && form.action === 'workDays' ? shownErrorOf(form) : null,
  )
  const leftOutText = $derived.by(() => {
    const { count, weekend } = data.leftOut
    if (weekend) return count === 1 ? m.calendar_weekend_events_one() : m.calendar_weekend_events({ count })
    return count === 1 ? m.calendar_left_out_events_one() : m.calendar_left_out_events({ count })
  })
  const selectClass = 'border-input bg-background h-8 rounded-md border px-2 text-xs'
  const previousLabel: Record<View, () => string> = {
    day: m.calendar_page_previous_day,
    week: m.calendar_page_previous_week,
    month: m.calendar_page_previous_month,
  }
  const nextLabel: Record<View, () => string> = {
    day: m.calendar_page_next_day,
    week: m.calendar_page_next_week,
    month: m.calendar_page_next_month,
  }
</script>

<svelte:head><title>{docTitle(m.calendar_title())}</title></svelte:head>

<PageFrame testid="calendar-area">
  <PageHeader title={m.calendar_title()} part="calendar">
    {#snippet info()}
      <p>
        {m.calendar_page_info()}
      </p>
    {/snippet}
    {#snippet actions()}
      <Button variant="outline" href={resolve('/m/calendar/booking')} data-testid="calendar-booking-pages">{m.calendar_booking_pages()}</Button>
      <Button onclick={() => oncreate(data.date, null)} data-testid="calendar-new">{m.calendar_new_event()}</Button
      >
    {/snippet}
  </PageHeader>

  <div class="mt-5 flex flex-wrap items-center justify-between gap-3">
    <div class="flex items-center gap-1">
      <Button
        href={href(data.view, shiftDate(data.view, data.date, -1))}
        variant="outline"
        size="sm"
        aria-label={previousLabel[data.view]()}>‹</Button
      >
      <Button href={href(data.view, data.today)} variant="outline" size="sm">{m.calendar_page_today()}</Button>
      <Button
        href={href(data.view, shiftDate(data.view, data.date, 1))}
        variant="outline"
        size="sm"
        aria-label={nextLabel[data.view]()}>›</Button
      >
      <h2 class="ml-2 text-sm font-semibold" data-testid="calendar-heading">
        {data.heading}
        {#if data.view !== 'month'}
          <!-- Wish e0a8b4c8: the ISO week always shows in the day and week views ("KW 49" / "Week 49"). -->
          <span
            class="ml-1.5 rounded border border-border px-1.5 py-0.5 text-[13px] font-normal text-muted-foreground tabular-nums"
            data-testid="calendar-week-number">{m.calendar_week_label({ week: isoWeek(data.days[0]) })}</span
          >
        {/if}
      </h2>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <form
        method="POST"
        action="?/showColleagues"
        use:enhance={() =>
          async ({ update }) =>
            update({ reset: false })}
      >
        <ShowColleaguesToggle on={data.showColleagues} />
      </form>
      <form
        method="POST"
        action="?/weekNumbers"
        use:enhance={() =>
          async ({ update }) =>
            update({ reset: false })}
      >
        <WeekNumbersToggle on={data.weekNumbers} />
      </form>
      <Button
        variant="outline"
        size="sm"
        aria-pressed={sidePanelHidden}
        aria-label={sidePanelHidden ? m.calendar_side_panel_show() : m.calendar_side_panel_hide()}
        title={sidePanelHidden ? m.calendar_side_panel_show() : m.calendar_side_panel_hide()}
        onclick={toggleSidePanel}
        data-testid="calendar-side-panel-toggle"
        >{#if sidePanelHidden}<PanelRightOpen class="size-4" aria-hidden="true" />{:else}<PanelRightClose
            class="size-4"
            aria-hidden="true"
          />{/if}</Button
      >
      <nav class="flex rounded-md border border-border p-0.5" aria-label={m.calendar_page_view_nav()}>
        {#each VIEWS as v (v)}
          <a
            href={href(v, data.date)}
            aria-current={data.view === v ? 'page' : undefined}
            class="rounded px-3 py-1 text-xs {data.view === v
              ? 'bg-muted font-medium text-foreground'
              : 'text-muted-foreground hover:text-foreground'}"
            data-testid="calendar-view-{v}">{VIEW_LABELS[v]()}</a
          >
        {/each}
      </nav>
      {#if data.view === 'week' && data.workDays.length < 7}
        <!-- Wishes 50af80bb / 7f900620: the weekend one obvious click away, beside the view switch. -->
        <form
          method="POST"
          action="?/weekView"
          use:enhance={() =>
            async ({ update }) =>
              update({ reset: false })}
        >
          <WeekViewToggle week={data.week} />
        </form>
      {/if}
    </div>
  </div>
  {#if showColleaguesError}<ErrorNotice {...showColleaguesError} class="mt-2 text-[13px]" />{/if}
  {#if weekViewError}<ErrorNotice {...weekViewError} class="mt-2 text-[13px]" />{/if}
  {#if weekNumbersError}<ErrorNotice {...weekNumbersError} class="mt-2 text-[13px]" />{/if}

  {#if data.proposals.length > 0}
    <section
      class="mt-5 grid gap-2"
      aria-labelledby="calendar-proposals-heading"
      data-testid="calendar-proposals"
    >
      <h2 id="calendar-proposals-heading" class="text-sm font-semibold">{m.calendar_page_from_mail()}</h2>
      <div class="grid gap-2 md:grid-cols-2">
        {#each data.proposals as p (p.id)}
          <ProposalCard
            proposal={p}
            heading={m.calendar_page_proposal_heading()}
            onedit={() => editProposal(p.id)}
            mailHref={mailHrefOf(p.mail)}
          />
        {/each}
      </div>
    </section>
  {/if}

  <div class="mt-4 grid gap-6 {sidePanelHidden ? '' : 'lg:grid-cols-[minmax(0,1fr)_18rem]'}">
    <div class="min-w-0">
      {#if data.leftOut.count > 0}
        <form method="POST" action="?/weekView" class="mb-2 flex justify-end" use:enhance>
          <button
            type="submit"
            name="week"
            value="full"
            class="rounded px-1 text-[13px] text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            title={m.calendar_full_week_show()}
            data-testid="calendar-left-out">{leftOutText}</button
          >
        </form>
      {/if}
      {#key `${data.view}:${data.date}:${data.days.join()}`}
        <CalendarViews
          view={data.view}
          days={data.days}
          month={data.date.slice(0, 7)}
          today={data.today}
          timeZone={data.timeZone}
          occurrences={data.occurrences}
          dayHref={(day) => href('day', day)}
          {onopen}
          {oncreate}
          onshift={(direction) => goto(href(data.view, shiftDate(data.view, data.date, direction)))}
          weekNumbers={data.weekNumbers}
          columnsKey={me ? `ee.calendar.week-columns.${me.id}` : undefined}
        />
      {/key}
      <p class="mt-2 text-xs text-muted-foreground">
        {m.calendar_page_times_in({ zone: data.timeZone.replaceAll('_', ' ') })}
      </p>
    </div>

    <aside class="grid content-start gap-6" hidden={sidePanelHidden} data-testid="calendar-side-panel">
      <AvailabilityPanel
        members={data.members}
        selected={data.availability.selected}
        people={data.availability.people}
        days={data.availability.days}
        timeZone={data.timeZone}
        hidden={{ view: data.view, date: data.date }}
      />

      <form
        method="POST"
        action="?/preferences"
        class="grid gap-2"
        use:enhance={() =>
          async ({ update }) =>
            update({ reset: false })}
        data-testid="calendar-preferences"
      >
        <label for="calendar-default-visibility" class="text-sm font-semibold"
          >{m.calendar_page_default_visibility()}</label
        >
        <div class="flex flex-wrap items-center gap-2">
          <select
            id="calendar-default-visibility"
            name="defaultVisibility"
            class={selectClass}
            value={data.defaultVisibility}
          >
            {#each VISIBILITIES as v (v)}<option value={v}>{VISIBILITY_COPY[v].label()}</option
              >{/each}
          </select>
          <Button type="submit" variant="outline" size="sm">{m.calendar_save()}</Button>
        </div>
        <p class="text-xs text-muted-foreground">
          {VISIBILITY_COPY[data.defaultVisibility as Visibility].colleagues()}
        </p>
        {#if prefsError}<ErrorNotice {...prefsError} class="text-xs" />{/if}
      </form>

      <ReminderSetting minutes={data.reminderMinutes} error={reminderError} />

      {#if data.canSetWorkDays}<WorkDaysSetting days={data.workDays} error={workDaysError} />{/if}

      <SyncSettings
        connections={data.sync.connections}
        providers={data.sync.providers}
        connected={data.sync.connected}
        error={syncError}
      />
    </aside>
  </div>
</PageFrame>

{#if draft}
  {#key opened}
    <EventDialog
      bind:open={dialogOpen}
      {draft}
      members={data.members}
      timeZones={data.timeZones}
      error={dialogError?.error ?? null}
      agent={dialogError?.agent ?? null}
    />
  {/key}
{/if}
