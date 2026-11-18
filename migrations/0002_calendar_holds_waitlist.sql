CREATE TABLE "appointments_calendar" (
	"key" text PRIMARY KEY NOT NULL,
	"slot_minutes" integer DEFAULT 30 NOT NULL,
	"capacity" integer DEFAULT 1 NOT NULL,
	"buffer_minutes" integer DEFAULT 0 NOT NULL,
	"notice_minutes" integer DEFAULT 120 NOT NULL,
	"days_ahead" integer DEFAULT 60 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointments_calendar_check" CHECK ("appointments_calendar"."slot_minutes" between 5 and 480 and "appointments_calendar"."capacity" between 1 and 100 and "appointments_calendar"."buffer_minutes" between 0 and 240 and "appointments_calendar"."notice_minutes" between 0 and 43200 and "appointments_calendar"."days_ahead" between 1 and 365)
);
--> statement-breakpoint
ALTER TABLE "appointments_bookings" DROP CONSTRAINT "appointments_bookings_booked_check";--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD COLUMN "hold_id" uuid;--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD COLUMN "claim_id" uuid;--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD CONSTRAINT "appointments_bookings_booked_check" CHECK ("appointments_bookings"."status" in ('pending', 'waiting') or "appointments_bookings"."hold_id" is not null);