import type { PluginEmailTemplate } from '@shadestack/plugin-sdk/server'

/*
 * The emails of this plugin an admin may edit (SHADE decision 0010 point 32, the manifest part `emailTemplates`): on the
 * Messages screen, in the Plugins group, under `appointments.<key>`. Plain text. The `.ics` file sent with the booking
 * confirmation (BK5) is built by `server/notify.ts`, whatever the wording says.
 */

/** The visitor's confirmation once they confirmed their booking, with the appointment as an `.ics` attachment. */
export const BOOKING_CONFIRMATION: PluginEmailTemplate = {
  title: { en: 'Booking confirmation', nl: 'Boekingsbevestiging' },
  description: {
    en: 'Sent to the visitor once they confirmed their appointment, with a calendar file attached.',
    nl: 'Naar de bezoeker nadat die de afspraak bevestigde, met een agendabestand als bijlage.'
  },
  placeholders: [
    { name: 'name', sample: 'Ann de Vries' },
    { name: 'siteName', sample: 'Voorbeeld' },
    { name: 'when', required: true, sample: { en: 'Monday 19 October 2026, 09:00–10:00', nl: 'maandag 19 oktober 2026, 09:00–10:00' } },
    {
      name: 'cancel',
      sample: {
        en: 'Can\'t make it? Cancel your appointment here:\nhttps://www.example.org/appointments/cancel#voorbeeld\n\nOr reply to this email and we will find another time.',
        nl: 'Kun je niet? Annuleer je afspraak hier:\nhttps://www.example.org/afspraken/annuleren#voorbeeld\n\nOf antwoord op deze e-mail, dan maken we een nieuwe afspraak.'
      }
    }
  ],
  defaults: {
    en: {
      subject: 'Your appointment at {siteName}',
      body: 'Dear {name},\n\nYour appointment at {siteName} is booked:\n\n{when}\n\n{cancel}\n\nOpen the attached file to add the appointment to your own calendar.'
    },
    nl: {
      subject: 'Je afspraak bij {siteName}',
      body: 'Beste {name},\n\nJe afspraak bij {siteName} staat vast:\n\n{when}\n\n{cancel}\n\nMet het bijgevoegde bestand zet je de afspraak in je eigen agenda.'
    }
  }
}

export const EMAIL_TEMPLATES = { 'booking-confirmation': BOOKING_CONFIRMATION }
