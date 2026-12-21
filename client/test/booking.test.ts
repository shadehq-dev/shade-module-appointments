import { ShadeApiError } from '@shadestack/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBooking, type BookingState } from '../src/booking.ts'
import { fakeFetch, FakeSocket, settle, slotsAnswer, type FakeCall } from './testing/fixtures.ts'

const details = { fullName: 'Sanne de Vries', email: 'sanne@example.org' }
const paths = (calls: FakeCall[]) => calls.map(call => `${call.method} ${call.url.pathname}${call.url.search}`)

describe('createBooking', () => {
  it('starts idle and asks nothing until it is loaded', () => {
    const { fetch, calls } = fakeFetch(() => ({ body: slotsAnswer() }))
    const booking = createBooking({ fetch, live: true })
    expect(booking.store.getSnapshot()).toEqual({
      status: 'idle',
      data: { slots: null, offset: 0, days: 14, serviceId: '', locationId: '', chosen: null, sent: null, live: null },
      error: null
    })
    expect(calls).toEqual([])
  })

  it('tells a new listener at once, and replaces the state on every change', async () => {
    const { fetch } = fakeFetch(() => ({ body: slotsAnswer() }))
    const booking = createBooking({ fetch })
    const heard: BookingState[] = []
    booking.store.subscribe(state => heard.push(state))
    const first = booking.store.getSnapshot()
    await booking.load()
    expect(heard.map(state => state.status)).toEqual(['idle', 'loading', 'idle'])
    expect(heard[0]).toBe(first)
    expect(first.data.slots).toBeNull()
    expect(booking.store.getSnapshot().data.slots?.days).toHaveLength(1)
  })

  it('reads the times for the service the answer says they are for', async () => {
    const { fetch, calls } = fakeFetch(() => ({ body: slotsAnswer() }))
    const booking = createBooking({ fetch, locale: 'nl', days: 7 })
    await booking.load()
    expect(paths(calls)).toEqual(['GET /api/v1/account/appointments/slots?offset=0&days=7&locale=nl'])
    expect(booking.store.getSnapshot().data.serviceId).toBe('svc-1')
    await booking.load()
    expect(calls[1]!.url.searchParams.get('serviceId')).toBe('svc-1')
  })

  it('pages through the days, never before today, and only where the answer says there is more', async () => {
    let later = true
    const { fetch, calls } = fakeFetch(call => ({ body: slotsAnswer({ earlier: call.url.searchParams.get('offset') !== '0', later }) }))
    const booking = createBooking({ fetch, days: 7 })
    await booking.load()
    await booking.earlier()
    expect(calls).toHaveLength(1)
    await booking.later()
    expect(booking.store.getSnapshot().data.offset).toBe(7)
    later = false
    await booking.later()
    await booking.later()
    expect(booking.store.getSnapshot().data.offset).toBe(14)
    await booking.earlier()
    expect(calls.map(call => call.url.searchParams.get('offset'))).toEqual(['0', '7', '14', '7'])
  })

  it('reads the times again for another service or location, and forgets the time chosen', async () => {
    const { fetch, calls } = fakeFetch(() => ({ body: slotsAnswer({ serviceId: 'svc-2' }) }))
    const booking = createBooking({ fetch })
    booking.choose('2026-12-01T09:00:00.000+01:00')
    await booking.chooseService('svc-2')
    expect(booking.store.getSnapshot().data.chosen).toBeNull()
    booking.choose('2026-12-01T09:00:00.000+01:00')
    await booking.chooseLocation('loc-1')
    expect(booking.store.getSnapshot().data).toMatchObject({ chosen: null, locationId: 'loc-1', serviceId: 'svc-2' })
    expect(calls.map(call => call.url.searchParams.toString())).toEqual(['offset=0&days=14&serviceId=svc-2', 'offset=0&days=14&locationId=loc-1&serviceId=svc-2'])
  })

  it('keeps only the newest answer when the visitor changes their mind before the first arrives', async () => {
    let release: () => void = () => {}
    const slow = new Promise<void>((resolve) => {
      release = resolve
    })
    const { fetch } = fakeFetch(async call => {
      if (call.url.searchParams.get('serviceId') === 'svc-1') await slow
      return { body: slotsAnswer({ serviceId: call.url.searchParams.get('serviceId') ?? 'svc-1' }) }
    })
    const booking = createBooking({ fetch, serviceId: 'svc-1' })
    const first = booking.load()
    await booking.chooseService('svc-2')
    release()
    await first
    expect(booking.store.getSnapshot()).toMatchObject({ status: 'idle', data: { serviceId: 'svc-2', slots: { serviceId: 'svc-2' } } })
  })

  it('books the time chosen with SHADE\'s spam fields and the consent text, then reads the times again', async () => {
    let clock = 1000
    const { fetch, calls } = fakeFetch(call => ({ body: call.method === 'POST' ? { ok: true } : slotsAnswer() }))
    const booking = createBooking({ fetch, locale: 'nl', locationId: 'loc-1', now: () => clock })
    await booking.load()
    booking.choose('2026-12-01T09:00:00.000+01:00')
    clock += 4500
    await booking.book({ ...details, phone: '0612345678', consent: true })
    expect(calls[1]!.body).toEqual({
      start: '2026-12-01T09:00:00.000+01:00',
      fullName: 'Sanne de Vries',
      email: 'sanne@example.org',
      phone: '0612345678',
      locale: 'nl',
      locationId: 'loc-1',
      serviceId: 'svc-1',
      consent: 'Ik ga akkoord met hoe mijn gegevens worden gebruikt.',
      website: '',
      elapsedMs: 4500
    })
    expect(paths(calls)[2]).toMatch(/^GET \/api\/v1\/account\/appointments\/slots/)
    expect(booking.store.getSnapshot()).toMatchObject({ status: 'idle', error: null, data: { sent: 'booked', chosen: null } })
  })

  it('measures the form from formOpened, and passes the honeypot on as it is', async () => {
    let clock = 0
    const { fetch, calls } = fakeFetch(call => ({ body: call.method === 'POST' ? { ok: true } : slotsAnswer() }))
    const booking = createBooking({ fetch, now: () => clock })
    clock = 60_000
    booking.formOpened()
    clock += 3200
    await booking.book({ ...details, start: '2026-12-01T09:00:00.000+01:00', website: 'https://spam.example.org' })
    expect(calls[0]!.body).toMatchObject({ elapsedMs: 3200, website: 'https://spam.example.org' })
    expect(calls[0]!.body).not.toHaveProperty('consent')
  })

  it('refuses to book without a time', async () => {
    const { fetch, calls } = fakeFetch(() => ({ body: { ok: true } }))
    await expect(createBooking({ fetch }).book(details)).rejects.toThrow(TypeError)
    expect(calls).toEqual([])
  })

  it('keeps a taken time\'s refusal with its key, and reads the times again quietly', async () => {
    const { fetch, calls } = fakeFetch(call => (call.method === 'POST'
      ? { status: 409, body: { error: { code: 'CONFLICT', message: 'This time is no longer free', key: 'appointments.errors.timeTaken' } } }
      : { body: slotsAnswer() }))
    const booking = createBooking({ fetch })
    await expect(booking.book({ ...details, start: '2026-12-01T09:00:00.000+01:00' })).rejects.toBeInstanceOf(ShadeApiError)
    expect(paths(calls)[1]).toMatch(/^GET /)
    expect(booking.store.getSnapshot()).toMatchObject({
      status: 'error',
      error: { status: 409, code: 'CONFLICT', key: 'appointments.errors.timeTaken', fields: {} },
      data: { sent: null, slots: { serviceId: 'svc-1' } }
    })
  })

  it('gives the refused fields\' messages by field', async () => {
    const { fetch } = fakeFetch(() => ({ status: 422, body: { error: { code: 'VALIDATION', message: 'Invalid input', issues: [{ path: 'locationId', message: 'Choose a location' }] } } }))
    const booking = createBooking({ fetch })
    await expect(booking.book({ ...details, start: '2026-12-01T09:00:00.000+01:00' })).rejects.toMatchObject({ status: 422 })
    expect(booking.store.getSnapshot().error).toMatchObject({ status: 422, code: 'VALIDATION', fields: { locationId: 'Choose a location' } })
  })

  it('joins the waitlist of a full time', async () => {
    const { fetch, calls } = fakeFetch(() => ({ body: { ok: true } }))
    const booking = createBooking({ fetch })
    await booking.joinWaitlist({ ...details, start: '2026-12-01T10:00:00.000+01:00' })
    expect(paths(calls)).toEqual(['POST /api/v1/account/appointments/waitlist'])
    expect(booking.store.getSnapshot().data.sent).toBe('waiting')
  })

  it('waits in line for a full time the answer lists, chosen as a free one is', async () => {
    const { fetch, calls } = fakeFetch(call => ({ body: call.url.pathname.endsWith('/slots') ? slotsAnswer() : { ok: true } }))
    const booking = createBooking({ fetch })
    await booking.load()
    const [full] = booking.store.getSnapshot().data.slots!.full
    booking.choose(full!.start)
    await booking.joinWaitlist(details)
    expect(paths(calls)).toEqual(['GET /api/v1/account/appointments/slots?offset=0&days=14', 'POST /api/v1/account/appointments/waitlist'])
    expect(calls[1]!.body).toMatchObject({ start: '2026-12-01T10:00:00.000+01:00' })
    // In line, not booked: the free times are not read again.
    expect(booking.store.getSnapshot().data).toMatchObject({ sent: 'waiting', chosen: null })
  })

  it('stays idle and opens nothing where there is no browser', async () => {
    const { fetch } = fakeFetch(() => ({ body: slotsAnswer() }))
    const booking = createBooking({ fetch, live: true })
    await booking.load()
    expect(booking.store.getSnapshot().data.live).toBeNull()
    expect(booking.refresh()).toBe(false)
  })
})

describe('createBooking with live', () => {
  beforeEach(() => {
    FakeSocket.made = []
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('window', globalThis)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens the socket on the first load and reads the times again when one is taken or freed', async () => {
    const { fetch, calls } = fakeFetch(() => ({ body: slotsAnswer() }))
    const booking = createBooking({ fetch, live: true, baseUrl: 'https://admin.example.org' })
    expect(FakeSocket.made).toEqual([])
    await booking.load()
    await booking.load()
    expect(FakeSocket.made.map(socket => socket.url)).toEqual(['wss://admin.example.org/api/v1/account/appointments/slots/live'])
    const socket = FakeSocket.made[0]!
    socket.open()
    expect(booking.store.getSnapshot().data.live).toBe('open')
    socket.message({ type: 'slot', data: { start: '2026-12-01T09:00:00.000Z', free: false } })
    await settle()
    expect(calls).toHaveLength(3)
    expect(booking.store.getSnapshot().status).toBe('idle')
    expect(booking.refresh()).toBe(true)
    expect(socket.sent).toEqual(['{"type":"refresh"}'])
    socket.message({ type: 'refreshed' })
    await settle()
    expect(calls).toHaveLength(4)
    booking.close()
    expect(socket.closedWith).toBe(1000)
  })

  it('opens no socket without live', async () => {
    const { fetch } = fakeFetch(() => ({ body: slotsAnswer() }))
    await createBooking({ fetch, baseUrl: 'https://admin.example.org' }).load()
    expect(FakeSocket.made).toEqual([])
  })
})
