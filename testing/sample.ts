import { and, desc, eq, gte, inArray } from 'drizzle-orm'
import { contactEmail, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { appointmentsBookings } from '../server/appointments.sql.ts'
import { book, cancelAppointment, confirmOwnAppointment, listSlots } from '../server/service.ts'
import { createService, listServices } from '../server/services.ts'

/*
 * Development only: sample bookings for a local instance's screenshots (the SHADE workspace's `pnpm screenshots:sample`).
 * Never imported by plugin.ts, so not in the plugin's package. Each booking goes the way a visitor's goes, through the
 * plugin's own services: booked in a free time (`book`), confirmed as its link does (`confirmOwnAppointment`, the link
 * taken as used: a sample's contact stays unconfirmed), and a few canceled by the business (`cancelAppointment`). No row is written directly.
 * Every name is made up (`example.org`). The Voorbeeld bicycle workshop's services come first (`seedSampleServices`,
 * batch BK1): each visitor books the one their note asks for, for its length and price.
 */

/** The workshop's services: what each takes and costs (VAT included, in cents). */
export const SAMPLE_SERVICES = [
  { name: 'Lekke band plakken', description: 'Binnenband geplakt of vervangen', minutes: 30, price: 1750 },
  { name: 'Kleine beurt', description: 'Afstellen, smeren en nalopen', minutes: 45, price: 4900 },
  { name: 'Grote beurt', description: 'De hele fiets nagelopen, slijtdelen vervangen', minutes: 90, price: 10900 },
  { name: 'Remmen afstellen', description: 'Remmen en remblokken nagelopen', minutes: 30, price: 2500 },
  { name: 'E-bike check', description: 'Accu, motor en software nagekeken', minutes: 60, price: 6500 }
] as const

type SampleService = (typeof SAMPLE_SERVICES)[number]['name']

interface Visitor { name: string, email: string, note: string, service: SampleService, cancel?: boolean }

const VISITORS: readonly Visitor[] = [
  { name: 'Daan Visser', email: 'daan@example.org', note: 'Lekke band achter', service: 'Lekke band plakken' },
  { name: 'Fenna Smit', email: 'fenna@example.org', note: 'Jaarlijkse beurt', service: 'Grote beurt' },
  { name: 'Ruben Mulder', email: 'ruben@example.org', note: 'Remmen piepen', service: 'Remmen afstellen' },
  { name: 'Lotte de Wit', email: 'lotte@example.org', note: 'Versnellingen afstellen', service: 'Kleine beurt' },
  { name: 'Sem Bos', email: 'sem@example.org', note: 'Bakfiets: complete beurt', service: 'Grote beurt', cancel: true },
  { name: 'Julia Meijer', email: 'julia@example.org', note: 'Verlichting vervangen', service: 'Kleine beurt' },
  { name: 'Milan Dekker', email: 'milan@example.org', note: 'Ketting vervangen', service: 'Kleine beurt' },
  { name: 'Sanne Peeters', email: 'sanne@example.org', note: 'Wiel richten', service: 'Kleine beurt' },
  { name: 'Bram Kok', email: 'bram@example.org', note: 'Nieuwe zadelpen', service: 'Kleine beurt', cancel: true },
  { name: 'Yara Haddou', email: 'yara@example.org', note: 'E-bike: accu nakijken', service: 'E-bike check' },
  { name: 'Thijs van Leeuwen', email: 'thijs@example.org', note: 'Spaak gebroken', service: 'Lekke band plakken' },
  { name: 'Iris Brouwer', email: 'iris@example.org', note: 'Kinderfiets: remmen', service: 'Remmen afstellen' }
]

/**
 * Adds the workshop's services that are not there yet (by name), in their order, through the admin's own service
 * (`createService`). `ctx`: an admin's context of this plugin (`appointments.manage`). Their ids by name.
 */
export async function seedSampleServices(ctx: ServiceContext): Promise<Map<string, string>> {
  const known = new Map((await listServices(ctx)).map(service => [service.name, service.id]))
  for (const service of SAMPLE_SERVICES) {
    if (known.has(service.name)) continue
    const added = await createService(ctx, { name: service.name, description: service.description, minutes: service.minutes, price: { amount: service.price, currency: 'EUR' } })
    known.set(added.name, added.id)
  }
  return known
}

/**
 * Adds the workshop's services (`seedSampleServices`), then books, confirms and partly cancels the sample visitors
 * over the next seven days' free times of their service (the opening hours and its length decide which), spread over
 * the days and the business's locations. `ctx`: an admin's context of this plugin (cancelling
 * needs `appointments.manage`). A visitor who already has a booking from yesterday on is left alone, so a second run adds
 * nothing. Answers how many it booked.
 */
export async function seedSampleBookings(ctx: ServiceContext, now = new Date()): Promise<{ booked: number, canceled: number }> {
  const email = contactEmail(appointmentsBookings.contactId)
  const known = new Set((await ctx.db.select({ email }).from(appointmentsBookings)
    .where(and(inArray(email, VISITORS.map(visitor => visitor.email)), gte(appointmentsBookings.startsAt, new Date(now.getTime() - 86_400_000))))).map(row => row.email))
  const services = await seedSampleServices(ctx)
  const shortest = services.get('Lekke band plakken')
  const opened = await listSlots(ctx, { days: 7, ...(shortest ? { serviceId: shortest } : {}) }, now)
  if (!opened.days.some(day => day.times.length)) throw new Error('No free times in the next seven days: set the opening hours first')

  let booked = 0
  let canceled = 0
  const taken = new Set<string>()
  for (const [n, visitor] of VISITORS.entries()) {
    if (known.has(visitor.email)) continue
    // Their service's free times at their location, as they are now (the visitors before took some).
    const location = opened.locations.length ? opened.locations[n % opened.locations.length]!.id : undefined
    const serviceId = services.get(visitor.service)
    const open = await listSlots(ctx, { days: 7, ...(serviceId ? { serviceId } : {}), ...(location ? { locationId: location } : {}) }, now)
    const days = open.days.filter(day => day.times.length)
    if (!days.length) continue
    // A day in turn, and a time on it a little further each round, so the week fills from morning to evening. A day
    // with no time left (today, late in the day) passes the visitor to the next: everyone is booked on the first run,
    // so a second one, when today is full, finds them all known and adds nothing.
    const round = Math.floor(n / days.length)
    const time = days.map((_, k) => days[(n + k) % days.length]!)
      .map(day => [...day.times.slice((round * 5 + 1) % day.times.length), ...day.times].find(candidate => !taken.has(candidate.start)))
      .find(Boolean)
    if (!time) continue
    taken.add(time.start)
    await book(ctx, {
      start: time.start,
      fullName: visitor.name,
      email: visitor.email,
      note: visitor.note,
      locale: 'nl',
      elapsedMs: 40_000,
      ...(serviceId ? { serviceId } : {}),
      ...(location ? { locationId: location } : {}),
      ...(open.requireConsent ? { consent: open.consentText } : {})
    }, { ip: null }, now)
    const [row] = await ctx.db.select({ id: appointmentsBookings.id }).from(appointmentsBookings)
      .where(and(eq(email, visitor.email), eq(appointmentsBookings.startsAt, new Date(time.start)), eq(appointmentsBookings.status, 'pending')))
      .orderBy(desc(appointmentsBookings.createdAt)).limit(1)
    if (!row) throw new Error(`The booking of ${visitor.name} was not stored`)
    const confirmed = await confirmOwnAppointment(ctx, { subject: row.id, left: 1, use: async () => true }, {}, now)
    if (confirmed.outcome !== 'done') throw new Error(`The booking of ${visitor.name} was not confirmed: ${confirmed.outcome}`)
    booked++
    if (visitor.cancel) {
      await cancelAppointment(ctx, row.id, now)
      canceled++
    }
  }
  return { booked, canceled }
}
