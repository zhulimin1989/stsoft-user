# Coding Plan 结账使用 `orderType: SUBSCRIPTION`

Coding Plan / Token Plan / 转售套餐在 User API 创建订单时一律传 `orderType: SUBSCRIPTION`，另带 `productId` 与 `planId`。履约差异（自营 entitlement、转售、经典订阅锁定）由 Product 的 `billingMode` 与 `fulfillmentMode` 以及 Billing Service 解释。新增第五种 orderType 会迫使门户、校验与 billing 三处同步扩枚举，而现有支付通道与协议校验已按 SUBSCRIPTION 工作。
