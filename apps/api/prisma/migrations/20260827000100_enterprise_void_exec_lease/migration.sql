-- 议题二批一：「继续作废」的执行权租约（user 侧唯一新增）
-- 设计依据：me/payg-multiplier-verify-timeout-v2.md §2.2b-1
--
-- 为什么闸放在 user 库：VOIDING/VOIDED 是 user 侧 provisioning 状态。
-- 若把并发闸放在 billing 侧咨询锁，会出现「A 已释放 billing 锁但尚未写 user VOIDED
-- ⇒ B 拿到 billing 锁又跑一遍回收」的确定窗口。
--
-- 两列纯 nullable、无需回填：与被移到批二的 status_entered_at 不同，后者要求
-- 「所有状态写点都写它」才有意义，故不进批一。
ALTER TABLE "enterprise_account_provisionings"
  ADD COLUMN "void_exec_owner" TEXT,
  ADD COLUMN "void_exec_at"    TIMESTAMPTZ(3);
