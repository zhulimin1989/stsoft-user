CREATE TABLE "workspace_mirror_outbox" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL DEFAULT 'workspace_member.updated',
  "idempotency_key" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 24,
  "next_run_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "claimed_by" TEXT,
  "last_error" TEXT,
  "processed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "workspace_mirror_outbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "workspace_mirror_outbox_idempotency_key_key"
  ON "workspace_mirror_outbox"("idempotency_key");

CREATE INDEX "workspace_mirror_outbox_tenant_id_user_id_created_at_idx"
  ON "workspace_mirror_outbox"("tenant_id", "user_id", "created_at");

CREATE INDEX "workspace_mirror_outbox_status_next_run_at_idx"
  ON "workspace_mirror_outbox"("status", "next_run_at");

CREATE INDEX "workspace_mirror_outbox_status_locked_at_idx"
  ON "workspace_mirror_outbox"("status", "locked_at");

CREATE INDEX "workspace_mirror_outbox_event_type_tenant_id_user_id_idx"
  ON "workspace_mirror_outbox"("event_type", "tenant_id", "user_id");
