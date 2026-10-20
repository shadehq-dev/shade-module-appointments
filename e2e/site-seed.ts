import { eq } from 'drizzle-orm'
import { ensureCalendar, updateCalendar, type ServiceContext } from '@shadestack/plugin-sdk/server'
import {
  createEntry,
  publishEntry,
  tables
} from '@shadestack/plugin-sdk/testing'

/**
 * The site tests' content (SHADE's site-server.ts runs it once the API has loaded this package; the plugin is on):
 * where new bookings are reported, open every day 08:00–20:00 in half hours, and a booking block on
 * /maak-een-afspraak.
 */
export async function seedSite(ctx: ServiceContext): Promise<void> {
  await ctx.db.update(tables.plugins).set({ settings: { recipients: 'kapper@voorbeeld.test' } }).where(eq(tables.plugins.name, 'appointments'))
  const calendar = await ensureCalendar(ctx, 'appointments', 'default', 'Appointments')
  const day = [{ from: '08:00', to: '20:00' }]
  await updateCalendar(ctx, calendar.id, { slotMinutes: 30, capacity: 1, week: [day, day, day, day, day, day, day], noticeMinutes: 0, daysAhead: 30 })
  const page = await createEntry(ctx, 'pages', { data: { title: 'Maak een afspraak', slug: 'maak-een-afspraak', content: [
    { id: 'booking', type: 'appointments.booking', variant: 'card', props: { headline: 'Maak een afspraak', intro: '', days: '7', submitLabel: 'Boek', successMessage: 'Je afspraak staat vast.', consentLabel: '' } }
  ] } })
  await publishEntry(ctx, 'pages', page.id, {})
}
