import { fileURLToPath } from 'node:url'
import { checkPluginTexts, validatePlugin } from '@shadestack/plugin-sdk/testing'
import { describe, expect, it } from 'vitest'
import appointments from '../plugin.ts'

describe('appointments manifest', () => {
  it('passes the loader checks', () => {
    expect(() => validatePlugin(appointments)).not.toThrow()
  })

  it('makes every signed-in account a customer, who sees and cancels only their own appointments (SHADE decision 0009)', () => {
    expect(appointments.accounts?.roles?.customer).toEqual({ default: true, can: ['bookings.own'] })
    const own = (appointments.server?.routes ?? []).filter(route => route.path.startsWith('/my/'))
    expect(own.map(route => [route.method, route.path, route.auth])).toEqual([
      ['GET', '/my/appointments', { account: 'bookings.own' }],
      ['POST', '/my/cancel', { account: 'bookings.own' }],
      // The reminders' notification methods are the account's notify choice, not its appointments: any signed-in account (SHADE C3).
      ['GET', '/my/reminders', 'account'],
      ['PUT', '/my/reminders', 'account']
    ])
  })

  it('has its texts in English and Dutch: admin texts, labels and error messages', () => {
    expect(checkPluginTexts(appointments, fileURLToPath(new URL('..', import.meta.url)))).toEqual([])
  })
})
