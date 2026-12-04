import { messages, type LinkChoice, type LinkView, type Messages, type ModuleLinks, type ServiceContext } from '@shadestack/module-sdk/server'
import { formatDateRange } from '@shadestack/module-sdk/shared'
import type { Appointment } from '../shared/schema.ts'
import { acceptOwnOffer, cancelOwnAppointment, confirmOwnAppointment, PURPOSES, rescheduleOwnAppointment, type AcceptOutcome, type CancelOutcome, type ConfirmOutcome, type OpenedLink, type RescheduleOutcome } from './service.ts'

/*
 * What a visitor's links show and do (the confirm link in the email sent on booking, the cancel and reschedule links in
 * the confirmation and the reminder): the purposes of the manifest part `links` (decision 0002 point 21.8). SHADE checks
 * the token and shows the answer, on its own link page or the frontend's; this module gives the words as data. While a
 * link works, the page asks first and its one button posts back, so a mail scanner opening it changes nothing. In the
 * language booked in; nothing the visitor typed is shown.
 */

interface Shown { appointment?: Appointment, timeZone?: string, locale?: string }

/** The texts in the language booked in (the site's default when the link says none), and when the appointment is. */
async function wordsOf(ctx: ServiceContext, shown: Shown): Promise<{ m: Messages, when: string }> {
  const m = await messages(ctx, shown.locale)
  return { m, when: shown.appointment && shown.timeZone ? formatDateRange(shown.appointment.start, shown.appointment.end, m.language, { timeZone: shown.timeZone }) : '' }
}
const closed = (m: Messages, title: string, text: string): LinkView => ({ status: 'closed', language: m.language, title, text: [text] })
const invalid = (m: Messages, text: string): LinkView => ({ status: 'invalid', language: m.language, title: m.t('links.invalidTitle'), text: [text] })

/** The confirm link's view. */
export async function confirmView(ctx: ServiceContext, result: Shown & { outcome: ConfirmOutcome }): Promise<LinkView> {
  const { m, when } = await wordsOf(ctx, result)
  const title = m.t('links.confirm.title')
  if (result.outcome === 'pending') return { status: 'open', language: m.language, title, text: [m.t('links.confirm.ask', { when })], action: { button: m.t('links.confirm.button') } }
  if (result.outcome === 'invalid') return invalid(m, m.t('links.confirm.invalid'))
  return closed(m, title, m.t(`links.confirm.${result.outcome}`, { when }))
}

/** The cancel link's view. */
export async function cancelView(ctx: ServiceContext, result: Shown & { outcome: CancelOutcome }): Promise<LinkView> {
  const { m, when } = await wordsOf(ctx, result)
  const title = m.t('links.cancel.title')
  if (result.outcome === 'confirmed') return { status: 'open', language: m.language, title, text: [m.t('links.cancel.ask', { when })], action: { button: m.t('links.cancel.button') } }
  if (result.outcome === 'invalid') return invalid(m, m.t('links.invalid'))
  return closed(m, title, m.t(`links.cancel.${result.outcome}`, { when }))
}

/** The reschedule link's view: the free times to choose from while it works. */
export async function rescheduleView(ctx: ServiceContext, result: Shown & { outcome: RescheduleOutcome, times?: { start: string, end: string }[] }): Promise<LinkView> {
  const { m, when } = await wordsOf(ctx, result)
  const title = m.t('links.reschedule.title')
  if (result.outcome === 'pending' && result.times?.length && result.timeZone) {
    const timeZone = result.timeZone
    const options: LinkChoice[] = result.times.map(time => ({ value: time.start, label: formatDateRange(time.start, time.end, m.language, { timeZone }) }))
    return { status: 'open', language: m.language, title, text: [m.t('links.reschedule.ask', { when })], action: { button: m.t('links.reschedule.button'), choose: { legend: m.t('links.reschedule.legend'), options } } }
  }
  if (result.outcome === 'invalid') return invalid(m, m.t('links.invalid'))
  // `gone`: the time was just taken; the link still works, so the person opens it again and chooses another.
  return closed(m, title, m.t(result.outcome === 'pending' ? 'links.reschedule.full' : `links.reschedule.${result.outcome}`, { when }))
}

/** The waitlist's accept link's view. */
export async function acceptView(ctx: ServiceContext, result: Shown & { outcome: AcceptOutcome }): Promise<LinkView> {
  const { m, when } = await wordsOf(ctx, result)
  const title = m.t('links.accept.title')
  if (result.outcome === 'pending') return { status: 'open', language: m.language, title, text: [m.t('links.accept.ask', { when })], action: { button: m.t('links.accept.button') } }
  if (result.outcome === 'invalid') return invalid(m, m.t('links.invalid'))
  return closed(m, title, m.t(`links.accept.${result.outcome}`, { when }))
}

/** The module's link purposes, for its manifest part `links`. */
export const LINK_PURPOSES: NonNullable<ModuleLinks['purposes']> = {
  [PURPOSES.confirm]: {
    view: async (ctx: ServiceContext, link: OpenedLink) => confirmView(ctx, await confirmOwnAppointment(ctx, link, { look: true })),
    redeem: async (ctx, link) => confirmView(ctx, await confirmOwnAppointment(ctx, link))
  },
  [PURPOSES.cancel]: {
    view: async (ctx, link) => cancelView(ctx, await cancelOwnAppointment(ctx, link, { look: true })),
    redeem: async (ctx, link) => cancelView(ctx, await cancelOwnAppointment(ctx, link))
  },
  [PURPOSES.accept]: {
    view: async (ctx, link) => acceptView(ctx, await acceptOwnOffer(ctx, link, { look: true })),
    redeem: async (ctx, link) => acceptView(ctx, await acceptOwnOffer(ctx, link))
  },
  [PURPOSES.reschedule]: {
    view: async (ctx, link) => rescheduleView(ctx, await rescheduleOwnAppointment(ctx, link, { look: true })),
    redeem: async (ctx, link) => rescheduleView(ctx, await rescheduleOwnAppointment(ctx, { ...link, ...(link.choice ? { start: link.choice } : {}) }))
  }
}
