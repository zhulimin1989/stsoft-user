-- AgreementType 增加 REALNAME 值：真实核验模式（REALNAME_FAKE_PASS=false / 生产）下，
-- 提交实名前须同意《个人信息处理授权》，后端调阿里云核验前 upsert user_agreement_consents
-- 留痕（agreement=REALNAME, 版本, IP, UA）。幂等，可重放。

-- AlterEnum（幂等：值已存在则不重复添加）
ALTER TYPE "AgreementType" ADD VALUE IF NOT EXISTS 'REALNAME';
