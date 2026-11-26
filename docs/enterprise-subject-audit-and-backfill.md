# 企业主体历史扫描及受控回填设计

2026-09-30，EAC04 本地交付。占用表及主键约束已由 `20260930000100_enterprise_admin_creation_foundation` 添加；本文件不授权生产扫描、回填或数据清理。共同 writer 接线属于 EAC05。

## 主体键

`EnterpriseSubjectKeyService.normalize` 对历史明文先 trim、再 uppercase，随后验证18位字符集合 `0-9A-HJ-NP-RTUWXY`。不删除内部空白、不做模糊匹配或相似字符替换，不把格式验证当作企业核验。原资料字段仍走原字段加密；扫描原始 Prisma 返回的 uscc 必须用 CryptoService 解密后规范化。

键为 HMAC-SHA256，32字节独立 `ENTERPRISE_USCC_HMAC_KEY`，输入域 `ruidong:enterprise-uscc:v1\0` 后接规范 USCC。缺失、非64hex、复用字段加密或手机号盲索引密钥时拒绝生成键，无明文退化。旧自助尚未调用新键服务，兼容部署不会因暂缺新配置改变旧流程。所有共同 writer 使用同一密钥；禁止滚动部署时混用密钥。`keyIdentity` 是固定哨兵码的域 HMAC，用于比对扫描和执行是否使用同一密钥，不是密钥本体。密钥轮换需要单独版本/重建索引方案。

## 只读工具与报告

从 User 根目录执行，提前在当前子进程环境提供 `USER_DB_AUDIT_URL`、`ENTERPRISE_USCC_HMAC_KEY`、正确的 `EMAIL_PHONE_ENCRYPTION_KEY`、`BILLING_SERVICE_URL`、`USER_TO_BILLING_TOKEN`；内部版本按运行环境配置。连接串和密钥不写报告、工单或日志。

```powershell
pnpm.cmd --filter @ruidong/api exec ts-node scripts/audit-enterprise-subjects.ts --output D:\明确目录\新的扫描报告.json
```

必须显式指定 User 审计库连接；不自动继承 DATABASE_URL、不加载部署 .env。生产建议用仅有 User 表 SELECT 权限的账号。工具没有 apply 模式，额外参数被拒绝。输出要求绝对新文件路径，用同目录临时文件和硬链接原子发布，已有报告不覆盖；文件系统不支持硬链接时失败，不退化到覆盖写入。失败不输出原始 Prisma、HTTP 或配置异常，避免连接和资料泄漏。

User 查询在 REPEATABLE READ + READ ONLY 事务中执行，有30秒单语句、120秒事务上限；认证按ID每200条读取，认证、申请、开通、claim 各最多20,000条。超过限制整次失败，不能报告完整扫描；超过此规模需另行实现按冻结快照分片/流式方案，不任意去掉内存边界。数据库事务提交后逐主体调用 Billing `POST /enterprise-accounts/subject-check`，逐原 verification 调 reconcile；没有跨服务一致性快照，报告记录 User snapshot、扫描时段和各主体 Billing 观察时间。

报告包含 formatVersion、scope、counts、脱敏 findings、主体 HMAC 键、认证/申请/开通/账户ID、候选归属、分类及原因。没有明文信用代码、企业名、电话、执照objectKey或错误原文。业务关联ID仍是内部资料，应按运维证据权限保管。`reportSha256` 对不含自身字段的 JSON.stringify(report) 做 SHA256，执行审批保存原报告和摘要。

`complete=true` 仅表示本限定范围读取与依赖检查完成，不代表历史无冲突、可开放新受理或获准回填。`automaticBackfillAllowed` 恒为 false。Billing异常、返回截断或 reconcile 格式矛盾时 complete=false，受影响主体无候选；CLI保留报告并以退出码1结束。配置、数据库、容量、发布文件失败时无完整报告并返回1。

分类：CANDIDATE_CLAIM 是唯一活认证且当前已读取事实没有冲突的待复核建议；ALREADY_CLAIMED 是已有一致的活占用；MANUAL_REVIEW 绝不选择胜者。没有“自由新建”结论，历史 PENDING/待付款等也应保留占用。

## 生产历史主体登记入口

`apps/api/scripts/prepare-prod-enterprise-subjects.cjs` 是北京生产专用入口，但脚本随镜像存在不表示已获生产执行授权。它只接受 `prod-aliyun-beijing`、`raytone-prod-aliyun-beijing`、`ruidong_console`，并强制要求 Pod 实际 namespace 与 production runtime 标记匹配。test/UAT 入口不能通过修改参数或伪装环境复用于生产。

入口按 `plan -> validate -> reserve -> reserve` 使用：

- `plan` 只读 User 快照和 Billing HTTP 事实，输出稳定的 `planSha256`、数量和阻断原因，不输出 USCC 明文或 HMAC 密钥。
- `validate` 必须携带刚取得的 `expectedPlanSha256`，在 5 秒锁等待和固定锁序下尝试全部登记，然后强制回滚并证明 claim 与审计均未变化。
- `reserve` 还必须携带固定操作 UUID、获批变更单号和精确授权短语 `AUTHORIZE_PRODUCTION_ENTERPRISE_SUBJECT_RESERVATION`。它只新增缺失的 claim 和对应审计；再次使用原输入执行必须 `inserted=0` 且全部 `reused`。
- 仅单一、未释放、审计完整且无冲突的历史主体可执行。重复主体、已释放历史、结构孤儿、Billing 不可用/截断/矛盾及其他 `MANUAL_REVIEW` 会阻断整批；脚本不会选择 Owner、释放记录、修复账户或改动余额、Tenant、付款和开通资源。

所有模式都必须从标准输入读取 JSON。生产连接、HMAC Secret、内部服务令牌只能在获批执行窗口由 Pod 环境注入，不写入文件、命令历史或报告。生产执行顺序、JSON 模板、证据归档和回退步骤由 GitOps 发布手册维护；在创建入口关闭、生产 Secret 就绪、只读扫描完成并获得生产写入授权之前，不得运行 `validate` 或 `reserve`。

| 原因或发现 | 处理口径 |
| --- | --- |
| DUPLICATE_LIVE_VERIFICATIONS | 隔离全部相关认证，不按最早/最新/状态自动选择 |
| RELEASED_HISTORY_ONLY / RELEASED_HISTORY_REQUIRES_EVIDENCE / RELEASED_CLAIM_REQUIRES_EVIDENCE | 转让、作废、释放证据及 Billing 残留共同核实；不自动复用 |
| MISSING_USCC / INVALID_OR_UNREADABLE_USCC | 区分资料缺失和密钥/密文读取问题，禁止推断主体为空 |
| normalizedVariantVerificationIds | 只报告历史大小写、空白变体；不原地改企业资料 |
| REJECTED_REQUIRES_EVIDENCE / FAILED_OR_VOID_PROVISIONING | 失败/驳回/回收不自动释放代码 |
| CLAIM_POINTER_MISMATCH / CLAIM_NOT_ON_LIVE_VERIFICATION / USER_REFERENCE_OWNER_MISMATCH | 认证、申请、开通和claim归属人工对账，不改绑 |
| ORPHAN_OR_NON_ENTERPRISE_REFERENCE | 申请/开通指向缺失或非企业认证，保留并人工核查 |
| BILLING_TOMBSTONE / BILLING_HISTORY_OR_BLOCKED | 墓碑、停用、软删、quarantine 均不视为自由代码 |
| MULTIPLE_BILLING_ACCOUNTS / BILLING_OWNER_OR_VERIFICATION_MISMATCH / BILLING_USCC_OR_SNAPSHOT_MISMATCH | 原链路和Billing快照对账，禁止新增verification恢复 |
| BILLING_PARTIAL_RESOURCES / ACTIVE_RESOURCES_INCOMPLETE | 缺钱包、成员、挂载或ACTIVE回链不足；原记录修复评审 |
| BILLING_RESULT_TRUNCATED / BILLING_DEPENDENCY_UNAVAILABLE | 证据不完整，停止自动决策，重新获取完整事实 |

扫描仅覆盖 User 企业认证及其关联；Billing-only 孤儿企业、User已物理消失的资料和不含USCC的墓碑，不能由 USCC 查询完整枚举。启用前需 Billing 权威另行受控只读清点，并与 User 报告对账。不能把现有 hazards 列表当成全部 Billing 企业清单。

## 幂等登记与人工治理边界

1. 冻结范围、报告摘要、密钥 identity、候选和人工决定清单，记录操作者、变更单及审批。只允许完整证据中的明确候选；全局 findings/遗漏清点未处理不得启用新入口。
2. 确认全部自助 writer 使用共同占用版本；旧 writer仍运行时采用获授权的受控写入窗口及补扫。只关闭代办入口不足以保护扫描快照。
3. 每个主体执行前重新读取原认证、申请、开通和 Billing lookup/reconcile。外部调用在 User 事务外；状态、Owner、释放/墓碑、代码或claim改变时记 STALE_SKIPPED，不能沿用旧候选。因无分布式事务，必要时在最后授权窗口补扫及核对。
4. 事务锁序 USCC advisory → 原相关 users稳定顺序行锁 → 原认证行锁。验证规范代码和HMAC仍一致、恰一合法live归属；使用主键INSERT及冲突后重读，不用无条件upsert覆盖归属。
5. 已存在相同未释放claim且verification/user完全一致时 ALREADY_APPLIED；归属不同或已释放时 CONFLICT_MANUAL。同事务写不可变回填审计（专门 action、SYSTEM/受信运营、correlation/变更单和脱敏关联）；审计失败整笔回滚。人工批准释放/再占用需独立CAS及保留前后证据，不能套用普通回填。
6. 有界分批，每条保留 APPLIED/ALREADY_APPLIED/STALE_SKIPPED/CONFLICT_MANUAL/FAILED 结果。中断后同清单重跑不重建认证、申请、企业或执照；失败不清 claim，不变更Billing资金。复扫核对占用数量、全部来源writer和冲突清单才进入发布门槛。

生产具名入口只实现上述无冲突历史主体的保守登记，不实现重复主体裁决、释放、Owner 变更或账户修复。真实生产扫描、`validate`、`reserve`、人工冲突处理和功能启用仍分别需要授权；单元/隔离真库结果、只读 HTTP 夹具报告均不等同生产历史结论。
