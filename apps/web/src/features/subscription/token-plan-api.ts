import { useMemo } from "react";
import {
  invoicesApi,
  type CreateOrUpdateProfileBody,
  type ListInvoiceablePeriodsQuery,
  type ListInvoiceablePurchasesQuery,
  type ListInvoicesQuery,
  type SubmitInvoiceBody,
  type SubmitPeriodInvoiceBody,
} from "@/features/billing/api/invoices-api";
import { api } from "@/lib/api-client";
import { useTokenPlanContext } from "@/features/subscription/token-plan-context";
import type { ApiKey, Order, PaginatedResult } from "@ruidong/shared";

const TOKEN_PLAN_ORDER_PAGE_SIZE = 100;

function scopedOptions(tenantId: string) {
  return { tenantId };
}

function productQuery(productId: string) {
  return `productId=${encodeURIComponent(productId)}`;
}

export function createTokenPlanApi(tenantId: string) {
  const scoped = scopedOptions(tenantId);

  return {
    tenantId,
    orders: {
      async listAllSubscriptionOrders(pageSize = TOKEN_PLAN_ORDER_PAGE_SIZE): Promise<Order[]> {
        const first = await api.get<PaginatedResult<Order>>(
          `/payment/orders?page=1&pageSize=${pageSize}&orderType=SUBSCRIPTION`,
          scoped,
        );
        const items = [...(first.items ?? [])];
        const totalPages = first.totalPages ?? Math.max(1, Math.ceil(first.total / first.pageSize));
        for (let page = 2; page <= totalPages; page += 1) {
          const next = await api.get<PaginatedResult<Order>>(
            `/payment/orders?page=${page}&pageSize=${pageSize}&orderType=SUBSCRIPTION`,
            scoped,
          );
          items.push(...(next.items ?? []));
        }
        return items;
      },
    },
    billing: {
      getCurrentSubscription: <T>(productId: string) =>
        api.get<T>(`/billing/current-subscription?${productQuery(productId)}`, scoped),
      getCredits: <T>(productId: string) =>
        api.get<T>(`/billing/credits?${productQuery(productId)}`, scoped),
      getPlanPromotions: <T>(productId: string) =>
        api.get<T>(`/billing/plans/promotions?${productQuery(productId)}`, scoped),
      listCodingPlanEntitlements: <T>(productId: string) =>
        api.get<T[]>(`/billing/coding-plan/entitlements?${productQuery(productId)}`, scoped),
      revealCodingPlanProviderKey: <T>(entitlementId: string, productId: string) =>
        api.get<T>(
          `/billing/coding-plan/entitlements/${encodeURIComponent(entitlementId)}/upstream-key?${productQuery(productId)}`,
          scoped,
        ),
      getCodingPlanUsageTrend: <T>(entitlementId: string, query: URLSearchParams) =>
        api.get<T>(
          `/billing/coding-plan/entitlements/${encodeURIComponent(entitlementId)}/usage-trend?${query.toString()}`,
          scoped,
        ),
    },
    invoices: {
      listProfiles: () => invoicesApi.listProfiles(tenantId),
      createProfile: (body: CreateOrUpdateProfileBody) =>
        invoicesApi.createProfile(body, tenantId),
      updateProfile: (id: string, body: Partial<CreateOrUpdateProfileBody>) =>
        invoicesApi.updateProfile(id, body, tenantId),
      deleteProfile: (id: string) => invoicesApi.deleteProfile(id, tenantId),
      listInvoiceablePurchases: (query?: ListInvoiceablePurchasesQuery) =>
        invoicesApi.listInvoiceablePurchases(query, tenantId),
      listInvoiceablePeriods: (query?: ListInvoiceablePeriodsQuery) =>
        invoicesApi.listInvoiceablePeriods(query, tenantId),
      submitApplication: (body: SubmitInvoiceBody) =>
        invoicesApi.submitApplication(body, tenantId),
      submitPeriodApplication: (body: SubmitPeriodInvoiceBody) =>
        invoicesApi.submitPeriodApplication(body, tenantId),
      listApplications: (query?: ListInvoicesQuery) =>
        invoicesApi.listApplications(query, tenantId),
      listAllApplications: (query?: Omit<ListInvoicesQuery, "page" | "pageSize">) =>
        invoicesApi.listAllApplications(query, tenantId),
      getApplicationDetail: (id: string) => invoicesApi.getApplicationDetail(id, tenantId),
      cancelApplication: (id: string) => invoicesApi.cancelApplication(id, tenantId),
      downloadPdf: (id: string, fallbackName?: string) =>
        invoicesApi.downloadPdf(id, tenantId, fallbackName),
    },
    keys: {
      listByEntitlement: (entitlementId: string, productId: string) =>
        api.get<ApiKey[]>(
          `/token-plan/entitlements/${encodeURIComponent(entitlementId)}/api-keys?${productQuery(productId)}`,
          scoped,
        ),
      createForEntitlement: <T>(entitlementId: string, body: unknown) =>
        api.post<T>(`/token-plan/entitlements/${encodeURIComponent(entitlementId)}/api-keys`, body, scoped),
      reveal: (keyId: string) =>
        api.get<{ plainKey: string }>(`/token-plan/api-keys/${encodeURIComponent(keyId)}/reveal`, scoped),
      toggle: (keyId: string, isActive: boolean) =>
        api.patch<ApiKey>(`/token-plan/api-keys/${encodeURIComponent(keyId)}/toggle`, { isActive }, scoped),
      delete: (keyId: string) =>
        api.delete<null>(`/token-plan/api-keys/${encodeURIComponent(keyId)}`, scoped),
    },
    payment: {
      createOrder: <T>(body: unknown) => api.post<T>("/payment/create", body, scoped),
    },
  };
}

export type TokenPlanApi = ReturnType<typeof createTokenPlanApi>;

export function useTokenPlanApi(): TokenPlanApi | null {
  const { tenantId } = useTokenPlanContext();
  return useMemo(() => (tenantId ? createTokenPlanApi(tenantId) : null), [tenantId]);
}
