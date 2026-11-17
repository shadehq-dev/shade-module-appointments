import type { TreeNode } from '@shadestack/plugin-website/sdk'
import { asFlag, binary, bound, call, each, el, introHead, kw, labelledField, lit, literal, not, num, on, outcomes, path, px, radius, rem, routeCall, row, show, sides, stack, stateIs, style, themeBorder, themeButton, themeControl, themeIntroStyles, v, when, words } from '@shadestack/plugin-website/sdk'
import type { StarterExpression, StarterValue, StarterWords, StyleDeclarations } from '@shadestack/plugin-website/sdk'

/*
 * The starter components this plugin gives the website editor (SHADE decisions 0009 and 0013): Booking and Staff, the
 * old booking and staff blocks rebuilt from elements (Dimitri, 28 and 29 October 2026), and My appointments for the
 * account page (14 November 2026), and Free times, live, which listens to the plugin's socket (decision 0011 point 21.6). The website plugin lists them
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
 * - Free times, live: the free times of the next days (`GET /slots`), read again whenever the socket `/slots/live` says a time
 *   was taken or freed, or the visitor presses Refresh (`sendSocket`); it says whether it is live, and without scripts it says
 *   the times appear once the page has loaded.
 * - My appointments: for the account page, a signed-in visitor's own appointments from today (`GET /my/appointments`,
 *   those booked with their account's address), each they may still cancel with a button (`POST /my/cancel`). Anyone
 *   else is asked to sign in.
 */

// ─── formulas, as the tree stores them ─────────────────────────────────────────────────────────────────────────────

// ─── nodes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const route = routeCall('appointments')

// ─── styles, from the theme's variables ─────────────────────────────────────────────────────────────────────────────

/** A card look: the component on the theme's surface, with padding. */
const cardClass = (id: string) => ({
  id,
  name: id,
  rules: [{ declarations: { ...sides('padding', v('space-6')), ...radius(v('radius')), ...themeBorder(), 'background-color': v('color-surface') } }]
})

// ─── Booking ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Loads the free times for the days from `state.offset` on, `props.days` at a time, with the consent text in the page's language. */
const loadSlots = route('GET', '/slots', { query: { offset: path('state', 'offset'), days: path('props', 'days'), locale: path('page', 'language') }, result: 'slots', status: 'loading' })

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
          introHead('booking'),
          el('booking-form', 'form', [
            when('booking-location-if', not(call('isEmpty', path('state', 'slots', 'locations'))), [
              labelledField('booking-location', { en: 'Location', nl: 'Vestiging' }, el('booking-location-control', 'select', [
                el('booking-location-none', 'option', [words('booking-location-none-text', { en: 'Choose a location', nl: 'Kies een vestiging' })], { value: literal('') }),
                each('booking-locations', path('state', 'slots', 'locations'), 'location', path('location', 'id'), [
                  el('booking-location-option', 'option', [show('booking-location-option-text', path('location', 'name'))], { value: bound(path('location', 'id')) })
                ])
              ], { name: literal('locationId'), required: literal(true) }))
            ]),
            el('booking-times', 'fieldset', [
              el('booking-times-legend', 'legend', [words('booking-times-text', { en: 'Choose a time', nl: 'Kies een tijd' })]),
              when('booking-loading', stateIs('loading', 'sending'), [el('booking-loading-text', 'p', [words('booking-loading-words', { en: 'Loading free times…', nl: 'Vrije tijden laden…' })])]),
              when('booking-offline', binary('||', stateIs('loading', 'failed'), stateIs('loading', 'busy')), [
                el('booking-offline-text', 'p', [words('booking-offline-words', { en: 'The free times could not be loaded. Please try again later.', nl: 'De vrije tijden konden niet worden geladen. Probeer het later opnieuw.' })])
              ]),
              when('booking-days-if', stateIs('loading', 'done'), [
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
                when('booking-earlier-if', asFlag(path('state', 'slots', 'earlier')), [
                  el('booking-earlier', 'button', [words('booking-earlier-text', { en: 'Earlier', nl: 'Eerder' })], { type: literal('button') }, [
                    on('click', { action: 'setState', state: 'offset', value: binary('-', path('state', 'offset'), path('props', 'days')) }, loadSlots)
                  ])
                ]),
                when('booking-later-if', asFlag(path('state', 'slots', 'later')), [
                  el('booking-later', 'button', [words('booking-later-text', { en: 'Later', nl: 'Later' })], { type: literal('button') }, [
                    on('click', { action: 'setState', state: 'offset', value: binary('+', path('state', 'offset'), path('props', 'days')) }, loadSlots)
                  ])
                ])
              ])
            ]),
            labelledField('booking-name', { en: 'Name', nl: 'Naam' }, el('booking-name-control', 'input', [], { name: literal('fullName'), required: literal(true), maxlength: literal(120), autocomplete: literal('name') })),
            labelledField('booking-email', { en: 'Email', nl: 'E-mail' }, el('booking-email-control', 'input', [], { type: literal('email'), name: literal('email'), required: literal(true), maxlength: literal(254), autocomplete: literal('email') })),
            labelledField('booking-phone', { en: 'Phone', nl: 'Telefoon' }, el('booking-phone-control', 'input', [], { type: literal('tel'), name: literal('phone'), maxlength: literal(40), autocomplete: literal('tel') })),
            labelledField('booking-note', { en: 'Note', nl: 'Opmerking' }, el('booking-note-control', 'textarea', [], { name: literal('note'), rows: literal(3), maxlength: literal(1000) })),
            // People leave it empty; what a bot fills in is dropped quietly (the plugin's `book`).
            el('booking-honeypot', 'div', [labelledField('booking-website', { en: 'Website', nl: 'Website' }, el('booking-website-control', 'input', [], { name: literal('website'), tabindex: literal(-1), autocomplete: literal('off') }))]),
            // When the business asks for it (the plugin's Require consent setting): its own text (Consent text), which is kept.
            when('booking-consent-if', asFlag(path('state', 'slots', 'requireConsent')), [
              el('booking-consent', 'label', [
                el('booking-consent-control', 'input', [], { type: literal('checkbox'), name: literal('consent'), required: literal(true) }),
                el('booking-consent-words', 'span', [show('booking-consent-text', path('state', 'slots', 'consentText'))])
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
            // The form as it is, with the page's language for the email; then the times again (the time is held once confirmed).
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
      successMessage: { en: 'Check your email: confirm your appointment with the link we sent you. Only then is the time yours.', nl: 'Kijk in je e-mail: bevestig je afspraak met de link die we je stuurden. Pas dan staat de tijd voor je vast.' }
    }
  },
  local: {
    ...themeIntroStyles('booking'),
    'booking-root': style({ ...stack('space-6'), 'max-width': rem(40) }),
    'booking-form': style(stack('space-4')),
    'booking-location': style(stack('space-1')),
    'booking-location-control': style(themeControl()),
    'booking-times': style({ ...stack('space-3'), ...sides('padding', px(0)), ...sides('margin', px(0)), 'border-top-width': px(0), 'border-right-width': px(0), 'border-bottom-width': px(0), 'border-left-width': px(0) }),
    'booking-times-legend': style({ 'font-weight': num(600) }),
    'booking-day': style({ ...stack('space-2'), ...sides('padding', px(0)), ...sides('margin', px(0)), 'border-top-width': px(0), 'border-right-width': px(0), 'border-bottom-width': px(0), 'border-left-width': px(0) }),
    'booking-day-legend': style({ 'color': v('color-muted') }),
    'booking-day-times': style(row('space-2')),
    'booking-time': style({ ...row('space-1'), ...sides('padding', v('space-1'), v('space-2')), ...themeBorder(), ...radius(v('radius')) }),
    'booking-paging': style(row('space-2')),
    'booking-earlier': style(themeButton(false)),
    'booking-later': style(themeButton(false)),
    'booking-name': style(stack('space-1')),
    'booking-name-control': style(themeControl()),
    'booking-email': style(stack('space-1')),
    'booking-email-control': style(themeControl()),
    'booking-phone': style(stack('space-1')),
    'booking-phone-control': style(themeControl()),
    'booking-note': style(stack('space-1')),
    'booking-note-control': style(themeControl()),
    'booking-honeypot': style({ display: kw('none') }),
    'booking-consent': style({ 'display': kw('flex'), 'align-items': kw('start'), 'column-gap': v('space-2') }),
    'booking-submit': style({ ...themeButton(true), 'justify-self': kw('start') }),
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
          introHead('staff'),
          when('staff-loading', stateIs('how', 'sending'), [el('staff-loading-text', 'p', [words('staff-loading-words', { en: 'Loading…', nl: 'Laden…' })])]),
          when('staff-signin', stateIs('how', 'refused'), [
            el('staff-signin-text', 'p', [
              words('staff-signin-words', { en: 'Sign in with your staff account to see the appointments of your location. ', nl: 'Meld je aan met je account als medewerker om de afspraken van je vestiging te zien. ' }),
              el('staff-signin-link', 'a', [words('staff-signin-link-text', { en: 'Sign in', nl: 'Aanmelden' })], { href: bound(path('props', 'signIn')) })
            ])
          ]),
          when('staff-offline', binary('||', stateIs('how', 'failed'), stateIs('how', 'busy')), [el('staff-offline-text', 'p', [words('staff-offline-words', { en: 'The appointments could not be loaded. Please try again later.', nl: 'De afspraken konden niet worden geladen. Probeer het later opnieuw.' })])]),
          when('staff-none', binary('&&', stateIs('how', 'done'), call('isEmpty', path('state', 'places', 'locations'))), [
            el('staff-none-text', 'p', [words('staff-none-words', { en: 'Your account is not staff of a location.', nl: 'Je account is geen medewerker van een vestiging.' })])
          ]),
          when('staff-own', binary('&&', stateIs('how', 'done'), not(call('isEmpty', path('state', 'places', 'locations')))), [
            el('staff-appointments', 'ul', [
              each('staff-appointment', path('state', 'list', 'appointments'), 'appointment', path('appointment', 'id'), [
                el('staff-item', 'li', [
                  el('staff-item-when', 'p', [
                    el('staff-item-time', 'strong', [show('staff-item-time-text', call('formatDate', path('appointment', 'start'), lit('datetime')))]),
                    when('staff-item-where-if', not(call('isEmpty', path('appointment', 'location'))), [show('staff-item-where', binary('+', lit(' · '), binary('??', path('appointment', 'location'), lit(''))))])
                  ]),
                  el('staff-item-who', 'p', [show('staff-item-who-text', binary('+', binary('+', path('appointment', 'name'), lit(' · ')), path('appointment', 'email')))]),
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
                labelledField('staff-team-location', { en: 'Location', nl: 'Vestiging' }, el('staff-team-location-control', 'select', [
                  each('staff-team-locations', path('state', 'places', 'assignable'), 'place', path('place', 'id'), [
                    el('staff-team-location-option', 'option', [show('staff-team-location-option-text', path('place', 'name'))], { value: bound(path('place', 'id')) })
                  ])
                ], { name: literal('locationId'), required: literal(true) })),
                labelledField('staff-team-email', { en: 'Email address of their account', nl: 'E-mailadres van hun account' }, el('staff-team-email-control', 'input', [], { type: literal('email'), name: literal('email'), required: literal(true), maxlength: literal(254) })),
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
    ...themeIntroStyles('staff'),
    'staff-root': style({ ...stack('space-6'), 'max-width': rem(48) }),
    'staff-appointments': style({ ...stack('space-3'), ...sides('padding', px(0)), 'list-style-type': kw('none') }),
    'staff-item': style({ ...stack('space-1'), ...sides('padding', v('space-3')), ...themeBorder(), ...radius(v('radius')) }),
    'staff-item-canceled-text': style({ 'color': v('color-muted') }),
    'staff-item-cancel': style({ ...themeButton(false), 'justify-self': kw('start') }),
    'staff-team': style(stack('space-3')),
    'staff-team-location': style(stack('space-1')),
    'staff-team-location-control': style(themeControl()),
    'staff-team-email': style(stack('space-1')),
    'staff-team-email-control': style(themeControl()),
    'staff-team-actions': style(row('space-2')),
    'staff-team-give': style(themeButton(true)),
    'staff-team-take': style(themeButton(false)),
    'staff-signin-link': style({ 'color': v('color-primary'), 'font-weight': num(600) })
  },
  classes: []
}

// ─── My appointments ──────────────────────────────────────────────────────────────────────────────────────────────

const loadMine = route('GET', '/my/appointments', { result: 'mine' })

const mine = {
  name: 'appointments-my-appointments',
  label: { en: 'My appointments', nl: 'Mijn afspraken' },
  description: {
    en: 'A signed-in visitor sees their own appointments and cancels them, for the account page. Others are asked to sign in.',
    nl: 'Een aangemelde bezoeker ziet de eigen afspraken en annuleert ze, voor de accountpagina. Anderen wordt gevraagd zich aan te melden.'
  },
  component: {
    tree: {
      version: 2,
      nodes: [{
        id: 'mine-island',
        type: 'island',
        render: 'client',
        state: {
          mine: { type: 'answer', route: { plugin: 'appointments', method: 'GET', route: '/my/appointments' }, initial: literal(null) },
          how: { type: 'text', initial: literal('') },
          cancelling: { type: 'text', initial: literal('') }
        },
        children: [el('mine-root', 'div', [
          introHead('mine'),
          when('mine-loading', stateIs('how', 'sending'), [el('mine-loading-text', 'p', [words('mine-loading-words', { en: 'Loading…', nl: 'Laden…' })])]),
          when('mine-signin', stateIs('how', 'refused'), [
            el('mine-signin-text', 'p', [
              words('mine-signin-words', { en: 'Sign in to see your appointments. ', nl: 'Meld je aan om je afspraken te zien. ' }),
              el('mine-signin-link', 'a', [words('mine-signin-link-text', { en: 'Sign in', nl: 'Aanmelden' })], { href: bound(path('props', 'signIn')) })
            ])
          ]),
          when('mine-offline', binary('||', stateIs('how', 'failed'), stateIs('how', 'busy')), [el('mine-offline-text', 'p', [words('mine-offline-words', { en: 'Your appointments could not be loaded. Please try again later.', nl: 'Je afspraken konden niet worden geladen. Probeer het later opnieuw.' })])]),
          when('mine-done', stateIs('how', 'done'), [
            el('mine-appointments', 'ul', [
              each('mine-appointment', path('state', 'mine', 'appointments'), 'appointment', path('appointment', 'id'), [
                el('mine-item', 'li', [
                  el('mine-item-when', 'p', [
                    el('mine-item-time', 'strong', [show('mine-item-time-text', call('formatDate', path('appointment', 'start'), lit('datetime')))]),
                    when('mine-item-where-if', not(call('isEmpty', path('appointment', 'location'))), [show('mine-item-where', binary('+', lit(' · '), binary('??', path('appointment', 'location'), lit(''))))])
                  ]),
                  when('mine-item-canceled', path('appointment', 'canceled'), [el('mine-item-canceled-text', 'p', [words('mine-item-canceled-words', { en: 'Canceled', nl: 'Geannuleerd' })])]),
                  when('mine-item-cancel-if', path('appointment', 'cancel'), [
                    el('mine-item-cancel', 'button', [words('mine-item-cancel-text', { en: 'Cancel', nl: 'Annuleren' })], { type: literal('button') }, [
                      on('click', route('POST', '/my/cancel', { body: { id: path('appointment', 'id') }, status: 'cancelling' }), loadMine)
                    ])
                  ])
                ])
              ], [el('mine-empty', 'li', [words('mine-empty-text', { en: 'You have no appointments from today.', nl: 'Je hebt geen afspraken vanaf vandaag.' })])])
            ]),
            outcomes('mine-cancel-status', 'cancelling', {
              done: { en: 'Your appointment is canceled. You get an email.', nl: 'Je afspraak is geannuleerd. Je krijgt een e-mail.' },
              refused: { en: 'This appointment can\'t be canceled.', nl: 'Deze afspraak kan niet worden geannuleerd.' },
              busy: { en: 'Too many at once. Please try again in a few minutes.', nl: 'Te veel tegelijk. Probeer het over een paar minuten opnieuw.' },
              failed: { en: 'Canceling did not work. Please try again later.', nl: 'Annuleren is niet gelukt. Probeer het later opnieuw.' }
            })
          ])
        ], undefined, [on('load', route('GET', '/my/appointments', { result: 'mine', status: 'how' }))])]
      }]
    },
    props: {
      headline: { type: 'text', label: { en: 'Headline', nl: 'Kop' } },
      intro: { type: 'text', label: { en: 'Intro', nl: 'Inleiding' } },
      signIn: { type: 'link', label: { en: 'Sign-in page', nl: 'Aanmeldpagina' } }
    },
    defaults: {
      headline: { en: 'My appointments', nl: 'Mijn afspraken' },
      intro: { en: '', nl: '' },
      signIn: { kind: 'url', url: '/account' }
    }
  },
  local: {
    ...themeIntroStyles('mine'),
    'mine-root': style({ ...stack('space-6'), 'max-width': rem(48) }),
    'mine-appointments': style({ ...stack('space-3'), ...sides('padding', px(0)), 'list-style-type': kw('none') }),
    'mine-item': style({ ...stack('space-1'), ...sides('padding', v('space-3')), ...themeBorder(), ...radius(v('radius')) }),
    'mine-item-canceled-text': style({ 'color': v('color-muted') }),
    'mine-item-cancel': style({ ...themeButton(false), 'justify-self': kw('start') }),
    'mine-signin-link': style({ 'color': v('color-primary'), 'font-weight': num(600) })
  },
  classes: []
}

// ─── Free times ────────────────────────────────────────────────────────────────────────────────────────────────

/** The same free times as Booking reads, for `props.days` days from today, in the page's language. */
const loadFreeTimes = route('GET', '/slots', { query: { days: path('props', 'days'), locale: path('page', 'language') }, result: 'slots', status: 'loading' })

const liveIs = (status: string) => binary('==', path('state', 'live', 'status'), lit(status))

const freeTimes = {
  name: 'appointments-free-times',
  label: { en: 'Free times, live', nl: 'Vrije tijden, live' },
  description: {
    en: 'The free times of the next days, updated while a visitor looks: when someone else books or cancels, the times change by themselves. Without scripts it says so instead.',
    nl: 'De vrije tijden van de komende dagen, bijgewerkt terwijl een bezoeker kijkt: boekt of annuleert iemand anders, dan veranderen de tijden vanzelf. Zonder scripts staat er een melding.'
  },
  component: {
    tree: {
      version: 2,
      nodes: [{
        id: 'free-island',
        type: 'island',
        render: 'client',
        state: {
          slots: { type: 'answer', route: { plugin: 'appointments', method: 'GET', route: '/slots' }, initial: literal(null) },
          loading: { type: 'text', initial: literal('') },
          live: { type: 'socket', initial: literal(null) }
        },
        children: [el('free-root', 'div', [
          introHead('free'),
          // Listens to the plugin's socket; every message (a time taken or freed, or the reply to Refresh) reads the times again.
          el('free-live', 'p', [
            when('free-live-open', liveIs('open'), [words('free-live-open-text', { en: 'Updated live', nl: 'Live bijgewerkt' })]),
            when('free-live-connecting', liveIs('connecting'), [words('free-live-connecting-text', { en: 'Connecting…', nl: 'Verbinden…' })]),
            when('free-live-failed', binary('||', liveIs('failed'), liveIs('closed')), [
              words('free-live-failed-text', { en: 'Not updated live: refresh the times yourself.', nl: 'Niet live bijgewerkt: ververs de tijden zelf.' })
            ])
          ], undefined, [on('load', { action: 'listenSocket', plugin: 'appointments', path: '/slots/live', socket: 'live', then: [loadFreeTimes] })]),
          el('free-times', 'div', [
            when('free-idle', stateIs('loading', ''), [el('free-idle-text', 'p', [words('free-idle-words', { en: 'The free times appear here once the page has loaded.', nl: 'De vrije tijden verschijnen hier zodra de pagina is geladen.' })])]),
            when('free-loading', stateIs('loading', 'sending'), [el('free-loading-text', 'p', [words('free-loading-words', { en: 'Loading free times…', nl: 'Vrije tijden laden…' })])]),
            when('free-offline', binary('||', stateIs('loading', 'failed'), stateIs('loading', 'busy')), [
              el('free-offline-text', 'p', [words('free-offline-words', { en: 'The free times could not be loaded. Please try again later.', nl: 'De vrije tijden konden niet worden geladen. Probeer het later opnieuw.' })])
            ]),
            when('free-days-if', stateIs('loading', 'done'), [
              each('free-days', path('state', 'slots', 'days'), 'day', path('day', 'id'), [
                el('free-day', 'section', [
                  el('free-day-title', 'h3', [show('free-day-text', call('formatDate', path('day', 'date'), lit('full')))]),
                  el('free-day-times', 'ul', [
                    each('free-day-time', path('day', 'times'), 'time', path('time', 'id'), [
                      el('free-time', 'li', [show('free-time-text', call('formatDate', path('time', 'start'), lit('time')))])
                    ])
                  ])
                ])
              ], [el('free-none', 'p', [words('free-none-text', { en: 'There are no free times in these days.', nl: 'Er zijn in deze dagen geen vrije tijden.' })])])
            ])
          ], undefined, [on('load', loadFreeTimes)]),
          // Asks the socket for the same: its reply reads the times again.
          el('free-refresh', 'button', [words('free-refresh-text', { en: 'Refresh', nl: 'Verversen' })], { type: literal('button') }, [
            on('click', { action: 'sendSocket', socket: 'live', type: 'refresh' })
          ])
        ])]
      }]
    },
    props: {
      headline: { type: 'text', label: { en: 'Headline', nl: 'Kop' } },
      intro: { type: 'text', label: { en: 'Intro', nl: 'Inleiding' } },
      days: { type: 'number', label: { en: 'Days shown', nl: 'Aantal dagen' } }
    },
    defaults: {
      headline: { en: 'Free times', nl: 'Vrije tijden' },
      intro: { en: '', nl: '' },
      days: 7
    }
  },
  local: {
    ...themeIntroStyles('free'),
    'free-root': style({ ...stack('space-6'), 'max-width': rem(40) }),
    'free-live': style({ color: v('color-muted') }),
    'free-times': style(stack('space-4')),
    'free-day': style(stack('space-2')),
    'free-day-times': style({ ...row('space-2'), ...sides('padding', px(0)), ...sides('margin', px(0)), 'list-style-type': kw('none') }),
    'free-time': style({ ...sides('padding', v('space-1'), v('space-2')), ...themeBorder(), ...radius(v('radius')) }),
    'free-refresh': style({ ...themeButton(false), 'justify-self': kw('start') })
  },
  classes: []
}

/** What this plugin gives the website editor (`contributes.website.starters`). */
export const STARTERS = [booking, staff, mine, freeTimes]
