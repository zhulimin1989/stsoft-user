BEGIN;
SET LOCAL lock_timeout = '5s';

-- Preserve the accepted Owner phone for review-authorized display. The API
-- encrypts this value before persistence; existing rows remain nullable and
-- use the unchanged current Owner phone only when its blind index still matches.
ALTER TABLE "enterprise_admin_creation_requests"
ADD COLUMN "owner_phone_ciphertext" TEXT;

COMMIT;
