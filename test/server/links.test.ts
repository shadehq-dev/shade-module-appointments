import { fileURLToPath } from 'node:url'
import { readSiteSettings } from '@shadestack/module-sdk/server'
import { testInstance, type TestInstance } from '@shadestack/module-sdk/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import appointments from '../../module.ts'
import { cancelView, confirmView, rescheduleView } from '../../server/links.ts'

const appointment = { id: 'a', location: null, service: null, price: null, start: '2026-10-19T07:00:00.000Z', end: '2026-10-19T07:30:00.000Z', name: 'Ann <b>', email: 'ann@example.org', phone: '', note: '', status: 'confirmed' as const, consent: null, createdAt: '2026-10-12T07:00:00.000Z' }
const shown = { appointment, timeZone: 'Europe/Amsterdam' }

describe('what a visitor\'s links show (SHADE decision 0002 point 21.8)', () => {
  let test: TestInstance
  beforeAll(async () => {
    test = await testInstance([appointments], { modulesDir: fileURLToPath(new URL('../../..', import.meta.url)) })
  })
  afterAll(() => test.close())
  const ctx = () => test.ctx(null)

  it('asks first with one button, in the language booked in, without the name typed', async () => {
    const view = await confirmView(ctx(), { outcome: 'pending', ...shown, locale: 'en' })
    expect(view).toEqual({ status: 'open', language: 'en', title: 'Confirm appointment', text: ['Do you want to confirm your appointment of Monday, 19 October 2026, 09:00–09:30?'], action: { button: 'Confirm appointment' } })
    expect(JSON.stringify(view)).not.toContain('Ann')
    expect(await cancelView(ctx(), { outcome: 'confirmed', ...shown, locale: 'nl' })).toMatchObject({ status: 'open', language: 'nl', action: { button: 'Afspraak annuleren' } })
  })

  it('says what happened, closed; a link that does not work is invalid', async () => {
    expect(await confirmView(ctx(), { outcome: 'done', ...shown, locale: 'nl' })).toMatchObject({ status: 'closed', text: [expect.stringContaining('staat vast')] })
    expect(await confirmView(ctx(), { outcome: 'expired', ...shown, locale: 'en' })).toMatchObject({ status: 'closed', text: [expect.stringContaining('Please book again')] })
    expect(await cancelView(ctx(), { outcome: 'done', ...shown, locale: 'en' })).toMatchObject({ status: 'closed', text: [expect.stringContaining('is cancelled')] })
    // Nothing tells which language the visitor booked in: the site's default.
    const language = (await readSiteSettings(test.owner)).languages.default
    expect(await cancelView(ctx(), { outcome: 'invalid' })).toMatchObject({ status: 'invalid', language })
  })

  it('offers the free times as one choice, or says none is free', async () => {
    const times = [{ start: '2026-10-20T07:00:00.000Z', end: '2026-10-20T07:30:00.000Z' }]
    expect(await rescheduleView(ctx(), { outcome: 'pending', ...shown, locale: 'en', times })).toMatchObject({
      status: 'open',
      action: { button: 'Move appointment', choose: { legend: 'New time', options: [{ value: times[0]!.start, label: 'Tuesday, 20 October 2026, 09:00–09:30' }] } }
    })
    expect(await rescheduleView(ctx(), { outcome: 'pending', ...shown, locale: 'en', times: [] })).toMatchObject({ status: 'closed', text: [expect.stringContaining('No other time is free')] })
    expect(await rescheduleView(ctx(), { outcome: 'used', ...shown, locale: 'en' })).toMatchObject({ status: 'closed', text: [expect.stringContaining('used already')] })
  })
})
