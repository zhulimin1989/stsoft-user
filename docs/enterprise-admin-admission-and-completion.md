# EAC09 / EAC10：事务受理、完整开通与查询

2026-10-07，本地实现和限定验证。Admin 代理、前端、完整人工重试/巡检恢复、UAT和发布仍按后续任务执行。

## 受理与幂等

`POST /api/internal/user/admin/enterprise-admin-creations` 返回202及原 CreationRecord。controller沿用review、admin-api token、内部版本和可信签名上下文；strict schema拒绝body操作人及其它未知字段。正常已注册且未个人实名的Owner允许受理。企业名/电话按shared归一，USCC按冻结大写18位规则；fingerprint v1按固定数组计算SHA256。

权限和格式校验后先查原运营+键。同摘要返回原记录，换内容409；没有重新核查Owner、TTL或Billing，不修改已有任务。原记录POST重放返回本地权威状态及曾验证的完整性回执；不是资源修复入口。关闭创建开关仍可重放和查询原记录。

新请求在事务外执行feature gate及Billing exact subject-check。新受理没有可复用的原verification；若本地已有live/历史claim则锁内拒绝，不能另建认证绕过历史或墓碑。原自助重入的reconcile由共同服务原路径负责。任何远程失败或截断不当作不存在。

同一User事务：

1. `(826105,hashtext(SHA256([adminId,key])))`幂等门闩，重读原键。
2. `(826104,hashtext(USCC HMAC))`共同门闩，users稳定排序FOR UPDATE，锁内电话真值/唯一映射/停用/注销/Owner/live申请复核。
3. 新ENTERPRISE VERIFIED认证（企业资料走原加密扩展），共同claim及关键claim审计。
4. APPROVED申请，ADMIN_ASSISTED、admin_offline、ADMIN_WAIVED、可信reviewedBy/time；付款三个字段null。PENDING provisioning。
5. session->upload锁及锁后DB时钟，检查归属/READY/TTL/无清理租约；在尚未提交的事务内创建request，再consumeWithTx建立正确User的执照元数据/快照。
6. ACCEPTED关键审计和初次enqueueWithTx，保存唯一原outbox。任何失败全部回滚，拒绝尝试另写脱敏审计并保存已验证原幂等键的SHA256及Owner/session/upload/HMAC关联。

事务内没有Billing/OSS/阿里云调用。2026-10-13 起，“核对提交资料”在事务外调用现有阿里云企业二要素并签发短时 proof；最终受理在事务前验签，旧可信调用没有 proof 时也只在事务外补核验。worker关闭仍先持久化PENDING再202；浏览器退出不撤销任务。锁等待后的同键重放不重排PROCESSING/SUCCEEDED/EXHAUSTED，也不在aborted事务内查赢家。幂等、USCC及users锁使合法竞争串行，数据库唯一约束继续兜底。

## 原worker和执行防护

复用EnterpriseProvisioningOutboxService和runProvision；只有source=enterprise_admin且有request的路径执行新防护，旧自助仍走原核验/付款/审核及事件。

每次claim使用新的UUID claimedBy。所有代办User状态写在users->job行锁下核实PROCESSING和claimToken，再核查原请求/认证/claim/APPROVED免付款申请、当前账号和受理电话。已有企业identity指向其它认证时拒绝覆盖。过期execution不能写状态，也不能结算新版job。转让沿用稳定users锁，无USCC反向锁。

root Tenant稳定slug=enterprise-{verificationId}，已有资源按原ID复用，拒绝错误Owner/类型/停用/软删。RPC仍在User事务外：mirror、create、owner-member、attach；create的本次回执不替代存在性证明。

ACTIVE前先调用Billing只读证明，再在User事务内取得users/job锁复核Owner/电话/认证/claim/申请、根Tenant及owner成员、状态CAS。ACTIVE、Tenant.billingAccountId、ENTERPRISE identity、completion回执和关键状态审计一起提交。审计失败整笔回滚，不影响下游已建资源的幂等复用。任何状态CAS不得从VOIDING/VOIDED或ACTIVE降级；代办fenced状态直接终态拒绝。失败结算不会覆盖ACTIVE/回收态。已知RPC墓碑、Owner变更、停用/quarantine及internal_caller_forbidden转人工，不烧普通重试；旧自助的错误分类保持原路径。

## Billing资源证明

新`POST /api/internal/billing/admin/enterprise-accounts/provisioning-proof`，body仅verificationId/accountId/tenantId/ownerUserId（有界非空引用）。User只用自己的Prisma，通过User服务token调用；没有跨库访问。User caller只新增此POST白名单，原GET list/detail及资金端点权限不扩大。

Billing在READ ONLY、REPEATABLE READ事务返回四引用回显、observedAt、独立verification墓碑、所有历史账户数、指定账户类型/有效性/认证/Owner/USCC、钱包实际存在、指定Owner账户成员及指定Tenant/Owner成员/挂载。没有资金金额、联系方式或修复操作。

成功要求accountCount=1、无墓碑/quarantine/软删/暂停，账户enterprise active并匹配原verification/current Owner/USCC；wallet存在；两类Owner成员owner active；enterprise Tenant active、Owner和account挂载一致。缺失是RESOURCE_INCOMPLETE/人工边界；格式缺失、引用错、矛盾或HTTP故障是BILLING_UNAVAILABLE/503。该证明是一个远端观察，不是分布式事务；User在它之后再锁内复核，查询会再次核实实际下游。

## 完成回执和读取

添加型迁移20261007000200：nullable completionVerifiedAt/completionProof成对保存。proof v1仅内部verification/account/tenant/原执行Owner/观察时间/完整证明SHA256，不复制资金。不是第二业务状态列。原历史记录字段null，不凭空补成成功；未完整核实的代办ACTIVE查询为FAILED_MANUAL。

GET :requestId、GET根分页、POST resolve均为review，停新建不影响读取。resolve只按当前可信运营+原键恢复；记录GET/列表按冻结口径允许其它review运营。DTO不返回手机号明文、objectKey、proof正文或原SDK异常。受理Owner/电话是不可变快照；转让后完整性以当前认证Owner判断，旧POST不得把认证改回原Owner。

| 权威状态 | 对外状态 |
| --- | --- |
| PENDING / VERIFYING | SUBMITTED |
| PROVISIONING | PROVISIONING |
| ACTIVE + completion回执 + User完整关系 + 当前Billing证明 | SUCCEEDED |
| ACTIVE资源不完整/旧回执缺失 | FAILED_MANUAL / RESOURCE_INCOMPLETE，不改写历史状态 |
| FAILED_RETRYABLE + 未耗尽job | FAILED_RETRYABLE |
| FAILED_FINAL / 非ACTIVE已EXHAUSTED / 未知状态 | FAILED_MANUAL |
| VOIDING / VOIDED | 同名，不被旧worker复活 |

GET/resolve/list对SUCCEEDED重新调用Billing证明；依赖故障返回503，不写假失败，不触发重试。网络读取后再次比较User一致快照，变化则重新核实，连续变化拒绝陈旧结果。POST幂等重放不调用Billing，返回本地曾完成的状态；操作者用GET核实最新资源。

列表page>=1/pageSize<=100，精确requestId、原Owner、USCC HMAC claim检索；按createdAt/id降序。status筛选按实际resource-validated状态统计，不能把SQL ACTIVE计成成功。按100条流式遍历，超过10000候选返回503要求缩小条件，不返回截断total；每条状态是查询时观察，跨服务全列表没有全局原子快照。大规模容量另验收。

canRetry目前表示原Owner/手机/申请/claim有效且FAILED_RETRYABLE、job非PROCESSING/SUCCEEDED/EXHAUSTED的本地候选。EAC11将实现实际retry端点，需增加外部reconcile及锁内最终门禁；本批没有retry HTTP，不把候选字段当重排授权。

## 验证与启用边界

真User Prisma加密、PostgreSQL约束/trigger、两个独立连接/pg_stat_activity等待、签名Nest/Fastify HTTP及专属本地对象验证。联合测试宿主调用真实Billing controller/service/DAL及另一个专属Billing schema库；Publisher/cache及依赖故障为明确替身，没有已部署Billing、浏览器登录、阿里云/OSS/S3实网或UAT证明。

测试包含真实HTTP子进程在commit前/commit后被终止、worker关闭、同键/异内容/跨自助/同USCC/同用户竞争、不同主体并发、五处写入及ACTIVE审计DB拒绝、完整资源/缺失/停用、lookup后转让/变号/停用、旧execution接管及释放/回收防复活。前批文件消费/清理和原自助付款审核/转让/作废断言保留。

默认开关不变。启用须全部旧writer退出、独立密钥一致、获授权历史回填、Billing subject-check/reconcile/proof部署就绪、兼容User worker及schema。清理墓碑复查、对象私有身份/前缀和容量仍按前批门槛。没有生产数据操作/迁移/启用/发布授权。原User迁移锁、TenantRepository fixture及Billing旧边界/全迁移失败仍单列，不能称根检查全部绿色。

第六批已实现EAC11/12，以上缺retry/候选字段描述是第五批历史快照；当前资格、领取计数、动作幂等、补job/结算/人工边界见 [重试与恢复说明](enterprise-admin-retry-and-recovery.md)。原受理幂等事务和Billing成功证明保持原规则，Admin代理/前端仍未实现。
