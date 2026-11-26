-- M0 企业账户基建（additive，时间戳 > 现有 20260703000100_outbox_exhaustion_and_retry_window）。
-- 只做 ADD COLUMN IF NOT EXISTS / CREATE ... IF NOT EXISTS，不删不改现有字段，可安全重放。

-- 1) user_verifications 加营业执照凭证列（全部可空）。
ALTER TABLE "user_verifications" ADD COLUMN IF NOT EXISTS "license_file_id" TEXT;
ALTER TABLE "user_verifications" ADD COLUMN IF NOT EXISTS "license_object_key" TEXT;
ALTER TABLE "user_verifications" ADD COLUMN IF NOT EXISTS "license_file_hash" TEXT;
ALTER TABLE "user_verifications" ADD COLUMN IF NOT EXISTS "license_uploaded_at" TIMESTAMP(3);

-- 2) 当前生效认证主体枚举 + 表。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'IdentitySubjectType') THEN
    CREATE TYPE "IdentitySubjectType" AS ENUM ('NONE', 'PERSONAL', 'ENTERPRISE');
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "user_identity_states" (
  "user_id" TEXT NOT NULL,
  "current_type" "IdentitySubjectType" NOT NULL DEFAULT 'NONE',
  "current_verification_id" TEXT,
  "changed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "user_identity_states_pkey" PRIMARY KEY ("user_id")
);

-- FK 到 users（与 Prisma onDelete: Cascade 对齐）。重复执行时先探测约束是否已存在。
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'user_identity_states_user_id_fkey'
  ) THEN
    ALTER TABLE "user_identity_states"
      ADD CONSTRAINT "user_identity_states_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

-- 3) 企业账户开通业务状态表。
CREATE TABLE IF NOT EXISTS "enterprise_account_provisionings" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "verification_id" TEXT NOT NULL,
  "tenant_id" TEXT,
  "billing_account_id" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "last_error" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_retry_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "enterprise_account_provisionings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_account_provisionings_verification_id_key"
  ON "enterprise_account_provisionings"("verification_id");
CREATE INDEX IF NOT EXISTS "enterprise_account_provisionings_user_id_status_idx"
  ON "enterprise_account_provisionings"("user_id", "status");
CREATE INDEX IF NOT EXISTS "enterprise_account_provisionings_tenant_id_idx"
  ON "enterprise_account_provisionings"("tenant_id");
CREATE INDEX IF NOT EXISTS "enterprise_account_provisionings_billing_account_id_idx"
  ON "enterprise_account_provisionings"("billing_account_id");

-- 4) 实名历史/审计事件表。
CREATE TABLE IF NOT EXISTS "user_verification_events" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "type" "VerificationType" NOT NULL,
  "action" TEXT NOT NULL,
  "from_status" TEXT,
  "to_status" TEXT,
  "biz_code" TEXT,
  "operator_type" TEXT NOT NULL DEFAULT 'SYSTEM',
  "operator_id" TEXT,
  "detail" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "user_verification_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "user_verification_events_user_id_type_idx"
  ON "user_verification_events"("user_id", "type");
CREATE INDEX IF NOT EXISTS "user_verification_events_user_id_created_at_idx"
  ON "user_verification_events"("user_id", "created_at");

-- 5) 营业执照文件记录表。
CREATE TABLE IF NOT EXISTS "enterprise_verification_files" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "verification_id" TEXT,
  "object_key" TEXT NOT NULL,
  "sha256" TEXT NOT NULL,
  "content_type" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "original_filename" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "enterprise_verification_files_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "enterprise_verification_files_user_id_idx"
  ON "enterprise_verification_files"("user_id");
CREATE INDEX IF NOT EXISTS "enterprise_verification_files_verification_id_idx"
  ON "enterprise_verification_files"("verification_id");
