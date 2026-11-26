# Token Plan 发票硬绑 Personal Tenant

Token Plan 的开票与账单请求一律使用 `/token-plan/context` 给出的 Personal Tenant，并通过显式 `X-Tenant-Id` 覆盖当前控制台工作区。即使用户正停在企业或团队 Tenant，Token Plan 发票也不跟 API 控制台工作区走。这样把 Coding Plan 资金主体与 PAYG 工作区主体分开，代价是同一登录下两套 Tenant 寻址规则，调用方必须带对 product 线的 tenant 覆盖。整条 Token Plan 控制台（不仅发票）见 ADR 0015。
