CREATE TABLE "appointments_services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"duration_minutes" integer NOT NULL,
	"price_amount" integer,
	"price_currency" text DEFAULT 'EUR' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointments_services_check" CHECK ("appointments_services"."duration_minutes" between 5 and 480 and "appointments_services"."duration_minutes" % 5 = 0 and ("appointments_services"."price_amount" is null or "appointments_services"."price_amount" >= 0))
);
--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD COLUMN "service_id" uuid;--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD COLUMN "price_amount" integer;--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD COLUMN "price_currency" text;--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD CONSTRAINT "appointments_bookings_service_id_appointments_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."appointments_services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointments_bookings_service_id_idx" ON "appointments_bookings" USING btree ("service_id");--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD CONSTRAINT "appointments_bookings_price_check" CHECK (("appointments_bookings"."price_amount" is null) = ("appointments_bookings"."price_currency" is null));