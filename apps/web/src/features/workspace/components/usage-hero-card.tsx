import { BarChart, Bar, ResponsiveContainer, XAxis, Tooltip, Cell } from "recharts";
import { cn } from "@/lib/utils";
import type { UsageRange } from "../types";

export type { UsageRange } from "../types";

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
  { value: "90d", label: "90天" },
];

export function UsageHeroCard({
  totalTokens,
  dailyUsage,
  compareLastMonthPct,
  range,
  onRangeChange,
}: UsageHeroCardProps) {
  const isEmpty = dailyUsage.length === 0;
  const rangeLabel = RANGES.find((r) => r.value === range)?.label ?? "30天";

  // 数据点 < 2 时柱图视觉崩坏（一根超宽柱）。补足占位空 bar 让最近一根右贴齐。
  const targetMin = 7;
  const chartData =
    dailyUsage.length === 0
      ? dailyUsage
      : dailyUsage.length < targetMin
        ? [
            ...Array.from({ length: targetMin - dailyUsage.length }, (_, i) => ({
              date: `__pad-${i}`,
              tokens: 0,
            })),
            ...dailyUsage,
          ]
        : dailyUsage;
  const lastIdx = chartData.length - 1;

  return (
    <section className="rounded-lg border border-border bg-card p-5 shadow-[0_1px_2px_rgba(14,42,71,0.04)]">
      <div className="mb-4 flex items-end justify-between">
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
            Token 消耗
          </p>
          <p className="mt-1 text-[26px] font-semibold text-foreground">
            {totalTokens.toLocaleString()}
          </p>
          {compareLastMonthPct !== null && (
            <p
              className={cn(
                "mt-0.5 text-xs",
                compareLastMonthPct > 0
                  ? "text-chart-3"
                  : compareLastMonthPct < 0
                    ? "text-destructive"
                    : "text-muted-foreground",
              )}
            >
              {compareLastMonthPct > 0 ? "↑" : compareLastMonthPct < 0 ? "↓" : "→"}{" "}
              {Math.abs(compareLastMonthPct)}% vs 上月
            </p>
          )}
        </div>
        <div className="flex gap-1 text-xs">
          {RANGES.map((r) => (
            <button
              key={r.value}
              type="button"
              onClick={() => onRangeChange(r.value)}
              className={cn(
                "rounded-md px-3 py-1 transition-colors",
                range === r.value
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {isEmpty ? (
        <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
          暂无 {rangeLabel} 用量数据
        </div>
      ) : (
        <div className="h-24">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData}>
              <XAxis dataKey="date" hide />
              <Tooltip
                contentStyle={{
                  background: "var(--card)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  fontSize: 12,
                }}
                formatter={(v: number) => [v.toLocaleString(), "Token"]}
              />
              <Bar dataKey="tokens" radius={[3, 3, 0, 0]}>
                {chartData.map((d, i) => (
                  <Cell
                    key={d.date}
                    fill={
                      d.date.startsWith("__pad-")
                        ? "var(--muted)"
                        : i === lastIdx
                          ? "var(--accent)"
                          : "var(--primary)"
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
