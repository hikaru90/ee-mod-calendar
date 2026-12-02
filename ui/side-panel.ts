/**
 * The calendar's side panel switch (wish 81f565fd): a person may hide the
 * right-hand column (availability, default visibility, reminders) for a
 * calendar-only view. A view preference, remembered in this browser per
 * person (like the week view's column widths), never sent to the server.
 */

export const sidePanelKey = (userId: string): string => `ee.calendar.side-panel-hidden.${userId}`

export const sidePanelValue = (hidden: boolean): string => (hidden ? 'hidden' : 'shown')

/** What was stored under the key; nothing stored: the panel shows. */
export function parseSidePanelHidden(stored: string | null): boolean {
  if (stored === null || stored === 'shown') return false
  if (stored === 'hidden') return true
  throw new Error(`calendar: unknown side panel setting "${stored}" in this browser`)
}
