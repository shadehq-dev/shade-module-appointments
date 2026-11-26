import { callAccountRoute, type AccountCallOptions } from '@shadestack/client/account'
import type { BookInput, MyAppointmentsAnswer, MyCancelInput, MyRemindersAnswer, MyRemindersInput, OkAnswer, SlotsAnswer, SlotsQuery } from './types.ts'

/*
 * One function per visitor route of the appointments plugin (`/api/v1/account/appointments/*`), each a typed call of
 * `callAccountRoute`: the visitor's cookies, `ShadeApiError` for any answer that is not 2xx. `listSlots` is public and
 * works on a server too (`baseUrl: SHADE_API_URL`); `/my/*` need the visitor signed in (401 otherwise).
 */

/** What every route function passes on to `callAccountRoute`. */
export type RouteOptions = Pick<AccountCallOptions, 'baseUrl' | 'fetch' | 'headers' | 'signal'>

/** The plugin the routes are of. */
export const PLUGIN = 'appointments'

/** The free times of the days asked, the locations and services to choose from, and whether consent is asked. */
export function listSlots(query: SlotsQuery = {}, options: RouteOptions = {}): Promise<SlotsAnswer> {
  return callAccountRoute<SlotsAnswer>(PLUGIN, '/slots', { ...options, query: { ...query } })
}

/** Books a free time: pending until the visitor follows the link emailed to them (the browser holds no time). */
export function book(input: BookInput, options: RouteOptions = {}): Promise<OkAnswer> {
  return callAccountRoute<OkAnswer>(PLUGIN, '/book', { ...options, method: 'POST', body: input })
}

/** Waits in line for a full time: the first in line is emailed a link to accept it when it comes free. */
export function joinWaitlist(input: BookInput, options: RouteOptions = {}): Promise<OkAnswer> {
  return callAccountRoute<OkAnswer>(PLUGIN, '/waitlist', { ...options, method: 'POST', body: input })
}

/** The signed-in visitor's own appointments from today on. */
export function listMyAppointments(options: RouteOptions = {}): Promise<MyAppointmentsAnswer> {
  return callAccountRoute<MyAppointmentsAnswer>(PLUGIN, '/my/appointments', options)
}

/** Cancels one of the signed-in visitor's own appointments. */
export function cancelMyAppointment(id: string, options: RouteOptions = {}): Promise<OkAnswer> {
  return callAccountRoute<OkAnswer>(PLUGIN, '/my/cancel', { ...options, method: 'POST', body: { id } satisfies MyCancelInput })
}

/** The notification methods the visitor's reminders can reach them through, and which they chose. */
export function getMyReminders(options: RouteOptions = {}): Promise<MyRemindersAnswer> {
  return callAccountRoute<MyRemindersAnswer>(PLUGIN, '/my/reminders', options)
}

/** Chooses the notification methods the visitor's reminders reach them through, by name. */
export function setMyReminders(methods: readonly string[], options: RouteOptions = {}): Promise<MyRemindersAnswer> {
  return callAccountRoute<MyRemindersAnswer>(PLUGIN, '/my/reminders', { ...options, method: 'PUT', body: { methods: [...methods] } satisfies MyRemindersInput })
}
