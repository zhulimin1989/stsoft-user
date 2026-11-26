import { api } from "@/lib/api-client";
import type {
  InvoiceApplication,
  InvoiceApplicationStatus,
  InvoiceApplicationsListResult,
  InvoiceLineDescription,
  InvoiceProfile,
  InvoiceProfileKind,
  InvoiceType,
  InvoiceablePeriod,
  InvoiceablePurchase,
} from "@ruidong/shared";

export interface CreateOrUpdateProfileBody {
  kind: InvoiceProfileKind;
  invoiceType: InvoiceType;
  title: string;
  taxNo?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  registeredAddress?: string | null;
  registeredPhone?: string | null;
  recipientName?: string | null;
  recipientEmail?: string | null;
  recipientPhone?: string | null;
  recipientAddress?: string | null;
  isDefault?: boolean;
}

export interface SubmitInvoiceItemInput {
  orderId: string;
  description?: InvoiceLineDescription;
  poNumber?: string | null;
  serviceStart?: string | null;
  serviceEnd?: string | null;
}

export interface SubmitInvoiceBody {
  profileId: string;
  items: SubmitInvoiceItemInput[];
  idempotencyKey: string;
}

export interface ListInvoiceablePeriodsQuery {
  year?: number;
  month?: number;
  description?: InvoiceLineDescription;
}

export interface ListInvoiceablePurchasesQuery {
  description?: InvoiceLineDescription;
}

export interface SubmitPeriodInvoiceBody {
  profileId: string;
  period: string;
  idempotencyKey: string;
  description?: InvoiceLineDescription;
  poNumber?: string | null;
}

export interface ListInvoicesQuery {
  status?: InvoiceApplicationStatus;
  description?: InvoiceLineDescription;
  page?: number;
  pageSize?: number;
}

export function randomIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `inv-${crypto.randomUUID()}`;
  }
  return `inv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// 可选 tenantId：TokenPlan 账单/发票页显式寻址个人工作区（TokenPlan 订单/发票均归属个人 tenant），
// 不传则沿用当前工作区（个人 credit-details 等页零变化）。透传为 X-Tenant-Id override，BFF 仍校验成员权限。
export const invoicesApi = {
  listProfiles: (tenantId?: string) =>
    api.get<InvoiceProfile[]>("/billing/invoice-profiles", { tenantId }),

  createProfile: (body: CreateOrUpdateProfileBody, tenantId?: string) =>
    api.post<InvoiceProfile>("/billing/invoice-profiles", body, { tenantId }),

  updateProfile: (id: string, body: Partial<CreateOrUpdateProfileBody>, tenantId?: string) =>
    api.put<InvoiceProfile>(`/billing/invoice-profiles/${encodeURIComponent(id)}`, body, { tenantId }),

  deleteProfile: (id: string, tenantId?: string) =>
    api.delete<{ ok: true }>(`/billing/invoice-profiles/${encodeURIComponent(id)}`, { tenantId }),

  listInvoiceablePurchases: (query?: ListInvoiceablePurchasesQuery, tenantId?: string) => {
    const params = new URLSearchParams();
    if (query?.description) params.set("description", query.description);
    const qs = params.toString();
    return api.get<InvoiceablePurchase[]>(
      qs ? `/billing/invoiceable-purchases?${qs}` : "/billing/invoiceable-purchases",
      { tenantId },
    );
  },

  listInvoiceablePeriods: (query?: ListInvoiceablePeriodsQuery, tenantId?: string) => {
    const params = new URLSearchParams();
    if (query?.year) params.set("year", String(query.year));
    if (query?.month) params.set("month", String(query.month));
    if (query?.description) params.set("description", query.description);
    const qs = params.toString();
    return api.get<InvoiceablePeriod[]>(
      qs ? `/billing/invoiceable-periods?${qs}` : "/billing/invoiceable-periods",
      { tenantId },
    );
  },

  submitApplication: (body: SubmitInvoiceBody, tenantId?: string) =>
    api.post<InvoiceApplication>("/billing/invoices", body, { tenantId }),

  submitPeriodApplication: (body: SubmitPeriodInvoiceBody, tenantId?: string) =>
    api.post<InvoiceApplication>("/billing/invoices/periods", body, { tenantId }),

  listApplications: (query?: ListInvoicesQuery, tenantId?: string) => {
    const params = new URLSearchParams();
    if (query?.status) params.set("status", query.status);
    if (query?.description) params.set("description", query.description);
    if (query?.page) params.set("page", String(query.page));
    if (query?.pageSize) params.set("pageSize", String(query.pageSize));
    const qs = params.toString();
    return api.get<InvoiceApplicationsListResult>(
      qs ? `/billing/invoices?${qs}` : "/billing/invoices",
      { tenantId },
    );
  },

  listAllApplications: async (query?: Omit<ListInvoicesQuery, "page" | "pageSize">, tenantId?: string) => {
    const pageSize = 100;
    const first = await invoicesApi.listApplications({ ...query, page: 1, pageSize }, tenantId);
    const items = [...first.items];
    const totalPages = first.totalPages ?? Math.max(1, Math.ceil(first.total / first.pageSize));
    for (let page = 2; page <= totalPages; page += 1) {
      const next = await invoicesApi.listApplications({ ...query, page, pageSize }, tenantId);
      items.push(...next.items);
    }
    return items;
  },

  getApplicationDetail: (id: string, tenantId?: string) =>
    api.get<InvoiceApplication>(`/billing/invoices/${encodeURIComponent(id)}`, { tenantId }),

  cancelApplication: (id: string, tenantId?: string) =>
    api.post<InvoiceApplication>(`/billing/invoices/${encodeURIComponent(id)}/cancel`, undefined, { tenantId }),

  /**
   * 下载发票 PDF：走后端流式端点(服务端 header 鉴权读对象后代理下发),
   * 不再让浏览器直连对象存储 —— AWS 中国区 S3 拒绝 presigned URL(401 UnauthorizedAccess)。
   */
  downloadPdf: async (id: string, tenantId?: string, fallbackName?: string) => {
    const { blob, filename } = await api.getBlob(
      `/billing/invoices/${encodeURIComponent(id)}/pdf/content`,
      { tenantId },
    );
    triggerBrowserDownload(blob, filename || fallbackName || `invoice-${id}.pdf`);
  },
};

/** 用 Blob 触发浏览器"另存为"下载。 */
function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 延迟释放,避免部分浏览器在点击尚未真正开始下载时就回收 URL。
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
