-- A booking from the site waits for the visitor's confirmation by email (security review S5): until then it is
-- pending and holds no time in the calendar. Every other appointment holds one.
ALTER TABLE "appointments_bookings" ALTER COLUMN "booking_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD CONSTRAINT "appointments_bookings_booked_check" CHECK ("appointments_bookings"."status" = 'pending' or "appointments_bookings"."booking_id" is not null);