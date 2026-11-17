import { and, asc, eq, gte, lt } from 'drizzle-orm'
import { addDays, assertCan, localParts, notFound, zonedInstant, type PluginMcpTool, type ServiceContext } from '@shadestack/plugin-sdk/server'
import * as z from 'zod'
import { appointmentsBookings, appointmentsLocations } from './appointments.sql.ts'
import { calendarOf, listSlots } from './service.ts'

/*
 * The AI's read-only tools for the appointments (BK6): an assistant can answer "what does Noord look like tomorrow?"
 * from the same bookings as the Appointments screen. Each is `safe-for-ai`, gated by `appointments.ai.read` (granted to
 * `ai`; the screen's `appointments.read` shows who booked, so the AI never holds it), and each handler checks it again. They give times and places only:
 * never a visitor's name, address, phone number or note, and nothing that books, moves or cancels.
 */

/** A tool, safe for the AI and read-only (core checks its action at load and before each call). */
function tool<I extends z.ZodObject>(spec: { name: string, description: string, input: I, handler: (ctx: ServiceContext, input: z.output<I>) => Promise<unknown> }): PluginMcpTool {
  // Kept: core parses the input with `spec.input` before it calls the handler, which TypeScript can't relate to the
  // SDK's one handler type for every tool.
  return { spec: { ...spec, action: 'appointments.ai.read', readOnly: true } as unknown as PluginMcpTool['spec'], exposure: 'safe-for-ai' }
}

const Day = z.iso.date().optional().describe('A date, such as 2026-11-18, in the business\'s time zone; today when left out')
const LocationId = z.uuid().optional().describe('A location\'s id (from appointments_today\'s locations)')

/** What one booking shows: when, where and for how long. Never who. */
interface BookingTime { start: string, end: string, location: string | null }

async function bookingsBetween(ctx: ServiceContext, from: Date, to: Date, locationId?: string): Promise<BookingTime[]> {
  const rows = await ctx.db.select({ startsAt: appointmentsBookings.startsAt, endsAt: appointmentsBookings.endsAt, location: appointmentsLocations.name })
    .from(appointmentsBookings)
    .leftJoin(appointmentsLocations, eq(appointmentsBookings.locationId, appointmentsLocations.id))
    .where(and(
      eq(appointmentsBookings.status, 'confirmed'),
      gte(appointmentsBookings.startsAt, from),
      lt(appointmentsBookings.startsAt, to),
      ...(locationId ? [eq(appointmentsBookings.locationId, locationId)] : [])
    ))
    .orderBy(asc(appointmentsBookings.startsAt), asc(appointmentsBookings.id))
    .limit(500)
  return rows.map(row => ({ start: row.startsAt.toISOString(), end: row.endsAt.toISOString(), location: row.location }))
}

const locationsOf = (ctx: ServiceContext) => ctx.db.select({ id: appointmentsLocations.id, name: appointmentsLocations.name }).from(appointmentsLocations).orderBy(asc(appointmentsLocations.name), asc(appointmentsLocations.id))

export const appointmentsTools: PluginMcpTool[] = [
  tool({
    name: 'appointments_today',
    description: 'The confirmed appointments of one day (today unless date is given) in the business\'s time zone, earliest first: start, end and location. Also lists the business\'s locations, by id. Times and places only; there is nothing about who booked. Canceled and unconfirmed bookings are left out.',
    input: z.object({ date: Day }),
    handler: async (ctx, input) => {
      assertCan(ctx.actor, 'appointments.ai.read')
      const calendar = await calendarOf(ctx)
      const date = input.date ?? localParts(new Date(), calendar.timeZone).date
      const appointments = await bookingsBetween(ctx, zonedInstant(date, '00:00', calendar.timeZone), zonedInstant(addDays(date, 1), '00:00', calendar.timeZone))
      return { timeZone: calendar.timeZone, date, count: appointments.length, appointments, locations: await locationsOf(ctx) }
    }
  }),
  tool({
    name: 'appointments_week',
    description: 'The confirmed appointments of the 7 days from a date (today unless from is given) in the business\'s time zone: per day, how many and each one\'s start, end and location. Times and places only; there is nothing about who booked.',
    input: z.object({ from: Day }),
    handler: async (ctx, input) => {
      assertCan(ctx.actor, 'appointments.ai.read')
      const calendar = await calendarOf(ctx)
      const from = input.from ?? localParts(new Date(), calendar.timeZone).date
      const appointments = await bookingsBetween(ctx, zonedInstant(from, '00:00', calendar.timeZone), zonedInstant(addDays(from, 7), '00:00', calendar.timeZone))
      const days = Array.from({ length: 7 }, (_, index) => ({ date: addDays(from, index), appointments: [] as BookingTime[] }))
      for (const appointment of appointments) days.find(day => day.date === localParts(new Date(appointment.start), calendar.timeZone).date)?.appointments.push(appointment)
      return { timeZone: calendar.timeZone, from, count: appointments.length, days: days.map(day => ({ date: day.date, count: day.appointments.length, appointments: day.appointments })) }
    }
  }),
  tool({
    name: 'appointments_free_times',
    description: 'The times a visitor could book now, from a date (today unless from is given) over 1 to 14 days, per day, in the business\'s time zone, and the last date that can be booked. Free times are the business\'s own; they are not per location.',
    input: z.object({ from: Day, days: z.number().int().min(1).max(14).default(7).describe('How many days, 1 to 14') }),
    handler: async (ctx, input) => {
      assertCan(ctx.actor, 'appointments.ai.read')
      const answer = await listSlots(ctx, { ...(input.from ? { from: input.from } : {}), days: input.days })
      return { timeZone: answer.timeZone, from: answer.from, to: answer.to, lastDate: answer.lastDate, days: answer.days.map(day => ({ date: day.date, times: day.times.map(time => time.start) })) }
    }
  }),
  tool({
    name: 'appointments_location_day',
    description: 'One location\'s day (today unless date is given): its confirmed appointments, earliest first, with start and end, and the free times of that day. Give the location\'s id from appointments_today. Times only; there is nothing about who booked.',
    input: z.object({ location: z.uuid().describe('A location\'s id (from appointments_today\'s locations)'), date: Day }),
    handler: async (ctx, input) => {
      assertCan(ctx.actor, 'appointments.ai.read')
      const [location] = await ctx.db.select({ id: appointmentsLocations.id, name: appointmentsLocations.name }).from(appointmentsLocations).where(eq(appointmentsLocations.id, input.location))
      if (!location) throw notFound('Location not found')
      const calendar = await calendarOf(ctx)
      const date = input.date ?? localParts(new Date(), calendar.timeZone).date
      const [appointments, free] = await Promise.all([
        bookingsBetween(ctx, zonedInstant(date, '00:00', calendar.timeZone), zonedInstant(addDays(date, 1), '00:00', calendar.timeZone), location.id),
        listSlots(ctx, { from: date, to: date })
      ])
      return { timeZone: calendar.timeZone, date, location, count: appointments.length, appointments: appointments.map(({ start, end }) => ({ start, end })), freeTimes: free.slots.map(slot => slot.start) }
    }
  })
]
