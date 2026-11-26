import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import { formatCurrencyCents } from "@/lib/format";
import type { BalanceData } from "../types";
import { LOW_BALANCE_THRESHOLD_CENTS } from "../constants";

interface KpiStripProps {
  balance: BalanceData | null;
  periodSpendCents: number;
  periodRequests: number;
  weekRequestsDeltaPct: number;
  activeKeys: number;
  totalKeys: number;
  balanceError?: boolean;
  statsError?: boolean;
  keysError?: boolean;
  onRetry?: () => void;
}

export function KpiStrip({
  balance,
  periodSpendCents,
  periodRequests,
  weekRequestsDeltaPct,
  activeKeys,
  totalKeys,
  balanceError,
  statsError,
  keysError,
  onRetry,
}: KpiStripProps) {
  const enterpriseCreditActive = balance?.billingAccountType === "enterprise" && (balance.creditLimitCents ?? 0) > 0;
  const balanceState = !balance
    ? "loading"
    : balance.balanceCents === 0
      ? "empty"
      : balance.balanceCents < LOW_BALANCE_THRESHOLD_CENTS
        ? "low"
        : "normal";

  const deltaClass =
    weekRequestsDeltaPct > 0
      ? "text-chart-3"
      : weekRequestsDeltaPct < 0
        ? "text-destructive"
        : "text-muted-foreground";
  const deltaArrow =
    weekRequestsDeltaPct > 0 ? "↑" : weekRequestsDeltaPct < 0 ? "↓" : "→";

  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
      {/* 额度卡（深色 primary 变体；low/empty 时换 destructive 暖色） */}
      <div
        data-testid="kpi-balance"
        data-state={balanceState}
        className={cn(
          "rounded-lg p-3.5 text-primary-foreground",
          balanceState === "low" || balanceState === "empty"
            ? "bg-destructive"
            : "bg-primary",
        )}
      >
        <p className="text-[10px] uppercase tracking-wider text-accent">额度</p>
        {balanceError ? (
          <button onClick={onRetry} className="mt-1.5 text-sm underline">
            重试
          </button>
        ) : balance ? (
          <>
            <p className="mt-1 text-xl font-semibold">{formatCurrencyCents(balance.balanceCents)}</p>
            {/* 双钱包字段未返时兼容：rechargedCents 缺失时把全部额度视为购买额度，gifted=0 */}
            <p className="mt-0.5 text-[10px] text-primary-foreground/60">
              {enterpriseCreditActive
                ? `钱包 ${formatCurrencyCents(balance.accountBalanceCents ?? 0)} · 剩余信用 ${formatCurrencyCents(balance.creditRemainingCents ?? 0)}`
                : `购买 ${formatCurrencyCents(balance.rechargedCents ?? balance.balanceCents)} + 赠送 ${formatCurrencyCents(balance.giftedCents ?? 0)}`}
            </p>
          </>
        ) : (
          <p className="mt-1 text-xl font-semibold">—</p>
        )}
      </div>

      {/* 区间花费 */}
      <div className="rounded-lg border border-border bg-card p-3.5">
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">区间花费</p>
        {statsError ? (
          <>
            <p className="mt-1 text-xl font-semibold text-foreground">—</p>
            <p className="mt-0.5 text-[10px] text-destructive">加载失败</p>
          </>
        ) : (
          <>
            <p className="mt-1 text-xl font-semibold text-foreground">{formatCurrencyCents(periodSpendCents)}</p>
            <p className="mt-0.5 text-[10px] text-muted-foreground">
              按 token 实时扣费
            </p>
          </>
        )}
      </div>

      {/* 请求数 */}
      <div className="rounded-lg border border-border bg-card p-3.5">
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">请求数</p>
        {statsError ? (
          <>
            <p className="mt-1 text-xl font-semibold text-foreground">—</p>
            <p className="mt-0.5 text-[10px] text-destructive">加载失败</p>
          </>
        ) : (
          <>
            <p className="mt-1 text-xl font-semibold text-foreground">
              {periodRequests.toLocaleString()}
            </p>
            <p className={cn("mt-0.5 text-[10px]", deltaClass)}>
              {deltaArrow} {Math.abs(weekRequestsDeltaPct).toFixed(1)}% 周环比
            </p>
          </>
        )}
      </div>

      {/* 活跃 Key */}
      <Link
        to="/api-keys"
        className="rounded-lg border border-border bg-card p-3.5 transition-colors hover:border-primary/30"
      >
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">活跃 Key</p>
        {keysError ? (
          <>
            <p className="mt-1 text-xl font-semibold text-foreground">—</p>
            <p className="mt-0.5 text-[10px] text-destructive">加载失败</p>
          </>
        ) : (
          <>
            <p className="mt-1 text-xl font-semibold text-foreground">{activeKeys}</p>
            <p className="mt-0.5 text-[10px] text-muted-foreground">共 {totalKeys} 个</p>
          </>
        )}
      </Link>
    </div>
  );
}
