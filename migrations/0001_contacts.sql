-- Bookings refer to core's contact of the address given instead of keeping the address (SHADE decision 0053 point 6,
-- batch C12b, 18 November 2026); the confirm link confirms the contact.
DROP INDEX "appointments_bookings_email_idx";--> statement-breakpoint
ALTER TABLE "appointments_bookings" DROP COLUMN "email";--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD COLUMN "contact_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "appointments_bookings" ADD CONSTRAINT "appointments_bookings_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointments_bookings_contact_id_idx" ON "appointments_bookings" USING btree ("contact_id");