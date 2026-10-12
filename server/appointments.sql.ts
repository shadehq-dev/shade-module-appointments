import type { GivenConsent } from '../../../features/consent/shared/consent'
import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { createdAt, id } from '../../../platform/db/columns'

/**
 * Appointments: who booked and why. The time itself is a booking in the scheduling service's calendar
 * (`booking_id`), which keeps slots from being overbooked.
 */
export const appointmentsBookings = pgTable('appointments_bookings', {
  id: id(),
  /** The calendar booking holding the time (scheduling service). */
  bookingId: uuid('booking_id').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  phone: text('phone').notNull().default(''),
  note: text('note').notNull().default(''),
  /** The language the visitor booked in, for emails. */
  locale: text('locale'),
  status: text('status').notNull().default('confirmed'),
  /** Keyed hash of the visitor's IP (never the IP itself). */
  ipHash: text('ip_hash'),
  /** Consent the visitor gave (the checkbox's text and when), if asked (known issue 2.8). */
  consent: jsonb('consent').$type<GivenConsent>(),
  createdAt: createdAt(),
  canceledAt: timestamp('canceled_at', { withTimezone: true })
}, t => [
  index('appointments_bookings_starts_at_idx').on(t.startsAt)
])
