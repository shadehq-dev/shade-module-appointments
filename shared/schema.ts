import * as z from 'zod'
import { ConsentText, GivenConsent, Id, Timestamp } from '@shadestack/plugin-sdk/shared'

/** The plugin's permission names, registered at runtime by the loader (manifest `permissions`). */
export const APPOINTMENTS_ACTIONS = [
  'appointments.read',
  'appointments.manage'
] as const

declare module '@shadestack/plugin-sdk/shared' {
  interface ActionRegistry {
    'appointments.read': true
    'appointments.manage': true
  }
}

/** A location of the business: the scope of the staff and manager roles (SHADE decision 0011). */
export const Location = z.object({
  id: Id,
  name: z.string()
})
export type Location = z.infer<typeof Location>

/** A new location, as an admin names it. */
export const LocationInput = z.object({
  name: z.string().trim().min(1).max(120)
}).strict()

export const Appointment = z.object({
  id: Id,
  /** Where it takes place; null when the business has no locations (or it was removed). */
  location: Location.nullable(),
  start: Timestamp,
  end: Timestamp,
  name: z.string(),
  email: z.string(),
  phone: z.string(),
  note: z.string(),
  status: z.enum(['confirmed', 'canceled']),
  /** The consent the visitor gave when booking, if the site asked. */
  consent: GivenConsent.nullable(),
  createdAt: Timestamp
})
export type Appointment = z.infer<typeof Appointment>

/** What the site's booking form posts. Untrusted: from anonymous visitors. */
export const BookInput = z.object({
  start: z.iso.datetime({ offset: true }),
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254),
  phone: z.string().trim().max(40).default(''),
  note: z.string().trim().max(1000).default(''),
  /** The page's language, for the confirmation email. */
  locale: z.string().max(10).optional(),
  /** Where, when the business has locations (then required): one of `GET /slots`'s `locations`. */
  location: Id.optional(),
  /** Honeypot: people leave it empty; the service drops filled-in bookings quietly. */
  website: z.string().max(500).optional(),
  /** Milliseconds the form was open; very fast bookings are bots. */
  elapsedMs: z.number().int().min(0).optional(),
  /** The consent checkbox's text, when the visitor ticked it. */
  consent: ConsentText.optional()
})
export type BookInput = z.infer<typeof BookInput>

/**
 * Which days to show free times for. The booking form pages by `offset` (days after today) and `days`, so "today"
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

/**
 * What a manager on the site sends to give or take the staff role of one of their locations (SHADE decision 0011): the
 * person's account by email address. Core checks that they may.
 */
export const StaffMemberInput = z.object({
  email: z.email().max(254),
  location: Id,
  take: z.boolean().optional()
}).strict()
export type StaffMemberInput = z.infer<typeof StaffMemberInput>

/** A location as a signed-in staff member or manager sees it on the site: what they may do there. */
export interface StaffLocation extends Location {
  /** Cancel appointments here (`bookings.manage`). */
  manage: boolean
  /** Give and take the staff role here (`staff.assign`). */
  assign: boolean
}
