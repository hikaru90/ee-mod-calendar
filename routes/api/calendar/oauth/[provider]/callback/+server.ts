import { error, redirect } from '@sveltejs/kit'
import type { RequestHandler } from 'eigen-sdk/official/ui/types'
import { oauthKeptOf } from 'eigen-sdk/official'
import { calendarContext } from '../../../../../../context'

/**
 * The OAuth callback URL of calendar sync (plan/calendar.md K5/K6), kept because it is the redirect
 * URI registered at Google / Microsoft: it hands the answer to the host OAuth service's generic flow
 * (plan/phase-seo-modules.md S5), which stores the grant, makes the member's connection (Calendar's
 * onConnected) and sends them back to /m/calendar. A refusal is shown, never swallowed.
 */
export const GET: RequestHandler = async ({ params, url, locals }) => {
  const providerError = url.searchParams.get('error')
  if (providerError) {
    const desc = url.searchParams.get('error_description')
    error(400, `The calendar provider did not allow access (${providerError}${desc ? `: ${desc.slice(0, 200)}` : ''}). Start Connect again in Calendar.`)
  }
  redirect(303, await oauthKeptOf(calendarContext()).callbackLocation({ provider: params.provider, url, signedInAs: locals.user?.id ?? null }))
}
