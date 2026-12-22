<script lang="ts">
  import type { ComponentProps } from 'svelte'
  import type { ReminderMinutes, Visibility } from '../types'
  import type { Weekday } from '../recurrence'
  import type { ShownError } from 'eigen-sdk/official/ui'
  import Building2 from '@lucide/svelte/icons/building-2'
  import CalendarClock from '@lucide/svelte/icons/calendar-clock'
  import CalendarPlus from '@lucide/svelte/icons/calendar-plus'
  import LayoutGrid from '@lucide/svelte/icons/layout-grid'
  import RefreshCw from '@lucide/svelte/icons/refresh-cw'
  import X from '@lucide/svelte/icons/x'
  import { enhance, resolve, Button, ErrorNotice, Dialog, Heading } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import DefaultVisibilitySetting from './default-visibility-setting.svelte'
  import ReminderSetting from './reminder-setting.svelte'
  import ShowColleaguesToggle from './show-colleagues-toggle.svelte'
  import SyncSettings from './sync-settings.svelte'
  import WeekNumbersToggle from './week-numbers-toggle.svelte'
  import WorkDaysSetting from './work-days-setting.svelte'

  /**
   * The calendar's settings in one place (owner 2026-12-19: "fold them away into settings … grouped
   * into categories", Google Calendar's way), instead of a side panel that is always open:
   *  - View — how your calendar looks (colleagues' events, week numbers);
   *  - New events — what each new event starts with (what colleagues see, the reminder);
   *  - Booking pages — what they are and the way to them (/m/calendar/booking; owner 2026-12-22: not in the top bar);
   *  - Company — the work days (owners and admins only);
   *  - Connected calendars — Google / Microsoft sync.
   * Every change saves at once (its own form and registry tool, as before); errors show where they happened.
   */
  type Section = 'view' | 'events' | 'booking' | 'company' | 'connected'

  let {
    open = $bindable(false),
    section = $bindable<Section>('view'),
    showColleagues,
    weekNumbers,
    defaultVisibility,
    reminderMinutes,
    canSetWorkDays,
    workDays,
    sync,
    errors,
  }: {
    open?: boolean
    section?: Section
    showColleagues: boolean
    weekNumbers: boolean
    defaultVisibility: Visibility
    reminderMinutes: ReminderMinutes | null
    canSetWorkDays: boolean
    workDays: readonly Weekday[]
    sync: Omit<ComponentProps<typeof SyncSettings>, 'error'>
    errors: {
      showColleagues: ShownError | null
      weekNumbers: ShownError | null
      preferences: ShownError | null
      reminder: ShownError | null
      workDays: ShownError | null
      sync: ShownError | null
    }
  } = $props()

  const SECTIONS = $derived(
    [
      { id: 'view' as const, label: m.calendar_settings_view(), icon: LayoutGrid },
      { id: 'events' as const, label: m.calendar_settings_events(), icon: CalendarPlus },
      { id: 'booking' as const, label: m.calendar_booking_pages(), icon: CalendarClock },
      ...(canSetWorkDays ? [{ id: 'company' as const, label: m.calendar_settings_company(), icon: Building2 }] : []),
      { id: 'connected' as const, label: m.calendar_settings_connected(), icon: RefreshCw },
    ],
  )
  const current = $derived(SECTIONS.find((s) => s.id === section) ?? SECTIONS[0])
  const keep = () =>
    async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
      update({ reset: false })
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="max-h-[88dvh] w-[calc(100vw-2rem)] max-w-3xl gap-0 overflow-hidden p-0 sm:max-w-3xl"
    data-testid="calendar-settings"
  >
    <div class="grid max-h-[88dvh] sm:grid-cols-[13rem_minmax(0,1fr)]">
      <!-- On a phone the sections scroll sideways up to the close button, never under it (the pane carries the line under both). -->
      <nav
        class="mr-12 flex gap-1 overflow-x-auto p-2 sm:mr-0 sm:flex-col sm:overflow-visible sm:border-r sm:border-border sm:bg-muted/40 sm:p-3"
        aria-label={m.calendar_settings_title()}
      >
        <!-- Lines up with the nav buttons' icons (px-3.5 + 1px border) and, with the nav's p-3, sits on the
             same 24px line as the section heading in the p-6 pane. -->
        <Dialog.Title class="sr-only px-[15px] pt-3 pb-2 text-sm leading-6 font-semibold sm:not-sr-only">{m.calendar_settings_title()}</Dialog.Title>
        {#each SECTIONS as s (s.id)}
          <Button
            variant={current.id === s.id ? 'secondary' : 'ghost'}
            class="shrink-0 justify-start"
            aria-current={current.id === s.id ? 'page' : undefined}
            onclick={() => (section = s.id)}
            data-testid="calendar-settings-{s.id}"
          >
            <s.icon aria-hidden="true" />
            {s.label}
          </Button>
        {/each}
      </nav>

      <div class="min-h-80 overflow-y-auto border-t border-border p-5 sm:border-t-0 sm:p-6">
        <Heading level={2}>{current.label}</Heading>
        {#if current.id === 'view'}
          <p class="mb-2 text-xs text-muted-foreground">{m.calendar_settings_view_hint()}</p>
          <div class="divide-y divide-border">
            <form method="POST" action="?/showColleagues" use:enhance={keep}>
              <ShowColleaguesToggle on={showColleagues} />
              {#if errors.showColleagues}<ErrorNotice {...errors.showColleagues} class="mb-3 text-xs" />{/if}
            </form>
            <form method="POST" action="?/weekNumbers" use:enhance={keep}>
              <WeekNumbersToggle on={weekNumbers} />
              {#if errors.weekNumbers}<ErrorNotice {...errors.weekNumbers} class="mb-3 text-xs" />{/if}
            </form>
          </div>
        {:else if current.id === 'events'}
          <p class="mb-2 text-xs text-muted-foreground">{m.calendar_settings_events_hint()}</p>
          <div class="divide-y divide-border">
            <DefaultVisibilitySetting visibility={defaultVisibility} error={errors.preferences} />
            <ReminderSetting minutes={reminderMinutes} error={errors.reminder} />
          </div>
        {:else if current.id === 'booking'}
          <p class="mb-4 text-xs text-muted-foreground">{m.calendar_booking_intro()}</p>
          <Button variant="outline" href={resolve('/m/calendar/booking')} data-testid="calendar-booking-pages"
            >{m.calendar_booking_open()}</Button
          >
        {:else if current.id === 'company'}
          <p class="mb-2 text-xs text-muted-foreground">{m.calendar_settings_company_hint()}</p>
          <WorkDaysSetting days={workDays} error={errors.workDays} />
        {:else}
          <div class="mt-2"><SyncSettings {...sync} error={errors.sync} /></div>
        {/if}
      </div>
    </div>
    <!-- Last in the dialog: opening it focuses the first field, not the close button. -->
    <Dialog.Close
      class="absolute top-2 right-2 z-10 sm:top-3 sm:right-3 flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
      aria-label={m.calendar_close()}><X class="size-4" aria-hidden="true" /></Dialog.Close
    >
  </Dialog.Content>
</Dialog.Root>
