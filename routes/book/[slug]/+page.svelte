<script lang="ts">
  import type { actions, load } from './+page.server'
  import { shownErrorOf, docTitle } from 'eigen-sdk/official/ui'
  import type { PageProps } from 'eigen-sdk/official/ui/types'
  import { m } from '../../../m'
  import PublicBooking from '../../../ui/public-booking.svelte'

  /** A member's public booking page (Contribute 70ec4809). */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()
  const shown = $derived(shownErrorOf(form))
  const booked = $derived(form && 'booked' in form ? form.booked : null)
</script>

<svelte:head>
  <title>{docTitle(data.view ? data.view.title : m.calendar_public_doc_title())}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<PublicBooking view={data.view} limited={data.limited} {booked} {shown} />
