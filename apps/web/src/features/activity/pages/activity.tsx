import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  BarChart3,
  CalendarDays,
  Coins,
  Cpu,
  Gauge,
  Hash,
  KeyRound,
  RefreshCw,
  RotateCcw,
  Search,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { MetricTile, SectionPanel } from "@/components/layout/page-shell";
import { isDomesticDeployment } from "@/features/auth/auth-config";
import { useOptionalTenantContext } from "@/features/tenant/tenant-context";
import { isMainAccountWorkspace } from "@/features/tenant/tenant-utils";
import { TokenPlanPromoModal } from "@/features/activity/components/tokenplan-promo-modal";
import { currencySymbol, formatCurrencyCents, formatCurrencyUsageCost } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ApiKey, CreditsSummary } from "@ruidong/shared";
import {
  fetchApiUsageItems,
  fetchApiUsageSummaryRows,
  getApiUsageTotalTokens,
  type ApiUsageItem,
  type ApiUsageSummaryItem,
} from "@/features/workspace/api-usage";

type RangePreset = "7d" | "30d" | "90d" | "custom";
type TrendMetric = "tokens" | "calls" | "cost";

interface SeriesPoint {
  date: string;
  label: string;
  tokens: number;
  calls: number;
  cost: number;
}

interface RankedItem {
  id: string;
  label: string;
  meta?: string;
  tokens: number;
  calls: number;
  cost: number;
}

interface TokenMixItem {
  name: string;
  value: number;
  color: string;
}

interface ModelTrendSeries {
  key: string;
  label: string;
  color: string;
}

interface ModelTrendPoint {
  date: string;
  label: string;
  totalTokens: number;
  totalCalls: number;
  totalCost: number;
  [key: string]: string | number;
}

interface ModelDailyMetrics {
  tokens: number;
  calls: number;
  cost: number;
}

interface ModelTrendMetricData {
  data: ModelTrendPoint[];
  series: ModelTrendSeries[];
  totalKey: "totalTokens" | "totalCalls" | "totalCost";
}

const TREND_OPTIONS: Array<{ value: TrendMetric; labelKey: string }> = [
  { value: "tokens", labelKey: "usage.trendMetrics.tokens" },
  { value: "calls", labelKey: "usage.trendMetrics.calls" },
  { value: "cost", labelKey: "usage.trendMetrics.cost" },
];
const TREND_METRICS: TrendMetric[] = ["tokens", "calls", "cost"];
const TOTAL_TREND_KEYS: Record<TrendMetric, ModelTrendMetricData["totalKey"]> = {
  tokens: "totalTokens",
  calls: "totalCalls",
  cost: "totalCost",
};

const CHART_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "#6366F1",
  "#14B8A6",
  "#F97316",
];

function dateInputValue(date: Date): string {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60_000).toISOString().slice(0, 10);
}

function presetRange(days: number): { startDate: string; endDate: string } {
  const end = new Date();
  const start = new Date(end);
  start.setDate(end.getDate() - days + 1);
  return {
    startDate: dateInputValue(start),
    endDate: dateInputValue(end),
  };
}

function addDays(isoDate: string, days: number): string {
  const next = new Date(`${isoDate}T00:00:00`);
  next.setDate(next.getDate() + days);
  return dateInputValue(next);
}

function enumerateDays(startDate: string, endDate: string): SeriesPoint[] {
  const points: SeriesPoint[] = [];
  let cursor = startDate;
  let guard = 0;

  while (cursor <= endDate && guard < 370) {
    points.push({
      date: cursor,
      label: cursor.slice(5),
      tokens: 0,
      calls: 0,
      cost: 0,
    });
    cursor = addDays(cursor, 1);
    guard += 1;
  }

  return points;
}

function itemHour(item: ApiUsageItem): number {
  return new Date(item.createdAt).getHours();
}

function itemCostUsd(item: ApiUsageItem): number {
  const raw = item.costUsd ?? ((item.costCents ?? 0) / 100);
  return Number.isFinite(raw) ? Math.abs(Number(raw)) : 0;
}

function safeSummaryNumber(value: number | null | undefined): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.max(0, amount) : 0;
}

function getSummaryCacheReadInputTokens(item: ApiUsageSummaryItem): number {
  const inputTokens = safeSummaryNumber(item.promptTokens);
  return Math.min(safeSummaryNumber(item.cachedInputTokens), inputTokens);
}

function getSummaryCacheWriteInputTokens(item: ApiUsageSummaryItem): number {
  const inputTokens = safeSummaryNumber(item.promptTokens);
  const cacheReadInputTokens = getSummaryCacheReadInputTokens(item);
  return Math.min(
    safeSummaryNumber(item.cacheWriteInputTokens),
    Math.max(0, inputTokens - cacheReadInputTokens),
  );
}

function getSummaryRegularInputTokens(item: ApiUsageSummaryItem): number {
  const inputTokens = safeSummaryNumber(item.promptTokens);
  return Math.max(
    0,
    inputTokens - getSummaryCacheReadInputTokens(item) - getSummaryCacheWriteInputTokens(item),
  );
}

function compactNumber(value: number, digits = 1): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(digits)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(digits)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(digits)}K`;
  return Math.round(value).toLocaleString();
}

function formatMoney(value: number): string {
  return formatCurrencyUsageCost(value);
}

function formatTrendValue(metric: TrendMetric, value: number, callsUnit: string): string {
  if (metric === "cost") return formatMoney(value);
  if (metric === "calls") return `${Math.round(value).toLocaleString()} ${callsUnit}`;
  return `${compactNumber(value)} tokens`;
}

function formatTrendAxisValue(metric: TrendMetric, value: number): string {
  if (metric === "cost") return `${currencySymbol()}${compactNumber(value, 1)}`;
  return compactNumber(value, 1);
}

function topPercent(value: number, total: number): string {
  if (total <= 0) return "0%";
  return `${((value / total) * 100).toFixed(1)}%`;
}

function metricValue(point: SeriesPoint, metric: TrendMetric): number {
  return point[metric];
}

export default function ActivityPage() {
  const { t } = useTranslation();
  const isDomestic = isDomesticDeployment();
  function usageText(key: string, options?: Record<string, unknown>) {
    if (!isDomestic) return t(`usage.${key}`, options);
    return t(`usage.domestic.${key}`, {
      ...options,
      defaultValue: t(`usage.${key}`, options),
    });
  }
  const tenantContext = useOptionalTenantContext();
  const currentTenant = tenantContext?.currentTenant ?? null;
  const initialRange = useMemo(() => presetRange(7), []);
  const [range, setRange] = useState<RangePreset>("7d");
  const [startDate, setStartDate] = useState(initialRange.startDate);
  const [endDate, setEndDate] = useState(initialRange.endDate);
  const [trendMetric, setTrendMetric] = useState<TrendMetric>("tokens");

  const [usageSummaryRows, setUsageSummaryRows] = useState<ApiUsageSummaryItem[]>([]);
  const [usageSampleItems, setUsageSampleItems] = useState<ApiUsageItem[]>([]);
  const [analyticsLoading, setAnalyticsLoading] = useState(true);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);

  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  const [keyFilter, setKeyFilter] = useState("");
  const [modelFilter, setModelFilter] = useState("");
  const [refreshToken, setRefreshToken] = useState(0);
  const [balanceCents, setBalanceCents] = useState<number | null>(null);
  const [workspaceBudgetLimited, setWorkspaceBudgetLimited] = useState(false);
  const [balanceLoading, setBalanceLoading] = useState(true);
  const isMainWorkspace = !tenantContext || isMainAccountWorkspace(currentTenant, tenantContext.tenants);
  const hasRechargeRole =
    !tenantContext ||
    currentTenant?.role === "owner";
  const canRecharge =
    isMainWorkspace && hasRechargeRole;

  useEffect(() => {
    api
      .get<ApiKey[]>("/apikeys?includeSpend=false")
      .then((result) => setApiKeys(result ?? []))
      .catch(() => setApiKeys([]));
  }, []);

  useEffect(() => {
    let active = true;
    setBalanceLoading(true);

    api
      .get<CreditsSummary>("/billing/credits-summary")
      .then((summary) => {
        if (!active) return;
        setBalanceCents(summary.balanceCents ?? 0);
        const allowanceCents = summary.allowanceCents;
        setWorkspaceBudgetLimited(
          allowanceCents != null && Number.isFinite(allowanceCents) && allowanceCents > 0,
        );
      })
      .catch(() => {
        if (!active) return;
        setBalanceCents(null);
        setWorkspaceBudgetLimited(false);
      })
      .finally(() => {
        if (active) setBalanceLoading(false);
      });

    return () => {
      active = false;
    };
  }, [refreshToken, currentTenant?.id]);

  useEffect(() => {
    let active = true;
    setAnalyticsLoading(true);
    setAnalyticsError(null);

    Promise.all([
      fetchApiUsageSummaryRows({
        startDate,
        endDate,
        apiKeyId: keyFilter || undefined,
        model: modelFilter.trim() || undefined,
        maxPages: 50,
        pageSize: 100,
      }),
      fetchApiUsageItems({
        startDate,
        endDate,
        apiKeyId: keyFilter || undefined,
        model: modelFilter.trim() || undefined,
        maxPages: 1,
        pageSize: 100,
      }).catch(() => [] as ApiUsageItem[]),
    ])
      .then(([rows, sampleItems]) => {
        if (!active) return;
        setUsageSummaryRows(rows);
        setUsageSampleItems(sampleItems);
        setAnalyticsLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setUsageSummaryRows([]);
        setUsageSampleItems([]);
        setAnalyticsError(err instanceof Error ? err.message : t("usage.errors.loadFailed"));
        setAnalyticsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [startDate, endDate, keyFilter, modelFilter, refreshToken, t]);

  const keyMeta = useMemo(() => {
    const map = new Map<string, ApiKey>();
    apiKeys.forEach((key) => map.set(key.id, key));
    return map;
  }, [apiKeys]);

  const analytics = useMemo(() => {
    const dailyMap = new Map(enumerateDays(startDate, endDate).map((point) => [point.date, point]));
    const modelDailyMap = new Map<string, Map<string, ModelDailyMetrics>>();
    const modelMap = new Map<string, RankedItem>();
    const keyMap = new Map<string, RankedItem>();
    const hourly = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: `${String(hour).padStart(2, "0")}:00`,
      tokens: 0,
      calls: 0,
      cost: 0,
    }));

    let totalTokens = 0;
    let totalCost = 0;
    let regularInputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let outputTokens = 0;

    for (const row of usageSummaryRows) {
      const tokens = safeSummaryNumber(row.totalTokens);
      const calls = safeSummaryNumber(row.calls);
      const cost = safeSummaryNumber(row.costUsd);
      const date = row.date;
      const model = row.model || t("usage.unknown.model");
      const apiKeyId = row.apiKeyId || "unknown";
      const key = keyMeta.get(apiKeyId);

      totalTokens += tokens;
      totalCost += cost;
      regularInputTokens += getSummaryRegularInputTokens(row);
      cacheReadTokens += getSummaryCacheReadInputTokens(row);
      cacheWriteTokens += getSummaryCacheWriteInputTokens(row);
      outputTokens += safeSummaryNumber(row.completionTokens);

      const daily = dailyMap.get(date) ?? {
        date,
        label: date.slice(5),
        tokens: 0,
        calls: 0,
        cost: 0,
      };
      daily.tokens += tokens;
      daily.calls += calls;
      daily.cost += cost;
      dailyMap.set(date, daily);

      const dailyModels = modelDailyMap.get(date) ?? new Map<string, ModelDailyMetrics>();
      const dailyModel = dailyModels.get(model) ?? { tokens: 0, calls: 0, cost: 0 };
      dailyModel.tokens += tokens;
      dailyModel.calls += calls;
      dailyModel.cost += cost;
      dailyModels.set(model, dailyModel);
      modelDailyMap.set(date, dailyModels);

      const modelPoint = modelMap.get(model) ?? {
        id: model,
        label: model,
        tokens: 0,
        calls: 0,
        cost: 0,
      };
      modelPoint.tokens += tokens;
      modelPoint.calls += calls;
      modelPoint.cost += cost;
      modelMap.set(model, modelPoint);

      const keyPoint = keyMap.get(apiKeyId) ?? {
        id: apiKeyId,
        label: key?.name || row.apiKeyName || (apiKeyId === "unknown" ? t("usage.unknown.key") : apiKeyId.slice(0, 8)),
        meta: key?.prefix || row.apiKeyPrefix,
        tokens: 0,
        calls: 0,
        cost: 0,
      };
      keyPoint.tokens += tokens;
      keyPoint.calls += calls;
      keyPoint.cost += cost;
      keyMap.set(apiKeyId, keyPoint);
    }

    for (const item of usageSampleItems) {
      const hour = itemHour(item);
      if (!hourly[hour]) continue;
      hourly[hour].tokens += getApiUsageTotalTokens(item);
      hourly[hour].calls += 1;
      hourly[hour].cost += itemCostUsd(item);
    }

    const modelRank = Array.from(modelMap.values()).sort((a, b) => b.tokens - a.tokens);
    const keyRank = Array.from(keyMap.values()).sort((a, b) => b.tokens - a.tokens);
    const totalCalls = modelRank.reduce((sum, item) => sum + item.calls, 0);
    const dailyData = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    const modelTrend = TREND_METRICS.reduce(
      (acc, metric) => {
        const series: ModelTrendSeries[] = Array.from(modelMap.values())
          .sort((a, b) => b[metric] - a[metric])
          .slice(0, 6)
          .map((item, index) => ({
            key: `model_${metric}_${index}`,
            label: item.label,
            color: CHART_COLORS[(index + 1) % CHART_COLORS.length],
          }));
        const data: ModelTrendPoint[] = dailyData.map((point) => {
          const row: ModelTrendPoint = {
            date: point.date,
            label: point.label,
            totalTokens: point.tokens,
            totalCalls: point.calls,
            totalCost: point.cost,
          };
          const dailyModels = modelDailyMap.get(point.date);
          series.forEach((item) => {
            row[item.key] = dailyModels?.get(item.label)?.[metric] ?? 0;
          });
          return row;
        });
        acc[metric] = {
          data,
          series,
          totalKey: TOTAL_TREND_KEYS[metric],
        };
        return acc;
      },
      {} as Record<TrendMetric, ModelTrendMetricData>,
    );
    const tokenMix: TokenMixItem[] = [
      { name: t("usage.tokenMix.input"), value: regularInputTokens, color: "var(--chart-2)" },
      { name: t("usage.tokenMix.cacheRead"), value: cacheReadTokens, color: "var(--chart-1)" },
      { name: t("usage.tokenMix.cacheWrite"), value: cacheWriteTokens, color: "var(--chart-4)" },
      { name: t("usage.tokenMix.output"), value: outputTokens, color: "var(--chart-5)" },
    ].filter((item) => item.value > 0);

    return {
      dailyData,
      hourly,
      modelRank,
      keyRank,
      modelTrend,
      tokenMix,
      totals: {
        tokens: totalTokens,
        calls: totalCalls,
        cost: totalCost,
        activeKeys: keyMap.size,
        models: modelMap.size,
        avgTokens: totalCalls > 0 ? totalTokens / totalCalls : 0,
      },
    };
  }, [endDate, keyMeta, startDate, t, usageSampleItems, usageSummaryRows]);

  const callsUnit = t("usage.units.calls");
  const filterActive = range === "custom" || Boolean(keyFilter) || Boolean(modelFilter.trim());
  const currentModelTrend = analytics.modelTrend[trendMetric];
  const trendMax = Math.max(
    1,
    ...analytics.dailyData.map((point) => metricValue(point, trendMetric)),
  );

  function applyPreset(nextRange: Exclude<RangePreset, "custom">) {
    const days = Number(nextRange.replace("d", ""));
    const next = presetRange(days);
    setRange(nextRange);
    setStartDate(next.startDate);
    setEndDate(next.endDate);
  }

  function updateStartDate(value: string) {
    setRange("custom");
    setStartDate(value);
  }

  function updateEndDate(value: string) {
    setRange("custom");
    setEndDate(value);
  }

  function resetFilters() {
    const next = presetRange(7);
    setRange("7d");
    setStartDate(next.startDate);
    setEndDate(next.endDate);
    setKeyFilter("");
    setModelFilter("");
  }

  return (
    <>
      <TokenPlanPromoModal />
      <div className="api-main-header">
        <header className="api-main-head">
          <div className="api-main-title-wrap">
            <h1 className="api-main-title">{t("usage.title")}</h1>
          </div>
          <div className="api-main-actions api-usage-actions">
            {canRecharge ? (
              <Link to="/credits" className="api-usage-balance api-usage-balance-link" aria-live="polite">
                <Coins className="h-3.5 w-3.5" />
                <span className="api-usage-balance-label">{usageText("balance.label")}</span>
                <span className="api-usage-balance-value">
                  {balanceLoading
                    ? "—"
                    : balanceCents === null
                      ? `${currencySymbol()}--`
                      : formatCurrencyCents(balanceCents)}
                </span>
                {workspaceBudgetLimited ? (
                  <span className="api-usage-balance-budget-hint">
                    {usageText("balance.workspaceBudgetLimited")}
                  </span>
                ) : null}
                <span className="api-usage-balance-divider" aria-hidden="true" />
                <span className="api-usage-balance-action">{usageText("actions.recharge")}</span>
              </Link>
            ) : (
              <div className="api-usage-balance" aria-live="polite">
                <Coins className="h-3.5 w-3.5" />
                <span className="api-usage-balance-label">{usageText("balance.label")}</span>
                <span className="api-usage-balance-value">
                  {balanceLoading
                    ? "—"
                    : balanceCents === null
                      ? `${currencySymbol()}--`
                      : formatCurrencyCents(balanceCents)}
                </span>
                {workspaceBudgetLimited ? (
                  <span className="api-usage-balance-budget-hint">
                    {usageText("balance.workspaceBudgetLimited")}
                  </span>
                ) : null}
              </div>
            )}
            <button
              type="button"
              onClick={() => setRefreshToken((value) => value + 1)}
              disabled={analyticsLoading}
              className="api-btn"
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", analyticsLoading && "animate-spin")}
              />
              {t("common.refresh")}
            </button>
          </div>
        </header>
        <div className="api-tabs api-usage-filter-row">
          <div className="api-usage-range-tabs" role="tablist">
            {(["7d", "30d", "90d"] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => applyPreset(option)}
                className={`api-tab ${range === option ? "is-on" : ""}`}
                role="tab"
                aria-selected={range === option}
              >
                <CalendarDays size={13} strokeWidth={1.8} />
                {t(`usage.range.${option}`)}
                {range === option ? <span className="api-tab-underline" /> : null}
              </button>
            ))}
          </div>
          <div className="api-usage-filter-controls">
            <label className={`api-usage-control api-usage-date-control ${range === "custom" ? "is-active" : ""}`}>
              <CalendarDays size={14} strokeWidth={1.8} />
              <input
                type="date"
                value={startDate}
                max={endDate}
                onChange={(event) => updateStartDate(event.target.value)}
              />
            </label>
            <span className="api-usage-date-separator">{t("usage.filters.dateSeparator")}</span>
            <label className={`api-usage-control api-usage-date-control ${range === "custom" ? "is-active" : ""}`}>
              <input
                type="date"
                value={endDate}
                min={startDate}
                onChange={(event) => updateEndDate(event.target.value)}
              />
            </label>
            <label className={`api-usage-control api-usage-key-control ${keyFilter ? "is-active" : ""}`}>
              <select
                value={keyFilter}
                onChange={(event) => {
                  setKeyFilter(event.target.value);
                }}
              >
                <option value="">{t("usage.filters.allKeys")}</option>
                {apiKeys.map((key) => (
                  <option key={key.id} value={key.id}>
                    {key.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={`api-search-trigger api-usage-search ${modelFilter.trim() ? "is-active" : ""}`}>
              <Search size={14} strokeWidth={1.8} />
              <input
                value={modelFilter}
                onChange={(event) => {
                  setModelFilter(event.target.value);
                }}
                placeholder={t("usage.filters.modelPlaceholder")}
                style={{
                  minWidth: 0,
                  width: "100%",
                  border: 0,
                  outline: 0,
                  background: "transparent",
                  color: "inherit",
                  font: "inherit",
                }}
              />
            </label>
            <button
              type="button"
              className="api-usage-reset"
              onClick={resetFilters}
              disabled={!filterActive}
              aria-label={t("usage.filters.reset")}
              title={t("usage.filters.reset")}
            >
              <RotateCcw size={14} strokeWidth={1.8} />
            </button>
          </div>
        </div>
      </div>

      <section className="api-list api-usage-list">
        <div className="api-list-inner api-usage-list-inner">
          {analyticsError ? (
            <div className="rounded-lg border border-chart-5/30 bg-chart-5/10 px-4 py-3 text-sm text-[#7A2E20]">
              {analyticsError}
            </div>
          ) : null}

          <section className="grid grid-cols-2 gap-2.5 xl:grid-cols-6">
            <MetricTile
              label={t("usage.kpis.tokens")}
              value={analyticsLoading ? "—" : compactNumber(analytics.totals.tokens, 1)}
              hint={t("usage.kpis.tokensHint", { count: analytics.totals.calls.toLocaleString() })}
              icon={<Activity className="h-4 w-4" />}
              tone="accent"
            />
            <MetricTile
              label={t("usage.kpis.cost")}
              value={analyticsLoading ? "—" : formatMoney(analytics.totals.cost)}
              icon={<Coins className="h-4 w-4" />}
            />
            <MetricTile
              label={t("usage.kpis.calls")}
              value={analyticsLoading ? "—" : analytics.totals.calls.toLocaleString()}
              hint={t("usage.kpis.callsHint")}
              icon={<Hash className="h-4 w-4" />}
            />
            <MetricTile
              label={t("usage.kpis.avgTokens")}
              value={analyticsLoading ? "—" : compactNumber(analytics.totals.avgTokens, 1)}
              hint={t("usage.kpis.avgTokensHint")}
              icon={<Gauge className="h-4 w-4" />}
            />
            <MetricTile
              label={t("usage.kpis.activeKeys")}
              value={analyticsLoading ? "—" : analytics.totals.activeKeys.toLocaleString()}
              hint={t("usage.kpis.activeKeysHint", { count: apiKeys.filter((key) => key.isActive).length.toLocaleString() })}
              icon={<KeyRound className="h-4 w-4" />}
            />
            <MetricTile
              label={t("usage.kpis.models")}
              value={analyticsLoading ? "—" : analytics.totals.models.toLocaleString()}
              hint={t("usage.kpis.modelsHint")}
              icon={<Cpu className="h-4 w-4" />}
            />
          </section>

          <section className="grid gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(320px,0.85fr)]">
        <SectionPanel
          title={t("usage.sections.trend.title")}
          description={t("usage.sections.trend.description", { startDate, endDate })}
          actions={
            <div className="inline-flex rounded-md bg-[#EEF0F3] p-1">
              {TREND_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setTrendMetric(option.value)}
                  className={cn(
                    "inline-flex h-7 items-center gap-1 rounded px-2.5 text-xs font-medium transition-colors",
                    trendMetric === option.value
                      ? "bg-white text-[#0E2A47] shadow-sm"
                      : "text-[#6B7280] hover:text-[#0E2A47]",
                  )}
                >
                  <BarChart3 className="h-3.5 w-3.5" />
                  {t(option.labelKey)}
                </button>
              ))}
            </div>
          }
        >
          <div className="h-[280px]">
            {analytics.dailyData.every((point) => metricValue(point, trendMetric) === 0) ? (
              <p className="flex h-full items-center justify-center text-sm text-muted-foreground">
                {t("usage.empty.trend")}
              </p>
            ) : (
              <div className="flex h-full flex-col gap-2">
                <div className="min-h-0 flex-1">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={currentModelTrend.data}>
                      <CartesianGrid stroke="rgba(14,42,71,0.08)" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                      <YAxis
                        width={52}
                        tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                        tickFormatter={(value: number) => formatTrendAxisValue(trendMetric, value)}
                        domain={[0, trendMax]}
                      />
                      <Tooltip
                        contentStyle={{
                          background: "var(--card)",
                          border: "1px solid var(--border)",
                          borderRadius: 6,
                          fontSize: 12,
                        }}
                        formatter={(value: number, name: string) => [
                          formatTrendValue(trendMetric, Number(value), callsUnit),
                          name,
                        ]}
                        labelFormatter={(label) => t("usage.chart.dateLabel", { label })}
                      />
                      <Line
                        type="monotone"
                        dataKey={currentModelTrend.totalKey}
                        name={t("usage.trendMetrics.total")}
                        stroke="var(--primary)"
                        strokeWidth={2.4}
                        dot={{ r: 2.5, strokeWidth: 1 }}
                        activeDot={{ r: 4 }}
                      />
                      {currentModelTrend.series.map((series) => (
                        <Line
                          key={series.key}
                          type="monotone"
                          dataKey={series.key}
                          name={series.label}
                          stroke={series.color}
                          strokeWidth={1.8}
                          dot={false}
                          activeDot={{ r: 3 }}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-4 rounded-full bg-primary" />
                    {t("usage.trendMetrics.total")}
                  </span>
                  {currentModelTrend.series.map((series) => (
                    <span key={series.key} className="inline-flex min-w-0 items-center gap-1.5">
                      <span className="h-2 w-4 rounded-full" style={{ background: series.color }} />
                      <span className="max-w-[160px] truncate">{series.label}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </SectionPanel>

        <SectionPanel title={t("usage.sections.tokenMix.title")} description={t("usage.sections.tokenMix.description")}>
          {analytics.tokenMix.length === 0 ? (
            <p className="flex h-[280px] items-center justify-center text-sm text-muted-foreground">
              {t("usage.empty.tokenMix")}
            </p>
          ) : (
            <div className="flex h-[280px] flex-col justify-center gap-4">
              <div className="h-40">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={analytics.tokenMix}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={46}
                      outerRadius={72}
                      stroke="none"
                    >
                      {analytics.tokenMix.map((item) => (
                        <Cell key={item.name} fill={item.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{
                        background: "var(--card)",
                        border: "1px solid var(--border)",
                        borderRadius: 6,
                        fontSize: 12,
                      }}
                      formatter={(value: number) => [`${compactNumber(Number(value))} tokens`, "Token"]}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-2">
                {analytics.tokenMix.map((item) => (
                  <div key={item.name} className="flex items-center justify-between gap-3 text-xs">
                    <span className="flex min-w-0 items-center gap-2 text-[#2A2F3A]">
                      <span className="h-2.5 w-2.5 rounded-sm" style={{ background: item.color }} />
                      <span className="truncate">{item.name}</span>
                    </span>
                    <span className="font-mono text-muted-foreground">
                      {topPercent(item.value, analytics.totals.tokens)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </SectionPanel>
      </section>

      <section className="grid gap-3 xl:grid-cols-2">
        <RankPanel
          title={t("usage.sections.modelRank.title")}
          description={t("usage.sections.modelRank.description")}
          items={analytics.modelRank.slice(0, 8)}
          totalTokens={analytics.totals.tokens}
          emptyText={t("usage.empty.modelRank")}
        />
        <RankPanel
          title={t("usage.sections.keyRank.title")}
          description={t("usage.sections.keyRank.description")}
          items={analytics.keyRank.slice(0, 8)}
          totalTokens={analytics.totals.tokens}
          emptyText={t("usage.empty.keyRank")}
        />
      </section>

      <SectionPanel title={t("usage.sections.hourly.title")} description={t("usage.sections.hourly.description")}>
        <div className="h-[220px]">
          {analytics.hourly.every((point) => point.calls === 0) ? (
            <p className="flex h-full items-center justify-center text-sm text-muted-foreground">
              {t("usage.empty.hourly")}
            </p>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={analytics.hourly}>
                <CartesianGrid stroke="rgba(14,42,71,0.08)" vertical={false} />
                <XAxis
                  dataKey="label"
                  interval={1}
                  tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                />
                <YAxis width={52} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <Tooltip
                  contentStyle={{
                    background: "var(--card)",
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    fontSize: 12,
                  }}
                  formatter={(value: number, name: string) => [
                    name === "tokens" ? `${compactNumber(Number(value))} tokens` : `${value} ${callsUnit}`,
                    name === "tokens" ? "Token" : t("usage.trendMetrics.calls"),
                  ]}
                />
                <Bar dataKey="tokens" fill="var(--chart-1)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </SectionPanel>
        </div>
      </section>
    </>
  );
}

function RankPanel({
  title,
  description,
  items,
  totalTokens,
  emptyText,
}: {
  title: string;
  description: string;
  items: RankedItem[];
  totalTokens: number;
  emptyText: string;
}) {
  const { t } = useTranslation();
  const maxTokens = Math.max(1, ...items.map((item) => item.tokens));

  return (
    <SectionPanel title={title} description={description}>
      {items.length === 0 ? (
        <p className="flex min-h-[260px] items-center justify-center text-sm text-muted-foreground">
          {emptyText}
        </p>
      ) : (
        <div className="space-y-3">
          {items.map((item, index) => {
            const width = Math.max(4, (item.tokens / maxTokens) * 100);
            return (
              <div key={item.id} className="space-y-1.5">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[#EEF0F3] font-mono text-[10px] text-[#0E2A47]"
                    >
                      {index + 1}
                    </span>
                    <span className="truncate font-medium text-[#2A2F3A]">{item.label}</span>
                    {item.meta ? (
                      <span className="hidden shrink-0 font-mono text-[10px] text-muted-foreground sm:inline">
                        {item.meta}
                      </span>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right font-mono text-[11px] text-muted-foreground">
                    {topPercent(item.tokens, totalTokens)}
                  </div>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-[#EEF0F3]">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${width}%`,
                      background: CHART_COLORS[index % CHART_COLORS.length],
                    }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>
                    {t("usage.rank.meta", {
                      tokens: compactNumber(item.tokens),
                      calls: item.calls.toLocaleString(),
                    })}
                  </span>
                  <span>{formatMoney(item.cost)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </SectionPanel>
  );
}
