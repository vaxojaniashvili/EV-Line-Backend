CREATE TABLE "balance_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"rental_id" uuid,
	"fine_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"driver_id" uuid NOT NULL,
	"plate" text NOT NULL,
	"violation" text NOT NULL,
	"amount" integer NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone,
	"photos" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"paid_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "taxi_earnings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"import_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"orders" integer,
	"net_tetri" integer NOT NULL,
	"commission_tetri" integer NOT NULL,
	"cash_tetri" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "taxi_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"received_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "auto_pay" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "balance_payments" ADD CONSTRAINT "balance_payments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balance_payments" ADD CONSTRAINT "balance_payments_rental_id_rentals_id_fk" FOREIGN KEY ("rental_id") REFERENCES "public"."rentals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balance_payments" ADD CONSTRAINT "balance_payments_fine_id_fines_id_fk" FOREIGN KEY ("fine_id") REFERENCES "public"."fines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fines" ADD CONSTRAINT "fines_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxi_earnings" ADD CONSTRAINT "taxi_earnings_import_id_taxi_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."taxi_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxi_earnings" ADD CONSTRAINT "taxi_earnings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "balance_payments_user_id_index" ON "balance_payments" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "balance_payments_rental_id_index" ON "balance_payments" USING btree ("rental_id");--> statement-breakpoint
CREATE UNIQUE INDEX "balance_payments_fine_id_index" ON "balance_payments" USING btree ("fine_id");--> statement-breakpoint
CREATE INDEX "fines_driver_id_index" ON "fines" USING btree ("driver_id");--> statement-breakpoint
CREATE INDEX "fines_created_at_index" ON "fines" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "taxi_earnings_import_id_user_id_index" ON "taxi_earnings" USING btree ("import_id","user_id");--> statement-breakpoint
CREATE INDEX "taxi_earnings_user_id_index" ON "taxi_earnings" USING btree ("user_id");