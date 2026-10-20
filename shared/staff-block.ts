import * as z from 'zod'
import { defineBlock } from '@shadestack/plugin-sdk/shared'

/**
 * The staff block: on a page for the business's staff, a signed-in staff member sees and cancels the appointments of
 * their location, and a manager also gives and takes the staff group there (SHADE decision 0070). Reads
 * `/api/v1/visitor/appointments/staff/*` with the visitor's session; SHADE checks their groups on every request.
 */
export const staffBlock = defineBlock({
  type: 'appointments.staff',
  label: 'Appointments for staff',
  icon: 'i-lucide-clipboard-list',
  category: 'form',
  description: 'Staff and managers of a location, signed in, see and cancel its appointments; managers add staff.',
  props: z.strictObject({
    headline: z.string().trim().max(120),
    intro: z.string().trim().max(400)
  }),
  fields: [
    { kind: 'text', name: 'headline', label: 'Headline', maxLength: 120 },
    { kind: 'textarea', name: 'intro', label: 'Intro', rows: 2, maxLength: 400 }
  ],
  variants: [{ value: 'list', label: 'List' }],
  defaultVariant: 'list',
  defaultProps: {
    headline: 'Appointments',
    intro: ''
  }
})
