import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Download, Info, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { BillingAccountStatusNotice } from "@/features/billing/components/billing-account-status-notice";
import { useOptionalTenantContext } from "@/features/tenant/tenant-context";
import { api } from "@/lib/api-client";
import {
  formatCurrencyFixedDecimal,
  formatExactDecimal,
  getPlatformCurrency,
  sumExactDecimals,
} from "@/lib/format";
import {
  fetchApiUsageItems,
  fetchApiUsagePeriodSummary,
  fetchApiUsageSummary,
  getApiUsageConsumptionAmount,
  getApiUsageCacheReadInputTokens,
  getApiUsageCacheWriteInputTokens,
  getApiUsagePaymentDeductionAmount,
  getApiUsageRegularInputTokens,
  getApiUsageTotalTokens,
  getApiUsageVoucherDeductionAmount,
  type ApiUsageSummaryItem,
} from "@/features/workspace/api-usage";
import type { ApiKey, CreditsSummary } from "@ruidong/shared";

type BillingTab = "daily" | "requests";

interface DailyBillRow {
  date: string;
  calls: number;
  totalTokens: number;
  costUsd: number;
  costAmount: string;
  paymentDeductionUsd: number;
  paymentDeductionAmount: string;
  voucherDeductionUsd: number;
  voucherDeductionAmount: string;
}

interface DateRange {
  startDate: string;
  endDate: string;
}

const TABS: BillingTab[] = ["daily", "requests"];
const REQUEST_PAGE_SIZE = 20;
const REQUEST_LOG_LOOKBACK_MONTHS = 3;

function toDateInputValue(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function defaultDateRange() {
  const end = new Date();
  const start = new Date(end);
  start.setDate(end.getDate() - 7);
  return {
    startDate: toDateInputValue(start),
    endDate: toDateInputValue(end),
  };
}

function subtractCalendarMonths(date: Date, months: number) {
  const result = new Date(date);
  const day = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() - months);
  const lastDayOfTargetMonth = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(day, lastDayOfTargetMonth));
  return result;
}

function requestLogDateBounds(): DateRange {
  const end = new Date();
  const start = subtractCalendarMonths(end, REQUEST_LOG_LOOKBACK_MONTHS);
  return {
    startDate: toDateInputValue(start),
    endDate: toDateInputValue(end),
  };
}

function clampDateInputValue(value: string, minDate: string, maxDate: string) {
  if (value < minDate) return minDate;
  if (value > maxDate) return maxDate;
  return value;
}

function normalizeDateRangeToBounds(range: DateRange, bounds: DateRange): DateRange {
  const startDate = clampDateInputValue(range.startDate, bounds.startDate, bounds.endDate);
  let endDate = clampDateInputValue(range.endDate, bounds.startDate, bounds.endDate);
  if (startDate > endDate) {
    endDate = startDate;
  }
  return { startDate, endDate };
}

function formatDateTime(value: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatMoney(value: number | string) {
  return formatCurrencyFixedDecimal(value);
}

function formatTableNumber(value: number) {
  return Math.round(value).toLocaleString("en-US");
}

function safeSummaryUsd(value: number | null | undefined, fallback = 0) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return fallback;
  return Math.abs(amount);
}

function summaryCostAmount(row: ApiUsageSummaryItem): string | number {
  return row.costAmount ?? row.costUsd ?? 0;
}

function summaryPaymentDeductionAmount(row: ApiUsageSummaryItem): string | number {
  return row.paymentDeductionAmount ?? row.paymentDeductionUsd ?? summaryCostAmount(row);
}

function summaryVoucherDeductionAmount(row: ApiUsageSummaryItem): string | number {
  return row.voucherDeductionAmount ?? row.voucherDeductionUsd ?? 0;
}

function csvValue(value: string | number | null | undefined) {
  const text = value == null ? "" : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function downloadCsv(filename: string, rows: Array<Array<string | number | null | undefined>>) {
  const csv = rows.map((row) => row.map(csvValue).join(",")).join("\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function BillingInternationalPage() {
  const { t, i18n } = useTranslation();
  const tenantContext = useOptionalTenantContext();
  const currentTenant = tenantContext?.currentTenant ?? null;
  const initialRange = useMemo(defaultDateRange, []);
  const [activeTab, setActiveTab] = useState<BillingTab>("daily");
  const [startDate, setStartDate] = useState(initialRange.startDate);
  const [endDate, setEndDate] = useState(initialRange.endDate);
  const [apiKeyId, setApiKeyId] = useState("");
  const [appliedFilters, setAppliedFilters] = useState({
    startDate: initialRange.startDate,
    endDate: initialRange.endDate,
    apiKeyId: "",
  });
  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  const [creditsSummary, setCreditsSummary] = useState<CreditsSummary | null>(null);
  const [dailyRows, setDailyRows] = useState<DailyBillRow[]>([]);
  const [requestRows, setRequestRows] = useState<ApiUsageSummaryItem[]>([]);
  const [requestTotalPages, setRequestTotalPages] = useState(1);
  const [requestPage, setRequestPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";
  const currencyCode = getPlatformCurrency().toUpperCase();
  const requestDateBounds = useMemo(requestLogDateBounds, []);
  const isRequestTab = activeTab === "requests";
  const requestStartMax = isRequestTab
    ? clampDateInputValue(endDate, requestDateBounds.startDate, requestDateBounds.endDate)
    : undefined;
  const requestEndMin = isRequestTab
    ? clampDateInputValue(startDate, requestDateBounds.startDate, requestDateBounds.endDate)
    : undefined;

  const apiKeyNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const key of apiKeys) {
      map.set(key.id, key.name || key.prefix || key.id);
    }
    return map;
  }, [apiKeys]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setDailyRows([]);
    if (activeTab === "requests") setRequestRows([]);

    void (async () => {
      const [periodResponse, requestResponse] = await Promise.all([
        fetchApiUsagePeriodSummary({
          startDate: appliedFilters.startDate,
          endDate: appliedFilters.endDate,
          apiKeyId: appliedFilters.apiKeyId || undefined,
          granularity: "day",
        }),
        activeTab === "requests"
          ? fetchApiUsageSummary({
              startDate: appliedFilters.startDate,
              endDate: appliedFilters.endDate,
              apiKeyId: appliedFilters.apiKeyId || undefined,
              page: requestPage,
              pageSize: REQUEST_PAGE_SIZE,
            })
          : Promise.resolve(null),
      ]);
      if (!active) return;
      setDailyRows(periodResponse.items.map((item) => ({
        date: item.period,
        calls: item.calls,
        totalTokens: item.totalTokens,
        costUsd: item.costUsd,
        costAmount: item.costAmount,
        paymentDeductionUsd: item.paymentDeductionUsd,
        paymentDeductionAmount: item.paymentDeductionAmount,
        voucherDeductionUsd: item.voucherDeductionUsd,
        voucherDeductionAmount: item.voucherDeductionAmount,
      })));
      if (requestResponse) {
        setRequestRows(requestResponse.items ?? []);
        setRequestTotalPages(Math.max(1, requestResponse.totalPages ?? 1));
      }
    })()
      .catch((err) => {
        if (!active) return;
        setDailyRows([]);
        if (activeTab === "requests") {
          setRequestRows([]);
          setRequestTotalPages(1);
        }
        setError(err instanceof Error ? err.message : t("billing.errors.loadFailed"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [activeTab, appliedFilters, requestPage, t]);

  useEffect(() => {
    api
      .get<ApiKey[]>("/apikeys")
      .then((keys) => setApiKeys(keys ?? []))
      .catch(() => setApiKeys([]));
  }, []);

  useEffect(() => {
    let active = true;
    setCreditsSummary(null);

    api
      .get<CreditsSummary>(
        "/billing/credits-summary",
        currentTenant?.id ? { tenantId: currentTenant.id } : undefined,
      )
      .then((summary) => {
        if (
          active
          && (!currentTenant?.id || !summary.subject || summary.subject.tenantId === currentTenant.id)
        ) {
          setCreditsSummary(summary);
        }
      })
      .catch(() => {
        if (active) setCreditsSummary(null);
      });

    return () => {
      active = false;
    };
  }, [currentTenant?.id]);

  useEffect(() => {
    setRequestPage(1);
  }, [activeTab, appliedFilters]);

  useEffect(() => {
    if (!isRequestTab) return;

    const nextRange = normalizeDateRangeToBounds({ startDate, endDate }, requestDateBounds);
    if (nextRange.startDate !== startDate) {
      setStartDate(nextRange.startDate);
    }
    if (nextRange.endDate !== endDate) {
      setEndDate(nextRange.endDate);
    }

    const nextAppliedRange = normalizeDateRangeToBounds(appliedFilters, requestDateBounds);
    if (
      nextAppliedRange.startDate !== appliedFilters.startDate ||
      nextAppliedRange.endDate !== appliedFilters.endDate
    ) {
      setAppliedFilters((current) => ({ ...current, ...nextAppliedRange }));
    }
  }, [
    appliedFilters,
    endDate,
    isRequestTab,
    requestDateBounds,
    startDate,
  ]);

  const totals = useMemo(
    () => {
      const base = dailyRows.reduce(
        (acc, row) => {
          acc.calls += row.calls;
          acc.totalTokens += row.totalTokens;
          acc.costUsd += safeSummaryUsd(row.costUsd);
          return acc;
        },
        { calls: 0, totalTokens: 0, costUsd: 0 },
      );
      return {
        ...base,
        costAmount: sumExactDecimals(dailyRows.map((row) => row.costAmount)),
      };
    },
    [dailyRows],
  );

  function updateStartDate(value: string) {
    if (!isRequestTab) {
      setStartDate(value);
      return;
    }
    setStartDate(
      clampDateInputValue(value, requestDateBounds.startDate, requestStartMax ?? requestDateBounds.endDate),
    );
  }

  function updateEndDate(value: string) {
    if (!isRequestTab) {
      setEndDate(value);
      return;
    }
    setEndDate(
      clampDateInputValue(value, requestEndMin ?? requestDateBounds.startDate, requestDateBounds.endDate),
    );
  }

  function handleSearch() {
    const nextRange = isRequestTab
      ? normalizeDateRangeToBounds({ startDate, endDate }, requestDateBounds)
      : { startDate, endDate };
    setStartDate(nextRange.startDate);
    setEndDate(nextRange.endDate);
    setAppliedFilters({ ...nextRange, apiKeyId });
  }

  async function handleExportRequests() {
    setExporting(true);
    setError(null);
    try {
      const items = await fetchApiUsageItems({
        startDate: appliedFilters.startDate,
        endDate: appliedFilters.endDate,
        apiKeyId: appliedFilters.apiKeyId || undefined,
        maxPages: 10_000,
        pageSize: 100,
      });
      const currencyCode = getPlatformCurrency().toUpperCase();
      const rows: Array<Array<string | number | null | undefined>> = [
        [
          "Request ID",
          "Model",
          "Created At",
          "API Key Name",
          "API Key ID",
          "Input Tokens",
          "Output Tokens",
          "Cache Read Tokens",
          "Cache Write Tokens",
          "Total Tokens",
          `Consumption ${currencyCode}`,
          `Payment Account Deduction ${currencyCode}`,
          `Voucher Account Deduction ${currencyCode}`,
        ],
      ];

      for (const item of items) {
        rows.push([
          item.id,
          item.model ?? "",
          formatDateTime(item.createdAt, locale),
          item.apiKeyId ? apiKeyNameById.get(item.apiKeyId) ?? "" : "",
          item.apiKeyId ?? "",
          getApiUsageRegularInputTokens(item),
          item.completionTokens ?? 0,
          getApiUsageCacheReadInputTokens(item),
          getApiUsageCacheWriteInputTokens(item),
          getApiUsageTotalTokens(item),
          formatExactDecimal(getApiUsageConsumptionAmount(item)),
          formatExactDecimal(getApiUsagePaymentDeductionAmount(item)),
          formatExactDecimal(getApiUsageVoucherDeductionAmount(item)),
        ]);
      }

      downloadCsv(`billing_requests_${appliedFilters.startDate}_${appliedFilters.endDate}.csv`, rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("billing.errors.exportFailed"));
    } finally {
      setExporting(false);
    }
  }

  return (
    <ConsolePage title={t("billing.title")} description={t("billing.description")}>
      <BillingAccountStatusNotice summary={creditsSummary} className="mb-5" />
      <SectionPanel className="p-0">
        <div className="border-b border-[#E7E1D7] px-5 pt-5">
          <div className="flex flex-wrap items-center gap-6">
            {TABS.map((tab) => {
              const active = activeTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  className={`relative pb-3 text-sm font-semibold transition-colors ${
                    active ? "text-[#0E2A47]" : "text-[#6B7280] hover:text-[#0E2A47]"
                  }`}
                  onClick={() => setActiveTab(tab)}
                >
                  {t(`billing.tabs.${tab}`)}
                  {active ? (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-[#E8B464]" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-4 p-5">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[150px]">
              <label className="mb-1 block text-xs font-semibold text-[#8B94A3]">{t("billing.filters.startDate")}</label>
              <Input
                type="date"
                value={startDate}
                min={isRequestTab ? requestDateBounds.startDate : undefined}
                max={requestStartMax}
                onChange={(event) => updateStartDate(event.target.value)}
              />
            </div>
            <div className="min-w-[150px]">
              <label className="mb-1 block text-xs font-semibold text-[#8B94A3]">{t("billing.filters.endDate")}</label>
              <Input
                type="date"
                value={endDate}
                min={requestEndMin}
                max={isRequestTab ? requestDateBounds.endDate : undefined}
                onChange={(event) => updateEndDate(event.target.value)}
              />
            </div>
            <div className="min-w-[220px]">
              <label className="mb-1 block text-xs font-semibold text-[#8B94A3]">{t("billing.filters.apiKey")}</label>
              <Select value={apiKeyId} onChange={(event) => setApiKeyId(event.target.value)}>
                <option value="">{t("billing.filters.allApiKeys")}</option>
                {apiKeys.map((key) => (
                  <option key={key.id} value={key.id}>
                    {key.name || key.prefix || key.id}
                  </option>
                ))}
              </Select>
            </div>
            <Button type="button" variant="outline" size="lg" onClick={handleSearch}>
              <Search className="h-3.5 w-3.5" />
              {t("billing.actions.search")}
            </Button>
            {activeTab === "requests" ? (
              <Button type="button" size="lg" onClick={handleExportRequests} disabled={exporting || loading}>
                <Download className="h-3.5 w-3.5" />
                {exporting ? t("billing.actions.exporting") : t("billing.actions.export")}
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#8FC7FF] bg-[#EFF7FF] px-3 py-2 text-xs font-medium text-[#0E2A47]">
            <Info className="h-3.5 w-3.5 text-[#1E7BFF]" />
            <span>
              {activeTab === "daily"
                ? t("billing.notice.daily")
                : t("billing.notice.requests")}
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <SummaryTile label={t("billing.summary.requests")} value={formatTableNumber(totals.calls)} />
            <SummaryTile label={t("billing.summary.tokens")} value={formatTableNumber(totals.totalTokens)} />
            <SummaryTile label={t("billing.summary.consumption")} value={formatMoney(totals.costAmount)} />
          </div>

          {error ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>
          ) : null}

          {activeTab === "daily" ? (
            <DailyBillTable rows={dailyRows} loading={loading} currencyCode={currencyCode} t={t} />
          ) : (
            <RequestDetailsTable
              rows={requestRows}
              loading={loading}
              currencyCode={currencyCode}
              page={requestPage}
              totalPages={requestTotalPages}
              apiKeyNameById={apiKeyNameById}
              onPrev={() => setRequestPage((value) => Math.max(1, value - 1))}
              onNext={() => setRequestPage((value) => Math.min(requestTotalPages, value + 1))}
              t={t}
            />
          )}
        </div>
      </SectionPanel>
    </ConsolePage>
  );
}

function SummaryTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-[#E7E1D7] bg-white/70 px-4 py-3">
      <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[#8B94A3]">{label}</p>
      <p className="mt-1 text-lg font-semibold text-[#0E2A47]">{value}</p>
    </div>
  );
}

function DailyBillTable({
  rows,
  loading,
  currencyCode,
  t,
}: {
  rows: DailyBillRow[];
  loading: boolean;
  currencyCode: string;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  return (
    <BillingTable empty={t("billing.empty")} loading={loading} colSpan={6} rowCount={rows.length}>
      <TableHeader>
        <TableRow>
          <TableHead>{t("billing.daily.columns.date")}</TableHead>
          <TableHead className="text-right">{t("billing.daily.columns.requests")}</TableHead>
          <TableHead className="text-right">{t("billing.daily.columns.tokens")}</TableHead>
          <TableHead className="text-right">{t("billing.daily.columns.consumption", { currency: currencyCode })}</TableHead>
          <TableHead className="text-right">{t("billing.daily.columns.paymentDeduction", { currency: currencyCode })}</TableHead>
          <TableHead className="text-right">{t("billing.daily.columns.voucherDeduction", { currency: currencyCode })}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.date}>
            <TableCell className="font-medium text-[#0E2A47]">{row.date}</TableCell>
            <TableCell className="text-right">{formatTableNumber(row.calls)}</TableCell>
            <TableCell className="text-right">{formatTableNumber(row.totalTokens)}</TableCell>
            <TableCell className="text-right font-medium">{formatMoney(row.costAmount)}</TableCell>
            <TableCell className="text-right">{formatMoney(row.paymentDeductionAmount)}</TableCell>
            <TableCell className="text-right">{formatMoney(row.voucherDeductionAmount)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </BillingTable>
  );
}

function RequestDetailsTable({
  rows,
  loading,
  currencyCode,
  page,
  totalPages,
  apiKeyNameById,
  onPrev,
  onNext,
  t,
}: {
  rows: ApiUsageSummaryItem[];
  loading: boolean;
  currencyCode: string;
  page: number;
  totalPages: number;
  apiKeyNameById: Map<string, string>;
  onPrev: () => void;
  onNext: () => void;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  return (
    <div className="space-y-3">
      <BillingTable empty={t("billing.empty")} loading={loading} colSpan={9} rowCount={rows.length}>
        <TableHeader>
          <TableRow>
            <TableHead>{t("billing.requests.columns.date")}</TableHead>
            <TableHead>{t("billing.requests.columns.model")}</TableHead>
            <TableHead>{t("billing.requests.columns.apiKeyName")}</TableHead>
            <TableHead>{t("billing.requests.columns.apiKeyId")}</TableHead>
            <TableHead className="text-right">{t("billing.requests.columns.requests")}</TableHead>
            <TableHead className="text-right">{t("billing.requests.columns.tokens")}</TableHead>
            <TableHead className="text-right">{t("billing.requests.columns.consumption", { currency: currencyCode })}</TableHead>
            <TableHead className="text-right">{t("billing.requests.columns.paymentDeduction", { currency: currencyCode })}</TableHead>
            <TableHead className="text-right">{t("billing.requests.columns.voucherDeduction", { currency: currencyCode })}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={`${row.date}:${row.apiKeyId}:${row.model}`}>
              <TableCell className="whitespace-nowrap font-medium text-[#0E2A47]">{row.date}</TableCell>
              <TableCell>{row.model || "-"}</TableCell>
              <TableCell>{apiKeyNameById.get(row.apiKeyId) || row.apiKeyName || "-"}</TableCell>
              <TableCell className="font-mono text-xs text-muted-foreground">{row.apiKeyId}</TableCell>
              <TableCell className="text-right">{formatTableNumber(row.calls)}</TableCell>
              <TableCell className="text-right">{formatTableNumber(row.totalTokens)}</TableCell>
              <TableCell className="text-right font-medium">{formatMoney(summaryCostAmount(row))}</TableCell>
              <TableCell className="text-right">
                {formatMoney(summaryPaymentDeductionAmount(row))}
              </TableCell>
              <TableCell className="text-right">{formatMoney(summaryVoucherDeductionAmount(row))}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </BillingTable>
      <div className="flex items-center justify-end gap-3 text-sm text-[#6B7280]">
        <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={onPrev}>
          {t("billing.pagination.prev")}
        </Button>
        <span>
          {t("billing.pagination.page", { page, totalPages })}
        </span>
        <Button type="button" variant="outline" size="sm" disabled={page >= totalPages} onClick={onNext}>
          {t("billing.pagination.next")}
        </Button>
      </div>
    </div>
  );
}

function BillingTable({
  children,
  empty,
  loading,
  colSpan,
  rowCount,
}: {
  children: ReactNode;
  empty: string;
  loading: boolean;
  colSpan: number;
  rowCount: number;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/70">
      <Table>
        {children}
        {!loading && rowCount === 0 ? (
          <TableBody>
            <TableRow>
              <TableCell colSpan={colSpan} className="h-32 text-center text-sm text-muted-foreground">
                {empty}
              </TableCell>
            </TableRow>
          </TableBody>
        ) : null}
        {loading ? (
          <TableBody>
            <TableRow>
              <TableCell colSpan={colSpan} className="h-32 text-center text-sm text-muted-foreground">
                Loading...
              </TableCell>
            </TableRow>
          </TableBody>
        ) : null}
      </Table>
    </div>
  );
}
