import { contactReference, createdAt, id, type GivenConsent } from '@shadestack/module-sdk/server'
import { sql } from 'drizzle-orm'
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

/**
 * The business's locations (decision 0009's scope): hosts and booking managers on the site are given their groups for one of
 * them, and see and manage that location's appointments. Without locations every appointment is the business's.
 */
export const appointmentsLocations = pgTable('appointments_locations', {
  id: id(),
  name: text('name').notNull(),
  createdAt: createdAt()
})

/**
 * How appointments are booked within the opening hours (`BookingRules`; moved from SHADE's calendars, decision 0002
 * point 22): the business's (`default`) and a location's own (`location:<id>`), one row per location.
 */
export const appointmentsCalendar = pgTable('appointments_calendar', {
  key: text('key').primaryKey(),
  slotMinutes: integer('slot_minutes').notNull().default(30),
  capacity: integer('capacity').notNull().default(1),
  bufferMinutes: integer('buffer_minutes').notNull().default(0),
  noticeMinutes: integer('notice_minutes').notNull().default(120),
  daysAhead: integer('days_ahead').notNull().default(60),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date())
}, t => [
  check('appointments_calendar_check', sql`${t.slotMinutes} between 5 and 480 and ${t.capacity} between 1 and 100 and ${t.bufferMinutes} between 0 and 240 and ${t.noticeMinutes} between 0 and 43200 and ${t.daysAhead} between 1 and 365`)
])

/**
 * What can be booked (batch BK1): each service its own length and, when the business shows one, its price (SHADE's
 * `Money`: whole cents and the currency, kept per row). Every service is offered at every location. A service still on
 * bookings is archived rather than deleted: gone from the site, kept on its bookings.
 */
export const appointmentsServices = pgTable('appointments_services', {
  id: id(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** How long it takes, in minutes: the end of its appointments. */
  durationMinutes: integer('duration_minutes').notNull(),
  /** Its price in the currency's minor units, VAT included; null: no price shown. */
  priceAmount: integer('price_amount'),
  priceCurrency: text('price_currency').notNull().default('EUR'),
  /** Its place in the booking form's list, lowest first. */
  position: integer('position').notNull().default(0),
  /** When it was taken off the site (null: offered). */
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date())
}, t => [
  check('appointments_services_check', sql`${t.durationMinutes} between 5 and 480 and ${t.durationMinutes} % 5 = 0 and (${t.priceAmount} is null or ${t.priceAmount} >= 0)`)
])

/**
 * Appointments: who booked and why. The time itself is a hold on SHADE's holds (`hold_id`, decision 0002 point 21.5),
 * which keeps times from being overbooked.
 */
export const appointmentsBookings = pgTable('appointments_bookings', {
  id: id(),
  /** The hold on the time (SHADE's holds, confirmed); none while the visitor has not confirmed (`pending`) or waits (`waiting`). */
  holdId: uuid('hold_id'),
  /** Its claim on the waitlist of a full time (SHADE's holds), while `waiting`, and kept once accepted. */
  claimId: uuid('claim_id'),
  /** Where it takes place, when the business has locations; null otherwise (or once the location is removed). */
  locationId: uuid('location_id').references(() => appointmentsLocations.id, { onDelete: 'set null' }),
  /** What was booked (batch BK1); null without services, or once the service was deleted. */
  serviceId: uuid('service_id').references(() => appointmentsServices.id, { onDelete: 'set null' }),
  /** The service's price when it was booked (minor units, VAT included), so a later change of price leaves it be; null: none shown. */
  priceAmount: integer('price_amount'),
  priceCurrency: text('price_currency'),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  name: text('name').notNull(),
  /**
   * Who booked: core's contact of the address given (SHADE decision 0002 point 24), never a bare address. Its confirm
   * link proves the address and confirms the contact.
   */
  contactId: contactReference('contact_id').notNull(),
  phone: text('phone').notNull().default(''),
  note: text('note').notNull().default(''),
  /** The language the visitor booked in, for emails. */
  locale: text('locale'),
  /**
   * `pending` (booked on the site, waiting for the visitor's confirmation by email: holds no time; security review S5),
   * `waiting` (on the waitlist of a full time, until an offer of it is accepted), `confirmed` or `canceled`.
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
  index('appointments_bookings_service_id_idx').on(t.serviceId),
  // A price always says its currency.
  check('appointments_bookings_price_check', sql`(${t.priceAmount} is null) = (${t.priceCurrency} is null)`),
  // A canceled appointment says when (the state machines audit, S2).
  check('appointments_bookings_canceled_check', sql`${t.status} <> 'canceled' or ${t.canceledAt} is not null`),
  // Only a pending or waiting appointment holds no time (security review S5).
  check('appointments_bookings_booked_check', sql`${t.status} in ('pending', 'waiting') or ${t.holdId} is not null`)
])
