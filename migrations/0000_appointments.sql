-- Every table of the appointments plugin, from scratch (October 2026: its 2 migrations folded into one). Its
-- timestamp is the last old migration's, so a database that ran that one takes this as applied.
CREATE TABLE "appointments_bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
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
	"canceled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "appointments_bookings_starts_at_idx" ON "appointments_bookings" USING btree ("starts_at");