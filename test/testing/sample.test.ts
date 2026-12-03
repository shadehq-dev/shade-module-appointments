import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import appointments from '../../plugin.ts'
import { appointmentsBookings } from '../../server/appointments.sql.ts'
import { createLocation, getOpeningHours, listAppointments, updateOpeningHours } from '../../server/service.ts'
import { setPluginEnabled, tables, testInstance, updateEmailSettings, type TestInstance } from '@shadestack/plugin-sdk/testing'
import { SAMPLE_SERVICES, seedSampleBookings } from '../../testing/sample.ts'
import { listServices } from '../../server/services.ts'
import { zonedInstant } from '@shadestack/plugin-sdk/server'

/* A Wednesday morning in Amsterdam: the tests book over the next seven days from "now", so they do not read the real clock. */
const NOW = new Date('2026-11-25T09:00:00Z')

const pluginDirs = { appointments: fileURLToPath(new URL('../..', import.meta.url)) }

describe('sample bookings', () => {
  let test: TestInstance

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    test = await testInstance([appointments], { pluginDirs, context: () => ({ mail: { send: async () => {} } }) })
    const ctx = test.ctx()
    await updateEmailSettings(ctx, { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'site@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await setPluginEnabled(ctx, 'appointments', { enabled: true })
    await createLocation(ctx, { name: 'Noord' })
    await createLocation(ctx, { name: 'Zuid' })
    const day = [{ from: '09:00', to: '17:00' }]
    await updateOpeningHours(ctx, {}, { rules: { week: [day, day, day, day, day, [], []] }, booking: { slotMinutes: 30, capacity: 1, noticeMinutes: 0, daysAhead: 30 } })
  }, 60_000)
  afterAll(async () => {
    vi.useRealTimers()
    await test.close()
  })

  it('books and confirms a week of appointments through the services, cancels a few, and adds nothing on a second run', async () => {
    const first = await seedSampleBookings(test.ctx())
    expect(first.booked).toBeGreaterThanOrEqual(10)
    expect(first.canceled).toBe(2)
    const listed = await listAppointments(test.ctx(), { all: true })
    expect(listed.filter(appointment => appointment.status === 'confirmed')).toHaveLength(first.booked - first.canceled)
    expect(listed.filter(appointment => appointment.status === 'canceled')).toHaveLength(2)
    expect(new Set(listed.map(appointment => appointment.location?.name))).toEqual(new Set(['Noord', 'Zuid']))
    expect(new Set(listed.map(appointment => appointment.start.slice(0, 10))).size).toBeGreaterThan(2)
    // The workshop's services (batch BK1), each booking for one, as long as it takes.
    expect((await listServices(test.ctx())).map(service => service.name)).toEqual(SAMPLE_SERVICES.map(service => service.name))
    for (const appointment of listed) {
      const service = SAMPLE_SERVICES.find(entry => entry.name === appointment.service?.name)!
      expect(Date.parse(appointment.end) - Date.parse(appointment.start)).toBe(service.minutes * 60_000)
      expect(appointment.price).toEqual({ amount: service.price, currency: 'EUR' })
    }

    expect(await seedSampleBookings(test.ctx())).toEqual({ booked: 0, canceled: 0 })
    expect(await test.owner.$count(appointmentsBookings)).toBe(first.booked)
  })

  it('adds nothing on a second run late in the day, when today has one time left', async () => {
    // The first test's confirmed holds would still keep its times taken.
    await test.owner.delete(appointmentsBookings)
    await test.owner.delete(tables.holds)
    // Next Wednesday, 16:20 in Amsterdam (the site's time zone): only 16:30 is still free that day.
    const wednesday = new Date()
    wednesday.setUTCDate(wednesday.getUTCDate() + ((3 - wednesday.getUTCDay() + 7) % 7 || 7))
    const late = zonedInstant(wednesday.toISOString().slice(0, 10), '16:20', 'Europe/Amsterdam')
    const first = await seedSampleBookings(test.ctx(), late)
    expect(first.booked).toBeGreaterThanOrEqual(10)
    expect(await seedSampleBookings(test.ctx(), late)).toEqual({ booked: 0, canceled: 0 })
    expect(await test.owner.$count(appointmentsBookings)).toBe(first.booked)
  })

  it('refuses when nothing is open', async () => {
    const ctx = test.ctx()
    const shown = await getOpeningHours(ctx)
    await updateOpeningHours(ctx, {}, { rules: { week: [[], [], [], [], [], [], []], baseUpdatedAt: shown.rulesUpdatedAt }, booking: { ...shown.booking, baseUpdatedAt: shown.bookingUpdatedAt } })
    await test.owner.delete(appointmentsBookings)
    await expect(seedSampleBookings(ctx)).rejects.toThrow('No free times')
  })
})
