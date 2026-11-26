import * as z from 'zod'
import { ConsentText, GivenConsent, Id, SpamCheckFields, TimeRules, Timestamp } from '@shadestack/plugin-sdk/shared'

/**
 * How appointments are booked within the opening hours (moved from SHADE's calendars, decision 0002 point 22): how long
 * one is, how many fit at once, the time kept free around each, how soon and how far ahead.
 */
export const BookingRules = z.object({
  /** Length of one appointment, in minutes: the opening hours are cut into slots of it. */
  slotMinutes: z.number().int().min(5).max(480).default(30),
  /** Appointments that fit at once. */
  capacity: z.number().int().min(1).max(100).default(1),
  /** Minutes kept free before and after every appointment (cleaning up, travel). */
  bufferMinutes: z.number().int().min(0).max(240).default(0),
  /** How long ahead a time must be booked, in minutes. */
  noticeMinutes: z.number().int().min(0).max(60 * 24 * 30).default(120),
  /** How many days ahead times can be booked. */
  daysAhead: z.number().int().min(1).max(365).default(60)
})
export type BookingRules = z.infer<typeof BookingRules>

/** A free (or partly free) time. */
export interface TimeSlot {
  start: string
  end: string
  /** Appointments that still fit. */
  left: number
}

/**
 * The Opening hours screen: the opening hours of one location (or the business's) as SHADE's time rules, and its
 * booking rules, each with when it was last saved (null: never), and the site's time zone. A location without hours of
 * its own (`own` false) shows the business's hours and rules, which it follows until it is given its own.
 */
export interface OpeningHours {
  rules: TimeRules
  rulesUpdatedAt: string | null
  own: boolean
  booking: BookingRules
  bookingUpdatedAt: string | null
  timeZone: string
}

/** When the screen loaded what it saves (`updatedAt`), so a save over a newer one is refused. */
const BaseUpdatedAt = Timestamp.nullable().optional()

/** Which opening hours: a location's, or the business's without locations. */
export const OpeningHoursQuery = z.object({ locationId: Id.optional() })

/** Saving the Opening hours screen: both halves, each with when the screen loaded it, so nothing saved since is overwritten. */
export const SaveOpeningHoursInput = z.object({
  rules: TimeRules.extend({ baseUpdatedAt: BaseUpdatedAt }),
  booking: BookingRules.extend({ baseUpdatedAt: BaseUpdatedAt })
})

/** A location of the business: the scope of the host and manager roles (SHADE decision 0009). */
export const Location = z.object({
  id: Id,
  name: z.string()
})
export type Location = z.infer<typeof Location>

/** A new location, as an admin names it. */
export const LocationInput = z.object({
  name: z.string().trim().min(1).max(120)
}).strict()

/**
 * A money amount (SHADE's `Money`, decision 0002 point 21.2): whole minor units (cents) and the ISO 4217 currency, never
 * a float. Prices include VAT.
 */
export const MoneyAmount = z.object({ amount: z.number().int().min(0).max(100_000_000), currency: z.string().regex(/^[A-Z]{3}$/) })

/** The currency a service's price is in: the business has no currency setting, so euros, as the shop (kept per row). */
export const SERVICE_CURRENCY = 'EUR'

/**
 * What can be booked (batch BK1): its own length (`minutes`, the end of its appointments) and its price when the
 * business shows one. `archived`: taken off the site, kept on its bookings.
 */
export const Service = z.object({
  id: Id,
  name: z.string(),
  description: z.string(),
  minutes: z.number().int(),
  price: MoneyAmount.nullable(),
  archived: z.boolean()
})
export type Service = z.infer<typeof Service>

/** A service as an admin adds or changes it. */
export const ServiceInput = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(''),
  /** How long it takes: 5 to 480 minutes, in steps of 5. */
  minutes: z.number().int().min(5).max(480).multipleOf(5),
  /** Its price, VAT included; null: none shown. */
  price: MoneyAmount.nullable().default(null)
}).strict()

/** A change of a service: what it says, or putting it back on the site (`archived` false). */
export const ServiceChange = ServiceInput.partial().extend({ archived: z.literal(false).optional() }).strict()

/** Moves a service one place up or down the booking form's list. */
export const MoveServiceInput = z.object({ direction: z.enum(['up', 'down']) }).strict()

/** The service an appointment was booked for. */
export const BookedService = z.object({ id: Id, name: z.string() })

export const Appointment = z.object({
  id: Id,
  /** Where it takes place; null when the business has no locations (or it was removed). */
  location: Location.nullable(),
  /** What was booked; null without services (or once the service was deleted). */
  service: BookedService.nullable(),
  /** The service's price when it was booked; null: none shown. */
  price: MoneyAmount.nullable(),
  start: Timestamp,
  end: Timestamp,
  name: z.string(),
  email: z.string(),
  phone: z.string(),
  note: z.string(),
  status: z.enum(['confirmed', 'canceled']),
  /** The consent the visitor gave when booking, if the site asked. */
  consent: GivenConsent.nullable(),
  createdAt: Timestamp
})
export type Appointment = z.infer<typeof Appointment>

/** What the site's booking form posts. Untrusted: from anonymous visitors. */
export const BookInput = z.object({
  start: z.iso.datetime({ offset: true }),
  /** The visitor's name (`fullName`: a form's control can't be called `name` in a browser). */
  fullName: z.string().trim().min(1).max(120),
  email: z.email().max(254),
  phone: z.string().trim().max(40).default(''),
  note: z.string().trim().max(1000).default(''),
  /** The page's language, for the confirmation email. */
  locale: z.string().max(10).optional(),
  /** Where, when the business has locations (then required): one of `GET /slots`'s `locations` (`locationId`: a form's control can't be called `location`). */
  locationId: Id.optional(),
  /** What, when the business has services (then required): one of `GET /slots`'s `services`. */
  serviceId: z.preprocess(value => (value === '' ? undefined : value), Id.optional()),
  /** SHADE's spam check: the honeypot (`website`) and how long the form was open (`elapsedMs`); the service drops spam quietly. */
  ...SpamCheckFields,
  /** The consent checkbox's text, when the visitor ticked it: with *Require consent* on, one of the business's *Consent text*. */
  consent: ConsentText.optional()
})

/**
 * Which days to show free times for. The booking form pages by `offset` (days after today) and `days`, so "today"
 * is the business's, in the site's time zone, not the visitor's; `from`/`to` (local dates) also work.
 */
export const SlotsQuery = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  offset: z.coerce.number().int().min(0).max(366).optional(),
  days: z.coerce.number().int().min(1).max(62).optional(),
  /** The page's language, for the consent text. */
  locale: z.string().max(10).optional(),
  /** The location whose opening hours count, when the business has locations; empty: the business's. */
  locationId: z.preprocess(value => (value === '' ? undefined : value), Id.optional()),
  /** The service whose length the free times follow; empty: the first of the business's services (none: the slot length). */
  serviceId: z.preprocess(value => (value === '' ? undefined : value), Id.optional())
})

export const ListAppointmentsQuery = z.object({
  /** Also the canceled ones. */
  all: z.stringbool().optional()
})

/**
 * What a manager on the site sends to give or take the host role of one of their locations (SHADE decision 0009): the
 * person's account by email address. Core checks that they may.
 */
export const HostMemberInput = z.object({
  email: z.email().max(254),
  locationId: Id,
  take: z.boolean().optional()
})

/**
 * What `GET /slots` answers (SHADE decision 0015): the free times grouped per day (the business's days), each day and
 * time as ISO text a page writes in its own language; whether there are earlier or later days to page to; the
 * locations to choose from, and whether the visitor must agree to how their details are used. Also, for other
 * frontends, the time zone, the dates asked and the last bookable one, and the free times in one list.
 */
export const SlotsAnswer = z.object({
  timeZone: z.string(),
  from: z.iso.date(),
  to: z.iso.date(),
  lastDate: z.iso.date(),
  slots: z.array(z.object({ start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }), left: z.number() })),
  // Each day and time also as text (`id`), for a page's keys and the value a visitor's choice sends.
  days: z.array(z.object({ id: z.string(), date: z.iso.date(), times: z.array(z.object({ id: z.string(), start: z.iso.datetime({ offset: true }) })) })),
  /**
   * The bookable times that are full, earliest first, each with its day: what `POST /waitlist` takes (SHADE's holds,
   * decision 0002 point 21.5). Apart from `days`, which has the free times only.
   */
  full: z.array(z.object({ id: z.string(), date: z.iso.date(), start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }) })),
  earlier: z.boolean(),
  later: z.boolean(),
  locations: z.array(z.object({ id: z.string(), name: z.string() })),
  /**
   * The services to choose from (batch BK1), in the business's order, each with its length and its price written in
   * the page's language (`label`: the name, the minutes and the price, for a select's option); empty without services.
   */
  services: z.array(z.object({ id: z.string(), name: z.string(), description: z.string(), minutes: z.number(), price: MoneyAmount.nullable(), priceText: z.string(), label: z.string() })),
  /** The service the free times are for (`serviceId`, or the first); empty without services. */
  serviceId: z.string(),
  requireConsent: z.boolean(),
  /** The business's consent text in the page's language (security review S9): what the box shows, and what a booking keeps. */
  consentText: z.string()
})

/** What a signed-in visitor's `GET /host/locations` answers a page: their locations, and those where they give the host role. */
export const HostLocationsAnswer = z.object({
  locations: z.array(z.object({ id: z.string(), name: z.string(), manage: z.boolean(), assign: z.boolean() })),
  assignable: z.array(z.object({ id: z.string(), name: z.string() }))
})

/** What `GET /host/appointments` answers a page: the appointments from today, each with whether the visitor may cancel it. */
export const HostAppointmentsAnswer = z.object({
  appointments: z.array(z.object({
    id: z.string(),
    start: z.iso.datetime({ offset: true }),
    location: z.string().nullable(),
    service: z.string().nullable(),
    name: z.string(),
    email: z.string(),
    phone: z.string(),
    note: z.string(),
    canceled: z.boolean(),
    cancel: z.boolean()
  }))
})

/** What a host member sends to cancel an appointment of one of their locations. */
export const HostCancelInput = z.object({ id: Id })

/**
 * What `GET /my/appointments` answers a page: the signed-in visitor's own appointments from today, each with whether
 * they may still `cancel` it. Their own name and address are not repeated.
 */
export const MyAppointmentsAnswer = z.object({
  appointments: z.array(z.object({
    id: z.string(),
    start: z.iso.datetime({ offset: true }),
    location: z.string().nullable(),
    service: z.string().nullable(),
    canceled: z.boolean(),
    cancel: z.boolean()
  }))
})

/** What a signed-in visitor sends to cancel one of their own appointments. */
export const MyCancelInput = z.object({ id: Id })

/**
 * What `GET /my/reminders` answers a page (SHADE decision 0002 point 9.6): the notification methods this plugin's reminders can
 * reach the signed-in visitor through, whether they chose each, and whether it works now (one that doesn't falls back
 * to email). Email is the only one so far.
 */
export const MyRemindersAnswer = z.object({
  methods: z.array(z.object({ name: z.string(), chosen: z.boolean(), ready: z.boolean() }))
})

/** What a signed-in visitor sends to choose their reminders' notification methods: their opt-in, kept with their account. */
export const MyRemindersInput = z.object({ methods: z.array(z.string().max(40)).max(5) })

/** A location as a signed-in host member or manager sees it on the site: what they may do there. */
export interface HostLocation extends Location {
  /** Cancel appointments here (`bookings.manage`). */
  manage: boolean
  /** Give and take the host role here (`host.assign`). */
  assign: boolean
}
