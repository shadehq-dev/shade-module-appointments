import { describe, expect, it } from 'vitest'
import { confirmPage } from '../../server/confirm-page.ts'

const appointment = { id: 'a', location: null, start: '2026-10-19T07:00:00.000Z', end: '2026-10-19T07:30:00.000Z', name: 'Ann <b>', email: 'ann@example.org', phone: '', note: '', status: 'confirmed' as const, consent: null, createdAt: '2026-10-12T07:00:00.000Z' }

describe('confirmPage', () => {
  it('asks first, with a form that posts back to the same link, in the language booked in, without the name typed', async () => {
    const page = confirmPage({ outcome: 'pending', appointment, timeZone: 'Europe/Amsterdam', locale: 'en' }, '?id=a&token=t')
    const html = await page.text()
    expect(page.headers.get('content-type')).toContain('text/html')
    expect(page.headers.get('cache-control')).toBe('no-store')
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('Monday, 19 October 2026, 09:00–09:30')
    expect(html).toContain('<form method="post" action="?id=a&amp;token=t">')
    expect(html).not.toContain('Ann')
    expect(html).not.toContain('<script')
  })

  it('says what happened: confirmed, or book again when the time is gone or the link ran out; 404 for a link that does not work', async () => {
    expect(await confirmPage({ outcome: 'done', appointment, timeZone: 'Europe/Amsterdam', locale: 'nl' }, '').text()).toContain('staat vast')
    expect(await confirmPage({ outcome: 'gone', appointment, timeZone: 'Europe/Amsterdam', locale: 'nl' }, '').text()).toContain('Maak een nieuwe afspraak')
    expect(await confirmPage({ outcome: 'expired', appointment, timeZone: 'Europe/Amsterdam', locale: 'en' }, '').text()).toContain('Please book again')
    const invalid = confirmPage({ outcome: 'invalid' }, '')
    expect(invalid.status).toBe(404)
    expect(await invalid.text()).toContain('Deze link werkt niet')
  })
})
