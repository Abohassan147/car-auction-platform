CREATE TYPE "public"."auction_status" AS ENUM('upcoming', 'live', 'paused', 'ended', 'sold', 'draft', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."bid_outcome" AS ENUM('accepted', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."car_status" AS ENUM('available', 'sold');--> statement-breakpoint
CREATE TYPE "public"."deal_status" AS ENUM('pending', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."language_code" AS ENUM('en', 'he', 'ar');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('user', 'dealer', 'admin');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('ACTIVE', 'LIMITED', 'UNDER_REVIEW', 'SUSPENDED', 'BANNED');--> statement-breakpoint
CREATE TABLE "auctions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"car_id" uuid NOT NULL,
	"seller_user_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"start_price_agorot" bigint NOT NULL,
	"current_price_agorot" bigint,
	"reserve_price_agorot" bigint,
	"buy_now_price_agorot" bigint,
	"status" "auction_status" DEFAULT 'upcoming' NOT NULL,
	"is_suspended" boolean DEFAULT false NOT NULL,
	"suspension_reason" text,
	"bids_count" integer DEFAULT 0 NOT NULL,
	"winner_bid_id" uuid,
	"winner_user_id" uuid,
	"anti_sniping_extensions" integer DEFAULT 0 NOT NULL,
	"anti_sniping_last_triggered_at" timestamp with time zone,
	"deal_status" "deal_status",
	"media" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auctions_ends_after_starts" CHECK ("auctions"."ends_at" > "auctions"."starts_at"),
	CONSTRAINT "auctions_start_price_positive" CHECK ("auctions"."start_price_agorot" > 0),
	CONSTRAINT "auctions_current_price_positive" CHECK ("auctions"."current_price_agorot" is null or "auctions"."current_price_agorot" > 0),
	CONSTRAINT "auctions_reserve_price_positive" CHECK ("auctions"."reserve_price_agorot" is null or "auctions"."reserve_price_agorot" > 0),
	CONSTRAINT "auctions_buy_now_price_positive" CHECK ("auctions"."buy_now_price_agorot" is null or "auctions"."buy_now_price_agorot" > 0),
	CONSTRAINT "auctions_bids_count_non_negative" CHECK ("auctions"."bids_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "bid_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"auction_id" uuid,
	"user_id" uuid,
	"bid_id" uuid,
	"amount_agorot" bigint,
	"outcome" "bid_outcome" NOT NULL,
	"reason" text,
	"ip" text,
	"user_agent" text,
	"device_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bids" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auction_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"amount_agorot" bigint NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bids_amount_positive" CHECK ("bids"."amount_agorot" > 0),
	CONSTRAINT "bids_amount_whole_shekels" CHECK ("bids"."amount_agorot" % 100 = 0)
);
--> statement-breakpoint
CREATE TABLE "cars" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plate_number" text NOT NULL,
	"vin" text,
	"make" text NOT NULL,
	"model" text NOT NULL,
	"year" smallint NOT NULL,
	"mileage" integer DEFAULT 0 NOT NULL,
	"hand" smallint,
	"color" text,
	"fuel_type" text,
	"kinuy_mishari" text,
	"description" text DEFAULT '' NOT NULL,
	"images" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"category_id" uuid NOT NULL,
	"status" "car_status" DEFAULT 'available' NOT NULL,
	"is_damaged" boolean DEFAULT false NOT NULL,
	"gov_ownership" text,
	"gov_license_valid_until" text,
	"government_verified" boolean DEFAULT false NOT NULL,
	"government_verified_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"topic" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "system_config" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"auctions_paused" boolean DEFAULT false NOT NULL,
	"maintenance_mode" boolean DEFAULT false NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "system_config_singleton" CHECK ("system_config"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"is_email_verified" boolean DEFAULT false NOT NULL,
	"is_phone_verified" boolean DEFAULT false NOT NULL,
	"preferred_language" "language_code" DEFAULT 'he' NOT NULL,
	"role" "user_role" DEFAULT 'user' NOT NULL,
	"status" "user_status" DEFAULT 'ACTIVE' NOT NULL,
	"status_reason" text,
	"password_hash" text,
	"token_version" integer DEFAULT 0 NOT NULL,
	"risk_score" integer DEFAULT 0 NOT NULL,
	"unverified_expires_at" timestamp with time zone,
	"notifications_seen_at" timestamp with time zone,
	"profile_picture_key" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_lowercase" CHECK ("users"."email" = lower("users"."email"))
);
--> statement-breakpoint
ALTER TABLE "auctions" ADD CONSTRAINT "auctions_car_id_cars_id_fk" FOREIGN KEY ("car_id") REFERENCES "public"."cars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auctions" ADD CONSTRAINT "auctions_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auctions" ADD CONSTRAINT "auctions_winner_user_id_users_id_fk" FOREIGN KEY ("winner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bids" ADD CONSTRAINT "bids_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bids" ADD CONSTRAINT "bids_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cars" ADD CONSTRAINT "cars_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cars" ADD CONSTRAINT "cars_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_config" ADD CONSTRAINT "system_config_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "auctions_one_active_per_car" ON "auctions" USING btree ("car_id") WHERE "auctions"."status" not in ('ended', 'sold', 'cancelled');--> statement-breakpoint
CREATE INDEX "auctions_status_ends_at_idx" ON "auctions" USING btree ("status","ends_at");--> statement-breakpoint
CREATE INDEX "auctions_status_starts_at_idx" ON "auctions" USING btree ("status","starts_at");--> statement-breakpoint
CREATE INDEX "auctions_seller_user_id_idx" ON "auctions" USING btree ("seller_user_id");--> statement-breakpoint
CREATE INDEX "auctions_winner_user_id_idx" ON "auctions" USING btree ("winner_user_id");--> statement-breakpoint
CREATE INDEX "bid_events_auction_id_idx" ON "bid_events" USING btree ("auction_id","created_at");--> statement-breakpoint
CREATE INDEX "bid_events_user_id_idx" ON "bid_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "bid_events_ip_idx" ON "bid_events" USING btree ("ip");--> statement-breakpoint
CREATE INDEX "bid_events_device_id_idx" ON "bid_events" USING btree ("device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bids_auction_amount_key" ON "bids" USING btree ("auction_id","amount_agorot");--> statement-breakpoint
CREATE UNIQUE INDEX "bids_user_idempotency_key" ON "bids" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "bids_auction_created_at_idx" ON "bids" USING btree ("auction_id","created_at");--> statement-breakpoint
CREATE INDEX "bids_user_created_at_idx" ON "bids" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cars_plate_number_key" ON "cars" USING btree ("plate_number");--> statement-breakpoint
CREATE INDEX "cars_category_id_idx" ON "cars" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "cars_created_by_idx" ON "cars" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_slug_key" ON "categories" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "outbox" USING btree ("id") WHERE "outbox"."published_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_key" ON "users" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "users_phone_key" ON "users" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "users_created_at_idx" ON "users" USING btree ("created_at");