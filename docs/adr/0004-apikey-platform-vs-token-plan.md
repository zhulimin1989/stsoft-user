# ApiKey 分为 API-platform 与 Token Plan 两域

PAYG 工作区密钥（`codingPlanEntitlementId` 为空）走 api-platform 路由，且不得绑定 Coding Plan 产品。Coding Plan 密钥要求非空 entitlement，并走 Token Plan 路由与限额。否决「一张密钥表 + 可选 product」的无区分模型，因为 Coding Plan entitlement 与 PAYG 工作区限额的生命周期和 billing 镜像规则互不兼容。
