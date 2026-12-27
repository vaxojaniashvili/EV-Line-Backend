DROP INDEX "cars_plate_index";--> statement-breakpoint
ALTER TABLE "cars" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "blocked_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "cars_plate_index" ON "cars" USING btree ("plate") WHERE "cars"."status" <> 'rejected' and "cars"."deleted_at" is null;