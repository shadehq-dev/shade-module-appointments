import type { Appointment } from '../shared/schema'
import { whenText } from './notify'

/**
 * The page a visitor's cancel link opens (on the visitor routes, so it works without the site): what the appointment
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

const escape = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[char]!)

export function cancelPage(result: { outcome: 'invalid' | 'canceled' | 'past' | 'confirmed' | 'done', appointment?: Appointment, timeZone?: string, locale?: string }, action: string): Response {
  const language = result.locale?.startsWith('nl') || !result.locale ? 'nl' : 'en'
  const words = WORDS[language]
  const when = result.appointment && result.timeZone ? whenText(result.appointment, result.timeZone, language) : ''
  const body = result.outcome === 'confirmed'
    ? `<p>${escape(words.ask(when))}</p><form method="post" action="${escape(action)}"><button type="submit">${escape(words.button)}</button></form>`
    : `<p>${escape(result.outcome === 'done' ? words.done(when) : words[result.outcome])}</p>`
  const html = `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escape(words.title)}</title></head><body><main><h1>${escape(words.title)}</h1>${body}</main></body></html>`
  return new Response(html, { status: result.outcome === 'invalid' ? 404 : 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}
