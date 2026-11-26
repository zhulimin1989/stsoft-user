# Codesphere 用户门户

Codesphere（睿动）的公开用户门户与 User API 门面。本上下文负责身份、工作区成员、本地 ApiKey、工单与实名相关体验；资金账本与推理 Gateway 不在本上下文内。

## Language

### Identity & access

**User**：
可登录的自然人。拥有资料与凭证；本身不是计费或用量的范围边界。
_Avoid_: 单独说 Account、client、buyer

**User Identity**：
User 与外部 IdP 的绑定（`provider` + `subject`）。国内 Logto 平面仅已验证的手机/邮箱可自动绑定到已有 User；Auth0 Bearer 守卫路径不自动开户，首次绑定只走登录/回调。
_Avoid_: 单独说 Identity、external account；把 Platform Session 叫 User Identity

**Auth Provider**：
部署平面：海外 Auth0 或国内 Logto。由 region 推导，决定 IdP 入口与国内实名/购买门禁，不决定 JWT 形态。
_Avoid_: 用 AUTH_PROVIDER 环境变量当运行时真相而忽略 deployment snapshot；把 Auth Provider 当成「有没有登录」

**Platform Session**：
门户登录成功后签发的 httpOnly cookie（`access_token`、`refresh_token`），主体是本地 `users.id`。浏览器调 User API 的常规会话；refresh 走 `/api/auth`。
_Avoid_: 把 Authing 服务端 token 缓存或 SSO `id_token` 叫 Platform Session

**SaaS SSO Broker**：
可选 OIDC 发行面：外部机密客户端凭已有 Platform Session 换短时 `id_token`。通过 Auth0/Logto 认证后，也不另存一套密码。
_Avoid_: 把 SSO 当成第三套登录平面；把门户 JWT 直接当下游产品的 access token

**关系（工作区）**：
User 通过 Tenant Member 加入零到多个 Tenant；`User.currentTenantId` 是上次持久化的控制台选择。Current Workspace 是**单次请求**上经成员校验的 Tenant，不等于 User Identity State。Personal Tenant 与 enterprise Tenant 可并存；企业开通不自动改 `currentTenantId`。Token Plan 控制台请求走 Personal Tenant，与当前控制台工作区解耦。Billing 侧工作区是 Workspace Mirror 的投影，成员关系权威在本地 Tenant Member。

**Tenant**：
表 `tenants`、路由 `/tenants`。成员关系、ApiKey 与计费 scope 的持久化边界；`type` 为字符串列。不是单独的 Workspace 表。
_Avoid_: 把 Workspace 当作表名/API 名；用遗留 `TeamMember` / `team_members` 当现行成员模型

**Workspace**：
产品侧对 Tenant 的叫法（密钥、用量、成员、预算）。API/DB 仍叫 Tenant；序列化进 `TenantContext`。
_Avoid_: 把数据库实体叫 Workspace；把错误文案里的「团队」当成第三种持久化模型

**Tenant Type**：
`personal` | `team` | `enterprise`（`@ruidong/shared`；Prisma 无枚举）。personal 由系统 `ensurePersonalTenantForUser` 创建（slug `personal-{userId}`），不可删除。team 由用户在**个人主体**下 `POST /tenants` 创建。enterprise：**开通主区**仅 `EnterpriseProvisioningService.ensureEnterpriseTenant`（slug `enterprise-{verificationId}`，ACTIVE provisioning.tenantId）；**仅当当前工作区=该开通主区且角色为 owner** 时可再建**部门工作区**（产品名；落库仍 `type=enterprise`，服务端强制 slug `enterprise-ws-*`），写入同一 `tenants.billing_account_id`，先 mirror 再 `attachEnterpriseTenant`。开通主区不可自助删除（转让/运营作废）；部门区可删（Key/余额校验 + 尽量 detach）。不得落成 `team`。裸请求 `type: enterprise` 在非企业主体下仍被拒绝。
_Avoid_: 把 schema 里允许的 `enterprise` 当成个人主体下可自助创建；把企业下新建工作区落成 `team`；用 `parent_id`/`department` 类型表达部门区；在部门区上下文创建部门区；删开通主区

**Current Workspace**：
本次 HTTP 请求的操作 Tenant：`X-Tenant-Id` 优先于 `User.currentTenantId`；须存在 active Tenant Member 且 Tenant `status=active`、未软删。带头但无权限 → 403。头覆盖只影响本请求；写入 DB 发生在 `POST .../switch` 或 `GET /tenants/context` 对账。Web 用 localStorage `raytone.currentTenantId` 带头，不是服务端真相。
_Avoid_: 把 User Identity State 或「已开通企业」当成当前工作区

**Account Subject**：
控制台列表过滤（`belongsToCurrentAccountSubject` / `belongsToCurrentSubject`）：Current Workspace 为 enterprise 时展示同一 `billingAccountId` 的全部 enterprise Tenant（主区 + 部门区；无 id 时退化到当前 id）；否则隐藏所有 enterprise Tenant（个人与 team 同桶）。右上角账号切换每个计费账户一条。context 下发 `enterpriseRootTenantId`（ACTIVE provisioning.tenantId）与 `accountSubjectName`；根判定与主账务门禁、创建/转让入口均认该 id，**不用「同账户最早创建」兜底**。企业管理员转让仅在开通主区；级联同账户各部门区 owner→新管理员、原 owner→member。「另一家企业」= 其他 billing 账户的开通主区 owner。
_Avoid_: 把 Account Subject 当成第四种 Tenant Type；用 `parent_id` 表达企业多工作区；把部门工作区名当成企业账号名；部门成员因查不到主区 provisioning 被当成「认证未完成」；在部门区转让企业管理员

**Tenant Member**：
`(tenantId, userId)`；`role` 为 `owner` | `member`；`status` 为 `active` | `inactive`。`owner` 须与 `Tenant.ownerUserId` 一致。active 才计入访问与列表。
_Avoid_: TeamMember（遗留表）；`admin` / `billing_admin`（设计文档角色，代码未实现）

**Tenant Invite**：
邀请记录：`pending` → `accepted` 或 `revoked`。自助邀请角色只能是 `member`。已知 active 用户可直接入会；否则待登录后按已验证联系方式认领。
_Avoid_: 把 Invite 当成独立访问令牌端点；把 Prisma 列默认 `accepted` 当成创建时的业务状态（创建写入 `pending`）

**Personal Tenant**：
每 User 一条，slug `personal-{userId}`。登录/`GET /tenants/context`/`GET /token-plan/context` 会确保存在；`currentTenantId` 为空时写入它。不可删除。
_Avoid_: 单独说 Personal account；假定它等于 Token Plan 以外的所有资金主体

**Main Account Workspace**：
`isMainAccountWorkspace`：personal 恒为真；enterprise 仅当 `role === owner` **且** `id === enterpriseRootTenantId`（无该字段时退化为标准开通 slug）；企业下部门工作区与 `team` 为假。门禁 `/workspace`、`/credits`、`/credits-detail`、`/invoices`。侧栏 `rechargeRoleOnly` 另要求 `role === owner`。
_Avoid_: 单独说 Main account；企业 member 或部门工作区当成可充值主体；用「同账户最早创建」冒充主区

### Verification

**Realname Verification**：
国内平面（Logto）下个人或企业主体的实名证明记录（`PERSONAL` | `ENTERPRISE`；`PENDING` | `VERIFIED` | `REJECTED`）。企业行 `VERIFIED` 只表示二要素通过，不等于企业账户已开通。
_Avoid_: 单独说「已认证」——须标明轴（verification 记录 / 开通 / 成员继承 / 购买资格）

**User Identity State**：
User 已开通的最高实名主体档位（`NONE` | `PERSONAL` | `ENTERPRISE`）。`ENTERPRISE` 仅在 Enterprise Account Provisioning 到达 `ACTIVE` 时写入，不是 verification 通过时，也不表示当前选中了企业 Tenant。
_Avoid_: 用「当前身份」指代正在操作的 Tenant 或购买资格

**Enterprise Account Provisioning**：
企业操作主体的异步开通轴（`PENDING` / `VERIFYING` / `PROVISIONING` → `ACTIVE`，或失败 / `VOIDING` → `VOIDED`）。与审核轴正交：阿里云通过后不会自动进入开通。补偿任务可与 Onboarding Provisioning 共用同一 outbox 表（`step=enterprise_account_provision`），业务含义仍是企业开通，不是注册默认套餐。
_Avoid_: 用「企业已认证」指代 ACTIVE；把审核批准当成已经开通；把 Onboarding Provisioning 行当成企业账户状态

**Enterprise Onboarding Application**：
企业付款与人工审核轴（`AWAITING_PAYMENT` → `PENDING_REVIEW` → 批准或驳回），与一条 Enterprise 的 Realname Verification 一一对应。批准后才 `startProvisioning`。
_Avoid_: 把 Application 叫 Provisioning；把付款提交当成账户已开通

**Enterprise Workspace Verification**：
`getEnterpriseWorkspaceVerificationStatus`：当前 Tenant 为 enterprise、调用者为 `role=member` 且不是 `ownerUserId`，且该 `tenantId` 上 Enterprise Account Provisioning 为 `ACTIVE` 时，`managedByOwner: true` 且 `verified` 随开通状态。owner 不走继承，用自己的 verification / provisioning。
_Avoid_: 说成员「共用了 owner 的实名记录」；owner 也算 inheritance

**Purchase Subject**：
国内购买资格所依据的当前 Tenant：个人/团队 Tenant 需要 PERSONAL `VERIFIED`；企业 Tenant 需要当前 User 为 `owner` 且该 Tenant 的 Provisioning 为 `ACTIVE`。权威断言在 User API 的支付代理（`assertCanPurchase`），不是 Billing Service。
_Avoid_: 用 User Identity State 判断能否购买；国际平面（Auth0）无此门禁


### Products & money

**Product**：
计费目录中的可售卖产品线（`id`、`slug`、`billingMode`、可选 fulfillment mode）。经 billing 列出；门户用 env / product-context 解析。
_Avoid_: 用 Plan 指 Product；不限定就说「该产品」（须区分 PAYG / Token Plan / 转售）

**PAYG**：
`billingMode` 为 `PAY_AS_YOU_GO` 的产品：充值、工作区级 API-platform 密钥、按产品可见的模型目录。
_Avoid_: 用 Credits 指现金余额

**Coding Plan**：
`billingMode` 为 `CODING_PLAN`：按 entitlement 实例售卖的套餐（自营或供应商转售）。
_Avoid_: 在 mode 为 CODING_PLAN 时仍称 Subscription

**Token Plan**：
Coding Plan 在门户/产品侧的名称与 `/token-plan` 表面。UI/路由优先用本词；谈 `billingMode` 或 entitlement API 时用 Coding Plan。
_Avoid_: 不加限定地混用 Token Plan 与 Coding Plan

**Credits**：
来自 billing 的、按产品的额度/消耗投影（`/billing/credits*`）。不是现金余额。
_Avoid_: Balance、allowance（除非确指那些 billing 字段）

**Balance**：
来自 billing 的资金钱包投影（充值/消费）。不是 Credits。
_Avoid_: 用 Credits 指金钱

**Order**：
Billing 侧一次购买意图。`orderType` 为 `SUBSCRIPTION` | `RECHARGE` | `BUNDLE` | `BOOSTER_PACK`。User API 校验后转发；入账与支付回调由 Billing Service 处理。企业 onboarding 对公打款不是 Order。
_Avoid_: 用 Payment 指 Order 行；把 Coding Plan 购买当成第五种 orderType

**Coding Plan Entitlement**：
Coding Plan 购买在 billing 上的实例（含 `fulfillmentMode`、有效期）。驱动 Token Plan Key 限额与转售防重。门户结账仍用 `orderType: SUBSCRIPTION`。
_Avoid_: 把 Entitlement 叫 Subscription 行而不提 Coding Plan

**Provider Resale**：
Coding Plan 的 `fulfillmentMode=provider_resale`：上游供应商履约。同一 `planId` 在有效期内不可再下一笔 SUBSCRIPTION（User API 在创建前拦截）。
_Avoid_: 与自营 `platform_model_package` 混称「套餐」而不标明 fulfillment

**Payment Agreement Consent**：
国内平面下用户对支付相关协议版本的同意，记在 user DB；转发 `/payment/create` 前从 payload 剥离，Billing Service 不存协议版本。
_Avoid_: 把协议同意当成 billing 订单字段；国际平面（Auth0）无此门禁

**Invoice Application**：
Billing 侧的开票申请（状态从待审到已开票/驳回/作废等）。门户所称「发票」通常指本对象，不是本仓实体；金额按已消耗本金，不含未消耗充值与赠送金。
_Avoid_: Receipt（支付回执）；假定申请一提交就有税号 PDF

**Invoice Profile**：
可复用的开票抬头（个人/企业、票种等）。提交申请时冻结为 snapshot，与事后改抬头解耦。
_Avoid_: 把 Profile 当成已开具的发票

**Invoice Line Description**：
同一套 billing 发票 API 上的产品线标签：`RAYTONE_API`（控制台按量）与 `TOKEN_PLAN`。门户按此过滤与提交，不是两套计费服务。
_Avoid_: 用不加标签的「发票列表」混两线数据

### Keys & models

**ApiKey**：
本地凭证记录，范围是 `tenantId`（可选 `productId`、可选 `codingPlanEntitlementId`）。创建者 `userId` 仅作审计，不是用量范围。
_Avoid_: 单独说 Key；upstream key；virtual SaaS key

**ApiKey Provisioning**：
本地 ApiKey 相对 Billing Service 镜像的生命周期（`PROVISIONING` → `ACTIVE` / `SUSPENDED` / `FAILED` / `REVOKED`）。本仓在 billing 镜像成功后把本地标为可用；Gateway 运行时是否已生效不由 User API 写入。
_Avoid_: 单独说 provisioning；与 Onboarding Provisioning、Enterprise Account Provisioning 混用

**API-Platform Key**：
无 Coding Plan entitlement 的 ApiKey；走 PAYG / api-platform 路由；不得绑定 CODING_PLAN 的 Product。
_Avoid_: Token Plan key

**Token Plan Key**：
绑定 Coding Plan entitlement 的 ApiKey；走 Token Plan 路由与限额。
_Avoid_: API-platform key；在 Coding Plan Product 上建「通用密钥」

**Model Catalog**：
面向用户的脱敏模型列表/详情（`/v1/models/catalog`），可按 Product 的 PAYG 可见性与定价过滤。
_Avoid_: Gateway 的 `/v1/models`（user 运行面不提供）

### Mirrors & provisioning

**Onboarding Provisioning**：
注册后的异步计费副作用：默认免费套餐与增长归因。补偿任务与企业开通可共用 outbox 表，但本词只指注册步骤，不是 Enterprise Account Provisioning。
_Avoid_: 单独说 provisioning；把 `enterprise_account_provision` 步骤叫 Onboarding

**User Mirror**：
把 User 资料投影到 Billing Service。当前主要随管理端改档入队，终端用户自行改资料不保证立刻出现在 billing。
_Avoid_: 把 User Identity（IdP 绑定）叫 Mirror

**Workspace Mirror**：
把 Tenant 与成员关系投影到 billing。成员变更 outbox 的 `eventType` 含 `workspace_member.updated` / `removed` / `mirrored`；企业 owner 转让为 `workspace.owner.transferred`（走 `transferEnterpriseOwner`，不是普通成员 payload）。创建路径见 ADR 0009。
_Avoid_: 假定所有 Tenant 创建都走同一条镜像路径；用成员镜像事件表示企业转让

### Support

**Support Ticket**：
用户支持工单（`Ticket` + `TicketMessage`），落在 user DB，按 **User** 隔离（无 `tenantId`）。用户可创建与回复；关闭与指派属运营侧能力。架构文档中的「当前租户范围」尚未实现。
_Avoid_: GitHub Issue / wayfinder ticket；把工单当成 Tenant 范围资源

**Internal Note**：
工单消息上 `isInternal=true` 的运营备注；用户详情接口不返回。
_Avoid_: 把用户可见回复叫 Internal Note

### Boundaries (terms)

**User API**：
本仓 Nest 门面（`apps/api`）：认证、租户、密钥、代理。不是推理 Gateway，也不是 billing 权威。
_Avoid_: 单独说 Backend、admin API

**Billing Service**：
拥有产品、套餐、订单、余额、entitlement 与密钥镜像的外部系统。本上下文只做代理与镜像。
_Avoid_: 把 user DB 当作资金真相源

**Gateway**：
模型调用的公网推理 Base URL。不托管在 user 运行面上。
_Avoid_: 把 user-api 路由称作「网关」

2026-10-08：EAC18补充后台代办review history有界只读及旧认证快照的来源/核实/付款方式，READ ONLY事务，无Billing/对象依赖，详见docs/enterprise-admin-history-read.md。关键受理、Owner/占用、消费、outbox预算和资金规则保留。Admin EAC17/18本地UI接线，不表示生产/UAT或正式EAC19/20已完成。

2026-10-08第十批：EAC19/EAC20在新专属PG/local对象/真实三服务及浏览器上补正式矩阵，User空库36与33→34→36历史升级及最终checksum通过；新增自助重提/改码和代办重叠验证，个人非零资产五组保留。Billing全历史迁移仍被既有指纹检查阻塞，旧检查失败保留，不能称M4全部通过。见docs/enterprise-admin-formal-validation.md；EAC21/22、UAT、发布及生产启用未执行。

2026-10-08第十一批：EAC21补真实自助付款/review/旧manage补救、普通member/部门和门户原组件切换、非零TokenPlan/优惠券/Key保留；EAC22执行全量与构建，测试夹具/权限清单最小补齐。User根build及独立类型/Web281通过，旧lock_timeout根门槛仍阻塞；完整Billing财务EXPANDED阶段不可建账、迁移CRLF根因及全量失败另记录，不能称M4通过。见docs/enterprise-admin-regression-and-delivery.md；没有生产/UAT/发布。

2026-10-08第十二批：用户授权具名历史锁治理，旧SQL/checksum/baseline保留，以精确政策/hash/受控部署入口及连接级≤5s锁预算收口；负对照与真双连接锁队列验证通过。完整Billing财务契约下的破坏钱包夹具仅改为声明的历史LEGACY_DIRTY资源，保留原恢复/状态/预算断言，业务算法未改。最终根/全量和空库/33→34→36证据见需求第十二批及docs/enterprise-admin-blocker-closure.md；不表示生产/UAT/发布。
