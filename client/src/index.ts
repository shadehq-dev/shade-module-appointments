/*
 * The appointments plugin for any frontend, without the website plugin: a typed function per visitor route, and stores
 * (state plus actions, the `subscribe`/`getSnapshot` contract of `@shadestack/client/store`) for a booking form, a
 * visitor's own appointments and their reminders. The error texts are in `./locales/en.json` and `./locales/nl.json`.
 */
export { cancelMyAppointment, book, getMyReminders, joinWaitlist, listMyAppointments, listSlots, setMyReminders } from './routes.ts'
export type { RouteOptions } from './routes.ts'
export { createBooking } from './booking.ts'
export type { Booking, BookingData, BookingDetails, BookingOptions, BookingState } from './booking.ts'
export { createMyAppointments } from './my-appointments.ts'
export type { MyAppointments, MyAppointmentsData, MyAppointmentsState } from './my-appointments.ts'
export { createReminderChoice } from './reminders.ts'
export type { ReminderChoice, ReminderChoiceData, ReminderChoiceState } from './reminders.ts'
export type { StoreError } from './errors.ts'
export type { BookInput, MoneyAmount, MyAppointment, MyAppointmentsAnswer, MyRemindersAnswer, OkAnswer, ReminderMethod, SlotsAnswer, SlotsQuery, SlotsService } from './types.ts'
