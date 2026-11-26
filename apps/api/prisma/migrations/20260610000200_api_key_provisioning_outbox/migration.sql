-- API Key lifecycle is now provisioned through billing instead of directly
-- synchronizing runtime state from user-api.

ALTER TABLE "api_keys"
  ADD COLUMN IF NOT EXISTS "provisioning_status" TEXT NOT NULL DEFAULT 'PROVISIONING',
  ADD COLUMN IF NOT EXISTS "provisioning_error" TEXT,
  ADD COLUMN IF NOT EXISTS "billing_mirrored_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "activated_at" TIMESTAMP(3);

UPDATE "api_keys"
SET
  "provisioning_status" = CASE
    WHEN "deleted_at" IS NOT NULL THEN 'REVOKED'
    WHEN "is_active" = true THEN 'ACTIVE'
    ELSE 'SUSPENDED'
  END,
  "billing_mirrored_at" = COALESCE("billing_mirrored_at", "created_at"),
  "activated_at" = CASE
    WHEN "is_active" = true THEN COALESCE("activated_at", "created_at")
    ELSE "activated_at"
  END
WHERE "provisioning_status" = 'PROVISIONING';

CREATE INDEX IF NOT EXISTS "api_keys_provisioning_status_idx"
  ON "api_keys"("provisioning_status");

CREATE TABLE IF NOT EXISTS "api_key_provisioning_outbox" (
  "id" TEXT NOT NULL,
  "api_key_id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 8,
  "next_run_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "last_error" TEXT,
  "processed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "api_key_provisioning_outbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "api_key_provisioning_outbox_idempotency_key_key"
  ON "api_key_provisioning_outbox"("idempotency_key");

CREATE INDEX IF NOT EXISTS "api_key_provisioning_outbox_api_key_id_idx"
  ON "api_key_provisioning_outbox"("api_key_id");

CREATE INDEX IF NOT EXISTS "api_key_provisioning_outbox_status_next_run_at_idx"
  ON "api_key_provisioning_outbox"("status", "next_run_at");

CREATE INDEX IF NOT EXISTS "api_key_provisioning_outbox_event_type_api_key_id_idx"
  ON "api_key_provisioning_outbox"("event_type", "api_key_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'api_key_provisioning_outbox_api_key_id_fkey'
  ) THEN
    ALTER TABLE "api_key_provisioning_outbox"
      ADD CONSTRAINT "api_key_provisioning_outbox_api_key_id_fkey"
      FOREIGN KEY ("api_key_id") REFERENCES "api_keys"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
