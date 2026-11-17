-- Every table of the appointments plugin, from scratch: generated from the tables in code when its migrations were
-- squashed into one baseline (SHADE's batch K0, 17 November 2026; until 0.1.0 there are no live instances, and the
-- history is squashed again just before it). A database migrated by the earlier history is refused.
CREATE TABLE "appointments_bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid,
	"location_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"locale" text,
	"status" text DEFAULT 'confirmed' NOT NULL,
	"ip_hash" text,
	"consent" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"canceled_at" timestamp with time zone,
	CONSTRAINT "appointments_bookings_canceled_check" CHECK ("appointments_bookings"."status" <> 'canceled' or "appointments_bookings"."canceled_at" is not null),
	CONSTRAINT "appointments_bookings_booked_check" CHECK ("appointments_bookings"."status" = 'pending' or "appointments_bookings"."booking_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "appointments_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD CONSTRAINT "appointments_bookings_location_id_appointments_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."appointments_locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointments_bookings_starts_at_idx" ON "appointments_bookings" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "appointments_bookings_location_id_idx" ON "appointments_bookings" USING btree ("location_id");--> statement-breakpoint
CREATE INDEX "appointments_bookings_email_idx" ON "appointments_bookings" USING btree (lower("email"));