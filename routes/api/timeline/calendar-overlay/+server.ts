import { error, json } from '@sveltejs/kit'
import type { RequestHandler } from 'eigen-sdk/official/ui/types'
import { readerLocale } from 'eigen-sdk/official'
import { calendarErrorMessages } from '../../../../error-messages'
import { listExternalBusyBlocks } from '../../../../external-calendar'

export const GET: RequestHandler = async (event) => {
  const user = event.locals.user
  const locale = await readerLocale({ request: event.request, locals: event.locals })
  if (!user) error(401, calendarErrorMessages.t('calendar_err_sign_in', locale))

  const rangeStartRaw = event.url.searchParams.get('rangeStart')
  const rangeEndRaw = event.url.searchParams.get('rangeEnd')
  if (!rangeStartRaw || !rangeEndRaw) {
    error(400, calendarErrorMessages.t('calendar_err_range_required', locale))
  }

  const rangeStart = new Date(rangeStartRaw)
  const rangeEnd = new Date(rangeEndRaw)
  if (Number.isNaN(rangeStart.getTime()) || Number.isNaN(rangeEnd.getTime())) {
    error(400, calendarErrorMessages.t('calendar_err_range_invalid', locale))
  }

  const blocks = await listExternalBusyBlocks({
    userId: user.id,
    rangeStart,
    rangeEnd,
  })

  return json({ blocks, synced: false })
}
