/** The plugin's permission names, registered at runtime by the loader (manifest `permissions`). */
export const APPOINTMENTS_ACTIONS = [
  'appointments.read',
  'appointments.manage'
] as const

declare module '@shadestack/plugin-sdk/shared' {
  interface ActionRegistry {
    'appointments.read': true
    'appointments.manage': true
  }
}
