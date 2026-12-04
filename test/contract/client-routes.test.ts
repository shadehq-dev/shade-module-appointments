import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { isShadeError, type ModuleAccount, type ServiceContext } from '@shadestack/module-sdk/server'
import { accountRouteContext, followLink, refreshInstalledModuleSwitch, setModuleEnabled, tables, testInstance, updateEmailSettings, updateModuleSettings, type EmailDriver, type TestInstance } from '@shadestack/module-sdk/testing'
import { createBooking, createMyAppointments, createReminderChoice, listSlots } from '../../client/src/index.ts'
import appointments from '../../module.ts'
import { appointmentsBookings, appointmentsLocations } from '../../server/appointments.sql.ts'
import { routes } from '../../server/routes.ts'
import { updateOpeningHours } from '../../server/service.ts'

/*
 * The client package against the module's real visitor routes: its `fetch` goes to the route's handler as SHADE's account
 * API calls it (the query and body as sent, the answer as the route declares it, a refusal as SHADE's error body), so a
 * route that changes what it takes or answers fails here, in the module's own checks.
 */

const modulesDir = fileURLToPath(new URL('../../..', import.meta.url))
const PREFIX = '/api/v1/account/appointments'
/** The statuses SHADE's API gives its error codes. */
const STATUS: Record<string, number> = { VALIDATION: 422, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409, RATE_LIMITED: 429, UNAVAILABLE: 503 }

describe('the client package on the plugin\'s routes', () => {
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
    await test.owner.delete(tables.modules)
    await refreshInstalledModuleSwitch(test.owner)
    // Open every day 09:00–17:00 in half hours, one at a time, no notice.
    const admin = test.ctx()
    await updateEmailSettings(admin, { driver: 'smtp', fromName: 'Zuid', fromAddress: 'site@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await updateModuleSettings(admin, 'appointments', { values: { recipients: ['kapper@voorbeeld.test'] } })
    await setModuleEnabled(admin, 'appointments', { enabled: true })
    const day = [{ from: '09:00', to: '17:00' }]
    await updateOpeningHours(admin, {}, { rules: { week: [day, day, day, day, day, day, day] }, booking: { slotMinutes: 30, capacity: 1, noticeMinutes: 0, daysAhead: 30 } })
  })

  /** A route signed-in visitors call (`auth: 'account'` or `{ account: <ability> }`), not an admin's. */
  const visitorOnly = (auth: (typeof routes)[number]['auth']) => auth === 'account' || (typeof auth === 'object' && 'account' in auth)

  /** A `fetch` that hands each call to the module's route, as the visitor `account` (none: nobody signed in). */
  function routeFetch(account?: ModuleAccount): typeof fetch {
    const fake = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
      const url = new URL(String(input), 'https://example.org')
      const method = init.method ?? 'GET'
      const route = routes.find(candidate => candidate.method === method && `${PREFIX}${candidate.path}` === url.pathname && (candidate.auth === 'public' || visitorOnly(candidate.auth)))
      if (!route) return Response.json({ error: { code: 'NOT_FOUND', message: `No visitor route ${method} ${url.pathname}` } }, { status: 404 })
      // An account route, as SHADE answers it before the handler runs for nobody signed in.
      if (route.auth !== 'public' && !account) return Response.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in first' } }, { status: 401 })
      const ctx: ServiceContext = account ? accountRouteContext(test.ctx(null), account) : test.ctx(null)
      try {
        const result = await route.handler(ctx, { params: {}, query: Object.fromEntries(url.searchParams), body: typeof init.body === 'string' ? JSON.parse(init.body) as unknown : undefined, headers: {}, ip: '203.0.113.9', ...(account ? { account } : {}) })
        // SHADE sends only what the route declares it answers.
        return Response.json(route.answer ? route.answer.parse(result) : result)
      } catch (error) {
        if (!isShadeError(error)) throw error
        return Response.json({ error: { code: error.code, message: error.message, ...(error.key ? { key: error.key } : {}), ...(error.issues ? { issues: error.issues } : {}) } }, { status: STATUS[error.code] ?? 500 })
      }
    }
    return fake as typeof fetch
  }

  async function member(email: string): Promise<ModuleAccount> {
    const [account] = await test.owner.insert(tables.accounts).values({ email, name: email.split('@')[0]! }).returning()
    await test.owner.insert(tables.accountLogins).values({ id: account!.id, email, name: account!.name, emailVerified: true })
    return { id: account!.id, email, roles: [] }
  }

  /** Follows the confirm link of the last email, as the visitor does. */
  async function confirm() {
    const link = /https?:\/\/\S+\/api\/v1\/account\/links\?owner=appointments&purpose=appointment-confirm&token=[\w-]+/.exec(sent.at(-1)?.text ?? '')?.[0]
    expect(link).toBeDefined()
    await followLink(test.ctx(null), link!)
  }

  it('reads the free times as the route answers them', async () => {
    const answer = await listSlots({ days: 3, locale: 'nl' }, { fetch: routeFetch() })
    expect(answer).toMatchObject({ earlier: false, later: true, locations: [], services: [], serviceId: '' })
    // Today's day only while it has times left.
    expect(answer.days.length).toBeGreaterThanOrEqual(2)
    expect(answer.slots[0]).toEqual({ start: expect.any(String), end: expect.any(String), left: 1 })
  })

  it('books a time, then waits in line for it once it is taken, and is told a taken time is taken', async () => {
    let clock = 0
    const booking = createBooking({ fetch: routeFetch(), days: 3, locale: 'nl', now: () => clock })
    await booking.load()
    const start = booking.store.getSnapshot().data.slots!.days[1]!.times[0]!.start
    booking.choose(start)
    clock = 5000
    await booking.book({ fullName: 'Ann de Vries', email: 'ann@example.org', consent: true })
    expect(booking.store.getSnapshot()).toMatchObject({ status: 'idle', data: { sent: 'booked' } })
    expect(sent.map(message => message.to)).toEqual([['ann@example.org']])
    await confirm()

    await booking.load()
    expect(booking.store.getSnapshot().data.slots!.slots.map(slot => slot.start)).not.toContain(start)
    await booking.joinWaitlist({ fullName: 'Bob Jansen', email: 'bob@example.org', start })
    expect(booking.store.getSnapshot().data.sent).toBe('waiting')

    await expect(booking.book({ fullName: 'Cas Smit', email: 'cas@example.org', start })).rejects.toMatchObject({ status: 409 })
    expect(booking.store.getSnapshot()).toMatchObject({ status: 'error', error: { code: 'CONFLICT', key: 'appointments.errors.timeTaken' } })
  })

  it('drops a booking sent too fast as SHADE\'s spam check does, answering as if it went', async () => {
    const booking = createBooking({ fetch: routeFetch(), days: 3, now: () => 0 })
    await booking.load()
    await booking.book({ fullName: 'Bot', email: 'bot@example.org', start: booking.store.getSnapshot().data.slots!.slots[0]!.start })
    expect(booking.store.getSnapshot().data.sent).toBe('booked')
    expect(sent).toEqual([])
    expect(await test.owner.select().from(appointmentsBookings)).toEqual([])
  })

  it('shows the signed-in visitor their appointments and cancels one, and keeps their reminders\' choice', async () => {
    let clock = 0
    const booking = createBooking({ fetch: routeFetch(), days: 3, now: () => clock })
    await booking.load()
    clock = 5000
    await booking.book({ fullName: 'Kees', email: 'kees@example.org', start: booking.store.getSnapshot().data.slots!.days[1]!.times[0]!.start })
    await confirm()

    const kees = await member('kees@example.org')
    const mine = createMyAppointments({ fetch: routeFetch(kees) })
    await mine.load()
    const [own] = mine.store.getSnapshot().data.appointments!
    expect(own).toMatchObject({ canceled: false, cancel: true, location: null, service: null })
    await mine.cancel(own!.id)
    expect(mine.store.getSnapshot().data.appointments).toMatchObject([{ id: own!.id, canceled: true, cancel: false }])

    const nobody = createMyAppointments({ fetch: routeFetch() })
    await expect(nobody.load()).rejects.toMatchObject({ status: 401 })

    const reminders = createReminderChoice({ fetch: routeFetch(kees) })
    await reminders.load()
    expect(reminders.store.getSnapshot().data.methods).toEqual([{ name: 'email', chosen: true, ready: true }])
    await reminders.choose(['email'])
    expect((await test.owner.select().from(tables.notificationMethodChoices)).map(row => row.method)).toEqual(['email'])
  })
})
