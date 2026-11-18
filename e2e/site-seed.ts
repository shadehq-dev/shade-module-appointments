import { and, eq } from 'drizzle-orm'
import { addDays, ensureCalendar, findOrAddContact, localParts, reserveSlot, updateCalendar, zonedInstant, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { pluginContext, tables } from '@shadestack/plugin-sdk/testing'
import { appointmentsBookings, appointmentsLocations } from '../server/appointments.sql.ts'

/** The people of the staff tests (site/staff.spec.ts). Ann is SHADE's site visitor, with the password it made. */
export const STAFF = {
  /** A manager of Zuid. */
  manager: 'ann@voorbeeld.test',
  /** Staff of Noord. */
  staff: 'sam@voorbeeld.test',
  /** No role: the manager makes them staff. */
  newcomer: 'max@voorbeeld.test'
}

/**
 * The site tests' content (SHADE's site-server.ts runs it once the API has loaded this package; the plugin is on):
 * where new bookings are reported, consent asked (with the default texts), open every day 08:00–20:00 in half hours, two locations with an appointment each.
 * The website plugin's site seed puts this plugin's Booking and Staff starters on pages of their own. Ann (SHADE's site visitor) manages Zuid,
 * Sam is staff of Noord, Max has no role; Sam and Max sign in with Ann's password (their account rows copy hers),
 * and their roles are given here as an admin gives them on the user's screen.
 */
export async function seedSite(ctx: ServiceContext): Promise<void> {
  await ctx.db.update(tables.plugins).set({ settings: { recipients: ['kapper@voorbeeld.test'], requireConsent: true } }).where(eq(tables.plugins.name, 'appointments'))
  // Its staff routes need the optional users capability on, as an admin switches it on the Plugins page.
  await ctx.db.insert(tables.pluginCapabilities).values({ plugin: 'appointments', capability: 'users', state: 'active', params: {} })
    .onConflictDoUpdate({ target: [tables.pluginCapabilities.plugin, tables.pluginCapabilities.capability], set: { state: 'active', reason: null } })
  // The calendar is the plugin's own: its calls run with the context SHADE gives the plugin's code.
  const plugin = pluginContext(ctx, 'appointments')
  const calendar = await ensureCalendar(plugin, 'default', 'Appointments')
  const day = [{ from: '08:00', to: '20:00' }]
  await updateCalendar(plugin, calendar.id, { slotMinutes: 30, capacity: 1, week: [day, day, day, day, day, day, day], noticeMinutes: 0, daysAhead: 30 })

  const [zuid] = await ctx.db.insert(appointmentsLocations).values({ name: 'Zuid' }).returning()
  const [noord] = await ctx.db.insert(appointmentsLocations).values({ name: 'Noord' }).returning()
  // An appointment at each, tomorrow morning; and Max's own at Noord, booked as a guest with his account's address in
  // other letters (site/mine.spec.ts).
  const tomorrow = addDays(localParts(new Date(), calendar.timeZone).date, 1)
  for (const [location, time, name, email] of [[zuid!, '10:00', 'Piet Zuid', 'piet@example.test'], [noord!, '10:30', 'Kees Noord', 'kees@example.test'], [noord!, '11:00', 'Max Nieuw', STAFF.newcomer.toUpperCase()]] as const) {
    const id = crypto.randomUUID()
    const booking = await reserveSlot(plugin, { calendarId: calendar.id, start: zonedInstant(tomorrow, time, calendar.timeZone).toISOString(), reference: id })
    await ctx.db.insert(appointmentsBookings).values({ id, bookingId: booking.id, locationId: location.id, startsAt: new Date(booking.start), endsAt: new Date(booking.end), name, contactId: await findOrAddContact(ctx, { email }), locale: 'nl' })
  }

  // The staff: Ann manages Zuid; Sam and Max get accounts that sign in with Ann's password.
  const [ann] = await ctx.db.select().from(tables.users).where(eq(tables.users.email, STAFF.manager))
  const [credential] = await ctx.db.select().from(tables.userAccounts).where(and(eq(tables.userAccounts.userId, ann!.id), eq(tables.userAccounts.providerId, 'credential')))
  const people = { [STAFF.manager]: ann! }
  for (const [email, name] of [[STAFF.staff, 'Sam Noord'], [STAFF.newcomer, 'Max Nieuw']] as const) {
    const [person] = await ctx.db.insert(tables.users).values({ email, name, emailVerified: true }).returning()
    await ctx.db.insert(tables.userAccounts).values({ accountId: person!.id, providerId: 'credential', userId: person!.id, password: credential!.password })
    people[email] = person!
  }
  await ctx.db.insert(tables.userMemberships).values([
    { userId: people[STAFF.manager]!.id, role: 'appointments:manager', scope: zuid!.id, scopeTable: 'locations' },
    { userId: people[STAFF.staff]!.id, role: 'appointments:staff', scope: noord!.id, scopeTable: 'locations' }
  ])

}
