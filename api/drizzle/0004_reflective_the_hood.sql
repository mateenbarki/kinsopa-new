CREATE TYPE "public"."media_object_ref_state" AS ENUM('held', 'released');--> statement-breakpoint
CREATE TYPE "public"."media_object_state" AS ENUM('stored', 'deleting', 'deleted', 'failed');--> statement-breakpoint
CREATE TABLE "media_object_refs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"object_id" uuid NOT NULL,
	"publish_job_id" uuid NOT NULL,
	"variant_id" uuid,
	"platform" "platform",
	"state" "media_object_ref_state" DEFAULT 'held' NOT NULL,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"asset_id" uuid,
	"post_id" uuid,
	"job_id" uuid,
	"key" text NOT NULL,
	"profile" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"state" "media_object_state" DEFAULT 'stored' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"last_error" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_object_refs" ADD CONSTRAINT "media_object_refs_object_id_media_objects_id_fk" FOREIGN KEY ("object_id") REFERENCES "public"."media_objects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_object_refs" ADD CONSTRAINT "media_object_refs_publish_job_id_publish_jobs_id_fk" FOREIGN KEY ("publish_job_id") REFERENCES "public"."publish_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "media_object_refs_object_job_uq" ON "media_object_refs" USING btree ("object_id","publish_job_id");--> statement-breakpoint
CREATE INDEX "media_object_refs_job_idx" ON "media_object_refs" USING btree ("publish_job_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "media_objects_key_uq" ON "media_objects" USING btree ("key");--> statement-breakpoint
CREATE INDEX "media_objects_state_idx" ON "media_objects" USING btree ("state","next_attempt_at");--> statement-breakpoint
CREATE INDEX "media_objects_workspace_idx" ON "media_objects" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "media_objects_post_idx" ON "media_objects" USING btree ("post_id");