import { describe, expect, it } from 'vitest'
import { cancelView, confirmView, rescheduleView } from '../../server/links.ts'

const appointment = { id: 'a', location: null, start: '2026-10-19T07:00:00.000Z', end: '2026-10-19T07:30:00.000Z', name: 'Ann <b>', email: 'ann@example.org', phone: '', note: '', status: 'confirmed' as const, consent: null, createdAt: '2026-10-12T07:00:00.000Z' }
const shown = { appointment, timeZone: 'Europe/Amsterdam' }

describe('what a visitor\'s links show (SHADE decision 0055 point 7.8)', () => {
  it('asks first with one button, in the language booked in, without the name typed', () => {
    const view = confirmView({ outcome: 'pending', ...shown, locale: 'en' })
    expect(view).toEqual({ status: 'open', language: 'en', title: 'Confirm appointment', text: ['Do you want to confirm your appointment of Monday, 19 October 2026, 09:00–09:30?'], action: { button: 'Confirm appointment' } })
    expect(JSON.stringify(view)).not.toContain('Ann')
    expect(cancelView({ outcome: 'confirmed', ...shown, locale: 'nl' })).toMatchObject({ status: 'open', language: 'nl', action: { button: 'Afspraak annuleren' } })
  })

  it('says what happened, closed; a link that does not work is invalid', () => {
    expect(confirmView({ outcome: 'done', ...shown, locale: 'nl' })).toMatchObject({ status: 'closed', text: [expect.stringContaining('staat vast')] })
    expect(confirmView({ outcome: 'expired', ...shown, locale: 'en' })).toMatchObject({ status: 'closed', text: [expect.stringContaining('Please book again')] })
    expect(cancelView({ outcome: 'done', ...shown, locale: 'en' })).toMatchObject({ status: 'closed', text: [expect.stringContaining('is cancelled')] })
    expect(cancelView({ outcome: 'invalid' })).toMatchObject({ status: 'invalid', language: 'nl', title: 'Deze link werkt niet' })
  })

  it('offers the free times as one choice, or says none is free', () => {
    const times = [{ start: '2026-10-20T07:00:00.000Z', end: '2026-10-20T07:30:00.000Z' }]
    expect(rescheduleView({ outcome: 'pending', ...shown, locale: 'en', times })).toMatchObject({
      status: 'open',
      action: { button: 'Move appointment', choose: { legend: 'New time', options: [{ value: times[0]!.start, label: 'Tuesday, 20 October 2026, 09:00–09:30' }] } }
    })
    expect(rescheduleView({ outcome: 'pending', ...shown, locale: 'en', times: [] })).toMatchObject({ status: 'closed', text: [expect.stringContaining('No other time is free')] })
    expect(rescheduleView({ outcome: 'used', ...shown, locale: 'en' })).toMatchObject({ status: 'closed', text: [expect.stringContaining('used already')] })
  })
})
