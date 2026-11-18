import { attachmentContent, composePluginEmail, sendEmail, sendEmailInLanguages, type EmailAttachment, type NotificationMessage, type ServiceContext } from '@shadestack/plugin-sdk/server'
import type { Appointment } from '../shared/schema.ts'
import { appointmentCalendar } from './ics.ts'

/** Header-safe: no line breaks in values that end up in headers. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim()

/**
 * Logs an email that could not be sent: the appointment and the kind of error only. The error's own text is left out:
 * SMTP and Brevo name the recipient there, and a log is kept where erasing a person does not reach.
 */
export function logEmailFailure(ctx: Pick<ServiceContext, 'log'>, what: 'confirm request' | 'confirmation' | 'cancellation', appointmentId: string, error: unknown): void {
  const kind = error instanceof Error
    ? [error.name, (error as { code?: unknown }).code].filter(part => typeof part === 'string' && part).join(' ')
    : 'unknown'
  ctx.log.error(`${what} email for appointment ${appointmentId} failed: ${kind}`)
}

/** `maandag 19 oktober 2026, 09:00–10:00` in the calendar's time zone and the visitor's language. */
export function whenText(appointment: Pick<Appointment, 'start' | 'end'>, timeZone: string, language: string): string {
  // European English: day before month.
  const locale = language === 'en' ? 'en-GB' : language
  const date = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(appointment.start))
  const time = (iso: string) => new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
  return `${date}, ${time(appointment.start)}–${time(appointment.end)}`
}

const WORDS = {
  nl: {
    pendingSubject: (site: string) => `Bevestig je afspraak bij ${site}`,
    pending: (when: string, site: string, confirmUrl: string) => [`Bevestig je afspraak bij ${site}:`, '', when, '', 'Bevestig hier:', confirmUrl, '', 'De tijd is pas voor je vastgelegd als je bevestigt. De link werkt een uur.', '', 'Heb je geen afspraak gemaakt? Dan kun je deze e-mail negeren.'],
    canceledByVisitor: (name: string, when: string) => `${name} heeft de afspraak van ${when} geannuleerd. De tijd is weer vrij.`,
    cancelSubject: (site: string) => `Je afspraak bij ${site} is geannuleerd`,
    eventSummary: (site: string) => `Afspraak bij ${site}`,
    calendarFile: 'afspraak.ics',
    reminderSubject: (site: string) => `Herinnering: je afspraak bij ${site}`,
    reminder: (name: string, when: string, site: string, location: string | undefined, change: string) => [`Beste ${name},`, '', `Een herinnering aan je afspraak bij ${site}:`, '', when, ...(location ? [`Locatie: ${location}`] : []), '', change],
    moved: (name: string, from: string, to: string) => `${name} heeft de afspraak van ${from} verzet naar ${to}.`,
    cancel: (name: string, when: string, site: string) => [`Beste ${name},`, '', `Je afspraak bij ${site} op ${when} is geannuleerd.`, '', 'Antwoord op deze e-mail als je een nieuwe afspraak wilt maken.']
  },
  en: {
    pendingSubject: (site: string) => `Confirm your appointment at ${site}`,
    pending: (when: string, site: string, confirmUrl: string) => [`Confirm your appointment at ${site}:`, '', when, '', 'Confirm here:', confirmUrl, '', 'The time is held for you only once you confirm. The link works for an hour.', '', 'Did you not book an appointment? Then you can ignore this email.'],
    canceledByVisitor: (name: string, when: string) => `${name} canceled their appointment of ${when}. The time is free again.`,
    cancelSubject: (site: string) => `Your appointment at ${site} is canceled`,
    eventSummary: (site: string) => `Appointment at ${site}`,
    calendarFile: 'appointment.ics',
    reminderSubject: (site: string) => `Reminder: your appointment at ${site}`,
    reminder: (name: string, when: string, site: string, location: string | undefined, change: string) => [`Dear ${name},`, '', `A reminder of your appointment at ${site}:`, '', when, ...(location ? [`Location: ${location}`] : []), '', change],
    moved: (name: string, from: string, to: string) => `${name} moved their appointment of ${from} to ${to}.`,
    cancel: (name: string, when: string, site: string) => [`Dear ${name},`, '', `Your appointment at ${site} on ${when} is canceled.`, '', 'Reply to this email if you would like another appointment.']
  }
}

const wordsFor = (locale: string | null) => (locale?.startsWith('nl') ? WORDS.nl : WORDS.en)

/** The visitor's own links to change the appointment, when there are (SHADE's signed links, decision 0055 point 7.8). */
export interface ChangeLinks { cancelUrl?: string, rescheduleUrl?: string }

/**
 * The paragraph of the confirmation and the reminder about changing the appointment (the `{cancel}` placeholder): the
 * visitor's own links to move or cancel it when there are, and replying always works.
 */
export function changeParagraph(dutch: boolean, links: ChangeLinks): string {
  const lines = dutch
    ? [
        ...(links.rescheduleUrl ? ['Kun je niet? Verzet je afspraak hier:', links.rescheduleUrl, ''] : []),
        ...(links.cancelUrl ? [links.rescheduleUrl ? 'Of annuleer hem hier:' : 'Kun je niet? Annuleer je afspraak hier:', links.cancelUrl, ''] : []),
        links.cancelUrl || links.rescheduleUrl ? 'Of antwoord op deze e-mail, dan maken we een nieuwe afspraak.' : 'Kun je niet? Antwoord op deze e-mail, dan maken we een nieuwe afspraak.'
      ]
    : [
        ...(links.rescheduleUrl ? ['Can\'t make it? Move your appointment here:', links.rescheduleUrl, ''] : []),
        ...(links.cancelUrl ? [links.rescheduleUrl ? 'Or cancel it here:' : 'Can\'t make it? Cancel your appointment here:', links.cancelUrl, ''] : []),
        links.cancelUrl || links.rescheduleUrl ? 'Or reply to this email and we will find another time.' : 'Can\'t make it? Reply to this email and we will find another time.'
      ]
  return lines.join('\n')
}

/**
 * The appointment as an `.ics` attachment (BK5): `PUBLISH` with the confirmation, `CANCEL` with the cancellation, the
 * same UID in both. Where: the business and the location's name, when it has one. The organiser is the business, at
 * the first recipient's address (where replies go).
 */
export function calendarAttachment(
  appointment: Pick<Appointment, 'id' | 'start' | 'end' | 'email' | 'location'> & { locale: string | null },
  context: { siteName: string, recipients: string[], defaultLocale: string },
  method: 'PUBLISH' | 'CANCEL',
  now = new Date()
): EmailAttachment {
  const words = wordsFor(appointment.locale ?? context.defaultLocale)
  const location = appointment.location?.name ? `${context.siteName}, ${appointment.location.name}` : context.siteName
  const text = appointmentCalendar({
    id: appointment.id,
    start: appointment.start,
    end: appointment.end,
    summary: words.eventSummary(context.siteName),
    location,
    organizer: { name: context.siteName, ...(context.recipients[0] ? { email: context.recipients[0] } : {}) },
    attendee: appointment.email
  }, method, now)
  return { filename: words.calendarFile, contentType: 'text/calendar', content: attachmentContent(new TextEncoder().encode(text)) }
}

/**
 * The visitor's reminder (Dimitri, 31 October 2026): when, where (when the business has locations), and the same
 * cancel link as the confirmation, in their language; a reply reaches the business. Sent at its time by SHADE's notify.
 */
export function reminderMessage(
  appointment: Pick<Appointment, 'start' | 'end' | 'name' | 'email'> & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string, defaultLocale: string, location?: string } & ChangeLinks
): NotificationMessage {
  const locale = appointment.locale ?? context.defaultLocale
  const words = wordsFor(locale)
  return {
    to: { email: appointment.email },
    subject: words.reminderSubject(context.siteName),
    text: words.reminder(oneLine(appointment.name), whenText(appointment, context.timeZone, locale), context.siteName, context.location && oneLine(context.location), changeParagraph(locale.startsWith('nl'), context)).join('\n'),
    ...(context.recipients[0] ? { replyTo: context.recipients[0] } : {})
  }
}

/**
 * The email sent on booking (security review S5): when, and the link that confirms it, in the visitor's language. It
 * holds nothing the visitor typed (not their name or note), so a stranger's booking can't put words in someone's inbox.
 */
export async function notifyPending(
  ctx: ServiceContext,
  appointment: Pick<Appointment, 'start' | 'end' | 'email'> & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string, defaultLocale: string, confirmUrl: string }
): Promise<void> {
  const locale = appointment.locale ?? context.defaultLocale
  const words = wordsFor(locale)
  await sendEmail(ctx, {
    to: [appointment.email],
    subject: words.pendingSubject(context.siteName),
    text: words.pending(whenText(appointment, context.timeZone, locale), context.siteName, context.confirmUrl).join('\n'),
    ...(context.recipients[0] ? { replyTo: context.recipients[0] } : {})
  })
}

/**
 * The visitor's confirmation, once they confirmed (reply-to: the first recipient, so a reply reaches the business), and
 * the business's notification (reply-to: the visitor). Plain text, through the email service; the visitor's comes with
 * the appointment as an `.ics` file for their calendar (BK5).
 */
export async function notifyBooked(
  ctx: ServiceContext,
  appointment: Appointment & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string, defaultLocale: string } & ChangeLinks
): Promise<void> {
  await sendConfirmation(ctx, appointment, context)
  // The business's notification, in each recipient's own language (decision 0018).
  await sendEmailInLanguages(ctx, context.recipients, (language) => {
    const dutch = language === 'nl'
    const businessWhen = whenText(appointment, context.timeZone, language)
    return {
      subject: `${dutch ? 'Nieuwe afspraak' : 'New appointment'}: ${appointment.name}, ${businessWhen}`,
      text: [
        `${oneLine(appointment.name)} <${oneLine(appointment.email)}> ${dutch ? 'heeft een afspraak gemaakt:' : 'booked an appointment:'}`,
        '',
        businessWhen,
        ...(appointment.phone ? [`${dutch ? 'Telefoon' : 'Phone'}: ${oneLine(appointment.phone)}`] : []),
        ...(appointment.note ? ['', appointment.note] : []),
        '',
        '—',
        dutch
          ? 'De afspraak staat op de pagina Afspraken in je SHADE-beheer. Beantwoord deze e-mail om te reageren.'
          : 'It is in the Appointments page of your SHADE admin. Reply to this email to answer them.'
      ].join('\n'),
      replyTo: appointment.email
    }
  })
}

/**
 * The visitor's confirmation of their appointment as it is now, with the links to change it; the wording is the
 * admin's to edit (the Messages screen, `appointments.booking-confirmation`), and the `.ics` is always attached: after a
 * move, the same event at its new time, which the visitor's calendar updates.
 */
async function sendConfirmation(
  ctx: ServiceContext,
  appointment: Appointment & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string, defaultLocale: string } & ChangeLinks
): Promise<void> {
  const locale = appointment.locale ?? context.defaultLocale
  const { subject, text } = await composePluginEmail(ctx, 'booking-confirmation', locale, {
    name: oneLine(appointment.name),
    siteName: context.siteName,
    when: whenText(appointment, context.timeZone, locale),
    cancel: changeParagraph(locale.startsWith('nl'), context)
  })
  await sendEmail(ctx, {
    to: [appointment.email],
    subject,
    text,
    ...(context.recipients[0] ? { replyTo: context.recipients[0] } : {}),
    attachments: [calendarAttachment(appointment, context, 'PUBLISH')]
  })
}

/**
 * A visitor moved their appointment with their reschedule link: they get the confirmation of the new time (with new
 * links), and the business hears what moved where, in each recipient's language.
 */
export async function notifyRescheduled(
  ctx: ServiceContext,
  appointment: Appointment & { locale: string | null },
  before: Pick<Appointment, 'start' | 'end'>,
  context: { siteName: string, recipients: string[], timeZone: string, defaultLocale: string } & ChangeLinks
): Promise<void> {
  await sendConfirmation(ctx, appointment, context)
  await sendEmailInLanguages(ctx, context.recipients, (language) => {
    const line = wordsFor(language).moved(oneLine(appointment.name), whenText(before, context.timeZone, language), whenText(appointment, context.timeZone, language))
    return { subject: line, text: line, replyTo: appointment.email }
  })
}

/** Tells the visitor their appointment was canceled, with the `.ics` that takes it out of their calendar. */
export async function notifyCanceled(
  ctx: ServiceContext,
  appointment: Appointment & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string, defaultLocale: string }
): Promise<void> {
  const locale = appointment.locale ?? context.defaultLocale
  const words = wordsFor(locale)
  await sendEmail(ctx, {
    to: [appointment.email],
    subject: words.cancelSubject(context.siteName),
    text: words.cancel(oneLine(appointment.name), whenText(appointment, context.timeZone, locale), context.siteName).join('\n'),
    ...(context.recipients[0] ? { replyTo: context.recipients[0] } : {}),
    // The same event, called off: the visitor's calendar removes it.
    attachments: [calendarAttachment(appointment, context, 'CANCEL')]
  })
}

/** Tells the business a visitor canceled their own appointment (with the link from their confirmation email). */
export async function notifyCanceledByVisitor(
  ctx: ServiceContext,
  appointment: Appointment,
  context: { recipients: string[], timeZone: string }
): Promise<void> {
  await sendEmailInLanguages(ctx, context.recipients, (language) => {
    const line = wordsFor(language).canceledByVisitor(oneLine(appointment.name), whenText(appointment, context.timeZone, language))
    return { subject: line, text: line, replyTo: appointment.email }
  })
}
