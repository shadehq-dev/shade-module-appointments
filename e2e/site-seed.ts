import { and, eq } from 'drizzle-orm'
import { addDays, ensureCalendar, localParts, reserveSlot, updateCalendar, zonedInstant, type ServiceContext } from '@shadestack/plugin-sdk/server'
import {
  createEntry,
  publishEntry,
  tables
} from '@shadestack/plugin-sdk/testing'
import { appointmentsBookings, appointmentsLocations } from '../server/appointments.sql'

/** The people of the staff tests (site/staff.spec.ts). Ann is SHADE's site visitor, with the password it made. */
export const STAFF = {
  /** A manager of Zuid. */
  manager: 'ann@voorbeeld.test',
  /** Staff of Noord. */
  staff: 'sam@voorbeeld.test',
  /** No group: the manager makes them staff. */
  newcomer: 'max@voorbeeld.test'
}

/**
 * The site tests' content (SHADE's site-server.ts runs it once the API has loaded this package; the plugin is on):
 * where new bookings are reported, open every day 08:00–20:00 in half hours, two locations with an appointment each,
 * a booking block on /maak-een-afspraak and a staff block on /medewerkers. Ann (SHADE's site visitor) manages Zuid,
 * Sam is staff of Noord, Max has no group; Sam and Max sign in with Ann's password (their account rows copy hers),
 * and their groups are given here as an admin gives them on the visitor's screen.
 */
export async function seedSite(ctx: ServiceContext): Promise<void> {
  await ctx.db.update(tables.plugins).set({ settings: { recipients: 'kapper@voorbeeld.test' } }).where(eq(tables.plugins.name, 'appointments'))
  // Its staff routes need the optional users capability on, as an admin switches it on the Plugins page.
  await ctx.db.insert(tables.pluginCapabilities).values({ plugin: 'appointments', capability: 'users', state: 'active', params: {} })
    .onConflictDoUpdate({ target: [tables.pluginCapabilities.plugin, tables.pluginCapabilities.capability], set: { state: 'active', reason: null } })
  const calendar = await ensureCalendar(ctx, 'appointments', 'default', 'Appointments')
  const day = [{ from: '08:00', to: '20:00' }]
  await updateCalendar(ctx, calendar.id, { slotMinutes: 30, capacity: 1, week: [day, day, day, day, day, day, day], noticeMinutes: 0, daysAhead: 30 })

  const [zuid] = await ctx.db.insert(appointmentsLocations).values({ name: 'Zuid' }).returning()
  const [noord] = await ctx.db.insert(appointmentsLocations).values({ name: 'Noord' }).returning()
  // An appointment at each, tomorrow morning.
  const tomorrow = addDays(localParts(new Date(), calendar.timeZone).date, 1)
  for (const [location, time, name, email] of [[zuid!, '10:00', 'Piet Zuid', 'piet@example.test'], [noord!, '10:30', 'Kees Noord', 'kees@example.test']] as const) {
    const id = crypto.randomUUID()
    const booking = await reserveSlot(ctx, { calendarId: calendar.id, start: zonedInstant(tomorrow, time, calendar.timeZone).toISOString(), source: 'appointments', reference: id })
    await ctx.db.insert(appointmentsBookings).values({ id, bookingId: booking.id, locationId: location.id, startsAt: new Date(booking.start), endsAt: new Date(booking.end), name, email, locale: 'nl' })
  }

  // The staff: Ann manages Zuid; Sam and Max get accounts that sign in with Ann's password.
  const [ann] = await ctx.db.select().from(tables.visitors).where(eq(tables.visitors.email, STAFF.manager))
  const [credential] = await ctx.db.select().from(tables.visitorAccounts).where(and(eq(tables.visitorAccounts.userId, ann!.id), eq(tables.visitorAccounts.providerId, 'credential')))
  const people = { [STAFF.manager]: ann! }
  for (const [email, name] of [[STAFF.staff, 'Sam Noord'], [STAFF.newcomer, 'Max Nieuw']] as const) {
    const [person] = await ctx.db.insert(tables.visitors).values({ email, name, emailVerified: true }).returning()
    await ctx.db.insert(tables.visitorAccounts).values({ accountId: person!.id, providerId: 'credential', userId: person!.id, password: credential!.password })
    people[email] = person!
  }
  await ctx.db.insert(tables.visitorMemberships).values([
    { visitorId: people[STAFF.manager]!.id, groupName: 'appointments:manager', scope: zuid!.id, scopeTable: 'locations' },
    { visitorId: people[STAFF.staff]!.id, groupName: 'appointments:staff', scope: noord!.id, scopeTable: 'locations' }
  ])

  const page = await createEntry(ctx, 'website-pages', { data: { title: 'Maak een afspraak', slug: 'maak-een-afspraak', content: [
    { id: 'booking', type: 'appointments.booking', variant: 'card', props: { headline: 'Maak een afspraak', intro: '', days: '7', submitLabel: 'Boek', successMessage: 'Je afspraak staat vast.', consentLabel: '' } }
  ] } })
  await publishEntry(ctx, 'website-pages', page.id, {})
  const staffPage = await createEntry(ctx, 'website-pages', { data: { title: 'Medewerkers', slug: 'medewerkers', content: [
    { id: 'staff', type: 'appointments.staff', variant: 'list', props: { headline: 'Afspraken van je vestiging', intro: '' } }
  ] } })
  await publishEntry(ctx, 'website-pages', staffPage.id, {})
}
