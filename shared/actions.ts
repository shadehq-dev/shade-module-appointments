/** The plugin's permission names, each with its classes (decision 0050; none of them has any), registered at runtime by the loader (manifest `permissions`). */
export const APPOINTMENTS_ACTIONS = {
  'appointments.read': [],
  'appointments.manage': []
} as const

declare module '@shadestack/plugin-sdk/shared' {
  interface ActionRegistry {
    'appointments.read': true
    'appointments.manage': true
  }
}
