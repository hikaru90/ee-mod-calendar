import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { calendarAction, calendarLoad, personActor } from '../../http'
import { acceptProposal, dismissProposal, proposalForMail } from '../../proposals'

/**
 * The `calendar.mail-proposal` embed (plan/calendar.md K7, plan/phase-module-releases.md §11): the
 * appointment Calendar found in the mail open in Email › Inbox, on that mail (Accept / Edit in
 * Calendar / Dismiss), only to the person whose mail it is. The inbox places it on an opened mail
 * of a personal mailbox; its load reads which mail from the inbox's own address (`?m=<mail id>`).
 * Embeds render only while Calendar is switched on (the embed host), so a switched-off Calendar
 * shows nothing and refuses these actions.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function deps() {
  const { proposalDeps } = await import('../../mail-live')
  return proposalDeps()
}

export const load: PageServerLoad = async ({ locals, url, request }) => {
  const actor = personActor(locals.user)
  const messageId = url.searchParams.get('m')
  if (messageId === null || !UUID.test(messageId)) return { proposal: null }
  return calendarLoad({ request, locals }, 'Showing an appointment found in a mail, in the inbox', async () => ({
    proposal: await proposalForMail(await deps(), actor, messageId.toLowerCase()),
  }))
}

/** Accept / Dismiss on the mail: the calendar's rules. */
const proposalAction =
  (name: 'acceptProposal' | 'dismissProposal'): Actions[string] =>
  async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 
      name,
      name === 'acceptProposal'
        ? 'Accepting an appointment found in a mail, from the inbox'
        : 'Dismissing an appointment found in a mail, from the inbox',
      async () => {
        // A missing or malformed id is "No such proposal." (the proposals' own rule).
        const raw = form.get('proposalId')
        const proposalId = typeof raw === 'string' ? raw.trim() : ''
        const d = await deps()
        if (name === 'acceptProposal')
          return {
            action: name,
            ok: true,
            invited: (await acceptProposal(d, actor, proposalId)).invited,
          }
        await dismissProposal(d, actor, proposalId)
        return { action: name, ok: true }
      },
    )
  }

export const actions: Actions = {
  acceptProposal: proposalAction('acceptProposal'),
  dismissProposal: proposalAction('dismissProposal'),
}
