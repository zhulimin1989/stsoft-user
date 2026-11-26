# codesphere-user 技术架构与业务需求说明

本文档基于 `origin/test` 分支截至 2026-06-22 的代码现状整理，覆盖 `codesphere-user` 仓库的技术架构、运行边界和业务需求。

## 1. 仓库定位

`codesphere-user` 是公开用户门户和用户 API facade 仓库，负责注册登录、用户资料、租户/工作区、API Key 本地状态、用户侧工单、实名认证、Auth0/Authing 集成、用户门户前端，以及对 billing/payment 的用户侧代理。

本仓库拥有：

- `apps/web`：公开用户门户前端。
- `apps/api`：user API runtime，生产入口为 `dist/main.js`。
- `packages/shared`：前后端共享类型、Zod schema 和错误码。
- `apps/e2e`：用户 API 级 e2e 测试。
- `apps/api/prisma`：`ruidong_console` 的 Prisma schema、迁移、seed 和生产 bootstrap。

本仓库不拥有：

- 计费、支付、订单、余额、订阅和 Gateway 入账权威数据。
- 后台管理员账号和后台权限体系。
- Publisher/Gateway runtime 写入权。生产 `USER_LEGACY_PUBLISHER_SYNC_ENABLED=false`，运行时写入由 billing/ops 负责。

## 2. 技术架构

### 2.1 总体形态

仓库采用 pnpm workspace：

- 根目录脚本负责编排 shared build、Prisma generate、API build、web build、测试、e2e 和数据库边界检查。
- `apps/api` 是 NestJS 11 + Fastify 服务，使用 Prisma、Redis、JWT、Passport、Auth0/Authing、BullMQ、Pino、Sentry、Prometheus 和阿里云实名认证/验证码能力。
- `apps/web` 是 React 19 + Vite 用户门户，使用 React Router、Zustand、i18next、Base UI、lucide-react、sonner、Recharts 和 Sentry。

### 2.2 API 运行时

user API 的入口是 `apps/api/src/main.ts`：

- 启动前执行 `instrument.ts` 初始化 Sentry/OpenTelemetry。
- 默认设置 `RUIDONG_SERVICE=user-api`。
- 生产环境使用 Node cluster，最多 4 个 worker，支持 SIGTERM/SIGINT 优雅关闭。
- 使用 Fastify，开启 4MB body limit、300 秒请求超时和 72 秒 keep-alive，适配流式/长上下文请求。
- 注册 cookie、Helmet/rate-limit 等安全插件。
- 注册 runtime plane guard，限制服务以 `user` 平面运行。
- 对支付通知代理路径捕获 raw body，然后转发给 billing 验签。
- 全局前缀为 `/api`，URI versioning 前缀为 `/v`。
- 非生产环境暴露 Swagger：`/api/docs`。
- 默认监听 `PORT` 或 `3000`。

`AppModule` 装配以下能力：

- `PrismaModule`：连接用户域数据库。
- `RedisModule` 和 `RateLimitModule`：缓存、限流和安全插件。
- `AuthModule`：本地登录、Auth0、Authing、验证码和 JWT。
- `UserModule`：用户资料、账号安全和用量聚合。
- `TenantModule` / `MemberModule`：工作区、成员和邀请。
- `ApiKeyModule`：API Key 本地创建、查询、启停、吊销和 provisioning outbox。
- `BillingProxyModule` / `PaymentProxyModule`：对 billing/payment 的用户侧代理。
- `VerificationModule`：个人/企业实名认证和购买资格校验。
- `InternalModule`：供 admin/billing 调用的 user internal API。
- `IntegrationModule`：BullMQ webhook 和同步集成。
- `ModelCatalogModule`、`TicketsModule`、`MetricsModule`。
- `HttpExceptionFilter`：统一错误响应。

### 2.3 前端架构

`apps/web` 是用户门户 SPA：

- `app.tsx` 定义登录、注册、OAuth callback、支付结果页、公开模型/文档页和受保护控制台页面。
- `ProtectedRoute` 保护登录后页面。
- `PlatformLayout` 统一导航、侧栏、顶栏和门户布局。
- `RealnameGate` 用于需要实名后才能使用的页面，例如 API Key。
- `MainAccountWorkspaceOnly` 限制充值、账单明细、发票和工作区设置仅主账号工作区可访问。
- lazy chunk 加载通过 `lazyWithChunkReload` 处理部署后旧 chunk 失效。
- API 调用集中在 `src/lib/api-client.ts`、`src/lib/api-base.ts` 和各 feature 内部 hooks/components。

前端主要页面：

- 认证：登录、注册、Auth0 callback、Authing callback。
- 账户：账号信息、改密、换手机、换邮箱、注销。
- 实名认证：个人/企业实名提交和状态展示。
- 工作区：创建、切换、删除工作区，成员邀请和管理。
- API 平台：API Key、Activity/用量、Credits/充值、充值明细、Billing。
- Token Plan / CodingPlan：Raytone 自营配额、权益、三方市场、已购套餐、账单、发票。
- 模型与文档：公开模型目录、模型详情、用户指南、API reference、法律协议。
- 支付结果：Stripe success/cancel。

### 2.4 数据所有权

user API 拥有 `DATABASE_URL` 对应的 `ruidong_console`。主要模型包括：

- 用户身份：`User`、`UserIdentity`。
- 实名认证与协议：`UserVerification`、`UserAgreementConsent`。
- 运行时配置：`RuntimeConfig`。
- onboarding outbox：`OnboardingProvisioningOutbox`。
- 租户/工作区：`Tenant`、`TenantMember`、`TenantInvite`。
- API Key 本地状态：`ApiKey`、`ApiKeyProvisioningOutbox`。
- 用户侧组织和支持：`TeamMember`、`Ticket`、`TicketMessage`。

`PrismaService` 使用 `DATABASE_URL`。在配置了 `CryptoService` 时，Prisma 扩展会自动加密/解密 `user.email`、`user.phone`，并加密/解密实名认证中的企业名称和统一社会信用代码；个人姓名和身份证明文不落库，服务只保存脱敏字段和核验状态。

`scripts/check-db-boundaries.mjs` 禁止 user-api 引入 billing/admin 数据库 URL、支付/Kafka/KMS 等 billing runtime 依赖，以及在 user schema 中重新引入计费、订单、支付、渠道、风控、告警、邀请裂变等 billing/admin 权威模型。

### 2.5 跨服务调用

user 对 billing 的调用分三类：

- 用户侧代理：`BillingPortalClient` 把 `/api/billing/*` 转发到 `BILLING_PORTAL_SERVICE_URL`，用户 cookie、Authorization 和 forwarded headers 随请求转发。
- 支付代理：`PaymentProxyController` 把订单创建、支付方式、订单状态/列表/详情、取消和支付通知代理到 billing。支付通知 raw body 会被保留并转发。
- internal provisioning：`BillingInternalClient` / `BillingProvisioningClient` 使用 `USER_TO_BILLING_TOKEN` 调用 billing internal admin 受限白名单，用于默认产品、默认免费计划、workspace mirror、API Key mirror、CodingPlan entitlement、模型定价、余额和用量统计。

admin/billing 对 user 的调用由 `InternalModule` 暴露：

- `admin-api` 可以通过 `/api/internal/user/admin/*` 管理用户、API Key、运行时 auth/oauth/platform 配置、实名只读状态等。
- `billing-api` 只允许调用购买资格断言接口，检查实名/购买限制。
- internal 请求必须携带 caller、调用方 token、API 版本；admin caller 还必须携带签名管理员上下文，且通过 forwarded permission guard。

### 2.6 异步与状态机

API Key provisioning：

- user-api 创建本地 API Key 时生成真实 key、hash、prefix 和本地状态。
- 本地 API Key 写入 `PROVISIONING`，同时写 `api_key_provisioning_outbox`。
- worker 按 sequence 串行处理同一 key 的 created/updated/revoked 事件，调用 billing mirror。
- billing 激活 publisher keymeta/key_balance 后，user 本地状态更新为 ACTIVE、SUSPENDED、FAILED 或 REVOKED。

Onboarding provisioning：

- 注册或自动补偿时写 `onboarding_provisioning_outbox`。
- worker 调 billing `ensureDefaultFreePlan`，给用户发默认免费计划。
- outbox 使用幂等 key、重试、锁和最大尝试次数，避免注册主链路被 billing 故障拖垮。

Webhook integration：

- `IntegrationModule` 通过 BullMQ 投递签名 webhook，失败 job 保留供排查。

### 2.7 安全与合规

user 安全模型包括：

- 登录源：本地邮箱/手机号密码、Auth0、Authing。
- 国内版 Authing 支持短信登录、邮箱注册、忘记密码、换绑手机/邮箱和账号注销。
- 密码规则统一：8-64 位且必须包含字母和数字。
- JWT cookie：`access_token`，API Key Bearer 也可用于部分 API。
- CSRF/Origin 校验：状态变更请求必须来自允许的 CORS origin，支付回调和 internal 路径按白名单豁免。
- Auth0 自动绑定策略默认关闭，高价值账号可阻断自动绑定。
- 实名认证：个人/企业输入强校验，真实核验使用阿里云，fake pass 只能用于本地/联调，购买资格可被 billing 调用校验。
- 阿里云验证码：国内版发短信前可接入验证码 2.0，生产应 fail-closed。
- PII 加密：email、phone、企业名称、统一社会信用代码经 `CryptoService` 加密；实名明文不落库。
- 生产 secret 校验：`assertProductionSecrets` 阻止占位 secret 上线。

### 2.8 可观测与部署

- API 使用 `nestjs-pino` 输出结构化日志。
- Sentry 覆盖 API 和前端。
- `/api/health/live`、`/api/health/ready` 和 `/api/health` 提供健康检查。
- `/api/metrics` 提供 Prometheus 指标。
- Dockerfile 分为 API 和 Web，另有 China 变体。
- 生产迁移入口：`pnpm db:migrate:prod`。
- 生产 bootstrap：`pnpm db:bootstrap:prod`，不会创建测试用户、默认密码、渠道、支付 provider 或 provider secret。

## 3. 业务需求

### 3.1 用户注册登录

用户门户需要支持国际版和国内版登录：

- 国际版支持 Auth0 登录、注册和 callback。
- 国内版支持 Authing 登录、注册、短信登录、邮箱验证码注册、忘记密码和微信连接配置。
- 登录配置和 OAuth 公开参数可由 admin 控制台下发到 `RuntimeConfig`，前端通过 `/auth/config` 获取。

核心需求：

- 邮箱/手机号至少一种可用于注册或登录。
- 密码策略必须一致，避免不同入口强度不一致。
- 外部身份绑定必须受策略控制，不能默认按 verified email 绑定已有本地用户。

### 3.2 用户资料和账号安全

用户需要能查看和修改资料，执行改密、换绑手机、换绑邮箱和注销账号。

核心需求：

- 高风险操作需要验证码或 step-up。
- 账号注销必须不可逆且需要验证当前手机号/邮箱能力。
- 用户状态、封禁、重置密码等后台动作由 admin 经 user internal API 执行。

### 3.3 租户与工作区

平台支持个人、团队和企业工作区。用户可以创建、切换、修改、删除工作区，邀请和管理成员。

核心需求：

- 每个请求需要明确当前 tenant context。
- 工作区成员角色至少包括 owner、admin、member、billing_admin。
- 充值、发票、工作区设置等主账号能力只允许主账号工作区访问。
- 工作区创建/变更需要 mirror 到 billing，以便账务和 allowance 生效。

### 3.4 API Key 管理

用户需要创建、查看、 reveal、禁用、启用和吊销 API Key。

核心需求：

- API Key 创建后本地先进入 provisioning 状态，不能直接写 Publisher/Gateway。
- API Key 支持 product、CodingPlan entitlement、模型范围、预算、过期时间、IP 白名单、RPM/TPM、并发、SSE 并发、单次 max token/message、tool/vision 等约束。
- 明文 key 只在创建或 reveal 时展示，存储时必须使用 hash/prefix。
- API Key 的运行时激活、禁用、吊销由 billing/publisher 链路完成。

### 3.5 充值、账单和用量

用户门户需要展示余额、积分、充值面额、充值订单、交易明细、账单、发票、API Key 用量和 token usage。

核心需求：

- user 不持有账务权威数据，只通过 billing 查询和代理。
- 支付创建、订单状态和支付通知必须经 billing。
- 充值、账单明细和发票等主账号能力需要 main account workspace 限制。
- Activity 页面聚合请求量、token、成本和延迟等指标，实际用量来自 billing。

### 3.6 Token Plan / CodingPlan

用户需要在门户中查看 Raytone 自营配额、权益、三方市场、已购三方套餐、账单和发票。

核心需求：

- 自营套餐配额展示应使用 billing 下发的 enforced quota rules。
- 三方套餐购买、权益、上游 key reveal 和 usage trend 由 billing 管理。
- API Key 可绑定 CodingPlan entitlement。

### 3.7 实名认证和购买资格

国内版用户需要完成实名认证后才能使用受限能力，例如创建 API Key 或购买。

核心需求：

- 个人实名支持内地身份证和港澳台居民居住证格式校验。
- 企业实名支持企业名称和统一社会信用代码格式校验；未配置企业核验时应明确报错。
- 提交真实核验时必须记录个人信息处理授权同意版本。
- billing 可以通过 internal API 校验用户购买资格，但不能获得实名明文。

### 3.8 模型和文档

门户需要公开展示模型目录、模型详情、文档、API reference、用户指南和协议条款。

核心需求：

- 模型目录来自 API，不应硬编码计费权威。
- 文档需要支持中英文内容和部分 provider routing / FAQ override。

### 3.9 工单与支持

用户可以提交工单、查看工单列表和详情、追加消息。后台可以通过 admin/user internal 或 billing/admin 侧处理工单。

核心需求：

- 工单需要支持分类、优先级、状态和消息作者类型。
- 用户只能访问自己/当前租户范围内的工单。
- 后台回复和用户回复都要保留消息记录。

## 4. 非功能需求与约束

- user 前端只能调用 user API，不能直接调用 billing/admin 服务。
- user API 不能直接使用 `BILLING_DATABASE_URL` 或 `ADMIN_DATABASE_URL`。
- user API 不得引入支付 provider SDK、Kafka 或 billing runtime 依赖。
- API Key 和 onboarding provisioning 必须通过 outbox 异步化和幂等化。
- 任何用户 PII 新字段都需要明确加密/脱敏策略。
- internal API 必须绑定 caller、token、版本和权限上下文。
- 生产配置变更必须同步 `.env.production.example`，secret 不得进入前端 `VITE_*`。
- 常规验证使用 `pnpm db-boundary:check`、`pnpm typecheck`、`pnpm test`、`pnpm test:e2e`。

## 5. 关键入口

- API 入口：`apps/api/src/main.ts`
- API 模块：`apps/api/src/app.module.ts`
- Auth 控制器：`apps/api/src/auth/auth.controller.ts`
- 用户控制器：`apps/api/src/user/user.controller.ts`
- 租户控制器：`apps/api/src/tenant/tenant.controller.ts`
- API Key 控制器：`apps/api/src/apikey/apikey.controller.ts`
- API Key provisioning：`apps/api/src/apikey/apikey-provisioning-outbox.service.ts`
- Onboarding provisioning：`apps/api/src/auth/onboarding-provisioning-outbox.service.ts`
- Billing proxy：`apps/api/src/billing/billing-proxy.controller.ts`
- Payment proxy：`apps/api/src/payment/payment-proxy.controller.ts`
- User internal API：`apps/api/src/internal/user-admin-internal.controller.ts`
- Prisma schema：`apps/api/prisma/schema.prisma`
- 前端路由：`apps/web/src/app.tsx`
- 控制台侧栏：`apps/web/src/components/layout/console-sidebar.tsx`
- Token Plan 侧栏：`apps/web/src/components/layout/token-plan-sidebar.tsx`
- 数据库边界检查：`scripts/check-db-boundaries.mjs`
