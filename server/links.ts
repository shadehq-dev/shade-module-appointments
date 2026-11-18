import type { LinkChoice, LinkView, PluginLinks, ServiceContext } from '@shadestack/plugin-sdk/server'
import type { Appointment } from '../shared/schema.ts'
import { whenText } from './notify.ts'
import { cancelOwnAppointment, confirmOwnAppointment, PURPOSES, rescheduleOwnAppointment, type CancelOutcome, type ConfirmOutcome, type OpenedLink, type RescheduleOutcome } from './service.ts'

/*
 * What a visitor's links show and do (the confirm link in the email sent on booking, the cancel and reschedule links in
 * the confirmation and the reminder): the purposes of the manifest part `links` (decision 0055 point 7.8). SHADE checks
 * the token and shows the answer, on its own link page or the frontend's; this plugin gives the words as data. While a
 * link works, the page asks first and its one button posts back, so a mail scanner opening it changes nothing. In the
 * language booked in; nothing the visitor typed is shown.
 */

type Language = 'nl' | 'en'

const WORDS = {
  nl: {
    invalidTitle: 'Deze link werkt niet',
    invalid: 'Deze link werkt niet. Gebruik de link uit je laatste e-mail over de afspraak, of antwoord op die e-mail.',
    confirm: {
      title: 'Afspraak bevestigen',
      ask: (when: string) => `Wil je je afspraak van ${when} bevestigen?`,
      button: 'Afspraak bevestigen',
      done: (when: string) => `Je afspraak van ${when} staat vast. Je krijgt een bevestiging per e-mail, met een link om te verzetten of te annuleren.`,
      confirmed: 'Deze afspraak is al bevestigd.',
      canceled: 'Deze afspraak is geannuleerd.',
      gone: 'Deze tijd is niet meer vrij. Maak een nieuwe afspraak.',
      expired: 'Deze link is verlopen: een afspraak moet binnen een uur worden bevestigd. Maak een nieuwe afspraak.',
      invalid: 'Deze link werkt niet. Gebruik de link uit de e-mail die je kreeg, of maak een nieuwe afspraak.'
    },
    cancel: {
      title: 'Afspraak annuleren',
      ask: (when: string) => `Wil je je afspraak van ${when} annuleren?`,
      button: 'Afspraak annuleren',
      done: (when: string) => `Je afspraak van ${when} is geannuleerd. Je krijgt een bevestiging per e-mail.`,
      canceled: 'Deze afspraak is al geannuleerd.',
      past: 'Deze afspraak is al begonnen of voorbij, en kan niet meer worden geannuleerd.'
    },
    reschedule: {
      title: 'Afspraak verzetten',
      ask: (when: string) => `Je afspraak staat nu op ${when}. Kies een nieuwe tijd.`,
      legend: 'Nieuwe tijd',
      button: 'Afspraak verzetten',
      done: (when: string) => `Je afspraak is verzet naar ${when}. Je krijgt een bevestiging per e-mail.`,
      full: 'Er is de komende twee weken geen andere tijd vrij. Antwoord op je bevestigingsmail, dan zoeken we samen een tijd.',
      gone: 'Die tijd is net bezet. Open de link opnieuw en kies een andere tijd.',
      used: 'Deze link is al gebruikt. Gebruik de link uit je laatste e-mail over de afspraak.',
      canceled: 'Deze afspraak is geannuleerd.',
      past: 'Deze afspraak is al begonnen of voorbij, en kan niet meer worden verzet.'
    }
  },
  en: {
    invalidTitle: 'This link does not work',
    invalid: 'This link does not work. Use the link in your latest email about the appointment, or reply to that email.',
    confirm: {
      title: 'Confirm appointment',
      ask: (when: string) => `Do you want to confirm your appointment of ${when}?`,
      button: 'Confirm appointment',
      done: (when: string) => `Your appointment of ${when} is booked. You will get a confirmation by email, with a link to move or cancel it.`,
      confirmed: 'This appointment is confirmed already.',
      canceled: 'This appointment is cancelled.',
      gone: 'This time is no longer free. Please book again.',
      expired: 'This link has run out: an appointment is confirmed within an hour. Please book again.',
      invalid: 'This link does not work. Use the link in the email you got, or book again.'
    },
    cancel: {
      title: 'Cancel appointment',
      ask: (when: string) => `Do you want to cancel your appointment of ${when}?`,
      button: 'Cancel appointment',
      done: (when: string) => `Your appointment of ${when} is cancelled. You will get a confirmation by email.`,
      canceled: 'This appointment is cancelled already.',
      past: 'This appointment has started or is over, and can no longer be cancelled.'
    },
    reschedule: {
      title: 'Move appointment',
      ask: (when: string) => `Your appointment is now on ${when}. Choose a new time.`,
      legend: 'New time',
      button: 'Move appointment',
      done: (when: string) => `Your appointment is moved to ${when}. You will get a confirmation by email.`,
      full: 'No other time is free in the next two weeks. Reply to your confirmation email and we will find a time together.',
      gone: 'That time was just taken. Open the link again and choose another time.',
      used: 'This link has been used already. Use the link in your latest email about the appointment.',
      canceled: 'This appointment is cancelled.',
      past: 'This appointment has started or is over, and can no longer be moved.'
    }
  }
}

interface Shown { appointment?: Appointment, timeZone?: string, locale?: string }

const languageOf = (locale: string | undefined): Language => (locale?.startsWith('nl') || !locale ? 'nl' : 'en')
const whenOf = (shown: Shown, language: Language) => (shown.appointment && shown.timeZone ? whenText(shown.appointment, shown.timeZone, language) : '')
const closed = (language: Language, title: string, text: string): LinkView => ({ status: 'closed', language, title, text: [text] })
const invalid = (language: Language, text: string): LinkView => ({ status: 'invalid', language, title: WORDS[language].invalidTitle, text: [text] })

/** The confirm link's view. */
export function confirmView(result: Shown & { outcome: ConfirmOutcome }): LinkView {
  const language = languageOf(result.locale)
  const words = WORDS[language].confirm
  const when = whenOf(result, language)
  if (result.outcome === 'pending') return { status: 'open', language, title: words.title, text: [words.ask(when)], action: { button: words.button } }
  if (result.outcome === 'invalid') return invalid(language, words.invalid)
  return closed(language, words.title, result.outcome === 'done' ? words.done(when) : words[result.outcome])
}

/** The cancel link's view. */
export function cancelView(result: Shown & { outcome: CancelOutcome }): LinkView {
  const language = languageOf(result.locale)
  const words = WORDS[language].cancel
  const when = whenOf(result, language)
  if (result.outcome === 'confirmed') return { status: 'open', language, title: words.title, text: [words.ask(when)], action: { button: words.button } }
  if (result.outcome === 'invalid') return invalid(language, WORDS[language].invalid)
  return closed(language, words.title, result.outcome === 'done' ? words.done(when) : words[result.outcome])
}

/** The reschedule link's view: the free times to choose from while it works. */
export function rescheduleView(result: Shown & { outcome: RescheduleOutcome, times?: { start: string, end: string }[] }): LinkView {
  const language = languageOf(result.locale)
  const words = WORDS[language].reschedule
  const when = whenOf(result, language)
  if (result.outcome === 'pending' && result.times?.length && result.timeZone) {
    const timeZone = result.timeZone
    const options: LinkChoice[] = result.times.map(time => ({ value: time.start, label: whenText(time, timeZone, language) }))
    return { status: 'open', language, title: words.title, text: [words.ask(when)], action: { button: words.button, choose: { legend: words.legend, options } } }
  }
  if (result.outcome === 'invalid') return invalid(language, WORDS[language].invalid)
  // `gone`: the time was just taken; the link still works, so the person opens it again and chooses another.
  return closed(language, words.title, result.outcome === 'done' ? words.done(when) : result.outcome === 'pending' ? words.full : words[result.outcome])
}

/** The plugin's link purposes, for its manifest part `links`. */
export const LINK_PURPOSES: NonNullable<PluginLinks['purposes']> = {
  [PURPOSES.confirm]: {
    view: async (ctx: ServiceContext, link: OpenedLink) => confirmView(await confirmOwnAppointment(ctx, link, { look: true })),
    redeem: async (ctx, link) => confirmView(await confirmOwnAppointment(ctx, link))
  },
  [PURPOSES.cancel]: {
    view: async (ctx, link) => cancelView(await cancelOwnAppointment(ctx, link, { look: true })),
    redeem: async (ctx, link) => cancelView(await cancelOwnAppointment(ctx, link))
  },
  [PURPOSES.reschedule]: {
    view: async (ctx, link) => rescheduleView(await rescheduleOwnAppointment(ctx, link, { look: true })),
    redeem: async (ctx, link) => rescheduleView(await rescheduleOwnAppointment(ctx, { ...link, ...(link.choice ? { start: link.choice } : {}) }))
  }
}
