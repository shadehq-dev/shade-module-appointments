import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addDays, findOrAddContact, localParts, zonedInstant } from '@shadestack/module-sdk/server'
import { refreshInstalledModuleSwitch, setModuleEnabled, tables, testInstance, updateEmailSettings, updateModuleSettings, validateModule, type TestInstance } from '@shadestack/module-sdk/testing'
import appointments from '../../module.ts'
import { appointmentsBookings, appointmentsLocations } from '../../server/appointments.sql.ts'
import { appointmentsTools } from '../../server/mcp.ts'
import { updateOpeningHours } from '../../server/service.ts'

// The AI's read-only tools (BK6): what they are declared as, who they refuse, and what they answer.
describe('the MCP tools', () => {
  let test: TestInstance

  beforeAll(async () => {
    test = await testInstance([appointments], { modulesDir: fileURLToPath(new URL('../../..', import.meta.url)), site: { siteName: 'Kapsalon Zuid' } })
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    await test.owner.delete(appointmentsBookings)
    await test.owner.delete(appointmentsLocations)
    await test.owner.delete(tables.holds)
    await test.owner.delete(tables.modules)
    await refreshInstalledModuleSwitch(test.owner)
  })

  const run = (name: string, input: Record<string, unknown>, role: 'admin' | 'editor' | 'ai' | null = 'ai') => {
    const { spec } = appointmentsTools.find(tool => tool.spec.name === name)!
    return spec.handler(test.ctx(role), spec.input.parse(input))
  }
  const ctx = () => test.ctx('admin')
  const timeZone = 'Europe/Amsterdam'
  const tomorrow = addDays(localParts(new Date(), timeZone).date, 1)

  async function open() {
    await updateEmailSettings(ctx(), { driver: 'smtp', fromName: 'Zuid', fromAddress: 'site@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await updateModuleSettings(ctx(), 'appointments', { values: { recipients: ['kapper@voorbeeld.test'] } })
    await setModuleEnabled(ctx(), 'appointments', { enabled: true })
    const day = [{ from: '09:00', to: '17:00' }]
    await updateOpeningHours(ctx(), {}, { rules: { week: [day, day, day, day, day, day, day] }, booking: { slotMinutes: 30, capacity: 1, noticeMinutes: 0, daysAhead: 30 } })
  }
  const rows = () => test.owner.select().from(appointmentsBookings)
  async function seed() {
    const [noord, zuid] = await test.owner.insert(appointmentsLocations).values([{ name: 'Noord' }, { name: 'Zuid' }]).returning()
    const at = (time: string) => zonedInstant(tomorrow, time, timeZone)
    await test.owner.insert(appointmentsBookings).values([
      { holdId: randomUUID(), locationId: noord!.id, startsAt: at('10:00'), endsAt: at('10:30'), name: 'Ann de Vries', contactId: await findOrAddContact(ctx(), { email: 'ann@example.org' }), phone: '0612345678', note: 'Knippen', status: 'confirmed' },
      { holdId: randomUUID(), locationId: zuid!.id, startsAt: at('11:00'), endsAt: at('11:30'), name: 'Bram Smit', contactId: await findOrAddContact(ctx(), { email: 'bram@example.org' }), status: 'confirmed' },
      { locationId: noord!.id, startsAt: at('12:00'), endsAt: at('12:30'), name: 'Cor Bos', contactId: await findOrAddContact(ctx(), { email: 'cor@example.org' }), status: 'pending' },
      { holdId: randomUUID(), locationId: noord!.id, startsAt: at('13:00'), endsAt: at('13:30'), name: 'Dirk Aal', contactId: await findOrAddContact(ctx(), { email: 'dirk@example.org' }), status: 'canceled', canceledAt: new Date() }
    ])
    return { noord: noord!, zuid: zuid! }
  }

  it('are safe for the AI, read-only and gated by appointments.ai.read, which the plugin grants to ai (the loader checks it)', () => {
    expect(appointmentsTools.map(tool => tool.spec.name)).toEqual(['appointments_today', 'appointments_week', 'appointments_free_times', 'appointments_location_day'])
    for (const { spec, exposure } of appointmentsTools) {
      expect({ exposure, action: spec.action, readOnly: spec.readOnly, destructive: spec.destructive }).toEqual({ exposure: 'safe-for-ai', action: 'appointments.ai.read', readOnly: true, destructive: undefined })
    }
    expect(appointments.permissions?.grants?.ai).toEqual(['appointments.ai.read'])
    expect(() => validateModule(appointments)).not.toThrow()
  })

  it('refuse an actor without appointments.ai.read', async () => {
    for (const { spec } of appointmentsTools) {
      const input = spec.input.parse({ location: '00000000-0000-4000-8000-000000000000' })
      await expect(spec.handler(test.ctx(null), input)).rejects.toMatchObject({ code: expect.stringMatching(/^(FORBIDDEN|UNAUTHORIZED)$/) })
    }
  })

  it('answer from the bookings, with times and places only, and change none of them', async () => {
    await open()
    const { noord } = await seed()
    const before = JSON.stringify(await rows())

    const today = await run('appointments_today', { date: tomorrow }) as { count: number, appointments: Record<string, unknown>[], locations: unknown[] }
    expect(today.count).toBe(2)
    expect(today.appointments.map(item => item.location)).toEqual(['Noord', 'Zuid'])
    expect(today.locations).toHaveLength(2)

    const week = await run('appointments_week', {}) as { count: number, days: { date: string, count: number }[] }
    expect(week.count).toBe(2)
    expect(week.days.find(day => day.date === tomorrow)?.count).toBe(2)

    const free = await run('appointments_free_times', { from: tomorrow, days: 1 }) as { days: { date: string, times: string[] }[] }
    expect(free.days[0]!.times).toHaveLength(16)

    const day = await run('appointments_location_day', { location: noord.id, date: tomorrow }) as { count: number, location: { name: string }, freeTimes: string[] }
    expect(day.location.name).toBe('Noord')
    expect(day.count).toBe(1)

    // Nobody's details leave: not a name, address, phone number or note.
    const everything = JSON.stringify([today, week, free, day])
    for (const secret of ['Ann', 'Bram', 'example.org', '0612345678', 'Knippen']) expect(everything).not.toContain(secret)
    expect(JSON.stringify(await rows())).toBe(before)
    await expect(run('appointments_location_day', { location: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
