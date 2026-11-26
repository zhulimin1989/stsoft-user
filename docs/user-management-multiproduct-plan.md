# 多产品用户管理落地方案

## 目标边界

产品尚未上线，因此按空库上线模型处理，不保留历史用户级计费兼容层。

核心边界：

- `User`：自然人登录身份，只负责认证、资料、风控身份、全局登录状态和审计主体。
- `Tenant`：账号、工作空间或组织，是资源、成员、账务和产品开通的归属边界。
- `TenantMember`：用户在账号里的成员关系和角色。
- `ProductAccount`：运营概念，不一定单独建表。后端用 `tenantId + productId` 表达一个产品账号，由 `tenant_product_entitlements`、订阅、钱包、API Key、用量和订单共同组成。

因此：

```text
userId = 登录人 / 操作者 / 创建者 / 审计主体
tenantId = 账号 / 工作空间 / 资源和账务主体
productId = 产品线
productAccount = tenantId + productId
```

## 管理后台信息架构

### 用户运营

`用户运营 > 用户身份管理` 只处理身份：

- 登录身份：邮箱、手机号、Auth0 identity、昵称、头像。
- 登录状态：启用、封禁、密码重置、会话失效。
- 风控身份：风险标记、黑名单、身份合并或解绑。
- 关联关系：展示该身份加入了哪些账号、创建了哪些 API Key、关联哪些产品账号。
- 审计：谁对该身份做了什么操作。

用户详情页可以展示产品账号摘要，但产品余额、订阅、续费、配额、充值和用量处置都应跳转到对应运营域。

### 订阅运营

`订阅运营 > 订阅账号管理` 处理订阅型产品账号：

- 主键语义：`tenantId + productId`。
- 展示：账号名称、产品、套餐、状态、周期、到期时间、成员或创建人。
- 操作：开通、续费、取消、退款、套餐变更、赠送订阅积分、暂停该产品账号。
- 约束：同一个账号在同一个产品上只能有一个当前订阅记录。

### 按量运营

`按量运营 > 按量账号管理` 处理按量型产品账号：

- 主键语义：`tenantId + productId`。
- 展示：账号名称、产品、钱包余额、本月消耗、API Key 数、最近调用、信用额度状态。
- 操作：充值、调账、暂停按量账号、调整信用额度、吊销账号下的 API Key。
- API Key 属于产品账号，`userId` 只是创建人。
- Publisher 下发的 `scope_attrs.tenant_id` 必须来自 API Key 的 `tenantId`，不能继续用创建人 `userId` 代替。

## 数据约束

上线模型采用强约束：

- `tenant_product_entitlements`：`@@unique([tenantId, productId])`。
- `user_subscriptions`：只保留 `@@unique([tenantId, productId])`，去掉 `@@unique([userId, productId])`。
- `api_keys`：业务上要求写入 `tenantId + productId`，`userId` 为创建者。
- `orders`：业务上要求写入 `tenantId + productId`，`userId` 为下单操作者。
- `balance_transactions` / `credit_transactions` / `token_usage`：业务上要求带 `tenantId + productId`，方便按产品账号审计。

## 动作语义

需要避免一个按钮影响范围不清：

- 封禁用户身份：禁止该 `userId` 登录，通常会影响该身份创建的会话，但不代表关闭整个账号。
- 暂停账号：暂停某个 `tenantId`，影响该账号下所有产品。
- 暂停产品账号：暂停某个 `tenantId + productId`，只影响单个产品。
- 吊销 API Key：只影响单个 key。
- 调整余额、赠送积分：必须落到 `tenantId + productId`，或通过订阅 id 解析到 `tenantId + productId`。

## 上线前验收

- 同一个 `userId` 可以拥有或加入多个 `tenant`。
- 同一个 `userId` 可以让多个 `tenant` 订阅同一个 `productId`，不会被唯一约束拦住。
- 后台用户详情页不再把用户当成产品账号主体。
- 订阅列表显示账号维度，而不是只显示用户维度。
- 按量入口显示账号和创建人，API Key 不再被理解为用户个人资产。
- 网关事件、用量、扣费和流水都能按 `tenantId + productId` 查询。
- Publisher/Gateway 变更文档已提供给对接同事：`/Users/shineli/ruidong/codesphere-billing/docs/publisher-gateway-tenant-contract-change.md`。
