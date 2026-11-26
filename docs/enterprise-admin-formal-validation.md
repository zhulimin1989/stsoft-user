# EAC19/EAC20 本地正式证据（2026-10-08）

本批使用新建专属 PostgreSQL 16、显式测试连接、私有 local 对象根，以及真实 Admin→User→Billing HTTP/Edge 浏览器。需求目录 execution/第十批记录、验收证据矩阵和 batch-10 保存原日志、逐用例索引及前后关系。不是 UAT、生产部署或历史回填证明。

## 锁序、生命周期与覆盖

共同 writer 清单继续以 [生命周期说明](enterprise-subject-writers-and-lifecycle.md) 为准。受理顺序为创建键 advisory → 规范 USCC 排序 → users 排序 → 认证/claim → session/upload；转让按相同主体/用户顺序处理，任务锁在统一资格锁之后。Billing 查重/reconcile/proof 和对象 I/O 在 User 业务事务外。失败、停用、墓碑、软释放及历史行不自动释放代码；合法自助重提复用原记录，改码不能安全证明时拒绝。

初轮相关 34 组 583 项通过。最终 admission 48 项（新增重提/改码交错两项）、recovery 60 项和隔离 scanner 6 项另有当前日志；按测试文件替换最新成功报告的用例索引共有 591 项，重复执行不累计。它们包含真实双连接 backend_pid/pg_stat_activity Lock 屏障、独立主体共同提交、唯一约束拒绝、Owner 变号/停用/转让、消费/清理两顺序、受理/关键审计/outbox 回滚，以及九个 Worker 进程中断阶段。外部自助企业核验 provider 是替身，原核验/付款/审核门槛仍由实际代码执行。

## 迁移

User 最终空库 36 迁移通过；历史库先完整部署前 33 条，种入真实个人主区/当前选择、旧认证/待付款申请、开通记录和带预算 outbox，再部署第 34 条并种入 READY 文件/旧审计，最后部署 35/36。八类旧行逐字段保留，新 nullable 字段不伪造回执；实际 CHECK 拒绝错误租约配对、去重字段配对及完成回执版本。空库和历史库的 72 个迁移记录 checksum 全部匹配当前源码，0 unfinished。三个 SQL 脚本在 scripts/test，只接受 eac_user_upgrade_test，含阶段数量门槛，不用于生产。

初次历史夹具写入错误（upload session 不存在 updated_at）和其后缺旧行导致的断言失败保留；首次库重命名保存，最终另建空库重跑全阶段，无跳过迁移或改旧 checksum。Billing 合同库 schema/sequence/原 partial unique/规范查询索引能运行真实链路，但 Billing 全历史迁移仍在旧函数指纹检查失败，不能替代正式全迁移门槛。

## 个人资产与边界

真实浏览器五组预置个人 wallet 123.456789012345、cash/bonus grant、订阅/entitlement、积分 quota=8765/bonus=234/version=7、个人 API Key/预算、个人成员、identity/consent 和 currentTenantId。在受理、各阶段故障、原 retry、完成后完整快照相等，包括账户/成员 updatedAt；企业钱包 0、账户独立、原 claim/file/job 及预算保留。Billing 镜像发现并修复了同状态更新个人账户/成员时间戳的问题，未放宽资产断言。

企业根购买资格由实际 VerificationService 允许，个人仍实名拒绝；未做实际下单/扣款、TokenPlan/优惠券全资产矩阵、门户切换或实网注册。Worker 关闭后由受控 processOne 推进，未证明生产定时 Worker 已开启。Issuer/profile、Admin cache、Billing Publisher/cache 是替身；实网 IdP/OSS/S3、旧新版本混跑、规模/UAT/生产仍未验证。

旧 User lock_timeout 检查、TenantRepository 单元夹具、Billing 边界检查与全迁移失败均单列。EAC19 的数据库竞争/回滚/User 迁移已验证，Billing 全历史迁移门槛仍阻塞；EAC20 本地范围通过，不关闭整个 M4。
