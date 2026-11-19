import type { Appointment } from '../shared/schema.ts'

/** Each appointment state's tone, for `StatusBadge` (admin patterns): one map for the appointments screen and the contact panel. */
export const APPOINTMENT_STATUS_TONES: Record<Appointment['status'], 'success' | 'neutral'> = {
  confirmed: 'success',
  canceled: 'neutral'
}
