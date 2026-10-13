import '../../../blocks'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import appointments from '../plugin'
import { appointmentsBookings } from './appointments.sql'
import { getRetention, purgeExpired } from '../../../features/retention/server/retention'
import { erasePersonalData, findPersonalData } from '../../../features/privacy/server/privacy'
import type { ServiceContext } from '../../../platform/context'
import { tables } from '../../../platform/db'
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from '../../../platform/db/testing'
import { noopHooks } from '../../../platform/hooks'
import { loadPlugins, setPluginSwitch } from '../../../platform/plugins'
import { createVault } from '../../../platform/vault'
import { SYSTEM_ACTOR_ID } from '../../../features/audit/server/audit'
import type { EmailDriver } from '../../../features/email/server/drivers/types'
import { updateEmailSettings } from '../../../features/email/server/email'
import { listPlugins, refreshPluginSwitch, setPluginEnabled, updatePluginSettings } from '../../../features/plugins/server/plugins'
import { getPluginBackup, listPluginBackups, turnOffPlugin, uninstallPlugin } from '../../../features/plugins/server/turn-off'
import { whenText } from './notify'
import { book, cancelAppointment, cancelOwnAppointment, cancelToken, getOpeningHours, listAppointments, listSlots, soonCount, updateOpeningHours } from './service'

const pluginsDir = fileURLToPath(new URL('../..', import.meta.url))
const vault = createVault('a-test-secret-that-is-long-enough-to-use')
const dateAfter = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

describe('whenText', () => {
  it('says when, in the calendar\'s time zone and the visitor\'s language', () => {
    const slot = { start: '2026-10-19T07:00:00.000Z', end: '2026-10-19T07:30:00.000Z' }
    expect(whenText(slot, 'Europe/Amsterdam', 'nl')).toBe('maandag 19 oktober 2026, 09:00–09:30')
    expect(whenText(slot, 'Europe/Amsterdam', 'en')).toBe('Monday, 19 October 2026, 09:00–09:30')
  })
})

describe.skipIf(!TEST_DATABASE_URL)('appointments', () => {
  let test: TestDatabase
  let sent: Parameters<EmailDriver['send']>[0][]

  beforeAll(async () => {
    test = await createTestDatabase()
    await loadPlugins([appointments], { db: test.db, migrate: true, pluginsDir })
    await test.db.insert(tables.settings).values({
      id: 1,
      values: { siteName: 'Kapsalon Zuid', siteUrl: 'https://example.org', languages: { default: 'nl', others: [] }, defaultSeo: { titleTemplate: '%s' } } as never
    })
  })
  afterAll(async () => {
    setPluginSwitch([], [])
    await test.drop()
  })
  beforeEach(async () => {
    sent = []
    await test.db.delete(appointmentsBookings)
    await test.db.delete(tables.calendarBookings)
    await test.db.delete(tables.plugins)
    await refreshPluginSwitch(test.db)
  })

  const context = (role: 'admin' | 'editor' | 'ai' | null = 'admin'): ServiceContext => ({
    db: test.db,
    actor: role ? { id: SYSTEM_ACTOR_ID, role, name: 'CLI' } : null,
    via: role ? 'admin' : 'api',
    get storage(): never {
      throw new Error('unused')
    },
    deploy: { request: () => {}, flush: async () => {} },
    hooks: noopHooks,
    vault,
    mail: { send: async (message) => {
      sent.push(message)
    } }
  })

  /** Open every day 09:00–17:00 in half hours, one at a time, no notice. */
  async function open() {
    await updateEmailSettings(context(), { driver: 'smtp', fromName: 'Zuid', fromAddress: 'site@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await updatePluginSettings(context(), 'appointments', { values: { recipients: 'kapper@voorbeeld.test' } })
    await setPluginEnabled(context(), 'appointments', { enabled: true })
    const day = [{ from: '09:00', to: '17:00' }]
    await updateOpeningHours(context(), { slotMinutes: 30, capacity: 1, week: [day, day, day, day, day, day, day], noticeMinutes: 0, daysAhead: 30 })
  }

  const firstSlot = async () => (await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots[0]!

  it('books a free time, emails the visitor and the business, and takes the time', async () => {
    await open()
    const slot = await firstSlot()
    expect(await book(context(null), { start: slot.start, name: 'Ann de Vries', email: 'ann@example.org', phone: '0612345678', note: 'Knippen', locale: 'nl', elapsedMs: 9000, consent: 'Ik ga akkoord.' }, { ip: '203.0.113.9' })).toEqual({ ok: true })

    const [stored] = await test.db.select().from(appointmentsBookings)
    expect(stored).toMatchObject({ name: 'Ann de Vries', status: 'confirmed', locale: 'nl', consent: { text: 'Ik ga akkoord.' } })
    expect(stored!.ipHash).not.toContain('203.0.113.9')
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['kapper@voorbeeld.test']])
    expect(sent[0]).toMatchObject({ subject: 'Je afspraak bij Kapsalon Zuid', replyTo: 'kapper@voorbeeld.test' })
    expect(sent[1]).toMatchObject({ replyTo: 'ann@example.org' })

    // The time is gone; booking it again is refused.
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots[0]!.start).not.toBe(slot.start)
    await expect(book(context(null), { start: slot.start, name: 'Bob', email: 'bob@example.org', elapsedMs: 9000 }, { ip: null })).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('requires consent when the business says so', async () => {
    await open()
    await updatePluginSettings(context(), 'appointments', { values: { recipients: 'kapper@voorbeeld.test', requireConsent: true } })
    try {
      const slot = await firstSlot()
      expect((await listSlots(context(null), { offset: 1, days: 3 })).requireConsent).toBe(true)
      await expect(book(context(null), { start: slot.start, name: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'consent' }] })
      expect(await book(context(null), { start: slot.start, name: 'Ann', email: 'ann@example.org', elapsedMs: 9000, consent: 'Ik ga akkoord.' }, { ip: null })).toEqual({ ok: true })
    } finally {
      await updatePluginSettings(context(), 'appointments', { values: { recipients: 'kapper@voorbeeld.test', requireConsent: false } })
    }
  })

  it('lets visitors cancel their own appointment with the link from their confirmation', async () => {
    await open()
    const slot = await firstSlot()
    const visitor = Object.create(context(null), { visitorUrl: { value: 'https://example.org' } }) as ServiceContext
    await book(visitor, { start: slot.start, name: 'Ann de Vries', email: 'ann@example.org', locale: 'nl', elapsedMs: 9000 }, { ip: null })
    const [stored] = await test.db.select().from(appointmentsBookings)
    const token = cancelToken(visitor, stored!.id)!
    // The confirmation holds the link, on the visitor routes.
    expect(sent[0]!.text).toContain(`https://example.org/api/visitor/appointments/cancel?id=${stored!.id}&token=${token}`)

    expect((await cancelOwnAppointment(visitor, { id: stored!.id, token: 'wrong' })).outcome).toBe('invalid')
    expect((await cancelOwnAppointment(visitor, { id: stored!.id, token }, { look: true })).outcome).toBe('confirmed')
    sent = []
    expect((await cancelOwnAppointment(visitor, { id: stored!.id, token })).outcome).toBe('done')
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['kapper@voorbeeld.test']])
    expect(sent[1]!.text).toContain('Ann de Vries heeft de afspraak van')
    // The time is free again, and a second click says so.
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots[0]!.start).toBe(slot.start)
    expect((await cancelOwnAppointment(visitor, { id: stored!.id, token })).outcome).toBe('canceled')
    // Once it has started, the link no longer cancels.
    const later = new Date(new Date(slot.start).getTime() + 60_000)
    await test.db.update(appointmentsBookings).set({ status: 'confirmed' })
    expect((await cancelOwnAppointment(visitor, { id: stored!.id, token }, {}, later)).outcome).toBe('past')
  })

  it('drops bot bookings quietly', async () => {
    await open()
    const slot = await firstSlot()
    await book(context(null), { start: slot.start, name: 'Bot', email: 'bot@example.org', website: 'spam.example', elapsedMs: 9000 }, { ip: null })
    await book(context(null), { start: slot.start, name: 'Bot', email: 'bot@example.org', elapsedMs: 200 }, { ip: null })
    await book(context(null), { start: slot.start, name: 'Bot', email: 'bot@example.org' }, { ip: null })
    expect(await test.db.select().from(appointmentsBookings)).toHaveLength(0)
    expect(sent).toHaveLength(0)
  })

  it('uninstalls with its calendar, so a reinstall starts with every time free', async () => {
    await open()
    const slot = (await listSlots(context(null), { from: dateAfter(3), to: dateAfter(5) })).slots[0]!
    await book(context(null), { start: slot.start, name: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })
    await turnOffPlugin(context(), 'appointments', { confirm: 'appointments' })
    await uninstallPlugin(context(), 'appointments', { confirm: 'appointments' })

    expect(await test.db.select().from(tables.calendars)).toEqual([])
    expect(await test.db.select().from(tables.calendarBookings)).toEqual([])
    // The backup holds the calendar and its booking, like the plugin's own tables.
    const [backup] = await listPluginBackups(context())
    const data = await getPluginBackup(context(), backup!.id) as { tables: Record<string, unknown[]> }
    expect(data.tables.calendars).toHaveLength(1)
    expect(data.tables.calendar_bookings).toHaveLength(1)

    await open()
    expect((await listSlots(context(null), { from: dateAfter(3), to: dateAfter(5) })).slots[0]!.start).toBe(slot.start)
  })

  it('lists and cancels appointments for the business, freeing the time', async () => {
    await open()
    const slot = await firstSlot()
    await book(context(null), { start: slot.start, name: 'Ann', email: 'ann@example.org', locale: 'en', elapsedMs: 9000 }, { ip: null })
    const [appointment] = await listAppointments(context('editor'))
    expect(appointment).toMatchObject({ name: 'Ann', start: slot.start })
    await expect(listAppointments(context('ai'))).rejects.toMatchObject({ code: 'FORBIDDEN' })

    sent = []
    await cancelAppointment(context('editor'), appointment!.id)
    expect(await listAppointments(context('editor'))).toEqual([])
    expect(sent[0]).toMatchObject({ to: ['ann@example.org'], subject: 'Your appointment at Kapsalon Zuid is canceled' })
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots[0]!.start).toBe(slot.start)
  })

  it('counts today and tomorrow for the badge, lists from the start of today, and pages by the business\'s days', async () => {
    await open()
    // Monday 12 October 2026, 23:30 in Amsterdam (21:30 UTC).
    const now = new Date('2026-10-12T21:30:00Z')
    const at = (iso: string, status: 'confirmed' | 'canceled' = 'confirmed') => ({ id: crypto.randomUUID(), bookingId: crypto.randomUUID(), startsAt: new Date(iso), endsAt: new Date(new Date(iso).getTime() + 1_800_000), name: 'Ann', email: 'ann@example.org', status })
    await test.db.insert(appointmentsBookings).values([
      at('2026-10-11T21:00:00Z'), // Sunday 23:00: before today
      at('2026-10-12T07:00:00Z'), // Monday 09:00: today, already over
      at('2026-10-13T07:00:00Z'), // Tuesday 09:00: tomorrow
      at('2026-10-13T08:00:00Z', 'canceled'),
      at('2026-10-13T21:30:00Z') // Tuesday 23:30: still tomorrow
    ])
    await test.db.insert(appointmentsBookings).values(at('2026-10-13T22:30:00Z')) // Wednesday 00:30: after tomorrow

    expect(await soonCount(context('editor'), now)).toEqual({ count: 2 })
    await expect(soonCount(context('ai'), now)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    // From the start of Monday (Amsterdam), not 24 hours back.
    expect((await listAppointments(context(), {}, now)).map(item => item.start)).toEqual(['2026-10-12T07:00:00.000Z', '2026-10-13T07:00:00.000Z', '2026-10-13T21:30:00.000Z', '2026-10-13T22:30:00.000Z'])
    expect(await listAppointments(context(), { all: true }, now)).toHaveLength(5)

    // Paging: the business's today, whatever the visitor's clock; the last bookable date says when "Later" ends.
    const page = await listSlots(context(null), { offset: 7, days: 7 }, now)
    expect(page).toMatchObject({ timeZone: 'Europe/Amsterdam', from: '2026-10-19', to: '2026-10-25' })
    expect(page.lastDate > page.from).toBe(true)
  })

  it('keeps opening hours for the business only, and blocks switching off with appointments the next day', async () => {
    await open()
    expect((await getOpeningHours(context('editor'))).slotMinutes).toBe(30)
    await expect(updateOpeningHours(context('ai'), {})).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const soon = (await listSlots(context(null), { from: dateAfter(0), to: dateAfter(1) })).slots.find(slot => new Date(slot.start).getTime() < Date.now() + 24 * 3600_000)
    if (soon) {
      await book(context(null), { start: soon.start, name: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })
      const plugin = (await listPlugins(context())).find(entry => entry.name === 'appointments')!
      expect(plugin).toBeDefined()
      await expect(setPluginEnabled(context(), 'appointments', { enabled: false })).rejects.toMatchObject({ code: 'CONFLICT' })
    }
  })

  it('deletes appointments a year after they took place, never before', async () => {
    const { kinds } = await getRetention(context())
    expect(kinds.find(kind => kind.key === 'appointments.appointments')).toMatchObject({ days: 365 })
    const now = new Date()
    const at = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
    const booking = (name: string, endsAt: Date) => ({ bookingId: crypto.randomUUID(), startsAt: new Date(endsAt.getTime() - 30 * 60 * 1000), endsAt, name, email: 'x@example.org', createdAt: at(800) })
    await test.db.delete(appointmentsBookings)
    // Booked long ago for each; only the one that ended over a year ago goes.
    await test.db.insert(appointmentsBookings).values([booking('Lang geleden', at(366)), booking('Vorige maand', at(30)), booking('Straks', at(-7))])
    expect(await purgeExpired(context(), now)).toMatchObject({ 'appointments.appointments': 1 })
    expect((await test.db.select().from(appointmentsBookings)).map(row => row.name).sort()).toEqual(['Straks', 'Vorige maand'])
  })

  it('hands over and deletes the appointments of one person, freeing their upcoming time', async () => {
    const slot = await firstSlot()
    await book(context(null), { start: slot.start, name: 'Ann de Vries', email: 'Ann@example.org', elapsedMs: 9000 }, { ip: null })
    const found = await findPersonalData(context(), { email: 'ann@example.org' })
    expect(found.kinds.find(kind => kind.key === 'appointments.appointments')?.records).toMatchObject([{ name: 'Ann de Vries', start: slot.start }])
    expect((await erasePersonalData(context(), { email: 'ann@example.org' })).deleted).toMatchObject({ 'appointments.appointments': 1 })
    expect(await test.db.$count(appointmentsBookings)).toBe(0)
    // The time is free again.
    expect((await test.db.select().from(tables.calendarBookings)).map(row => row.status)).toEqual(['canceled'])
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots[0]!.start).toBe(slot.start)
  })
})
