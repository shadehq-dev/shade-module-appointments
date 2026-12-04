import { describe, expect, it, vi } from 'vitest'
import type { ServiceContext } from '@shadestack/module-sdk/server'
import { logEmailFailure } from '../../server/notify.ts'

describe('logEmailFailure', () => {
  it('logs the appointment and the kind of error, never the text of the error (SMTP and Brevo name the recipient there)', () => {
    const logged = vi.fn()
    const ctx = { log: { error: logged } } as unknown as ServiceContext
    {
      const error = Object.assign(new Error('550 5.1.1 <ann@example.org>: Recipient address rejected'), { code: 'EENVELOPE' })
      logEmailFailure(ctx, 'confirmation', 'a1b2c3', error)
      logEmailFailure(ctx, 'cancellation', 'd4e5f6', 'ann@example.org refused')
      const output = JSON.stringify(logged.mock.calls)
      expect(output).not.toContain('ann@example.org')
      expect(logged.mock.calls).toEqual([
        ['confirmation email for appointment a1b2c3 failed: Error EENVELOPE'],
        ['cancellation email for appointment d4e5f6 failed: unknown']
      ])
    }
  })
})
