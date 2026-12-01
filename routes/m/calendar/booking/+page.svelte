<script lang="ts">
  import type { actions, load } from './+page.server'
  import { resolve } from '$app/paths'
  import PageFrame from '$lib/components/page/page-frame.svelte'
  import PageHeader from '$lib/components/page/page-header.svelte'
  import { Button } from '$lib/components/ui/button'
  import { shownErrorOf } from '$lib/errors/agent-report'
  import type { PageProps } from '$lib/module-kit/types'
  import { docTitle } from '$lib/shell/title'
  import BookingPages from '../../../../ui/booking-pages.svelte'

  /** /m/calendar/booking: the person's booking pages (Contribute 70ec4809). */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()
  const error = $derived(shownErrorOf(form))
</script>

<svelte:head><title>{docTitle('Booking pages', 'Calendar')}</title></svelte:head>

<PageFrame testid="calendar-booking-area">
  <PageHeader title="Booking pages" part="calendar">
    {#snippet actions()}
      <Button variant="outline" href={resolve('/m/calendar')}>Back to calendar</Button>
    {/snippet}
  </PageHeader>
  <div class="mt-5">
    <BookingPages pages={data.pages} bookings={data.bookings} origin={data.origin} timeZone={data.timeZone} {error} />
  </div>
</PageFrame>
