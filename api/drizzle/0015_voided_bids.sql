CREATE TABLE "voided_bids" (
	"id" uuid PRIMARY KEY NOT NULL,
	"auction_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"amount_agorot" bigint NOT NULL,
	"source" "bid_source" NOT NULL,
	"placed_at" timestamp with time zone NOT NULL,
	"voided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "voided_bids" ADD CONSTRAINT "voided_bids_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voided_bids" ADD CONSTRAINT "voided_bids_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voided_bids_auction_id_idx" ON "voided_bids" USING btree ("auction_id");--> statement-breakpoint
CREATE INDEX "voided_bids_user_id_idx" ON "voided_bids" USING btree ("user_id");