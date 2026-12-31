CREATE TABLE "subscription_formats" (
	"subscription_id" integer NOT NULL,
	"format_id" integer NOT NULL,
	CONSTRAINT "subscription_formats_subscription_id_format_id_pk" PRIMARY KEY("subscription_id","format_id")
);
--> statement-breakpoint
CREATE TABLE "subscription_prices" (
	"subscription_id" integer NOT NULL,
	"from_date" date NOT NULL,
	"monthly_pence" integer NOT NULL,
	"estimated" boolean DEFAULT false NOT NULL,
	CONSTRAINT "subscription_prices_subscription_id_from_date_pk" PRIMARY KEY("subscription_id","from_date")
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"bundle" text,
	"role" text DEFAULT 'service' NOT NULL,
	"ended_on" date,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subscription_formats" ADD CONSTRAINT "subscription_formats_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_formats" ADD CONSTRAINT "subscription_formats_format_id_viewing_formats_id_fk" FOREIGN KEY ("format_id") REFERENCES "public"."viewing_formats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_prices" ADD CONSTRAINT "subscription_prices_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;