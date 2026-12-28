import { describe, expect, it } from 'vitest'
import { dayItems, daysOn, isOver, isoWeek, leftOut, minuteOn, parseView, placeTimed, shiftDate, viewDays, viewHeading } from './layout'

const ev = (start: string, end: string, allDay = false) => ({ start, end, allDay })

describe('views', () => {
  it('reads the view from the address: week when none, refused when unknown', () => {
    expect(parseView(null)).toBe('week')
    expect(parseView('month')).toBe('month')
    expect(() => parseView('year')).toThrow('day, week or month')
  })

  it('a day, the Monday-to-Sunday week, and six whole weeks for a month', () => {
    expect(viewDays('day', '2026-11-18')).toEqual(['2026-11-18'])
    expect(viewDays('week', '2026-11-18')).toEqual(['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'])
    const month = viewDays('month', '2026-11-18')
    expect([month.length, month[0], month.at(-1)]).toEqual([42, '2026-10-26', '2026-12-06'])
  })

  it('previous / next move by a day, a week or a month', () => {
    expect(shiftDate('day', '2026-11-30', 1)).toBe('2026-12-01')
    expect(shiftDate('week', '2026-11-18', -1)).toBe('2026-11-11')
    expect(shiftDate('month', '2026-01-31', 1)).toBe('2026-02-01')
  })

  it('names what is shown', () => {
    expect(viewHeading('day', '2026-11-18')).toBe('Wednesday, 18 November 2026')
    expect(viewHeading('week', '2026-11-18')).toBe('16 – 22 November 2026')
    expect(viewHeading('week', '2026-11-30')).toBe('30 November – 6 December 2026')
    expect(viewHeading('month', '2026-11-18')).toBe('November 2026')
  })
})

describe('the work week', () => {
  const week = viewDays('week', '2026-11-18')
  const work = daysOn(week, ['MO', 'TU', 'WE', 'TH', 'FR'])

  it('shows the work days of the week, named from first to last', () => {
    expect(work).toEqual(['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20'])
    expect(viewHeading('week', '2026-11-18', work)).toBe('16 – 20 November 2026')
    expect(daysOn(week, ['TU', 'SA'])).toEqual(['2026-11-17', '2026-11-21'])
  })

  it('counts the events on none of the shown days', () => {
    const friday = ev('2026-11-20T09:00:00.000Z', '2026-11-20T10:00:00.000Z')
    const overnight = ev('2026-11-20T20:00:00.000Z', '2026-11-21T08:00:00.000Z')
    const saturday = ev('2026-11-21T09:00:00.000Z', '2026-11-21T10:00:00.000Z')
    const weekend = ev('2026-11-20T23:00:00.000Z', '2026-11-22T23:00:00.000Z', true)
    const items = [friday, overnight, saturday, weekend]
    expect(leftOut(items, week, work, 'Europe/Berlin')).toEqual({ count: 2, weekend: true })
    expect(leftOut(items, week, week, 'Europe/Berlin')).toEqual({ count: 0, weekend: false })
    expect(leftOut(items, week, daysOn(week, ['SA', 'SU']), 'Europe/Berlin')).toEqual({ count: 1, weekend: false })
  })
})

describe('placing events on a day (Berlin)', () => {
  const tz = 'Europe/Berlin'

  it('splits all-day from timed; a timed event over several days is all-day on the days it fills', () => {
    const items = [
      ev('2026-11-17T23:00:00.000Z', '2026-11-18T23:00:00.000Z', true),
      ev('2026-11-18T09:00:00.000Z', '2026-11-18T10:00:00.000Z'),
      ev('2026-11-17T20:00:00.000Z', '2026-11-19T08:00:00.000Z'),
    ]
    const day = dayItems(items, '2026-11-18', tz)
    expect(day.allDay).toEqual([items[0], items[2]])
    expect(day.timed).toEqual([items[1]])
    expect(dayItems(items, '2026-11-19', tz).timed).toEqual([items[2]])
    expect(dayItems(items, '2026-11-20', tz)).toEqual({ allDay: [], timed: [] })
  })

  it('positions timed events by local minutes, clipped to the day, side by side when they overlap', () => {
    const a = ev('2026-11-18T09:00:00.000Z', '2026-11-18T10:00:00.000Z') // 10:00–11:00
    const b = ev('2026-11-18T09:30:00.000Z', '2026-11-18T11:00:00.000Z') // 10:30–12:00
    const c = ev('2026-11-18T11:00:00.000Z', '2026-11-18T11:15:00.000Z') // 12:00–12:15
    const late = ev('2026-11-18T22:00:00.000Z', '2026-11-19T01:00:00.000Z') // 23:00–02:00
    expect(placeTimed([a, b, c, late], '2026-11-18', tz)).toEqual([
      { item: a, top: 600, height: 60, column: 0, columns: 2 },
      { item: b, top: 630, height: 90, column: 1, columns: 2 },
      { item: c, top: 720, height: 15, column: 0, columns: 1 },
      { item: late, top: 1380, height: 60, column: 0, columns: 1 },
    ])
  })
})

describe('ISO 8601 week numbers', () => {
  it('weeks start on Monday; week 1 holds the year’s first Thursday', () => {
    expect(isoWeek('2026-11-16')).toBe(47)
    expect(isoWeek('2026-11-22')).toBe(47)
    expect(isoWeek('2026-11-23')).toBe(48)
    expect(isoWeek('2026-01-01')).toBe(1)
  })

  it('across year boundaries: late December can be week 1, early January week 52 or 53', () => {
    expect(isoWeek('2026-12-31')).toBe(53)
    expect(isoWeek('2027-01-01')).toBe(53)
    expect(isoWeek('2027-01-04')).toBe(1)
    expect(isoWeek('2020-12-31')).toBe(53)
    expect(isoWeek('2021-01-03')).toBe(53)
    expect(isoWeek('2024-12-30')).toBe(1)
    expect(isoWeek('2023-01-01')).toBe(52)
  })
})

describe('past and upcoming (wish: upcoming in black, the past greyed out)', () => {
  const now = Date.parse('2026-11-16T10:00:00Z')
  it('an event is over once its end has passed; a running or later one is not', () => {
    expect(isOver(ev('2026-11-16T08:00:00Z', '2026-11-16T09:00:00Z'), now)).toBe(true)
    expect(isOver(ev('2026-11-16T09:00:00Z', '2026-11-16T10:00:00Z'), now)).toBe(true)
    expect(isOver(ev('2026-11-16T09:30:00Z', '2026-11-16T10:30:00Z'), now)).toBe(false)
    expect(isOver(ev('2026-11-17T09:00:00Z', '2026-11-17T10:00:00Z'), now)).toBe(false)
  })
})

describe('now on a day (wish 7ddbc30d)', () => {
  const at = (iso: string) => Date.parse(iso)

  it('minutes from local midnight on the zone’s own today, nothing on any other day', () => {
    const now = at('2026-11-18T23:30:00Z') // 00:30 on the 19th in Berlin, 18:30 on the 18th in New York
    expect(minuteOn('2026-11-19', now, 'Europe/Berlin')).toBe(30)
    expect(minuteOn('2026-11-18', now, 'Europe/Berlin')).toBeNull()
    expect(minuteOn('2026-11-18', now, 'America/New_York')).toBe(18 * 60 + 30)
  })

  it('stands where an event starting now stands, also on the days the clocks change', () => {
    for (const [day, start, minute] of [
      ['2027-03-28', '2027-03-28T00:59:00Z', 119], // 01:59, a minute before the skipped hour
      ['2027-03-28', '2027-03-28T01:00:00Z', 180], // 03:00, right after it
      ['2027-10-31', '2027-10-31T00:30:00Z', 150], // the first 02:30
      ['2027-10-31', '2027-10-31T01:30:00Z', 150], // the second one
      ['2027-10-31', '2027-10-31T17:00:00Z', 18 * 60],
    ] as const) {
      expect(minuteOn(day, at(start), 'Europe/Berlin')).toBe(minute)
      const [placed] = placeTimed([ev(start, new Date(at(start) + 60_000).toISOString())], day, 'Europe/Berlin')
      expect(placed.top).toBe(minute)
    }
  })
})
