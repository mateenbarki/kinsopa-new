ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_workspace_id_workspaces_id_fk";
--> statement-breakpoint
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_plan_id_plans_id_fk";
--> statement-breakpoint
DROP INDEX "subscriptions_workspace_uq";--> statement-breakpoint
ALTER TABLE "plans" DROP COLUMN "publishes_per_month";--> statement-breakpoint
ALTER TABLE "subscriptions" DROP COLUMN "workspace_id";--> statement-breakpoint
ALTER TABLE "subscriptions" DROP COLUMN "plan_id";--> statement-breakpoint
ALTER TABLE "workspaces" DROP COLUMN "plan_key";