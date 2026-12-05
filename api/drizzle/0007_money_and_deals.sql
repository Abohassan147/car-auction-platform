CREATE TYPE "public"."deal_outcome" AS ENUM('confirmed', 'confirmed_by_deadline', 'admin_completed', 'buyer_cancelled', 'seller_cancelled', 'buyer_fault', 'seller_fault', 'no_fault', 'expired', 'offer_declined', 'offer_expired');--> statement-breakpoint
CREATE TYPE "public"."deal_state" AS ENUM('offered', 'pending', 'disputed', 'completed', 'cancelled', 'declined');--> statement-breakpoint
CREATE TYPE "public"."deposit_hold_status" AS ENUM('pending', 'held', 'captured', 'released', 'failed');--> statement-breakpoint
CREATE TYPE "public"."fee_kind" AS ENUM('buyer_commission', 'seller_commission', 'buyer_cancellation', 'seller_cancellation', 'featured_listing');--> statement-breakpoint
CREATE TYPE "public"."fee_status" AS ENUM('pending', 'paid', 'failed', 'waived');--> statement-breakpoint
CREATE TABLE "deals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auction_id" uuid NOT NULL,
	"seller_user_id" uuid NOT NULL,
	"buyer_user_id" uuid NOT NULL,
	"bid_id" uuid,
	"price_agorot" bigint NOT NULL,
	"state" "deal_state" DEFAULT 'pending' NOT NULL,
	"second_chance" boolean DEFAULT false NOT NULL,
	"deposit_hold_id" uuid,
	"buyer_confirmed_at" timestamp with time zone,
	"seller_confirmed_at" timestamp with time zone,
	"deadline_at" timestamp with time zone NOT NULL,
	"reported_by" uuid,
	"report_reason" text,
	"reported_at" timestamp with time zone,
	"outcome" "deal_outcome",
	"closed_at" timestamp with time zone,
	"resolved_by" uuid,
	"resolution_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deals_price_positive" CHECK ("deals"."price_agorot" > 0),
	CONSTRAINT "deals_two_parties" CHECK ("deals"."buyer_user_id" <> "deals"."seller_user_id")
);
--> statement-breakpoint
CREATE TABLE "deposit_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auction_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"payment_method_id" uuid NOT NULL,
	"amount_agorot" bigint NOT NULL,
	"status" "deposit_hold_status" DEFAULT 'pending' NOT NULL,
	"provider_ref" text,
	"captured_agorot" bigint DEFAULT 0 NOT NULL,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deposit_holds_amount_positive" CHECK ("deposit_holds"."amount_agorot" > 0),
	CONSTRAINT "deposit_holds_captured_within" CHECK ("deposit_holds"."captured_agorot" >= 0 and "deposit_holds"."captured_agorot" <= "deposit_holds"."amount_agorot")
);
--> statement-breakpoint
CREATE TABLE "fees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" "fee_kind" NOT NULL,
	"deal_id" uuid,
	"auction_id" uuid,
	"amount_agorot" bigint NOT NULL,
	"status" "fee_status" DEFAULT 'pending' NOT NULL,
	"hold_id" uuid,
	"collected_agorot" bigint DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	CONSTRAINT "fees_amount_positive" CHECK ("fees"."amount_agorot" > 0),
	CONSTRAINT "fees_collected_within" CHECK ("fees"."collected_agorot" >= 0 and "fees"."collected_agorot" <= "fees"."amount_agorot")
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" bigserial NOT NULL,
	"fee_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"description" text NOT NULL,
	"net_agorot" bigint NOT NULL,
	"vat_agorot" bigint NOT NULL,
	"total_agorot" bigint NOT NULL,
	"vat_bps" integer NOT NULL,
	"external_ref" text,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_parts_add_up" CHECK ("invoices"."net_agorot" + "invoices"."vat_agorot" = "invoices"."total_agorot")
);
--> statement-breakpoint
CREATE TABLE "payment_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"token" text NOT NULL,
	"brand" text NOT NULL,
	"last4" text NOT NULL,
	"exp_month" smallint NOT NULL,
	"exp_year" smallint NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "strikes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"deal_id" uuid NOT NULL,
	"reason" "deal_outcome" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "auctions" ADD COLUMN "featured_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_bid_id_bids_id_fk" FOREIGN KEY ("bid_id") REFERENCES "public"."bids"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_deposit_hold_id_deposit_holds_id_fk" FOREIGN KEY ("deposit_hold_id") REFERENCES "public"."deposit_holds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_reported_by_users_id_fk" FOREIGN KEY ("reported_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposit_holds" ADD CONSTRAINT "deposit_holds_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposit_holds" ADD CONSTRAINT "deposit_holds_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposit_holds" ADD CONSTRAINT "deposit_holds_payment_method_id_payment_methods_id_fk" FOREIGN KEY ("payment_method_id") REFERENCES "public"."payment_methods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fees" ADD CONSTRAINT "fees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fees" ADD CONSTRAINT "fees_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fees" ADD CONSTRAINT "fees_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fees" ADD CONSTRAINT "fees_hold_id_deposit_holds_id_fk" FOREIGN KEY ("hold_id") REFERENCES "public"."deposit_holds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_fee_id_fees_id_fk" FOREIGN KEY ("fee_id") REFERENCES "public"."fees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strikes" ADD CONSTRAINT "strikes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strikes" ADD CONSTRAINT "strikes_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deals_one_open_per_auction" ON "deals" USING btree ("auction_id") WHERE "deals"."state" in ('offered', 'pending', 'disputed');--> statement-breakpoint
CREATE INDEX "deals_state_deadline_idx" ON "deals" USING btree ("state","deadline_at");--> statement-breakpoint
CREATE INDEX "deals_buyer_user_id_idx" ON "deals" USING btree ("buyer_user_id");--> statement-breakpoint
CREATE INDEX "deals_seller_user_id_idx" ON "deals" USING btree ("seller_user_id");--> statement-breakpoint
CREATE INDEX "deals_auction_id_idx" ON "deals" USING btree ("auction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deposit_holds_one_active" ON "deposit_holds" USING btree ("auction_id","user_id") WHERE "deposit_holds"."status" in ('pending', 'held');--> statement-breakpoint
CREATE INDEX "deposit_holds_status_idx" ON "deposit_holds" USING btree ("status");--> statement-breakpoint
CREATE INDEX "deposit_holds_user_id_idx" ON "deposit_holds" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fees_deal_kind_key" ON "fees" USING btree ("deal_id","kind") WHERE "fees"."deal_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "fees_auction_kind_key" ON "fees" USING btree ("auction_id","kind") WHERE "fees"."deal_id" is null and "fees"."auction_id" is not null;--> statement-breakpoint
CREATE INDEX "fees_status_next_attempt_idx" ON "fees" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "fees_user_id_idx" ON "fees" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_number_key" ON "invoices" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_fee_id_key" ON "invoices" USING btree ("fee_id");--> statement-breakpoint
CREATE INDEX "invoices_user_id_idx" ON "invoices" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_methods_token_key" ON "payment_methods" USING btree ("provider","token");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_methods_one_default_per_user" ON "payment_methods" USING btree ("user_id") WHERE "payment_methods"."is_default" and "payment_methods"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "payment_methods_user_id_idx" ON "payment_methods" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "strikes_deal_user_key" ON "strikes" USING btree ("deal_id","user_id");--> statement-breakpoint
CREATE INDEX "strikes_user_id_idx" ON "strikes" USING btree ("user_id");