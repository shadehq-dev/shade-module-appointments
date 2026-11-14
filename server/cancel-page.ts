import type { Appointment } from '../shared/schema.ts'
import { whenText } from './notify.ts'

/**
 * The page a visitor's cancel link opens (on the user API, so it works without the site): what the appointment
 * is and a button to cancel it, then the outcome. Plain HTML without scripts or styles of its own (the API's
 * Content-Security-Policy allows none), in the language they booked in.
 */
const WORDS = {
  nl: {
    title: 'Afspraak annuleren',
    ask: (when: string) => `Wil je je afspraak van ${when} annuleren?`,
    button: 'Afspraak annuleren',
    done: (when: string) => `Je afspraak van ${when} is geannuleerd. Je krijgt een bevestiging per e-mail.`,
    canceled: 'Deze afspraak is al geannuleerd.',
    past: 'Deze afspraak is al begonnen of voorbij, en kan niet meer worden geannuleerd.',
    invalid: 'Deze link werkt niet. Gebruik de link uit je bevestigingsmail, of antwoord op die e-mail.'
  },
  en: {
    title: 'Cancel appointment',
    ask: (when: string) => `Do you want to cancel your appointment of ${when}?`,
    button: 'Cancel appointment',
    done: (when: string) => `Your appointment of ${when} is canceled. You will get a confirmation by email.`,
    canceled: 'This appointment is canceled already.',
    past: 'This appointment has started or is over, and can no longer be canceled.',
    invalid: 'This link does not work. Use the link in your confirmation email, or reply to that email.'
  }
}

export const escape = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[char]!)

/** A visitor link's page (the cancel link here, the confirm link in confirm-page.ts): the page around `body`, never cached nor indexed. */
export function linkPage(language: 'nl' | 'en', title: string, body: string, status: number): Response {
  const html = `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)}</title></head><body><main><h1>${escape(title)}</h1>${body}</main></body></html>`
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}

export function cancelPage(result: { outcome: 'invalid' | 'canceled' | 'past' | 'confirmed' | 'done', appointment?: Appointment, timeZone?: string, locale?: string }, action: string): Response {
  const language = result.locale?.startsWith('nl') || !result.locale ? 'nl' : 'en'
  const words = WORDS[language]
  const when = result.appointment && result.timeZone ? whenText(result.appointment, result.timeZone, language) : ''
  const body = result.outcome === 'confirmed'
    ? `<p>${escape(words.ask(when))}</p><form method="post" action="${escape(action)}"><button type="submit">${escape(words.button)}</button></form>`
    : `<p>${escape(result.outcome === 'done' ? words.done(when) : words[result.outcome])}</p>`
  return linkPage(language, words.title, body, result.outcome === 'invalid' ? 404 : 200)
}
