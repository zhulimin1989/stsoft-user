# 国内月账单与发票开具设计

> 适用范围：`codesphere-user` 用户管理端、`codesphere-billing` 计费服务、`codesphere-admin` 运营后台。
> 当前结论：国内版（Authing / `region=domestic`）应把“账单”和“发票开具”拆成两个并列功能；月账单放在“账单”功能里，发票开具只负责按已出账账期提交申请、查看申请记录和维护抬头。开票依据从“充值订单”升级为“每月实际消耗本金”。国际版（Auth0 / `region=overseas`）沿用现有订单/Stripe 风格开票，不进入国内增值税流程。

## 1. 背景与现状

### 1.1 已有能力

- 前端已能通过 `isDomesticDeployment()` 区分国内版和国际版，判断来源是运行时平台配置 `region`，无配置时回退到 auth provider：`authing` 为国内，`auth0` 为国际。
- `/billing` 已有 API 按量账单页，支持按日期/API Key 查看日账单和请求明细。
- `codesphere-billing` 已有 `GET /billing/monthly-summary`，按年返回月度余额消费、充值和积分汇总。
- `codesphere-billing` 已有发票核心模型和接口：抬头、可开票订单、发票申请、申请状态、PDF 下载、后台审核/补救。
- 现有发票计算口径是“充值订单已消耗本金可开票”：`min(订单本金, 已消费本金) - 已被申请占用金额`，赠送金额不参与。

### 1.2 当前缺口

- 国内版充值明细页刻意隐藏了发票列，用户只能按文档或客服线下处理。
- 国内开票需要以“每月用量”作为用户理解与财务对账口径，而不是让用户逐笔挑选充值订单。
- 已有发票申请模型只引用 `orderId`，不能天然表达“2026-06 月账单”这个业务对象。
- TokenPlan 的 `/subscription/invoices` 目前是占位页，和 API 按量账单发票能力没有统一。

## 2. 产品目标

1. 国内版在用户管理端增加独立“发票开具”功能，入口位于“账单”附近但不放到账单页内部。
2. 国内版账单增加“月账单”视图，展示每月实际用量、实际扣费、可开票金额、已申请/已开票金额。
3. 用户按自然月发起开票，开票金额依据该月实际消耗的充值本金，不包含赠送金额、代金券、未消耗余额和已退款金额。
4. 国内发票支持增值税普通发票、增值税专用发票，申请后进入财务/运营审核；发票文件支持下载或查看状态。
5. 国际版继续保持现有订单型发票能力，避免把国内增值税字段暴露给海外用户。

## 3. 信息架构设计

### 3.1 Console 左侧导航

现有“账单”导航保持在 Console 主导航中，“发票开具”作为相邻的独立入口：

| 一级导航 | 功能 | 国内版 | 国际版 |
| --- | --- | --- | --- |
| 账单 | 用量账单 | 显示，默认进 `/billing?tab=monthly` | 显示，默认进 `/billing?tab=daily` |
| 发票开具 | 发票首页、开具流程、发票详情、信息管理 | 显示，进入 `/billing/invoices` 或复用 `/invoices` | 显示现有海外发票中心或跳转充值明细开票 |
| 充值明细 | 充值订单 | 显示，保留本金/赠送拆分 | 显示，保留订单级发票列 |

最小方案是：

- 保留 `/billing` 文案为“账单”。
- 在 `/billing` 页顶部 Tab 增加“月账单”。
- 在 `/billing` 页右上角增加按钮“发票开具”，跳转到国内发票页。
- 在 Console 侧栏新增单独入口“发票开具”，位于“账单”下方；发票页不再展示月账单列表。

### 3.2 国内账单页 Tab

`/billing` 国内版建议提供三个 Tab：

1. 月账单：默认，面向财务对账和开票。
2. 日账单：保留现有日维度聚合。
3. 请求明细：保留现有逐请求聚合和 CSV 导出。

国际版保持当前“日账单 / 请求明细”，月账单可后续再开。

## 4. 页面设计

### 4.1 月账单页

页面结构：

- 顶部标题：账单
- 描述：按自然月汇总当前工作区 API 用量、实际扣费和可开票金额。
- 操作区：年份选择、刷新、导出月账单、进入发票开具。
- 汇总指标：
  - 本年实际消耗
  - 本年充值金额
  - 本年可开票金额
  - 已申请/已开票金额
- 月账单表格：
  - 月份
  - 请求数
  - Token 数
  - 实际消费金额
  - 充值本金抵扣
  - 赠送/代金券抵扣
  - 可开票金额
  - 开票状态
  - 操作

状态设计：

| 状态 | 说明 | 操作 |
| --- | --- | --- |
| 不可开票 | 本月无本金消耗，或金额低于最低开票门槛 | 查看明细 |
| 可申请 | 本月已结账且存在未开票本金消耗 | 申请开票 |
| 审核中 | 已提交，财务未完成 | 查看详情、撤回 |
| 已开票 | 发票已生成 | 下载发票、查看详情 |
| 驳回 | 申请被驳回 | 查看原因、重新申请 |

建议交互：

- 当前自然月只展示“未出账”或“预估”，默认不可申请，等月结完成后开放。
- 点击“查看明细”进入该月明细抽屉，展示日维度汇总和关联请求导出。
- 点击“申请开票”跳转到“发票开具”流程第 1 步，默认勾选该账期并带入可开票金额。

### 4.2 发票开具页

页面结构：

- 顶部标题：发票开具
- 描述：按已出账账期申请增值税发票，发票金额以实际消耗的充值本金为准。
- 顶部提示：
  - 赠送金额、代金券和未消耗余额不可开票。
  - 账期在“账单”功能完成月结后可申请。
  - 专票需填写税号、开户行、银行账号、注册地址、注册电话。
- 首页结构：
  - 开票金额：剩余可开票金额、当前已开票金额。
  - 开票记录：申请单号、申请时间、金额、发票类型、备注、状态、详情入口。
  - 顶部操作：管理发票信息、开具发票。
- 开具发票流程：
  - 第 1 步：选择可开票账期。
  - 第 2 步：确认发票信息、接收方式、备注和发票预览。
  - 第 3 步：提交成功。
- 辅助页面：
  - 管理发票信息：维护默认抬头、发票类型、税号、接收邮箱。
  - 发票详情：展示申请信息、抬头、接收方式、关联账单。

开票申请：

| 字段 | 说明 |
| --- | --- |
| 开票账期 | 在流程第 1 步选择已出账、未开票且存在可开票金额的账期 |
| 本次可开票金额 | 服务端按账期重新计算，前端只展示 |
| 金额来源 | 提示来自“账单”功能的已出账账期汇总 |
| 不计入开票 | 展示赠送抵扣、代金券、免费额度等不可开票金额 |
| 开票抬头 | 默认带出，可切换或新增 |
| 操作 | 下一步、上一步、提交申请、查看账单 |

开票记录：

| 字段 | 说明 |
| --- | --- |
| 申请单号 | `InvoiceApplication.applicationNo` |
| 账期 | 新增月账单维度后展示 |
| 抬头 | `profileSnapshot.title` |
| 发票类型 | 普票 / 专票 |
| 金额 | `totalCents` |
| 状态 | 待审核、已通过待开票、已开票、驳回、撤回、失败 |
| 操作 | 查看详情、撤回、下载 PDF/OFD |

发票信息管理：

- 发票类型单选：个人普票、企业类普票、企业类专票、组织/事业单位普票、组织/事业单位专票。
- 个人普票必填：发票抬头、接收邮箱。
- 企业类普票 / 组织事业单位普票必填：发票抬头、纳税人识别号、接收邮箱。
- 企业类专票 / 组织事业单位专票必填：发票抬头、纳税人识别号、开户银行名称、开户银行账户、注册场所地址、注册固定电话、接收邮箱。
- 发票抬头必须填写全称，不能使用简称。

### 4.3 开具发票流程

步骤：

1. 选择账期
   - 表格列出可开票账期 / 订单、产品类型、产品名称、费用类型、已付款金额、可开票金额、开具状态、服务名称、税率。
   - 支持日期范围、产品类型、订单号 / 账期筛选。
   - 底部固定操作条展示已选数量和累计开票金额。
2. 确认发票信息
   - 展示发票抬头、发票类型、接收邮箱、开票金额和备注。
   - 右侧提供发票预览，提醒预览仅供参考，最终以实际票据为准。
   - 可返回上一步重新选择账期。
3. 二次确认并提交
   - 弹窗提示“信息一经提交将用于开票，如填写错误可能导致发票无法使用”。
   - 确认提交后进入成功页，展示预计处理时间。

提交成功后：

- Toast：开票申请已提交。
- 返回发票列表后，开票记录展示新申请。
- 对应账期在账单功能中的开票状态变为“审核中”。

## 5. 业务逻辑梳理

### 5.1 国内/国际分流

分流优先级：

1. 前端运行时 `platform.region === "domestic"` → 国内流程。
2. 前端运行时 `platform.region === "overseas"` → 国际流程。
3. 未配置 region 时，`authing` 视为国内，`auth0` 视为国际。

后端也应保存或透传同一口径，不能只依赖前端隐藏：

- user-api 继续只做代理，不直连 billing DB。
- billing 在提交发票时根据用户/租户 snapshot 或请求上下文校验允许的 `invoiceType`。
- 国内用户不得申请 `COMMERCIAL_HK`。
- 国际用户不得申请 `VAT_NORMAL` / `VAT_SPECIAL`，除非未来明确支持跨境主体。

### 5.2 月账单口径

建议定义“月账单”为自然月维度的只读结算视图：

- 账期：按 Asia/Shanghai 自然月，格式 `YYYY-MM`。
- 出账时间：次月 1 日 00:00 后进入可出账；保守可加 T+1 缓冲。
- 实际消耗：该月内 billable usage 形成的扣费。
- 可开票金额：该月消耗中由充值本金承担的金额，扣除已申请占用和已开票金额。
- 不可开票金额：赠送余额、代金券、免费额度、已退款订单关联金额、异常冲正金额。

现有 `monthly-summary` 只返回：

- `balanceConsumeCents`
- `balanceRechargeCents`
- `creditConsume`
- `creditGrant`
- `creditBonus`

为了支撑开票，需要扩展或新增月账单接口，至少补齐：

- `month`
- `periodStart`
- `periodEnd`
- `requestCount`
- `totalTokens`
- `grossConsumptionCents`
- `principalDeductionCents`
- `bonusDeductionCents`
- `voucherDeductionCents`
- `invoiceableCents`
- `occupiedInvoiceCents`
- `issuedInvoiceCents`
- `currency`
- `closeStatus`: `OPEN | CLOSED`
- `invoiceStatus`: `NOT_AVAILABLE | AVAILABLE | PENDING | ISSUED | REJECTED | PARTIAL`

### 5.3 开票金额计算

现有订单级公式：

```text
订单可开票金额 = min(充值订单本金, 该订单已消耗本金) - 已被 PENDING/APPROVED/ISSUED 发票占用金额
```

国内月账单建议沿用底层本金分摊事实，但聚合到月：

```text
月账单可开票金额 =
  sum(本月 balance_consumption_allocations 中 amount_usd - bonus_consumed_usd)
  - sum(本账期已被发票申请占用的本金金额)
```

关键规则：

- 只计算 `balance_consumption_allocations` 中本金消费。
- `bonus_consumed_usd`、赠送额度、后台赠送 Voucher 不可开票。
- 已退款充值订单关联的消费需要从可开票池剔除，或在退款时产生红冲/冲正。
- 一个账期可以允许一次性开票，也可以允许部分开票；首版建议每账期每抬头一次，降低对账复杂度。
- 金额精度沿用 cents，展示 CNY。

### 5.4 新增业务对象建议

现有 `InvoiceApplicationItem` 只存 `orderId`，建议新增月账单申请对象，避免硬把一个月映射成多笔订单：

方案 A：扩展 `InvoiceApplicationItem`

- 新增 `sourceType`: `ORDER | MONTHLY_BILL`
- 新增 `billingMonth`: `String?`
- `orderId` 改为可空，仅 `ORDER` 类型必填。
- 新增唯一约束防重复占用：`tenantId + billingMonth + sourceType + activeStatus` 可通过服务层控制。

方案 B：新增 `MonthlyInvoiceApplicationItem`

- 保持现有订单级发票不动。
- 新表字段：`applicationId`、`billingMonth`、`principalCents`、`grossConsumptionCents`、`bonusCents`、`requestCount`、`tokenCount`。
- 国内月账单只写新表，海外订单发票仍写旧表。

建议采用方案 B。原因是国内月账单属于新的结算凭证，和订单级开票生命周期、唯一性、展示字段不同；新增表风险更低。

### 5.5 推荐接口

user-api 代理仍挂在 `/billing/*`，billing 负责真实计算。

#### 月账单列表

```http
GET /billing/monthly-bills?year=2026
```

返回：

```ts
interface MonthlyBill {
  month: string;
  periodStart: string;
  periodEnd: string;
  closeStatus: "OPEN" | "CLOSED";
  currency: string;
  requestCount: number;
  totalTokens: number;
  grossConsumptionCents: number;
  principalDeductionCents: number;
  bonusDeductionCents: number;
  voucherDeductionCents: number;
  invoiceableCents: number;
  occupiedInvoiceCents: number;
  issuedInvoiceCents: number;
  invoiceStatus: "NOT_AVAILABLE" | "AVAILABLE" | "PENDING" | "ISSUED" | "REJECTED" | "PARTIAL";
  latestApplicationId?: string | null;
}
```

#### 月账单明细

```http
GET /billing/monthly-bills/:month
```

返回月汇总、日汇总、扣费拆分、可导出链接。

#### 提交月账单发票

```http
POST /billing/invoices/monthly
```

请求：

```ts
interface SubmitMonthlyInvoiceBody {
  profileId: string;
  month: string;
  idempotencyKey: string;
}
```

服务端重新计算可开票金额，不信任前端传入金额。

#### 发票申请列表

现有：

```http
GET /billing/invoices?page=1&pageSize=20
```

建议扩展 query：

- `sourceType=ORDER|MONTHLY_BILL`
- `month=YYYY-MM`

### 5.6 状态流转

国内月账单开票建议人工审核优先：

```mermaid
flowchart LR
  A["月账单已出账"] --> B["用户提交申请"]
  B --> C["PENDING_REVIEW 待审核"]
  C --> D["APPROVED_ISSUING 已通过待开票"]
  D --> E["ISSUED 已开票"]
  C --> F["REJECTED 已驳回"]
  C --> G["CANCELLED 用户撤回"]
  E --> H["VOIDED 作废"]
  E --> I["RED_OFFSET 红冲"]
```

国际订单发票可继续自动开票。国内版是否自动开票取决于税控/OFD/电子发票供应商接入情况；首版建议：

- 用户提交后进入 `PENDING_REVIEW`。
- admin 审核通过后由财务上传 PDF/OFD 或调用电子发票服务。
- 已开票后用户可下载。

### 5.7 实名与抬头校验

国内开票前置条件：

- 用户已完成实名认证。
- 企业专票抬头必须与企业实名主体一致；企业普票建议一致，允许后台配置是否强制。
- 个人用户只能开个人普票。
- 收件邮箱、手机号至少一个必填。

校验层级：

- 前端：表单即时校验和提示。
- user-api：只做 DTO 基础校验和代理。
- billing：做权威校验、金额计算和状态流转。
- admin：审核时展示实名信息、抬头快照、月账单明细和风险提示。

### 5.8 后台管理需求

`codesphere-admin` 需要在发票管理中支持国内月账单申请：

- 筛选：状态、账期、用户、租户、发票类型、申请时间、开票时间。
- 列表：申请单号、用户、租户、账期、金额、抬头、发票类型、状态。
- 详情：月账单汇总、日明细、扣费拆分、抬头快照、实名信息、事件日志。
- 操作：审核通过、驳回、上传/重生成 PDF、作废、红冲、批量导出。

所有 admin 写操作继续经 `BILLING_SERVICE_URL` 调 billing internal API，不直接访问 billing DB。

## 6. 三仓改造拆分

### 6.1 codesphere-user

- Console 侧栏增加“发票开具”入口，国内显示在“账单”附近。
- `/billing` 增加国内默认“月账单” Tab。
- 新增或改造 `/invoices` 为正式发票开具页，替换当前“暂未开放”占位。
- 复用现有 `InvoiceProfileForm`、`InvoiceProfilesDialog`、`InvoiceApplicationDetailDialog`，但根据国内版过滤 `invoiceType`。
- `invoicesApi` 增加月账单接口和 `submitMonthlyInvoice`。
- i18n 增加国内月账单、发票开具、状态文案。

### 6.2 codesphere-billing

- 新增月账单只读查询服务，基于 usage、balance transaction、consumption allocation 聚合。
- 新增月账单发票申请接口，服务端重新计算金额。
- 新增月账单发票申请数据结构，建议使用独立 item 表。
- 调整发票服务：国内申请不自动 issue，进入人工审核；国际订单发票保持自动 issue。
- 后台 internal API 增加月账单维度筛选和详情。
- 增加重复申请、并发占用、退款/红冲相关测试。

### 6.3 codesphere-admin

- 发票管理列表支持 `sourceType=MONTHLY_BILL` 和账期筛选。
- 详情页展示月账单对账数据与抬头快照。
- 支持国内人工审核、上传 PDF/OFD、驳回原因、作废/红冲。
- 审计日志记录真实管理员上下文。

## 7. 首版落地建议

### Phase 1：用户可见闭环

1. 国内 `/billing` 增加月账单 Tab，使用现有 `monthly-summary` 先展示基础月度消费/充值。
2. 新增 `/invoices` 发票开具页，展示“发票首页 / 三步开具流程 / 发票详情 / 发票信息管理”结构，月账单列表仍保留在 `/billing`。
3. billing 新增 `GET /billing/monthly-bills`，补齐可开票金额和状态。
4. billing 新增 `POST /billing/invoices/monthly`，提交后进入 `PENDING_REVIEW`。
5. admin 能查看并手工处理申请。

### Phase 2：财务与合规增强

- 增加 OFD、电子发票服务对接。
- 增加红冲、作废、退款联动。
- 增加月账单导出 PDF/CSV。
- 增加最低开票金额、合并账期开票、企业实名强校验配置。

### Phase 3：统一订阅/TokenPlan 开票

- 将 `/subscription/invoices` 从占位页改为复用统一发票中心。
- TokenPlan 订阅订单保留订单级开票，API 按量国内走月账单开票。
- 页面上按“API 按量 / TokenPlan / 厂商套餐”分来源筛选。

## 8. 风险与待确认

- 月账单是否允许部分开票：首版建议不允许，整月一次申请，驳回后可重新申请。
- 出账时间：建议 T+1，避免月底延迟事件导致金额变化。
- 国内发票主体：当前代码默认 `102ISSHK` 是香港主体，国内增值税发票需要确认开票主体和号段规则。
- 币种：国内应为 CNY，若 billing 内部仍使用 USD 字段，需要确认 `formatCurrency` 和换算口径。
- 退款后已开票处理：需要明确是禁止退款、要求红冲后退款，还是自动生成红冲流程。
- 实名主体与发票抬头一致性：个人/企业不同规则需产品和法务确认。
