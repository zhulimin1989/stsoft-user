-- M0 存量回填（data migration，见 M0 §10.5 步骤2 / §10.6-④）：
-- 把已有 UserVerification(status=VERIFIED) 的用户回填到 user_identity_states.current_type。
--
-- 口径：
--  - 个人 VERIFIED → current_type = PERSONAL。
--  - 企业主体（ENTERPRISE）只在 provisioning=ACTIVE 后才切 ENTERPRISE，存量此刻无企业开通记录，
--    故本回填不把任何人置为 ENTERPRISE；仅个人已实名回填为 PERSONAL。
--  - current_verification_id 取该用户 PERSONAL VERIFIED 记录的 id。
--
-- 幂等：ON CONFLICT DO NOTHING —— 只补“尚无 identity_state 行”的存量用户；已有行（含后续被业务
-- 置为 ENTERPRISE 的）一律不覆盖，重放安全。回填完成前购买/权益判断仍读“任意 VERIFIED”，
-- 灰度确认后再切读 user_identity_states（见 §10.6-④，避免存量个人用户被挡购买的最严重回归）。

INSERT INTO "user_identity_states" ("user_id", "current_type", "current_verification_id", "changed_at", "created_at", "updated_at")
SELECT
  v."user_id",
  'PERSONAL'::"IdentitySubjectType",
  v."id",
  COALESCE(v."verified_at", v."updated_at", CURRENT_TIMESTAMP),
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "user_verifications" v
WHERE v."type" = 'PERSONAL'
  AND v."status" = 'VERIFIED'
ON CONFLICT ("user_id") DO NOTHING;
