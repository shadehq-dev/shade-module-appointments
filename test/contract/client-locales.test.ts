import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/*
 * The client package's error texts are the visitor errors of the plugin's routes, in the words the admin shows
 * (`admin/locales`): every key a visitor route refuses with, in English and Dutch, the same text.
 */

const read = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')) as { appointments: { errors: Record<string, string> } }
/** The keys the visitor routes (`/slots`, `/book`, `/waitlist`) refuse with. */
const VISITOR_ERRORS = ['cannotBook', 'fullyBooked', 'timeFree', 'timeTaken']

describe('the client package\'s error texts', () => {
  for (const language of ['en', 'nl']) {
    it(`are the visitor errors in ${language}, as the admin's`, () => {
      const shipped = read(`client/locales/${language}.json`).appointments.errors
      const admin = read(`admin/locales/${language}.json`).appointments.errors
      expect(Object.keys(shipped).sort()).toEqual(VISITOR_ERRORS)
      for (const key of VISITOR_ERRORS) expect(shipped[key]).toBe(admin[key])
    })
  }
})
