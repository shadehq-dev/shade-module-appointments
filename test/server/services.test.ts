import { fileURLToPath } from 'node:url'
import { eq, getTableColumns } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import appointments from '../../module.ts'
import { appointmentsBookings, appointmentsLocations, appointmentsServices } from '../../server/appointments.sql.ts'
import { followLink, openLink, refreshInstalledModuleSwitch, runQueuedJobs, setModuleEnabled, tables, testInstance, updateEmailSettings, updateModuleSettings, type EmailDriver, type TestInstance } from '@shadestack/module-sdk/testing'
import { contactEmail, zonedInstant, type ServiceContext } from '@shadestack/module-sdk/server'
import { SlotsAnswer } from '../../shared/schema.ts'
import { book, cancelAppointment, joinWaitlist, listAppointments, listSlots, updateOpeningHours } from '../../server/service.ts'
import { createService, listServices, moveService, removeService, updateService } from '../../server/services.ts'

const modulesDir = fileURLToPath(new URL('../../..', import.meta.url))
const dateAfter = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
const icsOf = (message: { attachments?: { content: string }[] }) => Buffer.from(message.attachments?.[0]?.content ?? '', 'base64').toString('utf8')
const minutes = (slot: { start: string | Date, end: string | Date }) => (new Date(slot.end).getTime() - new Date(slot.start).getTime()) / 60_000
const TIME_ZONE = 'Europe/Amsterdam'

describe('services (batch BK1)', () => {
  let test: TestInstance
  let sent: Parameters<EmailDriver['send']>[0][]

  beforeAll(async () => {
    test = await testInstance([appointments], {
      modulesDir,
      site: { siteName: 'Kapsalon Zuid' },
      context: () => ({ mail: { send: async (message) => {
        sent.push(message)
      } } })
    })
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    sent = []
    await test.owner.delete(appointmentsBookings)
    await test.owner.delete(appointmentsServices)
    await test.owner.delete(appointmentsLocations)
    await test.owner.delete(tables.contacts)
    await test.owner.delete(tables.holds)
    await test.owner.delete(tables.modules)
    await refreshInstalledModuleSwitch(test.owner)
  })

  const context = (role: 'admin' | 'editor' | 'ai' | null = 'admin'): ServiceContext => test.ctx(role)
  const visitor = () => Object.create(context(null), { accountUrl: { value: 'https://example.org' } }) as ServiceContext
  const bookingRows = () => test.owner.select({ ...getTableColumns(appointmentsBookings), email: contactEmail(appointmentsBookings.contactId) }).from(appointmentsBookings)

  /** Open every day 09:00–17:00, times starting every half hour, one at a time (or `capacity`), no notice; and two services. */
  async function open(capacity = 1) {
    await updateEmailSettings(context(), { driver: 'smtp', fromName: 'Zuid', fromAddress: 'site@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await updateModuleSettings(context(), 'appointments', { values: { recipients: ['werkplaats@voorbeeld.test'] } })
    await setModuleEnabled(context(), 'appointments', { enabled: true })
    const day = [{ from: '09:00', to: '17:00' }]
    await updateOpeningHours(context(), {}, { rules: { week: [day, day, day, day, day, day, day] }, booking: { slotMinutes: 30, capacity, noticeMinutes: 0, daysAhead: 30 } })
    const tyre = await createService(context(), { name: 'Lekke band plakken', minutes: 30, price: { amount: 1750, currency: 'EUR' } })
    const service = await createService(context(), { name: 'Grote beurt', description: 'Alles nagelopen', minutes: 90, price: { amount: 10900, currency: 'EUR' } })
    return { tyre, service }
  }

  function linkIn(text: string, kind: 'confirm' | 'cancel' | 'reschedule' | 'accept'): string {
    const found = new RegExp(`https?://\\S+/api/v1/account/links\\?owner=appointments&purpose=appointment-${kind}&token=[\\w-]+`).exec(text)?.[0]
    if (!found) throw new Error(`No ${kind} link in: ${text}`)
    return found
  }

  /** Books as a visitor and confirms with the emailed link; `sent` then holds the emails sent on confirming. */
  async function booked(input: Parameters<typeof book>[1]) {
    sent = []
    await book(visitor(), input, { ip: null })
    const link = linkIn(sent.at(-1)!.text, 'confirm')
    sent = []
    expect(await followLink(visitor(), link)).toMatchObject({ status: 'closed' })
  }

  it('lets an admin add, change, order and remove services; one on a booking is archived and can be put back', async () => {
    const { tyre, service } = await open()
    expect(await listServices(context('editor'))).toMatchObject([
      { id: tyre.id, name: 'Lekke band plakken', minutes: 30, price: { amount: 1750, currency: 'EUR' }, archived: false },
      { id: service.id, name: 'Grote beurt', description: 'Alles nagelopen', minutes: 90, archived: false }
    ])
    await expect(listServices(context('ai'))).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(createService(context(), { name: 'Wiel richten', minutes: 7 })).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(createService(context(), { name: 'Wiel richten', minutes: 30, price: { amount: 2000, currency: 'USD' } })).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'price' }] })

    // Up and down the list visitors choose from; the first stays first.
    expect((await moveService(context(), service.id, { direction: 'up' })).map(entry => entry.name)).toEqual(['Grote beurt', 'Lekke band plakken'])
    expect((await moveService(context(), service.id, { direction: 'up' })).map(entry => entry.name)).toEqual(['Grote beurt', 'Lekke band plakken'])
    expect(await updateService(context(), tyre.id, { price: null, minutes: 45 })).toMatchObject({ minutes: 45, price: null })

    // Unused: deleted. On a booking: archived, gone from the site, and back again.
    const wheel = await createService(context(), { name: 'Wiel richten', minutes: 30 })
    expect(await removeService(context(), wheel.id)).toEqual({ archived: false })
    const slot = (await listSlots(context(null), { from: dateAfter(1), to: dateAfter(1), serviceId: service.id })).slots[0]!
    await booked({ start: slot.start, serviceId: service.id, fullName: 'Daan Visser', email: 'daan@example.org', elapsedMs: 9000 })
    expect(await removeService(context(), service.id)).toEqual({ archived: true })
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(1) })).services.map(entry => entry.name)).toEqual(['Lekke band plakken'])
    expect((await listServices(context())).map(entry => [entry.name, entry.archived])).toEqual([['Lekke band plakken', false], ['Grote beurt', true]])
    expect(await listAppointments(context())).toMatchObject([{ service: { id: service.id, name: 'Grote beurt' } }])
    expect(await updateService(context(), service.id, { archived: false })).toMatchObject({ archived: false })
    expect((await test.owner.select().from(tables.auditLog).where(eq(tables.auditLog.targetType, 'appointment-service'))).map(entry => entry.summary)).toContain('Archived the service Grote beurt')
  })

  it('gives free times as long as the chosen service, on the slot grid, with each service\'s price for the page (GET /slots)', async () => {
    const { tyre, service } = await open()
    const date = dateAfter(2)
    const long = await listSlots(context(null), { from: date, to: date, serviceId: service.id, locale: 'nl' })
    expect(SlotsAnswer.parse(long)).toBeTruthy()
    expect(long.serviceId).toBe(service.id)
    expect(long.slots.every(slot => minutes(slot) === 90)).toBe(true)
    // Starts every half hour; the last one still ends by closing time.
    expect(long.slots[0]!.start).toBe(zonedInstant(date, '09:00', TIME_ZONE).toISOString())
    expect(long.slots[1]!.start).toBe(zonedInstant(date, '09:30', TIME_ZONE).toISOString())
    expect(long.slots.at(-1)!.end).toBe(zonedInstant(date, '17:00', TIME_ZONE).toISOString())
    expect(long.services).toMatchObject([
      { id: tyre.id, name: 'Lekke band plakken', minutes: 30, priceText: expect.stringMatching(/^€\s17,50$/), label: expect.stringMatching(/^Lekke band plakken \(30 min, €\s17,50\)$/) },
      { id: service.id, minutes: 90, label: expect.stringMatching(/^Grote beurt \(90 min, €\s109,00\)$/) }
    ])
    // Without a choice: the first service's.
    const first = await listSlots(context(null), { from: date, to: date })
    expect(first.serviceId).toBe(tyre.id)
    expect(first.slots.every(slot => minutes(slot) === 30)).toBe(true)
  })

  it('books a service for its whole length, keeps its price as booked, and names it in the emails and the calendar file', async () => {
    const { tyre, service } = await open()
    const date = dateAfter(1)
    const [nine] = (await listSlots(context(null), { from: date, to: date, serviceId: service.id })).slots
    // With services, one must be chosen.
    await expect(book(visitor(), { start: nine!.start, fullName: 'Fenna Smit', email: 'fenna@example.org', elapsedMs: 9000 }, { ip: null })).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'serviceId' }] })
    await booked({ start: nine!.start, serviceId: service.id, fullName: 'Fenna Smit', email: 'fenna@example.org', locale: 'nl', elapsedMs: 9000 })

    const [row] = await bookingRows()
    expect(row).toMatchObject({ status: 'confirmed', serviceId: service.id, priceAmount: 10900, priceCurrency: 'EUR' })
    expect(minutes({ start: row!.startsAt, end: row!.endsAt })).toBe(90)
    // 09:00–10:30 is taken: the short service's first free time is 10:30.
    expect((await listSlots(context(null), { from: date, to: date, serviceId: tyre.id })).slots[0]!.start).toBe(zonedInstant(date, '10:30', TIME_ZONE).toISOString())

    const [confirmation, business] = sent
    expect(confirmation!.text).toMatch(/Dienst: Grote beurt, €\s109,00/)
    expect(icsOf(confirmation!)).toContain('SUMMARY:Grote beurt bij Kapsalon Zuid')
    expect(business!.to).toEqual(['werkplaats@voorbeeld.test'])
    expect(business!.text).toMatch(/Dienst: Grote beurt, €\s109,00/)

    // A later price leaves the booking's be.
    await updateService(context(), service.id, { price: { amount: 12500, currency: 'EUR' } })
    expect(await listAppointments(context())).toMatchObject([{ service: { name: 'Grote beurt' }, price: { amount: 10900, currency: 'EUR' } }])
  })

  it('counts the places most in use at one moment: a long service fits beside short ones that follow each other', async () => {
    const { tyre, service } = await open(2)
    const date = dateAfter(1)
    const at = (time: string) => zonedInstant(date, time, TIME_ZONE).toISOString()
    await booked({ start: at('09:00'), serviceId: tyre.id, fullName: 'Lotte de Wit', email: 'lotte@example.org', elapsedMs: 9000 })
    await booked({ start: at('09:30'), serviceId: tyre.id, fullName: 'Sem Bos', email: 'sem@example.org', elapsedMs: 9000 })
    // One of the two places is in use at any moment from 09:00 to 10:00: 09:00 for 90 minutes has one left.
    expect((await listSlots(context(null), { from: date, to: date, serviceId: service.id })).slots[0]).toMatchObject({ start: at('09:00'), left: 1 })
    await booked({ start: at('09:00'), serviceId: service.id, fullName: 'Fenna Smit', email: 'fenna@example.org', elapsedMs: 9000 })
    expect((await bookingRows()).filter(row => row.status === 'confirmed')).toHaveLength(3)
    // Now both are in use until 10:00, and one until 10:30.
    const short = (await listSlots(context(null), { from: date, to: date, serviceId: tyre.id })).slots
    expect(short.slice(0, 2)).toMatchObject([{ start: at('10:00'), left: 1 }, { start: at('10:30'), left: 2 }])
  })

  it('moves an appointment by its link to another time of the same length', async () => {
    const { service } = await open()
    const date = dateAfter(2)
    const [first] = (await listSlots(context(null), { from: date, to: date, serviceId: service.id })).slots
    await booked({ start: first!.start, serviceId: service.id, fullName: 'Ruben Mulder', email: 'ruben@example.org', locale: 'en', elapsedMs: 9000 })
    const move = linkIn(sent[0]!.text, 'reschedule')
    const options = (await openLink(visitor(), move)).action!.choose!.options
    // Times of 90 minutes, none overlapping its own (only one fits at a time).
    const later = options.find(option => Date.parse(option.value) >= Date.parse(first!.start) + 90 * 60_000)!
    expect(await followLink(visitor(), move, later.value)).toMatchObject({ status: 'closed', text: [expect.stringContaining('is moved to')] })
    const [row] = await bookingRows()
    expect(row!.startsAt.toISOString()).toBe(later.value)
    expect(minutes({ start: row!.startsAt, end: row!.endsAt })).toBe(90)
  })

  it('offers a longer time waited for when a shorter booking inside it is cancelled (SHADE\'s waitlists match one range)', async () => {
    const { tyre, service } = await open()
    const date = dateAfter(1)
    const [, half] = (await listSlots(context(null), { from: date, to: date, serviceId: tyre.id })).slots
    await booked({ start: half!.start, serviceId: tyre.id, fullName: 'Lotte de Wit', email: 'lotte@example.org', elapsedMs: 9000 })
    // 09:00 for 90 minutes overlaps 09:30: full, so Sem waits in line for it.
    const nine = zonedInstant(date, '09:00', TIME_ZONE).toISOString()
    expect((await listSlots(context(null), { from: date, to: date, serviceId: service.id })).slots.map(slot => slot.start)).not.toContain(nine)
    expect(await joinWaitlist(context(null), { start: nine, serviceId: service.id, fullName: 'Sem Bos', email: 'sem@example.org', locale: 'nl', elapsedMs: 9000 }, { ip: null })).toEqual({ ok: true })
    expect((await bookingRows()).find(entry => entry.status === 'waiting')).toMatchObject({ serviceId: service.id, priceAmount: 10900 })

    await cancelAppointment(context(), (await bookingRows()).find(entry => entry.email === 'lotte@example.org')!.id)
    sent = []
    await runQueuedJobs(context())
    const offer = sent.find(message => message.to.includes('sem@example.org'))
    expect(offer).toBeDefined()
    expect(await followLink(context(null), linkIn(offer!.text, 'accept'))).toMatchObject({ status: 'closed', text: [expect.stringContaining('staat vast')] })
    const sem = (await bookingRows()).find(entry => entry.email === 'sem@example.org')!
    expect(sem).toMatchObject({ status: 'confirmed', serviceId: service.id })
    expect(minutes({ start: sem.startsAt, end: sem.endsAt })).toBe(90)
  })
})
