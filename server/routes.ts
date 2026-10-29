import * as z from 'zod'
import { hasCapability, notFound, parseInput, type PluginRoute } from '@shadestack/plugin-sdk/server'
import { BookInput, ListAppointmentsQuery, LocationInput, SlotsAnswer, SlotsQuery, StaffAppointmentsAnswer, StaffCancelInput, StaffLocationsAnswer, StaffMemberInput } from '../shared/schema'
import {
  book,
  cancelAppointment,
  cancelOwnAppointment,
  changeStaff,
  createLocation,
  deleteLocation,
  getOpeningHours,
  listAppointments,
  listLocations,
  listSlots,
  soonCount,
  staffAppointments,
  staffCancel,
  staffLocations,
  updateOpeningHours
} from './service'
import { cancelPage } from './cancel-page'

/**
 * Thin: parse, call the service, return. `public` and user routes are served at /api/v1/user/appointments/* (the
 * site's booking and staff parts), the rest at /api/plugins/appointments/* (the admin). The staff routes need an
 * ability of the user's roles (SHADE decision 0011), which SHADE checks before the handler runs. The routes the
 * Booking and Staff starters call say what they answer (`answer`, SHADE decision 0014): SHADE sends only that.
 */

/**
 * The staff routes are account features: the users capability is optional (guests book without an account), so they
 * answer only while it is on (SHADE decision 0008), whatever else lets the request through.
 */
const withUsers = (handler: PluginRoute['handler']): PluginRoute['handler'] => async (ctx, request) => {
  if (!await hasCapability(ctx, 'users')) throw notFound('Not found')
  return handler(ctx, request)
}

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
    rateLimit: { limit: 5, windowMs: 10 * 60_000, key: 'ip' },
    doc: { summary: 'Books a free time', body: BookInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: (ctx, request) => book(ctx, parseInput(BookInput, request.body), { ip: request.ip })
  },
  // The cancel link in a visitor's confirmation email: GET shows the appointment and a button, POST cancels it.
  {
    method: 'GET',
    path: '/cancel',
    auth: 'public',
    rateLimit: { limit: 30, windowMs: 10 * 60_000, key: 'ip' },
    handler: async (ctx, request) => cancelPage(await cancelOwnAppointment(ctx, ownCancel(request.query), { look: true }), `?${new URLSearchParams(ownCancel(request.query))}`)
  },
  {
    method: 'POST',
    path: '/cancel',
    auth: 'public',
    rateLimit: { limit: 10, windowMs: 10 * 60_000, key: 'ip' },
    rawBody: true,
    handler: async (ctx, request) => cancelPage(await cancelOwnAppointment(ctx, ownCancel(request.query)), '')
  },
  // Staff and managers of a location, signed in on the site (SHADE decision 0011).
  {
    method: 'GET',
    path: '/staff/locations',
    auth: 'user',
    doc: { summary: 'The locations where the user is staff or a manager, and what they may do there' },
    answer: StaffLocationsAnswer,
    handler: withUsers(async (ctx, request) => {
      const locations = await staffLocations(ctx, request.user)
      return { locations, assignable: locations.filter(location => location.assign).map(({ id, name }) => ({ id, name })) }
    })
  },
  {
    method: 'GET',
    path: '/staff/appointments',
    auth: { user: 'bookings.read' },
    doc: { summary: 'The appointments from today on at the locations of the user' },
    answer: StaffAppointmentsAnswer,
    handler: withUsers(async (ctx, request) => {
      const managed = new Set((await staffLocations(ctx, request.user)).filter(location => location.manage).map(location => location.id))
      const { appointments } = await staffAppointments(ctx, request.user)
      return {
        appointments: appointments.map(appointment => ({
          ...appointment,
          location: appointment.location?.name ?? null,
          canceled: appointment.status === 'canceled',
          cancel: appointment.status !== 'canceled' && !!appointment.location && managed.has(appointment.location.id)
        }))
      }
    })
  },
  {
    // The appointment in the body, so a page's button inside its list of appointments can name it.
    method: 'POST',
    path: '/staff/cancel',
    auth: { user: 'bookings.manage' },
    rateLimit: { limit: 30, windowMs: 60_000, key: 'user' },
    doc: { summary: 'Cancels an appointment at one of the locations of the user', body: StaffCancelInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: withUsers(async (ctx, request) => {
      await staffCancel(ctx, request.user, parseInput(StaffCancelInput, request.body).id)
      return { ok: true as const }
    })
  },
  {
    method: 'POST',
    path: '/staff/members',
    auth: { user: 'staff.assign' },
    rateLimit: { limit: 20, windowMs: 60_000, key: 'user' },
    doc: { summary: 'A manager gives or takes the staff role of one of their locations', body: StaffMemberInput },
    answer: z.object({ ok: z.literal(true) }),
    handler: withUsers(async (ctx, request) => {
      await changeStaff(ctx, request.user, request.body)
      return { ok: true as const }
    })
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
  {
    method: 'GET',
    path: '/appointments/soon-count',
    handler: ctx => soonCount(ctx)
  },
  {
    method: 'POST',
    path: '/appointments/:id/cancel',
    handler: (ctx, request) => cancelAppointment(ctx, request.params.id ?? '')
  },
  {
    method: 'GET',
    path: '/opening-hours',
    handler: ctx => getOpeningHours(ctx)
  },
  {
    method: 'PUT',
    path: '/opening-hours',
    handler: (ctx, request) => updateOpeningHours(ctx, request.body)
  }
]

/** The id and token from a cancel link's query string. */
function ownCancel(query: Record<string, string | string[] | undefined>): { id: string, token: string } {
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] ?? '' : value ?? '')
  return { id: one(query.id), token: one(query.token) }
}
