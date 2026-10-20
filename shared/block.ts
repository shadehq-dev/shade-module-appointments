import * as z from 'zod'
import { defineBlock } from '@shadestack/plugin-sdk/shared'

/** The booking block: free times from the calendar, and a short form. Posts to `/api/v1/visitor/appointments/book`. */
export const bookingBlock = defineBlock({
  type: 'appointments.booking',
  label: 'Appointment booking',
  icon: 'i-lucide-calendar-check',
  category: 'form',
  description: 'Visitors pick a free time and book it. Bookings arrive in the admin.',
  props: z.strictObject({
    headline: z.string().trim().max(120),
    intro: z.string().trim().max(400),
    /** How many days of free times are shown at once. */
    days: z.enum(['7', '14', '28']),
    submitLabel: z.string().trim().min(1).max(40),
    successMessage: z.string().trim().min(1).max(300),
    /** Label of the consent checkbox; empty = no checkbox. */
    consentLabel: z.string().trim().max(300)
  }),
  fields: [
    { kind: 'text', name: 'headline', label: 'Headline', maxLength: 120 },
    { kind: 'textarea', name: 'intro', label: 'Intro', rows: 2, maxLength: 400 },
    {
      kind: 'select',
      name: 'days',
      label: 'Days shown',
      required: true,
      options: [{ label: '1 week', value: '7' }, { label: '2 weeks', value: '14' }, { label: '4 weeks', value: '28' }]
    },
    { kind: 'text', name: 'submitLabel', label: 'Button label', required: true, maxLength: 40 },
    { kind: 'textarea', name: 'successMessage', label: 'Message after booking', required: true, rows: 2 },
    { kind: 'text', name: 'consentLabel', label: 'Consent checkbox label', help: 'Leave empty for no checkbox.' }
  ],
  variants: [
    { value: 'stacked', label: 'Stacked' },
    { value: 'card', label: 'Card' }
  ],
  defaultVariant: 'stacked',
  defaultProps: {
    headline: 'Book an appointment',
    intro: '',
    days: '14',
    submitLabel: 'Book',
    successMessage: 'Thank you! Your appointment is booked; a confirmation is on its way by email.',
    consentLabel: ''
  }
})
