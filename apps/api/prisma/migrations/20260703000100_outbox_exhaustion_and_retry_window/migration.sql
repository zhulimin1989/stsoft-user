UPDATE "api_key_provisioning_outbox"
SET "status" = 'EXHAUSTED',
    "processed_at" = COALESCE("processed_at", NOW())
WHERE "status" = 'FAILED'
  AND "attempts" >= "max_attempts";

UPDATE "onboarding_provisioning_outbox"
SET "status" = 'EXHAUSTED',
    "processed_at" = COALESCE("processed_at", NOW())
WHERE "status" = 'FAILED'
  AND "attempts" >= "max_attempts";

UPDATE "api_key_provisioning_outbox"
SET "max_attempts" = 24
WHERE "status" IN ('PENDING', 'FAILED', 'PROCESSING')
  AND "max_attempts" < 24;

ALTER TABLE "api_key_provisioning_outbox"
  ALTER COLUMN "max_attempts" SET DEFAULT 24;
