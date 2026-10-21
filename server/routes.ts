import { hasCapability, notFound, parseInput, type PluginRoute } from '@shadestack/plugin-sdk/server'
import { BookInput, ListAppointmentsQuery, LocationInput, SlotsQuery, StaffMemberInput } from '../shared/schema'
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
 * Thin: parse, call the service, return. `public` and visitor routes are served at /api/v1/visitor/appointments/* (the
 * site's booking and staff blocks), the rest at /api/plugins/appointments/* (the admin). The staff routes need an
 * ability of the visitor's groups (SHADE decision 0011), which SHADE checks before the handler runs.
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
    handler: (ctx, request) => listSlots(ctx, parseInput(SlotsQuery, request.query))
  },
  {
    method: 'POST',
    path: '/book',
    auth: 'public',
    rateLimit: { limit: 5, windowMs: 10 * 60_000, key: 'ip' },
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
    auth: 'visitor',
    doc: { summary: 'The locations where the signed-in visitor is staff or a manager, and what they may do there' },
    handler: withUsers((ctx, request) => staffLocations(ctx, request.visitor))
  },
  {
    method: 'GET',
    path: '/staff/appointments',
    auth: { visitor: 'bookings.read' },
    doc: { summary: 'The appointments from today on at the locations of the visitor' },
    handler: withUsers((ctx, request) => staffAppointments(ctx, request.visitor))
  },
  {
    method: 'POST',
    path: '/staff/appointments/:id/cancel',
    auth: { visitor: 'bookings.manage' },
    rateLimit: { limit: 30, windowMs: 60_000, key: 'visitor' },
    doc: { summary: 'Cancels an appointment at one of the locations of the visitor' },
    handler: withUsers((ctx, request) => staffCancel(ctx, request.visitor, request.params.id ?? ''))
  },
  {
    method: 'POST',
    path: '/staff/members',
    auth: { visitor: 'staff.assign' },
    rateLimit: { limit: 20, windowMs: 60_000, key: 'visitor' },
    doc: { summary: 'A manager gives or takes the staff group of one of their locations', body: StaffMemberInput },
    handler: withUsers((ctx, request) => changeStaff(ctx, request.visitor, request.body))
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
