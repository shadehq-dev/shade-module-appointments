import { openSocket, socketAddress, type SocketLink, type SocketStatus } from '@shadestack/client/live'
import { createStore, type Store, type StoreState } from '@shadestack/client/store'
import { isAbort, storeError, type StoreError } from './errors.ts'
import { book as bookRoute, joinWaitlist as waitlistRoute, listSlots, PLUGIN, type RouteOptions } from './routes.ts'
import type { BookInput, SlotsAnswer } from './types.ts'

/*
 * A booking form's state and actions, framework-free (the plugin's Booking starter, without the website plugin): the
 * free times a page of days at a time, the service and location chosen, the time chosen, and booking it or waiting in
 * line for it. Made per form, never at module level. On a server it only reads (`load`); the socket of `live` opens in
 * the browser, on the first `load`.
 */

/** What a booking form shows. */
export interface BookingData {
  /** The last answer of `GET /slots`; null until loaded. */
  slots: SlotsAnswer | null
  /** Days after the business's today the page of days starts at. */
  offset: number
  /** Days per page. */
  days: number
  /** The service the times are for (the first one until another is chosen); empty without services. */
  serviceId: string
  /** The location chosen; empty: none yet (or the business has none). */
  locationId: string
  /** The time chosen (`start` of one of `slots.days[].times`), or null. */
  chosen: string | null
  /** What the last `book` or `joinWaitlist` did: `booked` (an email is on its way to confirm it), `waiting`, or null. */
  sent: 'booked' | 'waiting' | null
  /** Where the live updates stand, with `live` on; null without (or on a server). */
  live: SocketStatus | null
}

export type BookingState = StoreState<BookingData, StoreError>

export interface BookingOptions extends RouteOptions {
  /** Days per page: 14 by default, as the Booking starter's. */
  days?: number
  /** The page's language: the consent text, the prices and the confirmation email. */
  locale?: string
  /** The service to start with; none: the business's first. */
  serviceId?: string
  /** The location to start with. */
  locationId?: string
  /** Hear when a time is taken or comes free (the socket `/slots/live`), and read the times again. */
  live?: boolean
  /** For tests: the clock the spam check's `elapsedMs` is measured by. */
  now?: () => number
}

/** What a visitor fills in. */
export interface BookingDetails {
  fullName: string
  email: string
  phone?: string
  note?: string
  /** Ticked the consent box: the business's consent text (`slots.consentText`) is sent with it. */
  consent?: boolean
  /** The honeypot: the value of the form's hidden `website` field, empty for people. */
  website?: string
  /** The time; none: the one chosen (`choose`). */
  start?: string
}

export interface Booking {
  store: Store<BookingState>
  /** Reads the free times of the current page of days. */
  load: () => Promise<void>
  /** The page of days before, when there is one. */
  earlier: () => Promise<void>
  /** The page of days after, when there is one. */
  later: () => Promise<void>
  /** Chooses the service (its length decides the free times) and reads the times again; the time chosen is cleared. */
  chooseService: (id: string) => Promise<void>
  /** Chooses the location (its own opening hours) and reads the times again; the time chosen is cleared. */
  chooseLocation: (id: string) => Promise<void>
  /** Chooses a time (null: none). */
  choose: (start: string | null) => void
  /** Starts the spam check's clock again: call it when the form is shown, if that is not when the store was made. */
  formOpened: () => void
  /** Books the time: `sent` becomes `booked`, and the times are read again. */
  book: (details: BookingDetails) => Promise<void>
  /** Waits in line for a full time: `sent` becomes `waiting`. */
  joinWaitlist: (details: BookingDetails) => Promise<void>
  /** Asks the live socket to say the times again; false when it is not open. */
  refresh: () => boolean
  /** Closes the live socket and stops reading: for when the form leaves the page. */
  close: () => void
}

const DEFAULT_DAYS = 14
/** The furthest `offset` the route takes. */
const MAX_OFFSET = 366

export function createBooking(options: BookingOptions = {}): Booking {
  const { days = DEFAULT_DAYS, locale, live = false, now = Date.now, ...route } = options
  const handle = createStore<BookingState>({
    status: 'idle',
    data: { slots: null, offset: 0, days, serviceId: options.serviceId ?? '', locationId: options.locationId ?? '', chosen: null, sent: null, live: null },
    error: null
  })
  const data = () => handle.store.getSnapshot().data
  const patch = (next: Partial<BookingData>, rest: Partial<Omit<BookingState, 'data'>> = {}) =>
    handle.update(state => ({ ...state, ...rest, data: { ...state.data, ...next } }))

  let opened = now()
  let reading: AbortController | null = null
  let socket: SocketLink | null = null
  let closed = false

  /** Reads the times; `quiet` leaves the status and the error as they are (after a refused booking, or a live message). */
  const read = async (quiet: boolean) => {
    if (closed) return
    if (!quiet) openLive()
    reading?.abort()
    const controller = new AbortController()
    reading = controller
    const { offset, serviceId, locationId } = data()
    if (!quiet) patch({}, { status: 'loading', error: null })
    try {
      const slots = await listSlots({ offset, days, ...(locale ? { locale } : {}), ...(locationId ? { locationId } : {}), ...(serviceId ? { serviceId } : {}) }, { ...route, signal: controller.signal })
      if (reading !== controller) return
      patch({ slots, serviceId: slots.serviceId || serviceId }, quiet ? {} : { status: 'idle' })
    } catch (error) {
      if (reading !== controller || isAbort(error)) return
      if (quiet) return
      patch({}, { status: 'error', error: storeError(error) })
      throw error
    } finally {
      if (reading === controller) reading = null
    }
  }

  const openLive = () => {
    // Only in a browser: a server (Node has a WebSocket of its own) renders the times it was given.
    if (!live || socket || closed || typeof window === 'undefined' || typeof globalThis.WebSocket === 'undefined') return
    let wasOpen = false
    socket = openSocket(socketAddress(route.baseUrl ?? '', PLUGIN, '/slots/live', {}), {
      status: (status) => {
        patch({ live: status })
        // Back after a drop: a time may have been taken meanwhile.
        if (status === 'open' && wasOpen) void read(true)
        if (status === 'open') wasOpen = true
      },
      message: (type) => {
        if (type === 'slot' || type === 'refreshed') void read(true)
      }
    })
  }

  const page = async (offset: number) => {
    patch({ offset: Math.min(MAX_OFFSET, Math.max(0, offset)) })
    await read(false)
  }

  const send = async (details: BookingDetails, call: typeof bookRoute, sent: 'booked' | 'waiting') => {
    const current = data()
    const start = details.start ?? current.chosen
    if (!start) throw new TypeError('Choose a time first')
    const input: BookInput = {
      start,
      fullName: details.fullName,
      email: details.email,
      ...(details.phone !== undefined ? { phone: details.phone } : {}),
      ...(details.note !== undefined ? { note: details.note } : {}),
      ...(locale ? { locale } : {}),
      ...(current.locationId ? { locationId: current.locationId } : {}),
      ...(current.serviceId ? { serviceId: current.serviceId } : {}),
      ...(details.consent && current.slots?.consentText ? { consent: current.slots.consentText } : {}),
      website: details.website ?? '',
      elapsedMs: Math.max(0, Math.round(now() - opened))
    }
    patch({ sent: null }, { status: 'saving', error: null })
    try {
      await call(input, route)
    } catch (error) {
      patch({}, { status: 'error', error: storeError(error) })
      // Taken or changed meanwhile: the times shown are read again, the error stays.
      if (error instanceof Error && 'status' in error && error.status === 409) await read(true)
      throw error
    }
    patch({ sent, chosen: null }, { status: 'idle' })
    if (sent === 'booked') await read(true)
  }

  return {
    store: handle.store,
    load: () => read(false),
    earlier: async () => {
      if (data().slots?.earlier === false) return
      await page(data().offset - days)
    },
    later: async () => {
      if (data().slots?.later === false) return
      await page(data().offset + days)
    },
    chooseService: async (id) => {
      patch({ serviceId: id, chosen: null })
      await read(false)
    },
    chooseLocation: async (id) => {
      patch({ locationId: id, chosen: null })
      await read(false)
    },
    choose: start => patch({ chosen: start, sent: null }),
    formOpened: () => {
      opened = now()
    },
    book: details => send(details, bookRoute, 'booked'),
    joinWaitlist: details => send(details, waitlistRoute, 'waiting'),
    refresh: () => socket?.send(JSON.stringify({ type: 'refresh' })) ?? false,
    close: () => {
      closed = true
      reading?.abort()
      reading = null
      socket?.close()
      socket = null
    }
  }
}
