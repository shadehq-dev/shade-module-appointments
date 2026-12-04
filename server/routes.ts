import * as z from 'zod'
import { chooseNotificationMethods, notifyChoices, parseInput, SPAM_CHECK_RATE_LIMIT, type ModuleRoute } from '@shadestack/module-sdk/server'
import { BookInput, ListAppointmentsQuery, LocationInput, MyAppointmentsAnswer, MyCancelInput, MyRemindersAnswer, MyRemindersInput, SlotsAnswer, SlotsQuery, HostAppointmentsAnswer, HostCancelInput, HostLocationsAnswer, HostMemberInput } from '../shared/schema.ts'
import {
  book,
  cancelAppointment,
  changeHost,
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
  hostAppointments,
  hostCancel,
  hostLocations,
  updateOpeningHours,
  useBusinessHours
} from './service.ts'
import { createService, listServices, moveService, removeService, updateService } from './services.ts'

/**
 * Thin: parse, call the service, return. `public` and account routes are served at /api/v1/account/appointments/* (the
 * site's booking, own appointments and host parts), the rest at /api/packages/appointments/* (the admin). The host routes need an
 * ability of the account's roles (SHADE decision 0009), which SHADE checks before the handler runs. The routes the
 * Booking and Host starters call say what they answer (`answer`, SHADE decision 0015): SHADE sends only that.
 */

export const routes: ModuleRoute[] = [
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
  // The waitlist of a full time (SHADE's holds, decision 0002 point 21.5): offered by email when it comes free.
  {
    method: 'POST',
    path: '/waitlist',
    auth: 'public',
    rateLimit: SPAM_CHECK_RATE_LIMIT,
    doc: { summary: 'Waits in line for a full time: the first in line is emailed a link to accept it when it comes free', body: BookInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: (ctx, request) => joinWaitlist(ctx, parseInput(BookInput, request.body), { ip: request.ip })
  },
  // A visitor's own appointments, signed in on the site (SHADE decision 0009): those booked with their account's address.
  {
    method: 'GET',
    path: '/my/appointments',
    // Every signed-in customer's (the default role `customer`).
    auth: { account: 'bookings.own' },
    doc: { summary: 'The account\'s own appointments from today on' },
    answer: MyAppointmentsAnswer,
    handler: async (ctx, request) => {
      const now = Date.now()
      return {
        appointments: (await myAppointments(ctx, request.account)).map(appointment => ({
          id: appointment.id,
          start: appointment.start,
          location: appointment.location?.name ?? null,
          service: appointment.service?.name ?? null,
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
    auth: { account: 'bookings.own' },
    rateLimit: { limit: 10, windowMs: 10 * 60_000, key: 'account' },
    doc: { summary: 'Cancels one of the account\'s own appointments', body: MyCancelInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: async (ctx, request) => {
      await myCancel(ctx, request.account, parseInput(MyCancelInput, request.body).id)
      return { ok: true as const }
    }
  },
  // The notification methods the visitor's reminders reach them through (SHADE decision 0002 point 9.6): their own choice, kept
  // with their account by SHADE, for the signed-in visitor only. Email is the only notification method so far.
  {
    method: 'GET',
    path: '/my/reminders',
    auth: 'account',
    doc: { summary: 'The notification methods the account\'s reminders can reach them through, and which they chose' },
    answer: MyRemindersAnswer,
    handler: async (ctx, request) => ({ methods: await notifyChoices(ctx, request.account) })
  },
  {
    method: 'PUT',
    path: '/my/reminders',
    auth: 'account',
    rateLimit: { limit: 10, windowMs: 10 * 60_000, key: 'account' },
    doc: { summary: 'Chooses the notification methods the account\'s reminders reach them through', body: MyRemindersInput },
    answer: MyRemindersAnswer,
    handler: async (ctx, request) => ({ methods: await chooseNotificationMethods(ctx, request.account, parseInput(MyRemindersInput, request.body).methods) })
  },
  // Hosts and booking managers of a location, signed in on the site (SHADE decision 0009).
  {
    method: 'GET',
    path: '/host/locations',
    auth: 'account',
    doc: { summary: 'The locations where the account is host or a manager, and what they may do there' },
    answer: HostLocationsAnswer,
    handler: async (ctx, request) => {
      const locations = await hostLocations(ctx, request.account)
      return { locations, assignable: locations.filter(location => location.assign).map(({ id, name }) => ({ id, name })) }
    }
  },
  {
    method: 'GET',
    path: '/host/appointments',
    auth: { account: 'bookings.read' },
    doc: { summary: 'The appointments from today on at the locations of the account' },
    answer: HostAppointmentsAnswer,
    handler: async (ctx, request) => {
      const managed = new Set((await hostLocations(ctx, request.account)).filter(location => location.manage).map(location => location.id))
      const { appointments } = await hostAppointments(ctx, request.account)
      const now = Date.now()
      return {
        appointments: appointments.map(appointment => ({
          ...appointment,
          location: appointment.location?.name ?? null,
          service: appointment.service?.name ?? null,
          canceled: appointment.status === 'canceled',
          cancel: appointment.status !== 'canceled' && Date.parse(appointment.start) > now && !!appointment.location && managed.has(appointment.location.id)
        }))
      }
    }
  },
  {
    // The appointment in the body, so a page's button inside its list of appointments can name it.
    method: 'POST',
    path: '/host/cancel',
    auth: { account: 'bookings.manage' },
    rateLimit: { limit: 30, windowMs: 60_000, key: 'account' },
    doc: { summary: 'Cancels an appointment at one of the locations of the account', body: HostCancelInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: async (ctx, request) => {
      await hostCancel(ctx, request.account, parseInput(HostCancelInput, request.body).id)
      return { ok: true as const }
    }
  },
  {
    method: 'POST',
    path: '/host/members',
    auth: { account: 'host.assign' },
    rateLimit: { limit: 20, windowMs: 60_000, key: 'account' },
    doc: { summary: 'A manager gives or takes the host role of one of their locations', body: HostMemberInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: async (ctx, request) => {
      await changeHost(ctx, request.account, request.body)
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
  // Services (batch BK1): what visitors book, with its length and price.
  {
    method: 'GET',
    path: '/services',
    handler: ctx => listServices(ctx)
  },
  {
    method: 'POST',
    path: '/services',
    handler: (ctx, request) => createService(ctx, request.body)
  },
  {
    method: 'PATCH',
    path: '/services/:id',
    handler: (ctx, request) => updateService(ctx, request.params.id ?? '', request.body)
  },
  {
    // Deleted when no booking names it, archived otherwise.
    method: 'DELETE',
    path: '/services/:id',
    handler: (ctx, request) => removeService(ctx, request.params.id ?? '')
  },
  {
    method: 'POST',
    path: '/services/:id/move',
    handler: (ctx, request) => moveService(ctx, request.params.id ?? '', request.body)
  },
  {
    method: 'GET',
    path: '/appointments',
    handler: (ctx, request) => listAppointments(ctx, parseInput(ListAppointmentsQuery, request.query))
  },
  // A contact's appointments, for its panel on SHADE's People screen (SHADE decision 0002 point 24.5).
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
