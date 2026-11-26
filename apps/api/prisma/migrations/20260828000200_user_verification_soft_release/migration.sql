-- user_verifications 软释放（企业管理员转让让位）。
--
-- 背景：让位原先靠**删掉**这一行（因为 UNIQUE(user_id, type) 挡住了把源实名搬进来），
-- 而审核单、文件、管理列表/详情、执照接口、开通流程都还在引用它 ——
-- 由此衍生出审计视图残缺、执照看不了、审核动作误报「未找到该企业实名记录」、
-- 以及已删行被 stale 审核/重试复活等一串问题。
-- 围堵要在每个引用点加闸；软释放直接取消这个前提：**行不删，只标记已释放**。
--
-- 让唯一键腾位的做法：加 NOT NULL 的 release_slot。
--   活行 slot 恒为 'live' ⇒ 每对 (user_id, type) 至多一条活行（等价于原约束）；
--   已释放行 slot 置为自身 id ⇒ 天然互不相同，可与活行共存。
-- 为什么不用 partial unique index（`… WHERE released_at IS NULL`）：
-- 本仓其实已经在用这个手法（见 20260807000100_tenant_invite_phone 的两个 pending 唯一键），
-- 所以「Prisma 表达不了会 drift」不是真理由 —— 真代价是：partial index 用不了 Prisma 的
-- 复合唯一 selector，`upsert({ where: { userId_type_releaseSlot } })` 得改写成锁内
-- findFirst + update/create。写路径本来就在 users 行锁里，改也不难，但改动面明显更大，
-- 而 release_slot 这一列换来的是「零改写」。代价是多一个状态源 —— 由下面的 CHECK 钉死。
--
-- ⚠️ 滚动发布窗口（已实测，无法消除）：旧 pod 的 Prisma Client 把
-- `upsert({ where: { userId_type } })` 编译成 `INSERT … ON CONFLICT ("user_id","type")`；
-- 旧索引 DROP 之后 PG 报 42P10（在 10.10.206.228 上用 uat 版 schema 生成的 client 实测复现）。
-- 于是新旧 pod 交替的那几十秒里，落在旧 pod 上的实名/企业提交会 500。
-- 结论：接受。① 无数据损坏，用户重试即成功；② 该接口是人工表单提交，频次极低；
-- ③ 任何「腾出唯一键」的方案都躲不开这个窗口（partial index 也一样：ON CONFLICT 无法推断
--   partial index，除非语句里带上同样的 WHERE），唯一的替代是两阶段发布 —— 那要给运维
--   留一份「等旧 pod 全退后再执行第二次发布」的手册，正是本次明确要避免的。

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE "user_verifications"
  ADD COLUMN "released_at"    TIMESTAMP(3),
  ADD COLUMN "release_reason" TEXT,
  ADD COLUMN "release_slot"   TEXT NOT NULL DEFAULT 'live';

-- 换唯一键：先删旧的，再建带槽位的。
-- 存量全部是活行（release_slot 默认 'live'），所以新键与旧键在存量上等价，不会冲突。
DROP INDEX "user_verifications_user_id_type_key";
CREATE UNIQUE INDEX "user_verifications_user_id_type_release_slot_key"
  ON "user_verifications" ("user_id", "type", "release_slot");

-- released_at 与 release_slot 是同一件事的两种表达，读侧两种谓词都在用
-- （tenant/verification 用 release_slot='live'，auth0/user-admin 用 released_at IS NULL）。
-- 没有约束时两种坏数据都会造成静默错结果：
--   released_at 非空 + slot='live'  ⇒ 槽位仍被占，该用户永远无法有新活行；
--   released_at 为空 + slot=id      ⇒ live 查询看不见它，另一组谓词却当它是活行。
-- 用 CHECK 把等价性钉在数据库层（本仓已有 raw CHECK 先例：users_phone_lookup_key_format_check，
-- 未进 schema.prisma 也未造成 drift）。
ALTER TABLE "user_verifications"
  ADD CONSTRAINT "user_verifications_release_slot_check"
  CHECK (
    ("released_at" IS NULL AND "release_slot" = 'live')
    OR ("released_at" IS NOT NULL AND "release_slot" = "id")
  );

COMMIT;
