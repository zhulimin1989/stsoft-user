# /workspace 重设计实施 Session 收尾

**日期**: 2026-04-30
**分支**: newsaas
**spec**: docs/superpowers/specs/2026-04-29-user-workspace-redesign-design.md
**plan**: docs/superpowers/plans/2026-04-29-user-workspace-redesign.md

## 完成范围

按 plan 实施了 9 个原计划 task + 1 个临时新增 task（Task 0：bootstrap vitest）。

| # | Task | Commit |
|---|------|--------|
| 0 | bootstrap vitest 测试框架 | `c1af6ac` |
| 1 | 配色 token 迁移（米色/海军蓝/金色） | `5d6659e` |
| 2 | 顶栏金色余额徽章 | `00df78f` |
| 3 | useWorkspaceData hook | `895496b` |
| 4 | UsageHeroCard | `d6717de` |
| 5 | KpiStrip | `8d9f731` |
| 6 | **跳过**（apps/api 有 in-flight 冲突，前端走 graceful 降级） | — |
| 7 | 4 个子卡（Recharge / Keys / Model / Calls） | `854694d` |
| 8 | OnboardingCard 3 步引导 | `5c77e68` |
| 9 | 页面重写 + 集成测试 + E2E | `cd0235b` + `dbcbc30` |

## 最终验收

- **单测**: 8 files / 43 tests 全过
- **typecheck**: 0 errors
- **commit 卫生**: 每个 commit 都精确 staged，未污染 apps/api in-flight 工作
- **token 纪律**: 全 Tailwind utility，仅 recharts API 不接受 className 处用 `var(--*)` CSS 变量
- **e2e**: contract 留底，因登录 fixture 未就位用 `test.skip` 跳过

## 设计决策（已记入 plan follow-up 区）

1. **配色 token 全面对齐 admin tokens.css**：背景 `#F5F2EC` 米色 / primary `#0E2A47` 海军蓝 / accent `#E8B464` 金色。dark mode token 块未动，留作后续。
2. **3 步新用户引导**：`balance=0 && keys=[] && !errors.balance && !errors.keys` 时进入 OnboardingCard，状态推导从 props + localStorage('workspace:onboarding:copied')。
3. **数据 hook**：useWorkspaceData(range) 用 Promise.allSettled 并行 5 接口，单接口失败独立隔离。dev 模式 console.warn rejected reason。
4. **环比三态**：>0 chart-3 ↑ / <0 destructive ↓ / =0 muted →，UsageHeroCard 与 KpiStrip 一致。
5. **共享常量**：LOW_BALANCE_THRESHOLD_CENTS = 1000 提取到 features/workspace/constants.ts，BalanceBadge 与 KpiStrip 共用。
6. **月初守卫**：daysLeft 预测仅在 daysElapsed >= 7 且 monthSpend > 0 时计算。
7. **错误态传播**（Optional 改进）：KpiStrip 接受 statsError/keysError props，对应卡显 "—" + "加载失败"。

## 已知 Follow-ups（plan 文件已记录）

- **Task 6 后端**：`/billing/recharge-packs` + `/billing/balance` 双钱包字段未实施。前端已 graceful 降级。等 apps/api in-flight 工作合并后再单独做。
- **共享余额数据源**：BalanceBadge 与 useWorkspaceData 重复 fetch /billing/balance。建议抬升到 Context provider。
- **Sentry 上报**：useWorkspaceData prod 端未 surface error，仅 dev console.warn。
- **Refresh 策略**：useWorkspaceData 仅 mount 一次，无 refetch / 可见性触发刷新。
- **warm-brown 文字 token 化**：BalanceBadge `text-[#8A5726]` 等待 web globals.css 同步 admin `--gold-text` / `--warning-text`。
- **/docs 与 /help 路由**：PlatformLayout 顶栏占位链接已移除，路由就位后再加回。
- **DeltaIndicator 抽组件**：UsageHeroCard 与 KpiStrip 重复"环比三态"模式。第 3 处出现时立即抽。
- **E2E 登录 fixture**：workspace-redesign.spec.ts 全部 test.skip，待登录 fixture 落地后 enable。
- **weekRequestsDeltaPct / compareLastMonthPct**：暂硬编码 0/null，等 usage-stats 接口返回环比数据后接入。

## 技术调整记录

实施过程中相对 plan 的合理偏离：

- BalanceBadge 用 react-router `<Link>` 替代 `<a>`（保持 SPA 路由一致）
- header 高度 `h-13` → `h-[52px]`（Tailwind 4 不支持 h-13）
- KPI 卡 low/empty 态颜色 `bg-[#8A2A24]` → `bg-destructive` token（违反 token 铁律的 hex 替换）
- 环比 `>= 0` 二态 → `>0/<0/=0` 三态（语义更准）
- daysLeft 公式 `monthSpend/30` → `monthSpend/daysElapsed` + 月初 7 天守卫（防误报）
- 给 shadcn Tabs 加 `role="tab"` + `aria-selected`（a11y 增强，三个调用方未受影响）
- ResizeObserver polyfill 加进 src/test/setup.ts（recharts 在 jsdom 必需）

## 部署提醒

新 `/workspace` 走通需要后端最终补齐：

1. `GET /billing/recharge-packs` — 返回 `[{amountCents:1000}, {amountCents:5000, recommended:true}, {amountCents:20000}]`
2. `GET /billing/balance` 扩展返回字段：`{balanceCents, rechargedCents, giftedCents}`
3. （可选）`GET /logs/recent?limit=5` — 不就位时前端会显"暂未开放"

无以上后端工作时，前端不会崩溃：套餐区显示纯"自定义"，余额双钱包说明显"充值 ¥X + 赠送 ¥0.00"。
