import { validatePlugin } from '../../platform/plugins'
import { describe, expect, it } from 'vitest'
import appointments from './plugin'

describe('appointments manifest', () => {
  it('passes the loader checks', () => {
    expect(() => validatePlugin(appointments)).not.toThrow()
  })
})
