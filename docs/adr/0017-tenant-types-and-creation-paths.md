# 三种 Tenant Type 与创建路径分裂

`personal` 仅系统创建（slug `personal-{userId}`），不可删。`team` 仅个人主体下 `POST /tenants`（Current Workspace 非 enterprise）。`enterprise` 有两条创建路径：

1. **开通主区**：仅 `ensureEnterpriseTenant`（slug `enterprise-{verificationId}`），审核通过后 provisioning 建企业计费账户并 attach；**不可自助删除**（转让 / 运营作废）。
2. **部门工作区（产品名）**：仅当 **当前工作区 = ACTIVE provisioning.tenantId（开通主区）且 role=owner** 时 `POST /tenants`；落库仍为 `type=enterprise`（**不是** `team`），服务端**强制** slug `enterprise-ws-*`（忽略客户端自定义），写入同一 `tenants.billing_account_id`，先 `mirrorWorkspace` 再 `attachEnterpriseTenant`。部门区可删（Key/余额校验 + 尽量 Billing detach）。UI 称「部门工作区」。

根权威为 `enterpriseRootTenantId`（context 下发 = provisioning.tenantId），不用「同账户最早创建」兜底。企业管理员转让仅开通主区入口，并级联同账户各部门区 owner。

`createTenantSchema` 虽允许 `type: enterprise`，非企业主体下服务层仍抛出「企业工作区只能通过企业认证开通」。个人与企业 Tenant 并存；开通时不改 `currentTenantId`。

不采用 `parent_id`/`level` 或第四种 `department` 类型：平级多区用同一计费账户表达；统计维为企业账户 / `tenantId`（部门）/ `userId`（个人）。
