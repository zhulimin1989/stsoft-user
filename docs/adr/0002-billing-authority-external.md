# 计费权威留在本仓之外

订单、余额、产品、套餐、entitlement 与消耗账本由 Billing Service 拥有。本仓代理门户/支付调用，并镜像工作区/密钥元数据；不得打开 billing 数据库 URL，也不得在本仓重挂 billing 的 Prisma 模型（由 `pnpm db-boundary:check` 强制）。资金真相源集中一处，可避免余额脑裂，并防止支付密钥散落在 user 门面中。
