import { parseInput } from '../../../platform/errors'
import type { PluginRoute } from '../../../platform/plugins'
import { BookInput, ListAppointmentsQuery, SlotsQuery } from '../shared/schema'
import { book, cancelAppointment, getOpeningHours, listAppointments, listSlots, soonCount, updateOpeningHours } from './service'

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
