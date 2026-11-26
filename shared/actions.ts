/** The plugin's permission names, each with its classes (decision 0010; none of them has any), registered at runtime by the loader (manifest `permissions`). */
export const APPOINTMENTS_ACTIONS = {
  'appointments.read': [],
  'appointments.manage': [],
  /** Read times and places through the AI's tools (BK6): never a visitor's name, address, phone number or note. */
  'appointments.ai.read': []
} as const

declare module '@shadestack/plugin-sdk/shared' {
  interface ActionRegistry {
    'appointments.read': true
    'appointments.manage': true
    'appointments.ai.read': true
  }
}
