import { api } from "@/lib/api-client";
import { resolveCurrentPaygProduct } from "@/lib/product-context";
import type { UsageRange, UsageStats } from "./types";

export interface ApiUsageItem {
  id: string;
  source?: "api_key" | "saas" | string;
  apiKeyId: string | null;
  productId?: string | null;
  model: string | null;
  promptTokens: number | null;
  cachedInputTokens?: number | null;
  cacheWriteInputTokens?: number | null;
  regularInputTokens?: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  tokenTypeBreakdown?: string | null;
  costCents: number | null;
  costUsd?: number | null;
  costAmount?: string | null;
  paymentDeductionUsd?: number | null;
  paymentDeductionAmount?: string | null;
  voucherDeductionUsd?: number | null;
  voucherDeductionAmount?: string | null;
  creditsAmount?: number | null;
  createdAt: string;
}

export interface ApiUsageTokenPart {
  key: "input" | "cache_read" | "cache_write" | "output";
  label: string;
  tokens: number;
}

export interface ApiUsageResponse {
  items: ApiUsageItem[];
  total?: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
}

export interface ApiUsageSummaryItem {
  date: string;
  apiKeyId: string;
  apiKeyName: string;
  apiKeyPrefix: string;
  model: string;
  calls: number;
  totalTokens: number;
  promptTokens?: number | null;
  cachedInputTokens?: number | null;
  cacheWriteInputTokens?: number | null;
  completionTokens?: number | null;
  costUsd: number;
  costAmount?: string | null;
  paymentDeductionUsd?: number | null;
  paymentDeductionAmount?: string | null;
  voucherDeductionUsd?: number | null;
  voucherDeductionAmount?: string | null;
}

export interface ApiUsageSummaryResponse {
  items: ApiUsageSummaryItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type ApiUsagePeriodGranularity = "day" | "month";

export interface ApiUsagePeriodSummaryItem {
  period: string;
  calls: number;
  totalTokens: number;
  costUsd: number;
  costAmount: string;
  paymentDeductionUsd: number;
  paymentDeductionAmount: string;
  voucherDeductionUsd: number;
  voucherDeductionAmount: string;
}

export interface ApiUsagePeriodSummaryResponse {
  granularity: ApiUsagePeriodGranularity;
  items: ApiUsagePeriodSummaryItem[];
}

export const RANGE_DAYS: Record<UsageRange, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

const MONEY_DECIMAL_SCALE = 12;

export function isoRangeFromDays(days: number): { startDate: string; endDate: string } {
  const end = new Date();
  const start = new Date(end);
  start.setDate(end.getDate() - days);
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  };
}

export function isoRangeForUsageRange(range: UsageRange) {
  return isoRangeFromDays(RANGE_DAYS[range]);
}

export function isApiKeyUsage(item: ApiUsageItem): boolean {
  if (item.source === "saas") return false;
  return item.source === "api_key" || Boolean(item.apiKeyId);
}

export function filterApiKeyUsage(items: ApiUsageItem[] = []): ApiUsageItem[] {
  return items.filter(isApiKeyUsage);
}

function safeTokens(value: number | null | undefined): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(Number(value)));
}

function normalizeMoneyNumber(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const normalized = Number(value.toFixed(MONEY_DECIMAL_SCALE));
  return Object.is(normalized, -0) ? 0 : normalized;
}

function safeCostUsd(item: ApiUsageItem): number {
  const raw = item.costAmount ?? item.costUsd ?? ((item.costCents ?? 0) / 100);
  const cost = Number(raw);
  return Number.isFinite(cost) ? normalizeMoneyNumber(Math.abs(cost)) : 0;
}

function safeUsdValue(value: number | string | null | undefined, fallback = 0): number {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return fallback;
  return normalizeMoneyNumber(Math.abs(amount));
}

export function getApiUsageConsumptionUsd(item: ApiUsageItem): number {
  return safeCostUsd(item);
}

export function getApiUsagePaymentDeductionUsd(item: ApiUsageItem): number {
  return safeUsdValue(item.paymentDeductionAmount ?? item.paymentDeductionUsd, getApiUsageConsumptionUsd(item));
}

export function getApiUsageVoucherDeductionUsd(item: ApiUsageItem): number {
  return safeUsdValue(item.voucherDeductionAmount ?? item.voucherDeductionUsd, 0);
}

export function getApiUsageConsumptionAmount(item: ApiUsageItem): string | number {
  return item.costAmount ?? getApiUsageConsumptionUsd(item);
}

export function getApiUsagePaymentDeductionAmount(item: ApiUsageItem): string | number {
  return item.paymentDeductionAmount ?? getApiUsagePaymentDeductionUsd(item);
}

export function getApiUsageVoucherDeductionAmount(item: ApiUsageItem): string | number {
  return item.voucherDeductionAmount ?? getApiUsageVoucherDeductionUsd(item);
}

export function getApiUsageRegularInputTokens(item: ApiUsageItem): number {
  if (Number.isFinite(item.regularInputTokens)) {
    return Math.max(0, Math.floor(Number(item.regularInputTokens)));
  }
  const inputTokens = safeTokens(item.promptTokens);
  const cacheReadInputTokens = Math.min(safeTokens(item.cachedInputTokens), inputTokens);
  const cacheWriteInputTokens = Math.min(
    safeTokens(item.cacheWriteInputTokens),
    Math.max(0, inputTokens - cacheReadInputTokens),
  );
  return Math.max(0, inputTokens - cacheReadInputTokens - cacheWriteInputTokens);
}

export function getApiUsageCacheReadInputTokens(item: ApiUsageItem): number {
  const inputTokens = safeTokens(item.promptTokens);
  return Math.min(safeTokens(item.cachedInputTokens), inputTokens);
}

export function getApiUsageCacheWriteInputTokens(item: ApiUsageItem): number {
  const inputTokens = safeTokens(item.promptTokens);
  const cacheReadInputTokens = getApiUsageCacheReadInputTokens(item);
  return Math.min(
    safeTokens(item.cacheWriteInputTokens),
    Math.max(0, inputTokens - cacheReadInputTokens),
  );
}

export function getApiUsageTotalTokens(item: ApiUsageItem): number {
  const bucketTotal =
    getApiUsageRegularInputTokens(item) +
    getApiUsageCacheReadInputTokens(item) +
    getApiUsageCacheWriteInputTokens(item) +
    safeTokens(item.completionTokens);
  return Math.max(bucketTotal, safeTokens(item.totalTokens));
}

export function getApiUsageTokenParts(item: ApiUsageItem): ApiUsageTokenPart[] {
  const parts: ApiUsageTokenPart[] = [];
  const regularInputTokens = getApiUsageRegularInputTokens(item);
  const cacheReadInputTokens = getApiUsageCacheReadInputTokens(item);
  const cacheWriteInputTokens = getApiUsageCacheWriteInputTokens(item);
  const outputTokens = safeTokens(item.completionTokens);

  if (regularInputTokens > 0) {
    parts.push({ key: "input", label: "input", tokens: regularInputTokens });
  }
  if (cacheReadInputTokens > 0) {
    parts.push({ key: "cache_read", label: "cache read", tokens: cacheReadInputTokens });
  }
  if (cacheWriteInputTokens > 0) {
    parts.push({ key: "cache_write", label: "cache write", tokens: cacheWriteInputTokens });
  }
  if (outputTokens > 0) {
    parts.push({ key: "output", label: "output", tokens: outputTokens });
  }

  return parts;
}

export function formatApiUsageTokenBreakdown(item: ApiUsageItem): string {
  const parts = getApiUsageTokenParts(item);
  if (parts.length > 0) {
    return parts.map((part) => `${part.label} ${part.tokens}`).join(" / ");
  }
  const serverBreakdown = item.tokenTypeBreakdown?.trim();
  return serverBreakdown || "—";
}

function tokenUsagePath(input: {
  startDate: string;
  endDate: string;
  page: number;
  pageSize: number;
  apiKeyId?: string;
  productId?: string;
  model?: string;
}): string {
  const params = new URLSearchParams({
    startDate: input.startDate,
    endDate: input.endDate,
    page: String(input.page),
    pageSize: String(input.pageSize),
    source: "api_key",
  });
  if (input.apiKeyId) params.set("apiKeyId", input.apiKeyId);
  if (input.productId) params.set("productId", input.productId);
  if (input.model) params.set("model", input.model);
  return `/billing/token-usage?${params.toString()}`;
}

function tokenUsageSummaryPath(input: {
  startDate: string;
  endDate: string;
  page: number;
  pageSize: number;
  apiKeyId?: string;
  productId?: string;
  model?: string;
}): string {
  const params = new URLSearchParams({
    startDate: input.startDate,
    endDate: input.endDate,
    page: String(input.page),
    pageSize: String(input.pageSize),
  });
  if (input.apiKeyId) params.set("apiKeyId", input.apiKeyId);
  if (input.productId) params.set("productId", input.productId);
  if (input.model) params.set("model", input.model);
  return `/billing/token-usage-summary?${params.toString()}`;
}

function tokenUsagePeriodSummaryPath(input: {
  startDate: string;
  endDate: string;
  granularity: ApiUsagePeriodGranularity;
  apiKeyId?: string;
  productId?: string;
  model?: string;
}): string {
  const params = new URLSearchParams({
    startDate: input.startDate,
    endDate: input.endDate,
    granularity: input.granularity,
  });
  if (input.apiKeyId) params.set("apiKeyId", input.apiKeyId);
  if (input.productId) params.set("productId", input.productId);
  if (input.model) params.set("model", input.model);
  return `/billing/token-usage-period-summary-v2?${params.toString()}`;
}

export async function fetchApiUsageItems(input: {
  startDate: string;
  endDate: string;
  apiKeyId?: string;
  productId?: string;
  model?: string;
  maxPages?: number;
  pageSize?: number;
}): Promise<ApiUsageItem[]> {
  const pageSize = input.pageSize ?? 100;
  const maxPages = input.maxPages ?? 20;
  const all: ApiUsageItem[] = [];
  const productId = input.productId ?? (await resolveCurrentPaygProduct())?.id;

  for (let page = 1; page <= maxPages; page += 1) {
    const response = await api.get<ApiUsageResponse>(
      tokenUsagePath({ ...input, productId, page, pageSize }),
    );
    const rawItems = response.items ?? [];
    all.push(...filterApiKeyUsage(rawItems));

    if (rawItems.length < pageSize) break;
    if (response.totalPages && page >= response.totalPages) break;
  }

  return all;
}

export async function fetchApiUsageSummary(input: {
  startDate: string;
  endDate: string;
  apiKeyId?: string;
  productId?: string;
  model?: string;
  page?: number;
  pageSize?: number;
}): Promise<ApiUsageSummaryResponse> {
  const productId = input.productId ?? (await resolveCurrentPaygProduct())?.id;
  return api.get<ApiUsageSummaryResponse>(
    tokenUsageSummaryPath({
      ...input,
      productId,
      page: input.page ?? 1,
      pageSize: input.pageSize ?? 20,
    }),
  );
}

export async function fetchApiUsagePeriodSummary(input: {
  startDate: string;
  endDate: string;
  granularity: ApiUsagePeriodGranularity;
  apiKeyId?: string;
  productId?: string;
  model?: string;
}): Promise<ApiUsagePeriodSummaryResponse> {
  const productId = input.productId ?? (await resolveCurrentPaygProduct())?.id;
  return api.get<ApiUsagePeriodSummaryResponse>(
    tokenUsagePeriodSummaryPath({ ...input, productId }),
  );
}

export async function fetchApiUsageSummaryRows(input: {
  startDate: string;
  endDate: string;
  apiKeyId?: string;
  productId?: string;
  model?: string;
  maxPages?: number;
  pageSize?: number;
}): Promise<ApiUsageSummaryItem[]> {
  const pageSize = input.pageSize ?? 100;
  const maxPages = input.maxPages ?? 50;
  const rows: ApiUsageSummaryItem[] = [];
  const productId = input.productId ?? (await resolveCurrentPaygProduct())?.id;

  for (let page = 1; page <= maxPages; page += 1) {
    const response = await api.get<ApiUsageSummaryResponse>(
      tokenUsageSummaryPath({ ...input, productId, page, pageSize }),
    );
    rows.push(...(response.items ?? []));
    if ((response.items ?? []).length < pageSize) break;
    if (response.totalPages && page >= response.totalPages) break;
  }

  return rows;
}

export async function fetchApiUsageItemsForRange(
  range: UsageRange,
  input: {
    apiKeyId?: string;
    productId?: string;
    model?: string;
    maxPages?: number;
    pageSize?: number;
  } = {},
): Promise<ApiUsageItem[]> {
  return fetchApiUsageItems({
    ...isoRangeForUsageRange(range),
    ...input,
  });
}

export async function fetchApiUsageItemsForDays(
  days: number,
  input: {
    apiKeyId?: string;
    productId?: string;
    model?: string;
    maxPages?: number;
    pageSize?: number;
  } = {},
): Promise<ApiUsageItem[]> {
  return fetchApiUsageItems({
    ...isoRangeFromDays(days),
    ...input,
  });
}

export function aggregateApiUsageStats(items: ApiUsageItem[]): UsageStats {
  const daily = new Map<string, { tokens: number; cost: number }>();
  const modelUsage = new Map<string, number>();

  let totalTokens = 0;
  let totalCostCents = 0;
  let totalCostUsd = 0;

  for (const item of items) {
    const tokens = getApiUsageTotalTokens(item);
    const costUsd = safeCostUsd(item);
    const costCents = normalizeMoneyNumber(costUsd * 100);
    const date = new Date(item.createdAt).toISOString().slice(0, 10);
    const model = item.model ?? "-";

    totalTokens += tokens;
    totalCostUsd = normalizeMoneyNumber(totalCostUsd + costUsd);
    totalCostCents = normalizeMoneyNumber(totalCostCents + costCents);

    const dailyPoint = daily.get(date) ?? { tokens: 0, cost: 0 };
    dailyPoint.tokens += tokens;
    dailyPoint.cost = normalizeMoneyNumber(dailyPoint.cost + costCents);
    daily.set(date, dailyPoint);

    modelUsage.set(model, (modelUsage.get(model) ?? 0) + tokens);
  }

  return {
    totalTokens,
    totalCostCents,
    totalCostUsd,
    totalRequests: items.length,
    dailyUsage: Array.from(daily.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, value]) => ({ date, tokens: value.tokens, cost: value.cost })),
    modelUsage: Array.from(modelUsage.entries())
      .map(([model, tokens]) => ({ model, tokens }))
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 10),
  };
}
