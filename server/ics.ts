/*
 * An appointment as an iCalendar file (RFC 5545), sent with the confirmation and the cancellation (BK5), so the time
 * lands in the visitor's own calendar and leaves it again. Written by hand: one event, nothing a library would add.
 * - UID: the appointment's id, a random UUID (RFC 7986 section 5.3), so the cancellation finds the same event.
 * - Times in UTC: the calendar shows them in the visitor's own time zone, and the site's (decision 0017 point 5) needs
 *   no VTIMEZONE.
 * - Only what the visitor needs: when, where and with whom. Never their name, note or the cancel link: a calendar is
 *   often shared with others or synced to a cloud.
 */

/** What the file says about one appointment. */
export interface CalendarEvent {
  /** The appointment's id: the event's UID, the same in the confirmation and the cancellation. */
  id: string
  start: string
  end: string
  /** The event's title, such as "Appointment at Voorbeeld". */
  summary: string
  /** Where: the business and its location. */
  location: string
  /** The business, as the organiser: its name and the address replies go to (the first recipient). */
  organizer: { name: string, email?: string }
  /** The visitor's address: the attendee a cancellation is for (iTIP needs one in a CANCEL). */
  attendee: string
}

const CRLF = '\r\n'

/** A TEXT value (RFC 5545 section 3.3.11): backslash, semicolon, comma and line breaks escaped; other control characters dropped. */
export function escapeText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- control characters are what is removed
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/[\\;,]/g, char => `\\${char}`)
    .replace(/\n/g, '\\n')
}

/** A parameter value (CN), always quoted: no double quotes or control characters can be in one, so they are dropped. */
const paramValue = (value: string) => `"${value.replace(/["\u0000-\u001F\u007F]/g, '')}"`

/** A mailto: URI, as CAL-ADDRESS; characters an address never has in a line are dropped. */
// eslint-disable-next-line no-control-regex -- control characters are what is removed
const mailto = (email: string) => `mailto:${email.replace(/[\u0000- \u007F"]/g, '')}`

/** A date-time in UTC, as `20261019T070000Z`. */
export const utcStamp = (iso: string | Date): string => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

/**
 * Folds a content line (RFC 5545 section 3.1): no line longer than 75 octets of UTF-8 without its CRLF, each
 * continuation starting with one space. A character is never split across lines.
 */
export function foldLine(line: string): string {
  const encoder = new TextEncoder()
  const parts: string[] = []
  let current = ''
  let octets = 0
  for (const char of line) {
    const size = encoder.encode(char).length
    if (octets + size > 75) {
      parts.push(current)
      // The space that starts the continuation counts towards its 75.
      current = ' '
      octets = 1
    }
    current += char
    octets += size
  }
  parts.push(current)
  return parts.join(CRLF)
}

/**
 * The appointment as an `.ics` file: `PUBLISH` when it is booked (an event to add, not an invitation to answer),
 * `CANCEL` when it is canceled, with the same UID, so the calendar removes it, or moves it when a later `PUBLISH` gives a
 * new time (a reschedule). `now`: DTSTAMP. SEQUENCE is the seconds from 2026 to `now`, so every later message about the
 * appointment has a higher one than every earlier, without anything stored.
 */
/** The SEQUENCE of a message sent at `now`: whole seconds since the start of 2026, never below 0. */
export const sequenceAt = (now: Date): number => Math.max(0, Math.floor((now.getTime() - Date.UTC(2026, 0, 1)) / 1000))

export function appointmentCalendar(event: CalendarEvent, method: 'PUBLISH' | 'CANCEL', now = new Date()): string {
  const cancel = method === 'CANCEL'
  const organizer = event.organizer.email
    ? [`ORGANIZER;CN=${paramValue(event.organizer.name)}:${mailto(event.organizer.email)}`]
    : []
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SHADE//Appointments//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${event.id}`,
    `DTSTAMP:${utcStamp(now)}`,
    `DTSTART:${utcStamp(event.start)}`,
    `DTEND:${utcStamp(event.end)}`,
    `SEQUENCE:${sequenceAt(now)}`,
    `STATUS:${cancel ? 'CANCELLED' : 'CONFIRMED'}`,
    `SUMMARY:${escapeText(event.summary)}`,
    ...(event.location ? [`LOCATION:${escapeText(event.location)}`] : []),
    ...organizer,
    // iTIP: a CANCEL names the attendees it is for; a PUBLISH has none (nothing to answer).
    ...(cancel ? [`ATTENDEE:${mailto(event.attendee)}`] : []),
    'TRANSP:OPAQUE',
    'END:VEVENT',
    'END:VCALENDAR'
  ]
  return lines.map(foldLine).join(CRLF) + CRLF
}
