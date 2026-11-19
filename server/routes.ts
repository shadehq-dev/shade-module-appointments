import * as z from 'zod'
import { chooseNotificationMethods, notifyChoices, parseInput, SPAM_CHECK_RATE_LIMIT, type PluginRoute } from '@shadestack/plugin-sdk/server'
import { BookInput, ListAppointmentsQuery, LocationInput, MyAppointmentsAnswer, MyCancelInput, MyRemindersAnswer, MyRemindersInput, SlotsAnswer, SlotsQuery, StaffAppointmentsAnswer, StaffCancelInput, StaffLocationsAnswer, StaffMemberInput } from '../shared/schema.ts'
import {
  book,
  cancelAppointment,
  changeStaff,
  contactAppointments,
  createLocation,
  deleteLocation,
  getOpeningHours,
  joinWaitlist,
  listAppointments,
  listLocations,
  listSlots,
  myAppointments,
  myCancel,
  soonAppointments,
  soonCount,
  staffAppointments,
  staffCancel,
  staffLocations,
  updateOpeningHours,
  useBusinessHours
} from './service.ts'

/**
 * Thin: parse, call the service, return. `public` and user routes are served at /api/v1/user/appointments/* (the
 * site's booking, own appointments and staff parts), the rest at /api/plugins/appointments/* (the admin). The staff routes need an
 * ability of the user's roles (SHADE decision 0011), which SHADE checks before the handler runs. The routes the
 * Booking and Staff starters call say what they answer (`answer`, SHADE decision 0014): SHADE sends only that.
 */

export const routes: PluginRoute[] = [
  {
    method: 'GET',
    path: '/slots',
    auth: 'public',
    rateLimit: { limit: 120, windowMs: 10 * 60_000, key: 'ip' },
    doc: { summary: 'The free times per day, the locations, and whether consent is asked', query: SlotsQuery },
    answer: SlotsAnswer,
    handler: (ctx, request) => listSlots(ctx, parseInput(SlotsQuery, request.query))
  },
  {
    method: 'POST',
    path: '/book',
    auth: 'public',
    rateLimit: SPAM_CHECK_RATE_LIMIT,
    doc: { summary: 'Books a free time: pending until the visitor confirms it with the link emailed to them', body: BookInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: (ctx, request) => book(ctx, parseInput(BookInput, request.body), { ip: request.ip })
  },
  // The waitlist of a full time (SHADE's holds, decision 0055 point 7.5): offered by email when it comes free.
  {
    method: 'POST',
    path: '/waitlist',
    auth: 'public',
    rateLimit: SPAM_CHECK_RATE_LIMIT,
    doc: { summary: 'Waits in line for a full time: the first in line is emailed a link to accept it when it comes free', body: BookInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: (ctx, request) => joinWaitlist(ctx, parseInput(BookInput, request.body), { ip: request.ip })
  },
  // A visitor's own appointments, signed in on the site (SHADE decision 0011): those booked with their account's address.
  {
    method: 'GET',
    path: '/my/appointments',
    // Every signed-in customer's (the default role `customer`).
    auth: { user: 'bookings.own' },
    doc: { summary: 'The user\'s own appointments from today on' },
    answer: MyAppointmentsAnswer,
    handler: async (ctx, request) => {
      const now = Date.now()
      return {
        appointments: (await myAppointments(ctx, request.user)).map(appointment => ({
          id: appointment.id,
          start: appointment.start,
          location: appointment.location?.name ?? null,
          canceled: appointment.status === 'canceled',
          cancel: appointment.status !== 'canceled' && Date.parse(appointment.start) > now
        }))
      }
    }
  },
  {
    // The appointment in the body, so a page's button inside its list of appointments can name it.
    method: 'POST',
    path: '/my/cancel',
    auth: { user: 'bookings.own' },
    rateLimit: { limit: 10, windowMs: 10 * 60_000, key: 'user' },
    doc: { summary: 'Cancels one of the user\'s own appointments', body: MyCancelInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: async (ctx, request) => {
      await myCancel(ctx, request.user, parseInput(MyCancelInput, request.body).id)
      return { ok: true as const }
    }
  },
  // The notification methods the visitor's reminders reach them through (SHADE decision 0049 point 9.6): their own choice, kept
  // with their account by SHADE, for the signed-in visitor only. Email is the only notification method so far.
  {
    method: 'GET',
    path: '/my/reminders',
    auth: 'user',
    doc: { summary: 'The notification methods the user\'s reminders can reach them through, and which they chose' },
    answer: MyRemindersAnswer,
    handler: async (ctx, request) => ({ methods: await notifyChoices(ctx, request.user) })
  },
  {
    method: 'PUT',
    path: '/my/reminders',
    auth: 'user',
    rateLimit: { limit: 10, windowMs: 10 * 60_000, key: 'user' },
    doc: { summary: 'Chooses the notification methods the user\'s reminders reach them through', body: MyRemindersInput },
    answer: MyRemindersAnswer,
    handler: async (ctx, request) => ({ methods: await chooseNotificationMethods(ctx, request.user, parseInput(MyRemindersInput, request.body).methods) })
  },
  // Staff and managers of a location, signed in on the site (SHADE decision 0011).
  {
    method: 'GET',
    path: '/staff/locations',
    auth: 'user',
    doc: { summary: 'The locations where the user is staff or a manager, and what they may do there' },
    answer: StaffLocationsAnswer,
    handler: async (ctx, request) => {
      const locations = await staffLocations(ctx, request.user)
      return { locations, assignable: locations.filter(location => location.assign).map(({ id, name }) => ({ id, name })) }
    }
  },
  {
    method: 'GET',
    path: '/staff/appointments',
    auth: { user: 'bookings.read' },
    doc: { summary: 'The appointments from today on at the locations of the user' },
    answer: StaffAppointmentsAnswer,
    handler: async (ctx, request) => {
      const managed = new Set((await staffLocations(ctx, request.user)).filter(location => location.manage).map(location => location.id))
      const { appointments } = await staffAppointments(ctx, request.user)
      const now = Date.now()
      return {
        appointments: appointments.map(appointment => ({
          ...appointment,
          location: appointment.location?.name ?? null,
          canceled: appointment.status === 'canceled',
          cancel: appointment.status !== 'canceled' && Date.parse(appointment.start) > now && !!appointment.location && managed.has(appointment.location.id)
        }))
      }
    }
  },
  {
    // The appointment in the body, so a page's button inside its list of appointments can name it.
    method: 'POST',
    path: '/staff/cancel',
    auth: { user: 'bookings.manage' },
    rateLimit: { limit: 30, windowMs: 60_000, key: 'user' },
    doc: { summary: 'Cancels an appointment at one of the locations of the user', body: StaffCancelInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: async (ctx, request) => {
      await staffCancel(ctx, request.user, parseInput(StaffCancelInput, request.body).id)
      return { ok: true as const }
    }
  },
  {
    method: 'POST',
    path: '/staff/members',
    auth: { user: 'staff.assign' },
    rateLimit: { limit: 20, windowMs: 60_000, key: 'user' },
    doc: { summary: 'A manager gives or takes the staff role of one of their locations', body: StaffMemberInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: async (ctx, request) => {
      await changeStaff(ctx, request.user, request.body)
      return { ok: true as const }
    }
  },
  {
    method: 'GET',
    path: '/locations',
    handler: ctx => listLocations(ctx)
  },
  {
    method: 'POST',
    path: '/locations',
    handler: (ctx, request) => createLocation(ctx, parseInput(LocationInput, request.body))
  },
  {
    method: 'DELETE',
    path: '/locations/:id',
    handler: async (ctx, request) => {
      await deleteLocation(ctx, request.params.id ?? '')
      return { deleted: true }
    }
  },
  {
    method: 'GET',
    path: '/appointments',
    handler: (ctx, request) => listAppointments(ctx, parseInput(ListAppointmentsQuery, request.query))
  },
  // A contact's appointments, for its panel on SHADE's People screen (SHADE decision 0053 point 6.5).
  {
    method: 'GET',
    path: '/contacts/:id/appointments',
    handler: (ctx, request) => contactAppointments(ctx, request.params.id ?? '')
  },
  {
    method: 'GET',
    path: '/appointments/soon-count',
    handler: ctx => soonCount(ctx)
  },
  {
    method: 'GET',
    path: '/appointments/soon',
    handler: ctx => soonAppointments(ctx)
  },
  {
    method: 'POST',
    path: '/appointments/:id/cancel',
    handler: (ctx, request) => cancelAppointment(ctx, request.params.id ?? '')
  },
  {
    method: 'GET',
    path: '/opening-hours',
    handler: (ctx, request) => getOpeningHours(ctx, request.query)
  },
  {
    method: 'PUT',
    path: '/opening-hours',
    handler: (ctx, request) => updateOpeningHours(ctx, request.query, request.body)
  },
  {
    // A location follows the business's opening hours again.
    method: 'DELETE',
    path: '/opening-hours',
    handler: (ctx, request) => useBusinessHours(ctx, request.query)
  }
]
