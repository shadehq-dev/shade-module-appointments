import { contactReference, createdAt, id, type GivenConsent } from '@shadestack/plugin-sdk/server'
import { sql } from 'drizzle-orm'
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

/**
 * The business's locations (decision 0011's scope): staff and managers on the site are given their groups for one of
 * them, and see and manage that location's appointments. Without locations every appointment is the business's.
 */
export const appointmentsLocations = pgTable('appointments_locations', {
  id: id(),
  name: text('name').notNull(),
  createdAt: createdAt()
})

/**
 * Appointments: who booked and why. The time itself is a booking in one of core's calendars
 * (`booking_id`), which keeps slots from being overbooked.
 */
export const appointmentsBookings = pgTable('appointments_bookings', {
  id: id(),
  /** The calendar booking holding the time (core's calendars); none while the visitor has not confirmed (`pending`). */
  bookingId: uuid('booking_id'),
  /** Where it takes place, when the business has locations; null otherwise (or once the location is removed). */
  locationId: uuid('location_id').references(() => appointmentsLocations.id, { onDelete: 'set null' }),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  name: text('name').notNull(),
  /**
   * Who booked: core's contact of the address given (SHADE decision 0053 point 6), never a bare address. Its confirm
   * link proves the address and confirms the contact.
   */
  contactId: contactReference('contact_id').notNull(),
  phone: text('phone').notNull().default(''),
  note: text('note').notNull().default(''),
  /** The language the visitor booked in, for emails. */
  locale: text('locale'),
  /**
   * `pending` (booked on the site, waiting for the visitor's confirmation by email: holds no time; security review S5),
   * `confirmed` or `canceled`.
   */
  status: text('status').notNull().default('confirmed'),
  /** The visitor's IP address as a key for bookings alone (SHADE's `visitorKey`, purpose `appointments.bookings`), never the address. */
  ipHash: text('ip_hash'),
  /** Consent the visitor gave (the checkbox's text and when), if asked (known issue 2.8). */
  consent: jsonb('consent').$type<GivenConsent>(),
  createdAt: createdAt(),
  canceledAt: timestamp('canceled_at', { withTimezone: true })
}, t => [
  index('appointments_bookings_starts_at_idx').on(t.startsAt),
  index('appointments_bookings_location_id_idx').on(t.locationId),
  // Bookings are found by contact: a signed-in visitor's own, privacy and the People screen.
  index('appointments_bookings_contact_id_idx').on(t.contactId),
  // A canceled appointment says when (the state machines audit, S2).
  check('appointments_bookings_canceled_check', sql`${t.status} <> 'canceled' or ${t.canceledAt} is not null`),
  // Only a pending appointment holds no time (security review S5).
  check('appointments_bookings_booked_check', sql`${t.status} = 'pending' or ${t.bookingId} is not null`)
])
