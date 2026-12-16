ALTER TYPE "public"."fraud_signal_type" ADD VALUE 'SHARED_IDENTITY';--> statement-breakpoint
ALTER TYPE "public"."trace_kind" ADD VALUE 'business';--> statement-breakpoint
ALTER TYPE "public"."trace_kind" ADD VALUE 'document';--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "content_hash" text;