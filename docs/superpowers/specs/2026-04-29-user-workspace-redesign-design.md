# 用户控制台 `/workspace` 重设计

**日期**: 2026-04-29
**作者**: shineli + Claude
**目标仓库**: `apps/web` (codesphere-admin-saas / ruidong-console)
**本次升级跟随**: admin 端配色升级（米色 / 海军蓝 / 金色）

## 背景与目标

睿动控制台（ruidong-console）的第一个产品是 RDClaw（AI Agent 桌面客户端），用户端 web 主要面向**购买 LLM API 调用额度**的开发者。当前 `/workspace` 是一个简单的 dashboard 入口，缺少专业 API 平台的核心要素，且配色与最近升级的 admin 端不一致。

**本次重设计**对齐 OpenAI Platform / Anthropic Console / 国内主流 LLM 中转平台的最佳实践，把"购买 API 额度"场景做透，并把视觉语言对齐到 admin 端最新配色。

### 不在范围

- 订阅模式（本平台是按量计费 + 充值预付，不做月度订阅）
- AI Agent 对话工作台（那是 codesphere-frontend-saas 的 workspace，与本仓库无关）
- 完全切换到 Ant Design（继续使用 shadcn 组件，仅迁移 design tokens）

## 决策摘要

| 维度 | 决策 | 备选 | 选择理由 |
|------|------|------|---------|
| 主区域 hero 布局 | B · 单图通栏 + KPI Strip | A 紧凑型 / C 双图并排 | 视觉聚焦最强，符合"首屏 1 秒回答 3 件事" |
| 整页架构 | C · 双轨平衡 | A 转化优先 / B 数据优先 | 开发者主路径（API Keys）走左 2/3，付费路径（充值卡）走右 1/3，互不干扰 |
| 全局骨架 | C · 浅色侧栏 + 平铺菜单 | A 深色分组 / B 窄图标栏 | 国内 SaaS 主流，最易上手；菜单 ≤ 8 项不需要分组 |
| 配色对齐策略 | 甲 · 用户端 web 对齐 admin 配色，组件保持 shadcn | 乙 不变 / 丙 切 antd | 视觉统一，工程成本最小 |
| 新用户引导步数 | 3 步（创建 Key → 充值 ¥10 → 复制示例代码调用） | 2 步 / 跳过 | 国内 LLM 平台标准引导节奏 |

## 信息架构

### 路由与侧栏（沿用现有 `PlatformLayout` 分组结构，本次不新增页面）

现有侧栏分组已成熟：

```
工作台
  /workspace          概览（本次重做核心）
  外链 → 工作室（saas-test 域名）
开发者
  /api-keys           API Keys
  /usage              用量统计
  /rate-limits        限流与权限
财务
  /subscription       套餐订阅（虽 API 平台不强调订阅，但保留入口）
  /credits            API 余额（充值入口）
  /billing            账单与发票
组织
  /settings           组织设置
```

本次重做**仅改 `/workspace` 内容 + 配色 token**，不新增/重命名菜单项。后续若需新增"调用日志""模型计费"独立页，另立 spec。

### 顶栏元素

左→右：组织切换器 → 分隔线 → **余额徽章（金色 pill）** → 文档链接 → 帮助 → 头像菜单（账户、退出）。

### 首页 `/workspace` 信息层级

1. **页头条**：标题"控制台" + 副标题"总览本月用量、余额与 API 调用情况" + 右上 `+ 新建 API Key` 主按钮（深色海军蓝）
2. **Hero 卡**：
   - 大数字"本月 Token 消耗"（26px、`#2A2F3A`）
   - 上月对比百分比（成功色 `#2F6B53` 或错误色 `#8C3F3A`）
   - 时间粒度切换：7 天 / 30 天 / 月（pill 按钮组，选中态海军蓝）
   - 柱状图（10 个 bar，最近一根用金色 `#E8B464` 高亮）
3. **KPI Strip 4 卡**（grid 等宽）：
   - 余额（深色海军蓝卡，金色 label） — 主值 + "充值 ¥X + 赠送 ¥Y"双钱包说明
   - 本月花费 — 主值 + "≈ X 天可用"预测
   - 请求数 — 主值 + 周环比
   - 活跃 Key — 主值 + 总数
4. **第二排**（grid 2/3 + 1/3）：
   - 左：API Keys 列表（前 3 条 + "查看全部"链接）
   - 右：充值套餐卡（¥10 / ¥50 / ¥200 / 自定义，¥50 标"推荐"）
5. **第三排**（grid 1/2 + 1/2）：
   - 左：模型用量分布（饼图 + Top 3 列表）
   - 右：最近调用（5 条流水：时间、Key、模型、Token、状态）— 数据源沿用 `usage-stats` 接口；若后端没有"最近调用"接口，首版暂占位"暂未开放"，二期接入
6. **悬浮**：右下角微信群入口（首次访问后可关闭，记住偏好至 localStorage）

### 新用户态（balance=0 且无 Key）

不渲染 hero / KPI，替换为 `OnboardingCard`，3 步线性引导：

1. **创建 API Key** — 主按钮跳 `/api-keys?action=create`
2. **充值 ¥10 试用** — 主按钮跳 `/credits?amount=10`
3. **复制示例代码调用** — 展开 curl + Python + Node 三 tab 代码块，复制后引导跳 `/logs` 看首次调用结果

每步带圆形序号 + 完成态 checkmark（基于本地 localStorage 标记，避免依赖后端）。

## 组件清单

### 新建（放 `apps/web/src/features/workspace/components/`）

| 组件 | 职责 | 依赖 |
|------|------|------|
| `UsageHeroCard` | 大数 + 时间粒度切换 + 柱状图 | Recharts BarChart |
| `KpiStrip` | 4 卡 KPI，第一卡 `variant="primary"`（海军蓝深色） | shadcn Card |
| `RechargePackCard` | 4 套餐卡（¥10/¥50/¥200/自定义），点击进 `/credits` | shadcn Button |
| `OnboardingCard` | 3 步引导（新用户态） | shadcn Card / Tabs / Code |

### 复用现有 `apps/web/src/components/`

- `Card` / `Badge` / `Button` / `Progress` / `AsyncState`（shadcn）
- `BalanceBadge`（顶栏金色 pill，credits.tsx 已有同款，抽到通用）
- `ApiKeysList` 行组件（复用 `/api-keys` 页同款）
- `RecentCallsList` 行组件（复用 `/logs` 页同款）
- `ModelDistChart`（基于现 dashboard `usage.tsx` 中 BarChart 改 PieChart）

### 配色迁移

在 `apps/web/src/globals.css` 把 `:root` 下的 token 重写为 admin 的值（无需新增文件）：

```css
:root {
  --background: #F5F2EC;       /* 米色 body */
  --card: #FAFAF7;             /* 米色 panel */
  --primary: #0E2A47;          /* 海军蓝 */
  --primary-foreground: #FAFAF7;
  --accent: #E8B464;           /* 金色 */
  --foreground: #2A2F3A;
  --muted-foreground: #6B7280;
  --border: #E7E1D7;
  --destructive: #C85A54;
  --radius: 0.5rem;            /* 8px */
}
```

`dark` mode 暂保持，本次升级先不动。后续如需暗色，再单独立项。

### 不引入新依赖

Recharts、shadcn、Tailwind 全部已有。

## 数据流

页面挂载时一次 `Promise.allSettled`（沿用 `workspace.tsx` 现有模式）：

```ts
const [balance, stats, keys, packs, logs] = await Promise.allSettled([
  api.get<BalanceData>('/billing/balance'),
  api.get<UsageStats>('/user/usage-stats?range=30d'),
  api.get<ApiKey[]>('/api-keys?limit=3'),
  api.get<RechargePack[]>('/billing/recharge-packs'),
  api.get<CallLog[]>('/logs/recent?limit=5'),
]);
```

### 后端依赖检查

- `GET /billing/balance` — 已有，需扩展返回 `{rechargedCents, giftedCents, totalCents}`（双钱包）
- `GET /user/usage-stats` — 已有
- `GET /api-keys?limit=3` — 已有列表接口，需支持 `limit` 参数
- `GET /billing/recharge-packs` — **新增**，套餐 hardcode 在 NestJS Billing 常量里（首版），后续做 admin 后台可配置
- `GET /logs/recent?limit=5` — **可能需新增**，复用 `/usage` raw events 接口加分页参数

### 新用户态判定

`balance.totalCents === 0 && apiKeys.length === 0` 时不渲染 hero/KPI，渲染 `OnboardingCard`。3 步完成情况存 `localStorage['workspace:onboarding']`，避免 backend 改动。

## 错误与空状态

| 状态 | 触发条件 | 处理 |
|------|---------|------|
| 加载 | API 未返回 | shadcn `Skeleton`（不用 spinner） |
| 完全空（新用户） | balance=0 且无 Key | `OnboardingCard` 替代 hero |
| 部分空 | `dailyUsage=[]` 但有 Key | hero 图区显"暂无 30 天用量数据" + 引导调用 API 链接 |
| 单接口失败 | 任一 promise rejected | 该卡片显错误态（红色描边 + "重试"按钮），其他卡片正常 |
| 余额低 | `balance < 1000`（¥10） | 余额 KPI 卡描边换 warning 色 `#D98A3D` + "立即充值" inline CTA |
| 余额=0（老用户） | balance=0 且有 Key | 顶栏余额徽章变红 `#C85A54` + 全局可关闭 banner |

## 测试计划

### 单元测试（vitest）

- `UsageHeroCard.test.tsx` — 时间粒度切换、空数据、对比百分比正负号、最新柱金色高亮
- `KpiStrip.test.tsx` — 双钱包文案、低余额 warning 态、零余额 error 态
- `RechargePackCard.test.tsx` — 套餐点击跳转 `/credits?amount=X`、"推荐"标签
- `OnboardingCard.test.tsx` — 3 步状态机、localStorage 完成态持久化

### 集成测试（vitest + msw）

- `workspace.integration.test.tsx` — 5 个 API mock，验证：
  - allSettled 部分失败时其他卡片正常渲染
  - 新用户态切换（balance=0 + keys=[] → Onboarding；有数据 → 正常 hero）
  - 加载态 → 数据态过渡
  - 余额阈值切换（>¥10 / <¥10 / =0）三档样式

### E2E（playwright，已有 e2e/）

- 老用户登录 → 看到正确数据
- 新用户登录 → Onboarding，点"创建 Key"跳 `/api-keys?action=create`，回 workspace 后步骤 1 标完成
- 余额低 → 余额卡变橙 → 点充值跳 `/credits`
- 配色断言：`--primary` resolved 为 `#0E2A47`、hero 卡 background 为 `#FAFAF7`

### 视觉回归

新增 playwright 截图比对：
- `/workspace` 首页（老用户态）
- `/workspace` 首页（新用户态 / Onboarding）
- `/workspace` 首页（低余额 warning 态）

baseline 用 admin 端最新配色 hash 作 reference。

## 实施切片（垂直旅程）

按 `~/.claude/CLAUDE.md` 的"先纵后横"原则，第一条用户旅程：**老用户登录 → 看到 hero + KPI + API Keys 列表 + 充值卡 → 点充值跳 /credits**。

排序：

1. **配色 token 迁移**（`globals.css`）— 必须先做，影响所有后续视觉
2. **路由 + 侧栏 + 顶栏骨架**（C 方案）— 全局壳
3. **`UsageHeroCard` + `KpiStrip`**（hero 区主体）
4. **API Keys 列表预览** + **充值套餐卡**（第二排）
5. **模型分布 + 最近调用**（第三排）
6. **新用户态 `OnboardingCard`**（独立分支）
7. **错误态 / 加载态 / 低余额 warning**（三态打磨）
8. **微信群悬浮 + 余额徽章**（运营层）
9. **E2E + 视觉回归**

完成 1-5 后做一次端到端旅程验证（按 CLAUDE.md 的端到端验证检查点），再进入 6-9。

## 未决项（实施时确认）

- [ ] `/billing/recharge-packs` 套餐金额是否首版 hardcode `[10, 50, 200]` + 自定义？还是允许 admin 后台配置？
- [ ] 双钱包（充值/赠送）是否已在 schema 落地？需要查 `/billing/balance` 实际返回字段
- [ ] 微信群入口的二维码图片放哪？(假设走 `apps/web/public/wechat-group.png`)
- [ ] 余额低阈值 ¥10 是否做用户可配置？首版建议固定，二期加 `/settings/alerts`

## 参考资料

调研基于：
- OpenAI Platform Usage Dashboard / API Keys 页
- Anthropic Console（Workspace 模型 + Cost / Usage 页）
- 硅基流动 / DeepSeek / 智谱 BigModel / Kimi / OneAPI / OpenRouter 6 家国内外平台
- Stripe / Vercel / Linear / Mintlify dashboard 设计原则

详细对比与设计原则归纳见本会话上下文。
