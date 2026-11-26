# 请求范围以 `X-Tenant-Id` 覆盖持久化选择

JWT/Auth0 守卫解析 Current Workspace 时：先取 `X-Tenant-Id`，缺省才用 `User.currentTenantId`。二者都必须对应 active 成员与未删除 Tenant；**带头但无权限 → 403**（不是静默回退）。仅带头不写库；`POST /tenants/:id/switch` 与 `GET /tenants/context` 对账才会更新 `currentTenantId`。这样同一会话可对 Token Plan 覆盖 Personal Tenant，而不切换控制台工作区。
