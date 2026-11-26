# Model Catalog 公开且按产品过滤

`GET /v1/models/catalog`（及详情）标记为 `@Public()`，使未登录与已登录访客共用同一目录。带 `productId` 时，可见性与有效价来自 billing 的 PAYG 可用性（错误价格投影 fail-closed）；不带时展示平台侧 active 行。营销 Models 页若另走精简的密钥选择器 API，会导致登录前后列表漂移，因此以 catalog 为面向用户的唯一数据源。
