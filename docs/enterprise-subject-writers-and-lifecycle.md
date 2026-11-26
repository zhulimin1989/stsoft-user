# EAC05 / EAC06：共同占用、writer 与 Owner 资格

2026-09-30。本地实现及验证说明；不代表生产回填、发布或完整代办受理已完成。

## 实际 writer 清单

| 路径 | 实体 / 边界 | 保护开启后的行为 |
| --- | --- | --- |
| `VerificationService.submitVerification -> submitEnterprise` 初次提交 | 外部执照资格、自助授权与阿里云核验；User 事务写认证、执照关联、审核单、VERIFY_PASS | Billing exact subject-check / 原 verification reconcile 全在事务外；事务取 USCC 门闩、users 锁，重读活认证、审核/开通/Owner；同事务创建 claim 及关键 claim 审计。新自助显式 SELF_SERVICE / CUSTOMER_TRANSFER |
| 同一入口合法重提 | 同一 live verification 与审核单复位；原付款截图 superseded | 只允许原记录 AWAITING_PAYMENT / REJECTED、无在跑开通或残留；核验前后 verification ID / canonical USCC 必须一致；复用同一 claim，不能复位 ADMIN_ASSISTED 申请 |
| 同一入口改 USCC | 旧行为可直接 upsert 覆盖 USCC | 本批不实现人工改码算法。旧 live 记录代码不同即 STATE_CONFLICT，保留全部旧记录/claim；不能证明旧主体回收、代码占用及下游一致时不自动换码 |
| `submitPaymentProof` | users 锁；付款/审核单精确状态 CAS、文件及事件同事务 | 原付款流程不变；锁内检查 claim 与当前认证归属，不能对转让后的旧选择写付款 |
| `approveApplication` | users 锁；审核单 CAS / REVIEW_APPROVED 同事务；开通在事务外 | 原运营审核不变；锁内 claim/认证/Owner 有效；缺历史 claim、改挂、停用均拒绝批准 |
| `rejectApplication` / `rejectApplicationCore` | 普通驳回锁 users；作废最终事务复用 core | 普通驳回复核当前归属；任何驳回不释放代码。原作废 core/CAS 及财务原值保留 |
| `EnterpriseProvisioningService.startProvisioning / runProvision` | 原 PENDING/开通状态、同步执行及 outbox；Billing 调用在 User 事务外 | 执行入口核实 claim；失效主体视为 subject invariant error，旧任务不能重建企业。原错误分类、资源步骤及 outbox 策略保留 |
| `ensureEnterpriseTenant` / `markActive` | 原企业主区专用路径；ACTIVE + identity + billingAccountId | 专用创建及 ACTIVE 事务在 users 锁后校验 claim、认证和有效 Owner；不修改个人 Tenant、余额、权益、currentTenantId。完整下游成功判定仍属 EAC10 |
| `resetProvisioningForReentry` / 用户与后台 retry by verificationId | 原 record 重试、残留保护及 forceRedrive | 入口 claim 闸门；没有另建认证来绕过历史占用；不增加 enqueue/redrive 新语义 |
| `TenantRepository.transferEnterpriseOwner` | 原/新 Owner、主区及部门、成员、认证归属、审核单/文件/身份/outbox 同一事务 | 开启时先稳定锁两 users，再取 Tenant 等实际行锁。原 verification ID 不变，claim.userId 随它 CAS 移动并落关键审计；目标旧死认证只软释放，旧 claim 永久保留。源/目标历史 claim 缺失拒绝转让；不取得 USCC 门闩 |
| 目标旧死认证软释放 | `releasedAt / releaseSlot=id`，保留审核、文件和历史事件 | 软释放认证槽位不等于释放 USCC。旧 claim 仍指向原 verification / user，无 DELETE、无自动解除 |
| `voidApplication` / 继续作废 | 原 FAILED_FINAL -> VOIDING -> VOIDED 租约/CAS；事务外 Billing 回收；最终事务驳回 | 本批不改已验证回收协议，不因 claim 门槛阻塞人工回收；不写 claim.releasedAt、不删除 claim。零账户墓碑单独阻止新自动受理 |
| `TenantService.createEnterpriseWorkspaceUnderSubject -> createTenant` | 已有企业部门工作区，复用 billingAccountId | 不创建新主体。createTenant 锁 users 后复核 ACTIVE 根开通、实际根 Owner、claim 与用户有效性，陈旧 Owner 不能另建部门。保留原部门 currentTenantId 行为 |
| 工作区重命名、删除、失败创建补偿 | Tenant/成员/APIKey/currentTenantId；无 USCC/认证创建 | 不释放代码、不创建新企业主体；删除及失败补偿开启时先锁 actor users，避免 Tenant/users 逆序；原删除及 currentTenantId 策略不变 |
| UserAdmin/Auth0 账号管理及旧管理控制器 | 用户创建/合并/注销、个人主区；旧企业 review/retry/void 汇入上述 service | 无独立企业认证 writer。个人认证 upsert 不参与企业 claim。新 review 权限没有扩大旧 manage 权限 |
| 只读历史扫描 / backfill 设计 | 已有脚本与报告；不是生产业务入口 | 本批没有执行生产扫描或回填，也没有自动选胜者/删历史。部署前必须另经授权处理 |
| EAC09 代办（第五批补充） | `EnterpriseAdminAdmissionService.admit`，完整review级POST受理 | 原运营+键门闩先于USCC/users；锁内复核Owner，认证/claim/免付款申请/执照/request/PENDING/关键审计/初次outbox同事务；原键重放不重排 |

定位证据来自三仓当前源码 `rg` writer 搜索，包含 ENTERPRISE 认证创建/修改、application、provisioning、Tenant owner 写点。Billing 的最终唯一性和 Owner 锁内约束保留；User 不直连 Billing 数据库。

## 锁序和事务能力

新主体：未来幂等键门闩 -> 多 USCC HMAC 键排序取 advisory `(826104, hashtext(key))` -> users 按 ID 排序 FOR UPDATE -> 实际认证 / claim 行锁与业务写 -> 后续 session/upload 锁。advisory 不是 claim 行锁；claim 主键仍是最终数据库兜底。

转让/审核/开通只持稳定 users 锁后操作已有认证/claim，不反向取 USCC advisory。转让开启时 users 优先，避免原 Tenant -> users 与开通 users -> Tenant 形成环；开关关闭仅为兼容期保留旧流程，不承诺共同互斥。部门创建在 users 锁后重读根主区，不从 member 或 UserRole 推断 Owner。

EAC09 调用约定：先在事务外调用 `checkBilling`（原 verification 重入另做严格 reconcile），进入 User `$transaction` 后 `lockForAdmission(tx,[uscc],[owner])`，再 `recheckSelectedOwner(tx,owner,phone)`。锁内建立认证后 `acquire(tx,uscc,owner,verificationId,trustedActor)`；认证先建立以满足 claim FK，任何冲突/审计失败整笔回滚。随后上传消费、申请、request、outbox 在同一事务实现。不得在 tx 内网络查询，不得把 `check` 或 lookup 结果当成提交授权。直接调用 acquire 的调用方负责已持前置锁及资格复核；这不是公开 HTTP 入口。

USCC 不按明文 where 扫描加密字段。仅规范化后的独立 HMAC 参与占用索引。历史认证经原解密扩展读取后比对。关键审计只有 ID/HMAC，无完整手机号、执照、对象 key 或企业资料明文。

## 生命周期与依赖判断

- 初次提交原记录、claim、application、文件引用与事件同事务。数据库拒绝关键 claim 审计即拒绝受理。
- 合法同记录重提复用占用；失败/驳回/停用/软释放/作废/墓碑均不自动释放 USCC。本批没有手工释放 API。
- 转让保留同一企业的代码，转移 claim Owner；目标旧认证占用持续存在。原管理员发出的旧任务/审批不能沿用转让前归属。
- 改码统一转人工核实，包含原代码/下游残留、墓碑及合法转换方案；代码已被更换并不等于旧占用可删除。
- Billing exact query 格式错误、截断、矛盾、超时、旧 404 均为 BILLING_UNAVAILABLE。返回的删除/暂停/隔离账户也算占用。原 verification reconcile 严格核实账户数量、唯一 ID、墓碑时间、聚合、decimal 最小余额；任何账户历史或墓碑不自动重入。两个结果由远程权威提供，瞬时查询不替代双方最终约束。

## Owner 查询与提交复核

User 新内部控制器目前仅 capabilities、owner-lookup、check。真实 caller/token/版本/签名上下文 + `admin.page.enterprise_accounts.review`，无 users.view/manage 附加条件。严格 body 不允许 operatorId。没有 Admin 代理或页面。

PhoneLookupService 规范化中国大陆号码、盲索引并兼容有限历史明文/密文格式；多用户歧义 PHONE_AMBIGUOUS，索引真值不一致 STATE_CONFLICT，不选号、不注册。正常未个人实名可通过，返回只有 userId、nickname、phoneMasked、eligible、reasonCode；未注册返回 found=false。停用/注销拒绝，实际企业 Owner、任一活企业认证、在途审核或未收敛开通拒绝；普通 member / UserRole.ADMIN 不直接决定企业 Owner 资格。

锁内 recheck 重读映射、号码唯一性、isActive/deletedAt、实际 Owner 和企业主体；变号 PHONE_CHANGED，停用 USER_INACTIVE，转入企业 OWNER_CONFLICT。申请即使 REJECTED 但 live 认证未软释放，新代办选择仍拒绝覆盖；原自助只能按严格同记录复用路径重提。已释放历史代码继续保留。提交复核还会在受理事务内为缺失盲索引的合法历史手机号绑定唯一 phoneLookupKey，防止新手机号 writer 在查询后另占；咨询 check 不写该字段。

## 启用门槛（EAC24 前置）

1. 所有 User 实例升级共同 writer；Billing 部署 exact subject-check 及既有 reconcile/最终冲突保护。滚动期旧 writer 仍可绕过 claim，因此不得开启代办。
2. 全部实例同一独立 ENTERPRISE_USCC_HMAC_KEY（64 hex，与 PHONE_LOOKUP_HMAC_KEY、EMAIL_PHONE_ENCRYPTION_KEY 不同）；轮换必须有专门重索引方案，不做明文降级。Phone 独立密钥及写路径同样就绪。
3. 历史预扫描、冲突隔离、获授权回填覆盖活及需保留历史，验证 User claim 与 Billing 事实；没有生产回填则 READY=false。READY 是运营/部署确认，不是系统自动检测回填已完成。
4. `ENTERPRISE_SUBJECT_CLAIMS_ENABLED=true` 和 `ENTERPRISE_SUBJECT_CLAIMS_READY=true` 才执行共同保护；缺配置 fail closed。默认 false 的兼容期保持旧自助可运行，同时绝不称为已防重。
5. 新能力另外要求 RuntimeConfig 的 domestic/authing、`ENTERPRISE_ADMIN_CREATION_ENABLED=true`、phone 安全能力就绪，默认关闭。停新建开关不控制已受理查询/恢复；这些未来路由不可照搬 requireEnabled。
6. PrismaService 必须把 model 与 `$transaction` 分派到加密扩展；本批真库发现原代理错误并修正。已有明文不自动迁移，精确联系人查询双读并拒绝歧义，关联 include 的联系人/认证字段一致解密；变更和电话/认证 raw-vs-service 真库证据随本批交付。UAT/生产兼容仍需后续授权验证。

## 验证边界

测试使用专属新 PostgreSQL，实际独立 Prisma 连接、pg_backend_pid / pg_stat_activity 锁等待及重叠屏障。代办竞争在未来受理所需的真实领域事务中调用共同服务，未构造 EAC09 HTTP。阿里云/Billing 外部结果为受控依赖夹具；实际 User 服务、PostgreSQL 事务、约束、加密和带签名 HTTP 均运行。此证据不代表阿里云实网、已部署 Billing、整站登录或 UAT 已完成。

原根迁移 lock_timeout 检查失败和 TenantRepository 单测 fixture 缺字段问题保留。具体命令、数量、初次失败及修复证据见需求 execution/batch-03 与本批执行记录。

## 第五批实际接线（2026-10-07）

上述EAC05/06行为描述是第三批快照；完整上传消费/审计及EAC09/10现已接入。完整事务、代办users->job执行锁序、远端成功证明、不可变原Owner快照和查询/重放差别见 [受理与完成说明](enterprise-admin-admission-and-completion.md)。新受理不调用旧enqueue/forceRedrive；失败/作废/释放仍不释放claim。旧自助付款/审核、旧manage补救权限保持原边界；代办必须由原outbox带当前execution执行，完整review retry/人工恢复入口仍属EAC11/12。

第六批补充：review原记录retry/recover与有界只读巡检已接线；旧清零/强排/同步开通及旧retry对代办源拒绝，原manage回收不扩权。恢复不申请新USCC或认证，外部核实后稳定users->job->provisioning锁内复核/CAS/关键审计；缺失任务只补尚未执行的原受理，完成后仅结算原job，所有历史claim继续保留。详见 [恢复矩阵与执行预算](enterprise-admin-retry-and-recovery.md)。
