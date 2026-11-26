-- 企业认证人工审核（additive，见方案 §4.1/§7）。
-- 只做 ADD COLUMN IF NOT EXISTS / CREATE ... IF NOT EXISTS + additive 回填，不删不改现有字段，可安全重放。
-- 时间戳 > 现有 20260705000100_workspace_mirror_outbox。

-- 1) enterprise_verification_files 加 kind（默认 license，兼容存量营业执照）。
ALTER TABLE "enterprise_verification_files"
  ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'license';
CREATE INDEX IF NOT EXISTS "enterprise_verification_files_user_id_kind_status_idx"
  ON "enterprise_verification_files"("user_id", "kind", "status");

-- 2) 企业认证人工审核单表。
CREATE TABLE IF NOT EXISTS "enterprise_onboarding_applications" (
  "id" TEXT NOT NULL,
  "application_no" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "verification_id" TEXT NOT NULL,
  "review_status" TEXT NOT NULL DEFAULT 'AWAITING_PAYMENT',
  "verify_outcome" TEXT,
  "verified_at" TIMESTAMP(3),
  "payment_proof_file_id" TEXT,
  "payment_reference" TEXT,
  "payment_amount" DECIMAL(65,30),
  "payment_submitted_at" TIMESTAMP(3),
  "reviewed_by" TEXT,
  "reviewed_at" TIMESTAMP(3),
  "reject_category" TEXT,
  "reject_reason" TEXT,
  "review_note" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "enterprise_onboarding_applications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_onboarding_applications_application_no_key"
  ON "enterprise_onboarding_applications"("application_no");
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_onboarding_applications_verification_id_key"
  ON "enterprise_onboarding_applications"("verification_id");
CREATE INDEX IF NOT EXISTS "enterprise_onboarding_applications_review_status_updated_at_idx"
  ON "enterprise_onboarding_applications"("review_status", "updated_at");
CREATE INDEX IF NOT EXISTS "enterprise_onboarding_applications_user_id_review_status_idx"
  ON "enterprise_onboarding_applications"("user_id", "review_status");

-- 3) 存量回填（方案 §4.1(D) / §7）：所有已存在企业 verification 一律补 reviewStatus=APPROVED 的审核单
--    （旧流程 = 隐式自动批，审核轴与开通轴正交，provisioning 状态保持原样，不在此触碰）。
--    applicationNo 稳定生成、verifyOutcome=consistent、verifiedAt 取原认证时间。
--    幂等：仅对尚无审核单的企业 verification 插入（NOT EXISTS 保护，可重放）。
INSERT INTO "enterprise_onboarding_applications" (
  "id", "application_no", "user_id", "verification_id",
  "review_status", "verify_outcome", "verified_at", "created_at", "updated_at"
)
SELECT
  md5('ent-app-' || uv."id"),
  'EVR-' || to_char(COALESCE(uv."verified_at", uv."created_at"), 'YYYYMMDD')
    || '-' || upper(substr(md5(uv."id"), 1, 10)),
  uv."user_id",
  uv."id",
  'APPROVED',
  'consistent',
  uv."verified_at",
  COALESCE(uv."verified_at", uv."created_at"),
  CURRENT_TIMESTAMP
FROM "user_verifications" uv
WHERE uv."type" = 'ENTERPRISE'
  AND NOT EXISTS (
    SELECT 1 FROM "enterprise_onboarding_applications" a
    WHERE a."verification_id" = uv."id"
  );
