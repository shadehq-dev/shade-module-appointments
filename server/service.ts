import { and, asc, eq, gte, lt } from 'drizzle-orm'
import * as z from 'zod'
import type { ServiceContext } from '../../../platform/context'
import { notFound, parseInput, validation } from '../../../platform/errors'
import { assertCan } from '../../../platform/permissions'
import { normalizeUuid, toIso } from '../../../platform/service-helpers'
import { recordAudit } from '../../../features/audit/server/audit'
import { getPluginSettings } from '../../../features/plugins/server/plugins'
import { readSiteSettings } from '../../../features/settings/server/settings'
import { availableSlots, cancelBooking, ensureCalendar, reserveSlot, updateCalendar } from '../../../features/scheduling/server/scheduling'
import { addDays, localParts, zonedInstant } from '../../../features/scheduling/server/time'
import type { Calendar, CalendarSettings, Slot } from '../../../features/scheduling/shared/scheduling'
import { BookInput, SlotsQuery, type Appointment } from '../shared/schema'
import { appointmentsBookings } from './appointments.sql'
import { notifyBooked, notifyCanceled } from './notify'

/*
 * Appointments (decision 0012: the first plugin on the scheduling service). Visitors book a free time on the
 * site; the business sees the appointments in the admin and sets its opening hours there. Confirmations go out by
 * email.
 */

type Row = typeof appointmentsBookings.$inferSelect

/** Bookings faster than this after the form loaded are bots. */
const MIN_FILL_MS = 3000

const toAppointment = (row: Row): Appointment => ({
  id: row.id,
  start: toIso(row.startsAt),
  end: toIso(row.endsAt),
  name: row.name,
  email: row.email,
  phone: row.phone,
  note: row.note,
  status: row.status as Appointment['status'],
  consent: row.consent ?? null,
  createdAt: toIso(row.createdAt)
})

/** The plugin's one calendar. */
export const calendarOf = (ctx: ServiceContext): Promise<Calendar> => ensureCalendar(ctx, 'appointments', 'default', 'Appointments')

const Address = z.email().max(254)

/** The valid addresses in the "Send new appointments to" setting (comma or line separated). */
export function recipientsOf(settings: Record<string, unknown>): string[] {
  const text = typeof settings.recipients === 'string' ? settings.recipients : ''
  return text.split(/[\s,;]+/).map(entry => entry.trim()).filter(entry => Address.safeParse(entry).success)
}

async function emailContext(ctx: ServiceContext, calendar: Calendar) {
  const [site, settings] = await Promise.all([readSiteSettings(ctx.db), getPluginSettings(ctx, 'appointments')])
  return { siteName: site.siteName, recipients: recipientsOf(settings), timeZone: calendar.timeZone, defaultLocale: site.languages.default }
}

/** The context with its database handle swapped for a transaction (the lazy getters stay intact). */
const within = (ctx: ServiceContext, tx: ServiceContext['db']): ServiceContext => Object.create(ctx, { db: { value: tx } }) as ServiceContext

// ─── visitors ────────────────────────────────────────────────────────────────────────────────────

/**
 * Free times between two local dates (in the site's time zone), with that time zone for showing them, and the last
 * date that can be booked (`lastDate`), so the booking block knows when there is no "later". **Public.**
 */
export async function listSlots(ctx: ServiceContext, query: z.input<typeof SlotsQuery>, now = new Date()): Promise<{ timeZone: string, from: string, to: string, lastDate: string, requireConsent: boolean, slots: Slot[] }> {
  const parsed = parseInput(SlotsQuery, query)
  const calendar = await calendarOf(ctx)
  const today = localParts(now, calendar.timeZone).date
  const from = parsed.from ?? addDays(today, parsed.offset ?? 0)
  const to = parsed.to ?? addDays(from, (parsed.days ?? 14) - 1)
  const slots = from <= to ? await availableSlots(ctx, calendar.id, { from, to }, now) : []
  const requireConsent = (await getPluginSettings(ctx, 'appointments')).requireConsent === true
  return { timeZone: calendar.timeZone, from, to, lastDate: addDays(today, calendar.settings.daysAhead), requireConsent, slots }
}

/**
 * A visitor books a time. **Public**: no permission check; these are the protection:
 * - honeypot or a form filled in under 3 seconds → pretend success, store nothing;
 * - the route's rate limit (per IP);
 * - the scheduling service only accepts a free slot (CONFLICT otherwise: the visitor picks another).
 * The slot and the appointment are written in one transaction: both or neither. Only a keyed hash of the IP is kept. Emails go out after the booking is stored; a failure is logged, never
 * shown to the visitor.
 */
export async function book(ctx: ServiceContext, input: z.input<typeof BookInput>, meta: { ip: string | null }): Promise<{ ok: true }> {
  const parsed = parseInput(BookInput, input)
  // A bot fills the hidden field, is too fast, or leaves out the time the form was open (the site always sends it).
  if (parsed.website || parsed.elapsedMs === undefined || parsed.elapsedMs < MIN_FILL_MS) return { ok: true }
  // The business requires consent (the plugin's *Require consent* setting): the block sends the text the visitor ticked.
  if ((await getPluginSettings(ctx, 'appointments')).requireConsent === true && !parsed.consent) {
    throw validation('Invalid input', [{ path: 'consent', message: 'Agree to how your details are used to book' }])
  }

  const calendar = await calendarOf(ctx)
  const id = crypto.randomUUID()
  const row = await ctx.db.transaction(async (tx) => {
    const booking = await reserveSlot(within(ctx, tx as unknown as ServiceContext['db']), { calendarId: calendar.id, start: parsed.start, source: 'appointments', reference: id })
    const [inserted] = await tx.insert(appointmentsBookings).values({
      id,
      bookingId: booking.id,
      startsAt: new Date(booking.start),
      endsAt: new Date(booking.end),
      name: parsed.name,
      email: parsed.email,
      phone: parsed.phone,
      note: parsed.note,
      locale: parsed.locale ?? null,
      ipHash: meta.ip && ctx.vault ? ctx.vault.hash(meta.ip) : null,
      // What the visitor ticked, and when (known issue 2.8).
      consent: parsed.consent ? { text: parsed.consent, at: new Date().toISOString() } : null
    }).returning()
    await recordAudit(tx, ctx, { action: 'appointments.book', targetType: 'appointment', targetId: id, summary: 'Received an appointment booking' })
    return inserted!
  })

  try {
    await notifyBooked(ctx, { ...toAppointment(row), locale: row.locale }, await emailContext(ctx, calendar))
  } catch (error) {
    console.error('[appointments] confirmation email failed', error)
  }
  return { ok: true }
}

// ─── the business ────────────────────────────────────────────────────────────────────────────────

/** The start of today, in the site's time zone. */
const startOfToday = (calendar: Calendar, now: Date) => zonedInstant(localParts(now, calendar.timeZone).date, '00:00', calendar.timeZone)

/**
 * Appointments from the start of today (in the site's time zone) on, earliest first (`all`: canceled ones too).
 * Permission `appointments.read`.
 */
export async function listAppointments(ctx: ServiceContext, options: { all?: boolean } = {}, now = new Date()): Promise<Appointment[]> {
  assertCan(ctx.actor, 'appointments.read')
  const startOfDay = startOfToday(await calendarOf(ctx), now)
  const rows = await ctx.db.select().from(appointmentsBookings)
    .where(and(gte(appointmentsBookings.startsAt, startOfDay), options.all ? undefined : eq(appointmentsBookings.status, 'confirmed')))
    .orderBy(asc(appointmentsBookings.startsAt)).limit(500)
  return rows.map(toAppointment)
}

/**
 * Cancels an appointment, frees its time (in the same transaction) and tells the visitor. Permission
 * `appointments.manage`. NOT_FOUND.
 */
export async function cancelAppointment(ctx: ServiceContext, id: string): Promise<Appointment> {
  assertCan(ctx.actor, 'appointments.manage')
  const key = normalizeUuid(id)
  const [current] = key ? await ctx.db.select().from(appointmentsBookings).where(eq(appointmentsBookings.id, key)) : []
  if (!current) throw notFound('Appointment not found')
  if (current.status === 'canceled') return toAppointment(current)
  const row = await ctx.db.transaction(async (tx) => {
    const [updated] = await tx.update(appointmentsBookings).set({ status: 'canceled', canceledAt: new Date() }).where(eq(appointmentsBookings.id, current.id)).returning()
    await cancelBooking(within(ctx, tx as unknown as ServiceContext['db']), current.bookingId, 'appointments')
    await recordAudit(tx, ctx, { action: 'appointments.manage', targetType: 'appointment', targetId: current.id, summary: 'Canceled an appointment' })
    return updated!
  })
  try {
    await notifyCanceled(ctx, { ...toAppointment(row), locale: row.locale }, await emailContext(ctx, await calendarOf(ctx)))
  } catch (error) {
    console.error('[appointments] cancellation email failed', error)
  }
  return toAppointment(row)
}

/** The opening hours, and the site's time zone they are in. Permission `appointments.read`. */
export async function getOpeningHours(ctx: ServiceContext): Promise<CalendarSettings & { timeZone: string }> {
  assertCan(ctx.actor, 'appointments.read')
  const calendar = await calendarOf(ctx)
  return { ...calendar.settings, timeZone: calendar.timeZone }
}

/** Changes the opening hours. Permission `appointments.manage`. Existing appointments stay. */
export async function updateOpeningHours(ctx: ServiceContext, input: unknown): Promise<CalendarSettings & { timeZone: string }> {
  assertCan(ctx.actor, 'appointments.manage')
  const calendar = await updateCalendar(ctx, (await calendarOf(ctx)).id, input as never)
  return { ...calendar.settings, timeZone: calendar.timeZone }
}

/**
 * Confirmed appointments today and tomorrow (in the site's time zone): the sidebar badge (decision 1 of section 5).
 * Permission `appointments.read`.
 */
export async function soonCount(ctx: ServiceContext, now = new Date()): Promise<{ count: number }> {
  assertCan(ctx.actor, 'appointments.read')
  const calendar = await calendarOf(ctx)
  const today = localParts(now, calendar.timeZone).date
  const rows = await ctx.db.select({ id: appointmentsBookings.id }).from(appointmentsBookings).where(and(
    eq(appointmentsBookings.status, 'confirmed'),
    gte(appointmentsBookings.startsAt, now),
    lt(appointmentsBookings.startsAt, zonedInstant(addDays(today, 2), '00:00', calendar.timeZone))
  ))
  return { count: rows.length }
}

/** Confirmed appointments starting within the next `hours` (switching the plugin off checks these). */
export async function upcomingCount(ctx: ServiceContext, hours: number, now = new Date()): Promise<number> {
  const rows = await ctx.db.select({ id: appointmentsBookings.id }).from(appointmentsBookings).where(and(
    eq(appointmentsBookings.status, 'confirmed'),
    gte(appointmentsBookings.startsAt, now),
    lt(appointmentsBookings.startsAt, new Date(now.getTime() + hours * 3600_000))
  ))
  return rows.length
}
