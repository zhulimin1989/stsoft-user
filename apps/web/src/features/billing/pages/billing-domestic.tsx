import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Calendar, Download, Info, Search } from "lucide-react";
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
import { hasEnterpriseCreditLimitUi } from "@/features/billing/enterprise-credit-ui";
import { api } from "@/lib/api-client";
import {
  formatCurrencyCents,
  formatCurrencyDetail,
  formatCurrencyFixedDecimal,
  formatExactDecimal,
  getPlatformCurrency,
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

type BillingTab = "monthly" | "daily" | "requests";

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

interface MonthlyBillRow {
  period: string;
  calls: number;
  totalTokens: number;
  costAmount: string;
  paymentDeductionAmount: string;
  voucherDeductionAmount: string;
}

interface DateRange {
  startDate: string;
  endDate: string;
}

interface MonthRange {
  startMonth: string;
  endMonth: string;
}

const TABS: BillingTab[] = ["monthly", "daily", "requests"];
const BILLING_PAGE_SIZE = 20;
const REQUEST_PAGE_SIZE = 20;
const REQUEST_LOG_LOOKBACK_MONTHS = 3;
const MONTH_RANGE_MIN_VALUE = "2020-01";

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

function formatSummaryMoney(
  cents: number | null | undefined,
  amount: number | string | null | undefined,
  currency: string | null | undefined,
) {
  if (amount !== null && amount !== undefined && String(amount).trim() !== "") {
    return formatCurrencyDetail(amount, currency ?? getPlatformCurrency());
  }
  return formatCurrencyCents(cents ?? 0, currency ?? getPlatformCurrency());
}

function formatSummaryBalanceMoney(
  cents: number | null | undefined,
  amount: number | string | null | undefined,
  currency: string | null | undefined,
) {
  const resolvedCurrency = currency ?? getPlatformCurrency();
  if (amount !== null && amount !== undefined && String(amount).trim() !== "") {
    return formatCurrencyFixedDecimal(amount, resolvedCurrency);
  }
  return formatCurrencyFixedDecimal(Number(cents ?? 0) / 100, resolvedCurrency);
}

function formatNonNegativeSummaryBalanceMoney(
  cents: number | null | undefined,
  amount: number | string | null | undefined,
  currency: string | null | undefined,
) {
  const resolvedCurrency = currency ?? getPlatformCurrency();
  const hasAmount = amount !== null && amount !== undefined && String(amount).trim() !== "";
  const numericAmount = hasAmount ? Number(amount) : Number.NaN;
  if (hasAmount && Number.isFinite(numericAmount) && numericAmount >= 0) {
    return formatCurrencyFixedDecimal(amount, resolvedCurrency);
  }
  return formatCurrencyFixedDecimal(Math.max(0, cents ?? 0) / 100, resolvedCurrency);
}

function formatTableNumber(value: number) {
  return Math.round(value).toLocaleString("en-US");
}

function toMonthInputValue(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function currentBillingMonthValue() {
  return toMonthInputValue(new Date());
}

function normalizeMonthInputValue(value: string, fallback = currentBillingMonthValue()) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return fallback;
  if (value < MONTH_RANGE_MIN_VALUE) return MONTH_RANGE_MIN_VALUE;
  const currentMonth = currentBillingMonthValue();
  if (value > currentMonth) return currentMonth;
  return value;
}

function monthValueToDate(value: string) {
  const normalized = normalizeMonthInputValue(value);
  const [year, month] = normalized.split("-").map((part) => Number(part));
  return new Date(year, month - 1, 1);
}

function addMonthsToMonthValue(value: string, months: number) {
  const date = monthValueToDate(value);
  date.setMonth(date.getMonth() + months);
  return toMonthInputValue(date);
}

function recentMonthRange(monthCount: number): MonthRange {
  const endMonth = currentBillingMonthValue();
  const startMonth = normalizeMonthInputValue(addMonthsToMonthValue(endMonth, -Math.max(0, monthCount - 1)));
  return { startMonth, endMonth };
}

function defaultMonthRange(): MonthRange {
  return recentMonthRange(6);
}

function normalizeMonthRange(range: MonthRange): MonthRange {
  const startMonth = normalizeMonthInputValue(range.startMonth);
  const endMonth = normalizeMonthInputValue(range.endMonth);
  if (startMonth > endMonth) return { startMonth: endMonth, endMonth: startMonth };
  return { startMonth, endMonth };
}

function lastDateOfMonthValue(value: string) {
  const [year, month] = normalizeMonthInputValue(value).split("-").map((part) => Number(part));
  const lastDay = new Date(year, month, 0).getDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
}

function monthRangeToDateRange(range: MonthRange): DateRange {
  const normalized = normalizeMonthRange(range);
  return {
    startDate: `${normalized.startMonth}-01`,
    endDate: lastDateOfMonthValue(normalized.endMonth),
  };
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

export default function BillingDomesticPage() {
  const { t, i18n } = useTranslation();
  const tenantContext = useOptionalTenantContext();
  const currentTenant = tenantContext?.currentTenant ?? null;
  const initialRange = useMemo(defaultDateRange, []);
  const initialMonthRange = useMemo(defaultMonthRange, []);
  const [activeTab, setActiveTab] = useState<BillingTab>("monthly");
  const [startDate, setStartDate] = useState(initialRange.startDate);
  const [endDate, setEndDate] = useState(initialRange.endDate);
  const [monthRange, setMonthRange] = useState<MonthRange>(initialMonthRange);
  const [apiKeyId, setApiKeyId] = useState("");
  const [appliedFilters, setAppliedFilters] = useState({
    startDate: initialRange.startDate,
    endDate: initialRange.endDate,
    apiKeyId: "",
  });
  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  const [creditsSummary, setCreditsSummary] = useState<CreditsSummary | null>(null);
  const [monthlyBillRows, setMonthlyBillRows] = useState<MonthlyBillRow[]>([]);
  const [dailyRows, setDailyRows] = useState<DailyBillRow[]>([]);
  const [requestRows, setRequestRows] = useState<ApiUsageSummaryItem[]>([]);
  const [requestTotalPages, setRequestTotalPages] = useState(1);
  const [dailyPage, setDailyPage] = useState(1);
  const [requestPage, setRequestPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [monthlyLoading, setMonthlyLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";
  const currencyCode = getPlatformCurrency().toUpperCase();
  const requestDateBounds = useMemo(requestLogDateBounds, []);
  const isRequestTab = activeTab === "requests";
  const isMonthlyTab = activeTab === "monthly";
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
    if (activeTab === "monthly") return;
    let active = true;
    setLoading(true);
    setError(null);
    if (activeTab === "daily") setDailyRows([]);
    if (activeTab === "requests") setRequestRows([]);

    void (async () => {
      if (activeTab === "daily") {
        const response = await fetchApiUsagePeriodSummary({
          startDate: appliedFilters.startDate,
          endDate: appliedFilters.endDate,
          apiKeyId: appliedFilters.apiKeyId || undefined,
          granularity: "day",
        });
        if (!active) return;
        setDailyRows(response.items.map((item) => ({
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
        return;
      }

      const response = await fetchApiUsageSummary({
        startDate: appliedFilters.startDate,
        endDate: appliedFilters.endDate,
        apiKeyId: appliedFilters.apiKeyId || undefined,
        page: requestPage,
        pageSize: REQUEST_PAGE_SIZE,
      });
      if (!active) return;
      setRequestRows(response.items ?? []);
      setRequestTotalPages(Math.max(1, response.totalPages ?? 1));
    })()
      .catch((err) => {
        if (!active) return;
        if (activeTab === "daily") setDailyRows([]);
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
    if (activeTab !== "monthly") return;
    let active = true;
    setMonthlyLoading(true);
    setError(null);
    setMonthlyBillRows([]);
    const dateRange = monthRangeToDateRange(monthRange);

    fetchApiUsagePeriodSummary({
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      granularity: "month",
    })
      .then((response) => {
        if (!active) return;
        setMonthlyBillRows(response.items.map((item) => ({
          period: item.period,
          calls: item.calls,
          totalTokens: item.totalTokens,
          costAmount: item.costAmount,
          paymentDeductionAmount: item.paymentDeductionAmount,
          voucherDeductionAmount: item.voucherDeductionAmount,
        })));
      })
      .catch((err) => {
        if (!active) return;
        setMonthlyBillRows([]);
        setError(err instanceof Error ? err.message : t("billing.errors.loadMonthlyFailed"));
      })
      .finally(() => {
        if (active) setMonthlyLoading(false);
      });

    return () => {
      active = false;
    };
  }, [activeTab, monthRange, t]);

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
    api
      .get<ApiKey[]>("/apikeys")
      .then((keys) => setApiKeys(keys ?? []))
      .catch(() => setApiKeys([]));
  }, []);

  useEffect(() => {
    setDailyPage(1);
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

  const dailyTotalPages = Math.max(1, Math.ceil(dailyRows.length / BILLING_PAGE_SIZE));
  const dailyCurrentPage = Math.min(dailyPage, dailyTotalPages);
  const dailyPagedRows = useMemo(
    () => dailyRows.slice((dailyCurrentPage - 1) * BILLING_PAGE_SIZE, dailyCurrentPage * BILLING_PAGE_SIZE),
    [dailyCurrentPage, dailyRows],
  );
  const requestCurrentPage = Math.min(requestPage, requestTotalPages);

  useEffect(() => {
    if (dailyPage > dailyTotalPages) setDailyPage(dailyTotalPages);
  }, [dailyPage, dailyTotalPages]);

  useEffect(() => {
    if (requestPage > requestTotalPages) setRequestPage(requestTotalPages);
  }, [requestPage, requestTotalPages]);

  // An enterprise without an approved credit limit follows the same prepaid
  // presentation as a personal account. Do not imply that a zero-credit
  // enterprise has a credit line or payment terms.
  const enterpriseSummary = hasEnterpriseCreditLimitUi(creditsSummary, currentTenant)
    ? creditsSummary
    : null;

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

  function updateMonthRangeStart(value: string) {
    setMonthRange((current) => {
      const startMonth = normalizeMonthInputValue(value, current.startMonth);
      const endMonth = current.endMonth < startMonth ? startMonth : current.endMonth;
      return { startMonth, endMonth };
    });
  }

  function updateMonthRangeEnd(value: string) {
    setMonthRange((current) => {
      const endMonth = normalizeMonthInputValue(value, current.endMonth);
      const startMonth = current.startMonth > endMonth ? endMonth : current.startMonth;
      return { startMonth, endMonth };
    });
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

  function handleExportMonthly() {
    const rows: Array<Array<string | number | null | undefined>> = [
      [
        t("billing.monthly.columns.period"),
        t("billing.monthly.columns.requests"),
        t("billing.monthly.columns.tokens"),
        t("billing.monthly.columns.consumption", { currency: currencyCode }),
        t("billing.monthly.columns.paymentDeduction", { currency: currencyCode }),
        t("billing.monthly.columns.voucherDeduction", { currency: currencyCode }),
      ],
    ];
    for (const row of monthlyBillRows) {
      rows.push([
        row.period,
        row.calls,
        row.totalTokens,
        formatExactDecimal(row.costAmount),
        formatExactDecimal(row.paymentDeductionAmount),
        formatExactDecimal(row.voucherDeductionAmount),
      ]);
    }
    downloadCsv(`billing_monthly_${monthRange.startMonth}_${monthRange.endMonth}.csv`, rows);
  }

  return (
    <ConsolePage
      title={t("billing.title")}
      description={t("billing.domesticDescription")}
      actions={
        <Link
          to="/invoices"
          className="inline-flex h-9 items-center justify-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
        >
          {t("console.nav.invoiceIssuance")}
        </Link>
      }
    >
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
          {isMonthlyTab ? (
            <>
              {enterpriseSummary ? (
                <EnterpriseMonthlySummary summary={enterpriseSummary} t={t} />
              ) : null}
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="inline-flex min-h-11 flex-wrap items-center gap-2 rounded-lg border border-[#D8E0EA] bg-white px-3 py-1 shadow-sm">
                    <Calendar className="h-4 w-4 text-[#A7B0BE]" />
                    <Input
                      aria-label={t("billing.filters.startMonth")}
                      type="month"
                      min={MONTH_RANGE_MIN_VALUE}
                      max={monthRange.endMonth}
                      value={monthRange.startMonth}
                      onChange={(event) => updateMonthRangeStart(event.target.value)}
                      className="h-9 w-[132px] border-0 bg-transparent px-0 shadow-none focus:border-transparent focus:ring-0"
                    />
                    <span className="text-sm text-[#6B7280]">~</span>
                    <Input
                      aria-label={t("billing.filters.endMonth")}
                      type="month"
                      min={monthRange.startMonth}
                      max={currentBillingMonthValue()}
                      value={monthRange.endMonth}
                      onChange={(event) => updateMonthRangeEnd(event.target.value)}
                      className="h-9 w-[132px] border-0 bg-transparent px-0 shadow-none focus:border-transparent focus:ring-0"
                    />
                  </div>
                </div>
                <Button type="button" size="lg" onClick={handleExportMonthly} disabled={monthlyLoading || monthlyBillRows.length === 0}>
                  <Download className="h-3.5 w-3.5" />
                  {t("billing.actions.export")}
                </Button>
              </div>
            </>
          ) : (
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
          )}

          {!isMonthlyTab ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#8FC7FF] bg-[#EFF7FF] px-3 py-2 text-xs font-medium text-[#0E2A47]">
              <Info className="h-3.5 w-3.5 text-[#1E7BFF]" />
              <span>{activeTab === "daily" ? t("billing.notice.daily") : t("billing.notice.requests")}</span>
            </div>
          ) : null}

          {error ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>
          ) : null}

          {activeTab === "monthly" ? (
            <MonthlyBillTable
              rows={monthlyBillRows}
              loading={monthlyLoading}
              currencyCode={currencyCode}
              t={t}
            />
          ) : activeTab === "daily" ? (
            <DailyBillTable
              rows={dailyPagedRows}
              loading={loading}
              currencyCode={currencyCode}
              page={dailyCurrentPage}
              totalPages={dailyTotalPages}
              onPrev={() => setDailyPage((value) => Math.max(1, value - 1))}
              onNext={() => setDailyPage((value) => Math.min(dailyTotalPages, value + 1))}
              t={t}
            />
          ) : (
            <RequestDetailsTable
              rows={requestRows}
              loading={loading}
              currencyCode={currencyCode}
              page={requestCurrentPage}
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

function EnterpriseMonthlySummary({
  summary,
  t,
}: {
  summary: CreditsSummary;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  const currency = summary.currency ?? getPlatformCurrency();
  const accountBalanceCents = summary.accountBalanceCents ?? summary.balanceCents;
  const accountBalanceAmount = summary.accountBalanceAmount ?? summary.balanceAmount;
  const totalRechargeCents = summary.totalRechargeCents ?? summary.totalGrantedCents;
  const totalRechargeAmount = summary.totalRechargeAmount ?? summary.totalGrantedAmount;
  const metrics = [
    {
      key: "availableBalance",
      label: t("billing.monthly.enterpriseSummary.availableBalance"),
      value: formatNonNegativeSummaryBalanceMoney(accountBalanceCents, accountBalanceAmount, currency),
    },
    {
      key: "totalRecharge",
      label: t("billing.monthly.enterpriseSummary.totalRecharge"),
      value: formatSummaryMoney(totalRechargeCents, totalRechargeAmount, currency),
    },
    {
      key: "bonusAmount",
      label: t("billing.monthly.enterpriseSummary.bonusAmount"),
      value: formatSummaryMoney(
        summary.totalBonusGrantedCents ?? 0,
        summary.totalBonusGrantedAmount ?? "0",
        currency,
      ),
    },
    {
      key: "creditRemaining",
      label: t("billing.monthly.enterpriseSummary.creditRemaining"),
      value: formatSummaryMoney(
        summary.creditRemainingCents ?? 0,
        summary.creditRemainingAmount ?? "0",
        currency,
      ),
    },
  ];

  return (
    <div className="rounded-lg border border-[#E7E1D7] bg-white px-4 py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <span className="font-medium text-[#6B7280]">
          {t("billing.monthly.enterpriseSummary.currentBalance")}
        </span>
        <span className="rounded bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
          {t("billing.monthly.enterpriseSummary.creditEnabled")}
        </span>
        <Link to="/credits" className="font-medium text-[#1E4FD8] hover:text-[#153A9C]">
          {t("billing.monthly.enterpriseSummary.recharge")}
        </Link>
        <Link to="/credits-detail" className="font-medium text-[#1E4FD8] hover:text-[#153A9C]">
          {t("billing.monthly.enterpriseSummary.rechargeDetails")}
        </Link>
      </div>

      <div className="mt-3 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <div className="min-w-0 xl:border-r xl:border-[#E5E7EB] xl:pr-6">
          <div className="truncate text-4xl font-semibold leading-none text-[#0A0F1A]">
            {formatSummaryBalanceMoney(accountBalanceCents, accountBalanceAmount, currency)}
          </div>
        </div>
        {metrics.map((metric) => (
          <EnterpriseSummaryMetric key={metric.key} label={metric.label} value={metric.value} />
        ))}
      </div>
    </div>
  );
}

function EnterpriseSummaryMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-sm font-medium text-[#8B94A3]">{label}</div>
      <div className="mt-1 truncate text-xl font-semibold leading-7 text-[#0A0F1A]">{value}</div>
    </div>
  );
}

function MonthlyBillTable({
  rows,
  loading,
  currencyCode,
  t,
}: {
  rows: MonthlyBillRow[];
  loading: boolean;
  currencyCode: string;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  return (
    <BillingTable empty={t("billing.empty")} loading={loading} colSpan={6} rowCount={rows.length}>
      <TableHeader>
        <TableRow>
          <TableHead>{t("billing.monthly.columns.period")}</TableHead>
          <TableHead className="text-right">{t("billing.monthly.columns.requests")}</TableHead>
          <TableHead className="text-right">{t("billing.monthly.columns.tokens")}</TableHead>
          <TableHead className="text-right">{t("billing.monthly.columns.consumption", { currency: currencyCode })}</TableHead>
          <TableHead className="text-right">{t("billing.monthly.columns.paymentDeduction", { currency: currencyCode })}</TableHead>
          <TableHead className="text-right">{t("billing.monthly.columns.voucherDeduction", { currency: currencyCode })}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.period}>
            <TableCell className="whitespace-nowrap font-medium text-[#0E2A47]">{row.period}</TableCell>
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

function DailyBillTable({
  rows,
  loading,
  currencyCode,
  page,
  totalPages,
  onPrev,
  onNext,
  t,
}: {
  rows: DailyBillRow[];
  loading: boolean;
  currencyCode: string;
  page: number;
  totalPages: number;
  onPrev: () => void;
  onNext: () => void;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  return (
    <div className="space-y-3">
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
      <BillingPagination page={page} totalPages={totalPages} onPrev={onPrev} onNext={onNext} t={t} />
    </div>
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
      <BillingPagination page={page} totalPages={totalPages} onPrev={onPrev} onNext={onNext} t={t} />
    </div>
  );
}

function BillingPagination({
  page,
  totalPages,
  onPrev,
  onNext,
  t,
}: {
  page: number;
  totalPages: number;
  onPrev: () => void;
  onNext: () => void;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  return (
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
