# 支持工单留在 user DB 且按 User 隔离

`Ticket` / `TicketMessage` 属于用户域库，外键是 `userId`，没有 `tenantId`。用户 API 只允许本人列表/详情/回复；关闭、指派、合并等留在服务层供运营调用。2026-06 域裁剪后运营账号表已离开本库，故 `assigneeId` 无本库 FK。以代码为准：工单不是 Tenant 范围资源；架构文档里的「当前租户范围」若要落地，需另开迁移与 API 变更。
