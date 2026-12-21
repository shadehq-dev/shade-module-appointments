import { describe, expect, it } from 'vitest'
import { createMyAppointments } from '../src/my-appointments.ts'
import { fakeFetch } from './testing/fixtures.ts'

const appointment = { id: 'appt-1', start: '2026-12-01T09:00:00.000+01:00', location: null, service: 'Knippen', canceled: false, cancel: true }

describe('createMyAppointments', () => {
  it('loads the visitor\'s appointments', async () => {
    const { fetch } = fakeFetch(() => ({ body: { appointments: [appointment] } }))
    const mine = createMyAppointments({ fetch })
    expect(mine.store.getSnapshot()).toEqual({ status: 'idle', data: { appointments: null, cancelling: null }, error: null })
    await mine.load()
    expect(mine.store.getSnapshot()).toEqual({ status: 'idle', data: { appointments: [appointment], cancelling: null }, error: null })
  })

  it('cancels one, saying which while it does, then reads them again', async () => {
    let canceled = false
    const { fetch, calls } = fakeFetch((call) => {
      if (call.method === 'POST') {
        canceled = true
        return { body: { ok: true } }
      }
      return { body: { appointments: [{ ...appointment, canceled, cancel: !canceled }] } }
    })
    const mine = createMyAppointments({ fetch })
    const seen: (string | null)[] = []
    mine.store.subscribe(state => seen.push(state.data.cancelling))
    await mine.cancel('appt-1')
    expect(calls.map(call => call.method)).toEqual(['POST', 'GET'])
    expect(calls[0]!.body).toEqual({ id: 'appt-1' })
    expect(seen).toContain('appt-1')
    expect(mine.store.getSnapshot()).toMatchObject({ status: 'idle', data: { cancelling: null, appointments: [{ canceled: true, cancel: false }] } })
  })

  it('keeps a visitor who is not signed in as a 401, for the page to send them to sign in', async () => {
    const { fetch } = fakeFetch(() => ({ status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'Sign in first' } } }))
    const mine = createMyAppointments({ fetch })
    await expect(mine.load()).rejects.toMatchObject({ status: 401 })
    expect(mine.store.getSnapshot()).toMatchObject({ status: 'error', error: { status: 401, code: 'UNAUTHORIZED' } })
  })

  it('clears what it was cancelling when the cancellation is refused', async () => {
    const { fetch } = fakeFetch(() => ({ status: 409, body: { error: { code: 'CONFLICT', message: 'This appointment has started already' } } }))
    const mine = createMyAppointments({ fetch })
    await expect(mine.cancel('appt-1')).rejects.toMatchObject({ status: 409 })
    expect(mine.store.getSnapshot()).toMatchObject({ status: 'error', data: { cancelling: null }, error: { status: 409 } })
  })
})
