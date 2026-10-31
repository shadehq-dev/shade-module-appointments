import { lt, sql } from 'drizzle-orm'
import { cancelBooking, definePlugin } from '@shadestack/plugin-sdk/server'
import { APPOINTMENTS_ACTIONS } from './shared/schema'
import { appointmentsBookings, appointmentsLocations } from './server/appointments.sql'
import { routes } from './server/routes'
import { STARTERS } from './server/starters'
import { upcomingCount } from './server/service'

export * from './shared/schema'

/**
 * Appointments: visitors book a free time on the site, the business keeps its opening hours and sees the
 * bookings in the admin. The first plugin on core's calendars (decision 0010); confirmations by email. A
 * business with locations has staff and managers on the site (SHADE decision 0011): staff see and cancel the
 * appointments of their location, managers also give and take the staff role there.
 */
export default definePlugin({
  name: 'appointments',
  version: '0.1.0',
  shade: '^0.1.0',
  description: 'Appointment booking: opening hours, free times on the site, bookings in the admin.',

  // What it may do (SHADE decision 0008): its public and user routes, booking confirmations by email, the bookings'
  // personal data, and, optional, its user roles and routes (staff and managers per location, signed in on the site).
  // Guests book without an account, so it works with users' accounts off; its staff routes answer only while the
  // users capability is on. Email is set up before it can be switched on.
  // Booking reminders go through SHADE's notify, by email (decision 0010 point 25; Dimitri, 31 October 2026).
  capabilities: { http: {}, email: {}, notify: { channels: ['email'] }, users: { need: 'optional' }, personalData: {} },

  settings: {
    fields: [
      {
        kind: 'textarea',
        name: 'recipients',
        label: 'appointments.settings.recipients',
        help: 'appointments.settings.recipientsHelp',
        maxLength: 1000
      },
      // Like a form's consent setting (decision 9) and the shop's terms (decision 11): enforced by the server.
      { kind: 'toggle', name: 'requireConsent', label: 'appointments.settings.requireConsent', help: 'appointments.settings.requireConsentHelp', defaultValue: false },
      // When the visitor's reminder goes (Dimitri, 31 October 2026): a day before by default; 0 sends none.
      { kind: 'number', name: 'reminderHours', label: 'appointments.settings.reminderHours', help: 'appointments.settings.reminderHoursHelp', min: 0, max: 168, defaultValue: 24 }
    ]
  },

  db: {
    tables: { appointmentsBookings, appointmentsLocations },
    migrationsFolder: 'migrations'
  },

  server: { routes },

  // The Booking and Staff starters it gives the website editor (SHADE decision 0009): only while the website plugin is
  // installed and on, and never a requirement; a site on another frontend calls the same routes.
  contributes: { website: { starters: STARTERS } },

  // User roles (SHADE decision 0011): given per location by an admin on the user's screen; a manager gives and takes
  // staff in their own location.
  users: {
    roles: {
      staff: { scope: 'locations', can: ['bookings.read', 'bookings.manage'] },
      manager: { scope: 'locations', includes: ['staff'], can: ['staff.assign'], canGive: ['staff'] }
    }
  },

  admin: {
    locales: 'admin/locales',
    pages: [
      { path: '/plugins/appointments/appointments', name: 'appointments', file: 'admin/AppointmentsPage.vue' }
    ],
    sidebar: [
      // The badge: confirmed appointments today and tomorrow (decision 1 of section 5).
      { label: 'appointments.sidebar', icon: 'i-lucide-calendar-check', to: '/plugins/appointments/appointments', requires: 'appointments.read', badge: '/appointments/soon-count' }
    ]
  },

  permissions: {
    actions: APPOINTMENTS_ACTIONS,
    grants: {
      editor: ['appointments.read', 'appointments.manage']
    }
  },

  // Switching off with appointments in the next day would leave visitors without word (decision 0007).
  guards: async (ctx) => {
    const soon = await upcomingCount(ctx, 24)
    if (soon) return [{ level: 'block', message: `${soon} appointment(s) in the next 24 hours. Cancel them or wait until they have passed.` }]
    const later = await upcomingCount(ctx, 24 * 365)
    return later ? [{ level: 'warn', message: `${later} upcoming appointment(s) are kept, but visitors can no longer book.` }] : []
  },

  // Counted from the end of the appointment, so an appointment is never deleted before it took place (decision 0018).
  retention: [
    {
      key: 'appointments',
      label: 'appointments.retention.appointments',
      help: 'appointments.retention.appointmentsHelp',
      defaultDays: 365,
      minDays: 1,
      purge: async (db, before) => (await db.delete(appointmentsBookings).where(lt(appointmentsBookings.endsAt, before)).returning({ id: appointmentsBookings.id })).length
    }
  ],

  // What a person can ask to see or have deleted (decision 0018). Upcoming appointments free their time first.
  personalData: [
    {
      key: 'appointments',
      label: 'appointments.privacy.appointments',
      find: async (ctx, email) => (await ctx.db.select().from(appointmentsBookings).where(sql`lower(${appointmentsBookings.email}) = ${email}`))
        .map(row => ({ start: row.startsAt.toISOString(), end: row.endsAt.toISOString(), name: row.name, email: row.email, phone: row.phone, note: row.note, status: row.status, consent: row.consent, createdAt: row.createdAt.toISOString() })),
      erase: async (ctx, email) => {
        const rows = await ctx.db.delete(appointmentsBookings).where(sql`lower(${appointmentsBookings.email}) = ${email}`).returning({ bookingId: appointmentsBookings.bookingId, status: appointmentsBookings.status })
        for (const row of rows) if (row.status === 'confirmed') await cancelBooking(ctx, row.bookingId, 'appointments')
        return rows.length
      }
    }
  ]
})
