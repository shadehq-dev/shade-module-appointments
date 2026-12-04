import { and, eq } from 'drizzle-orm'
import { addDays, findOrAddContact, localParts, readSiteSettings, zonedInstant, type ServiceContext } from '@shadestack/module-sdk/server'
import { moduleContext, tables, setModuleSettings, grantCapability } from '@shadestack/module-sdk/testing'
import { appointmentsBookings, appointmentsLocations } from '../server/appointments.sql.ts'
import { takeSlot } from '../server/calendar.ts'
import { updateOpeningHours } from '../server/service.ts'

/** The people of the host tests (site/host.spec.ts). Ann is SHADE's site visitor, with the password it made. */
export const HOST = {
  /** A manager of Zuid. */
  bookingManager: 'ann@voorbeeld.test',
  /** Host of Noord. */
  host: 'sam@voorbeeld.test',
  /** No role: the manager makes them host. */
  newcomer: 'max@voorbeeld.test'
}

/**
 * The site tests' content (SHADE's site-server.ts runs it once the API has loaded this package; the module is on):
 * where new bookings are reported, consent asked (with the default texts), open every day 08:00–20:00 in half hours, two locations with an appointment each.
 * The website module's site seed puts this module's Booking and Host starters on pages of their own. Ann (SHADE's site visitor) manages Zuid,
 * Sam is host of Noord, Max has no role; Sam and Max sign in with Ann's password (their account rows copy hers),
 * and their roles are given here as an admin gives them on the account's screen.
 */
export async function seedSite(ctx: ServiceContext): Promise<void> {
  await setModuleSettings(ctx.db, 'appointments', { recipients: ['kapper@voorbeeld.test'], requireConsent: true })
  // Its host routes need the optional accounts capability on, as an admin switches it on the Modules page.
  await grantCapability(ctx.db, 'appointments', 'accounts')
  // The opening hours and holds are the module's own: its calls run with the context SHADE gives the module's code.
  const plugin = moduleContext(ctx, 'appointments')
  const day = [{ from: '08:00', to: '20:00' }]
  await updateOpeningHours(plugin, {}, { rules: { week: [day, day, day, day, day, day, day] }, booking: { slotMinutes: 30, capacity: 1, noticeMinutes: 0, daysAhead: 30 } })
  const { timeZone } = await readSiteSettings(ctx.db)

  const [zuid] = await ctx.db.insert(appointmentsLocations).values({ name: 'Zuid' }).returning()
  const [noord] = await ctx.db.insert(appointmentsLocations).values({ name: 'Noord' }).returning()
  // An appointment at each, tomorrow morning; and Max's own at Noord, booked as a guest with his account's address in
  // other letters (site/mine.spec.ts).
  const tomorrow = addDays(localParts(new Date(), timeZone).date, 1)
  for (const [location, time, name, email] of [[zuid!, '10:00', 'Piet Zuid', 'piet@example.test'], [noord!, '10:30', 'Kees Noord', 'kees@example.test'], [noord!, '11:00', 'Max Nieuw', HOST.newcomer.toUpperCase()]] as const) {
    const id = crypto.randomUUID()
    const taken = await takeSlot(plugin, { start: zonedInstant(tomorrow, time, timeZone), locationId: location.id, appointmentId: id })
    await ctx.db.insert(appointmentsBookings).values({ id, holdId: taken.holdId, locationId: location.id, startsAt: taken.start, endsAt: taken.end, name, contactId: await findOrAddContact(ctx, { email }), locale: 'nl' })
  }

  // The host: Ann manages Zuid; Sam and Max get accounts that sign in with Ann's password.
  const [ann] = await ctx.db.select().from(tables.accounts).where(eq(tables.accounts.email, HOST.bookingManager))
  const [credential] = await ctx.db.select().from(tables.accountCredentials).where(and(eq(tables.accountCredentials.accountId, ann!.id), eq(tables.accountCredentials.providerId, 'credential')))
  const people = { [HOST.bookingManager]: ann! }
  for (const [email, name] of [[HOST.host, 'Sam Noord'], [HOST.newcomer, 'Max Nieuw']] as const) {
    const [person] = await ctx.db.insert(tables.accounts).values({ email, name }).returning()
    // Better Auth's copy of the account, where whether its address is confirmed is kept (SHADE decision 0010).
    await ctx.db.insert(tables.accountLogins).values({ id: person!.id, email, name, emailVerified: true })
    await ctx.db.insert(tables.accountCredentials).values({ providerAccountId: person!.id, providerId: 'credential', accountId: person!.id, password: credential!.password })
    people[email] = person!
  }
  await ctx.db.insert(tables.accountRoles).values([
    { accountId: people[HOST.bookingManager]!.id, role: 'appointments:booking-manager', scope: zuid!.id, scopeTable: 'locations' },
    { accountId: people[HOST.host]!.id, role: 'appointments:host', scope: noord!.id, scopeTable: 'locations' }
  ])

}
