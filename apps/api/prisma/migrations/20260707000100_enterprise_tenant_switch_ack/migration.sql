-- 企业开通后的一次性工作区切换回执：
-- 前端 localStorage 记住的旧工作区会覆盖后端 markActive 设置的 currentTenantId，
-- 所以由状态接口下发 needsTenantSwitch，前端切换成功后回执写 tenant_switched_at，
-- 保证"认证完成 → 自动进入企业工作区"只发生一次、跨设备/跨会话也能兑现。
ALTER TABLE "enterprise_account_provisionings"
  ADD COLUMN IF NOT EXISTS "tenant_switched_at" TIMESTAMP(3);
