BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "enterprise_admin_license_uploads"
  ADD COLUMN "write_owner" TEXT,
  ADD COLUMN "write_lease_until" TIMESTAMP(3),
  ADD COLUMN "cleanup_owner" TEXT,
  ADD COLUMN "cleanup_lease_until" TIMESTAMP(3),
  ADD COLUMN "cleanup_due_at" TIMESTAMP(3);
ALTER TABLE "enterprise_admin_license_uploads"
  ADD CONSTRAINT "enterprise_admin_upload_lease_pair_ck" CHECK (
    (write_owner IS NULL) = (write_lease_until IS NULL)
    AND (cleanup_owner IS NULL) = (cleanup_lease_until IS NULL)
    AND (status <> 'CONSUMED' OR (write_owner IS NULL AND cleanup_owner IS NULL))
  );
CREATE INDEX "enterprise_admin_license_uploads_status_cleanup_due_at_idx"
  ON "enterprise_admin_license_uploads"("status", "cleanup_due_at");
ALTER TABLE "enterprise_admin_creation_events"
  ADD COLUMN "dedup_key" VARCHAR(64), ADD COLUMN "fingerprint" VARCHAR(64);
CREATE UNIQUE INDEX "enterprise_admin_creation_events_dedup_key_key" ON "enterprise_admin_creation_events"("dedup_key");
ALTER TABLE "enterprise_admin_creation_events"
  ADD CONSTRAINT "enterprise_admin_event_dedup_pair_ck" CHECK (
    (dedup_key IS NULL AND fingerprint IS NULL)
    OR (dedup_key IS NOT NULL AND fingerprint IS NOT NULL
      AND dedup_key ~ '^[0-9a-f]{64}$' AND fingerprint ~ '^[0-9a-f]{64}$')
  );
COMMIT;
