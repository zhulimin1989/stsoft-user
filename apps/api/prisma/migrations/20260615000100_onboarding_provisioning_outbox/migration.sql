CREATE TABLE IF NOT EXISTS "onboarding_provisioning_outbox" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "step" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'register_free',
  "idempotency_key" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 12,
  "next_run_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "claimed_by" TEXT,
  "last_error" TEXT,
  "processed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "onboarding_provisioning_outbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "onboarding_provisioning_outbox_idempotency_key_key"
  ON "onboarding_provisioning_outbox"("idempotency_key");

CREATE INDEX IF NOT EXISTS "onboarding_provisioning_outbox_user_id_step_idx"
  ON "onboarding_provisioning_outbox"("user_id", "step");

CREATE INDEX IF NOT EXISTS "onboarding_provisioning_outbox_status_next_run_at_idx"
  ON "onboarding_provisioning_outbox"("status", "next_run_at");

CREATE INDEX IF NOT EXISTS "onboarding_provisioning_outbox_status_locked_at_idx"
  ON "onboarding_provisioning_outbox"("status", "locked_at");
