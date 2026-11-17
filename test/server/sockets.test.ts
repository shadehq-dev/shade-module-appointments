import type { ServiceContext } from '@shadestack/plugin-sdk/server'
import { describe, expect, it, vi } from 'vitest'
import { announceSlot, slotsSocket, SLOTS_TOPIC } from '../../server/sockets.ts'

describe('the live free times socket (decision 0011 point 21.6)', () => {
  it('is public with a rate limit, listens to one topic and takes only a refresh, answered on that connection', async () => {
    expect(slotsSocket).toMatchObject({ path: '/slots/live', auth: 'public', rateLimit: { key: 'ip' } })
    expect(Object.keys(slotsSocket.messages)).toEqual(['refresh'])
    expect(slotsSocket.messages.refresh!.safeParse({}).success).toBe(true)
    expect(slotsSocket.messages.refresh!.safeParse({ extra: 1 }).success).toBe(false)
    expect(await slotsSocket.topics({} as ServiceContext, {} as never)).toEqual([SLOTS_TOPIC])
    const connection = { send: vi.fn(), close: vi.fn() }
    await slotsSocket.message({} as ServiceContext, { type: 'refresh', data: {}, params: {} }, connection)
    expect(connection.send).toHaveBeenCalledWith('refreshed')
  })

  it('never stops a booking when the socket cannot be reached', async () => {
    // Not the plugin's own context: sending is refused, recording that is refused too, and announcing carries on.
    await expect(announceSlot({} as ServiceContext, new Date('2026-11-20T09:00:00Z'), false)).resolves.toBeUndefined()
  })
})
