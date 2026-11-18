import { and, asc, count, desc, eq, getTableColumns, gte, inArray, lt, ne, sql } from 'drizzle-orm'
import * as z from 'zod'
import {
  acceptedText,
  acceptTerms,
  addDays,
  assertCan,
  assignUserRole,
  availableSlots,
  cancelBooking,
  cancelNotification,
  conflict,
  contactEmail,
  ensureCalendar,
  findOrAddContact,
  getPluginSettings,
  inScope,
  isShadeError,
  isSpam,
  issueLink,
  localParts,
  normalizeUuid,
  notFound,
  notify,
  ownedByContact,
  parseInput,
  readSiteSettings,
  recordAudit,
  reserveSlot,
  toIso,
  unauthorized,
  updateCalendar,
  userApiUrl,
  validation,
  visitorKey,
  withDb,
  zonedInstant,
  type Calendar,
  type CalendarSettings,
  type PluginUser,
  type ServiceContext,
  type TimeSlot,
  textsIn
} from '@shadestack/plugin-sdk/server'
import type { AppointmentSettingValues } from '../shared/settings.ts'
import { BookInput, LocationInput, SlotsQuery, StaffMemberInput, type Appointment, type Location, type StaffLocation } from '../shared/schema.ts'
import { appointmentsBookings, appointmentsLocations } from './appointments.sql.ts'
import { announceSlot } from './sockets.ts'
import { logEmailFailure, notifyBooked, notifyCanceled, notifyCanceledByVisitor, notifyPending, notifyRescheduled, reminderMessage } from './notify.ts'

/*
 * Appointments (decision 0010: the first plugin on core's calendars). Visitors book a free time on the
 * site; the business sees the appointments in the admin and sets its opening hours there. Confirmations go out by
 * email.
 */

/**
 * A booking as the service reads it: its row with the address of its contact (SHADE decision 0053 point 6), which the
 * emails go to and the admin shows.
 */
const bookingColumns = { ...getTableColumns(appointmentsBookings), email: contactEmail(appointmentsBookings.contactId) }
type Row = typeof appointmentsBookings.$inferSelect & { email: string }

/**
 * How long a booking from the site waits for the visitor's confirmation (security review S5): its link stops working
 * after this, and the retention job removes it (plugin.ts).
 */
export const CONFIRM_WITHIN_MS = 60 * 60_000

const toAppointment = (row: Row, locations: ReadonlyMap<string, string> = new Map()): Appointment => ({
  id: row.id,
  location: row.locationId ? { id: row.locationId, name: locations.get(row.locationId) ?? '' } : null,
  start: toIso(row.startsAt),
  end: toIso(row.endsAt),
  name: row.name,
  email: row.email,
  phone: row.phone,
  note: row.note,
  status: row.status as Appointment['status'],
  consent: row.consent ?? null,
  createdAt: toIso(row.createdAt)
})

/** The names of the locations rows refer to, by id. */
async function locationNames(db: ServiceContext['db'], rows: readonly Row[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap(row => (row.locationId ? [row.locationId] : [])))]
  if (!ids.length) return new Map()
  const found = await db.select().from(appointmentsLocations).where(inArray(appointmentsLocations.id, ids))
  return new Map(found.map(location => [location.id, location.name]))
}

/** Rows as appointments, with their locations' names. */
async function appointmentsOf(db: ServiceContext['db'], rows: readonly Row[]): Promise<Appointment[]> {
  const names = await locationNames(db, rows)
  return rows.map(row => toAppointment(row, names))
}

/** The business's locations, by name. */
const allLocations = async (db: ServiceContext['db']): Promise<Location[]> =>
  db.select({ id: appointmentsLocations.id, name: appointmentsLocations.name }).from(appointmentsLocations).orderBy(asc(appointmentsLocations.name), asc(appointmentsLocations.id))

/** The plugin's one calendar. */
export const calendarOf = (ctx: ServiceContext): Promise<Calendar> => ensureCalendar(ctx, 'default', 'Appointments')

/** The plugin's settings, typed and with their defaults (SHADE's `getPluginSettings`). */
const settingsOf = (ctx: ServiceContext) => getPluginSettings<AppointmentSettingValues>(ctx, 'appointments')

/** The consent texts the business set (*Consent text*), else the plugin's `consent.text` in each of the site's languages: the only texts a booking keeps. */
async function consentTextsOf(ctx: ServiceContext, settings: AppointmentSettingValues): Promise<{ language: string, text: string }[]> {
  if (settings.consentTexts.length) return settings.consentTexts
  return Object.entries(await textsIn(ctx, 'consent.text')).map(([language, text]) => ({ language, text }))
}

/**
 * The text for a page in `locale` (`nl`, `en-GB`…): its language's, else the site's default language's, else the
 * first. Language codes are compared without case and region.
 */
function textFor(texts: readonly { language: string, text: string }[], locale: string | undefined, defaultLanguage: string): string {
  const code = (value: string | undefined) => value?.split('-')[0]?.trim().toLowerCase()
  return (texts.find(entry => code(entry.language) === code(locale)) ?? texts.find(entry => code(entry.language) === code(defaultLanguage)) ?? texts[0])?.text ?? ''
}

async function emailContext(ctx: ServiceContext, calendar: Calendar) {
  const [site, settings] = await Promise.all([readSiteSettings(ctx.db), settingsOf(ctx)])
  return { siteName: site.siteName, recipients: settings.recipients, timeZone: calendar.timeZone }
}

/** What each of a visitor's links is for: the purposes this plugin declares in its manifest part `links` (server/links.ts). */
export const PURPOSES = { confirm: 'appointment-confirm', cancel: 'appointment-cancel', reschedule: 'appointment-reschedule' } as const
type LinkKind = keyof typeof PURPOSES

/**
 * A confirm link works a day: past the hour a booking waits (`CONFIRM_WITHIN_MS`) its page still says the booking ran
 * out, instead of only "this link does not work".
 */
const CONFIRM_LINK_MS = 24 * 60 * 60_000
/** SHADE keeps a link at most a year: an appointment further ahead gets links that work that long. */
const MAX_LINK_MS = 365 * 24 * 60 * 60_000

/**
 * A new link of `kind` for an appointment: SHADE's signed link (decision 0055 point 7.8), kept as a keyed hash, bound
 * to this purpose and appointment and to the contact it is sent to, whose address following it proves (SHADE confirms
 * the contact, decision 0053 point 6.3). It lands on SHADE's link page, or on the frontend's links page when one is set.
 * Used once; a cancel or reschedule link works until the appointment starts. Null without the API's address, or for
 * an appointment that starts within a minute.
 */
async function visitorLink(ctx: ServiceContext, kind: LinkKind, row: Pick<Row, 'id' | 'contactId' | 'startsAt'>, now: Date): Promise<string | null> {
  const expiresInMs = kind === 'confirm' ? CONFIRM_LINK_MS : Math.min(row.startsAt.getTime() - now.getTime(), MAX_LINK_MS)
  if (expiresInMs < 60_000) return null
  return (await issueLink(ctx, { purpose: PURPOSES[kind], subject: row.id, expiresInMs, contactId: row.contactId }, now)).url
}

/** The links a confirmed appointment's emails carry: cancel and reschedule. */
async function changeLinks(ctx: ServiceContext, row: Pick<Row, 'id' | 'contactId' | 'startsAt'>, now: Date): Promise<{ cancelUrl?: string, rescheduleUrl?: string }> {
  const cancelUrl = await visitorLink(ctx, 'cancel', row, now)
  const rescheduleUrl = await visitorLink(ctx, 'reschedule', row, now)
  return { ...(cancelUrl ? { cancelUrl } : {}), ...(rescheduleUrl ? { rescheduleUrl } : {}) }
}

/**
 * What SHADE tells the plugin about a link it opened: the appointment's id (`subject`), how many uses the link has
 * left, and when the person pressed its button, `use`, which uses the link in the plugin's transaction.
 */
export interface OpenedLink {
  subject: string
  left: number
  use?: (ctx: ServiceContext) => Promise<boolean>
}

/** The appointment a link opens; null for an id that is not one (SHADE answers that link as not working). */
async function linkedRow(ctx: ServiceContext, link: OpenedLink): Promise<Row | null> {
  const key = normalizeUuid(link.subject)
  if (!key) return null
  const [row] = await ctx.db.select(bookingColumns).from(appointmentsBookings).where(eq(appointmentsBookings.id, key))
  return row ?? null
}

/** Uses the link once, in the caller's transaction: false when it was used meanwhile (or only looked at). */
const redeem = async (ctx: ServiceContext, link: OpenedLink) => !!link.use && await link.use(ctx)

/** The key of an appointment's reminder in SHADE's notify: booking plans it, cancelling calls it off. */
const reminderKey = (id: string) => `reminder:${id}`


/** When an appointment's reminder goes with `hours` (the setting `reminderHours`). */
const reminderAt = (row: Pick<Row, 'startsAt'>, hours: number) => new Date(row.startsAt.getTime() - hours * 60 * 60_000)

/**
 * Plans (or moves: the same key) an appointment's reminder at `at`, with its location's name as it is now and new
 * cancel and reschedule links.
 */
async function planReminder(ctx: ServiceContext, row: Row, context: Awaited<ReturnType<typeof emailContext>>, location: string | undefined, at: Date, now: Date): Promise<void> {
  const links = await changeLinks(ctx, row, now)
  await notify(ctx, await reminderMessage(ctx, { ...toAppointment(row), locale: row.locale }, { ...context, ...links, ...(location ? { location } : {}) }), { key: reminderKey(row.id), at })
}

/**
 * Plans the reminders still waiting again, with the hours and the locations as they are now (codebase review, 13
 * November 2026): after `reminderHours` changed (the event `plugins.plugin.settings-changed`), or after a location was removed (its
 * appointments' reminders no longer name it). Only upcoming confirmed appointments (or the ones in `ids`) whose
 * reminder still waits: one already sent is never sent again, and none is made for an appointment that has none. At 0
 * the waiting ones are called off; one whose new time has passed goes at once. Each in its own transaction.
 */
export async function replanReminders(ctx: ServiceContext, ids?: readonly string[], now = new Date()): Promise<number> {
  const rows = await ctx.db.select(bookingColumns).from(appointmentsBookings)
    .where(and(eq(appointmentsBookings.status, 'confirmed'), gte(appointmentsBookings.startsAt, now), ...(ids ? [inArray(appointmentsBookings.id, ids.length ? [...ids] : [''])] : [])))
  if (!rows.length) return 0
  const [settings, locations, calendar] = await Promise.all([settingsOf(ctx), allLocations(ctx.db), calendarOf(ctx)])
  const context = await emailContext(ctx, calendar)
  let moved = 0
  for (const row of rows) {
    const replanned = await ctx.db.transaction(async (tx) => {
      const inTx = withDb(ctx, tx)
      // Whether its reminder was still waiting: taken back first, and planned again only then.
      if (!await cancelNotification(inTx, reminderKey(row.id))) return false
      if (settings.reminderHours > 0) {
        const at = reminderAt(row, settings.reminderHours)
        await planReminder(inTx, row, context, locations.find(location => location.id === row.locationId)?.name, at.getTime() > now.getTime() ? at : now, now)
      }
      return true
    })
    if (replanned) moved++
  }
  return moved
}

// ─── visitors ────────────────────────────────────────────────────────────────────────────────────

/**
 * Free times between two local dates (in the site's time zone), with that time zone for showing them, and the last
 * date that can be booked (`lastDate`), so the booking form knows when there is no "later"; whether consent is asked,
 * with the business's consent text in the page's language (`locale`). **Public.**
 */
export async function listSlots(ctx: ServiceContext, query: z.input<typeof SlotsQuery>, now = new Date()): Promise<{ timeZone: string, from: string, to: string, lastDate: string, requireConsent: boolean, consentText: string, locations: Location[], slots: TimeSlot[], days: { id: string, date: string, times: { id: string, start: string }[] }[], earlier: boolean, later: boolean }> {
  const parsed = parseInput(SlotsQuery, query)
  const calendar = await calendarOf(ctx)
  const today = localParts(now, calendar.timeZone).date
  const from = parsed.from ?? addDays(today, parsed.offset ?? 0)
  const to = parsed.to ?? addDays(from, (parsed.days ?? 14) - 1)
  const slots = from <= to ? await availableSlots(ctx, calendar.id, { from, to }, now) : []
  const settings = await settingsOf(ctx)
  const consentText = textFor(await consentTextsOf(ctx, settings), parsed.locale, (await readSiteSettings(ctx.db)).languages.default)
  const lastDate = addDays(today, calendar.settings.daysAhead)
  // Per day of the business (its time zone), for a page to show grouped.
  const days: { id: string, date: string, times: { id: string, start: string }[] }[] = []
  for (const slot of slots) {
    const date = localParts(new Date(slot.start), calendar.timeZone).date
    if (days.at(-1)?.date !== date) days.push({ id: date, date, times: [] })
    days.at(-1)!.times.push({ id: slot.start, start: slot.start })
  }
  return { timeZone: calendar.timeZone, from, to, lastDate, requireConsent: settings.requireConsent, consentText, locations: await allLocations(ctx.db), slots, days, earlier: from > today, later: to < lastDate }
}

/**
 * A visitor books a time. **Public**: no permission check; these are the protection:
 * - SHADE's spam check (`isSpam`: honeypot, or a form filled in under 3 seconds) → pretend success, store nothing;
 * - the route's rate limit per IP (`SPAM_CHECK_RATE_LIMIT`);
 * - with *Require consent* on, only the business's *Consent text* in one of its languages (VALIDATION on `consent`);
 * - only a time that is free now (CONFLICT otherwise: the visitor picks another);
 * - the booking is pending and holds no time until the visitor confirms it with the link in the email sent to the
 *   address they gave (security review S5): that email holds no text the visitor typed, and the business hears of the
 *   booking only once it is confirmed (`confirmOwnAppointment`).
 * Only a keyed hash of the IP is kept. The email goes out after the booking is stored; a failure is logged, never shown
 * to the visitor.
 */
export async function book(ctx: ServiceContext, input: z.input<typeof BookInput>, meta: { ip: string | null }, now = new Date()): Promise<{ ok: true }> {
  const parsed = parseInput(BookInput, input)
  // A bot fills the hidden field, is too fast, or leaves out the time the form was open (the site always sends it).
  if (isSpam(parsed)) return { ok: true }
  // The business requires consent (the plugin's *Require consent* setting): the site sends the text the visitor ticked,
  // which must be the business's own in one of its languages (security review S9), and that text is what is kept.
  const settings = await settingsOf(ctx)
  // One of the business's own texts (SHADE's `acceptedText`, decision 0055 point 7.11): only that is accepted, and kept as proof.
  const offered = acceptedText(await consentTextsOf(ctx, settings), parsed.consent)
  const consent = settings.requireConsent ? offered : parsed.consent
  if (settings.requireConsent && !consent) {
    throw validation('Invalid input', [{ path: 'consent', message: 'Agree to how your details are used to book' }])
  }
  // Where: one of the business's locations, when it has any.
  const locations = await allLocations(ctx.db)
  if (locations.length && !locations.some(location => location.id === parsed.locationId)) {
    throw validation('Invalid input', [{ path: 'locationId', message: 'Choose a location' }])
  }

  const calendar = await calendarOf(ctx)
  // Free now; taken only when the visitor confirms, and then refused if someone else confirmed it first.
  const date = localParts(new Date(parsed.start), calendar.timeZone).date
  const slot = (await availableSlots(ctx, calendar.id, { from: date, to: date }, now)).find(candidate => Date.parse(candidate.start) === Date.parse(parsed.start))
  if (!slot) throw conflict({ key: 'appointments.errors.timeTaken' }, 'This time is no longer free')
  const id = crypto.randomUUID()
  const context = await emailContext(ctx, calendar)
  const { row, link } = await ctx.db.transaction(async (tx) => {
    // Still there, and kept until this commits: a location removed since the check above is refused the same way
    // (concurrency pass A2), instead of failing on its foreign key.
    if (locations.length) {
      const [still] = await tx.select({ id: appointmentsLocations.id }).from(appointmentsLocations).where(eq(appointmentsLocations.id, parsed.locationId!)).for('key share')
      if (!still) throw validation('Invalid input', [{ path: 'locationId', message: 'Choose a location' }])
    }
    const [inserted] = await tx.insert(appointmentsBookings).values({
      id,
      bookingId: null,
      status: 'pending',
      locationId: locations.length ? parsed.locationId! : null,
      startsAt: new Date(slot.start),
      endsAt: new Date(slot.end),
      name: parsed.fullName,
      // Who booked: core's contact of the address (SHADE decision 0053 point 6), added if new, in the booking's language.
      contactId: await findOrAddContact(withDb(ctx, tx), { email: parsed.email, language: parsed.locale ?? null }),
      phone: parsed.phone,
      note: parsed.note,
      locale: parsed.locale ?? null,
      ipHash: visitorKey(ctx, 'appointments.bookings', meta.ip),
      // What the visitor ticked, and when (known issue 2.8).
      consent: consent ? { text: consent, at: now.toISOString() } : null,
      createdAt: now
    }).returning(bookingColumns)
    // The proof of the consent (SHADE's terms acceptance): the text, its version, the contact and when. A booking is no
    // sale at a distance: no right of withdrawal.
    if (offered) await acceptTerms(withDb(ctx, tx), { terms: 'booking', text: offered, contactId: inserted!.contactId, subject: { type: 'appointment', id }, withdrawal: 'none', at: now })
    await recordAudit(tx, ctx, { action: 'appointments.book', targetType: 'appointment', targetId: id, summary: 'Received an appointment booking, waiting for its confirmation' })
    // The confirm link, with the booking: SHADE's signed link, kept as a hash (decision 0055 point 7.8).
    const confirmLink = await visitorLink(withDb(ctx, tx), 'confirm', inserted!, now)
    if (!confirmLink) throw new Error('Booking needs the API address: it makes the confirm link')
    return { row: inserted!, link: confirmLink }
  })

  try {
    await notifyPending(ctx, { ...toAppointment(row), locale: row.locale }, { ...context, confirmUrl: link })
  } catch (error) {
    logEmailFailure(ctx, 'confirm request', row.id, error)
  }
  return { ok: true }
}

/**
 * A visitor confirms their booking with the link from the email sent on booking (security review S5). **Public**: SHADE
 * checked the link's token (`link`; decision 0055 point 7.8). `look`: only says what would happen. Outcomes:
 * - `invalid`: no such appointment (in the site's language);
 * - `confirmed`: confirmed already; `canceled`: canceled since;
 * - `expired`: the link is older than an hour (`CONFIRM_WITHIN_MS`); `gone`: the time has started, or someone else
 *   took it meanwhile, so the visitor books again;
 * - `pending` (look) / `done`: it can be / was confirmed: the time is taken under the calendar's lock, the appointment
 *   confirmed and its reminder planned in one transaction, audited without the name; then the visitor's confirmation
 *   (with the cancel link) and the business's notification go out.
 */
export async function confirmOwnAppointment(ctx: ServiceContext, link: OpenedLink, options: { look?: boolean } = {}, now = new Date()): Promise<{ outcome: ConfirmOutcome, appointment?: Appointment, timeZone?: string, locale?: string }> {
  // The site's language: a link that does not work names no appointment, so nothing says which the visitor booked in.
  const siteLocale = (await readSiteSettings(ctx.db)).languages.default
  const row = await linkedRow(ctx, link)
  if (!row) return { outcome: 'invalid', locale: siteLocale }
  const calendar = await calendarOf(ctx)
  const shown = { appointment: toAppointment(row), timeZone: calendar.timeZone, locale: row.locale ?? siteLocale }
  if (row.status === 'confirmed') return { outcome: 'confirmed', ...shown }
  if (row.status === 'canceled') return { outcome: 'canceled', ...shown }
  if (row.createdAt.getTime() + CONFIRM_WITHIN_MS <= now.getTime()) return { outcome: 'expired', ...shown }
  if (row.startsAt <= now) return { outcome: 'gone', ...shown }
  if (options.look) return { outcome: 'pending', ...shown }

  const [settings, context] = await Promise.all([settingsOf(ctx), emailContext(ctx, calendar)])
  let confirmed: Row | null
  try {
    confirmed = await ctx.db.transaction(async (tx) => {
      const [current] = await tx.select(bookingColumns).from(appointmentsBookings).where(and(eq(appointmentsBookings.id, row.id), eq(appointmentsBookings.status, 'pending'))).for('update')
      if (!current) return null
      // The link is used with the change; following it proves the address, so SHADE confirms the contact (0053 point 6.3).
      if (!await redeem(withDb(ctx, tx), link)) return null
      // Its location kept until this commits (concurrency pass A2): a removal waits, then rewrites the reminder.
      const [location] = current.locationId ? await tx.select().from(appointmentsLocations).where(eq(appointmentsLocations.id, current.locationId)).for('key share') : []
      const booking = await reserveSlot(withDb(ctx, tx), { calendarId: calendar.id, start: toIso(current.startsAt), reference: current.id })
      const [after] = await tx.update(appointmentsBookings).set({ status: 'confirmed', bookingId: booking.id }).where(eq(appointmentsBookings.id, current.id)).returning(bookingColumns)
      await announceSlot(withDb(ctx, tx), current.startsAt, false)
      await recordAudit(tx, ctx, { action: 'appointments.confirm', targetType: 'appointment', targetId: current.id, summary: 'A visitor confirmed their appointment' })
      // Its reminder (Dimitri, 31 October 2026): none when the appointment is sooner than that.
      const at = reminderAt(after!, settings.reminderHours)
      if (settings.reminderHours > 0 && at.getTime() > now.getTime()) await planReminder(withDb(ctx, tx), after!, context, location?.name, at, now)
      return after!
    })
  } catch (error) {
    // Taken by someone else meanwhile, or no longer bookable (the opening hours changed): the visitor books again.
    if (isShadeError(error) && error.code === 'CONFLICT') return { outcome: 'gone', ...shown }
    throw error
  }
  // Confirmed by a second click at the same moment: that one sends the emails.
  if (!confirmed) return { outcome: 'confirmed', ...shown }
  const appointment = toAppointment(confirmed, await locationNames(ctx.db, [confirmed]))
  try {
    await notifyBooked(ctx, { ...appointment, locale: confirmed.locale }, { ...context, ...await changeLinks(ctx, confirmed, now) })
  } catch (error) {
    logEmailFailure(ctx, 'confirmation', confirmed.id, error)
  }
  return { outcome: 'done', ...shown, appointment }
}

/** How a confirm link went (`confirmOwnAppointment`), for its page. */
export type ConfirmOutcome = 'invalid' | 'pending' | 'done' | 'confirmed' | 'canceled' | 'expired' | 'gone'

/**
 * A visitor cancels their own appointment with the link from their confirmation email. **Public**: SHADE checked the
 * link's token (`link`), which is the permission. `look`: only says what would happen. Outcomes:
 * - `invalid`: no such appointment, or one never sent a cancel link (in the site's language);
 * - `canceled`: canceled already (by them or the business);
 * - `past`: it has started;
 * - `confirmed` (look) / `done`: it can be / was canceled: the record and the slot in one transaction, audited without
 *   the name, the visitor and the business emailed.
 */
export async function cancelOwnAppointment(ctx: ServiceContext, link: OpenedLink, options: { look?: boolean } = {}, now = new Date()): Promise<{ outcome: CancelOutcome, appointment?: Appointment, timeZone?: string, locale?: string }> {
  // The site's language: a link that does not work names no appointment, so nothing says which the visitor booked in.
  const siteLocale = (await readSiteSettings(ctx.db)).languages.default
  const row = await linkedRow(ctx, link)
  // A pending appointment was never sent a cancel link.
  if (!row || row.status === 'pending') return { outcome: 'invalid', locale: siteLocale }
  const calendar = await calendarOf(ctx)
  const shown = { appointment: toAppointment(row), timeZone: calendar.timeZone, locale: row.locale ?? siteLocale }
  if (row.status === 'canceled') return { outcome: 'canceled', ...shown }
  if (row.startsAt <= now) return { outcome: 'past', ...shown }
  if (options.look) return { outcome: 'confirmed', ...shown }
  const updated = await ctx.db.transaction(async (tx) => {
    if (!await redeem(withDb(ctx, tx), link)) return null
    const [after] = await tx.update(appointmentsBookings).set({ status: 'canceled', canceledAt: now }).where(and(eq(appointmentsBookings.id, row.id), eq(appointmentsBookings.status, 'confirmed'))).returning(bookingColumns)
    if (!after) return null
    if (row.bookingId) await cancelBooking(withDb(ctx, tx), row.bookingId)
    await announceSlot(withDb(ctx, tx), row.startsAt, true)
    await cancelNotification(withDb(ctx, tx), reminderKey(row.id))
    await recordAudit(tx, ctx, { action: 'appointments.cancel-own', targetType: 'appointment', targetId: row.id, summary: 'A visitor canceled their appointment' })
    return after
  })
  if (!updated) return { outcome: 'canceled', ...shown }
  try {
    const context = await emailContext(ctx, calendar)
    await notifyCanceled(ctx, { ...toAppointment(updated), locale: updated.locale }, context)
    await notifyCanceledByVisitor(ctx, toAppointment(updated), context)
  } catch (error) {
    logEmailFailure(ctx, 'cancellation', updated.id, error)
  }
  return { outcome: 'done', ...shown, appointment: toAppointment(updated) }
}

/** How a cancel link went (`cancelOwnAppointment`), for its page. */
export type CancelOutcome = 'invalid' | 'canceled' | 'past' | 'confirmed' | 'done'

/** How far ahead a reschedule link offers times, and how many at most. */
const RESCHEDULE_DAYS = 14
const RESCHEDULE_TIMES = 60

/** How a reschedule link went (`rescheduleOwnAppointment`), for its page. */
export type RescheduleOutcome = 'invalid' | 'canceled' | 'past' | 'used' | 'pending' | 'gone' | 'done'

/**
 * A visitor moves their own appointment to another free time with the link from their confirmation or reminder
 * (moved here from BK3, batch EB3). **Public**: SHADE checked the link's token (`link`). `look`: says what would happen, with the
 * free times of the next two weeks (`times`). Outcomes:
 * - `invalid`: no such appointment (in the site's language);
 * - `canceled`, `past`: canceled, or started; `used`: this link moved it already (each link moves it once);
 * - `pending` (look; `times` empty when nothing else is free) / `done`: it can be / was moved: the new time taken under
 *   the calendar's lock, the old one freed, the link used and the reminder planned again in one transaction, audited
 *   without the name; then the visitor gets a confirmation with new links and the business hears of it;
 * - `gone`: the time chosen is not free (any more), so the visitor chooses again.
 */
export async function rescheduleOwnAppointment(ctx: ServiceContext, link: OpenedLink & { start?: string }, options: { look?: boolean } = {}, now = new Date()): Promise<{ outcome: RescheduleOutcome, appointment?: Appointment, timeZone?: string, locale?: string, times?: { start: string, end: string }[] }> {
  const siteLocale = (await readSiteSettings(ctx.db)).languages.default
  const row = await linkedRow(ctx, link)
  if (!row || row.status === 'pending') return { outcome: 'invalid', locale: siteLocale }
  const calendar = await calendarOf(ctx)
  const shown = { appointment: toAppointment(row, await locationNames(ctx.db, [row])), timeZone: calendar.timeZone, locale: row.locale ?? siteLocale }
  if (row.status === 'canceled') return { outcome: 'canceled', ...shown }
  if (row.startsAt <= now) return { outcome: 'past', ...shown }
  if (link.left === 0) return { outcome: 'used', ...shown }
  const today = localParts(now, calendar.timeZone).date
  const free = (await availableSlots(ctx, calendar.id, { from: today, to: addDays(today, RESCHEDULE_DAYS - 1) }, now))
    .filter(slot => Date.parse(slot.start) !== row.startsAt.getTime())
  if (options.look) return { outcome: 'pending', ...shown, times: free.slice(0, RESCHEDULE_TIMES).map(slot => ({ start: slot.start, end: slot.end })) }
  const slot = free.find(candidate => Date.parse(candidate.start) === Date.parse(link.start ?? ''))
  if (!slot) return { outcome: 'gone', ...shown }

  const [settings, context] = await Promise.all([settingsOf(ctx), emailContext(ctx, calendar)])
  let moved: Row | null
  try {
    moved = await ctx.db.transaction(async (tx) => {
      const inTx = withDb(ctx, tx)
      const [current] = await tx.select(bookingColumns).from(appointmentsBookings).where(and(eq(appointmentsBookings.id, row.id), eq(appointmentsBookings.status, 'confirmed'))).for('update')
      if (!current || current.startsAt <= now) return null
      if (!await redeem(inTx, link)) return null
      const [location] = current.locationId ? await tx.select().from(appointmentsLocations).where(eq(appointmentsLocations.id, current.locationId)).for('key share') : []
      // The new time first: refused (CONFLICT) when someone took it meanwhile, and then nothing changed.
      const booking = await reserveSlot(inTx, { calendarId: calendar.id, start: slot.start, reference: current.id })
      if (current.bookingId) await cancelBooking(inTx, current.bookingId)
      const [after] = await tx.update(appointmentsBookings).set({ startsAt: new Date(slot.start), endsAt: new Date(slot.end), bookingId: booking.id })
        .where(eq(appointmentsBookings.id, current.id)).returning(bookingColumns)
      await announceSlot(inTx, current.startsAt, true)
      await announceSlot(inTx, after!.startsAt, false)
      await cancelNotification(inTx, reminderKey(current.id))
      const at = reminderAt(after!, settings.reminderHours)
      if (settings.reminderHours > 0 && at.getTime() > now.getTime()) await planReminder(inTx, after!, context, location?.name, at, now)
      await recordAudit(tx, ctx, { action: 'appointments.reschedule-own', targetType: 'appointment', targetId: current.id, summary: 'A visitor moved their appointment' })
      return after!
    })
  } catch (error) {
    if (isShadeError(error) && error.code === 'CONFLICT') return { outcome: 'gone', ...shown }
    throw error
  }
  // Used, canceled or started meanwhile: as it is now.
  if (!moved) return { outcome: 'used', ...shown }
  const appointment = toAppointment(moved, await locationNames(ctx.db, [moved]))
  try {
    await notifyRescheduled(ctx, { ...appointment, locale: moved.locale }, shown.appointment, { ...context, ...await changeLinks(ctx, moved, now) })
  } catch (error) {
    logEmailFailure(ctx, 'confirmation', moved.id, error)
  }
  return { outcome: 'done', ...shown, appointment }
}

// ─── the business ────────────────────────────────────────────────────────────────────────────────

/** The start of today, in the site's time zone. */
const startOfToday = (calendar: Calendar, now: Date) => zonedInstant(localParts(now, calendar.timeZone).date, '00:00', calendar.timeZone)

/**
 * Appointments from the start of today (in the site's time zone) on, earliest first (`all`: canceled ones too); never
 * the pending ones a visitor has not confirmed. Permission `appointments.read`.
 */
export async function listAppointments(ctx: ServiceContext, options: { all?: boolean } = {}, now = new Date()): Promise<Appointment[]> {
  assertCan(ctx.actor, 'appointments.read')
  const startOfDay = startOfToday(await calendarOf(ctx), now)
  const rows = await ctx.db.select(bookingColumns).from(appointmentsBookings)
    .where(and(gte(appointmentsBookings.startsAt, startOfDay), options.all ? ne(appointmentsBookings.status, 'pending') : eq(appointmentsBookings.status, 'confirmed')))
    .orderBy(asc(appointmentsBookings.startsAt)).limit(500)
  return appointmentsOf(ctx.db, rows)
}

/** The most appointments a contact's panel on the People screen shows: the newest. */
const CONTACT_APPOINTMENTS = 20

/**
 * A contact's appointments for its panel on SHADE's People screen (SHADE decision 0053 point 6.5), latest first (the
 * latest 20): when, where and their status, never the pending ones, with how many there are. Permission
 * `appointments.read`; an id that is no contact's has none.
 */
export async function contactAppointments(ctx: ServiceContext, contactId: string): Promise<{ count: number, items: { id: string, start: string, location: string | null, status: Appointment['status'] }[] }> {
  assertCan(ctx.actor, 'appointments.read')
  const id = normalizeUuid(contactId)
  if (!id) return { count: 0, items: [] }
  const theirs = and(eq(appointmentsBookings.contactId, id), ne(appointmentsBookings.status, 'pending'))
  const [rows, [total]] = await Promise.all([
    ctx.db.select(bookingColumns).from(appointmentsBookings).where(theirs).orderBy(desc(appointmentsBookings.startsAt)).limit(CONTACT_APPOINTMENTS),
    ctx.db.select({ value: count() }).from(appointmentsBookings).where(theirs)
  ])
  const appointments = await appointmentsOf(ctx.db, rows)
  return { count: total?.value ?? 0, items: appointments.map(appointment => ({ id: appointment.id, start: appointment.start, location: appointment.location?.name ?? null, status: appointment.status })) }
}

/**
 * Cancels an appointment, frees its time (in the same transaction) and tells the visitor. Permission
 * `appointments.manage`. NOT_FOUND. CONFLICT once it has started (as for the visitor: it took place).
 */
export async function cancelAppointment(ctx: ServiceContext, id: string, now = new Date()): Promise<Appointment> {
  assertCan(ctx.actor, 'appointments.manage')
  const key = normalizeUuid(id)
  const [current] = key ? await ctx.db.select(bookingColumns).from(appointmentsBookings).where(and(eq(appointmentsBookings.id, key), ne(appointmentsBookings.status, 'pending'))) : []
  if (!current) throw notFound('Appointment not found')
  return cancelRow(ctx, current, { action: 'appointments.manage', summary: 'Canceled an appointment' }, now)
}

/**
 * Cancels an appointment the caller may cancel: the record and its time in one transaction, audited; the visitor emailed
 * (`byVisitor`: the business too).
 * CONFLICT when it has started: the visitor would be told it was canceled after it took place.
 */
async function cancelRow(ctx: ServiceContext, current: Row, audit: { action: string, summary: string, meta?: Record<string, unknown> }, now: Date, byVisitor = false): Promise<Appointment> {
  const names = await locationNames(ctx.db, [current])
  if (current.status === 'canceled') return toAppointment(current, names)
  if (current.startsAt <= now) throw conflict('This appointment has started already')
  const row = await ctx.db.transaction(async (tx) => {
    // Only one that is still confirmed, as a visitor's own cancel: of two at the same time, the second finds it done.
    const [updated] = await tx.update(appointmentsBookings).set({ status: 'canceled', canceledAt: new Date() })
      .where(and(eq(appointmentsBookings.id, current.id), eq(appointmentsBookings.status, 'confirmed'))).returning(bookingColumns)
    if (!updated) return null
    if (current.bookingId) await cancelBooking(withDb(ctx, tx), current.bookingId)
    await announceSlot(withDb(ctx, tx), current.startsAt, true)
    await cancelNotification(withDb(ctx, tx), reminderKey(current.id))
    await recordAudit(tx, ctx, { action: audit.action, targetType: 'appointment', targetId: current.id, summary: audit.summary, ...(audit.meta ? { meta: audit.meta } : {}) })
    return updated
  })
  // Canceled by someone else meanwhile: as it is now, without a second email.
  if (!row) return toAppointment({ ...current, status: 'canceled' }, names)
  try {
    const context = await emailContext(ctx, await calendarOf(ctx))
    await notifyCanceled(ctx, { ...toAppointment(row, names), locale: row.locale }, context)
    // The visitor canceled it themselves: the business hears, as from the email's cancel link.
    if (byVisitor) await notifyCanceledByVisitor(ctx, toAppointment(row, names), context)
  } catch (error) {
    logEmailFailure(ctx, 'cancellation', row.id, error)
  }
  return toAppointment(row, names)
}

// ─── locations ───────────────────────────────────────────────────────────────────────────────────

/** The business's locations, by name. Permission `appointments.read`. */
export async function listLocations(ctx: ServiceContext): Promise<Location[]> {
  assertCan(ctx.actor, 'appointments.read')
  return allLocations(ctx.db)
}

/** Adds a location. Permission `appointments.manage`. Audited. */
export async function createLocation(ctx: ServiceContext, input: unknown): Promise<Location> {
  assertCan(ctx.actor, 'appointments.manage')
  const { name } = parseInput(LocationInput, input)
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx.insert(appointmentsLocations).values({ name }).returning()
    await recordAudit(tx, ctx, { action: 'appointments.manage', targetType: 'appointment-location', targetId: row!.id, summary: `Added the location ${name}` })
    return { id: row!.id, name: row!.name }
  })
}

/**
 * Removes a location. Permission `appointments.manage`. NOT_FOUND. Its appointments stay, without a location, and
 * their reminders still waiting are written again without it; the staff and managers given their role for it see
 * nothing of it any more.
 */
export async function deleteLocation(ctx: ServiceContext, id: string): Promise<void> {
  assertCan(ctx.actor, 'appointments.manage')
  const key = normalizeUuid(id)
  const affected = await ctx.db.transaction(async (tx) => {
    // Locked first: a booking at it still being stored ends before the list below is read, so it is in it (concurrency
    // pass A2), and one that starts later waits and is refused.
    if (key) await tx.select({ id: appointmentsLocations.id }).from(appointmentsLocations).where(eq(appointmentsLocations.id, key)).for('update')
    // Its upcoming appointments, whose planned reminders name it.
    const appointments = key ? await tx.select({ id: appointmentsBookings.id }).from(appointmentsBookings).where(and(eq(appointmentsBookings.locationId, key), eq(appointmentsBookings.status, 'confirmed'), gte(appointmentsBookings.startsAt, new Date()))) : []
    const [row] = key ? await tx.delete(appointmentsLocations).where(eq(appointmentsLocations.id, key)).returning() : []
    if (!row) throw notFound('Location not found')
    await recordAudit(tx, ctx, { action: 'appointments.manage', targetType: 'appointment-location', targetId: row.id, summary: `Removed the location ${row.name}` })
    return appointments.map(appointment => appointment.id)
  })
  // Their reminders still waiting no longer name it.
  if (affected.length) await replanReminders(ctx, affected)
}

// ─── staff and managers on the site (SHADE decision 0011) ────────────────────────────────────────

/**
 * The locations where the user is staff or a manager, with what they may do there: from their roles, which SHADE
 * read for this request. Nothing for a user without one.
 */
export async function staffLocations(ctx: ServiceContext, user: PluginUser | undefined): Promise<StaffLocation[]> {
  const scopes = new Map<string, Set<string>>()
  for (const role of user?.roles ?? []) {
    if (role.scope) scopes.set(role.scope, new Set([...scopes.get(role.scope) ?? [], ...role.abilities]))
  }
  if (!scopes.size) return []
  const rows = await ctx.db.select().from(appointmentsLocations).where(inArray(appointmentsLocations.id, [...scopes.keys()])).orderBy(asc(appointmentsLocations.name))
  return rows.map(row => ({ id: row.id, name: row.name, manage: scopes.get(row.id)!.has('bookings.manage'), assign: scopes.get(row.id)!.has('staff.assign') }))
}

/**
 * The appointments from the start of today on at the locations where the user may read them (`bookings.read`), with
 * the time zone they are shown in, never the pending ones:
 * `inScope` keeps a staff member of one location from reading another's. Canceled ones too, marked.
 */
export async function staffAppointments(ctx: ServiceContext, user: PluginUser | undefined, now = new Date()): Promise<{ timeZone: string, appointments: Appointment[] }> {
  const where = inScope(appointmentsBookings.locationId, user, 'bookings.read')
  const calendar = await calendarOf(ctx)
  const rows = await ctx.db.select(bookingColumns).from(appointmentsBookings)
    .where(and(where, ne(appointmentsBookings.status, 'pending'), gte(appointmentsBookings.startsAt, startOfToday(calendar, now))))
    .orderBy(asc(appointmentsBookings.startsAt)).limit(500)
  return { timeZone: calendar.timeZone, appointments: await appointmentsOf(ctx.db, rows) }
}

/**
 * A staff member cancels an appointment at a location where they may (`bookings.manage`); another location's is not
 * found, as an unknown one. CONFLICT once it has started. The visitor who booked is emailed. Audited, naming the staff member's account.
 */
export async function staffCancel(ctx: ServiceContext, user: PluginUser | undefined, id: string, now = new Date()): Promise<Appointment> {
  const where = inScope(appointmentsBookings.locationId, user, 'bookings.manage')
  const key = normalizeUuid(id)
  const [current] = key ? await ctx.db.select(bookingColumns).from(appointmentsBookings).where(and(where, eq(appointmentsBookings.id, key), ne(appointmentsBookings.status, 'pending'))) : []
  if (!current) throw notFound('Appointment not found')
  return cancelRow(ctx, current, { action: 'appointments.staff-cancel', summary: 'A staff member canceled an appointment', meta: { user: user?.id } }, now)
}

/**
 * A manager gives or takes the staff role of one of their locations (`staff.assign`), by the person's account address.
 * SHADE checks that they may: only staff, only in a location where they are a manager, never themselves.
 */
export async function changeStaff(ctx: ServiceContext, user: PluginUser | undefined, input: unknown): Promise<{ changed: boolean }> {
  const change = parseInput(StaffMemberInput, input)
  return assignUserRole(ctx, user, { user: { email: change.email }, role: 'staff', scope: change.locationId, ...(change.take ? { take: true } : {}) })
}

// ─── a visitor's own appointments, signed in on the site (SHADE decision 0011) ────────────────────────────────────

/**
 * The appointments booked with the user's address or by a contact linked to their account (SHADE decision 0053 point 6):
 * an account's address is verified, as a booking's is by its confirm link, so they are the user's whether booked signed
 * in or as a guest. Without a user it throws UNAUTHORIZED instead of matching every row.
 */
function bookedBy(user: PluginUser | undefined) {
  if (!user?.email) throw unauthorized('Sign in first')
  return ownedByContact(appointmentsBookings.contactId, user)
}

/**
 * The user's own appointments from the start of today on, earliest first, never the pending ones (their time is not
 * held until the email's link confirms them). Canceled ones too, marked.
 */
export async function myAppointments(ctx: ServiceContext, user: PluginUser | undefined, now = new Date()): Promise<Appointment[]> {
  const where = bookedBy(user)
  const calendar = await calendarOf(ctx)
  const rows = await ctx.db.select(bookingColumns).from(appointmentsBookings)
    .where(and(where, ne(appointmentsBookings.status, 'pending'), gte(appointmentsBookings.startsAt, startOfToday(calendar, now))))
    .orderBy(asc(appointmentsBookings.startsAt)).limit(500)
  return appointmentsOf(ctx.db, rows)
}

/**
 * The user cancels one of their own appointments, as with the email's cancel link: someone else's is not found, as an
 * unknown one; CONFLICT once it has started. The user and the business are emailed. Audited, naming the user's account.
 */
export async function myCancel(ctx: ServiceContext, user: PluginUser | undefined, id: string, now = new Date()): Promise<Appointment> {
  const where = bookedBy(user)
  const key = normalizeUuid(id)
  const [current] = key ? await ctx.db.select(bookingColumns).from(appointmentsBookings).where(and(where, eq(appointmentsBookings.id, key), ne(appointmentsBookings.status, 'pending'))) : []
  if (!current) throw notFound('Appointment not found')
  return cancelRow(ctx, current, { action: 'appointments.cancel-own', summary: 'A visitor canceled their appointment', meta: { user: user?.id } }, now, true)
}

/** The opening hours as the Opening hours screen shows them: with the site's time zone they are in, and when they were last saved. */
export type OpeningHours = CalendarSettings & { timeZone: string, updatedAt: string }

/** The opening hours, the site's time zone they are in and when they were last saved. Permission `appointments.read`. */
export async function getOpeningHours(ctx: ServiceContext): Promise<OpeningHours> {
  assertCan(ctx.actor, 'appointments.read')
  const calendar = await calendarOf(ctx)
  return { ...calendar.settings, timeZone: calendar.timeZone, updatedAt: calendar.updatedAt }
}

/**
 * Changes the opening hours. Permission `appointments.manage`. Existing appointments stay. The screen sends the
 * `updatedAt` it loaded as `baseUpdatedAt`: hours someone else saved since are not overwritten (core's CONFLICT).
 */
export async function updateOpeningHours(ctx: ServiceContext, input: unknown): Promise<OpeningHours> {
  assertCan(ctx.actor, 'appointments.manage')
  const calendar = await updateCalendar(ctx, (await calendarOf(ctx)).id, input as never)
  return { ...calendar.settings, timeZone: calendar.timeZone, updatedAt: calendar.updatedAt }
}

/** Confirmed appointments from now until the end of tomorrow (in the site's time zone). */
function soonWhere(calendar: Calendar, now: Date) {
  const today = localParts(now, calendar.timeZone).date
  return and(
    eq(appointmentsBookings.status, 'confirmed'),
    gte(appointmentsBookings.startsAt, now),
    lt(appointmentsBookings.startsAt, zonedInstant(addDays(today, 2), '00:00', calendar.timeZone))
  )
}

/**
 * Confirmed appointments today and tomorrow (in the site's time zone): the sidebar badge (decision 1 of section 5).
 * Permission `appointments.read`.
 */
export async function soonCount(ctx: ServiceContext, now = new Date()): Promise<{ count: number }> {
  assertCan(ctx.actor, 'appointments.read')
  const rows = await ctx.db.select({ id: appointmentsBookings.id }).from(appointmentsBookings).where(soonWhere(await calendarOf(ctx), now))
  return { count: rows.length }
}

/** One of the appointments coming up, as the dashboard lists it: when, who and where, nothing more. */
export interface SoonAppointment { id: string, start: string, name: string, location: string | null }

/**
 * The dashboard's Coming up (dashboard polish, 2026-11-14): the same appointments as `soonCount`, and the first `limit`
 * of them, earliest first, with the site's time zone to show their times in. Permission `appointments.read`.
 */
export async function soonAppointments(ctx: ServiceContext, limit = 5, now = new Date()): Promise<{ count: number, timeZone: string, items: SoonAppointment[] }> {
  assertCan(ctx.actor, 'appointments.read')
  const calendar = await calendarOf(ctx)
  const rows = await ctx.db.select(bookingColumns).from(appointmentsBookings).where(soonWhere(calendar, now)).orderBy(asc(appointmentsBookings.startsAt))
  const items = (await appointmentsOf(ctx.db, rows.slice(0, limit))).map(item => ({ id: item.id, start: item.start, name: item.name, location: item.location?.name ?? null }))
  return { count: rows.length, timeZone: calendar.timeZone, items }
}

/** Confirmed appointments starting within the next `hours` (switching the plugin off checks these). */
export async function upcomingCount(ctx: ServiceContext, hours: number, now = new Date()): Promise<number> {
  const rows = await ctx.db.select({ id: appointmentsBookings.id }).from(appointmentsBookings).where(and(
    eq(appointmentsBookings.status, 'confirmed'),
    gte(appointmentsBookings.startsAt, now),
    lt(appointmentsBookings.startsAt, new Date(now.getTime() + hours * 3600_000))
  ))
  return rows.length
}
