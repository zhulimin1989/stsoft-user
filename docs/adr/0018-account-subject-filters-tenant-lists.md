# Account Subject 过滤控制台 Tenant 列表

`belongsToCurrentAccountSubject`（服务端 `belongsToCurrentSubject`）：Current Workspace 为 `enterprise` 时，保留同一 `billingAccountId` 下全部 `type === enterprise` 的行（开通主区 + 部门工作区；legacy 无 `billingAccountId` 时退化到仅当前 `tenant.id`）；否则丢掉所有 `type === enterprise` 的行。团队切换器、工作区设置列表、`GET /tenants/reports` 共用此规则。企业主体与个人/团队主体在 UI 上互斥，避免在企业上下文里切到个人工作区或反向混显。

右上角 Account Subject 每个企业计费账户只展示一条。代表与主账务门禁认 `enterpriseRootTenantId`（ACTIVE provisioning.tenantId）；标签用 `accountSubjectName`（认证企业名/主区名），不是部门工作区名。左上角工作区列表展示该账户下当前用户有权限的全部 enterprise 工作区。创建部门区 / 转让企业管理员入口仅在开通主区可见。

这不是第四种 Tenant Type，也不是 `parent_id` 树，只是列表投影。
