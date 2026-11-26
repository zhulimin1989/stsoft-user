# codesphere-user 新产品接入后的用户侧业务逻辑

本文档基于 `origin/test` 分支截至 2026-06-22 的代码现状整理，说明一个新产品在 admin/billing 完成接入后，`codesphere-user` 如何让用户发现、购买、充值、创建 API Key、查看用量并完成工作区镜像。

## 1. user 在产品接入中的定位

`codesphere-user` 不是产品配置权威服务。它负责：

- 用户注册登录、资料、实名认证和购买资格校验。
- 工作区和成员管理，并把 workspace snapshot mirror 到 billing。
- API Key 本地创建、展示、reveal、启停、吊销和 provisioning outbox。
- 用户门户前端，根据 billing 暴露的产品、套餐、充值面额和权益渲染页面。
- 对 billing/payment 的用户侧代理，保留用户 cookie、Authorization、tenant header 和支付通知 raw body。

它不负责：

- 创建 Product、Plan、RechargeTier、PaygModelPricingPolicy、ProviderLine、RouteAssignment。
- 直接写订单、余额、积分、订阅、支付和 Gateway 入账。
- 直接写 Publisher/Gateway runtime。

主要代码入口：

- `apps/api/src/billing/billing-proxy.controller.ts`：用户侧 `/billing/*` 代理。
- `apps/api/src/payment/payment-proxy.controller.ts`：用户侧 `/payment/*` 代理和购买前置校验。
- `apps/api/src/billing/billing-provisioning.client.ts`：user 到 billing internal 的受限 provisioning client。
- `apps/api/src/auth/onboarding-provisioning-outbox.service.ts`：注册后默认免费计划 outbox。
- `apps/api/src/tenant/tenant.service.ts`：工作区创建、切换、成员变更和 billing workspace mirror。
- `apps/api/src/apikey/apikey.service.ts`：API Key 创建、产品绑定、entitlement 绑定和 provisioning outbox。
- `apps/api/src/apikey/apikey-provisioning-outbox.service.ts`：API Key mirror/revoke 到 billing。
- `apps/web/src/lib/product-context.ts`：前端产品解析。

## 2. 用户侧产品发现

前端不直接写死产品列表，而是通过 `/billing/products` 获取 billing active products。

`apps/web/src/lib/product-context.ts` 提供三类解析：

- `resolveCurrentPaygProduct()`：解析当前 PAYG 产品。
- `resolveCurrentTokenPlanProduct()`：解析自营 TokenPlan/CodingPlan 产品，匹配 `SUBSCRIPTION` 或 `CODING_PLAN` 且 fulfillment mode 为 `platform_model_package`。
- `resolveCurrentTokenPlanResaleProduct()`：解析转售 CodingPlan 产品，匹配 `CODING_PLAN` 且 fulfillment mode 为 `provider_resale`。

解析规则：

- 优先使用前端环境变量里的 product ID。
- 其次使用 product slug。
- 再按 fallback slug 匹配，例如 TokenPlan、token-plan、TokenplanResale 等。
- 如果没有显式配置，只有在 active 候选产品唯一时才自动选择。
- 多个 active PAYG 或 CodingPlan 产品同时存在时，必须显式配置产品 ID 或 slug，否则返回 null，避免用户侧展示错产品。

相关环境变量：

- `VITE_PRODUCT_ID` / `VITE_PAYG_PRODUCT_ID`
- `VITE_PRODUCT_SLUG` / `VITE_PAYG_PRODUCT_SLUG`
- `VITE_TOKENPLAN_PRODUCT_ID` / `VITE_TOKEN_PLAN_PRODUCT_ID`
- `VITE_TOKENPLAN_PRODUCT_SLUG` / `VITE_TOKEN_PLAN_PRODUCT_SLUG`
- `VITE_TOKENPLAN_RESALE_PRODUCT_ID` / `VITE_TOKEN_PLAN_RESALE_PRODUCT_ID`
- `VITE_TOKENPLAN_RESALE_PRODUCT_SLUG` / `VITE_TOKEN_PLAN_RESALE_PRODUCT_SLUG`

## 3. 工作区和用户镜像

新产品上线后，用户购买、充值和 API Key 入账都依赖 billing 中的 user/tenant snapshot。

user 侧会在以下场景 mirror workspace 到 billing：

- 用户注册后创建个人工作区。
- 用户进入或切换工作区时补偿 mirror。
- 创建团队工作区。
- 邀请成员、成员接受邀请、成员角色/状态变更。
- 移除成员时，先 mirror inactive membership，再软删该成员在工作区下的 API Key。

mirror 内容包括：

- user：id、email、phone、nickname、isActive。
- tenant：id、name、slug、type、status、ownerUserId。
- membership：userId、role、status。

业务意义：

- billing 能按 tenant 维度管理余额、allowance、订阅和 entitlement。
- API Key mirror 到 billing 时能绑定正确 workspace。
- 工作区删除前，user 会向 billing 查询余额；余额大于 0 或仍有 API Key 时禁止删除。

## 4. 注册后默认免费计划

注册、Auth0/Authing 首次登录或自动补偿时，user-api 不在主流程同步调用 billing，而是写 `OnboardingProvisioningOutbox`。

流程：

1. auth service 调 `ensureDefaultFreePlan`。
2. outbox 使用幂等 key `onboarding.default_free_plan:{userId}:{source}` 写入任务。
3. worker 按批处理任务，调用 billing `ensureDefaultFreePlan(userId, source, userSnapshot)`。
4. 成功后标记 `SUCCEEDED`；失败会指数退避重试，最多 12 次。

这保证新产品或默认免费计划配置依赖 billing 时，注册主链路不会被 billing 短暂故障阻断。

## 5. API 平台 Key 与 PAYG 产品

API 平台 Key 入口：

- 旧接口：`/api/apikeys`
- 新接口：`/api/api-platform/api-keys`

创建流程：

1. 前端通过 `resolveCurrentPaygProduct()` 获取 PAYG productId。
2. 创建 API Key 时把 `productId` 放入 body。
3. user-api 校验 body，禁止在 API 平台 Key 接口传 `codingPlanEntitlementId`。
4. 如果请求带 productId 且没有 entitlement，user-api 会调用 billing `getDefaultProduct({ billingMode: 'CODING_PLAN', productId })` 做硬闸探测：如果该 productId 是 CodingPlan 产品，则拒绝创建通用 Key。
5. 对普通 PAYG Key，user-api 解析 billing 产品，生成 raw key、prefix、hash、密文、本地 key 记录。
6. 本地 Key 初始 `isActive=false`、`provisioningStatus=PROVISIONING`。
7. 同事务写 `ApiKeyProvisioningOutbox`。
8. outbox worker 调 billing `mirrorApiKey`。
9. billing mirror 和 Publisher/Gateway 同步成功后，user 本地状态更新为 `ACTIVE`。

用户可管理字段：

- name
- allowedModels
- budgetCents
- productId
- expiresAt
- ipWhitelist
- rateLimitRpm / rateLimitTpm
- concurrencyLimit
- sseConcurrency
- maxTokensPerCall
- maxMessages
- allowTools / allowVision

查询规则：

- 如果请求带 productId，user 会优先通过 billing mirror 查询该产品下的 key 顺序和可见性。
- 工作区 owner/admin 可查看工作区 key，member 只看自己可访问的 key。
- spend 由 billing 返回，user 不本地计算费用。

## 6. TokenPlan / CodingPlan 专属 Key

TokenPlan 专属接口：

- `GET /api/token-plan/api-keys?productId=...`
- `GET /api/token-plan/entitlements/:entitlementId/api-keys?productId=...`
- `POST /api/token-plan/entitlements/:entitlementId/api-keys`
- `GET /api/token-plan/api-keys/:id/reveal`
- `DELETE /api/token-plan/api-keys/:id`
- `PATCH /api/token-plan/api-keys/:id/toggle`

创建流程：

1. 前端从当前订阅或已购套餐中拿到 `codingPlanEntitlementId`。
2. 创建专属 Key 时路径必须带 entitlementId，body 中如果也带 `codingPlanEntitlementId`，必须与路径一致。
3. user-api 调 billing `getCodingPlanEntitlement(entitlementId, { userId, productId })` 校验 entitlement 属于当前用户和产品。
4. 专属 Key 的 tenantId 使用 entitlement 绑定的 tenant，而不是用户当前随意选择的 workspace。
5. 每个 entitlement 的专属 Key 数量有上限，默认 5，可通过 `CODING_PLAN_KEYS_PER_ENTITLEMENT_LIMIT` 调整。
6. 创建时通过数据库 advisory lock + count + create + outbox 事务化执行，避免并发突破上限。
7. 专属 Key 本地立即 `ACTIVE`，同时写 billing mirror outbox。
8. 自营 entitlement 的 Key 不应用默认 key 级 RPM，配额由套餐共享池承担。
9. 转售 entitlement 仍保留默认 key 级 RPM，并同样受每 entitlement Key 数量上限约束。

业务边界：

- 通用 API 平台 Key 不能绑定 CodingPlan 产品。
- CodingPlan Key 必须从套餐/权益页面创建。
- 同一 entitlement 下多把 Key 共享套餐配额池。
- reveal、删除、启停都走 TokenPlan 专属访问校验。

## 7. API Key provisioning 状态机

`ApiKeyProvisioningOutboxService` 负责把 user 本地 Key 镜像到 billing。

状态：

- `PROVISIONING`：已创建本地记录，等待 billing mirror。
- `ACTIVE`：billing mirror 和运行时同步成功，可用于网关鉴权。
- `SUSPENDED`：用户停用或 mirror payload 中 `isActive=false`。
- `FAILED`：超过最大重试次数或 billing 拒绝，Key 不可用。
- `REVOKED`：删除或吊销。

事件：

- `api_key.created`
- `api_key.updated`
- `api_key.revoked`

处理规则：

- 同一个 Key 按 `sequence` 串行处理，前序任务未完成时后序任务不抢跑。
- worker 可处理 stale processing lock。
- 失败会指数退避重试，耗尽后写 `FAILED` 并停用本地 Key。
- 成功后根据事件和 payload 更新 user 本地 provisioning 状态、激活时间、删除时间和 billing mirrored sequence。
- API Key 鉴权时只有 `isActive=true` 且 `provisioningStatus=ACTIVE` 的 Key 才有效。

## 8. 购买、充值和账单代理

user 侧 `/billing/*` 和 `/payment/*` 只是代理，真实账务在 billing。

订阅产品要区分两类 Key：

- 用户门户普通订阅购买不会在 user 侧创建 `saas:{productSlug}:virtual`；user 只代理套餐、订单、订阅、积分和账单。
- 外部 SaaS provision 场景下，虚拟 Key 由 billing 的 `/api/internal/billing/saas/provision` 创建或复用，并按订阅积分池同步到 Publisher/Gateway；user 文档中的 API 平台 Key 和 TokenPlan 专属 Key 不覆盖这条虚拟 Key 链路。
- 这条 provision 链路服务外部 SaaS 产品自动开通用户/租户，不是 user 门户下单链路；user 侧不会保存该虚拟 Key 的明文，也不负责它的创建、轮换或 Publisher 同步。
- 每个外部产品可按 `productSlug` 复用该模式；默认 Key 名称是 `saas:{productSlug}:virtual`，但实际 API Key 仍由 billing 按用户、租户和产品维度管理。
- 详细技术链路见 `codesphere-billing/docs/saas-provisioning-flow.zh-CN.md`。

常用产品相关代理：

- `/billing/products`：公开产品列表。
- `/billing/plans?productId=...`：产品套餐。
- `/billing/plans/promotions?productId=...`：产品促销价。
- `/billing/current-subscription?productId=...`：当前产品订阅。
- `/billing/credits?productId=...`：产品积分/权益。
- `/billing/recharge-tiers?productId=...`：PAYG 产品充值面额。
- `/billing/coding-plan/entitlements?productId=...`：CodingPlan 权益。
- `/billing/coding-plan/entitlements/:id/upstream-key?productId=...`：转售上游 key。
- `/billing/coding-plan/entitlements/:id/usage-trend?productId=...`：转售使用趋势。
- `/payment/create`：创建支付订单。
- `/payment/methods?orderType=...&productId=...`：支付方式。

购买前置规则：

- 创建订单前 user-api 会执行实名认证购买资格校验，billing 不感知实名细节。
- 国内版支付协议勾选由 user-api 服务端兜底留痕。
- 对 `SUBSCRIPTION` 且带 `productId`/`planId` 的转售套餐购买，user-api 会查询 billing entitlement，若同 plan 已存在有效 `provider_resale` entitlement，则拒绝重复购买。

## 9. 用户门户页面影响

新产品接入后，user 前端通常不需要新增基础产品 CRUD，但需要确认相关页面能解析到正确产品。

PAYG 相关：

- `features/billing/pages/credits.tsx`：解析 PAYG 产品并查询充值面额。
- `features/settings/pages/api-keys.tsx`：解析 PAYG 产品，创建和筛选 API 平台 Key。
- `features/models/hooks/use-models.ts`、`features/models/pages/model-detail.tsx`：按 PAYG productId 查询模型。
- `features/workspace/api-usage.ts`：按 PAYG productId 查询用量统计。

自营 TokenPlan / CodingPlan：

- `features/subscription/pages/raytone-benefits.tsx`：查询自营产品套餐、订阅和促销。
- `features/subscription/pages/subscription.tsx`：查询当前订阅、credits，并展示 entitlement 专属 Key 区块。
- `features/subscription/components/coding-plan-key-section.tsx`：创建和管理 entitlement 专属 Key。

转售 CodingPlan：

- `features/subscription/pages/vendor-market.tsx`：查询转售产品套餐、已有权益和支付方式。
- `features/subscription/pages/vendor-purchased.tsx`：查询已购转售权益、上游 key、TokenPlan Key 和使用趋势。
- `features/subscription/pages/billing.tsx`、`features/subscription/pages/invoices.tsx`：同时解析自营和转售产品后展示账单/发票。

如果一个新产品有独立品牌页面或独立导航，需要新增前端 route、文案和环境变量；如果只是同类产品增加实例，应优先通过 productId/productSlug 配置解析，不应复制业务逻辑。

## 10. 新产品用户侧上线核对清单

通用：

- `/billing/products` 能返回目标 active product。
- 多产品并存时，前端环境变量明确指定 product ID 或 slug。
- 用户登录后能成功创建/切换工作区，并 mirror 到 billing。
- payment proxy、billing proxy 的 forwarded headers 正常。

PAYG：

- `resolveCurrentPaygProduct()` 能解析目标产品。
- 充值页能加载 `/billing/recharge-tiers?productId=...`。
- API Key 页创建 Key 时 body 带目标 `productId`。
- Key 创建后先显示 provisioning，再转为 active。
- 模型页和用量页查询时带 `productId`。

自营 CodingPlan：

- `resolveCurrentTokenPlanProduct()` 能解析目标自营产品。
- 套餐页能加载 plans、current-subscription、credits 和 promotions。
- 用户购买后 billing 返回 `codingPlanEntitlementId`。
- 专属 Key 区块能按 entitlementId 加载和创建 Key。
- 专属 Key 绑定 entitlement tenant，不受当前 workspace 误选影响。

转售 CodingPlan：

- `resolveCurrentTokenPlanResaleProduct()` 能解析目标转售产品。
- 三方市场能加载 plans、entitlements 和 payment methods。
- 用户不能重复购买仍在有效期内的同一转售套餐。
- 已购页能展示权益、上游 key、TokenPlan Key 和 usage trend。

## 11. 推荐链路

```mermaid
flowchart TD
  A["billing/admin 上线 Product"] --> B["user 前端 /billing/products 发现产品"]
  B --> C{"产品类型"}
  C -->|"PAYG"| D["充值页/模型页/API Key 页使用 PAYG productId"]
  C -->|"自营 CodingPlan"| E["套餐页购买并获得 entitlement"]
  C -->|"转售 CodingPlan"| F["三方市场购买并获得 provider_resale entitlement"]
  D --> G["创建 API 平台 Key: user 本地 PROVISIONING + outbox"]
  E --> H["创建 entitlement 专属 Key: user 本地 ACTIVE + outbox"]
  F --> H
  G --> I["billing mirror API Key 并同步 Publisher/Gateway"]
  H --> I
  I --> J["Gateway 调用和 billing 入账"]
  J --> K["user 通过 billing proxy 查看余额、用量、账单和权益"]
```

## 12. 边界和风险

- user 侧不能为了新产品复制 Product/Plan 配置，必须从 billing 查询。
- 多 active 产品时不能依赖“唯一默认”推断，必须配置 product ID 或 slug。
- API 平台通用 Key 不能绑定 CodingPlan 产品；CodingPlan Key 必须走 entitlement 专属接口。
- API Key 只有 billing mirror 和 Publisher/Gateway 同步完成后才是真正可用。
- 支付、余额、订阅、权益和用量以 billing 返回为准，user 只做展示和代理。
- 工作区删除、成员移除和 Key 吊销必须考虑 billing 余额和 API Key provisioning 状态。
