import type { TreeNode } from '@shadestack/plugin-sdk/shared'

/*
 * The starter components this plugin gives the website editor (SHADE decisions 0009 and 0013): Booking and Staff, the
 * old booking and staff blocks rebuilt from elements (Dimitri, 28 and 29 October 2026). The website plugin lists them
 * on its Components screen; an admin adds one to the library, where it is an ordinary component. They are data: the
 * website plugin checks them as any component when added. Their texts are in English and Dutch (`{ en, nl }`), and
 * they style themselves with the theme's variables, so they look right on any theme.
 *
 * - Booking: an interactive part that loads the free times (`GET /slots`, grouped per day, written in the page's
 *   language), offers a location first when the business has locations, and sends its form to `POST /book` with the
 *   honeypot, how long it was open and the consent text the visitor saw; Earlier and Later page through the days.
 * - Staff: for a signed-in visitor with a staff role, their locations' appointments from today (`GET
 *   /staff/appointments`), each one they may cancel with a button (`POST /staff/cancel`); a manager also gives and
 *   takes the staff role by email address (`POST /staff/members`). Anyone else is asked to sign in.
 */

type Words = { en: string, nl: string }
type Expression = Record<string, unknown>
type Value = { kind: 'literal', value: unknown } | { kind: 'binding', expression: Expression }

// ─── formulas, as the tree stores them ─────────────────────────────────────────────────────────────────────────────

const path = (root: string, ...keys: string[]): Expression => ({ type: 'path', root, keys })
const lit = (value: string | number | boolean | null): Expression => ({ type: 'literal', value })
const call = (name: string, ...args: Expression[]): Expression => ({ type: 'call', name, args })
const op = (operator: string, left: Expression, right: Expression): Expression => ({ type: 'binary', operator, left, right })
const not = (operand: Expression): Expression => ({ type: 'unary', operator: '!', operand })
const is = (state: string, status: string) => op('==', path('state', state), lit(status))
/** A value that may be nothing, as on/off: nothing is off. */
const flag = (expression: Expression) => op('??', expression, lit(false))

const literal = (value: unknown): Value => ({ kind: 'literal', value })
const bound = (expression: Expression): Value => ({ kind: 'binding', expression })

// ─── nodes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const el = (id: string, tag: string, children: TreeNode[] = [], attributes?: Record<string, Value>, events?: unknown[]): TreeNode =>
  ({ id, type: 'element', tag, ...(attributes ? { attributes } : {}), ...(events ? { events } : {}), children }) as TreeNode
const words = (id: string, value: Words): TreeNode => ({ id, type: 'text', value: literal(value) }) as TreeNode
const show = (id: string, expression: Expression): TreeNode => ({ id, type: 'text', value: bound(expression) }) as TreeNode
const when = (id: string, condition: Expression, then: TreeNode[]): TreeNode => ({ id, type: 'if', condition: bound(condition), then }) as TreeNode
const each = (id: string, source: Expression, item: string, key: Expression, children: TreeNode[], empty?: TreeNode[]): TreeNode =>
  ({ id, type: 'each', source: bound(source), item, key, children, ...(empty ? { empty } : {}) }) as unknown as TreeNode
const on = (event: string, ...actions: unknown[]) => ({ on: event, actions })
const route = (method: 'GET' | 'POST', path: string, extra: Record<string, unknown> = {}) => ({ action: 'callRoute', plugin: 'appointments', route: path, method, ...extra })

/** A labelled field: its words, then its control. */
const field = (id: string, label: Words, control: TreeNode): TreeNode => el(id, 'label', [el(`${id}-words`, 'span', [words(`${id}-text`, label)]), control])

/** What an output shows for each of a call's outcomes, kept in the text state `state`. */
const outcomes = (id: string, state: string, texts: Record<string, Words | Expression>): TreeNode =>
  el(id, 'output', Object.entries(texts).map(([status, text]) => when(`${id}-${status}`, is(state, status), ['en' in text ? words(`${id}-${status}-text`, text as Words) : show(`${id}-${status}-text`, text as Expression)])))

/** A headline and an intro, each shown when filled in. */
const intro = (prefix: string): TreeNode => el(`${prefix}-head`, 'div', [
  when(`${prefix}-headline-if`, not(call('isEmpty', path('props', 'headline'))), [el(`${prefix}-headline`, 'h2', [show(`${prefix}-headline-text`, path('props', 'headline'))])]),
  when(`${prefix}-intro-if`, not(call('isEmpty', path('props', 'intro'))), [el(`${prefix}-intro`, 'p', [show(`${prefix}-intro-text`, path('props', 'intro'))])])
])

// ─── styles, from the theme's variables ─────────────────────────────────────────────────────────────────────────────

type Declarations = Record<string, unknown>
const v = (name: string) => ({ kind: 'var', name })
const kw = (value: string) => ({ kind: 'keyword', value })
const px = (value: number) => ({ kind: 'length', value, unit: 'px' })
const rem = (value: number) => ({ kind: 'length', value, unit: 'rem' })
const num = (value: number) => ({ kind: 'number', value })
const style = (declarations: Declarations) => ({ rules: [{ declarations }] })
const stack = (gap: string): Declarations => ({ 'display': kw('grid'), 'row-gap': v(gap), 'column-gap': v(gap) })
const row = (gap: string): Declarations => ({ 'display': kw('flex'), 'flex-wrap': kw('wrap'), 'align-items': kw('center'), 'row-gap': v(gap), 'column-gap': v(gap) })
const sides = (prefix: 'padding' | 'margin', block: unknown, inline: unknown = block): Declarations =>
  ({ [`${prefix}-top`]: block, [`${prefix}-bottom`]: block, [`${prefix}-left`]: inline, [`${prefix}-right`]: inline })
const radius = (value: unknown): Declarations =>
  ({ 'border-top-left-radius': value, 'border-top-right-radius': value, 'border-bottom-right-radius': value, 'border-bottom-left-radius': value })
const border = (): Declarations => Object.fromEntries(['top', 'right', 'bottom', 'left'].flatMap(side => [
  [`border-${side}-width`, px(1)], [`border-${side}-style`, kw('solid')], [`border-${side}-color`, v('color-border')]
]))
const control = (): Declarations => ({ ...sides('padding', v('space-2'), v('space-3')), ...border(), ...radius(v('radius')), 'font-size': v('text-base') })
const button = (primary: boolean): Declarations => ({
  ...sides('padding', v('space-2'), v('space-4')),
  ...radius(v('radius')),
  'font-weight': num(600),
  ...(primary ? { 'background-color': v('color-primary'), 'color': v('color-primary-contrast') } : border())
})
const headStyles = (prefix: string) => ({
  [`${prefix}-head`]: style({ ...stack('space-3'), 'max-width': rem(48) }),
  [`${prefix}-headline`]: style({ 'font-family': v('font-heading'), 'font-size': v('text-3xl'), 'line-height': num(1.15), 'text-wrap': kw('balance') }),
  [`${prefix}-intro`]: style({ 'color': v('color-muted'), 'font-size': v('text-lg') })
})
/** A card look: the component on the theme's surface, with padding. */
const cardClass = (id: string) => ({
  id,
  name: id,
  rules: [{ declarations: { ...sides('padding', v('space-6')), ...radius(v('radius')), ...border(), 'background-color': v('color-surface') } }]
})

// ─── Booking ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Loads the free times for the days from `state.offset` on, `props.days` at a time. */
const loadSlots = route('GET', '/slots', { query: { offset: path('state', 'offset'), days: path('props', 'days') }, result: 'slots', status: 'loading' })

const booking = {
  name: 'appointments-booking',
  label: { en: 'Appointment booking', nl: 'Afspraak maken' },
  description: {
    en: 'Visitors pick a free time and book it, with their name and email address. Bookings arrive under Appointments.',
    nl: 'Bezoekers kiezen een vrije tijd en boeken die, met hun naam en e-mailadres. Afspraken komen binnen onder Afspraken.'
  },
  component: {
    tree: {
      version: 2,
      nodes: [{
        id: 'booking-island',
        type: 'island',
        render: 'client',
        state: {
          slots: { type: 'answer', route: { plugin: 'appointments', method: 'GET', route: '/slots' }, initial: literal(null) },
          offset: { type: 'number', initial: literal(0) },
          loading: { type: 'text', initial: literal('') },
          sent: { type: 'text', initial: literal('') }
        },
        children: [el('booking-root', 'div', [
          intro('booking'),
          el('booking-form', 'form', [
            when('booking-location-if', not(call('isEmpty', path('state', 'slots', 'locations'))), [
              field('booking-location', { en: 'Location', nl: 'Vestiging' }, el('booking-location-control', 'select', [
                el('booking-location-none', 'option', [words('booking-location-none-text', { en: 'Choose a location', nl: 'Kies een vestiging' })], { value: literal('') }),
                each('booking-locations', path('state', 'slots', 'locations'), 'location', path('location', 'id'), [
                  el('booking-location-option', 'option', [show('booking-location-option-text', path('location', 'name'))], { value: bound(path('location', 'id')) })
                ])
              ], { name: literal('locationId'), required: literal(true) }))
            ]),
            el('booking-times', 'fieldset', [
              el('booking-times-legend', 'legend', [words('booking-times-text', { en: 'Choose a time', nl: 'Kies een tijd' })]),
              when('booking-loading', is('loading', 'sending'), [el('booking-loading-text', 'p', [words('booking-loading-words', { en: 'Loading free times…', nl: 'Vrije tijden laden…' })])]),
              when('booking-offline', op('||', is('loading', 'failed'), is('loading', 'busy')), [
                el('booking-offline-text', 'p', [words('booking-offline-words', { en: 'The free times could not be loaded. Please try again later.', nl: 'De vrije tijden konden niet worden geladen. Probeer het later opnieuw.' })])
              ]),
              when('booking-days-if', is('loading', 'done'), [
                each('booking-days', path('state', 'slots', 'days'), 'day', path('day', 'id'), [
                  el('booking-day', 'fieldset', [
                    el('booking-day-legend', 'legend', [show('booking-day-text', call('formatDate', path('day', 'date'), lit('full')))]),
                    el('booking-day-times', 'div', [
                      each('booking-day-time', path('day', 'times'), 'time', path('time', 'id'), [
                        el('booking-time', 'label', [
                          el('booking-time-control', 'input', [], { type: literal('radio'), name: literal('start'), value: bound(path('time', 'id')), required: literal(true) }),
                          el('booking-time-words', 'span', [show('booking-time-text', call('formatDate', path('time', 'start'), lit('time')))])
                        ])
                      ])
                    ])
                  ])
                ], [el('booking-none', 'p', [words('booking-none-text', { en: 'There are no free times in these days.', nl: 'Er zijn in deze dagen geen vrije tijden.' })])])
              ]),
              el('booking-paging', 'div', [
                when('booking-earlier-if', flag(path('state', 'slots', 'earlier')), [
                  el('booking-earlier', 'button', [words('booking-earlier-text', { en: 'Earlier', nl: 'Eerder' })], { type: literal('button') }, [
                    on('click', { action: 'setState', state: 'offset', value: op('-', path('state', 'offset'), path('props', 'days')) }, loadSlots)
                  ])
                ]),
                when('booking-later-if', flag(path('state', 'slots', 'later')), [
                  el('booking-later', 'button', [words('booking-later-text', { en: 'Later', nl: 'Later' })], { type: literal('button') }, [
                    on('click', { action: 'setState', state: 'offset', value: op('+', path('state', 'offset'), path('props', 'days')) }, loadSlots)
                  ])
                ])
              ])
            ]),
            field('booking-name', { en: 'Name', nl: 'Naam' }, el('booking-name-control', 'input', [], { name: literal('fullName'), required: literal(true), maxlength: literal(120), autocomplete: literal('name') })),
            field('booking-email', { en: 'Email', nl: 'E-mail' }, el('booking-email-control', 'input', [], { type: literal('email'), name: literal('email'), required: literal(true), maxlength: literal(254), autocomplete: literal('email') })),
            field('booking-phone', { en: 'Phone', nl: 'Telefoon' }, el('booking-phone-control', 'input', [], { type: literal('tel'), name: literal('phone'), maxlength: literal(40), autocomplete: literal('tel') })),
            field('booking-note', { en: 'Note', nl: 'Opmerking' }, el('booking-note-control', 'textarea', [], { name: literal('note'), rows: literal(3), maxlength: literal(1000) })),
            // People leave it empty; what a bot fills in is dropped quietly (the plugin's `book`).
            el('booking-honeypot', 'div', [field('booking-website', { en: 'Website', nl: 'Website' }, el('booking-website-control', 'input', [], { name: literal('website'), tabindex: literal(-1), autocomplete: literal('off') }))]),
            // When the business asks for it (the plugin's Require consent setting): the text the visitor ticks is kept.
            when('booking-consent-if', flag(path('state', 'slots', 'requireConsent')), [
              el('booking-consent', 'label', [
                el('booking-consent-control', 'input', [], { type: literal('checkbox'), name: literal('consent'), required: literal(true) }),
                el('booking-consent-words', 'span', [words('booking-consent-text', { en: 'I agree that my details are used for this appointment.', nl: 'Ik ga akkoord dat mijn gegevens voor deze afspraak worden gebruikt.' })])
              ])
            ]),
            el('booking-submit', 'button', [show('booking-submit-text', path('props', 'submitLabel'))], { type: literal('submit') }),
            outcomes('booking-status', 'sent', {
              sending: { en: 'Booking…', nl: 'Bezig met boeken…' },
              done: path('props', 'successMessage'),
              refused: { en: 'Booking did not work. Choose a time and fill in your details; if the time was just taken, choose another.', nl: 'Boeken is niet gelukt. Kies een tijd en vul je gegevens in; is de tijd net gekozen door iemand anders, kies dan een andere.' },
              busy: { en: 'You just booked a few times. Please try again in a few minutes.', nl: 'Je hebt net al een paar keer geboekt. Probeer het over een paar minuten opnieuw.' },
              failed: { en: 'Booking did not work. Please try again later.', nl: 'Boeken is niet gelukt. Probeer het later opnieuw.' }
            })
          ], undefined, [
            // The form as it is, with the page's language for the confirmation email; then the times again, without the one booked.
            on('submit', route('POST', '/book', { form: true, body: { locale: path('page', 'language') }, status: 'sent' }), loadSlots)
          ])
        ], undefined, [on('load', loadSlots)])]
      }]
    },
    props: {
      headline: { type: 'text', label: { en: 'Headline', nl: 'Kop' } },
      intro: { type: 'text', label: { en: 'Intro', nl: 'Inleiding' } },
      days: { type: 'number', label: { en: 'Days shown at a time', nl: 'Dagen per keer' } },
      submitLabel: { type: 'text', label: { en: 'Button label', nl: 'Tekst op de knop' } },
      successMessage: { type: 'text', label: { en: 'Message after booking', nl: 'Bericht na het boeken' } }
    },
    variants: {
      stacked: { label: { en: 'Stacked', nl: 'Onder elkaar' } },
      card: { label: { en: 'Card', nl: 'Kaart' }, classes: ['appointments-booking-card'] }
    },
    defaultVariant: 'stacked',
    defaults: {
      headline: { en: 'Book an appointment', nl: 'Maak een afspraak' },
      intro: { en: '', nl: '' },
      days: 14,
      submitLabel: { en: 'Book', nl: 'Boek' },
      successMessage: { en: 'Your appointment is booked; a confirmation is on its way by email.', nl: 'Je afspraak staat vast; een bevestiging komt per e-mail.' }
    }
  },
  local: {
    ...headStyles('booking'),
    'booking-root': style({ ...stack('space-6'), 'max-width': rem(40) }),
    'booking-form': style(stack('space-4')),
    'booking-location': style(stack('space-1')),
    'booking-location-control': style(control()),
    'booking-times': style({ ...stack('space-3'), ...sides('padding', px(0)), ...sides('margin', px(0)), 'border-top-width': px(0), 'border-right-width': px(0), 'border-bottom-width': px(0), 'border-left-width': px(0) }),
    'booking-times-legend': style({ 'font-weight': num(600) }),
    'booking-day': style({ ...stack('space-2'), ...sides('padding', px(0)), ...sides('margin', px(0)), 'border-top-width': px(0), 'border-right-width': px(0), 'border-bottom-width': px(0), 'border-left-width': px(0) }),
    'booking-day-legend': style({ 'color': v('color-muted') }),
    'booking-day-times': style(row('space-2')),
    'booking-time': style({ ...row('space-1'), ...sides('padding', v('space-1'), v('space-2')), ...border(), ...radius(v('radius')) }),
    'booking-paging': style(row('space-2')),
    'booking-earlier': style(button(false)),
    'booking-later': style(button(false)),
    'booking-name': style(stack('space-1')),
    'booking-name-control': style(control()),
    'booking-email': style(stack('space-1')),
    'booking-email-control': style(control()),
    'booking-phone': style(stack('space-1')),
    'booking-phone-control': style(control()),
    'booking-note': style(stack('space-1')),
    'booking-note-control': style(control()),
    'booking-honeypot': style({ display: kw('none') }),
    'booking-consent': style({ 'display': kw('flex'), 'align-items': kw('start'), 'column-gap': v('space-2') }),
    'booking-submit': style({ ...button(true), 'justify-self': kw('start') }),
    'booking-status': style({ 'font-weight': num(600) })
  },
  classes: [cardClass('appointments-booking-card')]
}

// ─── Staff ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const loadAppointments = route('GET', '/staff/appointments', { result: 'list' })

const staff = {
  name: 'appointments-staff',
  label: { en: 'Appointments for staff', nl: 'Afspraken voor medewerkers' },
  description: {
    en: 'Signed-in staff see their locations\' appointments and cancel them; managers also give and take the staff role. Others are asked to sign in.',
    nl: 'Aangemelde medewerkers zien de afspraken van hun vestigingen en annuleren ze; beheerders geven en nemen ook de rol van medewerker. Anderen wordt gevraagd zich aan te melden.'
  },
  component: {
    tree: {
      version: 2,
      nodes: [{
        id: 'staff-island',
        type: 'island',
        render: 'client',
        state: {
          places: { type: 'answer', route: { plugin: 'appointments', method: 'GET', route: '/staff/locations' }, initial: literal(null) },
          list: { type: 'answer', route: { plugin: 'appointments', method: 'GET', route: '/staff/appointments' }, initial: literal(null) },
          how: { type: 'text', initial: literal('') },
          cancelling: { type: 'text', initial: literal('') },
          staffing: { type: 'text', initial: literal('') }
        },
        children: [el('staff-root', 'div', [
          intro('staff'),
          when('staff-loading', is('how', 'sending'), [el('staff-loading-text', 'p', [words('staff-loading-words', { en: 'Loading…', nl: 'Laden…' })])]),
          when('staff-signin', is('how', 'refused'), [
            el('staff-signin-text', 'p', [
              words('staff-signin-words', { en: 'Sign in with your staff account to see the appointments of your location. ', nl: 'Meld je aan met je account als medewerker om de afspraken van je vestiging te zien. ' }),
              el('staff-signin-link', 'a', [words('staff-signin-link-text', { en: 'Sign in', nl: 'Aanmelden' })], { href: bound(path('props', 'signIn')) })
            ])
          ]),
          when('staff-offline', op('||', is('how', 'failed'), is('how', 'busy')), [el('staff-offline-text', 'p', [words('staff-offline-words', { en: 'The appointments could not be loaded. Please try again later.', nl: 'De afspraken konden niet worden geladen. Probeer het later opnieuw.' })])]),
          when('staff-none', op('&&', is('how', 'done'), call('isEmpty', path('state', 'places', 'locations'))), [
            el('staff-none-text', 'p', [words('staff-none-words', { en: 'Your account is not staff of a location.', nl: 'Je account is geen medewerker van een vestiging.' })])
          ]),
          when('staff-own', op('&&', is('how', 'done'), not(call('isEmpty', path('state', 'places', 'locations')))), [
            el('staff-appointments', 'ul', [
              each('staff-appointment', path('state', 'list', 'appointments'), 'appointment', path('appointment', 'id'), [
                el('staff-item', 'li', [
                  el('staff-item-when', 'p', [
                    el('staff-item-time', 'strong', [show('staff-item-time-text', call('formatDate', path('appointment', 'start'), lit('datetime')))]),
                    when('staff-item-where-if', not(call('isEmpty', path('appointment', 'location'))), [show('staff-item-where', op('+', lit(' · '), op('??', path('appointment', 'location'), lit(''))))])
                  ]),
                  el('staff-item-who', 'p', [show('staff-item-who-text', op('+', op('+', path('appointment', 'name'), lit(' · ')), path('appointment', 'email')))]),
                  when('staff-item-phone-if', not(call('isEmpty', path('appointment', 'phone'))), [el('staff-item-phone', 'p', [show('staff-item-phone-text', path('appointment', 'phone'))])]),
                  when('staff-item-note-if', not(call('isEmpty', path('appointment', 'note'))), [el('staff-item-note', 'p', [show('staff-item-note-text', path('appointment', 'note'))])]),
                  when('staff-item-canceled', path('appointment', 'canceled'), [el('staff-item-canceled-text', 'p', [words('staff-item-canceled-words', { en: 'Canceled', nl: 'Geannuleerd' })])]),
                  when('staff-item-cancel-if', path('appointment', 'cancel'), [
                    el('staff-item-cancel', 'button', [words('staff-item-cancel-text', { en: 'Cancel', nl: 'Annuleren' })], { type: literal('button') }, [
                      on('click', route('POST', '/staff/cancel', { body: { id: path('appointment', 'id') }, status: 'cancelling' }), loadAppointments)
                    ])
                  ])
                ])
              ], [el('staff-empty', 'li', [words('staff-empty-text', { en: 'No appointments from today.', nl: 'Geen afspraken vanaf vandaag.' })])])
            ]),
            outcomes('staff-cancel-status', 'cancelling', {
              done: { en: 'The appointment is canceled; the visitor gets an email.', nl: 'De afspraak is geannuleerd; de bezoeker krijgt een e-mail.' },
              refused: { en: 'This appointment can\'t be canceled.', nl: 'Deze afspraak kan niet worden geannuleerd.' },
              busy: { en: 'Too many at once. Please try again in a minute.', nl: 'Te veel tegelijk. Probeer het over een minuut opnieuw.' },
              failed: { en: 'Canceling did not work. Please try again later.', nl: 'Annuleren is niet gelukt. Probeer het later opnieuw.' }
            }),
            when('staff-team-if', not(call('isEmpty', path('state', 'places', 'assignable'))), [
              el('staff-team', 'form', [
                el('staff-team-title', 'h3', [words('staff-team-title-text', { en: 'Staff', nl: 'Medewerkers' })]),
                field('staff-team-location', { en: 'Location', nl: 'Vestiging' }, el('staff-team-location-control', 'select', [
                  each('staff-team-locations', path('state', 'places', 'assignable'), 'place', path('place', 'id'), [
                    el('staff-team-location-option', 'option', [show('staff-team-location-option-text', path('place', 'name'))], { value: bound(path('place', 'id')) })
                  ])
                ], { name: literal('locationId'), required: literal(true) })),
                field('staff-team-email', { en: 'Email address of their account', nl: 'E-mailadres van hun account' }, el('staff-team-email-control', 'input', [], { type: literal('email'), name: literal('email'), required: literal(true), maxlength: literal(254) })),
                el('staff-team-actions', 'div', [
                  el('staff-team-give', 'button', [words('staff-team-give-text', { en: 'Make staff', nl: 'Medewerker maken' })], { type: literal('submit') }),
                  el('staff-team-take', 'button', [words('staff-team-take-text', { en: 'Take the role away', nl: 'Rol afnemen' })], { type: literal('button') }, [
                    on('click', route('POST', '/staff/members', { form: 'staff-team', body: { take: lit(true) }, status: 'staffing' }))
                  ])
                ]),
                outcomes('staff-team-status', 'staffing', {
                  sending: { en: 'Saving…', nl: 'Bezig met opslaan…' },
                  done: { en: 'Done.', nl: 'Gelukt.' },
                  refused: { en: 'That did not work. Does this person have an account with this email address?', nl: 'Dat is niet gelukt. Heeft deze persoon een account met dit e-mailadres?' },
                  busy: { en: 'Too many at once. Please try again in a minute.', nl: 'Te veel tegelijk. Probeer het over een minuut opnieuw.' },
                  failed: { en: 'That did not work. Please try again later.', nl: 'Dat is niet gelukt. Probeer het later opnieuw.' }
                })
              ], { id: literal('staff-team') }, [on('submit', route('POST', '/staff/members', { form: true, status: 'staffing' }))])
            ])
          ])
        ], undefined, [on('load', route('GET', '/staff/locations', { result: 'places', status: 'how' }), loadAppointments)])]
      }]
    },
    props: {
      headline: { type: 'text', label: { en: 'Headline', nl: 'Kop' } },
      intro: { type: 'text', label: { en: 'Intro', nl: 'Inleiding' } },
      signIn: { type: 'link', label: { en: 'Sign-in page', nl: 'Aanmeldpagina' } }
    },
    defaults: {
      headline: { en: 'Appointments', nl: 'Afspraken' },
      intro: { en: '', nl: '' },
      signIn: { kind: 'url', url: '/account' }
    }
  },
  local: {
    ...headStyles('staff'),
    'staff-root': style({ ...stack('space-6'), 'max-width': rem(48) }),
    'staff-appointments': style({ ...stack('space-3'), ...sides('padding', px(0)), 'list-style-type': kw('none') }),
    'staff-item': style({ ...stack('space-1'), ...sides('padding', v('space-3')), ...border(), ...radius(v('radius')) }),
    'staff-item-canceled-text': style({ 'color': v('color-muted') }),
    'staff-item-cancel': style({ ...button(false), 'justify-self': kw('start') }),
    'staff-team': style(stack('space-3')),
    'staff-team-location': style(stack('space-1')),
    'staff-team-location-control': style(control()),
    'staff-team-email': style(stack('space-1')),
    'staff-team-email-control': style(control()),
    'staff-team-actions': style(row('space-2')),
    'staff-team-give': style(button(true)),
    'staff-team-take': style(button(false)),
    'staff-signin-link': style({ 'color': v('color-primary'), 'font-weight': num(600) })
  },
  classes: []
}

/** What this plugin gives the website editor (`contributes.website.starters`). */
export const STARTERS = [booking, staff]
