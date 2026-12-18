import { error, redirect } from '@sveltejs/kit'
import type { RequestHandler } from 'eigen-sdk/official/ui/types'
import { oauthKeptOf, readerLocale } from 'eigen-sdk/official'
import { calendarErrorMessages } from '../../../../../../error-messages'
import { calendarContext } from '../../../../../../context'

/**
 * The OAuth callback URL of calendar sync (plan/calendar.md K5/K6), kept because it is the redirect
 * URI registered at Google / Microsoft: it hands the answer to the host OAuth service's generic flow
 * (plan/phase-seo-modules.md S5), which stores the grant, makes the member's connection (Calendar's
 * onConnected) and sends them back to /m/calendar. A refusal is shown, never swallowed.
 */
export const GET: RequestHandler = async ({ params, url, locals, request }) => {
  const providerError = url.searchParams.get('error')
  if (providerError) {
    const desc = url.searchParams.get('error_description')
    error(
      400,
      calendarErrorMessages.t('calendar_err_provider_denied', await readerLocale({ request, locals }), {
        reason: `${providerError}${desc ? `: ${desc.slice(0, 200)}` : ''}`,
      }),
    )
  }
  redirect(303, await oauthKeptOf(calendarContext()).callbackLocation({ provider: params.provider, url, signedInAs: locals.user?.id ?? null }))
}
