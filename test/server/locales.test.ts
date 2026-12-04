import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { messages, textsIn } from '@shadestack/module-sdk/server'
import { setModuleLocales, testInstance, type TestInstance } from '@shadestack/module-sdk/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import appointments from '../../module.ts'
import { confirmView } from '../../server/links.ts'
import { reminderMessage } from '../../server/notify.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const localesDir = join(root, 'locales')
const read = (language: string) => JSON.parse(readFileSync(join(localesDir, `${language}.json`), 'utf8')) as Record<string, unknown>
const keysOf = (value: unknown, prefix = ''): string[] =>
  typeof value === 'string' ? [prefix] : Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) => keysOf(inner, prefix ? `${prefix}.${key}` : key))

describe('the locale files', () => {
  it('have exactly the same keys in English and Dutch', () => {
    expect(keysOf(read('nl')).sort()).toEqual(keysOf(read('en')).sort())
  })

  it('hold every key the server code and the starters ask for', () => {
    const have = new Set(keysOf(read('en')))
    const used = new Set<string>()
    const files = [...readdirSync(join(root, 'server')).map(name => join(root, 'server', name)), ...readdirSync(join(root, 'shared')).map(name => join(root, 'shared', name))]
    for (const file of files.filter(name => name.endsWith('.ts'))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/'((?:starters|notify|links)\.[\w.]+)'/g)) used.add(match[1]!)
    }
    expect(used.size).toBeGreaterThan(50)
    expect([...used].filter(key => !have.has(key))).toEqual([])
  })
})

describe('a third language needs no code, only a locale file', () => {
  let test: TestInstance
  let folder: string
  beforeAll(async () => {
    test = await testInstance([appointments], { modulesDir: join(root, '..') })
    // The shipped files, and a German one with a few keys.
    folder = mkdtempSync(join(tmpdir(), 'appointments-de-'))
    mkdirSync(folder, { recursive: true })
    for (const language of ['en', 'nl']) writeFileSync(join(folder, `${language}.json`), readFileSync(join(localesDir, `${language}.json`)))
    writeFileSync(join(folder, 'de.json'), JSON.stringify({
      notify: { reminderSubject: 'Erinnerung: Ihr Termin bei {site}', reminder: 'Guten Tag {name},\n\nEine Erinnerung an Ihren Termin bei {site}:' },
      links: { confirm: { title: 'Termin bestätigen' } },
      starters: { booking: { label: 'Termin buchen' } }
    }))
    setModuleLocales('appointments', folder)
  })
  afterAll(async () => {
    setModuleLocales('appointments', localesDir)
    await test.close()
  })

  it('writes the visitor\'s reminder in German, and a text German lacks in the default language', async () => {
    const appointment = { start: '2026-10-19T07:00:00.000Z', end: '2026-10-19T07:30:00.000Z', name: 'Ann', email: 'ann@example.org', locale: 'de', service: null, price: null }
    const message = await reminderMessage(test.ctx(null), appointment, { siteName: 'Voorbeeld', recipients: [], timeZone: 'Europe/Amsterdam' })
    expect(message.subject).toBe('Erinnerung: Ihr Termin bei Voorbeeld')
    expect(message.text).toContain('Guten Tag Ann,')
    // The words German does not have yet come from the site's default language (Dutch in this test site).
    expect(message.text).toContain('Kun je niet?')
    expect((await messages(test.ctx(null), 'de-AT')).t('notify.reminderSubject', { site: 'X' })).toBe('Erinnerung: Ihr Termin bei X')
  })

  it('names the service and its price in the reminder, in the visitor\'s language (batch BK1)', async () => {
    const appointment = { start: '2026-10-19T07:00:00.000Z', end: '2026-10-19T08:30:00.000Z', name: 'Ann', email: 'ann@example.org', locale: 'nl', service: { id: 's1', name: 'Grote beurt' }, price: { amount: 10900, currency: 'EUR' } }
    const message = await reminderMessage(test.ctx(null), appointment, { siteName: 'Voorbeeld', recipients: [], timeZone: 'Europe/Amsterdam' })
    expect(message.text).toMatch(/Dienst: Grote beurt, €\s109,00/)
  })

  it('shows a link page in German, with the booked language', async () => {
    const view = await confirmView(test.ctx(null), { outcome: 'pending', locale: 'de' })
    expect(view).toMatchObject({ status: 'open', language: 'de', title: 'Termin bestätigen' })
  })

  it('gives a starter\'s text in German, the default language where German has none', async () => {
    expect(await textsIn(test.ctx(null), 'starters.booking.label', { languages: ['de', 'nl'] })).toEqual({ de: 'Termin buchen', nl: 'Afspraak maken' })
    expect(await textsIn(test.ctx(null), 'starters.booking.props.headline', { languages: ['de'] })).toEqual({ de: 'Kop' })
  })
})
