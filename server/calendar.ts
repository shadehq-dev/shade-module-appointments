import { eq } from 'drizzle-orm'
import {
  addDays,
  confirmHold,
  conflict,
  ensureTimeRules,
  findTimeRules,
  heldRanges,
  hold,
  inTransaction,
  isShadeError,
  localParts,
  parseInput,
  peakHeld,
  periodsOn,
  readSiteSettings,
  releaseHold,
  toIso,
  zonedInstant,
  type ServiceContext,
  type TimeRules
} from '@shadestack/module-sdk/server'
import { BookingRules, SaveOpeningHoursInput, type TimeSlot } from '../shared/schema.ts'
import { appointmentsCalendar } from './appointments.sql.ts'

/*
 * The module's calendar (decision 0002 point 22: what SHADE's calendars did for it, built on the business layer):
 * - when it is open: SHADE's time rules, the business's (`default`), and a location's own where it has them
 *   (`location:<id>`, the business's otherwise);
 * - how it is booked: the booking rules (`appointments_calendar`), the business's (`default`) and a location's own,
 *   one row per location, kept and given up with its opening hours (Dimitri, 18 November 2026);
 * - how long: a service's own length (batch BK1), or the slot length without one. The slot length is the grid times
 *   start on ("every 30 minutes"); an appointment of 90 minutes starts on it and takes 90 minutes of the opening hours;
 * - what is taken: SHADE's holds, one resource per location (`calendar:location:<id>`, or `calendar:default` without
 *   one), one confirmed hold per appointment over its whole length: each location has its places. SHADE's holds count a
 *   location's places as the sum of every hold that overlaps a time, not the most at one moment: with 2 places, a
 *   90-minute appointment is refused where two 30-minute ones follow each other inside it, though only one place is
 *   ever in use. It never overbooks; a count of the peak is a later change in SHADE's holds (Dimitri, 25 November 2026).
 * Times are in the site's time zone.
 */

/** The holds' resource of a location's appointments, or the business's without locations. */
export const resourceOf = (locationId: string | null | undefined): string => `calendar:${hoursKey(locationId)}`

/** The location a resource is of (null: the business's), or undefined for a resource that is not one of these. */
export function locationOfResource(resource: string): string | null | undefined {
  if (resource === resourceOf(null)) return null
  const match = /^calendar:location:([0-9a-f-]{36})$/.exec(resource)
  return match ? match[1]! : undefined
}

/** The time rules of a location's opening hours, or the business's without locations. */
export const hoursKey = (locationId: string | null | undefined): string => locationId ? `location:${locationId}` : 'default'

/** A location's opening hours, or the business's when it has none of its own (or without a location). */
export async function rulesFor(ctx: ServiceContext, locationId: string | null | undefined): Promise<TimeRules> {
  const own = locationId ? await findTimeRules(ctx, hoursKey(locationId)) : null
  return (own ?? await ensureTimeRules(ctx, hoursKey(null))).rules
}

/** The booking rules with when they were last saved (null: never, a location following the business's), and the site's time zone everything is in. */
export interface Calendar {
  booking: BookingRules
  updatedAt: string | null
  timeZone: string
}

const DEFAULT = hoursKey(null)

const bookingOf = (row: typeof appointmentsCalendar.$inferSelect): BookingRules => {
  const { key: _key, updatedAt: _updatedAt, ...booking } = row
  return BookingRules.parse(booking)
}

/**
 * A location's booking rules, or the business's when it has none of its own (or without a location), made with their
 * defaults the first time; and the site's time zone.
 */
export async function calendarOf(ctx: ServiceContext, locationId?: string | null): Promise<Calendar> {
  const [own] = locationId ? await ctx.db.select().from(appointmentsCalendar).where(eq(appointmentsCalendar.key, hoursKey(locationId))) : []
  if (!own) await ctx.db.insert(appointmentsCalendar).values({ key: DEFAULT }).onConflictDoNothing()
  const [[row], site] = await Promise.all([own ? [own] : ctx.db.select().from(appointmentsCalendar).where(eq(appointmentsCalendar.key, DEFAULT)), readSiteSettings(ctx.db)])
  return { booking: bookingOf(row!), updatedAt: locationId && !own ? null : toIso(row!.updatedAt), timeZone: site.timeZone }
}

/**
 * Replaces the booking rules of `key` (`default`, or a location's: made if new), in `ctx`'s transaction. With
 * `baseUpdatedAt` (when the screen loaded them; null: none were stored), rules saved since are not overwritten:
 * CONFLICT `appointments.errors.changedMeanwhile`, as SHADE answers for its own.
 */
export async function saveBookingRules(ctx: ServiceContext, key: string, input: unknown): Promise<void> {
  const { baseUpdatedAt, ...rules } = parseInput(SaveOpeningHoursInput.shape.booking, input)
  const [current] = await ctx.db.select().from(appointmentsCalendar).where(eq(appointmentsCalendar.key, key)).for('update')
  if (baseUpdatedAt !== undefined && (baseUpdatedAt === null ? null : Date.parse(baseUpdatedAt)) !== (current ? current.updatedAt.getTime() : null)) {
    throw conflict({ key: 'appointments.errors.changedMeanwhile' }, 'Someone else changed this meanwhile. Reload to see their changes.')
  }
  const saved = current
    ? await ctx.db.update(appointmentsCalendar).set(rules).where(eq(appointmentsCalendar.key, key)).returning()
    : await ctx.db.insert(appointmentsCalendar).values({ key, ...rules }).onConflictDoNothing().returning()
  if (!saved.length) throw conflict({ key: 'appointments.errors.changedMeanwhile' }, 'Someone else changed this meanwhile. Reload to see their changes.')
}

/** A location's own booking rules go: it follows the business's again. */
export async function deleteBookingRules(ctx: ServiceContext, key: string): Promise<void> {
  if (key === DEFAULT) return
  await ctx.db.delete(appointmentsCalendar).where(eq(appointmentsCalendar.key, key))
}

/**
 * The slots of a local date: times starting every `slotMinutes` within its opening periods, each `minutes` long (the
 * slot length without one) and ending within the same period, earliest first.
 */
function slotsOn(rules: TimeRules, booking: BookingRules, date: string, timeZone: string, minutes = booking.slotMinutes): { start: Date, end: Date }[] {
  const out: { start: Date, end: Date }[] = []
  for (const period of periodsOn(rules, date)) {
    const [fromHours, fromMinutes] = period.from.split(':').map(Number) as [number, number]
    const [toHours, toMinutes] = period.to.split(':').map(Number) as [number, number]
    for (let minute = fromHours * 60 + fromMinutes; minute + minutes <= toHours * 60 + toMinutes; minute += booking.slotMinutes) {
      const time = (at: number) => `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`
      out.push({ start: zonedInstant(date, time(minute), timeZone), end: zonedInstant(date, time(minute + minutes), timeZone) })
    }
  }
  return out
}

const MAX_DAYS = 62

/**
 * Free times of a location (or the business) between two local dates (at most 62 days), with how many more fit: the
 * opening hours cut into slots `minutes` long (a service's; the slot length without one), without those too soon
 * (`noticeMinutes`), too far ahead (`daysAhead`) or full. A held time keeps its buffer free on both sides.
 */
export async function freeSlots(ctx: ServiceContext, query: SlotsBetween, now = new Date()): Promise<TimeSlot[]> {
  return (await bookableTimes(ctx, query, now)).free
}

/** Which days, where and how long: what `freeSlots` and `bookableTimes` take. */
export interface SlotsBetween {
  from: string
  to: string
  locationId?: string | null
  minutes?: number
}

/**
 * The bookable times between two local dates, as `freeSlots` counts them, split in two: `free`, with how many more fit,
 * and `full`, where none does (a waitlist's times: SHADE's holds, decision 0002 point 21.5). Earliest first.
 */
export async function bookableTimes(ctx: ServiceContext, query: SlotsBetween, now = new Date()): Promise<{ free: TimeSlot[], full: { start: string, end: string }[] }> {
  const [{ booking, timeZone }, rules] = await Promise.all([calendarOf(ctx, query.locationId), rulesFor(ctx, query.locationId)])
  const today = localParts(now, timeZone).date
  const last = [query.to, addDays(query.from, MAX_DAYS - 1), addDays(today, booking.daysAhead)].sort()[0]!
  const earliest = now.getTime() + booking.noticeMinutes * 60_000
  const open: { start: Date, end: Date }[] = []
  for (let date = query.from; date <= last; date = addDays(date, 1)) open.push(...slotsOn(rules, booking, date, timeZone, query.minutes).filter(slot => slot.start.getTime() >= earliest))
  const times: { free: TimeSlot[], full: { start: string, end: string }[] } = { free: [], full: [] }
  if (!open.length) return times
  const held = await heldRanges(ctx, resourceOf(query.locationId), { during: { start: open[0]!.start, end: new Date(Math.max(...open.map(slot => slot.end.getTime()))) }, bufferMinutes: booking.bufferMinutes, at: now })
  for (const slot of open) {
    // Counted as SHADE's holds count a booking: the most places in use at one moment of the time, buffer included.
    const left = booking.capacity - peakHeld(held, slot, booking.bufferMinutes)
    const time = { start: slot.start.toISOString(), end: slot.end.toISOString() }
    if (left > 0) times.free.push({ ...time, left })
    else times.full.push(time)
  }
  return times
}

/**
 * The slot starting at `start`, `minutes` long (the slot length without), when it is one of the location's (or the
 * business's) and bookable now: on the grid, within the opening hours, not too soon and not too far ahead. Null otherwise.
 */
export async function slotAt(ctx: ServiceContext, start: Date, locationId: string | null | undefined, now = new Date(), minutes?: number): Promise<{ start: Date, end: Date } | null> {
  const [{ booking, timeZone }, rules] = await Promise.all([calendarOf(ctx, locationId), rulesFor(ctx, locationId)])
  const date = localParts(start, timeZone).date
  const slot = slotsOn(rules, booking, date, timeZone, minutes).find(candidate => candidate.start.getTime() === start.getTime())
  if (!slot || slot.start.getTime() < now.getTime() + booking.noticeMinutes * 60_000 || date > addDays(localParts(now, timeZone).date, booking.daysAhead)) return null
  return slot
}

/**
 * Takes one place at the time starting at `start`, `minutes` long (a service's; the slot length without), for an appointment: a confirmed hold under the holds' lock, so two
 * visitors never take the last place both. CONFLICT `appointments.errors.cannotBook` for a time that is not one of the
 * location's slots, too soon or too far ahead; `appointments.errors.fullyBooked` when it is full. In `ctx`'s
 * transaction when it is on one. The hold's id.
 */
export async function takeSlot(ctx: ServiceContext, input: { start: Date, locationId?: string | null, appointmentId: string, minutes?: number }, now = new Date()): Promise<{ holdId: string, start: Date, end: Date }> {
  const slot = await slotAt(ctx, input.start, input.locationId, now, input.minutes)
  if (!slot) throw conflict({ key: 'appointments.errors.cannotBook' }, 'This time cannot be booked')
  const { booking } = await calendarOf(ctx, input.locationId)
  return inTransaction(ctx, async (inTx) => {
    let held
    try {
      // Held for a moment and confirmed at once: an appointment's time counts until it is released.
      held = await hold(inTx, { resource: resourceOf(input.locationId), capacity: booking.capacity, during: slot, bufferMinutes: booking.bufferMinutes, expiresAt: new Date(now.getTime() + 60_000), group: `appointment:${input.appointmentId}` }, now)
    } catch (error) {
      if (isShadeError(error) && error.key === 'holds.errors.full') throw conflict({ key: 'appointments.errors.fullyBooked' }, 'This time is fully booked')
      throw error
    }
    await confirmHold(inTx, held.id, {}, now)
    return { holdId: held.id, start: slot.start, end: slot.end }
  })
}

/** Gives an appointment's time back (its hold released), in `ctx`'s transaction. */
export async function freeSlot(ctx: ServiceContext, holdId: string, now = new Date()): Promise<void> {
  await releaseHold(ctx, holdId, now)
}
