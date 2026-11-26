import { attachmentContent, composePluginEmail, languageGroups, messages, sendEmail, type EmailAttachment, type Messages, type NotificationMessage, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { formatDateRange, formatMoney } from '@shadestack/plugin-sdk/shared'
import type { Appointment } from '../shared/schema.ts'
import { appointmentCalendar } from './ics.ts'

/** Header-safe: no line breaks in values that end up in headers. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim()

/**
 * Logs an email that could not be sent: the appointment and the kind of error only. The error's own text is left out:
 * SMTP and Brevo name the recipient there, and a log is kept where erasing a person does not reach.
 */
export function logEmailFailure(ctx: Pick<ServiceContext, 'log'>, what: 'confirm request' | 'confirmation' | 'cancellation' | 'offer', appointmentId: string, error: unknown): void {
  const kind = error instanceof Error
    ? [error.name, (error as { code?: unknown }).code].filter(part => typeof part === 'string' && part).join(' ')
    : 'unknown'
  ctx.log.error(`${what} email for appointment ${appointmentId} failed: ${kind}`)
}

/** `maandag 19 oktober 2026, 09:00–10:00` in the calendar's time zone and the visitor's language. */
const whenOf = (appointment: Pick<Appointment, 'start' | 'end'>, timeZone: string, language: string) => formatDateRange(appointment.start, appointment.end, language, { timeZone })

/**
 * What was booked, for an email's own line (batch BK1): `Service: Grote beurt, € 109,00` in `m`'s language, the price
 * left out when none was shown; null without a service.
 */
export function serviceLine(m: Messages, appointment: Pick<Appointment, 'service' | 'price'>): string | null {
  if (!appointment.service?.name) return null
  const service = oneLine(appointment.service.name)
  return appointment.price ? m.t('notify.servicePrice', { service, price: formatMoney(appointment.price, m.language) }) : m.t('notify.service', { service })
}

/** One email per language among the recipients (as `sendEmailInLanguages`), each composed with that language's texts. */
async function sendInLanguages(ctx: ServiceContext, recipients: readonly string[], compose: (m: Messages) => Omit<Parameters<typeof sendEmail>[1], 'to'>): Promise<void> {
  for (const { language, to } of await languageGroups(ctx.db, recipients)) await sendEmail(ctx, { ...compose(await messages(ctx, language)), to })
}

/** The visitor's own links to change the appointment, when there are (SHADE's signed links, decision 0002 point 21.8). */
export interface ChangeLinks { cancelUrl?: string, rescheduleUrl?: string }

/**
 * The paragraph of the confirmation and the reminder about changing the appointment (the `{cancel}` placeholder): the
 * visitor's own links to move or cancel it when there are, and replying always works.
 */
export function changeParagraph(m: Messages, links: ChangeLinks): string {
  const lines = [
    ...(links.rescheduleUrl ? [m.t('notify.change.reschedule'), links.rescheduleUrl, ''] : []),
    ...(links.cancelUrl ? [m.t(links.rescheduleUrl ? 'notify.change.cancelAfterReschedule' : 'notify.change.cancel'), links.cancelUrl, ''] : []),
    m.t(links.cancelUrl || links.rescheduleUrl ? 'notify.change.replyAfterLinks' : 'notify.change.reply')
  ]
  return lines.join('\n')
}

/**
 * The appointment as an `.ics` attachment (BK5): `PUBLISH` with the confirmation, `CANCEL` with the cancellation, the
 * same UID in both. Where: the business and the location's name, when it has one. The organiser is the business, at
 * the first recipient's address (where replies go). The event's title and the file's name are in `m`'s language.
 */
export function calendarAttachment(
  m: Messages,
  appointment: Pick<Appointment, 'id' | 'start' | 'end' | 'email' | 'location' | 'service'>,
  context: { siteName: string, recipients: string[] },
  method: 'PUBLISH' | 'CANCEL',
  now = new Date()
): EmailAttachment {
  const location = appointment.location?.name ? `${context.siteName}, ${appointment.location.name}` : context.siteName
  const text = appointmentCalendar({
    id: appointment.id,
    start: appointment.start,
    end: appointment.end,
    summary: appointment.service?.name ? m.t('notify.eventSummaryService', { service: oneLine(appointment.service.name), site: context.siteName }) : m.t('notify.eventSummary', { site: context.siteName }),
    location,
    organizer: { name: context.siteName, ...(context.recipients[0] ? { email: context.recipients[0] } : {}) },
    attendee: appointment.email
  }, method, now)
  return { filename: m.t('notify.calendarFile'), contentType: 'text/calendar', content: attachmentContent(new TextEncoder().encode(text)) }
}

/**
 * The visitor's reminder (Dimitri, 31 October 2026): when, where (when the business has locations), and the same
 * cancel link as the confirmation, in their language; a reply reaches the business. Sent at its time by SHADE's notify.
 */
export async function reminderMessage(
  ctx: ServiceContext,
  appointment: Pick<Appointment, 'start' | 'end' | 'name' | 'email' | 'service' | 'price'> & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string, location?: string } & ChangeLinks
): Promise<NotificationMessage> {
  const m = await messages(ctx, appointment.locale)
  const location = context.location && oneLine(context.location)
  const service = serviceLine(m, appointment)
  return {
    to: { email: appointment.email },
    subject: m.t('notify.reminderSubject', { site: context.siteName }),
    text: [
      m.t('notify.reminder', { name: oneLine(appointment.name), site: context.siteName }),
      '',
      whenOf(appointment, context.timeZone, m.language),
      ...(service ? [service] : []),
      ...(location ? [m.t('notify.reminderLocation', { location })] : []),
      '',
      changeParagraph(m, context)
    ].join('\n'),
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
  context: { siteName: string, recipients: string[], timeZone: string, confirmUrl: string }
): Promise<void> {
  const m = await messages(ctx, appointment.locale)
  await sendEmail(ctx, {
    to: [appointment.email],
    subject: m.t('notify.pendingSubject', { site: context.siteName }),
    text: m.t('notify.pending', { site: context.siteName, when: whenOf(appointment, context.timeZone, m.language), confirmUrl: context.confirmUrl }),
    ...(context.recipients[0] ? { replyTo: context.recipients[0] } : {})
  })
}

/**
 * The waitlist's offer: the time the visitor waited for is free, held for them for `minutes`, with the link to accept
 * it. Like the confirm request, it holds no text the visitor typed.
 */
export async function notifyOffered(
  ctx: ServiceContext,
  appointment: Pick<Appointment, 'start' | 'end' | 'email'> & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string, acceptUrl: string, minutes: number }
): Promise<void> {
  const m = await messages(ctx, appointment.locale)
  await sendEmail(ctx, {
    to: [appointment.email],
    subject: m.t('notify.offerSubject', { site: context.siteName }),
    text: m.t('notify.offer', { site: context.siteName, when: whenOf(appointment, context.timeZone, m.language), acceptUrl: context.acceptUrl, minutes: context.minutes }),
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
  context: { siteName: string, recipients: string[], timeZone: string } & ChangeLinks
): Promise<void> {
  await sendConfirmation(ctx, appointment, context)
  // The business's notification, in each recipient's own language (decision 0017).
  await sendInLanguages(ctx, context.recipients, (m) => {
    const businessWhen = whenOf(appointment, context.timeZone, m.language)
    const service = serviceLine(m, appointment)
    return {
      subject: m.t('notify.business.subject', { name: appointment.name, when: businessWhen }),
      text: [
        m.t('notify.business.booked', { name: oneLine(appointment.name), email: oneLine(appointment.email) }),
        '',
        businessWhen,
        ...(service ? [service] : []),
        ...(appointment.phone ? [m.t('notify.business.phone', { phone: oneLine(appointment.phone) })] : []),
        ...(appointment.note ? ['', appointment.note] : []),
        '',
        '—',
        m.t('notify.business.footer')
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
  context: { siteName: string, recipients: string[], timeZone: string } & ChangeLinks
): Promise<void> {
  const m = await messages(ctx, appointment.locale)
  const service = serviceLine(m, appointment)
  const { subject, text } = await composePluginEmail(ctx, 'booking-confirmation', m.language, {
    name: oneLine(appointment.name),
    siteName: context.siteName,
    // The time, and what was booked on its own line below it (batch BK1).
    when: [whenOf(appointment, context.timeZone, m.language), ...(service ? [service] : [])].join('\n'),
    cancel: changeParagraph(m, context)
  })
  await sendEmail(ctx, {
    to: [appointment.email],
    subject,
    text,
    ...(context.recipients[0] ? { replyTo: context.recipients[0] } : {}),
    attachments: [calendarAttachment(m, appointment, context, 'PUBLISH')]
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
  context: { siteName: string, recipients: string[], timeZone: string } & ChangeLinks
): Promise<void> {
  await sendConfirmation(ctx, appointment, context)
  await sendInLanguages(ctx, context.recipients, (m) => {
    const line = m.t('notify.moved', { name: oneLine(appointment.name), from: whenOf(before, context.timeZone, m.language), to: whenOf(appointment, context.timeZone, m.language) })
    return { subject: line, text: line, replyTo: appointment.email }
  })
}

/** Tells the visitor their appointment was canceled, with the `.ics` that takes it out of their calendar. */
export async function notifyCanceled(
  ctx: ServiceContext,
  appointment: Appointment & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string }
): Promise<void> {
  const m = await messages(ctx, appointment.locale)
  await sendEmail(ctx, {
    to: [appointment.email],
    subject: m.t('notify.cancelSubject', { site: context.siteName }),
    text: m.t('notify.cancel', { name: oneLine(appointment.name), site: context.siteName, when: whenOf(appointment, context.timeZone, m.language) }),
    ...(context.recipients[0] ? { replyTo: context.recipients[0] } : {}),
    // The same event, called off: the visitor's calendar removes it.
    attachments: [calendarAttachment(m, appointment, context, 'CANCEL')]
  })
}

/** Tells the business a visitor canceled their own appointment (with the link from their confirmation email). */
export async function notifyCanceledByVisitor(
  ctx: ServiceContext,
  appointment: Appointment,
  context: { recipients: string[], timeZone: string }
): Promise<void> {
  await sendInLanguages(ctx, context.recipients, (m) => {
    const line = m.t('notify.canceledByVisitor', { name: oneLine(appointment.name), when: whenOf(appointment, context.timeZone, m.language) })
    return { subject: line, text: line, replyTo: appointment.email }
  })
}
