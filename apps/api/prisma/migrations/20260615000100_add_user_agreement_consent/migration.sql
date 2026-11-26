-- 法务协议同意留痕（user_agreement_consents）。
-- 国内版（authing）充值前须同意《充值协议》，facade 在创建 RECHARGE 订单时按当前版本
-- 强制校验并 upsert 此表（userId + 协议 + 版本唯一）。仅记录用户/版本/时间/来源元数据，
-- 不含任何业务或支付数据，属用户域（ruidong_console）。全程幂等，可重放。

-- CreateEnum（幂等）
DO $$ BEGIN
  CREATE TYPE "AgreementType" AS ENUM ('RECHARGE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "user_agreement_consents" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "agreement" "AgreementType" NOT NULL,
    "version" TEXT NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,
    "agreed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_agreement_consents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex（幂等）
CREATE INDEX IF NOT EXISTS "user_agreement_consents_user_id_idx" ON "user_agreement_consents"("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "user_agreement_consents_user_id_agreement_version_key" ON "user_agreement_consents"("user_id", "agreement", "version");

-- AddForeignKey（幂等）
DO $$ BEGIN
  ALTER TABLE "user_agreement_consents"
    ADD CONSTRAINT "user_agreement_consents_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
