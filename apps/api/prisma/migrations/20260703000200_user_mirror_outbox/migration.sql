CREATE TABLE "user_mirror_outbox" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL DEFAULT 'user.updated',
  "idempotency_key" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "source_updated_at" TIMESTAMP(3),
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

  CONSTRAINT "user_mirror_outbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_mirror_outbox_idempotency_key_key"
  ON "user_mirror_outbox"("idempotency_key");

CREATE INDEX "user_mirror_outbox_user_id_source_updated_at_idx"
  ON "user_mirror_outbox"("user_id", "source_updated_at");

CREATE INDEX "user_mirror_outbox_status_next_run_at_idx"
  ON "user_mirror_outbox"("status", "next_run_at");

CREATE INDEX "user_mirror_outbox_status_locked_at_idx"
  ON "user_mirror_outbox"("status", "locked_at");
