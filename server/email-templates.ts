import type { PluginEmailTemplate } from '@shadestack/plugin-sdk/server'

/*
 * The emails of this plugin an admin may edit (SHADE decision 0010 point 32, the manifest part `emailTemplates`): on the
 * Messages screen, in the Plugins group, under `appointments.<key>`. Plain text. The `.ics` file sent with the booking
 * confirmation (BK5) is built by `server/notify.ts`, whatever the wording says.
 */

/** The visitor's confirmation once they confirmed their booking, with the appointment as an `.ics` attachment. Its texts: `emails.booking-confirmation.…` in `locales/`. */
export const BOOKING_CONFIRMATION: PluginEmailTemplate = {
  placeholders: [
    { name: 'name' },
    { name: 'siteName' },
    { name: 'when', required: true },
    { name: 'cancel' }
  ]
}

export const EMAIL_TEMPLATES = { 'booking-confirmation': BOOKING_CONFIRMATION }
