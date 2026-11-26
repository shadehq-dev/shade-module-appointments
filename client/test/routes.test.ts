import { ShadeApiError } from '@shadestack/client'
import { describe, expect, it } from 'vitest'
import { book, cancelMyAppointment, getMyReminders, joinWaitlist, listMyAppointments, listSlots, setMyReminders } from '../src/routes.ts'
import { fakeFetch, slotsAnswer } from './testing/fixtures.ts'

describe('the route functions', () => {
  it('reads the free times with the query given, from the base address given', async () => {
    const { fetch, calls } = fakeFetch(() => ({ body: slotsAnswer() }))
    const answer = await listSlots({ offset: 14, days: 7, locale: 'nl', serviceId: 'svc-1' }, { fetch, baseUrl: 'https://admin.example.org/' })
    expect(answer.serviceId).toBe('svc-1')
    expect(calls[0]!.method).toBe('GET')
    expect(calls[0]!.url.href).toBe('https://admin.example.org/api/v1/account/appointments/slots?offset=14&days=7&locale=nl&serviceId=svc-1')
  })

  it('posts a booking and a place on the waitlist as JSON', async () => {
    const { fetch, calls } = fakeFetch(() => ({ body: { ok: true } }))
    const input = { start: '2026-12-01T09:00:00.000+01:00', fullName: 'Sanne de Vries', email: 'sanne@example.org', website: '', elapsedMs: 5000 }
    await expect(book(input, { fetch })).resolves.toEqual({ ok: true })
    await joinWaitlist(input, { fetch })
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual(['POST /api/v1/account/appointments/book', 'POST /api/v1/account/appointments/waitlist'])
    expect(calls[0]!.body).toEqual(input)
  })

  it('reads and cancels the visitor\'s own appointments, and reads and chooses their reminders', async () => {
    const { fetch, calls } = fakeFetch(call => ({ body: call.url.pathname.endsWith('/reminders') ? { methods: [] } : call.method === 'GET' ? { appointments: [] } : { ok: true } }))
    await listMyAppointments({ fetch })
    await cancelMyAppointment('appt-1', { fetch })
    await getMyReminders({ fetch })
    await setMyReminders(['email'], { fetch })
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      'GET /api/v1/account/appointments/my/appointments',
      'POST /api/v1/account/appointments/my/cancel',
      'GET /api/v1/account/appointments/my/reminders',
      'PUT /api/v1/account/appointments/my/reminders'
    ])
    expect(calls[1]!.body).toEqual({ id: 'appt-1' })
    expect(calls[3]!.body).toEqual({ methods: ['email'] })
  })

  it('throws SHADE\'s refusal as a ShadeApiError with its key', async () => {
    const { fetch } = fakeFetch(() => ({ status: 409, body: { error: { code: 'CONFLICT', message: 'This time is no longer free', key: 'appointments.errors.timeTaken' } } }))
    const refused = await book({ start: '2026-12-01T09:00:00.000+01:00', fullName: 'Sanne', email: 'sanne@example.org' }, { fetch }).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(ShadeApiError)
    expect(refused).toMatchObject({ status: 409, code: 'CONFLICT', key: 'appointments.errors.timeTaken' })
  })
})
