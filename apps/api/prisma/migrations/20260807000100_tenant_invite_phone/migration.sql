-- Expand-only migration for phone ownership lookup and phone invitations.
--
-- Full phone numbers remain in users.phone under the existing field-encryption
-- contract. Search and invitation tables use only a dedicated keyed HMAC digest.
-- Existing rows are populated separately by the audited dry-run/apply backfill.
BEGIN;

-- The nullable column keeps this migration compatible with old API pods. New
-- pods write phone and phone_lookup_key together; old pods leave the key NULL.
ALTER TABLE "users"
  ADD COLUMN "phone_lookup_key" TEXT;

ALTER TABLE "users"
  ADD CONSTRAINT "users_phone_lookup_key_format_check"
    CHECK (
      "phone_lookup_key" IS NULL
      OR "phone_lookup_key" ~ '^[0-9a-f]{64}$'
    );

CREATE UNIQUE INDEX "users_phone_lookup_key_key"
  ON "users"("phone_lookup_key");

-- A legacy pod can update users.phone without knowing about the blind index.
-- Clear a previously populated key in that case so lookups cannot silently
-- resolve the new phone to stale ownership. A new pod changes both values in
-- the same statement and therefore retains its freshly computed key.
CREATE FUNCTION "clear_stale_user_phone_lookup_key"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."phone" IS DISTINCT FROM OLD."phone"
     AND NEW."phone_lookup_key" IS NOT DISTINCT FROM OLD."phone_lookup_key" THEN
    NEW."phone_lookup_key" := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "users_clear_stale_phone_lookup_key"
  BEFORE UPDATE OF "phone" ON "users"
  FOR EACH ROW
  EXECUTE FUNCTION "clear_stale_user_phone_lookup_key"();

-- An invitation's display name belongs to this workspace membership, not to the
-- user's platform-wide profile. Existing memberships fall back to users.nickname.
ALTER TABLE "tenant_members"
  ADD COLUMN "display_name" TEXT;

-- Existing invites are email-only, so they already satisfy the new exact-one
-- contact constraint. Phone-only invites retain only an HMAC key and a mask.
LOCK TABLE "tenant_invites" IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE "tenant_invites"
  ALTER COLUMN "email" DROP NOT NULL,
  ADD COLUMN "phone_lookup_key" TEXT,
  ADD COLUMN "phone_masked" TEXT,
  ADD CONSTRAINT "tenant_invites_exactly_one_contact_check"
    CHECK (
      (
        "email" IS NOT NULL
        AND "phone_lookup_key" IS NULL
        AND "phone_masked" IS NULL
      )
      OR
      (
        "email" IS NULL
        AND "phone_lookup_key" IS NOT NULL
        AND "phone_masked" IS NOT NULL
      )
    ),
  ADD CONSTRAINT "tenant_invites_phone_lookup_key_format_check"
    CHECK (
      "phone_lookup_key" IS NULL
      OR "phone_lookup_key" ~ '^[0-9a-f]{64}$'
    ),
  ADD CONSTRAINT "tenant_invites_phone_masked_format_check"
    CHECK (
      "phone_masked" IS NULL
      OR "phone_masked" ~ '^[0-9]{3}[*]{4}[0-9]{4}$'
    );

CREATE INDEX "tenant_invites_phone_lookup_key_idx"
  ON "tenant_invites"("phone_lookup_key");

-- Historical retries may have produced more than one pending email invite for
-- one workspace. Retain the newest and revoke the rest before adding uniqueness.
WITH ranked_pending_email_invites AS (
  SELECT
    "id",
    row_number() OVER (
      PARTITION BY "tenant_id", lower("email")
      ORDER BY "created_at" DESC, "id" DESC
    ) AS position
  FROM "tenant_invites"
  WHERE "status" = 'pending' AND "email" IS NOT NULL
)
UPDATE "tenant_invites" AS invite
SET "status" = 'revoked'
FROM ranked_pending_email_invites AS ranked
WHERE invite."id" = ranked."id" AND ranked.position > 1;

-- Prisma cannot express partial/expression unique indexes. These indexes make
-- concurrent invite creation safe while preserving accepted/revoked audit rows.
CREATE UNIQUE INDEX "tenant_invites_pending_email_unique"
  ON "tenant_invites"("tenant_id", lower("email"))
  WHERE "status" = 'pending' AND "email" IS NOT NULL;

CREATE UNIQUE INDEX "tenant_invites_pending_phone_unique"
  ON "tenant_invites"("tenant_id", "phone_lookup_key")
  WHERE "status" = 'pending' AND "phone_lookup_key" IS NOT NULL;

COMMIT;
