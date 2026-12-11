<script lang="ts">
  import type { ProposalDto } from '../../types'
  import { resolve } from 'eigen-sdk/official/ui'
  import ProposalCard from '../../ui/proposal-card.svelte'

  /**
   * The appointment found in the mail open in Email › Inbox (plan/calendar.md K7): Accept,
   * Edit in Calendar (its dialog, ?proposal=<id>) or Dismiss; an accepted one links its day.
   */
  let { data }: { data: { proposal: ProposalDto | null } } = $props()

  const calendarBase = resolve('/m/calendar')
  const links = $derived(
    data.proposal
      ? {
          edit: `${calendarBase}?date=${data.proposal.localStart.slice(0, 10)}&proposal=${data.proposal.id}`,
          day: `${calendarBase}?date=${data.proposal.localStart.slice(0, 10)}`,
        }
      : null,
  )
</script>

{#if data.proposal && links}
  <div class="border-b border-border p-3">
    <ProposalCard proposal={data.proposal} editHref={links.edit} calendarHref={links.day} />
  </div>
{/if}
