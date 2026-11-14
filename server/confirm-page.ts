import type { Appointment } from '../shared/schema.ts'
import { escape, linkPage } from './cancel-page.ts'
import { whenText } from './notify.ts'
import type { ConfirmOutcome } from './service.ts'

/**
 * The page the confirm link in the email sent on booking opens (security review S5), as the cancel link's page: what
 * the appointment is and a button to confirm it, then the outcome. Plain HTML without scripts or styles of its own, in
 * the language the visitor booked in; nothing the visitor typed is shown.
 */
const WORDS = {
  nl: {
    title: 'Afspraak bevestigen',
    ask: (when: string) => `Wil je je afspraak van ${when} bevestigen?`,
    button: 'Afspraak bevestigen',
    done: (when: string) => `Je afspraak van ${when} staat vast. Je krijgt een bevestiging per e-mail, met een link om te annuleren.`,
    confirmed: 'Deze afspraak is al bevestigd.',
    canceled: 'Deze afspraak is geannuleerd.',
    gone: 'Deze tijd is niet meer vrij. Maak een nieuwe afspraak.',
    expired: 'Deze link is verlopen: een afspraak moet binnen een uur worden bevestigd. Maak een nieuwe afspraak.',
    invalid: 'Deze link werkt niet. Gebruik de link uit de e-mail die je kreeg, of maak een nieuwe afspraak.'
  },
  en: {
    title: 'Confirm appointment',
    ask: (when: string) => `Do you want to confirm your appointment of ${when}?`,
    button: 'Confirm appointment',
    done: (when: string) => `Your appointment of ${when} is booked. You will get a confirmation by email, with a link to cancel.`,
    confirmed: 'This appointment is confirmed already.',
    canceled: 'This appointment is canceled.',
    gone: 'This time is no longer free. Please book again.',
    expired: 'This link has run out: an appointment is confirmed within an hour. Please book again.',
    invalid: 'This link does not work. Use the link in the email you got, or book again.'
  }
}

export function confirmPage(result: { outcome: ConfirmOutcome, appointment?: Appointment, timeZone?: string, locale?: string }, action: string): Response {
  const language = result.locale?.startsWith('nl') || !result.locale ? 'nl' : 'en'
  const words = WORDS[language]
  const when = result.appointment && result.timeZone ? whenText(result.appointment, result.timeZone, language) : ''
  const body = result.outcome === 'pending'
    ? `<p>${escape(words.ask(when))}</p><form method="post" action="${escape(action)}"><button type="submit">${escape(words.button)}</button></form>`
    : `<p>${escape(result.outcome === 'done' ? words.done(when) : words[result.outcome])}</p>`
  return linkPage(language, words.title, body, result.outcome === 'invalid' ? 404 : 200)
}
