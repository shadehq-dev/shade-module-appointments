import { languageGroups, sendEmail, type NotificationMessage, type ServiceContext } from '@shadestack/plugin-sdk/server'
import type { Appointment } from '../shared/schema'

/** Header-safe: no line breaks in values that end up in headers. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim()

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
    confirmSubject: (site: string) => `Je afspraak bij ${site}`,
    confirm: (name: string, when: string, site: string, cancelUrl?: string) => [`Beste ${name},`, '', `Je afspraak bij ${site} staat vast:`, '', when, '', ...(cancelUrl ? ['Kun je niet? Annuleer je afspraak hier:', cancelUrl, '', 'Of antwoord op deze e-mail, dan maken we een nieuwe afspraak.'] : ['Kun je niet? Antwoord op deze e-mail, dan maken we een nieuwe afspraak.'])],
    canceledByVisitor: (name: string, when: string) => `${name} heeft de afspraak van ${when} geannuleerd. De tijd is weer vrij.`,
    cancelSubject: (site: string) => `Je afspraak bij ${site} is geannuleerd`,
    reminderSubject: (site: string) => `Herinnering: je afspraak bij ${site}`,
    reminder: (name: string, when: string, site: string, location?: string, cancelUrl?: string) => [`Beste ${name},`, '', `Een herinnering aan je afspraak bij ${site}:`, '', when, ...(location ? [`Locatie: ${location}`] : []), '', ...(cancelUrl ? ['Kun je niet? Annuleer je afspraak hier:', cancelUrl, '', 'Of antwoord op deze e-mail, dan maken we een nieuwe afspraak.'] : ['Kun je niet? Antwoord op deze e-mail, dan maken we een nieuwe afspraak.'])],
    cancel: (name: string, when: string, site: string) => [`Beste ${name},`, '', `Je afspraak bij ${site} op ${when} is geannuleerd.`, '', 'Antwoord op deze e-mail als je een nieuwe afspraak wilt maken.']
  },
  en: {
    confirmSubject: (site: string) => `Your appointment at ${site}`,
    confirm: (name: string, when: string, site: string, cancelUrl?: string) => [`Dear ${name},`, '', `Your appointment at ${site} is booked:`, '', when, '', ...(cancelUrl ? ['Can\'t make it? Cancel your appointment here:', cancelUrl, '', 'Or reply to this email and we will find another time.'] : ['Can\'t make it? Reply to this email and we will find another time.'])],
    canceledByVisitor: (name: string, when: string) => `${name} canceled their appointment of ${when}. The time is free again.`,
    cancelSubject: (site: string) => `Your appointment at ${site} is canceled`,
    reminderSubject: (site: string) => `Reminder: your appointment at ${site}`,
    reminder: (name: string, when: string, site: string, location?: string, cancelUrl?: string) => [`Dear ${name},`, '', `A reminder of your appointment at ${site}:`, '', when, ...(location ? [`Location: ${location}`] : []), '', ...(cancelUrl ? ['Can\'t make it? Cancel your appointment here:', cancelUrl, '', 'Or reply to this email and we will find another time.'] : ['Can\'t make it? Reply to this email and we will find another time.'])],
    cancel: (name: string, when: string, site: string) => [`Dear ${name},`, '', `Your appointment at ${site} on ${when} is canceled.`, '', 'Reply to this email if you would like another appointment.']
  }
}

const wordsFor = (locale: string | null) => (locale?.startsWith('nl') ? WORDS.nl : WORDS.en)

/**
 * The visitor's reminder (Dimitri, 31 October 2026): when, where (when the business has locations), and the same
 * cancel link as the confirmation, in their language; a reply reaches the business. Sent at its time by SHADE's notify.
 */
export function reminderMessage(
  appointment: Pick<Appointment, 'start' | 'end' | 'name' | 'email'> & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string, defaultLocale: string, cancelUrl?: string, location?: string }
): NotificationMessage {
  const locale = appointment.locale ?? context.defaultLocale
  const words = wordsFor(locale)
  return {
    to: { email: appointment.email },
    subject: oneLine(words.reminderSubject(context.siteName)).slice(0, 200),
    text: words.reminder(oneLine(appointment.name), whenText(appointment, context.timeZone, locale), context.siteName, context.location && oneLine(context.location), context.cancelUrl).join('\n'),
    ...(context.recipients[0] ? { replyTo: context.recipients[0] } : {})
  }
}

/**
 * The visitor's confirmation (reply-to: the first recipient, so a reply reaches the business) and the business's
 * notification (reply-to: the visitor). Plain text, through the email service.
 */
export async function notifyBooked(
  ctx: ServiceContext,
  appointment: Appointment & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string, defaultLocale: string, cancelUrl?: string }
): Promise<void> {
  const locale = appointment.locale ?? context.defaultLocale
  const words = wordsFor(locale)
  const when = whenText(appointment, context.timeZone, locale)
  await sendEmail(ctx, {
    to: [appointment.email],
    subject: oneLine(words.confirmSubject(context.siteName)).slice(0, 200),
    text: words.confirm(oneLine(appointment.name), when, context.siteName, context.cancelUrl).join('\n'),
    ...(context.recipients[0] ? { replyTo: context.recipients[0] } : {})
  }, 'appointments')
  // The business's notification, in each recipient's own language (decision 0018).
  for (const { language, to } of await languageGroups(ctx.db, context.recipients)) {
    const dutch = language === 'nl'
    const businessWhen = whenText(appointment, context.timeZone, language)
    await sendEmail(ctx, {
      to,
      subject: oneLine(`${dutch ? 'Nieuwe afspraak' : 'New appointment'}: ${appointment.name}, ${businessWhen}`).slice(0, 200),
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
      replyTo: oneLine(appointment.email)
    }, 'appointments')
  }
}

/** Tells the visitor their appointment was canceled. */
export async function notifyCanceled(
  ctx: ServiceContext,
  appointment: Appointment & { locale: string | null },
  context: { siteName: string, recipients: string[], timeZone: string, defaultLocale: string }
): Promise<void> {
  const locale = appointment.locale ?? context.defaultLocale
  const words = wordsFor(locale)
  await sendEmail(ctx, {
    to: [appointment.email],
    subject: oneLine(words.cancelSubject(context.siteName)).slice(0, 200),
    text: words.cancel(oneLine(appointment.name), whenText(appointment, context.timeZone, locale), context.siteName).join('\n'),
    ...(context.recipients[0] ? { replyTo: context.recipients[0] } : {})
  }, 'appointments')
}

/** Tells the business a visitor canceled their own appointment (with the link from their confirmation email). */
export async function notifyCanceledByVisitor(
  ctx: ServiceContext,
  appointment: Appointment,
  context: { recipients: string[], timeZone: string }
): Promise<void> {
  for (const { language, to } of await languageGroups(ctx.db, context.recipients)) {
    const words = wordsFor(language)
    const line = words.canceledByVisitor(oneLine(appointment.name), whenText(appointment, context.timeZone, language))
    await sendEmail(ctx, { to, subject: line.slice(0, 200), text: line, replyTo: oneLine(appointment.email) }, 'appointments')
  }
}
