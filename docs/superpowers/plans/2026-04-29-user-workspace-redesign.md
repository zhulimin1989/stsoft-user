# 用户控制台 `/workspace` 重设计 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `/workspace` 从简单 dashboard 改造成专业 LLM API 平台首页，对齐 admin 端最新配色（米色/海军蓝/金色），落地 hero 用量图 + 4 KPI + API Keys 预览 + 充值套餐卡 + 模型分布 + 最近调用 + 新用户 3 步引导。

**Architecture:** shadcn 组件 + Tailwind CSS 4 + Recharts。配色通过重写 `globals.css` 的 design tokens 完成统一升级，组件库不变。新增组件按 feature folder 放在 `apps/web/src/features/workspace/components/`。

**Tech Stack:** React 19 / Vite 6 / Tailwind CSS 4 / shadcn (Card/Badge/Button/Progress/AsyncState/Tabs) / Recharts 2.15 / lucide-react / vitest / playwright

**Spec:** `docs/superpowers/specs/2026-04-29-user-workspace-redesign-design.md`

---

## 文件结构

### 修改

- `apps/web/src/globals.css` — 重写 `:root` 下的 design tokens 为 admin 米色/海军蓝/金色配色
- `apps/web/src/components/layout/platform-layout.tsx` — 顶栏新增余额徽章（金色 pill），其他不动
- `apps/web/src/features/dashboard/pages/workspace.tsx` — 完全重写为新布局

### 新建（feature folder：`apps/web/src/features/workspace/`）

```
features/workspace/
  components/
    usage-hero-card.tsx       # 大数 + 时间粒度切换 + 柱状图
    kpi-strip.tsx             # 4 卡 KPI（首卡深色 primary 变体）
    api-keys-preview.tsx      # 前 3 条 Key 预览（复用 /api-keys 行视觉）
    recharge-pack-card.tsx    # 4 套餐卡（¥10/¥50/¥200/自定义）
    model-distribution.tsx    # 饼图 + Top 3 列表
    recent-calls.tsx          # 最近 5 条调用（首版可降级"暂未开放"占位）
    onboarding-card.tsx       # 新用户 3 步引导
    balance-badge.tsx         # 顶栏金色余额 pill
    wechat-floating.tsx       # 右下角微信群悬浮
  hooks/
    use-workspace-data.ts     # Promise.allSettled 整合 5 个 API
  types.ts                    # 局部类型（已可用 @ruidong/shared 的不重复定义）
```

### 测试

```
apps/web/src/features/workspace/components/__tests__/
  usage-hero-card.test.tsx
  kpi-strip.test.tsx
  recharge-pack-card.test.tsx
  onboarding-card.test.tsx
apps/web/src/features/workspace/__tests__/
  workspace-page.integration.test.tsx
e2e/
  workspace-redesign.spec.ts  # playwright e2e
```

### 后端（`apps/api`）

- 新增 `GET /billing/recharge-packs` — 返回 hardcode 套餐 `[{amount: 10}, {amount: 50, recommended: true}, {amount: 200}]`
- 扩展 `GET /billing/balance` 返回字段 `{rechargedCents, giftedCents, totalCents}` — 若数据库已支持双钱包则取真实值，未支持则首版返回 `rechargedCents = totalCents, giftedCents = 0`

---

## Task 1: 配色 token 迁移

**Files:**
- Modify: `apps/web/src/globals.css:49-82`

- [ ] **Step 1: 备份当前 light mode token 块到注释**

打开 `apps/web/src/globals.css`，在 `:root {` 上方加注释保留旧值：

```css
/* Legacy shadcn neutral palette (pre-2026-04-29). Kept here for rollback reference.
:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --primary: oklch(0.205 0 0);
  --accent: oklch(0.97 0 0);
  --border: oklch(0.922 0 0);
  --radius: 0.625rem;
}
*/
```

- [ ] **Step 2: 把 `:root {...}` 替换为 admin 配色**

```css
:root {
  /* admin tokens.css 对齐：米色 / 海军蓝 / 金色 */
  --background: #F5F2EC;
  --foreground: #2A2F3A;
  --card: #FAFAF7;
  --card-foreground: #2A2F3A;
  --popover: #FAFAF7;
  --popover-foreground: #2A2F3A;
  --primary: #0E2A47;
  --primary-foreground: #FAFAF7;
  --secondary: #F1ECE2;
  --secondary-foreground: #2A2F3A;
  --muted: #F1ECE2;
  --muted-foreground: #6B7280;
  --accent: #E8B464;
  --accent-foreground: #2A2F3A;
  --destructive: #C85A54;
  --border: #E7E1D7;
  --input: #C9CDD3;
  --ring: #8B94A3;
  --chart-1: #0E2A47;
  --chart-2: #E8B464;
  --chart-3: #4A9B7F;
  --chart-4: #4A7FA5;
  --chart-5: #D98A3D;
  --radius: 0.5rem;
  --sidebar: #FAFAF7;
  --sidebar-foreground: #2A2F3A;
  --sidebar-primary: #0E2A47;
  --sidebar-primary-foreground: #FAFAF7;
  --sidebar-accent: #F1ECE2;
  --sidebar-accent-foreground: #2A2F3A;
  --sidebar-border: #F1ECE2;
  --sidebar-ring: #8B94A3;
}
```

- [ ] **Step 3: 启动 dev server，目视检查现有页面没崩**

Run: `cd apps/web && pnpm dev`
打开 http://localhost:5173/workspace 看一眼整体配色是否变成米色背景 + 深蓝主色，文字仍可读。**重点检查 4 处**：
- 侧栏背景色 → 米色 panel
- 选中态 → 海军蓝
- 主按钮 → 海军蓝
- Card border → 暖米边框

Expected: 页面不报错，配色与 admin 一致。

- [ ] **Step 4: typecheck**

Run: `cd apps/web && pnpm typecheck`
Expected: 0 errors

- [ ] **Step 5: 提交**

```bash
cd /Users/shineli/ruidong/codesphere-admin-saas
git add apps/web/src/globals.css
git commit -m "feat(web): migrate design tokens to admin palette (beige/navy/gold)"
```

---

## Task 2: 顶栏余额徽章组件

**Files:**
- Create: `apps/web/src/features/workspace/components/balance-badge.tsx`
- Modify: `apps/web/src/components/layout/platform-layout.tsx:135-154`
- Test: `apps/web/src/features/workspace/components/__tests__/balance-badge.test.tsx`

- [ ] **Step 1: 写失败测试**

```tsx
// apps/web/src/features/workspace/components/__tests__/balance-badge.test.tsx
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { BalanceBadge } from "../balance-badge";

describe("BalanceBadge", () => {
  it("正常余额 → 金色 pill 显示金额", () => {
    render(<BalanceBadge balanceCents={23158} />);
    expect(screen.getByText("¥231.58")).toBeInTheDocument();
    expect(screen.getByTestId("balance-badge")).toHaveAttribute("data-state", "normal");
  });

  it("余额 < ¥10 → warning 态", () => {
    render(<BalanceBadge balanceCents={500} />);
    expect(screen.getByTestId("balance-badge")).toHaveAttribute("data-state", "low");
  });

  it("余额 = 0 → error 态", () => {
    render(<BalanceBadge balanceCents={0} />);
    expect(screen.getByTestId("balance-badge")).toHaveAttribute("data-state", "empty");
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && pnpm vitest run features/workspace/components/__tests__/balance-badge.test.tsx`
Expected: FAIL — Cannot resolve `../balance-badge`

- [ ] **Step 3: 实现 BalanceBadge**

```tsx
// apps/web/src/features/workspace/components/balance-badge.tsx
import { Wallet } from "lucide-react";
import { cn } from "@/lib/utils";

interface BalanceBadgeProps {
  balanceCents: number;
}

export function BalanceBadge({ balanceCents }: BalanceBadgeProps) {
  const state = balanceCents === 0 ? "empty" : balanceCents < 1000 ? "low" : "normal";

  return (
    <a
      href="/credits"
      data-testid="balance-badge"
      data-state={state}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors",
        state === "normal" && "bg-[rgba(232,180,100,0.18)] text-[#8A5726] hover:bg-[rgba(232,180,100,0.28)]",
        state === "low" && "bg-[rgba(217,138,61,0.16)] text-[#8A5726] hover:bg-[rgba(217,138,61,0.26)]",
        state === "empty" && "bg-[rgba(200,90,84,0.14)] text-[#8C3F3A] hover:bg-[rgba(200,90,84,0.22)]"
      )}
    >
      <Wallet className="h-3 w-3" />¥{(balanceCents / 100).toFixed(2)}
    </a>
  );
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && pnpm vitest run features/workspace/components/__tests__/balance-badge.test.tsx`
Expected: 3 passed

- [ ] **Step 5: 集成到 platform-layout 顶栏**

`platform-layout.tsx` 现在没有顶栏（只有侧栏 + main outlet）。需要在 `<main>` 里加一个固定高度的顶栏。修改 `apps/web/src/components/layout/platform-layout.tsx`：

把原来的：

```tsx
      <main className="flex-1 overflow-auto">
        <Outlet />
      </main>
```

替换为：

```tsx
      <main className="flex flex-1 flex-col overflow-hidden">
        <header className="flex h-13 shrink-0 items-center gap-4 border-b border-border bg-card px-6">
          <div className="ml-auto flex items-center gap-4 text-xs text-muted-foreground">
            <BalanceBadge balanceCents={balanceCents} />
            <a href="/docs" className="hover:text-foreground">文档</a>
            <a href="/help" className="hover:text-foreground">帮助</a>
          </div>
        </header>
        <div className="flex-1 overflow-auto">
          <Outlet />
        </div>
      </main>
```

并在文件顶部加：

```tsx
import { useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { BalanceBadge } from "@/features/workspace/components/balance-badge";
```

在 `PlatformLayout` 函数里加：

```tsx
  const [balanceCents, setBalanceCents] = useState(0);
  useEffect(() => {
    api.get<{ balanceCents: number }>("/billing/balance")
      .then(r => setBalanceCents(r.balanceCents))
      .catch(() => {});
  }, []);
```

- [ ] **Step 6: 启动 dev 目视确认顶栏出现金色余额徽章**

Run: `cd apps/web && pnpm dev`
打开 `/workspace`，确认顶栏右上有金色余额 pill。

- [ ] **Step 7: 提交**

```bash
git add apps/web/src/features/workspace/components/balance-badge.tsx apps/web/src/features/workspace/components/__tests__/balance-badge.test.tsx apps/web/src/components/layout/platform-layout.tsx
git commit -m "feat(workspace): add gold balance badge in top bar"
```

---

## Task 3: 数据 hook `useWorkspaceData`

**Files:**
- Create: `apps/web/src/features/workspace/hooks/use-workspace-data.ts`
- Create: `apps/web/src/features/workspace/types.ts`
- Test: `apps/web/src/features/workspace/hooks/__tests__/use-workspace-data.test.ts`

- [ ] **Step 1: 定义类型**

```ts
// apps/web/src/features/workspace/types.ts
export interface BalanceData {
  balanceCents: number;       // 总余额
  rechargedCents: number;     // 充值余额
  giftedCents: number;        // 赠送余额
}

export interface UsageStats {
  totalTokens: number;
  totalCostCents: number;
  totalRequests: number;
  dailyUsage: { date: string; tokens: number; cost: number }[];
  modelUsage: { model: string; tokens: number }[];
}

export interface ApiKeyPreview {
  id: string;
  name: string;
  prefix: string;        // sk-...xxxx 尾 4 位
  lastUsedAt: string | null;
  createdAt: string;
}

export interface RechargePack {
  amountCents: number;
  recommended?: boolean;
}

export interface RecentCall {
  id: string;
  timestamp: string;
  keyName: string;
  model: string;
  totalTokens: number;
  status: "success" | "error";
}

export interface WorkspaceData {
  balance: BalanceData | null;
  stats: UsageStats | null;
  keys: ApiKeyPreview[];
  packs: RechargePack[];
  recentCalls: RecentCall[];
  loading: boolean;
  errors: Record<"balance" | "stats" | "keys" | "packs" | "recentCalls", boolean>;
}
```

- [ ] **Step 2: 写失败测试**

```ts
// apps/web/src/features/workspace/hooks/__tests__/use-workspace-data.test.ts
import { renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useWorkspaceData } from "../use-workspace-data";
import { api } from "@/lib/api-client";

vi.mock("@/lib/api-client");

describe("useWorkspaceData", () => {
  beforeEach(() => vi.resetAllMocks());

  it("全部成功 → loading=false, errors 全部 false", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/billing/balance") return { balanceCents: 23158, rechargedCents: 20000, giftedCents: 3158 };
      if (path.startsWith("/user/usage-stats")) return { totalTokens: 1000, totalCostCents: 100, totalRequests: 10, dailyUsage: [], modelUsage: [] };
      if (path.startsWith("/api-keys")) return [];
      if (path === "/billing/recharge-packs") return [];
      if (path.startsWith("/logs/recent")) return [];
      throw new Error(`unexpected path ${path}`);
    });

    const { result } = renderHook(() => useWorkspaceData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.errors.balance).toBe(false);
    expect(result.current.balance?.balanceCents).toBe(23158);
  });

  it("balance 失败 → errors.balance=true，其他卡片仍渲染", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/billing/balance") throw new Error("503");
      return [] as any;
    });

    const { result } = renderHook(() => useWorkspaceData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.errors.balance).toBe(true);
    expect(result.current.balance).toBeNull();
  });
});
```

- [ ] **Step 3: 跑测试确认失败**

Run: `cd apps/web && pnpm vitest run features/workspace/hooks/__tests__/use-workspace-data.test.ts`
Expected: FAIL — Cannot resolve `../use-workspace-data`

- [ ] **Step 4: 实现 hook**

```ts
// apps/web/src/features/workspace/hooks/use-workspace-data.ts
import { useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import type { ApiKeyPreview, BalanceData, RechargePack, RecentCall, UsageStats, WorkspaceData } from "../types";

export function useWorkspaceData(): WorkspaceData {
  const [data, setData] = useState<WorkspaceData>({
    balance: null,
    stats: null,
    keys: [],
    packs: [],
    recentCalls: [],
    loading: true,
    errors: { balance: false, stats: false, keys: false, packs: false, recentCalls: false },
  });

  useEffect(() => {
    let active = true;
    (async () => {
      const results = await Promise.allSettled([
        api.get<BalanceData>("/billing/balance"),
        api.get<UsageStats>("/user/usage-stats?range=30d"),
        api.get<ApiKeyPreview[]>("/api-keys?limit=3"),
        api.get<RechargePack[]>("/billing/recharge-packs"),
        api.get<RecentCall[]>("/logs/recent?limit=5"),
      ]);
      if (!active) return;
      setData({
        balance: results[0].status === "fulfilled" ? results[0].value : null,
        stats: results[1].status === "fulfilled" ? results[1].value : null,
        keys: results[2].status === "fulfilled" ? results[2].value : [],
        packs: results[3].status === "fulfilled" ? results[3].value : [],
        recentCalls: results[4].status === "fulfilled" ? results[4].value : [],
        loading: false,
        errors: {
          balance: results[0].status === "rejected",
          stats: results[1].status === "rejected",
          keys: results[2].status === "rejected",
          packs: results[3].status === "rejected",
          recentCalls: results[4].status === "rejected",
        },
      });
    })();
    return () => { active = false; };
  }, []);

  return data;
}
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd apps/web && pnpm vitest run features/workspace/hooks/__tests__/use-workspace-data.test.ts`
Expected: 2 passed

- [ ] **Step 6: 提交**

```bash
git add apps/web/src/features/workspace/types.ts apps/web/src/features/workspace/hooks/
git commit -m "feat(workspace): add useWorkspaceData hook with allSettled aggregation"
```

---

## Task 4: `UsageHeroCard` 组件

**Files:**
- Create: `apps/web/src/features/workspace/components/usage-hero-card.tsx`
- Test: `apps/web/src/features/workspace/components/__tests__/usage-hero-card.test.tsx`

- [ ] **Step 1: 写失败测试**

```tsx
// apps/web/src/features/workspace/components/__tests__/usage-hero-card.test.tsx
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { UsageHeroCard } from "../usage-hero-card";

const sampleData = Array.from({ length: 30 }, (_, i) => ({
  date: `2026-04-${String(i + 1).padStart(2, "0")}`,
  tokens: 100 + i * 10,
}));

describe("UsageHeroCard", () => {
  it("显示总 token 数", () => {
    render(<UsageHeroCard totalTokens={2438291} dailyUsage={sampleData} compareLastMonthPct={12} range="30d" onRangeChange={() => {}} />);
    expect(screen.getByText("2,438,291")).toBeInTheDocument();
  });

  it("环比正数 → 成功色 ↑", () => {
    render(<UsageHeroCard totalTokens={1000} dailyUsage={sampleData} compareLastMonthPct={12} range="30d" onRangeChange={() => {}} />);
    expect(screen.getByText(/↑.*12%/)).toBeInTheDocument();
  });

  it("环比负数 → 错误色 ↓", () => {
    render(<UsageHeroCard totalTokens={1000} dailyUsage={sampleData} compareLastMonthPct={-5} range="30d" onRangeChange={() => {}} />);
    expect(screen.getByText(/↓.*5%/)).toBeInTheDocument();
  });

  it("空数据 → 显示占位文案", () => {
    render(<UsageHeroCard totalTokens={0} dailyUsage={[]} compareLastMonthPct={null} range="30d" onRangeChange={() => {}} />);
    expect(screen.getByText("暂无 30 天用量数据")).toBeInTheDocument();
  });

  it("点击 7 天按钮 → 触发 onRangeChange", () => {
    const onChange = vi.fn();
    render(<UsageHeroCard totalTokens={1000} dailyUsage={sampleData} compareLastMonthPct={0} range="30d" onRangeChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "7天" }));
    expect(onChange).toHaveBeenCalledWith("7d");
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && pnpm vitest run features/workspace/components/__tests__/usage-hero-card.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现 UsageHeroCard**

```tsx
// apps/web/src/features/workspace/components/usage-hero-card.tsx
import { BarChart, Bar, ResponsiveContainer, XAxis, Tooltip } from "recharts";
import { cn } from "@/lib/utils";

export type UsageRange = "7d" | "30d" | "month";

interface UsageHeroCardProps {
  totalTokens: number;
  dailyUsage: { date: string; tokens: number }[];
  compareLastMonthPct: number | null;
  range: UsageRange;
  onRangeChange: (r: UsageRange) => void;
}

const RANGES: { value: UsageRange; label: string }[] = [
  { value: "7d", label: "7天" },
  { value: "30d", label: "30天" },
  { value: "month", label: "月" },
];

export function UsageHeroCard({ totalTokens, dailyUsage, compareLastMonthPct, range, onRangeChange }: UsageHeroCardProps) {
  const isEmpty = dailyUsage.length === 0;
  const chartData = dailyUsage.map((d, i) => ({
    date: d.date,
    tokens: d.tokens,
    fill: i === dailyUsage.length - 1 ? "var(--accent)" : "var(--primary)",
  }));

  return (
    <section className="rounded-lg border border-border bg-card p-5 shadow-[0_1px_2px_rgba(14,42,71,0.04)]">
      <div className="flex items-end justify-between mb-4">
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">本月 Token 消耗</p>
          <p className="mt-1 text-[26px] font-semibold text-foreground">{totalTokens.toLocaleString()}</p>
          {compareLastMonthPct !== null && (
            <p className={cn(
              "mt-0.5 text-xs",
              compareLastMonthPct >= 0 ? "text-[#2F6B53]" : "text-[#8C3F3A]"
            )}>
              {compareLastMonthPct >= 0 ? "↑" : "↓"} {Math.abs(compareLastMonthPct)}% vs 上月
            </p>
          )}
        </div>
        <div className="flex gap-1 text-xs">
          {RANGES.map(r => (
            <button
              key={r.value}
              onClick={() => onRangeChange(r.value)}
              className={cn(
                "rounded-md px-3 py-1 transition-colors",
                range === r.value
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {isEmpty ? (
        <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
          暂无 30 天用量数据
        </div>
      ) : (
        <div className="h-24">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData}>
              <XAxis dataKey="date" hide />
              <Tooltip
                contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 6, fontSize: 12 }}
                formatter={(v: number) => [v.toLocaleString(), "Token"]}
              />
              <Bar dataKey="tokens" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && pnpm vitest run features/workspace/components/__tests__/usage-hero-card.test.tsx`
Expected: 5 passed

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/features/workspace/components/usage-hero-card.tsx apps/web/src/features/workspace/components/__tests__/usage-hero-card.test.tsx
git commit -m "feat(workspace): add UsageHeroCard with range selector and bar chart"
```

---

## Task 5: `KpiStrip` 组件

**Files:**
- Create: `apps/web/src/features/workspace/components/kpi-strip.tsx`
- Test: `apps/web/src/features/workspace/components/__tests__/kpi-strip.test.tsx`

- [ ] **Step 1: 写失败测试**

```tsx
// apps/web/src/features/workspace/components/__tests__/kpi-strip.test.tsx
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { KpiStrip } from "../kpi-strip";

const baseProps = {
  balance: { balanceCents: 23158, rechargedCents: 20000, giftedCents: 3158 },
  monthSpendCents: 1842,
  monthRequests: 12847,
  weekRequestsDeltaPct: 3.2,
  activeKeys: 3,
  totalKeys: 5,
};

describe("KpiStrip", () => {
  it("余额卡显示双钱包说明", () => {
    render(<KpiStrip {...baseProps} />);
    expect(screen.getByText("¥231.58")).toBeInTheDocument();
    expect(screen.getByText(/充值\s*¥200/)).toBeInTheDocument();
    expect(screen.getByText(/赠送\s*¥31.58/)).toBeInTheDocument();
  });

  it("可用天数预测", () => {
    render(<KpiStrip {...baseProps} />);
    // 余额 ¥231.58 / 月花费 ¥18.42 / 30 天 = ¥0.614/天 → ≈377 天
    expect(screen.getByText(/天可用/)).toBeInTheDocument();
  });

  it("活跃 Key 显示总数副文案", () => {
    render(<KpiStrip {...baseProps} />);
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("共 5 个")).toBeInTheDocument();
  });

  it("余额 < ¥10 → 余额卡 warning 描边", () => {
    render(<KpiStrip {...baseProps} balance={{ balanceCents: 500, rechargedCents: 500, giftedCents: 0 }} />);
    expect(screen.getByTestId("kpi-balance")).toHaveAttribute("data-state", "low");
  });

  it("余额 = 0 → empty 态", () => {
    render(<KpiStrip {...baseProps} balance={{ balanceCents: 0, rechargedCents: 0, giftedCents: 0 }} />);
    expect(screen.getByTestId("kpi-balance")).toHaveAttribute("data-state", "empty");
  });

  it("balance=null → 错误态显示重试", () => {
    render(<KpiStrip {...baseProps} balance={null} balanceError onRetry={() => {}} />);
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && pnpm vitest run features/workspace/components/__tests__/kpi-strip.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现 KpiStrip**

```tsx
// apps/web/src/features/workspace/components/kpi-strip.tsx
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import type { BalanceData } from "../types";

interface KpiStripProps {
  balance: BalanceData | null;
  monthSpendCents: number;
  monthRequests: number;
  weekRequestsDeltaPct: number;
  activeKeys: number;
  totalKeys: number;
  balanceError?: boolean;
  onRetry?: () => void;
}

function fen(c: number) { return `¥${(c / 100).toFixed(2)}`; }

export function KpiStrip({
  balance, monthSpendCents, monthRequests, weekRequestsDeltaPct,
  activeKeys, totalKeys, balanceError, onRetry,
}: KpiStripProps) {
  const balanceState = !balance
    ? "loading"
    : balance.balanceCents === 0
      ? "empty"
      : balance.balanceCents < 1000
        ? "low"
        : "normal";

  const dailyAverage = monthSpendCents / 30;
  const daysLeft = balance && dailyAverage > 0
    ? Math.floor(balance.balanceCents / dailyAverage)
    : null;

  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
      {/* 余额卡（深色 primary 变体） */}
      <div
        data-testid="kpi-balance"
        data-state={balanceState}
        className={cn(
          "rounded-lg p-3.5 text-primary-foreground",
          balanceState === "low" || balanceState === "empty"
            ? "bg-[#8A2A24]"
            : "bg-primary"
        )}
      >
        <p className="text-[10px] uppercase tracking-wider text-accent">余额</p>
        {balanceError ? (
          <button onClick={onRetry} className="mt-1.5 text-sm underline">重试</button>
        ) : balance ? (
          <>
            <p className="mt-1 text-xl font-semibold">{fen(balance.balanceCents)}</p>
            <p className="mt-0.5 text-[10px] text-primary-foreground/60">
              充值 {fen(balance.rechargedCents)} + 赠送 {fen(balance.giftedCents)}
            </p>
          </>
        ) : (
          <p className="mt-1 text-xl font-semibold">—</p>
        )}
      </div>

      {/* 本月花费 */}
      <div className="rounded-lg border border-border bg-card p-3.5">
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">本月花费</p>
        <p className="mt-1 text-xl font-semibold text-foreground">{fen(monthSpendCents)}</p>
        <p className="mt-0.5 text-[10px] text-muted-foreground">
          {daysLeft !== null ? `≈ ${daysLeft} 天可用` : "—"}
        </p>
      </div>

      {/* 请求数 */}
      <div className="rounded-lg border border-border bg-card p-3.5">
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">请求数</p>
        <p className="mt-1 text-xl font-semibold text-foreground">{monthRequests.toLocaleString()}</p>
        <p className={cn(
          "mt-0.5 text-[10px]",
          weekRequestsDeltaPct >= 0 ? "text-[#2F6B53]" : "text-[#8C3F3A]"
        )}>
          {weekRequestsDeltaPct >= 0 ? "↑" : "↓"} {Math.abs(weekRequestsDeltaPct)}% 周环比
        </p>
      </div>

      {/* 活跃 Key */}
      <Link to="/api-keys" className="rounded-lg border border-border bg-card p-3.5 hover:border-primary/30 transition-colors">
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">活跃 Key</p>
        <p className="mt-1 text-xl font-semibold text-foreground">{activeKeys}</p>
        <p className="mt-0.5 text-[10px] text-muted-foreground">共 {totalKeys} 个</p>
      </Link>
    </div>
  );
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && pnpm vitest run features/workspace/components/__tests__/kpi-strip.test.tsx`
Expected: 6 passed

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/features/workspace/components/kpi-strip.tsx apps/web/src/features/workspace/components/__tests__/kpi-strip.test.tsx
git commit -m "feat(workspace): add KpiStrip with dual-wallet balance and daily forecast"
```

---

## Task 6: 后端新增 `/billing/recharge-packs` + 扩展 `/billing/balance`

**Files:**
- Modify: `apps/api/src/billing/billing.controller.ts`（具体路径以仓库实际为准）
- Modify: `apps/api/src/billing/billing.service.ts`
- Test: `apps/api/test/billing/recharge-packs.e2e-spec.ts`

- [ ] **Step 1: 定位 billing 模块文件**

Run: `find apps/api/src/billing -type f -name "*.ts" | head -20`
确认 controller / service 文件路径。后续步骤的具体类名根据实际代码调整。

- [ ] **Step 2: 写失败 e2e 测试**

```ts
// apps/api/test/billing/recharge-packs.e2e-spec.ts
import { Test } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { AppModule } from "../../src/app.module";

describe("GET /billing/recharge-packs (e2e)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => { await app.close(); });

  it("返回 3 档套餐 + 推荐标记", async () => {
    const res = await request(app.getHttpServer())
      .get("/billing/recharge-packs")
      .expect(200);
    expect(res.body).toHaveLength(3);
    expect(res.body).toEqual([
      { amountCents: 1000 },
      { amountCents: 5000, recommended: true },
      { amountCents: 20000 },
    ]);
  });
});
```

- [ ] **Step 3: 跑测试确认失败**

Run: `cd apps/api && pnpm test:e2e billing/recharge-packs`
Expected: FAIL — 404 或 module not found

- [ ] **Step 4: 实现 endpoint**

在 `apps/api/src/billing/billing.controller.ts` 加：

```ts
import { Controller, Get } from "@nestjs/common";

const RECHARGE_PACKS = [
  { amountCents: 1000 },
  { amountCents: 5000, recommended: true as const },
  { amountCents: 20000 },
];

@Controller("billing")
export class BillingController {
  // ...existing routes

  @Get("recharge-packs")
  getRechargePacks() {
    return RECHARGE_PACKS;
  }
}
```

- [ ] **Step 5: 扩展 `/billing/balance` 双钱包字段**

定位 `/billing/balance` 现有实现。改动 service 返回结构：

```ts
// 旧
return { balanceCents: total };

// 新
return {
  balanceCents: total,
  rechargedCents: recharged ?? total,  // 数据库无双钱包列时降级
  giftedCents: gifted ?? 0,
};
```

如果 Prisma schema 已有 `recharged_cents` / `gifted_cents` 列就用真实值，没有就 `recharged = total, gifted = 0`。具体取决于实际 schema。

- [ ] **Step 6: 写 balance 字段测试**

```ts
// apps/api/test/billing/balance-dual-wallet.spec.ts
import { Test } from "@nestjs/testing";
import { BillingService } from "../../src/billing/billing.service";
// ... 用现有 mock 工厂

describe("BillingService.getBalance", () => {
  it("返回 balanceCents / rechargedCents / giftedCents 三字段", async () => {
    const r = await service.getBalance("user-1");
    expect(r).toHaveProperty("balanceCents");
    expect(r).toHaveProperty("rechargedCents");
    expect(r).toHaveProperty("giftedCents");
    expect(r.rechargedCents + r.giftedCents).toBe(r.balanceCents);
  });
});
```

- [ ] **Step 7: 跑全套 billing 测试通过**

Run: `cd apps/api && pnpm test billing`
Expected: 全过

- [ ] **Step 8: 提交**

```bash
git add apps/api/src/billing apps/api/test/billing
git commit -m "feat(api): add recharge-packs endpoint and dual-wallet balance fields"
```

---

## Task 7: `RechargePackCard` + `ApiKeysPreview` + `ModelDistribution` + `RecentCalls`（4 个第二三排子组件）

**Files:**
- Create: `apps/web/src/features/workspace/components/recharge-pack-card.tsx`
- Create: `apps/web/src/features/workspace/components/api-keys-preview.tsx`
- Create: `apps/web/src/features/workspace/components/model-distribution.tsx`
- Create: `apps/web/src/features/workspace/components/recent-calls.tsx`
- Test: `apps/web/src/features/workspace/components/__tests__/recharge-pack-card.test.tsx`

- [ ] **Step 1: 写 RechargePackCard 失败测试**

```tsx
// apps/web/src/features/workspace/components/__tests__/recharge-pack-card.test.tsx
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect } from "vitest";
import { RechargePackCard } from "../recharge-pack-card";

describe("RechargePackCard", () => {
  const packs = [
    { amountCents: 1000 },
    { amountCents: 5000, recommended: true },
    { amountCents: 20000 },
  ];

  it("渲染 3 档套餐 + 自定义", () => {
    render(<MemoryRouter><RechargePackCard packs={packs} /></MemoryRouter>);
    expect(screen.getByText("¥10")).toBeInTheDocument();
    expect(screen.getByText("¥50")).toBeInTheDocument();
    expect(screen.getByText("¥200")).toBeInTheDocument();
    expect(screen.getByText("自定义")).toBeInTheDocument();
  });

  it("推荐套餐显示标签", () => {
    render(<MemoryRouter><RechargePackCard packs={packs} /></MemoryRouter>);
    expect(screen.getByText("推荐")).toBeInTheDocument();
  });

  it("套餐链接指向 /credits?amount=N", () => {
    render(<MemoryRouter><RechargePackCard packs={packs} /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /¥10/ })).toHaveAttribute("href", "/credits?amount=10");
  });
});
```

- [ ] **Step 2: 实现 RechargePackCard**

```tsx
// apps/web/src/features/workspace/components/recharge-pack-card.tsx
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import type { RechargePack } from "../types";

interface Props {
  packs: RechargePack[];
}

export function RechargePackCard({ packs }: Props) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h3 className="text-sm font-semibold text-foreground">快速充值</h3>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {packs.map(p => {
          const yuan = Math.round(p.amountCents / 100);
          return (
            <Link
              key={p.amountCents}
              to={`/credits?amount=${yuan}`}
              className={cn(
                "relative rounded-md border px-3 py-2.5 text-center transition-colors",
                p.recommended
                  ? "border-accent bg-accent/10 hover:bg-accent/20"
                  : "border-border hover:border-primary/30"
              )}
            >
              {p.recommended && (
                <span className="absolute -top-1.5 right-1.5 rounded-sm bg-accent px-1 py-px text-[9px] font-semibold text-accent-foreground">
                  推荐
                </span>
              )}
              <p className="text-base font-semibold text-foreground">¥{yuan}</p>
            </Link>
          );
        })}
        <Link
          to="/credits"
          className="rounded-md border border-dashed border-border px-3 py-2.5 text-center text-sm text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground"
        >
          自定义
        </Link>
      </div>
    </section>
  );
}
```

- [ ] **Step 3: 跑测试通过**

Run: `cd apps/web && pnpm vitest run features/workspace/components/__tests__/recharge-pack-card.test.tsx`
Expected: 3 passed

- [ ] **Step 4: 实现 ApiKeysPreview（无单测，靠集成测试覆盖）**

```tsx
// apps/web/src/features/workspace/components/api-keys-preview.tsx
import { Link } from "react-router-dom";
import { Plus } from "lucide-react";
import type { ApiKeyPreview } from "../types";

interface Props {
  keys: ApiKeyPreview[];
}

export function ApiKeysPreview({ keys }: Props) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">API Keys</h3>
        <Link to="/api-keys" className="text-xs text-muted-foreground hover:text-foreground">
          查看全部 →
        </Link>
      </div>
      {keys.length === 0 ? (
        <Link
          to="/api-keys?action=create"
          className="mt-3 flex items-center justify-center gap-2 rounded-md border border-dashed border-border py-6 text-sm text-muted-foreground hover:border-primary/30 hover:text-foreground"
        >
          <Plus className="h-4 w-4" /> 新建第一个 API Key
        </Link>
      ) : (
        <ul className="mt-3 divide-y divide-border">
          {keys.slice(0, 3).map(k => (
            <li key={k.id} className="flex items-center justify-between py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{k.name}</p>
                <p className="font-mono text-[11px] text-muted-foreground">{k.prefix}</p>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleDateString("zh-CN") : "未使用"}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
```

- [ ] **Step 5: 实现 ModelDistribution（饼图 + Top 3）**

```tsx
// apps/web/src/features/workspace/components/model-distribution.tsx
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";

interface Props {
  modelUsage: { model: string; tokens: number }[];
}

const COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];

export function ModelDistribution({ modelUsage }: Props) {
  const total = modelUsage.reduce((s, m) => s + m.tokens, 0);
  const top3 = modelUsage.slice(0, 3);

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h3 className="text-sm font-semibold text-foreground">模型用量分布</h3>
      {modelUsage.length === 0 ? (
        <p className="mt-6 text-center text-sm text-muted-foreground">暂无模型数据</p>
      ) : (
        <div className="mt-3 flex items-center gap-4">
          <div className="h-32 w-32 shrink-0">
            <ResponsiveContainer>
              <PieChart>
                <Pie data={modelUsage} dataKey="tokens" innerRadius={32} outerRadius={56} stroke="none">
                  {modelUsage.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip
                  contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 6, fontSize: 12 }}
                  formatter={(v: number) => [v.toLocaleString(), "Token"]}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul className="flex-1 space-y-1.5">
            {top3.map((m, i) => (
              <li key={m.model} className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 text-foreground">
                  <span className="h-2 w-2 rounded-sm" style={{ background: COLORS[i] }} />
                  {m.model}
                </span>
                <span className="text-muted-foreground">
                  {total > 0 ? `${((m.tokens / total) * 100).toFixed(1)}%` : "—"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
```

- [ ] **Step 6: 实现 RecentCalls**

```tsx
// apps/web/src/features/workspace/components/recent-calls.tsx
import { Link } from "react-router-dom";
import type { RecentCall } from "../types";

interface Props {
  calls: RecentCall[];
  unavailable?: boolean;
}

export function RecentCalls({ calls, unavailable }: Props) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">最近调用</h3>
        <Link to="/usage" className="text-xs text-muted-foreground hover:text-foreground">
          完整记录 →
        </Link>
      </div>
      {unavailable ? (
        <p className="mt-6 text-center text-sm text-muted-foreground">暂未开放（即将上线）</p>
      ) : calls.length === 0 ? (
        <p className="mt-6 text-center text-sm text-muted-foreground">暂无调用记录</p>
      ) : (
        <ul className="mt-3 divide-y divide-border text-xs">
          {calls.slice(0, 5).map(c => (
            <li key={c.id} className="flex items-center justify-between py-2">
              <div className="min-w-0">
                <p className="truncate text-foreground">{c.model}</p>
                <p className="text-[10px] text-muted-foreground">
                  {c.keyName} · {new Date(c.timestamp).toLocaleTimeString("zh-CN")}
                </p>
              </div>
              <div className="text-right">
                <p className="text-foreground">{c.totalTokens.toLocaleString()} tok</p>
                <p className={c.status === "success" ? "text-[#2F6B53]" : "text-[#8C3F3A]"}>
                  {c.status === "success" ? "成功" : "失败"}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
```

- [ ] **Step 7: 跑全部 workspace 单测**

Run: `cd apps/web && pnpm vitest run features/workspace`
Expected: 全过

- [ ] **Step 8: 提交**

```bash
git add apps/web/src/features/workspace/components apps/web/src/features/workspace/components/__tests__
git commit -m "feat(workspace): add recharge/keys-preview/model-dist/recent-calls cards"
```

---

## Task 8: `OnboardingCard` 新用户引导

**Files:**
- Create: `apps/web/src/features/workspace/components/onboarding-card.tsx`
- Test: `apps/web/src/features/workspace/components/__tests__/onboarding-card.test.tsx`

- [ ] **Step 1: 写失败测试**

```tsx
// apps/web/src/features/workspace/components/__tests__/onboarding-card.test.tsx
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, beforeEach } from "vitest";
import { OnboardingCard } from "../onboarding-card";

describe("OnboardingCard", () => {
  beforeEach(() => localStorage.clear());

  it("初始 → 3 步全部 pending，第 1 步 active", () => {
    render(<MemoryRouter><OnboardingCard hasKey={false} balanceCents={0} /></MemoryRouter>);
    expect(screen.getByText("创建 API Key")).toBeInTheDocument();
    expect(screen.getByText("充值 ¥10 试用")).toBeInTheDocument();
    expect(screen.getByText("复制示例代码调用")).toBeInTheDocument();
    expect(screen.getByTestId("step-1")).toHaveAttribute("data-state", "active");
    expect(screen.getByTestId("step-2")).toHaveAttribute("data-state", "pending");
  });

  it("hasKey=true → 步骤 1 完成、步骤 2 active", () => {
    render(<MemoryRouter><OnboardingCard hasKey={true} balanceCents={0} /></MemoryRouter>);
    expect(screen.getByTestId("step-1")).toHaveAttribute("data-state", "done");
    expect(screen.getByTestId("step-2")).toHaveAttribute("data-state", "active");
  });

  it("hasKey + balance>0 → 步骤 1+2 完成、步骤 3 active", () => {
    render(<MemoryRouter><OnboardingCard hasKey={true} balanceCents={1000} /></MemoryRouter>);
    expect(screen.getByTestId("step-3")).toHaveAttribute("data-state", "active");
  });

  it("点击 Tab 切换代码示例", () => {
    render(<MemoryRouter><OnboardingCard hasKey={true} balanceCents={1000} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("tab", { name: "Python" }));
    expect(screen.getByText(/import openai/i)).toBeInTheDocument();
  });

  it("点击复制后步骤 3 标记 done（写 localStorage）", () => {
    render(<MemoryRouter><OnboardingCard hasKey={true} balanceCents={1000} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /复制/ }));
    expect(localStorage.getItem("workspace:onboarding:copied")).toBe("true");
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && pnpm vitest run features/workspace/components/__tests__/onboarding-card.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现 OnboardingCard**

```tsx
// apps/web/src/features/workspace/components/onboarding-card.tsx
import { useState } from "react";
import { Link } from "react-router-dom";
import { Check, Copy } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

interface Props {
  hasKey: boolean;
  balanceCents: number;
}

const SAMPLES = {
  curl: `curl https://api.iruidong.com/v1/chat/completions \\
  -H "Authorization: Bearer $RDC_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"glm-4-flash","messages":[{"role":"user","content":"你好"}]}'`,
  python: `from openai import OpenAI
client = OpenAI(api_key="$RDC_API_KEY", base_url="https://api.iruidong.com/v1")
resp = client.chat.completions.create(
    model="glm-4-flash",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)`,
  node: `import OpenAI from "openai";
const client = new OpenAI({ apiKey: process.env.RDC_API_KEY, baseURL: "https://api.iruidong.com/v1" });
const r = await client.chat.completions.create({
  model: "glm-4-flash",
  messages: [{ role: "user", content: "你好" }],
});
console.log(r.choices[0].message.content);`,
};

export function OnboardingCard({ hasKey, balanceCents }: Props) {
  const [copied, setCopied] = useState(() => localStorage.getItem("workspace:onboarding:copied") === "true");
  const [tab, setTab] = useState<"curl" | "python" | "node">("curl");

  const step1 = hasKey ? "done" : "active";
  const step2 = !hasKey ? "pending" : balanceCents > 0 ? "done" : "active";
  const step3 = !hasKey || balanceCents === 0 ? "pending" : copied ? "done" : "active";

  function handleCopy() {
    navigator.clipboard.writeText(SAMPLES[tab]);
    localStorage.setItem("workspace:onboarding:copied", "true");
    setCopied(true);
  }

  return (
    <section className="rounded-lg border border-border bg-card p-6">
      <h2 className="text-lg font-semibold text-foreground">3 步开始使用</h2>
      <p className="mt-1 text-sm text-muted-foreground">几分钟即可发出第一次 API 调用</p>

      <ol className="mt-6 space-y-3">
        <Step n={1} state={step1} title="创建 API Key" cta={<Link to="/api-keys?action=create" className="text-xs text-primary underline-offset-2 hover:underline">前往创建 →</Link>} />
        <Step n={2} state={step2} title="充值 ¥10 试用" cta={<Link to="/credits?amount=10" className="text-xs text-primary underline-offset-2 hover:underline">前往充值 →</Link>} />
        <Step n={3} state={step3} title="复制示例代码调用">
          <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
            <TabsList>
              <TabsTrigger value="curl">cURL</TabsTrigger>
              <TabsTrigger value="python">Python</TabsTrigger>
              <TabsTrigger value="node">Node.js</TabsTrigger>
            </TabsList>
            {(Object.keys(SAMPLES) as Array<keyof typeof SAMPLES>).map(k => (
              <TabsContent key={k} value={k}>
                <div className="relative">
                  <pre className="mt-2 overflow-auto rounded-md border border-border bg-muted p-3 font-mono text-[11px] text-foreground">{SAMPLES[k]}</pre>
                  <button
                    onClick={handleCopy}
                    className="absolute right-2 top-3 inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[10px] text-muted-foreground hover:text-foreground"
                  >
                    {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} 复制
                  </button>
                </div>
              </TabsContent>
            ))}
          </Tabs>
        </Step>
      </ol>
    </section>
  );
}

function Step({ n, state, title, cta, children }: { n: number; state: "pending" | "active" | "done"; title: string; cta?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <li data-testid={`step-${n}`} data-state={state} className="flex gap-3">
      <span className={cn(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
        state === "done" && "bg-[#4A9B7F] text-white",
        state === "active" && "bg-primary text-primary-foreground",
        state === "pending" && "bg-muted text-muted-foreground",
      )}>
        {state === "done" ? <Check className="h-3.5 w-3.5" /> : n}
      </span>
      <div className="flex-1">
        <div className="flex items-center justify-between">
          <p className={cn("text-sm font-medium", state === "pending" ? "text-muted-foreground" : "text-foreground")}>{title}</p>
          {state === "active" && cta}
        </div>
        {state === "active" && children}
      </div>
    </li>
  );
}
```

- [ ] **Step 4: 跑测试通过**

Run: `cd apps/web && pnpm vitest run features/workspace/components/__tests__/onboarding-card.test.tsx`
Expected: 5 passed

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/features/workspace/components/onboarding-card.tsx apps/web/src/features/workspace/components/__tests__/onboarding-card.test.tsx
git commit -m "feat(workspace): add 3-step onboarding card for new users"
```

---

## Task 9: 重写 `/workspace` 页面 + 集成测试 + E2E

**Files:**
- Modify (full rewrite): `apps/web/src/features/dashboard/pages/workspace.tsx`
- Create: `apps/web/src/features/workspace/__tests__/workspace-page.integration.test.tsx`
- Create: `e2e/workspace-redesign.spec.ts`

- [ ] **Step 1: 写集成测试**

```tsx
// apps/web/src/features/workspace/__tests__/workspace-page.integration.test.tsx
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import WorkspacePage from "@/features/dashboard/pages/workspace";
import { api } from "@/lib/api-client";

vi.mock("@/lib/api-client");
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { nickname: "测试", role: "USER" }, loading: false }),
}));

const fullMock = (overrides: any = {}) => {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === "/billing/balance") return overrides.balance ?? { balanceCents: 23158, rechargedCents: 20000, giftedCents: 3158 };
    if (path.startsWith("/user/usage-stats")) return overrides.stats ?? { totalTokens: 2438291, totalCostCents: 1842, totalRequests: 12847, dailyUsage: [{ date: "2026-04-29", tokens: 1000 }], modelUsage: [{ model: "glm-4-flash", tokens: 800 }] };
    if (path.startsWith("/api-keys")) return overrides.keys ?? [{ id: "1", name: "Default", prefix: "sk-...abcd", lastUsedAt: null, createdAt: "2026-04-01" }];
    if (path === "/billing/recharge-packs") return overrides.packs ?? [{ amountCents: 1000 }, { amountCents: 5000, recommended: true }, { amountCents: 20000 }];
    if (path.startsWith("/logs/recent")) return overrides.calls ?? [];
    throw new Error(`unmatched ${path}`);
  });
};

describe("WorkspacePage", () => {
  beforeEach(() => { vi.resetAllMocks(); localStorage.clear(); });

  it("老用户 → 渲染 hero + KPI + 子卡", async () => {
    fullMock();
    render(<MemoryRouter><WorkspacePage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("2,438,291")).toBeInTheDocument());
    expect(screen.getByText("¥231.58")).toBeInTheDocument();
    expect(screen.getByText("快速充值")).toBeInTheDocument();
    expect(screen.getByText("API Keys")).toBeInTheDocument();
  });

  it("新用户（balance=0 + keys=[]） → 渲染 OnboardingCard", async () => {
    fullMock({ balance: { balanceCents: 0, rechargedCents: 0, giftedCents: 0 }, keys: [] });
    render(<MemoryRouter><WorkspacePage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("3 步开始使用")).toBeInTheDocument());
    expect(screen.queryByText("本月 Token 消耗")).not.toBeInTheDocument();
  });

  it("balance 接口失败 → 余额卡显错误，其他正常", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/billing/balance") throw new Error("503");
      if (path.startsWith("/user/usage-stats")) return { totalTokens: 1000, totalCostCents: 100, totalRequests: 10, dailyUsage: [{ date: "2026-04-29", tokens: 1 }], modelUsage: [] };
      if (path.startsWith("/api-keys")) return [{ id: "1", name: "K", prefix: "sk-...x", lastUsedAt: null, createdAt: "2026-04-01" }];
      if (path === "/billing/recharge-packs") return [];
      if (path.startsWith("/logs/recent")) return [];
      return [] as any;
    });
    render(<MemoryRouter><WorkspacePage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument());
    expect(screen.getByText("1,000")).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: 跑集成测试确认失败**

Run: `cd apps/web && pnpm vitest run features/workspace/__tests__/workspace-page.integration.test.tsx`
Expected: FAIL — 旧 workspace.tsx 没有这些元素

- [ ] **Step 3: 重写 workspace.tsx**

完全替换 `apps/web/src/features/dashboard/pages/workspace.tsx` 内容：

```tsx
import { useState } from "react";
import { Link } from "react-router-dom";
import { Plus } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useWorkspaceData } from "@/features/workspace/hooks/use-workspace-data";
import { UsageHeroCard, type UsageRange } from "@/features/workspace/components/usage-hero-card";
import { KpiStrip } from "@/features/workspace/components/kpi-strip";
import { ApiKeysPreview } from "@/features/workspace/components/api-keys-preview";
import { RechargePackCard } from "@/features/workspace/components/recharge-pack-card";
import { ModelDistribution } from "@/features/workspace/components/model-distribution";
import { RecentCalls } from "@/features/workspace/components/recent-calls";
import { OnboardingCard } from "@/features/workspace/components/onboarding-card";

export default function WorkspacePage() {
  const { user, loading: authLoading } = useAuth();
  const { balance, stats, keys, packs, recentCalls, loading, errors } = useWorkspaceData();
  const [range, setRange] = useState<UsageRange>("30d");

  if (authLoading || loading) {
    return (
      <div className="p-6 space-y-3">
        <div className="h-7 w-32 animate-pulse rounded bg-muted" />
        <div className="h-40 animate-pulse rounded-lg bg-muted" />
        <div className="grid grid-cols-4 gap-2.5">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-20 animate-pulse rounded-lg bg-muted" />)}
        </div>
      </div>
    );
  }

  const balanceCents = balance?.balanceCents ?? 0;
  const isOnboarding = balanceCents === 0 && keys.length === 0 && !errors.balance && !errors.keys;

  return (
    <div className="p-6">
      <header className="mb-6 flex items-start justify-between">
        <div>
          <h1 className="text-[22px] font-semibold text-foreground">控制台</h1>
          <p className="mt-1 text-sm text-muted-foreground">欢迎回来，{user?.nickname ?? "用户"}</p>
        </div>
        <Link
          to="/api-keys?action=create"
          className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          <Plus className="h-4 w-4" /> 新建 API Key
        </Link>
      </header>

      {isOnboarding ? (
        <OnboardingCard hasKey={keys.length > 0} balanceCents={balanceCents} />
      ) : (
        <div className="space-y-3">
          <UsageHeroCard
            totalTokens={stats?.totalTokens ?? 0}
            dailyUsage={stats?.dailyUsage ?? []}
            compareLastMonthPct={null}
            range={range}
            onRangeChange={setRange}
          />

          <KpiStrip
            balance={balance}
            balanceError={errors.balance}
            onRetry={() => window.location.reload()}
            monthSpendCents={stats?.totalCostCents ?? 0}
            monthRequests={stats?.totalRequests ?? 0}
            weekRequestsDeltaPct={0}
            activeKeys={keys.length}
            totalKeys={keys.length}
          />

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <ApiKeysPreview keys={keys} />
            </div>
            <RechargePackCard packs={packs} />
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <ModelDistribution modelUsage={stats?.modelUsage ?? []} />
            <RecentCalls calls={recentCalls} unavailable={errors.recentCalls} />
          </div>
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 4: 跑集成测试通过**

Run: `cd apps/web && pnpm vitest run features/workspace`
Expected: 全过

- [ ] **Step 5: 启动 dev 端到端验证（按 CLAUDE.md 端到端检查点 ⛔）**

Run: `cd apps/web && pnpm dev`
依次验证：
- [ ] 老用户登录 → 看到 hero + KPI + API Keys 列表 + 充值卡 + 模型分布 + 最近调用
- [ ] 配色为米色背景 + 海军蓝主色 + 金色 accent，与 admin 一致
- [ ] 顶栏右上有金色余额徽章，点击跳 `/credits`
- [ ] 点击套餐 ¥50 → 跳 `/credits?amount=50`
- [ ] 点击"+ 新建 API Key" → 跳 `/api-keys?action=create`
- [ ] 点击"查看全部 →" → 跳 `/api-keys`

- [ ] **Step 6: 写 Playwright E2E**

```ts
// e2e/workspace-redesign.spec.ts
import { test, expect } from "@playwright/test";

test.describe("/workspace 重设计", () => {
  test.beforeEach(async ({ page }) => {
    // TODO: 登录态准备 — 复用现有 e2e 登录 fixture
    await page.goto("/workspace");
  });

  test("老用户 → 看到 hero 和 KPI", async ({ page }) => {
    await expect(page.getByText("控制台")).toBeVisible();
    await expect(page.getByText("本月 Token 消耗")).toBeVisible();
    await expect(page.locator("[data-testid=kpi-balance]")).toBeVisible();
  });

  test("点击 ¥50 套餐跳转 /credits?amount=50", async ({ page }) => {
    await page.getByRole("link", { name: /¥50/ }).click();
    await expect(page).toHaveURL(/\/credits\?amount=50/);
  });

  test("配色 token 解析正确", async ({ page }) => {
    const bg = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--background").trim());
    expect(bg).toBe("#F5F2EC");
    const primary = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--primary").trim());
    expect(primary).toBe("#0E2A47");
  });
});
```

- [ ] **Step 7: 跑 E2E**

Run: `cd /Users/shineli/ruidong/codesphere-admin-saas && pnpm playwright test e2e/workspace-redesign.spec.ts`
Expected: 全过（如登录 fixture 缺失，先跳过这个 step，留为下个迭代补）

- [ ] **Step 8: typecheck + lint**

Run: `cd apps/web && pnpm typecheck && pnpm lint`
Expected: 0 errors

- [ ] **Step 9: 全套测试**

Run: `cd /Users/shineli/ruidong/codesphere-admin-saas && pnpm test`
Expected: 全过

- [ ] **Step 10: 提交**

```bash
git add apps/web/src/features/dashboard/pages/workspace.tsx \
        apps/web/src/features/workspace/__tests__ \
        e2e/workspace-redesign.spec.ts
git commit -m "feat(workspace): rewrite /workspace with new layout, integration tests, e2e"
```

- [ ] **Step 11: 更新 CHANGELOG + PROGRESS（按 admin CLAUDE.md 工作流）**

```bash
# 在 CHANGELOG.md 顶部添加：
# ## [Unreleased]
# ### Added
# - `/workspace` 重设计：hero 用量图、KPI strip、充值套餐卡、新用户 3 步引导
# - 米色/海军蓝/金色 design tokens 对齐 admin 端
# - 顶栏金色余额徽章
# - 后端 `/billing/recharge-packs` endpoint，`/billing/balance` 双钱包字段

git add CHANGELOG.md
git commit -m "docs: changelog for /workspace redesign"
```

---

## 完成验证清单（实施完毕后核对）

- [ ] 所有 9 个 task 全部 commit 完成
- [ ] `cd apps/web && pnpm test` 全过
- [ ] `cd apps/api && pnpm test` 全过
- [ ] `pnpm playwright test` 全过（除非登录 fixture 待补）
- [ ] `pnpm typecheck && pnpm lint` 0 errors
- [ ] 端到端：在 dev server 真实点过老用户旅程 + 新用户旅程 + 余额低旅程
- [ ] CHANGELOG / PROGRESS / TASKS 更新
- [ ] 部署到 saas-test 后访问 https://user-test.codesphere.run/workspace 验证

---

## 已知 Follow-ups（实施期间发现）

- **共享余额数据源**：`/billing/balance` 当前在两处 fetch（`PlatformLayout` 顶栏 BalanceBadge + `useWorkspaceData` hook），导致进入 `/workspace` 时同一接口被调两次。一旦充值成功，徽章/KPI 卡的余额刷新策略也需要协调。建议在 Task 9 收尾或独立 follow-up task 时把余额抬升到 Context provider，由 `PlatformLayout` 注入，`useWorkspaceData` 消费。
- **Sentry 上报**：useWorkspaceData 当前只在 dev 环境 `console.warn` rejected reason；prod 端的 Sentry 上报留作后续。
- **Refresh / 刷新策略**：useWorkspaceData 仅 mount 一次，无 `refetch()`、无可见性触发刷新、无过期标识。Task 7 加错误重试 UI 时再决定是否暴露 `refetch(scope)`。
- **warm-brown 文字色 token 化**：BalanceBadge 仍 inline `text-[#8A5726]`、`text-[#8C3F3A]`。等 web globals.css 把 admin 的 `--gold-text` / `--warning-text` 同步过来后清理。
- **/docs 与 /help 路由**：PlatformLayout 顶栏暂时去掉了占位链接，等真有这些路由时再加回。
- **KpiStrip 非余额卡的错误态**：本月花费 / 请求数 / 活跃 Key 三卡在 stats/keys 接口失败时，会把 `null/0` 当真实值渲染（"¥0.00"、"0 共 0 个"），与"未知"语义混淆。Task 9 集成时给 KpiStrip 加 `statsError` / `keysError` props，对应卡片显示"—"+"加载失败"提示。
- **DeltaIndicator 抽组件**：`UsageHeroCard` 与 `KpiStrip` 都有"环比 ↑/↓/→ + 三色"模式。如 Task 7 子卡再用一次（出现第 3 处），立即抽 `DeltaIndicator` 组件（接 `pct` + 可选 `suffix`/`size`）。两处时维持现状。

## 自查（spec 覆盖核对）

- ✅ 配色迁移 → Task 1
- ✅ 顶栏余额徽章 → Task 2
- ✅ 数据 hook（5 接口 allSettled）→ Task 3
- ✅ Hero 用量图 + 时间粒度切换 → Task 4
- ✅ KPI Strip 4 卡 + 双钱包 + 可用天数 → Task 5
- ✅ 后端 recharge-packs + balance 双钱包 → Task 6
- ✅ 充值套餐卡（¥10/¥50/¥200/自定义 + 推荐标签）→ Task 7
- ✅ API Keys 预览（前 3 + 空态新建）→ Task 7
- ✅ 模型分布饼图 + Top 3 → Task 7
- ✅ 最近调用（含"暂未开放"降级）→ Task 7
- ✅ 新用户 3 步引导 + localStorage 状态 → Task 8
- ✅ workspace.tsx 重写 + 加载/错误/空态 → Task 9
- ✅ 集成测试 + E2E + typecheck + lint → Task 9
- ⚠️ 微信群悬浮 → 未排入（首版可省，二期加 `WechatFloating` 即可）
- ⚠️ 视觉回归 baseline → 未单独排（依赖现有 playwright 截图基础设施）

微信群悬浮和视觉回归留作二期。如果你认为首版必须有，告诉我我加一个 Task 10。
