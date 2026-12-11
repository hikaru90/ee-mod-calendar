<script lang="ts">
  import type { actions, load } from './+page.server'
  import { resolve, PageFrame, PageHeader, Button, shownErrorOf, docTitle } from 'eigen-sdk/official/ui'
  import type { PageProps } from 'eigen-sdk/official/ui/types'
  import { m } from '../../../../m'
  import BookingPages from '../../../../ui/booking-pages.svelte'

  /** /m/calendar/booking: the person's booking pages (Contribute 70ec4809). */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()
  const error = $derived(shownErrorOf(form))
</script>

<svelte:head><title>{docTitle(m.calendar_booking_pages(), m.calendar_title())}</title></svelte:head>

<PageFrame testid="calendar-booking-area">
  <PageHeader title={m.calendar_booking_pages()} part="calendar">
    {#snippet actions()}
      <Button variant="outline" href={resolve('/m/calendar')}>{m.calendar_booking_back()}</Button>
    {/snippet}
  </PageHeader>
  <div class="mt-5">
    <BookingPages pages={data.pages} bookings={data.bookings} origin={data.origin} timeZone={data.timeZone} {error} />
  </div>
</PageFrame>
