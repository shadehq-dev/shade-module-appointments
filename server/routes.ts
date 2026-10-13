import { parseInput } from '../../../platform/errors'
import type { PluginRoute } from '../../../platform/plugins'
import { BookInput, ListAppointmentsQuery, SlotsQuery } from '../shared/schema'
import { book, cancelAppointment, cancelOwnAppointment, getOpeningHours, listAppointments, listSlots, soonCount, updateOpeningHours } from './service'
import { cancelPage } from './cancel-page'

/**
 * Thin: parse, call the service, return. `public` routes are served at /api/visitor/appointments/* (the site's
 * booking block), the rest at /api/plugins/appointments/* (the admin).
 */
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
