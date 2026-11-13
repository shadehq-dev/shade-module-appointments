-- The business's locations, and where each appointment takes place: staff and managers on the site are given their
-- visitor groups for one location (SHADE decision 0011 point 13), and see and manage that location's appointments.
CREATE TABLE "appointments_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD COLUMN "location_id" uuid;--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD CONSTRAINT "appointments_bookings_location_id_appointments_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."appointments_locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointments_bookings_location_id_idx" ON "appointments_bookings" USING btree ("location_id");