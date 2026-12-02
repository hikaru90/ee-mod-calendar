import { describe, expect, it } from 'vitest'
import { m } from '$lib/paraglide/messages.js'
import { isoWeek } from './layout'
import { parseSidePanelHidden, sidePanelKey, sidePanelValue } from './side-panel'

describe('the calendar side panel switch (wish 81f565fd)', () => {
  it('is remembered per person under its own key', () => {
    expect(sidePanelKey('u1')).toBe('ee.calendar.side-panel-hidden.u1')
    expect(sidePanelKey('u2')).not.toBe(sidePanelKey('u1'))
  })

  it('reads back what it stored; nothing stored is shown', () => {
    expect(parseSidePanelHidden(sidePanelValue(true))).toBe(true)
    expect(parseSidePanelHidden(sidePanelValue(false))).toBe(false)
    expect(parseSidePanelHidden(null)).toBe(false)
  })

  it('a value it never wrote is an error, not a guess', () => {
    expect(() => parseSidePanelHidden('maybe')).toThrow(/side panel/)
  })
})

describe('the calendar week label (wish e0a8b4c8)', () => {
  it('names the ISO-8601 week: "Week 49" in English, "KW 49" in German', () => {
    expect(isoWeek('2026-12-03')).toBe(49)
    expect(m.calendar_week_label({ week: 49 }, { locale: 'en' })).toBe('Week 49')
    expect(m.calendar_week_label({ week: 49 }, { locale: 'de' })).toBe('KW 49')
  })

  it('the first days of January can be week 53 of the year before', () => {
    expect(isoWeek('2027-01-01')).toBe(53)
    expect(isoWeek('2027-01-04')).toBe(1)
  })
})
