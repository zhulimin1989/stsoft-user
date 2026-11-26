# 后台代办企业开户是独立来源的已放行申请

Status: accepted for implementation, 2026-09-30；产品后续反馈可修订。

运营具有 `admin.page.enterprise_accounts.review` 权限，并完成线下企业核实后，可以提交企业资料、营业执照和客户指定的已注册正常用户，一次受理企业开户。后台代办不要求个人实名认证，不要求客户打款或另一次常规审核，不新增客户线上确认、授权材料或通知；进入提交核对时，企业名称与统一社会信用代码必须通过现有阿里云企业二要素核验。

这是 ADR-0007 的限定例外：自助企业认证继续按原核验、付款和人工批准流程执行；审核轴与开通轴继续正交。后台代办申请来源为 `ADMIN_ASSISTED`、运营审批方式仍为 `admin_offline`、付款方式为 `ADMIN_WAIVED`，受理时写 `APPROVED` 与可信运营身份。`admin_offline` 表示审批来源，不再表示跳过企业二要素；不得全局开启 fake/bypass。

Admin 只代理 User 内部管理接口。User 校验服务调用身份、签名管理员上下文及 review 权限，管理企业资料、Owner 资格、请求幂等、文件归属和开通编排。Billing 仍是企业账户、钱包、资金及最终信用代码唯一性的权威。没有跨库事务和跨库 Prisma 访问。

User 受理在同一事务保存请求、主体占用、认证快照、已放行申请、执照关联、PENDING 开通记录、关键审计和开通 outbox；事务内无远程调用。异步复用现有企业开通 worker，完整链路到 ACTIVE 才算成功。重复提交及原记录重试不重建主体，不重置正在运行、已成功或耗尽的任务。作废、释放、转让及墓碑防护继续生效。

跨入口按规范化 USCC 共同占用，同用户资格在 users 行锁内复核。已有其他企业 Owner 或在途企业申请不可覆盖，普通企业成员不直接视为 Owner。失败、停用和历史墓碑不自动释放占用；历史冲突先扫描，回填和人工处理另行授权。

临时上传会话归上传运营，默认24小时过期且可配置；受理后执照保留。一期仅 domestic/authing 平面开放新受理，发布开关和 worker 开关分开；停新建仍可查询及恢复已受理请求。个人 Tenant、余额、权益和 currentTenantId 保留，不触发新客赠额、充值、授信或余额迁移。

详细接口和事务契约见 [实现契约](../enterprise-admin-creation-contract.md)。本 ADR 记录开发口径，不表示功能已经上线或已获生产发布授权。

EAC05/06 已实现共同占用及 review 级内部选人。共同保护默认关闭，必须在全部 writer 升级、独立密钥和获授权历史回填就绪后开启；改码不能安全证明时转人工，失败/软释放/墓碑保留代码。writer、锁序、实际查询与提交复核边界见 [生命周期说明](../enterprise-subject-writers-and-lifecycle.md)。

2026-10-07：EAC07/08已实现运营上传/私有读、消费事务能力、租约清理及删除墓碑复查、关键/拒绝审计与去重、日志/遥测脱敏；完整受理和开通状态生产接线仍属EAC09/10。状态与调用约定见 [文件与审计说明](../enterprise-admin-files-and-audit.md)。

2026-10-07第五批：EAC09/10已接线完整事务受理、原outbox及执行token防护、Billing最小只读完整性证明、ACTIVE同事务回执/审计、记录/分页/原键查询。详情见 [受理与完成说明](../enterprise-admin-admission-and-completion.md)。回执不是新业务状态；POST幂等重放读本地原状态，记录GET另核实当前下游资源。原记录retry和巡检恢复仍属EAC11/12，Admin代理/UI及生产启用未执行。

2026-10-07第六批：EAC11/12接入原review retry、空对象受控recover和只读有界巡检；原动作通过可信签名操作ID及事务审计幂等，代办执行领取时持久计次以覆盖进程中断。完整ACTIVE仅结算原job，尚未执行的原受理才允许补缺初次job，其余歧义转人工。详见 [重试与恢复说明](../enterprise-admin-retry-and-recovery.md)。Admin代理/UI、生产扫描/apply与启用仍未执行。

2026-10-08第九批：为EAC18补review的原request/原可信键历史有界只读接口和旧认证快照来源/方式字段。成功读取READ ONLY REPEATABLE READ、无Billing依赖，不改变状态/预算/文件/资金；见 [读取说明](../enterprise-admin-history-read.md)。EAC17/18 Admin UI已本地接线，未执行正式EAC19/20或生产/UAT。

2026-10-13修订：测试反馈要求“核对提交资料”验证企业名称与统一社会信用代码。本入口复用自助侧 `EntElementVerifyV2` provider，只有 `consistent` 才可进入确认；不一致、未查得、配置缺失、额度或依赖故障均 fail-closed。User 返回绑定运营、企业资料和本次幂等键的短时 HMAC 凭证，最终受理校验该凭证；兼容旧可信调用时在事务外补核验。正常页面流程只调用一次 provider，数据库事务内仍无阿里云调用。
