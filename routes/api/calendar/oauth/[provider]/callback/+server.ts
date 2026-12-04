import { error, redirect } from '@sveltejs/kit'
import type { RequestHandler } from '$lib/module-kit/types'
import { CalendarError, ERROR_STATUS } from '../../../../../../errors'

/**
 * The OAuth callback of calendar sync (plan/calendar.md K5/K6): Google / Microsoft send the person
 * back here with ?code&state (or ?error). The state names who started the connect (calendar.connect_start);
 * the code becomes their sealed tokens; then back to /m/calendar. A refusal is shown, never swallowed.
 */
export const GET: RequestHandler = async ({ params, url, locals }) => {
  const providerError = url.searchParams.get('error')
  if (providerError) {
    const desc = url.searchParams.get('error_description')
    error(400, `The calendar provider did not allow access (${providerError}${desc ? `: ${desc.slice(0, 200)}` : ''}). Start Connect again in Calendar.`)
  }
  const { syncDeps } = await import('../../../../../../sync/live')
  const { completeConnect } = await import('../../../../../../sync/connections')
  let provider: string
  try {
    const out = await completeConnect(await syncDeps(), {
      provider: params.provider,
      state: url.searchParams.get('state'),
      code: url.searchParams.get('code'),
      signedInAs: locals.user?.id ?? null,
    })
    provider = out.connection.provider
  } catch (err) {
    if (err instanceof CalendarError) error(ERROR_STATUS[err.code], err.message)
    throw err
  }
  redirect(303, `/m/calendar?connected=${provider}`)
}
