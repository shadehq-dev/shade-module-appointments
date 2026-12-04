import { fileURLToPath } from 'node:url'
import { and, desc, eq, getTableColumns, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import appointments from '../../module.ts'
import { appointmentsBookings, appointmentsLocations } from '../../server/appointments.sql.ts'
import { routes } from '../../server/routes.ts'
import {
  erasePersonalData,
  findPersonalData,
  getModuleBackup,
  getRetention,
  listModuleBackups,
  listInstalledModules,
  purgeExpired,
  refreshInstalledModuleSwitch,
  runQueuedJobs,
  sendDueNotifications,
  setModuleEnabled,
  tables,
  turnOffModule,
  uninstallModule,
  updateEmailSettings,
  updateModuleSettings
} from '@shadestack/module-sdk/testing'
import { contactEmail, findOrAddContact, hasCapability, localParts, readSiteSettings, SYSTEM_ACTOR_ID, visitorKey, withDb, zonedInstant, type ModuleAccount, type ServiceContext } from '@shadestack/module-sdk/server'
import {
  followLink,
  openLink,
  testInstance,
  accountRouteContext,
  type EmailDriver,
  type TestInstance
} from '@shadestack/module-sdk/testing'
import { SlotsAnswer } from '../../shared/schema.ts'
import { ANNOUNCE_SCOPE } from '../../server/sockets.ts'
import { formatDateRange } from '@shadestack/module-sdk/shared'
import {
  book,
  cancelAppointment,
  joinWaitlist,
  cancelOwnAppointment,
  changeHost,
  confirmOwnAppointment,
  createLocation,
  deleteLocation,
  getOpeningHours,
  contactAppointments,
  listAppointments,
  listLocations,
  listSlots,
  myAppointments,
  myCancel,
  soonAppointments,
  soonCount,
  hostAppointments,
  hostCancel,
  hostLocations,
  updateOpeningHours,
  useBusinessHours
} from '../../server/service.ts'

const modulesDir = fileURLToPath(new URL('../../..', import.meta.url))
const dateAfter = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
/** The text of an email's `.ics` attachment. */
const icsOf = (message: { attachments?: { content: string }[] }) => Buffer.from(message.attachments?.[0]?.content ?? '', 'base64').toString('utf8')

describe('appointments', () => {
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
    await test.owner.delete(appointmentsLocations)
    await test.owner.delete(tables.termsAcceptances)
    await test.owner.delete(tables.contacts)
    await test.owner.delete(tables.accounts)
    await test.owner.delete(tables.notificationMethodChoices)
    await test.owner.delete(tables.holds)
    await test.owner.delete(tables.plugins)
    await refreshInstalledModuleSwitch(test.owner)
  })

  // As core calls the module: its code reads its own settings only on such a context (decision 0011).
  const context = (role: 'admin' | 'editor' | 'ai' | null = 'admin'): ServiceContext => test.ctx(role)

  /** Open every day 09:00–17:00 in half hours, one at a time, no notice. */
  async function open() {
    await updateEmailSettings(context(), { driver: 'smtp', fromName: 'Zuid', fromAddress: 'site@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await updateModuleSettings(context(), 'appointments', { values: { recipients: ['kapper@voorbeeld.test'] } })
    await setModuleEnabled(context(), 'appointments', { enabled: true })
    const day = [{ from: '09:00', to: '17:00' }]
    await updateOpeningHours(context(), {}, { rules: { week: [day, day, day, day, day, day, day] }, booking: { slotMinutes: 30, capacity: 1, noticeMinutes: 0, daysAhead: 30 } })
  }

  // A booking's address is its contact's (SHADE decision 0002 point 24).
  const bookingEmail = contactEmail(appointmentsBookings.contactId)
  const bookingRows = () => test.owner.select({ ...getTableColumns(appointmentsBookings), email: bookingEmail }).from(appointmentsBookings)
  const firstSlot = async () => (await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots[0]!

  /**
   * Books as a visitor and confirms with the link from the email, as the visitor does (security review S5); `sent`
   * then holds the emails sent on confirming.
   */
  async function booked(ctx: ServiceContext, input: Parameters<typeof book>[1], meta: { ip: string | null }) {
    sent = []
    const answer = await book(ctx, input, meta)
    if (!sent.length) throw new Error('No confirmation email was sent')
    const link = linkIn(sent.at(-1)!.text, 'confirm')
    sent = []
    expect(await followLink(ctx, link)).toMatchObject({ status: 'closed', text: [expect.stringMatching(/staat vast|is booked/)] })
    return answer
  }

  /**
   * A visitor's link in a message (SHADE's signed link, decision 0002 point 21.8): on SHADE's link page, as the test
   * instance has no frontend with a links page.
   */
  function linkIn(text: string, kind: 'confirm' | 'cancel' | 'reschedule' | 'accept'): string {
    const found = new RegExp(`https?://\\S+/api/v1/account/links\\?owner=appointments&purpose=appointment-${kind}&token=[\\w-]+`).exec(text)?.[0]
    if (!found) throw new Error(`No ${kind} link in: ${text}`)
    return found
  }

  it('keeps the booking when the free times cannot be announced, and says so in the error log as a warning, once as a group', async () => {
    // The test instance has no two-way connections (no Redis): every announcement fails at once.
    await test.owner.delete(tables.errorLog)
    await open()
    const [first, second] = (await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots
    for (const [slot, email] of [[first!, 'ann@example.org'], [second!, 'bob@example.org']] as const) {
      expect(await booked(context(null), { start: slot.start, fullName: 'Ann de Vries', email, phone: '0612345678', note: '', locale: 'nl', elapsedMs: 9000, consent: 'Ik ga akkoord.' }, { ip: '203.0.113.9' })).toEqual({ ok: true })
    }
    expect(await test.owner.select().from(appointmentsBookings).where(eq(appointmentsBookings.status, 'confirmed'))).toHaveLength(2)
    const logged = await test.owner.select().from(tables.errorLog).where(eq(tables.errorLog.scope, ANNOUNCE_SCOPE))
    // One group per place a booking is announced from, its repeats counted: two bookings, one group of two.
    expect(logged).toMatchObject([{ source: 'package:appointments', plugin: 'appointments', level: 'warning', count: 2 }])
    expect(logged[0]!.message).toMatch(/^Live free times could not be announced, the booking is kept: /)
  })

  it('sends the booking confirmation in the wording an admin edited on the Messages screen, still with the .ics (SHADE decision 0013 point 25)', async () => {
    await test.owner.insert(tables.emailTemplates).values({ template: 'appointments.booking-confirmation', language: 'en', subject: 'See you at {siteName}', body: 'Hi {name}, you are booked:\n\n{when}\n\n{cancel}' })
    try {
      await open()
      const slot = await firstSlot()
      await booked(context(null), { start: slot.start, fullName: 'Ann de Vries', email: 'ann@example.org', phone: '0612345678', note: '', locale: 'en', elapsedMs: 9000, consent: 'I agree.' }, { ip: '203.0.113.9' })
      expect(sent[0]).toMatchObject({ to: ['ann@example.org'], subject: 'See you at Kapsalon Zuid' })
      expect(sent[0]!.text).toMatch(/^Hi Ann de Vries, you are booked:\n\n.+\n\nCan't make it\?/)
      expect(sent[0]!.text).not.toContain('Open the attached file')
      expect(sent[0]!.attachments).toEqual([expect.objectContaining({ filename: 'appointment.ics', contentType: 'text/calendar' })])
      expect(icsOf(sent[0]!)).toContain('METHOD:PUBLISH\r\n')
    } finally {
      await test.owner.delete(tables.emailTemplates)
    }
  })

  it('books a free time, emails the visitor and the business, and takes the time', async () => {
    await open()
    const slot = await firstSlot()
    expect(await booked(context(null), { start: slot.start, fullName: 'Ann de Vries', email: 'ann@example.org', phone: '0612345678', note: 'Knippen', locale: 'nl', elapsedMs: 9000, consent: 'Ik ga akkoord.' }, { ip: '203.0.113.9' })).toEqual({ ok: true })

    const [stored] = await test.owner.select().from(appointmentsBookings)
    expect(stored).toMatchObject({ name: 'Ann de Vries', status: 'confirmed', locale: 'nl', consent: { text: 'Ik ga akkoord.' } })
    // The address as a key for bookings alone (SHADE's visitor keys), never the address or a key another purpose shares.
    expect(stored!.ipHash).toBe(visitorKey(context(), 'appointments.bookings', '203.0.113.9'))
    expect(stored!.ipHash).not.toBe(context().vault!.hash('203.0.113.9'))
    expect(stored!.ipHash).not.toContain('203.0.113.9')
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['kapper@voorbeeld.test']])
    expect(sent[0]).toMatchObject({ subject: 'Je afspraak bij Kapsalon Zuid', replyTo: 'kapper@voorbeeld.test' })
    expect(sent[1]).toMatchObject({ replyTo: 'ann@example.org' })
    // The visitor's comes with the appointment for their calendar (BK5); the business's without.
    expect(sent[0]!.attachments).toEqual([expect.objectContaining({ filename: 'afspraak.ics', contentType: 'text/calendar' })])
    const calendar = icsOf(sent[0]!)
    expect(calendar).toContain('METHOD:PUBLISH\r\n')
    expect(calendar).toContain(`UID:${stored!.id}\r\n`)
    expect(calendar).toContain(`DTSTART:${slot.start.replace(/[-:]/g, '').replace(/\.\d{3}/, '')}\r\n`)
    expect(calendar).not.toContain('Knippen')
    expect(sent[1]!.attachments).toBeUndefined()

    // The time is gone; booking it again is refused.
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots[0]!.start).not.toBe(slot.start)
    await expect(book(context(null), { start: slot.start, fullName: 'Bob', email: 'bob@example.org', elapsedMs: 9000 }, { ip: null })).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('holds no time until the visitor confirms with the link in the email; then emails both and takes the time (security review S5)', async () => {
    await open()
    await test.owner.delete(tables.notifications)
    const slot = (await listSlots(context(null), { from: dateAfter(3), to: dateAfter(4) })).slots[0]!
    const visitor = Object.create(context(null), { accountUrl: { value: 'https://example.org' } }) as ServiceContext
    expect(await book(visitor, { start: slot.start, fullName: 'Mallory <a href="https://evil.example">win</a>', email: 'ann@example.org', locale: 'nl', elapsedMs: 9000 }, { ip: null })).toEqual({ ok: true })

    // Pending: no time held, nothing for the business, no reminder, not listed.
    const [stored] = await test.owner.select().from(appointmentsBookings)
    expect(stored).toMatchObject({ status: 'pending', holdId: null })
    expect((await listSlots(context(null), { from: dateAfter(3), to: dateAfter(4) })).slots[0]!.start).toBe(slot.start)
    expect(await listAppointments(context('editor'), { all: true })).toEqual([])
    expect(await test.owner.select().from(tables.notifications)).toEqual([])
    // Only the visitor's email, with the link, and without the name typed in the form.
    expect(sent.map(message => message.to)).toEqual([['ann@example.org']])
    expect(sent[0]!.subject).toBe('Bevestig je afspraak bij Kapsalon Zuid')
    const confirm = linkIn(sent[0]!.text, 'confirm')
    expect(confirm.startsWith('https://example.org/api/v1/account/links?owner=appointments&purpose=appointment-confirm&token=')).toBe(true)
    expect(sent[0]!.text).not.toContain('Mallory')
    expect(sent[0]!.text).not.toContain('evil.example')

    // A wrong token, another purpose's token, then a look (the page with the button), then the confirmation.
    expect(await openLink(visitor, confirm.replace(/token=[\w-]+/, 'token=wrong'))).toMatchObject({ status: 'invalid' })
    expect(await openLink(visitor, confirm.replace('appointment-confirm', 'appointment-cancel'))).toMatchObject({ status: 'invalid' })
    expect(await openLink(visitor, confirm)).toMatchObject({ status: 'open', language: 'nl', title: 'Afspraak bevestigen', action: { button: 'Afspraak bevestigen' } })
    // Booking proves nothing about the address; following the link does, and SHADE confirms its contact (decision 0002).
    const contactOf = async () => (await test.owner.select().from(tables.contacts).where(eq(tables.contacts.id, stored!.contactId)))[0]!
    expect((await contactOf()).confirmedAt).toBeNull()
    sent = []
    expect(await followLink(visitor, confirm)).toMatchObject({ status: 'closed', text: [expect.stringContaining('staat vast')] })
    const [confirmed] = await test.owner.select().from(appointmentsBookings)
    expect(confirmed).toMatchObject({ status: 'confirmed', holdId: expect.any(String) })
    expect(await contactOf()).toMatchObject({ email: 'ann@example.org', confirmedAt: expect.any(Date), accountId: null })
    expect((await listSlots(context(null), { from: dateAfter(3), to: dateAfter(4) })).slots[0]!.start).not.toBe(slot.start)
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['kapper@voorbeeld.test']])
    // The confirmation carries the links to move or cancel it.
    expect(await openLink(visitor, linkIn(sent[0]!.text, 'cancel'))).toMatchObject({ status: 'open', title: 'Afspraak annuleren' })
    expect(await openLink(visitor, linkIn(sent[0]!.text, 'reschedule'))).toMatchObject({ status: 'open', title: 'Afspraak verzetten' })
    expect(await test.owner.select().from(tables.notifications)).toMatchObject([{ key: `reminder:${stored!.id}`, status: 'scheduled' }])
    expect(await listAppointments(context('editor'))).toMatchObject([{ id: stored!.id, status: 'confirmed' }])
    // The link is used: a second look and a second click say it is confirmed already, without emailing again.
    sent = []
    expect(await openLink(visitor, confirm)).toMatchObject({ status: 'closed', text: ['Deze afspraak is al bevestigd.'] })
    expect(await followLink(visitor, confirm)).toMatchObject({ status: 'closed', text: ['Deze afspraak is al bevestigd.'] })
    expect(sent).toEqual([])
  })

  it('puts a visitor in line for a full time, offers it by email when it comes free, and books it when they accept (SHADE\'s holds, decision 0002 point 21.5)', async () => {
    await open()
    const slot = await firstSlot()
    await booked(context(null), { start: slot.start, fullName: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })
    // The booked time is full: the slots answer lists it apart, by its day, for a waitlist to offer.
    const answer = await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })
    expect(answer.slots.map(entry => entry.start)).not.toContain(slot.start)
    expect(answer.full).toEqual([{ id: slot.start, date: dateAfter(1), start: slot.start, end: slot.end }])
    // A free time has no line: it is booked.
    const free = await firstSlot()
    await expect(joinWaitlist(context(null), { start: free.start, fullName: 'Bob', email: 'bob@example.org', elapsedMs: 9000 }, { ip: null })).rejects.toMatchObject({ code: 'CONFLICT', key: 'appointments.errors.timeFree' })
    sent = []
    const wait = () => joinWaitlist(context(null), { start: slot.start, fullName: 'Bob', email: 'bob@example.org', locale: 'nl', elapsedMs: 9000 }, { ip: null })
    expect(await wait()).toEqual({ ok: true })
    expect(await wait()).toEqual({ ok: true })
    // One place in line, nothing emailed yet, and no appointment for the business.
    expect((await bookingRows()).filter(row => row.status === 'waiting')).toHaveLength(1)
    expect(sent).toEqual([])
    expect(await listAppointments(context('editor'), { all: true })).toHaveLength(1)

    // Ann's appointment is cancelled: the time comes free, and Bob is offered it, held for him.
    const ann = (await bookingRows()).find(row => row.email === 'ann@example.org')!
    await cancelAppointment(context(), ann.id)
    sent = []
    await runQueuedJobs(context())
    const offer = sent.find(message => message.to.includes('bob@example.org'))!
    expect(offer.subject).toBe('Een tijd waarop je wachtte bij Kapsalon Zuid is vrij')
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots.map(entry => entry.start)).not.toContain(slot.start)
    const accept = linkIn(offer.text, 'accept')
    expect(await openLink(context(null), accept)).toMatchObject({ status: 'open', title: 'Aangeboden tijd boeken' })
    sent = []
    expect(await followLink(context(null), accept)).toMatchObject({ status: 'closed', text: [expect.stringContaining('staat vast')] })
    expect((await bookingRows()).find(row => row.email === 'bob@example.org')).toMatchObject({ status: 'confirmed', holdId: expect.any(String) })
    expect(sent.map(message => message.to)).toEqual([['bob@example.org'], ['kapper@voorbeeld.test']])
    // Used: a second click books nothing again.
    expect(await followLink(context(null), accept)).toMatchObject({ status: 'closed', text: ['Deze afspraak staat al vast.'] })
  })

  it('gives a location its own opening hours, booking rules and places, and lets it follow the business\'s again (Dimitri, 18 November 2026)', async () => {
    await open()
    const noord = await createLocation(context(), { name: 'Noord' })
    const zuid = await createLocation(context(), { name: 'Zuid' })
    // Noord follows the business's hours and rules until it is given its own.
    expect(await getOpeningHours(context(), { locationId: noord.id })).toMatchObject({ own: false, rulesUpdatedAt: null, bookingUpdatedAt: null, booking: { slotMinutes: 30 } })
    const afternoon = [{ from: '13:00', to: '15:00' }]
    await updateOpeningHours(context(), { locationId: noord.id }, { rules: { week: Array.from({ length: 7 }, () => afternoon), baseUpdatedAt: null }, booking: { slotMinutes: 60, capacity: 1, noticeMinutes: 0, daysAhead: 30, baseUpdatedAt: null } })
    expect(await getOpeningHours(context(), { locationId: noord.id })).toMatchObject({ own: true, booking: { slotMinutes: 60 } })
    const slotsAt = async (locationId: string) => (await listSlots(context(null), { from: dateAfter(2), to: dateAfter(2), locationId })).slots
    const noordSlots = await slotsAt(noord.id)
    expect(noordSlots.map(slot => (Date.parse(slot.end) - Date.parse(slot.start)) / 60_000)).toEqual([60, 60])
    expect(await slotsAt(zuid.id)).toHaveLength(16)
    // A booking at Noord takes Noord's place, not Zuid's at the same time.
    await booked(context(null), { start: noordSlots[0]!.start, fullName: 'Ann', email: 'ann@example.org', locationId: noord.id, elapsedMs: 9000 }, { ip: null })
    expect(await slotsAt(noord.id)).toHaveLength(1)
    expect((await slotsAt(zuid.id)).map(slot => slot.start)).toContain(noordSlots[0]!.start)
    // It follows the business's again: its own go.
    await useBusinessHours(context(), { locationId: noord.id })
    expect(await getOpeningHours(context(), { locationId: noord.id })).toMatchObject({ own: false, booking: { slotMinutes: 30 } })
    await expect(useBusinessHours(context(), {})).rejects.toMatchObject({ code: 'VALIDATION' })
  })

  it('tells a visitor whose time was taken meanwhile to book again, and lets a link run out after an hour (security review S5)', async () => {
    await open()
    const slot = await firstSlot()
    sent = []
    await book(context(null), { start: slot.start, fullName: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })
    await book(context(null), { start: slot.start, fullName: 'Bob', email: 'bob@example.org', elapsedMs: 9000 }, { ip: null })
    const [annLink, bobLink] = sent.map(message => linkIn(message.text, 'confirm'))
    const rows = await bookingRows()
    const ann = rows.find(row => row.email === 'ann@example.org')!
    expect(await followLink(context(null), bobLink!)).toMatchObject({ status: 'closed' })
    sent = []
    expect(await followLink(context(null), annLink!)).toMatchObject({ status: 'closed', text: [expect.stringContaining('niet meer vrij')] })
    expect(sent).toEqual([])
    expect((await test.owner.select().from(appointmentsBookings).where(eq(appointmentsBookings.id, ann.id)))[0]).toMatchObject({ status: 'pending', holdId: null })

    // A booking older than an hour can no longer be confirmed (its link says so for a day); the retention job removes it.
    const next = await firstSlot()
    sent = []
    await book(context(null), { start: next.start, fullName: 'Cas', email: 'cas@example.org', elapsedMs: 9000 }, { ip: null })
    const casLink = linkIn(sent[0]!.text, 'confirm')
    const [cas] = await bookingRows().where(eq(bookingEmail, 'cas@example.org'))
    const later = new Date(cas!.createdAt.getTime() + 61 * 60_000)
    await test.owner.update(appointmentsBookings).set({ createdAt: new Date(cas!.createdAt.getTime() - 61 * 60_000) }).where(eq(appointmentsBookings.id, cas!.id))
    expect(await followLink(context(null), casLink)).toMatchObject({ status: 'closed', text: [expect.stringContaining('verlopen')] })
    await test.owner.update(appointmentsBookings).set({ createdAt: cas!.createdAt }).where(eq(appointmentsBookings.id, cas!.id))
    expect((await firstSlot()).start).toBe(next.start)
    await purgeExpired(context(), new Date(cas!.createdAt.getTime() + 59 * 60_000))
    expect((await bookingRows()).map(row => row.email).sort()).toEqual(['ann@example.org', 'bob@example.org', 'cas@example.org'])
    await purgeExpired(context(), later)
    expect((await bookingRows()).map(row => row.email)).toEqual(['bob@example.org'])
  })

  it('takes guest bookings with accounts off: its accounts capability is optional, and off (SHADE decision 0011)', async () => {
    expect(appointments.capabilities?.accounts).toEqual({ need: 'optional' })
    // Switched on although accounts are off: only email has to be set up.
    await open()
    expect(await hasCapability(context(null), 'accounts')).toBe(false)
    const slot = await firstSlot()
    expect(await booked(context(null), { start: slot.start, fullName: 'Gast', email: 'gast@example.org', locale: 'nl', elapsedMs: 9000, consent: 'Ik ga akkoord.' }, { ip: '203.0.113.12' })).toEqual({ ok: true })
  })

  it('gives a page the free times per day, as `GET /slots` says it answers (SHADE decision 0015)', async () => {
    await open()
    const slots = await listSlots(context(null), { offset: 1, days: 3 })
    const parsed = SlotsAnswer.safeParse(slots)
    expect(parsed.error?.issues ?? []).toEqual([])
    expect(slots.days).toHaveLength(3)
    expect(slots.days[0]).toMatchObject({ id: slots.from, date: slots.from })
    expect(slots.days[0]!.times[0]).toEqual({ id: slots.slots[0]!.start, start: slots.slots[0]!.start })
    expect(slots).toMatchObject({ earlier: true, later: true })
    expect((await listSlots(context(null), { offset: 0, days: 60 }))).toMatchObject({ earlier: false, later: false })
  })

  it('requires consent when the business says so', async () => {
    await open()
    await updateModuleSettings(context(), 'appointments', { values: { recipients: ['kapper@voorbeeld.test'], requireConsent: true } })
    try {
      const slot = await firstSlot()
      expect((await listSlots(context(null), { offset: 1, days: 3 })).requireConsent).toBe(true)
      await expect(book(context(null), { start: slot.start, fullName: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'consent' }] })
      expect(await booked(context(null), { start: slot.start, fullName: 'Ann', email: 'ann@example.org', elapsedMs: 9000, consent: 'Ik ga akkoord dat mijn gegevens voor deze afspraak worden gebruikt.' }, { ip: null })).toEqual({ ok: true })
      // Kept as proof by SHADE's terms acceptance (decision 0002 point 21.11): no sale, so no right of withdrawal.
      const accepted = await test.owner.select().from(tables.termsAcceptances).where(eq(tables.termsAcceptances.owner, 'appointments'))
      expect(accepted).toMatchObject([{ terms: 'booking', text: 'Ik ga akkoord dat mijn gegevens voor deze afspraak worden gebruikt.', subjectType: 'appointment', withdrawal: 'none' }])
    } finally {
      await updateModuleSettings(context(), 'appointments', { values: { recipients: ['kapper@voorbeeld.test'], requireConsent: false } })
    }
  })

  it('asks for the business\'s own consent text in the page\'s language, and keeps only a text it set (security review S9)', async () => {
    await open()
    const consent = (consentTexts?: { language: string, text: string }[]) => updateModuleSettings(context(), 'appointments', { values: { recipients: ['kapper@voorbeeld.test'], requireConsent: true, ...(consentTexts ? { consentTexts } : {}) } })
    try {
      // The module's own text in the site's languages (this site has Dutch only: any page gets it).
      await consent()
      expect((await listSlots(context(null), { offset: 1, days: 1, locale: 'nl' })).consentText).toBe('Ik ga akkoord dat mijn gegevens voor deze afspraak worden gebruikt.')
      expect((await listSlots(context(null), { offset: 1, days: 1, locale: 'en' })).consentText).toBe('Ik ga akkoord dat mijn gegevens voor deze afspraak worden gebruikt.')
      // The business's own, in each language; a page in another language gets the site's default language's.
      await consent([{ language: 'nl', text: 'Kapsalon Zuid mag mijn gegevens gebruiken.' }, { language: 'en', text: 'Kapsalon Zuid may use my details.' }])
      expect((await listSlots(context(null), { offset: 1, days: 1, locale: 'en-GB' })).consentText).toBe('Kapsalon Zuid may use my details.')
      expect((await listSlots(context(null), { offset: 1, days: 1, locale: 'de' })).consentText).toBe('Kapsalon Zuid mag mijn gegevens gebruiken.')
      // Any of its languages is taken; another text is refused, and the business's text is kept.
      const slot = await firstSlot()
      const input = { start: slot.start, fullName: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }
      await expect(book(context(null), { ...input, consent: 'Ik ga akkoord met wat ik zelf schrijf.' }, { ip: null })).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'consent' }] })
      await expect(book(context(null), { ...input, consent: 'Ik ga akkoord dat mijn gegevens voor deze afspraak worden gebruikt.' }, { ip: null })).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'consent' }] })
      await book(context(null), { ...input, consent: ' Kapsalon Zuid may use my details. ' }, { ip: null })
      expect((await test.owner.select().from(appointmentsBookings))[0]!.consent).toMatchObject({ text: 'Kapsalon Zuid may use my details.' })
    } finally {
      await updateModuleSettings(context(), 'appointments', { values: { recipients: ['kapper@voorbeeld.test'], requireConsent: false } })
    }
  })

  it('lets visitors cancel their own appointment with the link from their confirmation', async () => {
    await open()
    const slot = await firstSlot()
    const visitor = Object.create(context(null), { accountUrl: { value: 'https://example.org' } }) as ServiceContext
    sent = []
    await book(visitor, { start: slot.start, fullName: 'Ann de Vries', email: 'ann@example.org', locale: 'nl', elapsedMs: 9000 }, { ip: null })
    const confirm = linkIn(sent[0]!.text, 'confirm')
    // A pending booking was never sent a cancel link; one made for it would not work either.
    sent = []
    await followLink(visitor, confirm)
    const cancel = linkIn(sent[0]!.text, 'cancel')

    // A link that does not work answers in the site's language: nothing tells which the visitor booked in.
    expect(await openLink(visitor, cancel.replace(/token=[\w-]+/, 'token=wrong'))).toMatchObject({ status: 'invalid', language: (await readSiteSettings(test.owner)).languages.default })
    expect(await openLink(visitor, cancel)).toMatchObject({ status: 'open', action: { button: 'Afspraak annuleren' } })
    sent = []
    expect(await followLink(visitor, cancel)).toMatchObject({ status: 'closed', text: [expect.stringContaining('is geannuleerd')] })
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['kapper@voorbeeld.test']])
    expect(sent[1]!.text).toContain('Ann de Vries heeft de afspraak van')
    // The time is free again, and a second click says so.
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots[0]!.start).toBe(slot.start)
    expect(await followLink(visitor, cancel)).toMatchObject({ status: 'closed', text: ['Deze afspraak is al geannuleerd.'] })
  })

  it('stops cancelling once the appointment has started', async () => {
    await open()
    const slot = await firstSlot()
    const visitor = Object.create(context(null), { accountUrl: { value: 'https://example.org' } }) as ServiceContext
    sent = []
    await book(visitor, { start: slot.start, fullName: 'Ann', email: 'ann@example.org', locale: 'en', elapsedMs: 9000 }, { ip: null })
    const confirm = linkIn(sent[0]!.text, 'confirm')
    sent = []
    await followLink(visitor, confirm)
    const cancel = linkIn(sent[0]!.text, 'cancel')
    await test.owner.update(appointmentsBookings).set({ startsAt: new Date(Date.now() - 60_000) })
    expect(await followLink(visitor, cancel)).toMatchObject({ status: 'closed', text: [expect.stringContaining('has started')] })
    expect((await bookingRows())[0]).toMatchObject({ status: 'confirmed' })
  })

  it('lets visitors move their own appointment to another free time with the link, once, and both sides hear of it', async () => {
    await open()
    const [first, second] = (await listSlots(context(null), { from: dateAfter(2), to: dateAfter(3) })).slots
    const visitor = Object.create(context(null), { accountUrl: { value: 'https://example.org' } }) as ServiceContext
    sent = []
    await book(visitor, { start: first!.start, fullName: 'Ann de Vries', email: 'ann@example.org', locale: 'en', elapsedMs: 9000 }, { ip: null })
    const confirm = linkIn(sent[0]!.text, 'confirm')
    sent = []
    await followLink(visitor, confirm)
    const move = linkIn(sent[0]!.text, 'reschedule')
    const cancel = linkIn(sent[0]!.text, 'cancel')

    // The page offers the free times of the next two weeks, the current one left out.
    const view = await openLink(visitor, move)
    expect(view).toMatchObject({ status: 'open', title: 'Move appointment', action: { button: 'Move appointment', choose: { legend: 'New time' } } })
    const options = view.action!.choose!.options
    expect(options.some(option => option.value === first!.start)).toBe(false)
    expect(options).toContainEqual({ value: second!.start, label: formatDateRange(second!.start, second!.end, 'en', { timeZone: 'Europe/Amsterdam' }) })
    // A time that is not free is refused, and the link still works.
    expect(await followLink(visitor, move, '2000-01-01T09:00:00.000Z')).toMatchObject({ status: 'closed', text: [expect.stringContaining('just taken')] })

    sent = []
    expect(await followLink(visitor, move, second!.start)).toMatchObject({ status: 'closed', text: [expect.stringContaining('is moved to')] })
    const [moved] = await bookingRows()
    expect(moved).toMatchObject({ status: 'confirmed', startsAt: new Date(second!.start) })
    // The old time is free again, the new one taken, and the reminder follows the new time.
    const free = (await listSlots(context(null), { from: dateAfter(2), to: dateAfter(3) })).slots.map(slot => slot.start)
    expect(free).toContain(first!.start)
    expect(free).not.toContain(second!.start)
    expect((await test.owner.select().from(tables.notifications).where(eq(tables.notifications.key, `reminder:${moved!.id}`)))[0]!.sendAt.getTime()).toBe(new Date(second!.start).getTime() - 24 * 60 * 60_000)
    // The visitor gets the new time with new links and the calendar file; the business hears what moved where.
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['kapper@voorbeeld.test']])
    expect(sent[0]!.text).toContain(formatDateRange(second!.start, second!.end, 'en', { timeZone: 'Europe/Amsterdam' }))
    expect(icsOf(sent[0]!)).toContain('METHOD:PUBLISH\r\n')
    expect(sent[1]!.text).toContain('Ann de Vries heeft de afspraak van')
    expect(await openLink(visitor, linkIn(sent[0]!.text, 'reschedule'))).toMatchObject({ status: 'open' })
    // The link moved it once; the old cancel link still cancels the moved appointment.
    expect(await openLink(visitor, move)).toMatchObject({ status: 'closed', text: [expect.stringContaining('used already')] })
    expect(await followLink(visitor, cancel)).toMatchObject({ status: 'closed', text: [expect.stringContaining('is cancelled')] })
    expect(await openLink(visitor, linkIn(sent[0]!.text, 'reschedule'))).toMatchObject({ status: 'closed', text: ['This appointment is cancelled.'] })
  })

  it('drops bot bookings quietly', async () => {
    await open()
    const slot = await firstSlot()
    await book(context(null), { start: slot.start, fullName: 'Bot', email: 'bot@example.org', website: 'spam.example', elapsedMs: 9000 }, { ip: null })
    await book(context(null), { start: slot.start, fullName: 'Bot', email: 'bot@example.org', elapsedMs: 200 }, { ip: null })
    await book(context(null), { start: slot.start, fullName: 'Bot', email: 'bot@example.org' }, { ip: null })
    expect(await test.owner.select().from(appointmentsBookings)).toHaveLength(0)
    expect(sent).toHaveLength(0)
  })

  it('uninstalls with its holds and opening hours, so a reinstall starts with every time free', async () => {
    await open()
    const slot = (await listSlots(context(null), { from: dateAfter(3), to: dateAfter(5) })).slots[0]!
    await booked(context(null), { start: slot.start, fullName: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })
    await turnOffModule(context(), 'appointments', {})
    await uninstallModule(context(), 'appointments', { confirm: 'appointments' })

    expect(await test.owner.select().from(tables.timeRules)).toEqual([])
    expect(await test.owner.select().from(tables.holds)).toEqual([])
    // The backup holds its opening hours and the appointment's hold, like the module's own tables.
    const [backup] = await listModuleBackups(context())
    const data = await getModuleBackup(context(), backup!.id) as { tables: Record<string, unknown[]> }
    expect(data.tables.time_rules).toHaveLength(1)
    expect(data.tables.holds).toHaveLength(1)

    await open()
    expect((await listSlots(context(null), { from: dateAfter(3), to: dateAfter(5) })).slots[0]!.start).toBe(slot.start)
  })

  it('plans a reminder with each booking, sends it a day before, and calls it off when the appointment is cancelled', async () => {
    await open()
    const reminders = () => test.owner.select().from(tables.notifications).where(eq(tables.notifications.plugin, 'appointments'))
    await test.owner.delete(tables.notifications)
    // Three days ahead: its reminder, a day before, is still to come at any time of day.
    const slot = (await listSlots(context(null), { from: dateAfter(3), to: dateAfter(4) })).slots[0]!
    const visitor = Object.create(context(null), { accountUrl: { value: 'https://example.org' } }) as ServiceContext
    await booked(visitor, { start: slot.start, fullName: 'Ann de Vries', email: 'ann@example.org', locale: 'nl', elapsedMs: 9000 }, { ip: null })
    const [stored] = await test.owner.select().from(appointmentsBookings)
    const [reminder] = await reminders()
    expect(reminder).toMatchObject({ key: `reminder:${stored!.id}`, status: 'scheduled', recipient: 'ann@example.org', subject: 'Herinnering: je afspraak bij Kapsalon Zuid', replyTo: 'kapper@voorbeeld.test' })
    expect(reminder!.sendAt.getTime()).toBe(new Date(slot.start).getTime() - 24 * 60 * 60_000)
    // When, and links of its own to move or cancel it.
    expect(reminder!.body).toContain(formatDateRange(slot.start, stored!.endsAt, 'nl', { timeZone: 'Europe/Amsterdam' }))
    expect(await openLink(visitor, linkIn(reminder!.body, 'cancel'))).toMatchObject({ status: 'open' })
    expect(await openLink(visitor, linkIn(reminder!.body, 'reschedule'))).toMatchObject({ status: 'open' })
    // SHADE sends it when it is due.
    sent = []
    const system = Object.create(context(), { actor: { value: { id: SYSTEM_ACTOR_ID, role: 'admin', name: 'System' } } }) as ServiceContext
    expect(await sendDueNotifications(system, reminder!.sendAt)).toMatchObject({ sent: 1 })
    expect(sent).toMatchObject([{ to: ['ann@example.org'], subject: 'Herinnering: je afspraak bij Kapsalon Zuid' }])
    // Through the visitor's notification method, decided when it went: email, as they chose nothing (SHADE decision 0002 point 9.6).
    expect((await reminders())[0]).toMatchObject({ status: 'sent', methods: ['email'], error: null })

    // A second booking, cancelled by the business: its reminder is called off with it.
    const next = (await listSlots(context(null), { from: dateAfter(3), to: dateAfter(4) })).slots[0]!
    await booked(context(null), { start: next.start, fullName: 'Bob', email: 'bob@example.org', locale: 'en', elapsedMs: 9000 }, { ip: null })
    const bob = (await listAppointments(context('editor'))).find(appointment => appointment.name === 'Bob')!
    await cancelAppointment(context('editor'), bob.id)
    expect((await reminders()).find(row => row.key === `reminder:${bob.id}`)).toMatchObject({ status: 'cancelled' })

    // Reminders switched off (0), or an appointment sooner than its reminder would be: none planned.
    await updateModuleSettings(context(), 'appointments', { values: { recipients: ['kapper@voorbeeld.test'], reminderHours: 0 } })
    const third = (await listSlots(context(null), { from: dateAfter(3), to: dateAfter(4) })).slots[0]!
    await booked(context(null), { start: third.start, fullName: 'Cas', email: 'cas@example.org', elapsedMs: 9000 }, { ip: null })
    await updateModuleSettings(context(), 'appointments', { values: { recipients: ['kapper@voorbeeld.test'], reminderHours: 168 } })
    const fourth = (await listSlots(context(null), { from: dateAfter(3), to: dateAfter(4) })).slots[0]!
    await booked(context(null), { start: fourth.start, fullName: 'Dee', email: 'dee@example.org', elapsedMs: 9000 }, { ip: null })
    expect(await reminders()).toHaveLength(2)
  })

  it('moves the planned reminders when their hours change, calls them off at 0, and rewrites them when their location goes', async () => {
    await open()
    await test.owner.delete(tables.notifications)
    const reminderOf = async (id: string) => (await test.owner.select().from(tables.notifications).where(eq(tables.notifications.key, `reminder:${id}`)))[0]
    // Saved on the Modules page: the module hears it in `on` on the worker, as the module itself (SHADE decision 0014).
    const hours = async (reminderHours: number) => {
      await updateModuleSettings(context(), 'appointments', { values: { recipients: ['kapper@voorbeeld.test'], reminderHours } })
      await runQueuedJobs(context())
    }
    await hours(24)
    const zuid = await createLocation(context(), { name: 'Zuidkant' })
    const slot = (await listSlots(context(null), { from: dateAfter(3), to: dateAfter(4) })).slots[0]!
    await booked(context(null), { start: slot.start, locationId: zuid.id, fullName: 'Eva', email: 'eva@example.org', locale: 'nl', elapsedMs: 9000 }, { ip: null })
    const [eva] = await test.owner.select().from(appointmentsBookings)
    const start = new Date(slot.start).getTime()
    expect(await reminderOf(eva!.id)).toMatchObject({ status: 'scheduled', sendAt: new Date(start - 24 * 3_600_000) })
    expect((await reminderOf(eva!.id))!.body).toContain('Zuidkant')

    // Two hours before instead: the planned reminder moves.
    await hours(2)
    expect(await reminderOf(eva!.id)).toMatchObject({ status: 'scheduled', sendAt: new Date(start - 2 * 3_600_000) })
    // Its location removed: the planned reminder no longer names it.
    await deleteLocation(context(), zuid.id)
    expect(await reminderOf(eva!.id)).toMatchObject({ status: 'scheduled', sendAt: new Date(start - 2 * 3_600_000) })
    expect((await reminderOf(eva!.id))!.body).not.toContain('Zuidkant')
    // Reminders off: called off. On again: none comes back for an appointment whose reminder was called off.
    await hours(0)
    expect(await reminderOf(eva!.id)).toMatchObject({ status: 'cancelled' })
    await hours(24)
    expect(await reminderOf(eva!.id)).toMatchObject({ status: 'cancelled' })
  })

  it('lists and cancels appointments for the business, freeing the time', async () => {
    await open()
    const slot = await firstSlot()
    await booked(context(null), { start: slot.start, fullName: 'Ann', email: 'ann@example.org', locale: 'en', elapsedMs: 9000 }, { ip: null })
    const [appointment] = await listAppointments(context('editor'))
    expect(appointment).toMatchObject({ name: 'Ann', start: slot.start })
    await expect(listAppointments(context('ai'))).rejects.toMatchObject({ code: 'FORBIDDEN' })

    sent = []
    await cancelAppointment(context('editor'), appointment!.id)
    expect(await listAppointments(context('editor'))).toEqual([])
    expect(sent[0]).toMatchObject({ to: ['ann@example.org'], subject: 'Your appointment at Kapsalon Zuid is canceled' })
    // The same event called off, so the visitor's calendar removes it (BK5).
    const calendar = icsOf(sent[0]!)
    expect(calendar).toContain('METHOD:CANCEL\r\n')
    expect(calendar).toContain(`UID:${appointment!.id}\r\n`)
    expect(calendar).toMatch(/SEQUENCE:\d+\r\n/)
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots[0]!.start).toBe(slot.start)
  })

  it('refuses to cancel an appointment that has started, for the business and for host, without a second email', async () => {
    const { noord } = await twoLocations()
    const sam = await member('sam@example.org', [{ role: 'host', scope: noord.id }])
    const visitor = asAccount(sam, [{ role: 'host', scope: noord.id }])
    const [kees] = await test.owner.select().from(appointmentsBookings).where(eq(appointmentsBookings.name, 'Kees Noord'))
    const started = new Date(kees!.startsAt.getTime() + 60_000)
    sent = []
    await expect(cancelAppointment(context('editor'), kees!.id, started)).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(hostCancel(context(null), visitor, kees!.id, started)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(sent).toEqual([])
    expect((await test.owner.select().from(appointmentsBookings).where(eq(appointmentsBookings.id, kees!.id)))[0]!.status).toBe('confirmed')
    // One that has not started can still be canceled.
    expect(await cancelAppointment(context('editor'), kees!.id, new Date(kees!.startsAt.getTime() - 60_000))).toMatchObject({ status: 'canceled' })
  })

  it('offers host no cancel for an appointment that has started (the host list starts at the start of today)', async () => {
    const { noord } = await twoLocations()
    const sam = await member('sam@example.org', [{ role: 'host', scope: noord.id }])
    const visitor = asAccount(sam, [{ role: 'host', scope: noord.id }])
    const route = routes.find(candidate => candidate.path === '/host/appointments')!
    const list = async () => (await route.handler(accountRouteContext(context(null), visitor), { params: {}, query: {}, body: undefined, headers: {}, ip: null, account: visitor }) as { appointments: { name: string, cancel: boolean }[] }).appointments
    expect(await list()).toMatchObject([{ name: 'Kees Noord', cancel: true }])
    // The first second of today: it has started, and today's list still holds it.
    const today = localParts(new Date(), 'Europe/Amsterdam').date
    await test.owner.update(appointmentsBookings).set({ startsAt: new Date(zonedInstant(today, '00:00', 'Europe/Amsterdam').getTime() + 1000) }).where(eq(appointmentsBookings.name, 'Kees Noord'))
    expect(await list()).toMatchObject([{ name: 'Kees Noord', cancel: false }])
  })

  it('cancels once when two cancel at the same time: one email, one audit entry (SHADE state machines S1)', async () => {
    await open()
    const slot = await firstSlot()
    await booked(context(null), { start: slot.start, fullName: 'Ann', email: 'ann@example.org', locale: 'en', elapsedMs: 9000 }, { ip: null })
    const [appointment] = await listAppointments(context('editor'))
    sent = []
    // The audit log is kept between this file's tests: count this appointment's entries only.
    const cancels = async () => (await test.owner.select().from(tables.auditLog)).filter(entry => entry.targetId === appointment!.id && entry.summary === 'Canceled an appointment').length
    await Promise.all([cancelAppointment(context('editor'), appointment!.id), cancelAppointment(context('editor'), appointment!.id)])
    expect(sent.filter(message => message.subject === 'Your appointment at Kapsalon Zuid is canceled')).toHaveLength(1)
    expect(await cancels()).toBe(1)
  })

  it('counts today and tomorrow for the badge, lists from the start of today, and pages by the business\'s days', async () => {
    await open()
    // Monday 12 October 2026, 23:30 in Amsterdam (21:30 UTC).
    const now = new Date('2026-10-12T21:30:00Z')
    const ann = await findOrAddContact(context(), { email: 'ann@example.org' })
    const at = (iso: string, status: 'confirmed' | 'canceled' = 'confirmed') => ({ id: crypto.randomUUID(), holdId: crypto.randomUUID(), startsAt: new Date(iso), endsAt: new Date(new Date(iso).getTime() + 1_800_000), name: 'Ann', contactId: ann, status, canceledAt: status === 'canceled' ? new Date(iso) : null })
    await test.owner.insert(appointmentsBookings).values([
      at('2026-10-11T21:00:00Z'), // Sunday 23:00: before today
      at('2026-10-12T07:00:00Z'), // Monday 09:00: today, already over
      at('2026-10-13T07:00:00Z'), // Tuesday 09:00: tomorrow
      at('2026-10-13T08:00:00Z', 'canceled'),
      at('2026-10-13T21:30:00Z') // Tuesday 23:30: still tomorrow
    ])
    await test.owner.insert(appointmentsBookings).values(at('2026-10-13T22:30:00Z')) // Wednesday 00:30: after tomorrow

    expect(await soonCount(context('editor'), now)).toEqual({ count: 2 })
    await expect(soonCount(context('ai'), now)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    // The dashboard's list: the same two, earliest first, cut at the limit with the count kept; who, when and where only.
    const soon = await soonAppointments(context('editor'), 1, now)
    expect(soon).toEqual({ count: 2, timeZone: 'Europe/Amsterdam', items: [{ id: expect.any(String), start: '2026-10-13T07:00:00.000Z', name: 'Ann', location: null }] })
    await expect(soonAppointments(context('ai'), 5, now)).rejects.toMatchObject({ code: 'FORBIDDEN' })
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
    expect((await getOpeningHours(context('editor'))).booking.slotMinutes).toBe(30)
    await expect(updateOpeningHours(context('ai'), {}, {})).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const soon = (await listSlots(context(null), { from: dateAfter(0), to: dateAfter(1) })).slots.find(slot => new Date(slot.start).getTime() < Date.now() + 24 * 3600_000)
    if (soon) {
      await booked(context(null), { start: soon.start, fullName: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })
      const plugin = (await listInstalledModules(context())).find(entry => entry.name === 'appointments')!
      expect(plugin).toBeDefined()
      await expect(setModuleEnabled(context(), 'appointments', { enabled: false })).rejects.toMatchObject({ code: 'CONFLICT' })
    }
  })

  it('refuses opening hours saved on a screen loaded before someone else saved them (the concurrency pass)', async () => {
    await open()
    // Two admins open the Opening hours; one closes Christmas.
    const opened = await getOpeningHours(context())
    const save = (shown: typeof opened, rules: typeof opened.rules, booking: typeof opened.booking) =>
      updateOpeningHours(context(), {}, { rules: { ...rules, baseUpdatedAt: shown.rulesUpdatedAt }, booking: { ...booking, baseUpdatedAt: shown.bookingUpdatedAt } })
    const closed = [{ kind: 'closed' as const, date: '2099-12-25', every: 'once' as const, periods: [], note: 'Kerst' }]
    const christmas = await save(opened, { ...opened.rules, exceptions: closed }, opened.booking)
    // The other, from the screen loaded before, changes the slot length: refused, and Christmas stays closed.
    await expect(save(opened, opened.rules, { ...opened.booking, slotMinutes: 60 }))
      .rejects.toMatchObject({ code: 'CONFLICT', key: 'common.errors.changedMeanwhile' })
    expect((await getOpeningHours(context())).rules.exceptions).toEqual(closed)
    await save(christmas, christmas.rules, { ...christmas.booking, slotMinutes: 60 })
    expect(await getOpeningHours(context())).toMatchObject({ booking: { slotMinutes: 60 }, rules: { exceptions: [{ date: '2099-12-25' }] } })
  })

  it('deletes appointments a year after they took place, never before', async () => {
    const { kinds } = await getRetention(context())
    expect(kinds.find(kind => kind.key === 'appointments.appointments')).toMatchObject({ days: 365 })
    const now = new Date()
    const at = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
    const contactId = await findOrAddContact(context(), { email: 'x@example.org' })
    const booking = (name: string, endsAt: Date) => ({ holdId: crypto.randomUUID(), startsAt: new Date(endsAt.getTime() - 30 * 60 * 1000), endsAt, name, contactId, createdAt: at(800) })
    await test.owner.delete(appointmentsBookings)
    // Booked long ago for each; only the one that ended over a year ago goes.
    await test.owner.insert(appointmentsBookings).values([booking('Lang geleden', at(366)), booking('Vorige maand', at(30)), booking('Straks', at(-7))])
    expect(await purgeExpired(context(), now)).toMatchObject({ 'appointments.appointments': 1 })
    expect((await test.owner.select().from(appointmentsBookings)).map(row => row.name).sort()).toEqual(['Straks', 'Vorige maand'])
  })

  it('lists a contact’s appointments for its panel on the People screen, never pending ones (SHADE decision 0002 point 24.5)', async () => {
    await open()
    const slot = await firstSlot()
    await booked(context(null), { start: slot.start, fullName: 'Ann de Vries', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })
    const later = await firstSlot()
    await book(context(null), { start: later.start, fullName: 'Ann de Vries', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })
    const ann = await findOrAddContact(context(), { email: 'ann@example.org' })
    const route = appointments.server!.routes!.find(entry => entry.path === '/contacts/:id/appointments')!
    const answer = await route.handler(context('editor'), { params: { id: ann }, query: {}, body: undefined, headers: {}, ip: null }) as { count: number, items: { start: string, status: string }[] }
    expect(answer).toEqual({ count: 1, items: [{ id: expect.any(String), start: slot.start, location: null, status: 'confirmed' }] })
    expect(await contactAppointments(context(), 'not-an-id')).toEqual({ count: 0, items: [] })
    await expect(contactAppointments(context('ai'), ann)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('hands over and deletes the appointments of one person, freeing their upcoming time', async () => {
    await open()
    const slot = await firstSlot()
    const zuid = await createLocation(context(), { name: 'Zuid' })
    await booked(context(null), { start: slot.start, locationId: zuid.id, fullName: 'Ann de Vries', email: 'Ann@example.org', locale: 'en', elapsedMs: 9000 }, { ip: '203.0.113.5' })
    const found = await findPersonalData(context(), { email: 'ann@example.org' })
    // Every stored field: where, the language, when it was cancelled and the (pseudonymous) hash of the address.
    const [record] = found.kinds.find(kind => kind.key === 'appointments.appointments')!.records as Record<string, unknown>[]
    expect(record).toMatchObject({ name: 'Ann de Vries', start: slot.start, location: 'Zuid', locale: 'en', canceledAt: null })
    expect(record!.ipHash).toEqual(expect.any(String))
    expect((await erasePersonalData(context(), { email: 'ann@example.org' })).deleted).toMatchObject({ 'appointments.appointments': 1 })
    expect(await test.owner.$count(appointmentsBookings)).toBe(0)
    // The time is free again.
    expect((await test.owner.select().from(tables.holds)).map(row => row.status)).toEqual(['released'])
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots[0]!.start).toBe(slot.start)
  })

  // ─── locations, hosts and booking managers (SHADE decision 0009) ──────────────────────────────────────

  /** Two locations, with an appointment booked at each. */
  async function twoLocations() {
    await open()
    const zuid = await createLocation(context(), { name: 'Zuid' })
    const noord = await createLocation(context(), { name: 'Noord' })
    const [first, second] = (await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).slots
    await booked(context(null), { start: first!.start, locationId: zuid.id, fullName: 'Piet Zuid', email: 'piet@example.org', elapsedMs: 9000 }, { ip: null })
    await booked(context(null), { start: second!.start, locationId: noord.id, fullName: 'Kees Noord', email: 'kees@example.org', elapsedMs: 9000 }, { ip: null })
    return { zuid, noord }
  }
  /** A confirmed account account, with these roles of the module (as an admin gives them on the account's screen). */
  async function member(email: string, roles: { role: 'host' | 'booking-manager', scope: string }[] = []) {
    const [account] = await test.owner.insert(tables.accounts).values({ email, name: email.split('@')[0]! }).returning()
    // Confirmed: Better Auth's copy of the account keeps that (SHADE decision 0010).
    await test.owner.insert(tables.accountLogins).values({ id: account!.id, email, name: account!.name, emailVerified: true })
    for (const { role, scope } of roles) await test.owner.insert(tables.accountRoles).values({ accountId: account!.id, role: `appointments:${role}`, scope, scopeTable: 'locations' })
    return account!
  }
  /** The account as a host route gets them: SHADE reads their roles for each request. */
  const asAccount = (account: { id: string, email: string }, roles: { role: 'host' | 'booking-manager', scope: string }[]): ModuleAccount => ({
    id: account.id,
    email: account.email,
    roles: roles.map(({ role, scope }) => ({ role, scope, abilities: role === 'booking-manager' ? ['bookings.manage', 'bookings.read', 'host.assign'] : ['bookings.manage', 'bookings.read'] }))
  })

  it('needs a location to book once the business has locations; admins add and remove them', async () => {
    await open()
    const slot = await firstSlot()
    await expect(createLocation(context('ai'), { name: 'Zuid' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const zuid = await createLocation(context(), { name: 'Zuid' })
    expect(await listLocations(context('editor'))).toEqual([{ id: zuid.id, name: 'Zuid' }])
    expect((await listSlots(context(null), { from: dateAfter(1), to: dateAfter(3) })).locations).toEqual([{ id: zuid.id, name: 'Zuid' }])
    await expect(book(context(null), { start: slot.start, fullName: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'locationId' }] })
    expect(await booked(context(null), { start: slot.start, locationId: zuid.id, fullName: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })).toEqual({ ok: true })
    expect(await listAppointments(context())).toMatchObject([{ name: 'Ann', location: { id: zuid.id, name: 'Zuid' } }])
    await deleteLocation(context(), zuid.id)
    // Its appointments stay, without a location.
    expect(await listAppointments(context())).toMatchObject([{ name: 'Ann', location: null }])
    await expect(deleteLocation(context(), zuid.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  /** Until a statement of this database waits on another transaction's lock (at most two seconds). */
  async function untilWaitingOnLock() {
    for (let round = 0; round < 100; round++) {
      const [waiting] = await test.owner.execute<{ count: number }>(sql`select count(*)::int as count from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)
      if (waiting!.count > 0) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }

  it('rewrites the reminder of an appointment confirmed at a location while it is being removed (concurrency pass A2)', async () => {
    await open()
    await test.owner.delete(tables.notifications)
    await updateModuleSettings(context(), 'appointments', { values: { recipients: ['kapper@voorbeeld.test'], reminderHours: 24 } })
    const zuidkant = await createLocation(context(), { name: 'Zuidkant' })
    const slot = (await listSlots(context(null), { from: dateAfter(3), to: dateAfter(4) })).slots[0]!
    // The confirmation's transaction is still open when the location is removed: the removal waits for it to end.
    let confirmed!: () => void
    let commit!: () => void
    const isConfirmed = new Promise<void>(resolve => (confirmed = resolve))
    const committing = new Promise<void>(resolve => (commit = resolve))
    await book(context(null), { start: slot.start, locationId: zuidkant.id, fullName: 'Eva', email: 'eva@example.org', locale: 'nl', elapsedMs: 9000 }, { ip: null })
    const [pending] = await test.owner.select().from(appointmentsBookings)
    const booking = context(null).db.transaction(async (tx) => {
      expect((await confirmOwnAppointment(withDb(context(null), tx), { subject: pending!.id, left: 1, use: async () => true })).outcome).toBe('done')
      confirmed()
      await committing
    })
    await isConfirmed
    const removing = deleteLocation(context(), zuidkant.id)
    await untilWaitingOnLock()
    commit()
    await booking
    await removing
    const [eva] = await test.owner.select().from(appointmentsBookings)
    expect(eva).toMatchObject({ locationId: null })
    const [reminder] = await test.owner.select().from(tables.notifications).where(eq(tables.notifications.key, `reminder:${eva!.id}`))
    expect(reminder).toMatchObject({ status: 'scheduled' })
    expect(reminder!.body).not.toContain('Zuidkant')
  })

  it('asks for another location when the chosen one is removed while the booking is stored (concurrency pass A2)', async () => {
    await open()
    const slot = await firstSlot()
    const zuid = await createLocation(context(), { name: 'Zuid' })
    // The location is removed in a transaction that is still open when the visitor books: the booking checked it was
    // there, then waits for that transaction to end.
    let removed!: () => void
    let commit!: () => void
    const isRemoved = new Promise<void>(resolve => (removed = resolve))
    const committing = new Promise<void>(resolve => (commit = resolve))
    const removing = test.owner.transaction(async (tx) => {
      await tx.delete(appointmentsLocations).where(eq(appointmentsLocations.id, zuid.id))
      removed()
      await committing
    })
    await isRemoved
    const booking = book(context(null), { start: slot.start, locationId: zuid.id, fullName: 'Ann', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null }).catch((error: unknown) => error)
    await untilWaitingOnLock()
    commit()
    await removing
    expect(await booking).toMatchObject({ code: 'VALIDATION', issues: [{ path: 'locationId', message: 'Choose a location' }] })
    // The time stays free.
    expect((await firstSlot()).start).toBe(slot.start)
  })

  it('shows host the appointments of their own location only, and lets them cancel only there', async () => {
    const { zuid, noord } = await twoLocations()
    const sam = await member('sam@example.org', [{ role: 'host', scope: noord.id }])
    const visitor = asAccount(sam, [{ role: 'host', scope: noord.id }])
    expect(await hostLocations(context(null), visitor)).toEqual([{ id: noord.id, name: 'Noord', manage: true, assign: false }])
    expect((await hostAppointments(context(null), visitor)).appointments.map(appointment => appointment.name)).toEqual(['Kees Noord'])
    const [piet] = await test.owner.select().from(appointmentsBookings).where(eq(appointmentsBookings.name, 'Piet Zuid'))
    const [kees] = await test.owner.select().from(appointmentsBookings).where(eq(appointmentsBookings.name, 'Kees Noord'))
    // Another location's appointment is not found, as an unknown one.
    await expect(hostCancel(context(null), visitor, piet!.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await hostCancel(context(null), visitor, kees!.id)).toMatchObject({ name: 'Kees Noord', status: 'canceled', location: { name: 'Noord' } })
    expect(sent.at(-1)!.to).toEqual(['kees@example.org'])
    // An account without a role sees nothing; no account at all is refused.
    expect((await hostAppointments(context(null), asAccount(sam, []))).appointments).toEqual([])
    await expect(hostAppointments(context(null), undefined)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    expect(zuid.id).not.toBe(noord.id)
  })

  it('shows a signed-in visitor the appointments booked with their address only, and lets them cancel those', async () => {
    const { noord } = await twoLocations()
    // Kees booked as a guest, with the address his account has now (in other letters); Sam has none.
    const kees = await member('kees@example.org')
    const visitor = asAccount({ id: kees.id, email: 'Kees@example.org' }, [])
    const route = routes.find(candidate => candidate.path === '/my/appointments')!
    const list = async () => (await route.handler(accountRouteContext(context(null), visitor), { params: {}, query: {}, body: undefined, headers: {}, ip: null, account: visitor }) as { appointments: { location: string | null, canceled: boolean, cancel: boolean }[] }).appointments
    expect(await list()).toMatchObject([{ location: 'Noord', canceled: false, cancel: true }])
    expect(await myAppointments(context(null), asAccount(await member('sam@example.org'), []))).toEqual([])
    await expect(myAppointments(context(null), undefined)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })

    // Someone else's is not found, as an unknown one; their own is canceled, and they and the business are emailed.
    const [piet] = await test.owner.select().from(appointmentsBookings).where(eq(appointmentsBookings.name, 'Piet Zuid'))
    const [own] = await test.owner.select().from(appointmentsBookings).where(eq(appointmentsBookings.name, 'Kees Noord'))
    await expect(myCancel(context(null), visitor, piet!.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(myCancel(context(null), visitor, own!.id, new Date(own!.startsAt.getTime() + 60_000))).rejects.toMatchObject({ code: 'CONFLICT' })
    sent = []
    expect(await myCancel(context(null), visitor, own!.id)).toMatchObject({ status: 'canceled', location: { id: noord.id } })
    expect(sent.map(message => message.to)).toEqual([['kees@example.org'], ['kapper@voorbeeld.test']])
    expect(await list()).toMatchObject([{ canceled: true, cancel: false }])
    const [audit] = await test.owner.select().from(tables.auditLog).where(and(eq(tables.auditLog.action, 'appointments.cancel-own'), eq(tables.auditLog.targetId, own!.id)))
    expect(audit!.meta).toMatchObject({ account: kees.id })
  })

  it('lets a signed-in visitor choose their reminders\' notification methods, only their own, and the reminder goes through them', async () => {
    await open()
    const kees = await member('kees@example.org')
    const visitor = asAccount(kees, [])
    const route = (method: string) => routes.find(candidate => candidate.path === '/my/reminders' && candidate.method === method)!
    const call = async (method: string, account: ModuleAccount, body?: unknown) => route(method).handler(accountRouteContext(context(null), account), { params: {}, query: {}, body, headers: {}, ip: null, account })
    // Email is the only notification method, chosen while they chose nothing.
    expect(await call('GET', visitor)).toEqual({ methods: [{ name: 'email', chosen: true, ready: true }] })
    expect(await call('PUT', visitor, { methods: ['email'] })).toEqual({ methods: [{ name: 'email', chosen: true, ready: true }] })
    expect((await test.owner.select().from(tables.notificationMethodChoices)).map(row => [row.accountId, row.method])).toEqual([[kees.id, 'email']])
    // A notification method the module doesn't offer, or someone else's choice through their request: refused.
    await expect(call('PUT', visitor, { methods: ['whatsapp'] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const sam = asAccount(await member('sam@example.org'), [])
    await expect(route('PUT').handler(accountRouteContext(context(null), visitor), { params: {}, query: {}, body: { methods: ['email'] }, headers: {}, ip: null, account: sam })).rejects.toMatchObject({ code: 'FORBIDDEN' })

    // Their reminder, booked with their address, goes through their chosen notification method when it is due.
    await test.owner.delete(tables.notifications)
    const slot = (await listSlots(context(null), { from: dateAfter(3), to: dateAfter(4) })).slots[0]!
    await booked(context(null), { start: slot.start, fullName: 'Kees', email: 'Kees@example.org', elapsedMs: 9000 }, { ip: null })
    const [reminder] = await test.owner.select().from(tables.notifications).where(eq(tables.notifications.plugin, 'appointments'))
    sent = []
    const system = Object.create(context(), { actor: { value: { id: SYSTEM_ACTOR_ID, role: 'admin', name: 'System' } } }) as ServiceContext
    expect(await sendDueNotifications(system, reminder!.sendAt)).toMatchObject({ sent: 1 })
    // The booking's contact keeps the address normalised (SHADE decision 0002 point 24, C12b), so the reminder goes there.
    expect(sent.map(message => message.to)).toEqual([['kees@example.org']])
    expect((await test.owner.select().from(tables.notifications).where(eq(tables.notifications.id, reminder!.id)))[0]).toMatchObject({ methods: ['email'] })
  })

  it('lets a manager give and take the host role in their own location only, never the manager role', async () => {
    const { zuid, noord } = await twoLocations()
    const mia = await member('mia@example.org', [{ role: 'booking-manager', scope: zuid.id }])
    const max = await member('max@example.org')
    const manager = asAccount(mia, [{ role: 'booking-manager', scope: zuid.id }])
    expect(await hostLocations(context(null), manager)).toEqual([{ id: zuid.id, name: 'Zuid', manage: true, assign: true }])
    expect(await changeHost(accountRouteContext(context(null), manager), manager, { email: 'max@example.org', locationId: zuid.id })).toEqual({ changed: true })
    const roles = async () => (await test.owner.select().from(tables.accountRoles).where(eq(tables.accountRoles.accountId, max.id))).map(row => [row.role, row.scope])
    expect(await roles()).toEqual([['appointments:host', zuid.id]])
    await expect(changeHost(accountRouteContext(context(null), manager), manager, { email: 'max@example.org', locationId: noord.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(changeHost(accountRouteContext(context(null), manager), manager, { email: 'mia@example.org', locationId: zuid.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(changeHost(accountRouteContext(context(null), manager), manager, { email: 'nobody@example.org', locationId: zuid.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    // Host give nothing.
    await expect(changeHost(accountRouteContext(context(null), max), asAccount(max, [{ role: 'host', scope: zuid.id }]), { email: 'mia@example.org', locationId: zuid.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await changeHost(accountRouteContext(context(null), manager), manager, { email: 'max@example.org', locationId: zuid.id, take: true })).toEqual({ changed: true })
    expect(await roles()).toEqual([])
  })

  it('refuses a canceled appointment without canceled_at in the database (the state machines audit, S2)', async () => {
    await open()
    const slot = await firstSlot()
    await booked(context(null), { start: slot.start, fullName: 'Ann de Vries', email: 'ann@example.org', elapsedMs: 9000 }, { ip: null })
    const [stored] = await test.owner.select().from(appointmentsBookings)
    const code = async (write: PromiseLike<unknown>) => {
      try {
        await write
      } catch (error) {
        return (((error as { cause?: unknown }).cause ?? error) as { code?: string }).code
      }
      return undefined
    }
    expect(await code(test.owner.update(appointmentsBookings).set({ status: 'canceled' }).where(eq(appointmentsBookings.id, stored!.id)))).toBe('23514')
    await test.owner.update(appointmentsBookings).set({ status: 'canceled', canceledAt: new Date() }).where(eq(appointmentsBookings.id, stored!.id))
  })
})
