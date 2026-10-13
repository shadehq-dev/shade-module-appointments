import { and, asc, eq, gte, lt } from 'drizzle-orm'
import * as z from 'zod'
import type { ServiceContext } from '../../../platform/context'
import { notFound, parseInput } from '../../../platform/errors'
import { assertCan } from '../../../platform/permissions'
import { normalizeUuid, toIso } from '../../../platform/service-helpers'
import { recordAudit } from '../../../features/audit/server/audit'
import { getPluginSettings } from '../../../features/plugins/server/plugins'
import { readSiteSettings } from '../../../features/settings/server/settings'
import { availableSlots, cancelBooking, ensureCalendar, reserveSlot, updateCalendar } from '../../../features/scheduling/server/scheduling'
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
  return { siteName: site.siteName, recipients: recipientsOf(settings), timeZone: calendar.settings.timeZone, defaultLocale: site.languages.default }
}

// ─── visitors ────────────────────────────────────────────────────────────────────────────────────

/** Free times between two local dates, with the calendar's time zone for showing them. **Public.** */
export async function listSlots(ctx: ServiceContext, query: z.input<typeof SlotsQuery>): Promise<{ timeZone: string, slots: Slot[] }> {
  const parsed = parseInput(SlotsQuery, query)
  const calendar = await calendarOf(ctx)
  return { timeZone: calendar.settings.timeZone, slots: await availableSlots(ctx, calendar.id, parsed) }
}

/**
 * A visitor books a time. **Public**: no permission check; these are the protection:
 * - honeypot or a form filled in under 3 seconds → pretend success, store nothing;
 * - the route's rate limit (per IP);
 * - the scheduling service only accepts a free slot (CONFLICT otherwise: the visitor picks another).
 * Only a keyed hash of the IP is kept. Emails go out after the booking is stored; a failure is logged, never
 * shown to the visitor.
 */
export async function book(ctx: ServiceContext, input: z.input<typeof BookInput>, meta: { ip: string | null }): Promise<{ ok: true }> {
  const parsed = parseInput(BookInput, input)
  // A bot fills the hidden field, is too fast, or leaves out the time the form was open (the site always sends it).
  if (parsed.website || parsed.elapsedMs === undefined || parsed.elapsedMs < MIN_FILL_MS) return { ok: true }

  const calendar = await calendarOf(ctx)
  const id = crypto.randomUUID()
  const booking = await reserveSlot(ctx, { calendarId: calendar.id, start: parsed.start, source: 'appointments', reference: id })
  let row: Row
  try {
    row = await ctx.db.transaction(async (tx) => {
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
  } catch (error) {
    await cancelBooking(ctx, booking.id)
    throw error
  }

  try {
    await notifyBooked(ctx, { ...toAppointment(row), locale: row.locale }, await emailContext(ctx, calendar))
  } catch (error) {
    console.error('[appointments] confirmation email failed', error)
  }
  return { ok: true }
}

// ─── the business ────────────────────────────────────────────────────────────────────────────────

/** Appointments from today on, earliest first (`all`: canceled ones too). Permission `appointments.read`. */
export async function listAppointments(ctx: ServiceContext, options: { all?: boolean } = {}, now = new Date()): Promise<Appointment[]> {
  assertCan(ctx.actor, 'appointments.read')
  const startOfDay = new Date(now.getTime() - 24 * 3600_000)
  const rows = await ctx.db.select().from(appointmentsBookings)
    .where(and(gte(appointmentsBookings.startsAt, startOfDay), options.all ? undefined : eq(appointmentsBookings.status, 'confirmed')))
    .orderBy(asc(appointmentsBookings.startsAt)).limit(500)
  return rows.map(toAppointment)
}

/** Cancels an appointment, frees its time and tells the visitor. Permission `appointments.manage`. NOT_FOUND. */
export async function cancelAppointment(ctx: ServiceContext, id: string): Promise<Appointment> {
  assertCan(ctx.actor, 'appointments.manage')
  const key = normalizeUuid(id)
  const [current] = key ? await ctx.db.select().from(appointmentsBookings).where(eq(appointmentsBookings.id, key)) : []
  if (!current) throw notFound('Appointment not found')
  if (current.status === 'canceled') return toAppointment(current)
  const row = await ctx.db.transaction(async (tx) => {
    const [updated] = await tx.update(appointmentsBookings).set({ status: 'canceled', canceledAt: new Date() }).where(eq(appointmentsBookings.id, current.id)).returning()
    await recordAudit(tx, ctx, { action: 'appointments.manage', targetType: 'appointment', targetId: current.id, summary: 'Canceled an appointment' })
    return updated!
  })
  await cancelBooking(ctx, current.bookingId)
  try {
    await notifyCanceled(ctx, { ...toAppointment(row), locale: row.locale }, await emailContext(ctx, await calendarOf(ctx)))
  } catch (error) {
    console.error('[appointments] cancellation email failed', error)
  }
  return toAppointment(row)
}

/** The opening hours. Permission `appointments.read`. */
export async function getOpeningHours(ctx: ServiceContext): Promise<CalendarSettings> {
  assertCan(ctx.actor, 'appointments.read')
  return (await calendarOf(ctx)).settings
}

/** Changes the opening hours. Permission `appointments.manage`. Existing appointments stay. */
export async function updateOpeningHours(ctx: ServiceContext, input: unknown): Promise<CalendarSettings> {
  assertCan(ctx.actor, 'appointments.manage')
  return (await updateCalendar(ctx, (await calendarOf(ctx)).id, input as never)).settings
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
