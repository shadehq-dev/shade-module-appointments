# Changelog

`@shadestack/appointments-client` is released with the appointments plugin, at the plugin's version.

## 0.1.0

The first release, for the appointments plugin 0.1.0 and the frontend kit `^0.1.0`.

- Typed route functions for the visitor routes: `listSlots`, `book`, `joinWaitlist`, `listMyAppointments`,
  `cancelMyAppointment`, `getMyReminders` and `setMyReminders`.
- `createBooking()`: a booking form as a store, with `load`, `earlier`, `later`, `chooseService`, `chooseLocation`,
  `choose`, `book` and `joinWaitlist` (SHADE's spam fields sent), the full times to wait for in `slots.full`, and
  live free times over `/slots/live` with `live`.
- `createMyAppointments()` (`load`, `cancel`) and `createReminderChoice()` (`load`, `choose`) for a signed-in visitor.
- The visitor error texts in English and Dutch: `locales/en.json`, `locales/nl.json`.
