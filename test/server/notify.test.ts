import { describe, expect, it, vi } from 'vitest'
import { logEmailFailure, whenText } from '../../server/notify.ts'

describe('whenText', () => {
  it('says when, in the calendar\'s time zone and the visitor\'s language', () => {
    const slot = { start: '2026-10-19T07:00:00.000Z', end: '2026-10-19T07:30:00.000Z' }
    expect(whenText(slot, 'Europe/Amsterdam', 'nl')).toBe('maandag 19 oktober 2026, 09:00–09:30')
    expect(whenText(slot, 'Europe/Amsterdam', 'en')).toBe('Monday, 19 October 2026, 09:00–09:30')
  })
})

describe('logEmailFailure', () => {
  it('logs the appointment and the kind of error, never the text of the error (SMTP and Brevo name the recipient there)', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const error = Object.assign(new Error('550 5.1.1 <ann@example.org>: Recipient address rejected'), { code: 'EENVELOPE' })
      logEmailFailure('confirmation', 'a1b2c3', error)
      logEmailFailure('cancellation', 'd4e5f6', 'ann@example.org refused')
      const output = JSON.stringify(logged.mock.calls)
      expect(output).not.toContain('ann@example.org')
      expect(logged.mock.calls).toEqual([
        ['[appointments] confirmation email for appointment a1b2c3 failed: Error EENVELOPE'],
        ['[appointments] cancellation email for appointment d4e5f6 failed: unknown']
      ])
    } finally {
      logged.mockRestore()
    }
  })
})
