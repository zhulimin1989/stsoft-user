-- Enterprise account subject grouping key on console tenants.
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "billing_account_id" TEXT;

CREATE INDEX IF NOT EXISTS "tenants_billing_account_id_idx" ON "tenants"("billing_account_id");

-- Backfill from enterprise provisioning (root workspace per verification).
UPDATE "tenants" AS t
SET "billing_account_id" = p."billing_account_id"
FROM "enterprise_account_provisionings" AS p
WHERE p."tenant_id" = t."id"
  AND p."billing_account_id" IS NOT NULL
  AND t."type" = 'enterprise'
  AND t."billing_account_id" IS NULL;
