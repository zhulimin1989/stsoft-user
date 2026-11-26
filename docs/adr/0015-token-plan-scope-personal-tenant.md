# Token Plan 控制台范围绑 Personal Tenant

`GET /token-plan/context` 只调用 `ensurePersonalTenantForUser`，返回 `scopeType: 'personal'`，忽略控制台 Current Workspace。门户 Token Plan 请求用 `skipTenantHeader` 拉 context，再用显式 `tenantId` 覆盖 `X-Tenant-Id`。发票（ADR 0014）、账单与 Token Plan Key 走同一条寻址。这样 Coding Plan 资金主体不跟随企业/团队工作区切换；调用方必须按产品线带头，不能只用 localStorage 里的控制台 Tenant。
