import { lt } from 'drizzle-orm'
import { definePlugin } from '../../platform/plugins'
import { bookingBlock } from './shared/block'
import { APPOINTMENTS_ACTIONS } from './shared/schema'
import { appointmentsBookings } from './server/appointments.sql'
import { routes } from './server/routes'
import { upcomingCount } from './server/service'

export * from './shared/block'
export * from './shared/schema'

/**
 * Appointments: visitors book a free time on the site, the business keeps its opening hours and sees the
 * bookings in the admin. The first plugin on the scheduling service (decision 0012); confirmations by email.
 */
export default definePlugin({
  name: 'appointments',
  version: '0.1.0',
  description: 'Appointment booking: opening hours, free times on the site, bookings in the admin.',

  services: ['email'],

  settings: {
    fields: [
      {
        kind: 'textarea',
        name: 'recipients',
        label: 'appointments.settings.recipients',
        help: 'appointments.settings.recipientsHelp',
        maxLength: 1000
      }
    ]
  },

  db: {
    tables: { appointmentsBookings },
    migrationsFolder: 'migrations'
  },

  server: { routes },

  admin: {
    locales: 'admin/locales',
    pages: [
      { path: '/plugins/appointments/appointments', name: 'appointments', file: 'admin/AppointmentsPage.vue' }
    ],
    sidebar: [
      { label: 'appointments.sidebar', icon: 'i-lucide-calendar-check', to: '/plugins/appointments/appointments', requires: 'appointments.read' }
    ]
  },

  permissions: {
    actions: APPOINTMENTS_ACTIONS,
    grants: {
      editor: ['appointments.read', 'appointments.manage']
    }
  },

  blocks: {
    definitions: [bookingBlock]
  },

  // Switching off with appointments in the next day would leave visitors without word (decision 0011).
  guards: async (ctx) => {
    const soon = await upcomingCount(ctx, 24)
    if (soon) return [{ level: 'block', message: `${soon} appointment(s) in the next 24 hours. Cancel them or wait until they have passed.` }]
    const later = await upcomingCount(ctx, 24 * 365)
    return later ? [{ level: 'warn', message: `${later} upcoming appointment(s) are kept, but visitors can no longer book.` }] : []
  },

  // Counted from the end of the appointment, so an appointment is never deleted before it took place (decision 0026).
  retention: [
    {
      key: 'appointments',
      label: 'appointments.retention.appointments',
      help: 'appointments.retention.appointmentsHelp',
      defaultDays: 365,
      minDays: 1,
      purge: async (db, before) => (await db.delete(appointmentsBookings).where(lt(appointmentsBookings.endsAt, before)).returning({ id: appointmentsBookings.id })).length
    }
  ]
})
