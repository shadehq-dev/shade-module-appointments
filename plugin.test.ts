import { fileURLToPath } from 'node:url'
import { checkPluginTexts, validatePlugin } from '@shadestack/plugin-sdk/testing'
import { describe, expect, it } from 'vitest'
import appointments from './plugin'

describe('appointments manifest', () => {
  it('passes the loader checks', () => {
    expect(() => validatePlugin(appointments)).not.toThrow()
  })

  it('has its texts in English and Dutch: admin texts, block labels and error messages', () => {
    expect(checkPluginTexts(appointments, fileURLToPath(new URL('.', import.meta.url)))).toEqual([])
  })
})
