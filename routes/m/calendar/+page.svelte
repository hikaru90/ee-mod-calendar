<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- view/date links add a query string to resolve() */
  import type { EventDraft } from '../../../form'
  import type { OccurrenceDto, Visibility } from '../../../types'
  import type { actions, load } from './+page.server'
  import ChevronLeft from '@lucide/svelte/icons/chevron-left'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import Settings from '@lucide/svelte/icons/settings'
  import { onMount } from 'svelte'
  import { enhance, goto, resolve, page, ErrorNotice, PageFrame, PageHeader, Button, ButtonGroup, PillTabs, Heading, Badge, shownErrorOf, docTitle } from 'eigen-sdk/official/ui'
  import type { PageProps as ModulePageProps } from 'eigen-sdk/official/ui/types'
  import { m } from '../../../m'
  import { editDraft, newDraft, proposalDraft } from '../../../form'
  import AvailabilityPanel from '../../../ui/availability-panel.svelte'
  import AvailabilityPicker from '../../../ui/availability-picker.svelte'
  import CalendarFilter from '../../../ui/calendar-filter.svelte'
  import CalendarSettings from '../../../ui/calendar-settings.svelte'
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
  import WeekViewToggle from '../../../ui/week-view-toggle.svelte'

  /**
   * /m/calendar: your calendar by day, week or month; the event dialog;
   * colleagues' availability; appointments found in your mail (K7) to accept,
   * edit or dismiss (?proposal=<id> opens one in the dialog).
   * Owner 2026-12-19 ("clean, like Google Calendar"): one toolbar (today and paging left; availability,
   * the week's days and the view right — behind one Filter button where there is no room, owner 2026-12-22), the
   * calendar full width, the settings behind the gear (calendar-settings: view, new events, booking pages, company,
   * connected calendars). Beside the calendar only
   * the availability of the colleagues picked, while someone is picked.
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

  let settingsOpen = $state(false)
  let settingsSection = $state<'view' | 'events' | 'booking' | 'company' | 'connected'>('view')
  function openSettings() {
    settingsSection = 'view'
    settingsOpen = true
  }

  // Edit from the mail (a link with ?proposal=): the dialog opens once the page shows.
  // Back from connecting Google / Microsoft (?connected=): the settings show where it landed.
  onMount(() => {
    if (data.editProposal) editProposal(data.editProposal)
    if (data.sync.connected) {
      settingsSection = 'connected'
      settingsOpen = true
    }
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
      (form.action === 'save' || form.action === 'delete')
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
  const keep = () =>
    async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
      update({ reset: false })
  /** Work week | full week: only where the week view leaves days out. */
  const weekChoice = $derived(data.view === 'week' && data.workDays.length < 7 ? data.week : null)
  /** The calendar's address for the view and day shown, nobody picked for availability. */
  const withoutAvailability = $derived(`${base}?view=${data.view}&date=${data.date}`)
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
    {#snippet actions()}
      <Button onclick={() => oncreate(data.date, null)} data-testid="calendar-new">{m.calendar_new_event()}</Button>
      <!-- Last, so the gear is the title row's top right corner (owner 2026-12-22). Booking pages live inside it. -->
      <Button
        variant="outline"
        size="icon"
        aria-label={m.calendar_settings_title()}
        title={m.calendar_settings_title()}
        onclick={openSettings}
        data-testid="calendar-settings-open"><Settings aria-hidden="true" /></Button
      >
    {/snippet}
  </PageHeader>

  <!-- One toolbar. Phones: the dates on their own line, then today, paging and the one Filter button; from @lg one
       line; from @4xl there is room for the filter's controls side by side instead of the button. -->
  <div class="flex flex-wrap items-center gap-2 @4xl:mt-5" data-testid="calendar-toolbar">
    <Button href={href(data.view, data.today)} variant="outline">{m.calendar_page_today()}</Button>
    <ButtonGroup.Root>
      <Button
        href={href(data.view, shiftDate(data.view, data.date, -1))}
        variant="outline"
        size="icon"
        aria-label={previousLabel[data.view]()}><ChevronLeft aria-hidden="true" /></Button
      >
      <Button
        href={href(data.view, shiftDate(data.view, data.date, 1))}
        variant="outline"
        size="icon"
        aria-label={nextLabel[data.view]()}><ChevronRight aria-hidden="true" /></Button
      >
    </ButtonGroup.Root>
    <Heading level={2} class="order-first basis-full @lg:order-none @lg:basis-auto" data-testid="calendar-heading">
      <span class="truncate">{data.heading}</span>
      {#if data.view !== 'month'}
        <!-- Wish e0a8b4c8: the ISO week always shows in the day and week views ("KW 49" / "Week 49"). -->
        <Badge variant="muted" class="shrink-0 tabular-nums" data-testid="calendar-week-number"
          >{m.calendar_week_label({ week: isoWeek(data.days[0]) })}</Badge
        >
      {/if}
    </Heading>
    <div class="ml-auto flex items-center @4xl:hidden">
      <CalendarFilter
        view={data.view}
        hrefOf={(v) => href(v, data.date)}
        week={weekChoice}
        members={data.members}
        selected={data.availability.selected}
        hidden={{ view: data.view, date: data.date }}
      />
    </div>
    <div class="ml-auto hidden items-center gap-2 @4xl:flex">
      <AvailabilityPicker
        members={data.members}
        selected={data.availability.selected}
        hidden={{ view: data.view, date: data.date }}
      />
      {#if weekChoice}
        <!-- Wishes 50af80bb / 7f900620: the weekend one obvious click away, beside the view switch. -->
        <form method="POST" action="?/weekView" use:enhance={keep}>
          <WeekViewToggle week={weekChoice} />
        </form>
      {/if}
      <!-- The one sliding segmented control (core PillTabs): the current view is the white pill that slides. -->
      <PillTabs
        resolved
        label={m.calendar_page_view_nav()}
        current={data.view}
        tabTestId={(v) => `calendar-view-${v}`}
        tabs={VIEWS.map((v) => ({ id: v, label: VIEW_LABELS[v](), href: href(v, data.date) }))}
      />
    </div>
  </div>
  {#if weekViewError}<ErrorNotice {...weekViewError} class="mt-2" />{/if}

  {#if data.proposals.length > 0}
    <section
      class="mt-5 grid gap-2"
      aria-labelledby="calendar-proposals-heading"
      data-testid="calendar-proposals"
    >
      <Heading level={3} as="h2" id="calendar-proposals-heading">{m.calendar_page_from_mail()}</Heading>
      <div class="grid gap-2 @lg:grid-cols-2">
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

  <div class="mt-4 grid gap-6 {data.availability.people.length > 0 ? '@3xl:grid-cols-[minmax(0,1fr)_18rem]' : ''}">
    <div class="min-w-0">
      {#if data.leftOut.count > 0}
        <form method="POST" action="?/weekView" class="mb-2 flex justify-end" use:enhance>
          <Button
            type="submit"
            name="week"
            value="full"
            variant="link"
            class="h-auto px-0 text-muted-foreground underline hover:text-foreground"
            title={m.calendar_full_week_show()}
            data-testid="calendar-left-out">{leftOutText}</Button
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

    {#if data.availability.people.length > 0}
      <aside class="grid content-start" data-testid="calendar-side-panel">
        <AvailabilityPanel
          people={data.availability.people}
          days={data.availability.days}
          timeZone={data.timeZone}
          clearHref={withoutAvailability}
        />
      </aside>
    {/if}
  </div>
</PageFrame>

<CalendarSettings
  bind:open={settingsOpen}
  bind:section={settingsSection}
  showColleagues={data.showColleagues}
  weekNumbers={data.weekNumbers}
  defaultVisibility={data.defaultVisibility as Visibility}
  reminderMinutes={data.reminderMinutes}
  canSetWorkDays={data.canSetWorkDays}
  workDays={data.workDays}
  sync={{ connections: data.sync.connections, providers: data.sync.providers, connected: data.sync.connected }}
  errors={{
    showColleagues: showColleaguesError,
    weekNumbers: weekNumbersError,
    preferences: prefsError,
    reminder: reminderError,
    workDays: workDaysError,
    sync: syncError,
  }}
/>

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
