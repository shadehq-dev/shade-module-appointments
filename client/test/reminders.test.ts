import { describe, expect, it } from 'vitest'
import { createReminderChoice } from '../src/reminders.ts'
import { fakeFetch } from './testing/fixtures.ts'

describe('createReminderChoice', () => {
  it('loads the methods, then keeps what SHADE kept of a choice', async () => {
    const { fetch, calls } = fakeFetch(call => ({ body: { methods: [{ name: 'email', chosen: call.method === 'PUT', ready: true }] } }))
    const reminders = createReminderChoice({ fetch })
    await reminders.load()
    expect(reminders.store.getSnapshot()).toEqual({ status: 'idle', data: { methods: [{ name: 'email', chosen: false, ready: true }] }, error: null })
    const statuses: string[] = []
    reminders.store.subscribe(state => statuses.push(state.status))
    await reminders.choose(['email'])
    expect(statuses).toEqual(['idle', 'saving', 'idle'])
    expect(calls[1]).toMatchObject({ method: 'PUT', body: { methods: ['email'] } })
    expect(reminders.store.getSnapshot().data.methods).toEqual([{ name: 'email', chosen: true, ready: true }])
  })

  it('keeps a refusal as its error, and the methods it had', async () => {
    let refuse = false
    const { fetch } = fakeFetch(() => (refuse ? { status: 503, body: { error: { code: 'UNAVAILABLE', message: 'Maintenance', key: 'api.errors.maintenance' } } } : { body: { methods: [] } }))
    const reminders = createReminderChoice({ fetch })
    await reminders.load()
    refuse = true
    await expect(reminders.choose([])).rejects.toMatchObject({ isMaintenance: true })
    expect(reminders.store.getSnapshot()).toMatchObject({ status: 'error', data: { methods: [] }, error: { status: 503, key: 'api.errors.maintenance' } })
  })
})
