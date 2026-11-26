# EAC22 阻塞收口（2026-10-08，第十二批）

本次为本地工程验证与最小修复，不是 UAT、部署、生产迁移、生产财务激活或发布。

## 历史迁移锁保护

经用户明确授权，具名治理 `20260917000100_tenant_billing_account_id`。旧 SQL 与 `migration-lock-timeout.baseline.json` 均保留；不改历史 checksum。API 的 `prisma:migrate:deploy` / `prisma:migrate:prod` 改走 `scripts/deploy-user-migrations.mjs`，根部署脚本继续代理到 API。入口要求显式 User `DATABASE_URL`，为实际 Prisma deploy 的连接设置 `lock_timeout <= 5000ms`，保留更严格的原预算及其它连接 options；模糊配置、缺失目标、非 PostgreSQL 目标拒绝。

根锁检查只有政策版本、具名文件完整 LF hash、runner 完整 LF hash、路径及两个部署入口都精确匹配时认可这一个文件。其它新缺锁 DDL、相同 migration ID 出现在其它迁移树、SQL/runner/入口漂移仍失败。没有新增 baseline 豁免，没有改通用强锁规则。原始手工 `prisma migrate dev`/直接 CLI 不属于受控部署入口，发布操作仍须遵守部署 runbook。

Node 测试覆盖预算及以上负对照；真实独立 PostgreSQL 连接持 tenants AccessShare 锁，旧 SQL 排队取强锁，在 750ms 连接级 lock_timeout 后失败，后续读取在原持锁事务仍未释放时恢复。实际入口完成空库 36 条及合成历史 33→34→36；12 类旧行、33 条旧 migration 完整行保持不变，最终 36 条 checksum 对齐原源码，lease/audit/completion CHECK 真库拒绝非法状态。

## 完整财务契约下的故障夹具

User 正常创建、成功闸门及恢复算法不变。完整 Billing `V2_CONTRACT` 会保护 clean V2 钱包，不能用删除新 clean 钱包伪造合法部分资源。仅破坏钱包的历史恢复/状态用例通过 test-only `legacy_account`/`legacy_attach_down` 预置合成 `LEGACY_DIRTY` 企业账户，再调用真实原服务，模拟已有不完整资源；原 MANUAL、WALLET_MISSING_CHECK_LEDGER、预算、数量和不重建钱包断言全部保留。其余正常账户继续使用真实 clean V2 创建。Billing 增加实际 clean 钱包删除拒绝及原行不变断言。

## 验证与边界

本地最终命令、全量报告、迁移/锁/双连接/HTTP/浏览器原证据，以及各次失败均在需求目录 `execution/batch-12`。完整根检查/构建和所有应用 tests 的最终结果以第十二批执行记录与矩阵为准，不拼接隔离结果冒称完整回归。

新受理/共同保护生产默认开关保持关闭，D01–D08、原自助核验付款审核、manage/review 边界、原 key/UUID、个人资产及 currentTenantId 不变。真实外部 IdP/通知/支付/对象存储、旧新版本混跑、CI/Linux、产品运营 UAT 和发布需另行验证及授权。
