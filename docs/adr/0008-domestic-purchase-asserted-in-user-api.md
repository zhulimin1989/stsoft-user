# 国内购买资格只在 User API 支付代理断言

Billing Service 不感知实名。国内（Authing）下 `POST /payment/create` 在转发计费前调用 `assertCanPurchase`：资格看 Purchase Subject（当前 Tenant 类型与成员角色），不看 User Identity State。Auth0 平面整段跳过。把规则收在用户门面一处，避免 billing 复制主体政策，也避免门户仅靠前端门禁。
