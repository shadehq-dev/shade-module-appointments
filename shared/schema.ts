import * as z from 'zod'
import { Id, Timestamp } from '../../../platform/common'
import { ConsentText, GivenConsent } from '../../../features/consent/shared/consent'

/** The plugin's permission names, registered at runtime by the loader (manifest `permissions`). */
export const APPOINTMENTS_ACTIONS = [
  'appointments.read',
  'appointments.manage'
] as const

declare module '../../../platform/actions' {
  interface ActionRegistry {
    'appointments.read': true
    'appointments.manage': true
  }
}

export const Appointment = z.object({
  id: Id,
  start: Timestamp,
  end: Timestamp,
  name: z.string(),
  email: z.string(),
  phone: z.string(),
  note: z.string(),
  status: z.enum(['confirmed', 'canceled']),
  /** The consent the visitor gave when booking, if the block asked. */
  consent: GivenConsent.nullable(),
  createdAt: Timestamp
})
export type Appointment = z.infer<typeof Appointment>

/** What the booking block posts. Untrusted: from anonymous visitors. */
export const BookInput = z.object({
  start: z.iso.datetime({ offset: true }),
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254),
  phone: z.string().trim().max(40).default(''),
  note: z.string().trim().max(1000).default(''),
  /** The page's language, for the confirmation email. */
  locale: z.string().max(10).optional(),
  /** Honeypot: people leave it empty; the service drops filled-in bookings quietly. */
  website: z.string().max(500).optional(),
  /** Milliseconds the form was open; very fast bookings are bots. */
  elapsedMs: z.number().int().min(0).optional(),
  /** The consent checkbox's text, when the visitor ticked it. */
  consent: ConsentText.optional()
})
export type BookInput = z.infer<typeof BookInput>

/**
 * Which days to show free times for. The booking block pages by `offset` (days after today) and `days`, so "today"
 * is the business's, in the site's time zone, not the visitor's; `from`/`to` (local dates) also work.
 */
export const SlotsQuery = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  offset: z.coerce.number().int().min(0).max(366).optional(),
  days: z.coerce.number().int().min(1).max(62).optional()
})

export const ListAppointmentsQuery = z.object({
  /** Also the canceled ones. */
  all: z.stringbool().optional()
})
