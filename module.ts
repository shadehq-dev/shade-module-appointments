import { and, eq, inArray, lt, or, sql } from 'drizzle-orm'
import { SETTINGS_FIELDS } from './shared/settings.ts'
import { contactEmail, defineModule, releaseHold } from '@shadestack/module-sdk/server'
import { APPOINTMENTS_ACTIONS } from './shared/actions.ts'
import { appointmentsBookings, appointmentsCalendar, appointmentsLocations, appointmentsServices } from './server/appointments.sql.ts'
import { appointmentsTools } from './server/mcp.ts'
import { EMAIL_TEMPLATES } from './server/email-templates.ts'
import { LINK_PURPOSES } from './server/links.ts'
import { routes } from './server/routes.ts'
import { slotsSocket } from './server/sockets.ts'
import { STARTERS } from './server/starters.ts'
import { CONFIRM_WITHIN_MS, leaveWaitlists, offerFreedTime, replanReminders, upcomingCount } from './server/service.ts'

export * from './shared/schema.ts'

/**
 * Appointments: visitors book a free time on the site, the business keeps its opening hours and sees the
 * bookings in the admin. The first module on core's calendars (decision 0013); confirmations by email. A
 * business with locations has hosts and booking managers on the site (SHADE decision 0014): host see and cancel the
 * appointments of their location, booking managers also give and take the host role there.
 */
export default defineModule({
  name: 'appointments',
  version: '0.1.0',
  shade: '^0.1.0-next.0',
  description: 'Appointment booking: opening hours, free times on the site, bookings in the admin.',

  // What it may do (SHADE decision 0011): its public and account routes, booking confirmations by email, the bookings'
  // personal data, and, optional, its account roles and routes (hosts and booking managers per location, signed in on the site).
  // Guests book without an account, so it works with accounts' accounts off; its host routes and a visitor's own
  // appointments (`/my/*`) answer only while the accounts capability is on. Email is set up before it can be switched on.
  // Booking reminders go through SHADE's notify, by email (decision 0013 point 20; Dimitri, 31 October 2026); it hears
  // its own settings saved, to move them (subscribe).
  capabilities: { http: {}, email: {}, notify: { methods: ['email'] }, accounts: { need: 'optional' }, personalData: {}, adminPlaces: {}, subscribe: {}, realtime: { need: 'optional' } },

  // Free times that change while a visitor looks (SHADE decision 0014 point 15.6): the Free times starter listens here.
  realtime: { sockets: [slotsSocket] },

  settings: { fields: SETTINGS_FIELDS },

  db: {
    tables: { appointmentsBookings, appointmentsCalendar, appointmentsLocations, appointmentsServices },
    migrationsFolder: 'migrations'
  },

  // The emails admins may edit on SHADE's Messages screen (decision 0013 point 25): the booking confirmation.
  emailTemplates: EMAIL_TEMPLATES,

  server: { routes },
  // The visitor's confirm, cancel and reschedule links: SHADE's signed links, with this module's words (decision 0002 point 21.8).
  links: { purposes: LINK_PURPOSES },

  // A changed reminder time moves the reminders still waiting (0 calls them off).
  on: {
    'packages.module.settings-changed': async (ctx, event) => {
      const { plugin, changed } = event.data
      if (plugin === 'appointments' && changed.includes('reminderHours')) await replanReminders(ctx)
    },
    // Room came free on its calendar (SHADE's holds, this module's own only): the waitlist of that time is offered it.
    'holds.hold.freed': async (ctx, event) => {
      await offerFreedTime(ctx, event.data)
    }
  },

  // The Booking and Host starters it gives the website editor (SHADE decision 0012): only while the website module is
  // installed and on, and never a requirement; a site on another frontend calls the same routes.
  contributes: { website: { starters: STARTERS } },

  // Account roles (SHADE decision 0014): every signed-in customer is one by default, and sees and cancels their own
  // appointments; hosts and booking managers are given per location by an admin on the account's screen, and a manager gives
  // and takes host in their own location (`accounts.roles.give`, SHADE decision 0010).
  accounts: {
    roles: {
      customer: { default: true, can: ['bookings.own'] },
      host: { scope: 'locations', can: ['bookings.read', 'bookings.manage'] },
      'booking-manager': { scope: 'locations', includes: ['host'], can: ['host.assign', { ability: 'accounts.roles.give', roles: ['host'] }] }
    }
  },

  admin: {
    locales: 'admin/locales',
    pages: [
      { path: '/modules/appointments/appointments', name: 'appointments', file: 'admin/AppointmentsPage.vue' }
    ],
    sidebar: [
      // The badge: confirmed appointments today and tomorrow (decision 1 of section 5).
      { label: 'appointments.sidebar', icon: 'i-lucide-calendar-check', to: '/modules/appointments/appointments', requires: 'appointments.read', badge: '/appointments/soon-count', section: 'bookings' }
    ],
    // Who booked what, on SHADE's People screen (SHADE decision 0002 point 24.5).
    contactPanels: [
      { id: 'appointments', label: 'appointments.contactPanel.title', file: 'admin/ContactAppointments.vue', requires: 'appointments.read' }
    ],
    widgets: [
      { id: 'soon', label: 'appointments.widgets.soon', description: 'appointments.widgets.soonDescription', file: 'admin/SoonWidget.vue', requires: 'appointments.read', size: 'small', sizes: ['small', 'medium'] }
    ]
  },

  // Read-only tools for an AI assistant (BK6): today's and the week's bookings, free times and a location's day.
  mcp: { tools: appointmentsTools },
  permissions: {
    actions: APPOINTMENTS_ACTIONS,
    grants: {
      editor: ['appointments.read', 'appointments.manage'],
      // The AI's read-only tools (BK6) are gated by an action of their own, since `appointments.read` shows who booked and the AI never does.
      ai: ['appointments.ai.read']
    }
  },

  // Switching off with appointments in the next day would leave visitors without word (decision 0011).
  guards: async (ctx) => {
    const soon = await upcomingCount(ctx, 24)
    if (soon) return [{ level: 'block', message: `${soon} appointment(s) in the next 24 hours. Cancel them or wait until they have passed.` }]
    const later = await upcomingCount(ctx, 24 * 365)
    return later ? [{ level: 'warn', message: `${later} upcoming appointment(s) are kept, but visitors can no longer book.` }] : []
  },

  // Counted from the end of the appointment, so an appointment is never deleted before it took place (decision 0017).
  // A booking the visitor did not confirm within the hour goes at the job's next run (security review S5).
  retention: [
    {
      key: 'appointments',
      label: 'appointments.retention.appointments',
      help: 'appointments.retention.appointmentsHelp',
      defaultDays: 365,
      minDays: 1,
      purge: async (db, before, now) => (await db.delete(appointmentsBookings).where(or(
        lt(appointmentsBookings.endsAt, before),
        and(eq(appointmentsBookings.status, 'pending'), lt(appointmentsBookings.createdAt, new Date(now.getTime() - CONFIRM_WITHIN_MS))),
        // A place on a waitlist whose time has started.
        and(eq(appointmentsBookings.status, 'waiting'), lt(appointmentsBookings.startsAt, now))
      )).returning({ id: appointmentsBookings.id })).length
    }
  ],

  // What a person can ask to see or have deleted (decision 0017), by their contacts (SHADE decision 0002 point 24).
  // Upcoming appointments free their time first.
  personalData: [
    {
      key: 'appointments',
      label: 'appointments.privacy.appointments',
      tables: [appointmentsBookings],
      // Every stored field: the location and the service by their names, the price booked at, and the keyed hash of the address the booking came from
      // (pseudonymous: kept against abuse, never shown as the address).
      find: async (ctx, _email, _accountIds, contactIds) => contactIds.length
        ? (await ctx.db.select({ row: appointmentsBookings, email: contactEmail(appointmentsBookings.contactId), location: appointmentsLocations.name, service: appointmentsServices.name }).from(appointmentsBookings)
            .leftJoin(appointmentsLocations, eq(appointmentsLocations.id, appointmentsBookings.locationId))
            .leftJoin(appointmentsServices, eq(appointmentsServices.id, appointmentsBookings.serviceId))
            .where(inArray(appointmentsBookings.contactId, [...contactIds])))
            .map(({ row, email, location, service }) => ({
          start: row.startsAt.toISOString(),
          end: row.endsAt.toISOString(),
          location,
          service,
          price: row.priceAmount === null ? null : { amount: row.priceAmount, currency: row.priceCurrency },
          name: row.name,
          email,
          phone: row.phone,
          note: row.note,
          locale: row.locale,
          status: row.status,
          consent: row.consent,
          createdAt: row.createdAt.toISOString(),
          canceledAt: row.canceledAt?.toISOString() ?? null,
          ipHash: row.ipHash
        }))
        : [],
      erase: async (ctx, _email, _accountIds, contactIds) => {
        if (!contactIds.length) return 0
        const rows = await ctx.db.delete(appointmentsBookings).where(inArray(appointmentsBookings.contactId, [...contactIds])).returning({ holdId: appointmentsBookings.holdId, claimId: appointmentsBookings.claimId, status: appointmentsBookings.status })
        for (const row of rows) if (row.status === 'confirmed' && row.holdId) await releaseHold(ctx, row.holdId)
        // An erased person waits in no line: their claims go, with their key.
        await leaveWaitlists(ctx, rows)
        return rows.length
      }
    }
  ]
})
