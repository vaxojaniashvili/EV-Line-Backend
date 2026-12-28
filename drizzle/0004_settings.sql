CREATE TABLE "settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"promo_file_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cars" ADD COLUMN "featured_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cars" ADD COLUMN "pickup_ids" jsonb;--> statement-breakpoint
ALTER TABLE "cars" ADD COLUMN "agreed_percent" integer;--> statement-breakpoint
ALTER TABLE "chargers" ADD COLUMN "note" jsonb;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "pickup" jsonb;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "delivery_address" text;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "price_terms" jsonb;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "paid_amount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "terms_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "verifications" ADD COLUMN "confirmed_rules" jsonb;--> statement-breakpoint
UPDATE "cars" SET "featured_at" = "created_at" WHERE "featured";
