import { validatePlugin } from '@shadecms/plugin-sdk/testing'
import { describe, expect, it } from 'vitest'
import appointments from './plugin'

describe('appointments manifest', () => {
  it('passes the loader checks', () => {
    expect(() => validatePlugin(appointments)).not.toThrow()
  })
})
