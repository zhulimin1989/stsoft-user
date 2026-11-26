# EAC11 / EAC12：原记录重试与安全恢复

2026-10-07，本地实现与专属测试范围。没有Admin代理/前端、生产巡检或修复、生产迁移/启用/发布。

## 权限、入口和动作重放

沿用新代办内部命名空间、admin-api token/版本/签名上下文及review权限。没有扩大旧manage权限，也没有公共客户恢复端点。

| 路径 | 行为 |
| --- | --- |
| POST :requestId/retry，strict空对象 | 对原FAILED_RETRYABLE合法排队，202返回原记录 |
| POST :requestId/recover，strict空对象 | 按核实后的原状态仅补未执行初次job或结算完整ACTIVE，202 |
| GET :requestId/recovery | 原记录只读恢复报告及稳定人工原因/指引 |
| GET recovery-inspection?limit=20&afterRequestId? | UUID顺序、最大100条、lookahead、游标和明确complete/hasMore |

其它review运营可以操作，createdBy/原Owner/电话/资料/文件快照不改。body不允许operatorId、userId、verificationId或状态参数。创建开关关闭后仍可合法恢复。

一次动作使用可信签名上下文correlationId作为操作ID；客户端/后续Admin代理对同次未知结果重发应保留该ID，并为新的主动恢复生成新ID。动作审计dedupKey同时包含operator、action、业务requestId和该操作ID。审计和状态/排队同事务，因此提交前中断可重发、提交后响应丢失能重放原动作；已提交动作重放不重排，也不因后来的停用、转让、文件TTL或Billing故障重新执行。权限及格式仍重新验证。原创建幂等键继续只负责原受理，不拿它重新开户。

## 同源资格和锁

EnterpriseAdminRecoveryPolicyService在User READ ONLY REPEATABLE READ快照读取原request/verification/application/claim/当前Owner、phone唯一映射、实际稳定root/member、CONSUMED上传/原文件、ACCEPTED证据、任务与执行事件。无个人实名/付款/阿里云查询，已消费文件不重新检查临时TTL、不重新消费。原根Tenant可按原slug找到创建已提交但provisioning引用未写的中断形态。

原记录、来源/免付款申请、正常Owner、原手机真值/盲索引、claim和文件快照必须一致。普通retry要求原Owner未转挂、request fingerprint仍一致、无另一企业主体或Owner。任务必须source=enterprise_admin、原step/唯一键/User/payload/原资料/verifiedAt匹配，非运行/成功/耗尽，有剩余预算。缺索引/歧义、缺claim/文件/审计/回执、不正常Owner均不猜测修复。

外部subject-check、原verification reconcile及指定账户/钱包/Owner/Tenant proof全部在User事务外。subject occupied可以属于本申请，但所有返回账户必须同一verification/Owner且是正常企业账户，全部集合/计数一致。墓碑、其他主体、删除/暂停/quarantine、历史多账户、原account ID变化、错误绑定及负余额人工形态拒绝自动恢复；截断、矛盾、旧404或依赖故障为UNKNOWN。不会把缺钱包补成0，不返回资金数据。

只有原账户有效、钱包存在、原Owner不变且原服务允许时，缺成员/镜像或未挂载可沿原服务的幂等步骤恢复；已有错误角色/停用成员、错误Owner/绑定不自动覆盖。无法核实的缺已知账户不能重新建账。

retry/recover在外部读取后锁稳定排序的原/当前users->job->provisioning实际行，重新读全证据并与预读签名比较，再检查状态/预算/租约并CAS。没有反向USCC门闩或跨库事务。并发另一个运营/Worker、停用/变号/注销/转让/作废等使预读失效。job缺失的竞争由共同users锁和唯一约束保护，使用create，不能upsert吸收不明竞态。

canRetry在GET记录上采用同一政策：只有decision=RETRY才true。UNKNOWN时false且附显式recovery原因，不把暂不可判断解释为业务自由；原失败状态继续可见。POST动作/原键重放不作外部读取，canRetry保守false，调用GET核实新动作资格。成功GET仍执行第五批实际完整性证明；报告是观察，跨服务不是全局原子快照。

## 恢复矩阵

| 事实 | 决策和操作 |
| --- | --- |
| FAILED_RETRYABLE、原job PENDING/FAILED、预算/归属和原资源安全 | RETRY，原ID合法排队 |
| 已排队的PENDING/VERIFYING/PROVISIONING | QUEUED，等待原Worker |
| PROCESSING、完整有效租约 | PROCESSING，不能人工重排 |
| PROCESSING租约过期、原资源/归属安全、有预算 | TAKEOVER，由原Worker使用新token接管 |
| PROCESSING缺租约元数据 | MANUAL，核实执行记录和预算，不能清零或强制重排 |
| 原PENDING、完整ACCEPTED/claim/CONSUMED证据、无执行事件/root/账户/回执、job确实缺失，Billing也无历史/墓碑 | REPAIR_MISSING_JOB，可补同原verification初次job |
| job缺失但有执行/失败/资源/回执历史 | MANUAL，预算与历史无法证明，不补新job |
| ACTIVE、原完成回执及当前User/Billing完整、job PENDING/FAILED或过期PROCESSING | SETTLE_ACTIVE，只结算原job，不运行建账/成员/挂载，不增加执行次数 |
| 完整ACTIVE、job SUCCEEDED | NONE，无需恢复 |
| ACTIVE资料/资源漂移或终态任务冲突 | MANUAL，保留User ACTIVE事实；自动观察确认冲突时原job可EXHAUSTED，不重新开户 |
| ACTIVE核实依赖不可用 | UNKNOWN，不写假失败、不更改原资源或预算 |
| FAILED_FINAL/EXHAUSTED/VOIDING/VOIDED/已释放/非完成前已转挂 | MANUAL，按既有manage回收/核实，普通retry拒绝 |
| 缺钱包/不明余额/负余额 | MANUAL，核对账务记录，禁止补零钱包/解除墓碑 |

补初次任务不是对所有“审核已保存但job缺失”的自动修复。限定尚未执行的原代办受理；执行或拒绝领取事件、旧状态/预算无法证明时转人工。没有生产扫描或apply命令，没有任意forceRedrive接口。

巡检不修改数据，也不触发排队。limit+1探测后返回hasMore/nextCursor；complete仅在给定afterRequestId后的本段已到末尾且没有UNKNOWN时true，scope明确起点和上限。多页没有跨服务全局快照，不能拿单页结果称全库无问题；大规模性能另验。响应只有必要关联ID/状态判断/时间和通用指引，无手机号、objectKey、payload、token/租约标识或SDK错误。

## 执行预算、晚到任务和审计

代办attempts改为每次成功提交的执行领取次数：在users->job锁下用DB时钟设置新claimToken、increment attempts，并同事务写OUTBOX_CLAIMED。进程死亡也消耗这次预算；失败结算不重复加1，成功/中断同样计入，达到maxAttempts后不再执行网络建账。原自助失败计数语义保持原路径。既有代办attempt值不清零，升级后的新领取在原值上增加。完整ACTIVE仅结算任务不占新执行预算。

Worker读取锁内新job而不是预读payload/counter，验证原键、request、source/User/资料；执行token还绑定原request的唯一job，不能借另一PROCESSING任务token写本申请。无权威代办政策/审计依赖时fail closed。旧enqueue/forceRedrive/start/reentry和旧retry明确拒绝代办源；旧manage仍可按原权限执行核实/回收，自助语义不扩大。

失效/耗尽任务OUTBOX_REJECTED、状态结算和关键审计同事务，恶意或损坏payload不能把别人的verification推成失败。不同token的旧结果不能改变新job、User状态/identity、原完成回执或预算。ACTIVE后Phone正常变更或实际Owner转让时，完整资源核实按当前Owner，只结算任务，不把原快照改回。

RETRY_QUEUED、RECOVERY_JOB_REPAIRED/SETTLED与业务变化同事务；拒绝尝试另写RETRY/RECOVERY_REJECTED并关联已解析原request和原键摘要，关键审计失败回滚全部变化。Pino/Sentry保留静态路径模板，新增路径不泄漏requestId/query。Actor来自签名；System Worker事件不伪装运营或客户。

## 验证和范围

真签名User HTTP、独立PostgreSQL连接及pg_stat_activity等待、专属本地真实对象、真实Billing HTTP/controller/service/DAL。Billing测试宿主只有故障和屏障扩展，资金/生产业务代码没有修改；Publisher/cache是替身，当前schema测试库不等于Billing全迁移通过。

验证包含双review并发、retry/Worker先后顺序、不同主体并发、关键queue/state/审计回滚、submit前后真实child中断、九个开通阶段真实Worker进程失联、原ID/预算、源入口防清零、任务token跨申请拒绝、旧进程仍活着的迟到结果、真实User/Billing转让及旧作废/回收服务。作废竞态测试手动提供原服务要求的FAILED_FINAL前提，之后执行真实旧作废协议和Billing回收，并非直接写VOIDED。

新任务没有新增迁移；最终使用36个完整User迁移空库，遗留代办字段/计数兼容用原值保留场景验证。默认新建/清理门槛及生产历史回填、密钥/全部旧writer升级要求仍不变。原User迁移锁/TenantRepository fixture及Billing边界/历史迁移指纹失败单列，未弱化断言。正式命令、数量和证据见需求目录第六批执行记录；UAT、已部署三服务、OSS/S3实网和生产规模均未宣称完成。
