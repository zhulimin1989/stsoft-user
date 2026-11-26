# 资源范围是 Tenant，不是 User

ApiKey、用量与面向计费的操作以 `tenantId` 为范围。Web 客户端发送 `X-Tenant-Id`（并做成员校验）；密钥上的 `userId` 仅表示创建者/审计。曾否决以 `userId` 作为 Gateway 或计费 scope，以便同一登录可同时拥有个人与企业工作区，而不会误共享密钥或余额。
