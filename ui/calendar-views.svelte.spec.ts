import type { OccurrenceDto } from '../types'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page, userEvent } from 'vitest/browser'
import CalendarViews from './calendar-views.svelte'
import { daysOn, viewDays } from './layout'

const occ = (key: string, title: string, start: string, end: string, over: Partial<OccurrenceDto> = {}): OccurrenceDto => ({
  key,
  start,
  end,
  allDay: false,
  ownerId: 'ana',
  ownerName: 'Ana Lind',
  view: 'full',
  title,
  status: 'confirmed',
  occurrenceStart: null,
  event: null,
  ...over,
})

const planning = occ('a', 'Planning', '2026-11-18T09:00:00.000Z', '2026-11-18T10:00:00.000Z')
const away = occ('b', 'Away', '2026-11-18T23:00:00.000Z', '2026-11-20T23:00:00.000Z', { allDay: true })
const props = (view: 'day' | 'week' | 'month', occurrences: OccurrenceDto[]) => ({
  view,
  days: viewDays(view, '2026-11-18'),
  month: '2026-11',
  timeZone: 'Europe/Berlin',
  occurrences,
  dayHref: (day: string) => `/m/calendar?view=day&date=${day}`,
  onopen: vi.fn(),
  oncreate: vi.fn(),
  onshift: vi.fn(),
})

/** The clock at a moment (the date only; timers stay real). */
const clock = (iso: string) => {
  vi.setSystemTime(new Date(iso))
  onTestFinished(() => {
    vi.useRealTimers()
  })
}
const shortHeads = async () => (await page.getByTestId('calendar-week-head').elements()).map((h) => h.querySelector('[aria-hidden]')?.textContent)
/** Every day inside the calendar, side by side, none narrower than the others. */
const expectAllDaysInside = async () => {
  const root = page.getByTestId('calendar-views').element().getBoundingClientRect()
  const boxes = (await page.getByTestId('calendar-week-day').elements()).map((d) => d.getBoundingClientRect())
  for (const [i, b] of boxes.entries()) {
    expect(b.right).toBeLessThanOrEqual(root.right + 0.5)
    expect(Math.abs(b.width - boxes[0].width)).toBeLessThan(1)
    if (i > 0) expect(b.left).toBeGreaterThan(boxes[i - 1].left)
  }
}

describe('calendar-views.svelte', () => {
  beforeEach(() => clock('2026-11-18T08:00:00Z'))

  it('week: the classic grid — seven days side by side, hours down, all-day events on top', async () => {
    await page.viewport(1280, 900)
    const standup = occ('c', 'Standup', '2026-11-18T09:30:00.000Z', '2026-11-18T10:00:00.000Z')
    const p = props('week', [planning, standup, away])
    render(CalendarViews, p)
    await expect.element(page.getByTestId('calendar-week')).toHaveAttribute('data-days', '7')
    const columns = await page.getByTestId('calendar-week-day').elements()
    expect(columns.length).toBe(7)
    // Side by side: every day starts at the same height, each right of the one before.
    const boxes = columns.map((c) => c.getBoundingClientRect())
    for (let i = 1; i < 7; i++) {
      expect(boxes[i].top).toBe(boxes[0].top)
      expect(boxes[i].left).toBeGreaterThan(boxes[i - 1].left)
    }
    const wed = page.getByRole('group', { name: 'Wednesday, 18 November 2026' })
    await expect.element(wed).toHaveTextContent('Planning')
    await expect.element(wed).toHaveTextContent('10:00 – 11:00')
    // Overlapping events share the day's width, side by side.
    await expect.element(wed.getByRole('button', { name: /Planning/ })).toHaveAttribute('style', expect.stringContaining('left: 0%; width: calc(50% - 2px)'))
    await expect.element(wed.getByRole('button', { name: /Standup/ })).toHaveAttribute('style', expect.stringContaining('left: 50%'))
    await expect.element(page.getByRole('list', { name: 'All day on Thursday, 19 November 2026' })).toHaveTextContent('Away')
    await expect.element(page.getByRole('link', { name: 'Wednesday, 18 November 2026' })).toHaveAttribute('aria-current', 'date')

    await wed.getByRole('button', { name: /Planning/ }).click()
    expect(p.onopen).toHaveBeenCalledWith(planning)
    await page.getByRole('button', { name: 'New event on Friday, 20 November 2026', exact: true }).click()
    expect(p.oncreate).toHaveBeenCalledWith('2026-11-20', null)
    await page.getByRole('button', { name: 'New event on Friday, 20 November 2026 at 14:00' }).click()
    expect(p.oncreate).toHaveBeenCalledWith('2026-11-20', '14:00')
  })

  it('work week: five days fill the width, on a phone too; its widths are its own', async () => {
    await page.viewport(1280, 900)
    localStorage.setItem('cols', JSON.stringify([40, 10, 10, 10, 10, 10, 10]))
    const p = { ...props('week', [planning, away]), days: daysOn(viewDays('week', '2026-11-18'), ['MO', 'TU', 'WE', 'TH', 'FR']), columnsKey: 'cols' }
    const { unmount } = render(CalendarViews, p)
    await expect.element(page.getByTestId('calendar-week')).toHaveAttribute('data-days', '5')
    const heads = await page.getByTestId('calendar-week-head').elements()
    expect(heads.map((h) => h.textContent?.trim().slice(0, 3))).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'])
    const [first, second] = heads.map((h) => h.getBoundingClientRect().width)
    expect(Math.abs(first - second)).toBeLessThan(2)
    await expect.element(page.getByRole('list', { name: 'All day on Friday, 20 November 2026' })).toHaveTextContent('Away')
    await page.getByRole('button', { name: 'New event on Friday, 20 November 2026 at 14:00' }).click()
    expect(p.oncreate).toHaveBeenCalledWith('2026-11-20', '14:00')
    await unmount()
    localStorage.removeItem('cols')

    await page.viewport(375, 800)
    render(CalendarViews, p)
    await expect.element(page.getByTestId('calendar-week')).toHaveAttribute('data-days', '5')
    expect(await shortHeads()).toEqual(['Mo', 'Tu', 'We', 'Th', 'Fr'])
    await expectAllDaysInside()
    await page.viewport(1280, 900)
  })

  it('a colleague’s event shows read-only with their name; a busy one never its title, and it opens nothing', async () => {
    await page.viewport(1280, 900)
    const p = props('week', [
      occ('c', 'Team sync', '2026-11-18T08:00:00.000Z', '2026-11-18T09:00:00.000Z', { ownerId: 'ony', ownerName: 'Ony', view: 'company' }),
      occ('d', 'Busy', '2026-11-19T08:00:00.000Z', '2026-11-19T09:00:00.000Z', { ownerId: 'ony', ownerName: 'Ony', view: 'busy' }),
    ])
    render(CalendarViews, p)
    await expect.element(page.getByRole('button', { name: /Ony: Team sync/ })).toBeVisible()
    await expect.element(page.getByRole('button', { name: /Ony: Busy/ })).toBeVisible()
    await page.getByRole('button', { name: /Ony: Team sync/ }).click()
    expect(p.onopen).not.toHaveBeenCalled()
  })

  it('work days that do not start on Monday keep their names', async () => {
    await page.viewport(1280, 900)
    render(CalendarViews, { ...props('week', []), days: daysOn(viewDays('week', '2026-11-18'), ['TU', 'SA']) })
    const heads = await page.getByTestId('calendar-week-head').elements()
    expect(heads.map((h) => h.textContent?.trim().slice(0, 3))).toEqual(['Tue', 'Sat'])
  })

  it.each([390, 320])('week on a phone (%i px): all seven days at a glance; events and empty hours open (wish 69364dbe)', async (width) => {
    await page.viewport(width, 800)
    const p = props('week', [planning, away])
    render(CalendarViews, p)
    await expect.element(page.getByTestId('calendar-week')).toHaveAttribute('data-days', '7')
    expect(await shortHeads()).toEqual(['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'])
    await expectAllDaysInside()
    await expect.element(page.getByRole('list', { name: 'All day on Friday, 20 November 2026' })).toHaveTextContent('Away')
    await page.getByRole('button', { name: /Planning/ }).click()
    expect(p.onopen).toHaveBeenCalledWith(planning)
    await page.getByRole('button', { name: 'New event on Sunday, 22 November 2026 at 14:00' }).click()
    expect(p.oncreate).toHaveBeenCalledWith('2026-11-22', '14:00')
  })

  it('a swipe on a phone week moves straight to the next or previous week', async () => {
    await page.viewport(375, 800)
    const p = props('week', [])
    render(CalendarViews, p)
    const views = (await page.getByTestId('calendar-views').elements())[0]
    const flick = (from: number, to: number) => {
      const at = (type: string, x: number) =>
        views.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: 300, bubbles: true }))
      at('pointerdown', from)
      at('pointermove', (from + to) / 2)
      at('pointerup', to)
    }
    flick(300, 100)
    expect(p.onshift).toHaveBeenLastCalledWith(1)
    flick(100, 300)
    expect(p.onshift).toHaveBeenLastCalledWith(-1)
    expect(p.onshift).toHaveBeenCalledTimes(2)
  })

  it('a swipe in the month or day view moves to the next or previous one; a mouse drag does not', async () => {
    const p = props('month', [])
    render(CalendarViews, p)
    const views = (await page.getByTestId('calendar-views').elements())[0]
    const flick = (pointerType: string) => {
      for (const [type, x] of [['pointerdown', 300], ['pointermove', 200], ['pointerup', 100]] as const) {
        views.dispatchEvent(new PointerEvent(type, { pointerId: 3, pointerType, isPrimary: true, clientX: x, clientY: 200, bubbles: true }))
      }
    }
    flick('mouse')
    expect(p.onshift).not.toHaveBeenCalled()
    flick('touch')
    expect(p.onshift).toHaveBeenCalledWith(1)
  })

  it('day: an hour grid; an empty hour starts a new event there', async () => {
    const p = props('day', [planning])
    render(CalendarViews, p)
    await expect.element(page.getByTestId('calendar-event')).toHaveTextContent('Planning')
    await page.getByRole('button', { name: 'New event at 14:00' }).click()
    expect(p.oncreate).toHaveBeenCalledWith('2026-11-18', '14:00')
  })

  it('month: six weeks, days link to their day view, at most three events a day', async () => {
    const many = [1, 2, 3, 4].map((i) => occ(`m${i}`, `Meeting ${i}`, `2026-11-18T0${i}:00:00.000Z`, `2026-11-18T0${i}:30:00.000Z`))
    render(CalendarViews, props('month', many))
    expect((await page.getByRole('gridcell').elements()).length).toBe(42)
    const cell = page.getByRole('gridcell', { name: 'Wednesday, 18 November 2026' })
    await expect.element(cell).toHaveTextContent('+1 more')
    expect((await cell.getByTestId('calendar-event').elements()).length).toBe(3)
    await expect.element(cell.getByRole('link', { name: '18' })).toHaveAttribute('href', '/m/calendar?view=day&date=2026-11-18')
    expect(await page.getByRole('rowheader').elements()).toHaveLength(0)
  })

  it('month with week numbers: each week starts with its ISO week', async () => {
    render(CalendarViews, { ...props('month', []), weekNumbers: true })
    const weeks = await page.getByRole('rowheader').elements()
    expect(weeks.map((w) => w.textContent?.trim())).toEqual(['44', '45', '46', '47', '48', '49'])
    await expect.element(page.getByRole('rowheader', { name: 'Week 47' })).toBeVisible()
    expect((await page.getByRole('gridcell').elements()).length).toBe(42)
  })
})

describe('calendar-views.svelte: resizable days in the week', () => {
  const KEY = 'test.week-columns'
  const widthOf = async (name: string) => (await page.getByRole('group', { name }).element()).getBoundingClientRect().width
  const MON = 'Monday, 16 November 2026'
  const TUE = 'Tuesday, 17 November 2026'

  it('arrow keys on a day’s edge widen or narrow it, the others share the rest; Home makes them equal again', async () => {
    localStorage.removeItem(KEY)
    await page.viewport(1280, 900)
    render(CalendarViews, { ...props('week', [planning]), columnsKey: KEY })
    const edge = page.getByRole('separator', { name: 'Resize Monday' })
    await expect.element(edge).toHaveAttribute('aria-valuenow', '14')
    expect(Math.abs((await widthOf(MON)) - (await widthOf(TUE)))).toBeLessThan(1)
    await expect.element(page.getByRole('button', { name: 'Reset column widths' })).not.toBeInTheDocument()

    ;((await edge.element()) as HTMLElement).focus()
    await userEvent.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}')
    await expect.element(edge).toHaveAttribute('aria-valuenow', '20')
    expect(await widthOf(MON)).toBeGreaterThan((await widthOf(TUE)) * 1.3)
    expect(JSON.parse(localStorage.getItem(KEY)!)[0]).toBeCloseTo(20.29, 1)
    // The event still fills its day, whatever the widths.
    await expect.element(page.getByRole('group', { name: 'Wednesday, 18 November 2026' }).getByRole('button', { name: /Planning/ })).toBeVisible()

    await userEvent.keyboard('{Home}')
    await expect.element(edge).toHaveAttribute('aria-valuenow', '14')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('remembers the widths in this browser; “Reset column widths” or a double-click makes them equal', async () => {
    const wide = [40, 10, 10, 10, 10, 10, 10]
    localStorage.setItem(KEY, JSON.stringify(wide))
    await page.viewport(1280, 900)
    render(CalendarViews, { ...props('week', []), columnsKey: KEY })
    await expect.element(page.getByRole('separator', { name: 'Resize Monday' })).toHaveAttribute('aria-valuenow', '40')
    expect(await widthOf(MON)).toBeGreaterThan((await widthOf(TUE)) * 3.5)
    await page.getByRole('button', { name: 'Reset column widths' }).click()
    await expect.element(page.getByRole('separator', { name: 'Resize Monday' })).toHaveAttribute('aria-valuenow', '14')
    expect(localStorage.getItem(KEY)).toBeNull()

    localStorage.setItem(KEY, JSON.stringify(wide))
    render(CalendarViews, { ...props('week', []), columnsKey: KEY })
    const edge = page.getByRole('separator', { name: 'Resize Monday' }).last()
    await expect.element(edge).toHaveAttribute('aria-valuenow', '40')
    // (Component specs run without Tailwind, so the thin edge has no box to point at.)
    ;(await edge.element()).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await expect.element(edge).toHaveAttribute('aria-valuenow', '14')
    localStorage.removeItem(KEY)
  })

  it('dragging a day’s edge with the pointer sets its width', async () => {
    localStorage.removeItem(KEY)
    await page.viewport(1280, 900)
    render(CalendarViews, { ...props('week', []), columnsKey: KEY })
    const edge = (await page.getByRole('separator', { name: 'Resize Monday' }).element()) as HTMLElement
    const x = edge.getBoundingClientRect().left
    const at = (type: string, clientX: number) => edge.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', clientX, clientY: 20, bubbles: true }))
    at('pointerdown', x)
    at('pointermove', x + 100)
    at('pointerup', x + 100)
    expect(await widthOf(MON)).toBeGreaterThan((await widthOf(TUE)) + 80)
    expect(JSON.parse(localStorage.getItem(KEY)!)).toHaveLength(7)
    localStorage.removeItem(KEY)
  })

  it('not on a phone: seven equal days, no edges to drag', async () => {
    localStorage.setItem(KEY, JSON.stringify([40, 10, 10, 10, 10, 10, 10]))
    await page.viewport(375, 800)
    render(CalendarViews, { ...props('week', []), columnsKey: KEY })
    await expect.element(page.getByTestId('calendar-week')).toHaveAttribute('data-days', '7')
    await expectAllDaysInside()
    expect(await page.getByRole('separator').elements()).toHaveLength(0)
    expect(Math.abs((await widthOf(MON)) - (await widthOf(TUE)))).toBeLessThan(1)
    localStorage.removeItem(KEY)
  })

  it.each(['day', 'week'] as const)('%s: never scrolls inside itself — the page is the only scroller (owner 2026-12-23)', async (view) => {
    await page.viewport(390, 844)
    render(CalendarViews, props(view, [planning]))
    await expect.element(page.getByTestId(`calendar-${view}`)).toBeVisible()
    const root = page.getByTestId('calendar-views').element()
    const scrollers = [root, ...root.querySelectorAll('*')].filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowY))
    expect(scrollers).toEqual([])
    // All 24 hours stand in the page's own flow.
    expect(root.getBoundingClientRect().height).toBeGreaterThanOrEqual(24 * 48)
  })

  it('ended events are greyed out, the ones still to come (or running) are strong dark tiles', async () => {
    // Midday in Berlin, so all three stay on one day whatever the clock says when the gate runs
    // (late in the evening "Running" crossed midnight and showed twice). Date only; timers stay real.
    clock(`${new Date().toISOString().slice(0, 10)}T11:00:00Z`)
    const now = Date.now()
    const iso = (ms: number) => new Date(ms).toISOString()
    const ended = occ('p', 'Ended', iso(now - 3 * 3600_000), iso(now - 2 * 3600_000))
    const running = occ('r', 'Running', iso(now - 1800_000), iso(now + 1800_000))
    const later = occ('u', 'Later', iso(now + 2 * 3600_000), iso(now + 3 * 3600_000))
    const day = new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })
    render(CalendarViews, { ...props('month', [ended, running, later]), days: viewDays('month', day), month: day.slice(0, 7) })
    await expect.element(page.getByRole('button', { name: 'Ended' })).toHaveAttribute('data-when', 'past')
    await expect.element(page.getByRole('button', { name: 'Ended' })).toHaveClass(/text-muted-foreground/)
    await expect.element(page.getByRole('button', { name: 'Running' })).toHaveAttribute('data-when', 'upcoming')
    await expect.element(page.getByRole('button', { name: 'Later' })).toHaveAttribute('data-when', 'upcoming')
    await expect.element(page.getByRole('button', { name: 'Later' })).toHaveClass(/bg-foreground/)
  })
})

describe('calendar-views.svelte: the line for now (wish 7ddbc30d)', () => {
  const HOUR = 48
  const line = () => page.getByTestId('calendar-now')
  const top = () => (line().element() as HTMLElement).style.top

  it('week: on today’s column alone, at the calendar’s own time', async () => {
    clock('2026-11-18T13:30:00Z')
    await page.viewport(1280, 900)
    render(CalendarViews, props('week', [planning]))
    await expect.element(line()).toHaveTextContent('Now, 14:30')
    expect(await line().elements()).toHaveLength(1)
    expect(page.getByRole('group', { name: 'Wednesday, 18 November 2026' }).element().contains(line().element())).toBe(true)
    expect(top()).toBe(`${14.5 * HOUR}px`)
  })

  it('moves with the clock, and past midnight to the next day, without a reload', async () => {
    clock('2026-11-18T22:58:00Z')
    await page.viewport(1280, 900)
    render(CalendarViews, props('week', []))
    await expect.element(line()).toHaveTextContent('Now, 23:58')
    vi.setSystemTime(new Date('2026-11-18T23:03:00Z'))
    document.dispatchEvent(new Event('visibilitychange'))
    await expect.element(line()).toHaveTextContent('Now, 00:03')
    expect(page.getByRole('group', { name: 'Thursday, 19 November 2026' }).element().contains(line().element())).toBe(true)
    await expect.element(page.getByRole('link', { name: 'Thursday, 19 November 2026' })).toHaveAttribute('aria-current', 'date')
    await expect.element(page.getByRole('link', { name: 'Wednesday, 18 November 2026' })).not.toHaveAttribute('aria-current')
  })

  it('day: on today, not on another day', async () => {
    clock('2026-11-18T13:30:00Z')
    const r = render(CalendarViews, props('day', []))
    await expect.element(line()).toHaveTextContent('Now, 14:30')
    expect(top()).toBe(`${14.5 * HOUR}px`)
    await r.rerender({ days: ['2026-11-19'] })
    await expect.element(line()).not.toBeInTheDocument()
  })

  it('a week without today has none', async () => {
    clock('2026-11-25T13:30:00Z')
    render(CalendarViews, props('week', [planning]))
    await expect.element(page.getByTestId('calendar-week')).toBeVisible()
    expect(await line().elements()).toHaveLength(0)
  })
})
