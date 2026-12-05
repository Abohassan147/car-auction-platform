CREATE TYPE "public"."fraud_severity" AS ENUM('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');--> statement-breakpoint
CREATE TYPE "public"."fraud_signal_status" AS ENUM('OPEN', 'CONFIRMED', 'DISMISSED');--> statement-breakpoint
CREATE TYPE "public"."fraud_signal_type" AS ENUM('SELLER_BIDDER_LINK', 'LINKED_BIDDERS', 'SHILL_BIDDING_RISK', 'SUSPICIOUS_BIDDING_PATTERN', 'MANY_ACCOUNTS_ONE_DEVICE');--> statement-breakpoint
CREATE TYPE "public"."trace_kind" AS ENUM('ip', 'device');--> statement-breakpoint
CREATE TABLE "account_traces" (
	"user_id" uuid NOT NULL,
	"kind" "trace_kind" NOT NULL,
	"value" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_traces_user_id_kind_value_pk" PRIMARY KEY("user_id","kind","value")
);
--> statement-breakpoint
CREATE TABLE "auction_risk_checks" (
	"auction_id" uuid PRIMARY KEY NOT NULL,
	"bids_count" integer NOT NULL,
	"closed" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fraud_signal_users" (
	"signal_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "fraud_signal_users_signal_id_user_id_pk" PRIMARY KEY("signal_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "fraud_signals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" "fraud_signal_type" NOT NULL,
	"severity" "fraud_severity" NOT NULL,
	"status" "fraud_signal_status" DEFAULT 'OPEN' NOT NULL,
	"auction_id" uuid,
	"dedupe_key" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"resolution_note" text
);
--> statement-breakpoint
ALTER TABLE "account_traces" ADD CONSTRAINT "account_traces_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auction_risk_checks" ADD CONSTRAINT "auction_risk_checks_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_signal_users" ADD CONSTRAINT "fraud_signal_users_signal_id_fraud_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."fraud_signals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_signal_users" ADD CONSTRAINT "fraud_signal_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_signals" ADD CONSTRAINT "fraud_signals_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fraud_signals" ADD CONSTRAINT "fraud_signals_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_traces_value_idx" ON "account_traces" USING btree ("kind","value");--> statement-breakpoint
CREATE INDEX "account_traces_last_seen_at_idx" ON "account_traces" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "fraud_signal_users_user_id_idx" ON "fraud_signal_users" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fraud_signals_dedupe_key" ON "fraud_signals" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "fraud_signals_status_created_at_idx" ON "fraud_signals" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "fraud_signals_auction_id_idx" ON "fraud_signals" USING btree ("auction_id");