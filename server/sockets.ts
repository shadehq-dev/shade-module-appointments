import * as z from 'zod'
import { reportError, sendRealtimeMessage, toIso, type PluginSocket, type ServiceContext } from '@shadestack/plugin-sdk/server'

/*
 * Live free times (SHADE decision 0014 point 15.6): a public socket the website's Free times island (and any other
 * frontend) listens to while a visitor looks at the free times. When a time is taken or comes free, everyone listening
 * hears `slot` with its start and whether it is free; the island then reads the times again, so what it shows is always
 * what `GET /slots` says. A visitor may send `refresh` and hears `refreshed` back: the same, on request.
 */

/** The one topic every connection of the socket listens to. */
export const SLOTS_TOPIC = 'slots'

export const slotsSocket: PluginSocket = {
  path: '/slots/live',
  auth: 'public',
  rateLimit: { limit: 60, windowMs: 10 * 60_000, key: 'ip' },
  maxConnectionsPerAddress: 3,
  maxMessagesPerSecond: 2,
  messages: { refresh: z.strictObject({}) },
  topics: () => [SLOTS_TOPIC],
  message: (_ctx, _message, connection) => connection.send('refreshed')
}

/** Where a failed announcement is in SHADE's error log: the plugin's errors, counted on its health card. */
export const ANNOUNCE_SCOPE = 'live free times'

/**
 * Tells the pages watching the free times that the time at `start` is taken (`free: false`) or free again. A courtesy: the
 * times the pages read stay right without it, so a socket that can't be reached (the realtime switch off, Redis away)
 * never stops a booking or a cancellation. Within a transaction (`withDb`) it goes out once that commits.
 *
 * Not silently, though: a failure is recorded in SHADE's error log as the plugin's warning (`reportError`, scope
 * `live free times`, level `warning`, SHADE decision 0018 point 2): the booking went on, so it never makes the plugin
 * unhealthy or alerts, but an admin sees live updates failing in Errors and on the Plugins page's health card. Repeats
 * are one group, counted (the error log groups by where it came from), never a row each. Within a transaction the
 * record is part of it, so a booking that rolls back records nothing. A failure after the commit (Redis away when it
 * publishes) is already recorded by SHADE itself (scope `socket`).
 */
export async function announceSlot(ctx: ServiceContext, start: Date, free: boolean): Promise<void> {
  try {
    await sendRealtimeMessage(ctx, SLOTS_TOPIC, 'slot', { start: toIso(start), free })
  } catch (error) {
    // reportError never throws for a plugin's own context; anything else must still not stop the booking.
    await reportError(ctx, new Error(`Live free times could not be announced, the booking is kept: ${error instanceof Error ? error.message : String(error)}`, { cause: error }), ANNOUNCE_SCOPE, { level: 'warning' }).catch(() => undefined)
  }
}
