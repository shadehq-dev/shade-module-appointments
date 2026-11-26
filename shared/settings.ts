import type { FieldDescriptor, InferSettings } from '@shadestack/plugin-sdk/shared'

/**
 * The plugin's settings (the Plugins page's form), in one constant: the manifest shows them, and the server reads them
 * typed (`AppointmentSettingValues`), each with its default, through SHADE's `getPluginSettings`.
 */
export const SETTINGS_FIELDS = [
  { kind: 'emails', name: 'recipients', label: 'appointments.settings.recipients', help: 'appointments.settings.recipientsHelp', max: 20 },
  // Like a form's consent setting (decision 9) and the shop's terms (decision 11): enforced by the server.
  { kind: 'toggle', name: 'requireConsent', label: 'appointments.settings.requireConsent', help: 'appointments.settings.requireConsentHelp', defaultValue: false },
  {
    // The text the Booking block shows by its consent box, per site language; a booking keeps only one of these
    // (security review S9).
    kind: 'repeater',
    name: 'consentTexts',
    label: 'appointments.settings.consentTexts',
    help: 'appointments.settings.consentTextsHelp',
    showIf: { field: 'requireConsent', equals: true },
    max: 20,
    itemLabel: 'language',
    addLabel: 'appointments.settings.addConsentText',
    fields: [
      { kind: 'text', name: 'language', label: 'appointments.settings.consentLanguage', required: true, maxLength: 10 },
      { kind: 'text', name: 'text', label: 'appointments.settings.consentText', required: true, maxLength: 300 }
    ],
    defaultValue: []
  },
  // When the visitor's reminder goes (Dimitri, 31 October 2026): a day before by default; 0 sends none.
  { kind: 'number', name: 'reminderHours', label: 'appointments.settings.reminderHours', help: 'appointments.settings.reminderHoursHelp', min: 0, max: 168, defaultValue: 24 },
  // How long a time that came free is held for the first on its waitlist (SHADE's holds, decision 0002 point 21.5).
  { kind: 'number', name: 'offerMinutes', label: 'appointments.settings.offerMinutes', help: 'appointments.settings.offerMinutesHelp', min: 5, max: 1440, defaultValue: 30 }
] as const satisfies readonly FieldDescriptor[]

/** The settings' values as SHADE gives them: every field, a stored value that fits or else its default. */
export type AppointmentSettingValues = InferSettings<typeof SETTINGS_FIELDS>
