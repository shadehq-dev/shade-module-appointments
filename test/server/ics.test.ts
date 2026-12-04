import { fileURLToPath } from 'node:url'
import { messages } from '@shadestack/module-sdk/server'
import { testInstance, type TestInstance } from '@shadestack/module-sdk/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import appointments from '../../module.ts'
import { appointmentCalendar, escapeText, foldLine, sequenceAt, type CalendarEvent, utcStamp } from '../../server/ics.ts'
import { calendarAttachment } from '../../server/notify.ts'

const event: CalendarEvent = {
  id: '0b6f3c1e-5a2d-4c8e-9f10-2a3b4c5d6e7f',
  start: '2026-10-19T07:00:00.000Z',
  end: '2026-10-19T07:30:00.000Z',
  summary: 'Afspraak bij Voorbeeld',
  location: 'Voorbeeld, Noord',
  organizer: { name: 'Voorbeeld', email: 'afspraken@example.org' },
  attendee: 'ann@example.org'
}
const now = new Date('2026-10-01T12:34:56.789Z')
const octets = (line: string) => new TextEncoder().encode(line).length
/** The content lines unfolded again (RFC 5545 section 3.1). */
const unfold = (text: string) => text.replace(/\r\n /g, '').split('\r\n').filter(Boolean)

describe('escapeText', () => {
  it('escapes backslash, semicolon, comma and line breaks, and drops other control characters (a tab may stay)', () => {
    expect(escapeText('a\\b;c,d\ne\r\nf\rg')).toBe('a\\\\b\\;c\\,d\\ne\\nf\\ng')
    expect(escapeText('tab\there\u0000\u007F')).toBe('tab\there')
    expect(escapeText('Café: 10:00')).toBe('Café: 10:00')
  })
})

describe('foldLine', () => {
  it('leaves a line of 75 octets as it is', () => {
    expect(foldLine('x'.repeat(75))).toBe('x'.repeat(75))
  })

  it('folds at 75 octets, each continuation starting with a space that counts', () => {
    const folded = foldLine('x'.repeat(200))
    const lines = folded.split('\r\n')
    expect(lines.map(octets)).toEqual([75, 75, 52])
    expect(lines.slice(1).every(line => line.startsWith(' '))).toBe(true)
    expect(folded.replace(/\r\n /g, '')).toBe('x'.repeat(200))
  })

  it('never splits a character of several octets', () => {
    const line = `SUMMARY:${'é'.repeat(40)}${'😀'.repeat(20)}`
    const lines = foldLine(line).split('\r\n')
    expect(lines.every(part => octets(part) <= 75)).toBe(true)
    expect(lines.join('').replace(/^SUMMARY:/, '').replace(/ /g, '')).toBe(`${'é'.repeat(40)}${'😀'.repeat(20)}`)
    expect(foldLine(line).replace(/\r\n /g, '')).toBe(line)
  })
})

describe('utcStamp', () => {
  it('writes a moment in UTC, without milliseconds', () => {
    expect(utcStamp('2026-10-19T09:00:00+02:00')).toBe('20261019T070000Z')
    expect(utcStamp(now)).toBe('20261001T123456Z')
  })
})

describe('appointmentCalendar', () => {
  it('writes one event to add, in UTC, with CRLF line ends', () => {
    const text = appointmentCalendar(event, 'PUBLISH', now)
    expect(text.endsWith('\r\n')).toBe(true)
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
    expect(unfold(text)).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//SHADE//Appointments//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      'UID:0b6f3c1e-5a2d-4c8e-9f10-2a3b4c5d6e7f',
      'DTSTAMP:20261001T123456Z',
      'DTSTART:20261019T070000Z',
      'DTEND:20261019T073000Z',
      // Seconds from 2026 to DTSTAMP: 1 October 2026, 12:34:56 UTC.
      `SEQUENCE:${(Date.UTC(2026, 9, 1, 12, 34, 56) - Date.UTC(2026, 0, 1)) / 1000}`,
      'STATUS:CONFIRMED',
      'SUMMARY:Afspraak bij Voorbeeld',
      'LOCATION:Voorbeeld\\, Noord',
      'ORGANIZER;CN="Voorbeeld":mailto:afspraken@example.org',
      'TRANSP:OPAQUE',
      'END:VEVENT',
      'END:VCALENDAR'
    ])
  })

  it('calls the same event off: CANCEL, the same UID, a higher SEQUENCE and the attendee', () => {
    const lines = unfold(appointmentCalendar(event, 'CANCEL', new Date(now.getTime() + 1000)))
    expect(lines).toContain('METHOD:CANCEL')
    expect(lines).toContain(`UID:${event.id}`)
    // Any later message outranks the earlier ones: a cancel, or a move to a new time.
    expect(lines).toContain(`SEQUENCE:${sequenceAt(now) + 1}`)
    expect(lines).toContain('STATUS:CANCELLED')
    expect(lines).toContain('ATTENDEE:mailto:ann@example.org')
  })

  it('leaves the organiser out without an address, and keeps names from breaking a line or a parameter', () => {
    const text = appointmentCalendar({ ...event, summary: 'Bij "De Zaak";\r\nX-EVIL:1', organizer: { name: 'De "Zaak"\r\nX-EVIL:1' } }, 'PUBLISH', now)
    const lines = unfold(text)
    expect(lines.some(line => line.startsWith('ORGANIZER'))).toBe(false)
    expect(lines).toContain('SUMMARY:Bij "De Zaak"\\;\\nX-EVIL:1')
    expect(lines.some(line => line.startsWith('X-EVIL'))).toBe(false)
    const withOrganizer = unfold(appointmentCalendar({ ...event, organizer: { name: 'De "Zaak"\r\nX-EVIL:1', email: 'a@example.org' } }, 'PUBLISH', now))
    expect(withOrganizer).toContain('ORGANIZER;CN="De ZaakX-EVIL:1":mailto:a@example.org')
  })

  it('folds a long location and keeps every line within 75 octets', () => {
    const text = appointmentCalendar({ ...event, location: `Voorbeeld, ${'Lange Straatnaam '.repeat(10)}` }, 'PUBLISH', now)
    expect(text.split('\r\n').every(line => octets(line) <= 75)).toBe(true)
    expect(unfold(text).find(line => line.startsWith('LOCATION:'))).toBe(`LOCATION:Voorbeeld\\, ${'Lange Straatnaam '.repeat(10)}`)
  })
})

describe('calendarAttachment', () => {
  let test: TestInstance
  beforeAll(async () => {
    test = await testInstance([appointments], { modulesDir: fileURLToPath(new URL('../../..', import.meta.url)) })
  })
  afterAll(() => test.close())
  const words = (language: string) => messages(test.ctx(null), language)
  const appointment = { id: event.id, start: event.start, end: event.end, email: 'ann@example.org', location: { id: 'l1', name: 'Noord' }, service: null }
  const context = { siteName: 'Voorbeeld', recipients: ['afspraken@example.org'] }
  const decode = (content: string) => new TextDecoder().decode(Uint8Array.from(atob(content), char => char.charCodeAt(0)))

  it('is a text/calendar file in the visitor\'s language, with the business and location as where', async () => {
    const file = calendarAttachment(await words('nl'), appointment, context, 'PUBLISH', now)
    expect(file).toMatchObject({ filename: 'afspraak.ics', contentType: 'text/calendar' })
    const lines = unfold(decode(file.content))
    expect(lines).toContain('SUMMARY:Afspraak bij Voorbeeld')
    expect(lines).toContain('LOCATION:Voorbeeld\\, Noord')
    expect(lines).toContain('ORGANIZER;CN="Voorbeeld":mailto:afspraken@example.org')
  })

  it('names the service booked as the event (batch BK1)', async () => {
    const lines = unfold(decode(calendarAttachment(await words('nl'), { ...appointment, service: { id: 's1', name: 'Grote beurt' } }, context, 'PUBLISH', now).content))
    expect(lines).toContain('SUMMARY:Grote beurt bij Voorbeeld')
  })

  it('says only the business without a location, in the site\'s language when the visitor\'s is unknown, as UTF-8', async () => {
    const file = calendarAttachment(await words('en'), { ...appointment, location: null }, { ...context, siteName: 'Café Zuid' }, 'CANCEL', now)
    expect(file.filename).toBe('appointment.ics')
    const lines = unfold(decode(file.content))
    expect(lines).toContain('SUMMARY:Appointment at Café Zuid')
    expect(lines).toContain('LOCATION:Café Zuid')
    expect(lines).toContain('METHOD:CANCEL')
  })

  it('holds nothing the visitor typed but their address in a cancellation', async () => {
    const text = decode(calendarAttachment(await words('nl'), { ...appointment, name: 'Ann Secret', note: 'my knee' } as typeof appointment, context, 'PUBLISH', now).content)
    expect(text).not.toContain('Ann')
    expect(text).not.toContain('knee')
    expect(text).not.toContain('ann@example.org')
  })
})
