-- Make API Key provisioning jobs immutable and ordered.
--
-- Each user-side API Key lifecycle change gets a monotonically increasing
-- sequence. Workers may retry stale PROCESSING jobs, but only the current
-- sequence is allowed to update the local API Key provisioning state.

ALTER TABLE "api_keys"
  ADD COLUMN IF NOT EXISTS "provisioning_sequence" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "billing_provisioned_sequence" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "api_key_provisioning_outbox"
  ADD COLUMN IF NOT EXISTS "sequence" INTEGER,
  ADD COLUMN IF NOT EXISTS "claimed_by" TEXT;

WITH ranked AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "api_key_id"
      ORDER BY "created_at" ASC, "id" ASC
    )::INTEGER AS "sequence"
  FROM "api_key_provisioning_outbox"
)
UPDATE "api_key_provisioning_outbox" AS outbox
SET "sequence" = ranked."sequence"
FROM ranked
WHERE outbox."id" = ranked."id"
  AND outbox."sequence" IS NULL;

UPDATE "api_key_provisioning_outbox"
SET "sequence" = 1
WHERE "sequence" IS NULL;

ALTER TABLE "api_key_provisioning_outbox"
  ALTER COLUMN "sequence" SET NOT NULL;

WITH latest AS (
  SELECT
    "api_key_id",
    MAX("sequence") AS "latest_sequence",
    MAX("sequence") FILTER (WHERE "status" = 'SUCCEEDED') AS "latest_succeeded_sequence"
  FROM "api_key_provisioning_outbox"
  GROUP BY "api_key_id"
)
UPDATE "api_keys" AS key
SET
  "provisioning_sequence" = GREATEST(key."provisioning_sequence", latest."latest_sequence"),
  "billing_provisioned_sequence" = GREATEST(
    key."billing_provisioned_sequence",
    COALESCE(latest."latest_succeeded_sequence", 0)
  )
FROM latest
WHERE key."id" = latest."api_key_id";

CREATE UNIQUE INDEX IF NOT EXISTS "api_key_provisioning_outbox_api_key_id_sequence_key"
  ON "api_key_provisioning_outbox"("api_key_id", "sequence");

CREATE INDEX IF NOT EXISTS "api_key_provisioning_outbox_api_key_id_sequence_idx"
  ON "api_key_provisioning_outbox"("api_key_id", "sequence");

CREATE INDEX IF NOT EXISTS "api_key_provisioning_outbox_status_locked_at_idx"
  ON "api_key_provisioning_outbox"("status", "locked_at");
