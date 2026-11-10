import { describe, expect, it } from 'vitest'
import { whenText } from '../../server/notify.ts'

describe('whenText', () => {
  it('says when, in the calendar\'s time zone and the visitor\'s language', () => {
    const slot = { start: '2026-10-19T07:00:00.000Z', end: '2026-10-19T07:30:00.000Z' }
    expect(whenText(slot, 'Europe/Amsterdam', 'nl')).toBe('maandag 19 oktober 2026, 09:00–09:30')
    expect(whenText(slot, 'Europe/Amsterdam', 'en')).toBe('Monday, 19 October 2026, 09:00–09:30')
  })
})
