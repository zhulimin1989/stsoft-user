-- 实名认证（user_verifications）+ 运行时下发配置（runtime_configs）。
--
-- 全程幂等：test 环境的库曾按旧迁移线（20260608000000_add_user_verification /
-- 20260610065651_drop_authing_verify_id）建过 user_verifications（可能仍带
-- authing_verify_id 列），本迁移在已有表的库上重放无副作用，并主动收敛到
-- 最终结构（无 authing_verify_id）。
--
-- 注意：不从旧 system_configs 搬数据 —— 该表已由 20260610000300 prune 迁移删除
-- （所有权归 admin），authConfig / oauthConfig 由 admin 控制台重新下发即可。

-- CreateEnum（幂等）
DO $$ BEGIN
  CREATE TYPE "VerificationType" AS ENUM ('PERSONAL', 'ENTERPRISE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "VerificationStatus" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "user_verifications" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" "VerificationType" NOT NULL,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "real_name_masked" TEXT,
    "id_card_masked" TEXT,
    "enterprise_name" TEXT,
    "uscc" TEXT,
    "verified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_verifications_pkey" PRIMARY KEY ("id")
);

-- 旧迁移线建出的表带 authing_verify_id（Authing 实名遗留，已废弃），收敛掉
DROP INDEX IF EXISTS "user_verifications_authing_verify_id_idx";
ALTER TABLE "user_verifications" DROP COLUMN IF EXISTS "authing_verify_id";

-- CreateIndex（幂等）
CREATE INDEX IF NOT EXISTS "user_verifications_user_id_idx" ON "user_verifications"("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "user_verifications_user_id_type_key" ON "user_verifications"("user_id", "type");

-- AddForeignKey（幂等）
DO $$ BEGIN
  ALTER TABLE "user_verifications"
    ADD CONSTRAINT "user_verifications_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "runtime_configs" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "runtime_configs_pkey" PRIMARY KEY ("key")
);
