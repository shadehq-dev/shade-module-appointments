import type { TreeNode } from '@shadestack/plugin-website/sdk'
import { asFlag, binary, bound, call, each, el, introHead, kw, labelledField, lit, literal, not, num, on, outcomes, path, px, radius, rem, routeCall, row, show, sides, stack, stateIs, style, t, themeBorder, themeButton, themeControl, themeIntroStyles, v, when, words } from '@shadestack/plugin-website/sdk'
import type { StarterExpression, StarterValue, StyleDeclarations } from '@shadestack/plugin-website/sdk'

/*
 * The starter components this plugin gives the website editor (SHADE decisions 0009 and 0013): Booking and Host, the
 * old booking and host blocks rebuilt from elements (Dimitri, 28 and 29 October 2026), and My appointments for the
 * account page (14 November 2026), and Free times, live, which listens to the plugin's socket (decision 0011 point 21.6). The website plugin lists them
 * on its Components screen; an admin adds one to the library, where it is an ordinary component. They are data: the
 * website plugin checks them as any component when added. Their texts are keys in the plugin's locale files (`t('starters.…')`), and
 * they style themselves with the theme's variables, so they look right on any theme.
 *
 * - Booking: an interactive part that loads the free times (`GET /slots`, grouped per day, written in the page's
 *   language), offers a service first when the business has services (their length decides the free times; batch
 *   BK1), then a location when the business has locations, and sends its form to `POST /book` with the
 *   honeypot, how long it was open and the consent text the visitor saw; Earlier and Later page through the days.
 * - Host: for a signed-in visitor with a host role, their locations' appointments from today (`GET
 *   /host/appointments`), each one they may cancel with a button (`POST /host/cancel`); a manager also gives and
 *   takes the host role by email address (`POST /host/members`). Anyone else is asked to sign in.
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

/**
 * Loads the free times for the days from `state.offset` on, `props.days` at a time, for the service chosen (its length;
 * the first service until one is chosen) at the location chosen (its own opening hours, or the business's), with the
 * consent text in the page's language.
 */
const loadSlots = route('GET', '/slots', { query: { offset: path('state', 'offset'), days: path('props', 'days'), locale: path('page', 'language'), locationId: path('state', 'locationId'), serviceId: path('state', 'serviceId') }, result: 'slots', status: 'loading' })

const booking = {
  name: 'appointments-booking',
  label: t('starters.booking.label'),
  description: t('starters.booking.description'),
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
          locationId: { type: 'text', initial: literal('') },
          serviceId: { type: 'text', initial: literal('') },
          loading: { type: 'text', initial: literal('') },
          sent: { type: 'text', initial: literal('') }
        },
        children: [el('booking-root', 'div', [
          introHead('booking'),
          el('booking-form', 'form', [
            // What to book first: its length decides the free times (batch BK1). Without services, no question.
            when('booking-service-if', not(call('isEmpty', path('state', 'slots', 'services'))), [
              labelledField('booking-service', t('starters.booking.fields.service'), el('booking-service-control', 'select', [
                each('booking-services', path('state', 'slots', 'services'), 'service', path('service', 'id'), [
                  el('booking-service-option', 'option', [show('booking-service-option-text', path('service', 'label'))], { value: bound(path('service', 'id')) })
                ])
              ], { name: literal('serviceId'), required: literal(true) }, [
                on('change', { action: 'setState', state: 'serviceId', value: path('event', 'value') }, loadSlots)
              ]))
            ]),
            when('booking-location-if', not(call('isEmpty', path('state', 'slots', 'locations'))), [
              labelledField('booking-location', t('starters.booking.fields.location'), el('booking-location-control', 'select', [
                el('booking-location-none', 'option', [words('booking-location-none-text', t('starters.booking.words.locationNone'))], { value: literal('') }),
                each('booking-locations', path('state', 'slots', 'locations'), 'location', path('location', 'id'), [
                  el('booking-location-option', 'option', [show('booking-location-option-text', path('location', 'name'))], { value: bound(path('location', 'id')) })
                ])
              ], { name: literal('locationId'), required: literal(true) }, [
                // A location's own opening hours: its times are loaded again.
                on('change', { action: 'setState', state: 'locationId', value: path('event', 'value') }, loadSlots)
              ]))
            ]),
            el('booking-times', 'fieldset', [
              el('booking-times-legend', 'legend', [words('booking-times-text', t('starters.booking.words.times'))]),
              when('booking-loading', stateIs('loading', 'sending'), [el('booking-loading-text', 'p', [words('booking-loading-words', t('starters.booking.words.loading'))])]),
              when('booking-offline', binary('||', stateIs('loading', 'failed'), stateIs('loading', 'busy')), [
                el('booking-offline-text', 'p', [words('booking-offline-words', t('starters.booking.words.offline'))])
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
                ], [el('booking-none', 'p', [words('booking-none-text', t('starters.booking.words.none'))])])
              ]),
              el('booking-paging', 'div', [
                when('booking-earlier-if', asFlag(path('state', 'slots', 'earlier')), [
                  el('booking-earlier', 'button', [words('booking-earlier-text', t('starters.booking.words.earlier'))], { type: literal('button') }, [
                    on('click', { action: 'setState', state: 'offset', value: binary('-', path('state', 'offset'), path('props', 'days')) }, loadSlots)
                  ])
                ]),
                when('booking-later-if', asFlag(path('state', 'slots', 'later')), [
                  el('booking-later', 'button', [words('booking-later-text', t('starters.booking.words.later'))], { type: literal('button') }, [
                    on('click', { action: 'setState', state: 'offset', value: binary('+', path('state', 'offset'), path('props', 'days')) }, loadSlots)
                  ])
                ])
              ])
            ]),
            labelledField('booking-name', t('starters.booking.fields.name'), el('booking-name-control', 'input', [], { name: literal('fullName'), required: literal(true), maxlength: literal(120), autocomplete: literal('name') })),
            labelledField('booking-email', t('starters.booking.fields.email'), el('booking-email-control', 'input', [], { type: literal('email'), name: literal('email'), required: literal(true), maxlength: literal(254), autocomplete: literal('email') })),
            labelledField('booking-phone', t('starters.booking.fields.phone'), el('booking-phone-control', 'input', [], { type: literal('tel'), name: literal('phone'), maxlength: literal(40), autocomplete: literal('tel') })),
            labelledField('booking-note', t('starters.booking.fields.note'), el('booking-note-control', 'textarea', [], { name: literal('note'), rows: literal(3), maxlength: literal(1000) })),
            // People leave it empty; what a bot fills in is dropped quietly (the plugin's `book`).
            el('booking-honeypot', 'div', [labelledField('booking-website', t('starters.booking.fields.website'), el('booking-website-control', 'input', [], { name: literal('website'), tabindex: literal(-1), autocomplete: literal('off') }))]),
            // When the business asks for it (the plugin's Require consent setting): its own text (Consent text), which is kept.
            when('booking-consent-if', asFlag(path('state', 'slots', 'requireConsent')), [
              el('booking-consent', 'label', [
                el('booking-consent-control', 'input', [], { type: literal('checkbox'), name: literal('consent'), required: literal(true) }),
                el('booking-consent-words', 'span', [show('booking-consent-text', path('state', 'slots', 'consentText'))])
              ])
            ]),
            el('booking-submit', 'button', [show('booking-submit-text', path('props', 'submitLabel'))], { type: literal('submit') }),
            outcomes('booking-status', 'sent', {
              sending: t('starters.booking.outcomes.status.sending'),
              done: path('props', 'successMessage'),
              refused: t('starters.booking.outcomes.status.refused'),
              busy: t('starters.booking.outcomes.status.busy'),
              failed: t('starters.booking.outcomes.status.failed')
            })
          ], undefined, [
            // The form as it is, with the page's language for the email; then the times again (the time is held once confirmed).
            on('submit', route('POST', '/book', { form: true, body: { locale: path('page', 'language') }, status: 'sent' }), loadSlots)
          ])
        ], undefined, [on('load', loadSlots)])]
      }]
    },
    props: {
      headline: { type: 'text', label: t('starters.booking.props.headline') },
      intro: { type: 'text', label: t('starters.booking.props.intro') },
      days: { type: 'number', label: t('starters.booking.props.days') },
      submitLabel: { type: 'text', label: t('starters.booking.props.submitLabel') },
      successMessage: { type: 'text', label: t('starters.booking.props.successMessage') }
    },
    variants: {
      stacked: { label: t('starters.booking.variants.stacked') },
      card: { label: t('starters.booking.variants.card'), classes: ['appointments-booking-card'] }
    },
    defaultVariant: 'stacked',
    defaults: {
      headline: t('starters.booking.defaults.headline'),
      intro: t('starters.booking.defaults.intro'),
      days: 14,
      submitLabel: t('starters.booking.defaults.submitLabel'),
      successMessage: t('starters.booking.defaults.successMessage')
    }
  },
  local: {
    ...themeIntroStyles('booking'),
    'booking-root': style({ ...stack('space-6'), 'max-width': rem(40) }),
    'booking-form': style(stack('space-4')),
    'booking-service': style(stack('space-1')),
    'booking-service-control': style(themeControl()),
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

// ─── Host ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const loadAppointments = route('GET', '/host/appointments', { result: 'list' })

const host = {
  name: 'appointments-host',
  label: t('starters.host.label'),
  description: t('starters.host.description'),
  component: {
    tree: {
      version: 2,
      nodes: [{
        id: 'host-island',
        type: 'island',
        render: 'client',
        state: {
          places: { type: 'answer', route: { plugin: 'appointments', method: 'GET', route: '/host/locations' }, initial: literal(null) },
          list: { type: 'answer', route: { plugin: 'appointments', method: 'GET', route: '/host/appointments' }, initial: literal(null) },
          how: { type: 'text', initial: literal('') },
          cancelling: { type: 'text', initial: literal('') },
          hosting: { type: 'text', initial: literal('') }
        },
        children: [el('host-root', 'div', [
          introHead('host'),
          when('host-loading', stateIs('how', 'sending'), [el('host-loading-text', 'p', [words('host-loading-words', t('starters.host.words.loading'))])]),
          when('host-signin', stateIs('how', 'refused'), [
            el('host-signin-text', 'p', [
              words('host-signin-words', t('starters.host.words.signin')),
              el('host-signin-link', 'a', [words('host-signin-link-text', t('starters.host.words.signinLink'))], { href: bound(path('props', 'signIn')) })
            ])
          ]),
          when('host-offline', binary('||', stateIs('how', 'failed'), stateIs('how', 'busy')), [el('host-offline-text', 'p', [words('host-offline-words', t('starters.host.words.offline'))])]),
          when('host-none', binary('&&', stateIs('how', 'done'), call('isEmpty', path('state', 'places', 'locations'))), [
            el('host-none-text', 'p', [words('host-none-words', t('starters.host.words.none'))])
          ]),
          when('host-own', binary('&&', stateIs('how', 'done'), not(call('isEmpty', path('state', 'places', 'locations')))), [
            el('host-appointments', 'ul', [
              each('host-appointment', path('state', 'list', 'appointments'), 'appointment', path('appointment', 'id'), [
                el('host-item', 'li', [
                  el('host-item-when', 'p', [
                    el('host-item-time', 'strong', [show('host-item-time-text', call('formatDate', path('appointment', 'start'), lit('datetime')))]),
                    when('host-item-where-if', not(call('isEmpty', path('appointment', 'location'))), [show('host-item-where', binary('+', lit(' · '), binary('??', path('appointment', 'location'), lit(''))))])
                  ]),
                  el('host-item-who', 'p', [show('host-item-who-text', binary('+', binary('+', path('appointment', 'name'), lit(' · ')), path('appointment', 'email')))]),
                  when('host-item-phone-if', not(call('isEmpty', path('appointment', 'phone'))), [el('host-item-phone', 'p', [show('host-item-phone-text', path('appointment', 'phone'))])]),
                  when('host-item-note-if', not(call('isEmpty', path('appointment', 'note'))), [el('host-item-note', 'p', [show('host-item-note-text', path('appointment', 'note'))])]),
                  when('host-item-canceled', path('appointment', 'canceled'), [el('host-item-canceled-text', 'p', [words('host-item-canceled-words', t('starters.host.words.itemCanceled'))])]),
                  when('host-item-cancel-if', path('appointment', 'cancel'), [
                    el('host-item-cancel', 'button', [words('host-item-cancel-text', t('starters.host.words.itemCancel'))], { type: literal('button') }, [
                      on('click', route('POST', '/host/cancel', { body: { id: path('appointment', 'id') }, status: 'cancelling' }), loadAppointments)
                    ])
                  ])
                ])
              ], [el('host-empty', 'li', [words('host-empty-text', t('starters.host.words.empty'))])])
            ]),
            outcomes('host-cancel-status', 'cancelling', {
              done: t('starters.host.outcomes.cancelStatus.done'),
              refused: t('starters.host.outcomes.cancelStatus.refused'),
              busy: t('starters.host.outcomes.cancelStatus.busy'),
              failed: t('starters.host.outcomes.cancelStatus.failed')
            }),
            when('host-team-if', not(call('isEmpty', path('state', 'places', 'assignable'))), [
              el('host-team', 'form', [
                el('host-team-title', 'h3', [words('host-team-title-text', t('starters.host.words.teamTitle'))]),
                labelledField('host-team-location', t('starters.host.fields.teamLocation'), el('host-team-location-control', 'select', [
                  each('host-team-locations', path('state', 'places', 'assignable'), 'place', path('place', 'id'), [
                    el('host-team-location-option', 'option', [show('host-team-location-option-text', path('place', 'name'))], { value: bound(path('place', 'id')) })
                  ])
                ], { name: literal('locationId'), required: literal(true) })),
                labelledField('host-team-email', t('starters.host.fields.teamEmail'), el('host-team-email-control', 'input', [], { type: literal('email'), name: literal('email'), required: literal(true), maxlength: literal(254) })),
                el('host-team-actions', 'div', [
                  el('host-team-give', 'button', [words('host-team-give-text', t('starters.host.words.teamGive'))], { type: literal('submit') }),
                  el('host-team-take', 'button', [words('host-team-take-text', t('starters.host.words.teamTake'))], { type: literal('button') }, [
                    on('click', route('POST', '/host/members', { form: 'host-team', body: { take: lit(true) }, status: 'hosting' }))
                  ])
                ]),
                outcomes('host-team-status', 'hosting', {
                  sending: t('starters.host.outcomes.teamStatus.sending'),
                  done: t('starters.host.outcomes.teamStatus.done'),
                  refused: t('starters.host.outcomes.teamStatus.refused'),
                  busy: t('starters.host.outcomes.teamStatus.busy'),
                  failed: t('starters.host.outcomes.teamStatus.failed')
                })
              ], { id: literal('host-team') }, [on('submit', route('POST', '/host/members', { form: true, status: 'hosting' }))])
            ])
          ])
        ], undefined, [on('load', route('GET', '/host/locations', { result: 'places', status: 'how' }), loadAppointments)])]
      }]
    },
    props: {
      headline: { type: 'text', label: t('starters.host.props.headline') },
      intro: { type: 'text', label: t('starters.host.props.intro') },
      signIn: { type: 'link', label: t('starters.host.props.signIn') }
    },
    defaults: {
      headline: t('starters.host.defaults.headline'),
      intro: t('starters.host.defaults.intro'),
      signIn: { kind: 'url', url: '/account' }
    }
  },
  local: {
    ...themeIntroStyles('host'),
    'host-root': style({ ...stack('space-6'), 'max-width': rem(48) }),
    'host-appointments': style({ ...stack('space-3'), ...sides('padding', px(0)), 'list-style-type': kw('none') }),
    'host-item': style({ ...stack('space-1'), ...sides('padding', v('space-3')), ...themeBorder(), ...radius(v('radius')) }),
    'host-item-canceled-text': style({ 'color': v('color-muted') }),
    'host-item-cancel': style({ ...themeButton(false), 'justify-self': kw('start') }),
    'host-team': style(stack('space-3')),
    'host-team-location': style(stack('space-1')),
    'host-team-location-control': style(themeControl()),
    'host-team-email': style(stack('space-1')),
    'host-team-email-control': style(themeControl()),
    'host-team-actions': style(row('space-2')),
    'host-team-give': style(themeButton(true)),
    'host-team-take': style(themeButton(false)),
    'host-signin-link': style({ 'color': v('color-primary'), 'font-weight': num(600) })
  },
  classes: []
}

// ─── My appointments ──────────────────────────────────────────────────────────────────────────────────────────────

const loadMine = route('GET', '/my/appointments', { result: 'mine' })

const mine = {
  name: 'appointments-my-appointments',
  label: t('starters.mine.label'),
  description: t('starters.mine.description'),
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
          when('mine-loading', stateIs('how', 'sending'), [el('mine-loading-text', 'p', [words('mine-loading-words', t('starters.mine.words.loading'))])]),
          when('mine-signin', stateIs('how', 'refused'), [
            el('mine-signin-text', 'p', [
              words('mine-signin-words', t('starters.mine.words.signin')),
              el('mine-signin-link', 'a', [words('mine-signin-link-text', t('starters.mine.words.signinLink'))], { href: bound(path('props', 'signIn')) })
            ])
          ]),
          when('mine-offline', binary('||', stateIs('how', 'failed'), stateIs('how', 'busy')), [el('mine-offline-text', 'p', [words('mine-offline-words', t('starters.mine.words.offline'))])]),
          when('mine-done', stateIs('how', 'done'), [
            el('mine-appointments', 'ul', [
              each('mine-appointment', path('state', 'mine', 'appointments'), 'appointment', path('appointment', 'id'), [
                el('mine-item', 'li', [
                  el('mine-item-when', 'p', [
                    el('mine-item-time', 'strong', [show('mine-item-time-text', call('formatDate', path('appointment', 'start'), lit('datetime')))]),
                    when('mine-item-where-if', not(call('isEmpty', path('appointment', 'location'))), [show('mine-item-where', binary('+', lit(' · '), binary('??', path('appointment', 'location'), lit(''))))])
                  ]),
                  when('mine-item-canceled', path('appointment', 'canceled'), [el('mine-item-canceled-text', 'p', [words('mine-item-canceled-words', t('starters.mine.words.itemCanceled'))])]),
                  when('mine-item-cancel-if', path('appointment', 'cancel'), [
                    el('mine-item-cancel', 'button', [words('mine-item-cancel-text', t('starters.mine.words.itemCancel'))], { type: literal('button') }, [
                      on('click', route('POST', '/my/cancel', { body: { id: path('appointment', 'id') }, status: 'cancelling' }), loadMine)
                    ])
                  ])
                ])
              ], [el('mine-empty', 'li', [words('mine-empty-text', t('starters.mine.words.empty'))])])
            ]),
            outcomes('mine-cancel-status', 'cancelling', {
              done: t('starters.mine.outcomes.cancelStatus.done'),
              refused: t('starters.mine.outcomes.cancelStatus.refused'),
              busy: t('starters.mine.outcomes.cancelStatus.busy'),
              failed: t('starters.mine.outcomes.cancelStatus.failed')
            })
          ])
        ], undefined, [on('load', route('GET', '/my/appointments', { result: 'mine', status: 'how' }))])]
      }]
    },
    props: {
      headline: { type: 'text', label: t('starters.mine.props.headline') },
      intro: { type: 'text', label: t('starters.mine.props.intro') },
      signIn: { type: 'link', label: t('starters.mine.props.signIn') }
    },
    defaults: {
      headline: t('starters.mine.defaults.headline'),
      intro: t('starters.mine.defaults.intro'),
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
  label: t('starters.freeTimes.label'),
  description: t('starters.freeTimes.description'),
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
            when('free-live-open', liveIs('open'), [words('free-live-open-text', t('starters.freeTimes.words.liveOpen'))]),
            when('free-live-connecting', liveIs('connecting'), [words('free-live-connecting-text', t('starters.freeTimes.words.liveConnecting'))]),
            when('free-live-failed', binary('||', liveIs('failed'), liveIs('closed')), [
              words('free-live-failed-text', t('starters.freeTimes.words.liveFailed'))
            ])
          ], undefined, [on('load', { action: 'listenSocket', plugin: 'appointments', path: '/slots/live', socket: 'live', then: [loadFreeTimes] })]),
          el('free-times', 'div', [
            when('free-idle', stateIs('loading', ''), [el('free-idle-text', 'p', [words('free-idle-words', t('starters.freeTimes.words.idle'))])]),
            when('free-loading', stateIs('loading', 'sending'), [el('free-loading-text', 'p', [words('free-loading-words', t('starters.freeTimes.words.loading'))])]),
            when('free-offline', binary('||', stateIs('loading', 'failed'), stateIs('loading', 'busy')), [
              el('free-offline-text', 'p', [words('free-offline-words', t('starters.freeTimes.words.offline'))])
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
              ], [el('free-none', 'p', [words('free-none-text', t('starters.freeTimes.words.none'))])])
            ])
          ], undefined, [on('load', loadFreeTimes)]),
          // Asks the socket for the same: its reply reads the times again.
          el('free-refresh', 'button', [words('free-refresh-text', t('starters.freeTimes.words.refresh'))], { type: literal('button') }, [
            on('click', { action: 'sendSocket', socket: 'live', type: 'refresh' })
          ])
        ])]
      }]
    },
    props: {
      headline: { type: 'text', label: t('starters.freeTimes.props.headline') },
      intro: { type: 'text', label: t('starters.freeTimes.props.intro') },
      days: { type: 'number', label: t('starters.freeTimes.props.days') }
    },
    defaults: {
      headline: t('starters.freeTimes.defaults.headline'),
      intro: t('starters.freeTimes.defaults.intro'),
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
export const STARTERS = [booking, host, mine, freeTimes]
