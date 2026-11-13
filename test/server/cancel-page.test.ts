import { describe, expect, it } from 'vitest'
import { cancelPage } from '../../server/cancel-page.ts'

const appointment = { id: 'a', location: null, start: '2026-10-19T07:00:00.000Z', end: '2026-10-19T07:30:00.000Z', name: 'Ann <b>', email: 'ann@example.org', phone: '', note: '', status: 'confirmed' as const, consent: null, createdAt: '2026-10-12T07:00:00.000Z' }

describe('cancelPage', () => {
  it('asks first, with a form that posts back to the same link, in the language booked in', async () => {
    const page = cancelPage({ outcome: 'confirmed', appointment, timeZone: 'Europe/Amsterdam', locale: 'en' }, '?id=a&token=t')
    const html = await page.text()
    expect(page.headers.get('content-type')).toContain('text/html')
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('Monday, 19 October 2026, 09:00–09:30')
    expect(html).toContain('<form method="post" action="?id=a&amp;token=t">')
    expect(html).not.toContain('<script')
  })

  it('says what happened, and answers 404 for a link that does not work', async () => {
    expect(await cancelPage({ outcome: 'done', appointment, timeZone: 'Europe/Amsterdam', locale: 'nl' }, '').text()).toContain('is geannuleerd')
    const invalid = cancelPage({ outcome: 'invalid' }, '')
    expect(invalid.status).toBe(404)
    expect(await invalid.text()).toContain('Deze link werkt niet')
    // On a site in English (the site's language, since an invalid link names no appointment).
    expect(await cancelPage({ outcome: 'invalid', locale: 'en' }, '').text()).toContain('This link does not work')
  })
})
