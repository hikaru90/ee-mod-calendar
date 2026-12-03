<script lang="ts">
  import type { actions, load } from './+page.server'
  import { shownErrorOf } from '$lib/errors/agent-report'
  import type { PageProps } from '$lib/module-kit/types'
  import { m } from '$lib/paraglide/messages.js'
  import { docTitle } from '$lib/shell/title'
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
