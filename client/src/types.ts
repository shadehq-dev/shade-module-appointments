/*
 * What the appointments plugin's visitor routes take and answer, as JSON (dates and times as ISO text). Plain
 * interfaces: the package ships no Zod and none of the plugin's server files. The plugin's own type check holds each one
 * against the schema its route declares (`test/contract/client-types.test.ts` in the plugin), so a route that changes without
 * this file fails the plugin's checks.
 */

/** A price: whole minor units (cents) and the ISO 4217 currency, VAT included. */
export interface MoneyAmount {
  amount: number
  currency: string
}

/** Which days `GET /slots` gives free times for, and for what. */
export interface SlotsQuery {
  /** The first day, as a local date (`2026-12-01`) in the business's time zone. */
  from?: string
  /** The last day. */
  to?: string
  /** Days after the business's today: how the booking form pages. */
  offset?: number
  /** How many days from `offset` (1 to 62). */
  days?: number
  /** The page's language, for the consent text and the services' prices. */
  locale?: string
  /** The location whose opening hours count, when the business has locations. */
  locationId?: string
  /** The service whose length the free times follow; none: the first of the business's services. */
  serviceId?: string
}

/** A service to choose from, in the business's order, with its price written in the page's language. */
export interface SlotsService {
  id: string
  name: string
  description: string
  minutes: number
  price: MoneyAmount | null
  priceText: string
  /** The name, the minutes and the price together, for a select's option. */
  label: string
}

/** What `GET /slots` answers: the free times, per day and in one list, and what a booking form asks besides. */
export interface SlotsAnswer {
  timeZone: string
  from: string
  to: string
  /** The last day that can be booked. */
  lastDate: string
  slots: { start: string, end: string, left: number }[]
  days: { id: string, date: string, times: { id: string, start: string }[] }[]
  /** The bookable times that are full, earliest first, each with its day: the times `joinWaitlist` takes. */
  full: { id: string, date: string, start: string, end: string }[]
  /** Whether there are earlier or later days to page to. */
  earlier: boolean
  later: boolean
  locations: { id: string, name: string }[]
  services: SlotsService[]
  /** The service the free times are for; empty without services. */
  serviceId: string
  requireConsent: boolean
  /** The business's consent text in the page's language: what the box shows, sent back as `consent` when ticked. */
  consentText: string
}

/** What `POST /book` and `POST /waitlist` take. */
export interface BookInput {
  /** The time, as `GET /slots` gave it. */
  start: string
  fullName: string
  email: string
  phone?: string
  note?: string
  /** The page's language, for the email. */
  locale?: string
  /** Required when the business has locations. */
  locationId?: string
  /** Required when the business has services. */
  serviceId?: string
  /** SHADE's spam check: the honeypot, empty for people. */
  website?: string
  /** SHADE's spam check: how long the form was open, in milliseconds. */
  elapsedMs?: number
  /** The consent text the visitor ticked (`consentText`), when the business asks for it. */
  consent?: string
}

/** What a route answers that only says it went. */
export interface OkAnswer {
  ok: true
}

/** One of the signed-in visitor's own appointments, from today on. */
export interface MyAppointment {
  id: string
  start: string
  location: string | null
  service: string | null
  canceled: boolean
  /** Whether they may still cancel it. */
  cancel: boolean
}

/** What `GET /my/appointments` answers. */
export interface MyAppointmentsAnswer {
  appointments: MyAppointment[]
}

/** What `POST /my/cancel` takes. */
export interface MyCancelInput {
  id: string
}

/** A notification method reminders can reach the visitor through, whether they chose it and whether it works now. */
export interface ReminderMethod {
  name: string
  chosen: boolean
  ready: boolean
}

/** What `GET /my/reminders` and `PUT /my/reminders` answer. */
export interface MyRemindersAnswer {
  methods: ReminderMethod[]
}

/** What `PUT /my/reminders` takes: the methods chosen, by name. */
export interface MyRemindersInput {
  methods: string[]
}
