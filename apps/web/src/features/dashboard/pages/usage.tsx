import { useEffect, useState } from "react";
import { Activity, Zap, DollarSign } from "lucide-react";
import {
  AreaChart,
  Area,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { Progress } from "@/components/ui/progress";
import { Select } from "@/components/ui/select";
import type { UsageStats } from "@/features/workspace/types";
import {
  aggregateApiUsageStats,
  fetchApiUsageItemsForDays,
} from "@/features/workspace/api-usage";
import { formatCurrencyDetail } from "@/lib/format";

const PIE_COLORS = ["#171717", "#404040", "#737373", "#a3a3a3", "#d4d4d4"];

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toString();
}

export default function UsagePage() {
  const [days, setDays] = useState(7);
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const items = await fetchApiUsageItemsForDays(days, { maxPages: 20 });
        if (!cancelled) setStats(aggregateApiUsageStats(items));
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [days]);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center p-6">
        <p className="text-muted-foreground">加载中...</p>
      </div>
    );
  }

  const maxRequests = Math.max(stats?.totalRequests ?? 0, 1);
  const maxTokens = Math.max(stats?.totalTokens ?? 0, 1);
  const totalCostUsd = stats?.totalCostUsd ?? ((stats?.totalCostCents ?? 0) / 100);

  const dailyData = (stats?.dailyUsage ?? []).map((d) => ({
    date: new Date(d.date).toLocaleDateString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
    }),
    tokens: d.tokens,
  }));

  const totalModelTokens = (stats?.modelUsage ?? []).reduce(
    (sum, m) => sum + m.tokens,
    0,
  );

  const pieData = (stats?.modelUsage ?? []).map((m) => ({
    name: m.model,
    value: m.tokens,
    percent: totalModelTokens > 0 ? (m.tokens / totalModelTokens) * 100 : 0,
  }));

  return (
    <div className="p-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold">用量统计</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            查看 API 调用、Token 消耗和模型使用分布
          </p>
        </div>
        <Select
          value={String(days)}
          onChange={(e) => setDays(Number(e.target.value))}
          className="w-32"
        >
          <option value="7">最近 7 天</option>
          <option value="30">最近 30 天</option>
          <option value="90">最近 90 天</option>
        </Select>
      </div>

      {/* Stat cards */}
      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {/* API calls */}
        <div className="rounded-xl border border-border p-4">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">API 调用</span>
          </div>
          <div className="mt-2 text-2xl font-bold">
            {formatNumber(stats?.totalRequests ?? 0)}
          </div>
          <Progress value={stats?.totalRequests ?? 0} max={maxRequests} className="mt-3" />
        </div>

        {/* Token usage */}
        <div className="rounded-xl border border-border p-4">
          <div className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">Token 用量</span>
          </div>
          <div className="mt-2 text-2xl font-bold">
            {formatNumber(stats?.totalTokens ?? 0)}
          </div>
          <Progress value={stats?.totalTokens ?? 0} max={maxTokens} className="mt-3" />
        </div>

        {/* Cost */}
        <div className="rounded-xl border border-border p-4">
          <div className="flex items-center gap-2">
            <DollarSign className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">总花费</span>
          </div>
          <div className="mt-2 text-2xl font-bold">
            {formatCurrencyDetail(totalCostUsd)}
          </div>
          <Progress
            value={totalCostUsd}
            max={Math.max(totalCostUsd, 0.01)}
            className="mt-3"
          />
        </div>
      </div>

      {/* Charts */}
      <div className="mt-8 grid gap-8 lg:grid-cols-2">
        {/* Token trend - AreaChart */}
        <div className="rounded-xl border border-border p-4">
          <h3 className="text-sm font-semibold">Token 用量趋势</h3>
          {dailyData.length > 0 ? (
            <div className="mt-4 h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={dailyData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                  <XAxis dataKey="date" tick={{ fontSize: 12 }} />
                  <YAxis tick={{ fontSize: 12 }} />
                  <Tooltip />
                  <Area
                    type="monotone"
                    dataKey="tokens"
                    stroke="#171717"
                    fill="#f5f5f5"
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground">暂无用量数据</p>
          )}
        </div>

        {/* Model distribution - PieChart */}
        <div className="rounded-xl border border-border p-4">
          <h3 className="text-sm font-semibold">模型使用分布</h3>
          {pieData.length > 0 ? (
            <div className="mt-4 h-64">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={pieData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    outerRadius={80}
                    innerRadius={40}
                    paddingAngle={2}
                  >
                    {pieData.map((_, i) => (
                      <Cell
                        key={i}
                        fill={PIE_COLORS[i % PIE_COLORS.length]}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(value: number) => formatNumber(value)}
                  />
                </PieChart>
              </ResponsiveContainer>
              {/* Legend */}
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                {pieData.map((entry, i) => (
                  <div key={entry.name} className="flex items-center gap-1.5 text-xs text-foreground/80">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: PIE_COLORS[i % PIE_COLORS.length] }}
                    />
                    {entry.name} ({entry.percent.toFixed(1)}%)
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground">暂无模型数据</p>
          )}
        </div>
      </div>
    </div>
  );
}
