BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE enterprise_account_provisionings ADD COLUMN completion_verified_at TIMESTAMP(3), ADD COLUMN completion_proof JSONB;
ALTER TABLE enterprise_account_provisionings ADD CONSTRAINT enterprise_admin_completion_proof_ck CHECK (
  (completion_verified_at IS NULL AND completion_proof IS NULL)
  OR (completion_verified_at IS NOT NULL AND completion_proof IS NOT NULL AND jsonb_typeof(completion_proof) = 'object'
    AND completion_proof ? 'version' AND completion_proof->>'version' = '1'
    AND completion_proof ? 'verificationId' AND completion_proof ? 'accountId' AND completion_proof ? 'tenantId')
);
COMMIT;
