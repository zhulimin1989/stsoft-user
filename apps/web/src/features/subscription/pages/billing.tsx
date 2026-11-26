import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { RefreshCw, ReceiptText, X } from "lucide-react";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { randomIdempotencyKey, type CreateOrUpdateProfileBody } from "@/features/billing/api/invoices-api";
import { ObtainInvoiceDialog } from "@/features/billing/components/obtain-invoice-dialog";
import {
  TOKEN_PLAN_INVOICE_DESCRIPTION,
  buildInvoiceApplicationMap,
  buildInvoicePurchaseMap,
} from "@/features/billing/invoice-scope";
import { isInvoicePdfDownloadable } from "@/features/billing/invoice-pdf";
import { isDomesticDeployment } from "@/features/auth/auth-config";
import { useTokenPlanApi, type TokenPlanApi } from "@/features/subscription/token-plan-api";
import { useTokenPlanContext } from "@/features/subscription/token-plan-context";
import { useAuth } from "@/hooks/use-auth";
import {
  resolveCurrentTokenPlanProduct,
  resolveCurrentTokenPlanResaleProduct,
  type BillingProduct,
} from "@/lib/product-context";
import { formatCents, formatDateTime } from "@/features/subscription/subscription-utils";
import type {
  InvoiceApplication,
  InvoiceProfile,
  InvoiceablePurchase,
  Order,
} from "@ruidong/shared";
import { OrderStatus } from "@ruidong/shared";

interface BillingRow {
  order: Order;
  product: BillingProduct;
  groupLabel: string;
  application: InvoiceApplication | null;
  purchase: InvoiceablePurchase | null;
}

function orderDate(order: Order) {
  return order.paidAt ?? order.createdAt;
}

function isVisibleBillingOrder(
  order: Order,
  application: InvoiceApplication | null,
  purchase: InvoiceablePurchase | null,
) {
  if (application) return true;
  if (purchase && purchase.invoiceableCents > 0) return true;
  return [OrderStatus.COMPLETED, OrderStatus.REFUNDED].includes(order.status);
}

const PAYMENT_STATUS_LABEL_KEYS: Record<OrderStatus, string> = {
  [OrderStatus.PENDING]: "pending",
  [OrderStatus.PAID]: "paid",
  [OrderStatus.FULFILLING]: "paid",
  [OrderStatus.COMPLETED]: "paid",
  [OrderStatus.EXPIRED]: "expired",
  [OrderStatus.CANCELLED]: "canceled",
  [OrderStatus.FAILED]: "failed",
  [OrderStatus.REFUNDING]: "refunding",
  [OrderStatus.REFUNDED]: "refunded",
  [OrderStatus.REFUND_FAILED]: "refundFailed",
};

function paymentStatusLabel(order: Pick<Order, "status">, t: (key: string) => string) {
  return t(`tokenPlan.billingPage.paymentStatus.${PAYMENT_STATUS_LABEL_KEYS[order.status]}`);
}

function orderValidityLabel(order: Pick<Order, "billingPeriod">, t: (key: string) => string) {
  if (order.billingPeriod === "monthly") return t("tokenPlan.billingPage.validity.monthly");
  if (order.billingPeriod === "quarterly") return t("tokenPlan.billingPage.validity.quarterly");
  if (order.billingPeriod === "yearly") return t("tokenPlan.billingPage.validity.yearly");
  return "-";
}

function emptyInvoiceProfileForm(defaultEmail?: string | null): CreateOrUpdateProfileBody {
  return {
    kind: "ENTERPRISE",
    invoiceType: "VAT_NORMAL",
    title: "",
    taxNo: "",
    bankName: "",
    bankAccount: "",
    registeredAddress: "",
    registeredPhone: "",
    recipientName: "",
    recipientEmail: defaultEmail ?? "",
    recipientPhone: "",
    recipientAddress: "",
    isDefault: true,
  };
}

function invoiceProfileToForm(profile: InvoiceProfile | null, defaultEmail?: string | null): CreateOrUpdateProfileBody {
  if (!profile) return emptyInvoiceProfileForm(defaultEmail);
  return {
    kind: profile.kind,
    invoiceType: profile.invoiceType === "COMMERCIAL_HK" ? "VAT_NORMAL" : profile.invoiceType,
    title: profile.title,
    taxNo: profile.taxNo ?? "",
    bankName: profile.bankName ?? "",
    bankAccount: profile.bankAccount ?? "",
    registeredAddress: profile.registeredAddress ?? "",
    registeredPhone: profile.registeredPhone ?? "",
    recipientName: profile.recipientName ?? "",
    recipientEmail: profile.recipientEmail ?? defaultEmail ?? "",
    recipientPhone: profile.recipientPhone ?? "",
    recipientAddress: profile.recipientAddress ?? "",
    isDefault: true,
  };
}

function normalizeInvoiceProfileForm(form: CreateOrUpdateProfileBody): CreateOrUpdateProfileBody {
  const trimNullable = (value: string | null | undefined) => {
    const text = String(value ?? "").trim();
    return text ? text : null;
  };
  const normalized = {
    ...form,
    title: form.title.trim(),
    taxNo: trimNullable(form.taxNo),
    bankName: trimNullable(form.bankName),
    bankAccount: trimNullable(form.bankAccount),
    registeredAddress: trimNullable(form.registeredAddress),
    registeredPhone: trimNullable(form.registeredPhone),
    recipientName: trimNullable(form.recipientName),
    recipientEmail: trimNullable(form.recipientEmail),
    recipientPhone: trimNullable(form.recipientPhone),
    recipientAddress: trimNullable(form.recipientAddress),
    isDefault: true,
  };
  if (normalized.kind === "PERSONAL") {
    return {
      ...normalized,
      invoiceType: "VAT_NORMAL",
      taxNo: null,
      bankName: null,
      bankAccount: null,
      registeredAddress: null,
      registeredPhone: null,
    };
  }
  return normalized;
}

export default function TokenPlanBillingPage() {
  const { t } = useTranslation();
  const { loading: contextLoading, error: contextError } = useTokenPlanContext();
  const tokenPlanApi = useTokenPlanApi();

  if (contextLoading) {
    return (
      <ConsolePage title={t("tokenPlan.billingPage.title")} description={t("tokenPlan.billingPage.description")}>
        <p className="py-10 text-center text-sm text-[#6B7280]">{t("common.loading")}</p>
      </ConsolePage>
    );
  }
  if (!tokenPlanApi) {
    return (
      <ConsolePage title={t("tokenPlan.billingPage.title")} description={t("tokenPlan.billingPage.description")}>
        <SectionPanel title={t("tokenPlan.invoicesPage.tokenPlanAccountTitle")}>
          <p className="py-10 text-center text-sm text-[#6B7280]">
            {contextError || t("tokenPlan.invoicesPage.tokenPlanAccountMissing")}
          </p>
        </SectionPanel>
      </ConsolePage>
    );
  }
  return <TokenPlanBillingOrdersPage tokenPlanApi={tokenPlanApi} />;
}

function TokenPlanBillingOrdersPage({ tokenPlanApi }: { tokenPlanApi: TokenPlanApi }) {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";
  const useDomesticInvoiceDialog = isDomesticDeployment();
  const [rows, setRows] = useState<BillingRow[]>([]);
  const [invoiceTarget, setInvoiceTarget] = useState<BillingRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [raytoneProduct, vendorProduct] = await Promise.all([
        resolveCurrentTokenPlanProduct(),
        resolveCurrentTokenPlanResaleProduct(),
      ]);
      const products = [
        raytoneProduct ? { product: raytoneProduct, groupLabel: t("tokenPlan.groups.raytone") } : null,
        vendorProduct ? { product: vendorProduct, groupLabel: t("tokenPlan.groups.vendor") } : null,
      ].filter(Boolean) as Array<{ product: BillingProduct; groupLabel: string }>;
      const productById = new Map(products.map((item) => [item.product.id, item]));

      const [orders, applications, purchases] = await Promise.all([
        tokenPlanApi.orders.listAllSubscriptionOrders(),
        tokenPlanApi.invoices.listAllApplications({ description: TOKEN_PLAN_INVOICE_DESCRIPTION }),
        tokenPlanApi.invoices.listInvoiceablePurchases({ description: TOKEN_PLAN_INVOICE_DESCRIPTION }),
      ]);
      const applicationByOrderId = buildInvoiceApplicationMap(applications, TOKEN_PLAN_INVOICE_DESCRIPTION);
      const purchaseByOrderId = buildInvoicePurchaseMap(purchases, TOKEN_PLAN_INVOICE_DESCRIPTION);
      const nextRows = orders
        .map((order) => {
          const matched = order.productId ? productById.get(order.productId) : null;
          const application = applicationByOrderId.get(order.id) ?? null;
          const purchase = purchaseByOrderId.get(order.id) ?? null;
          return matched && isVisibleBillingOrder(order, application, purchase)
            ? {
              order,
              product: matched.product,
              groupLabel: matched.groupLabel,
              application,
              purchase,
            }
            : null;
        })
        .filter(Boolean) as BillingRow[];

      nextRows.sort((a, b) => new Date(orderDate(b.order)).getTime() - new Date(orderDate(a.order)).getTime());
      setRows(nextRows);
    } catch (err) {
      setRows([]);
      setError(err instanceof Error ? err.message : t("subscription.errors.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t, tokenPlanApi, useDomesticInvoiceDialog]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleDownload(app: InvoiceApplication) {
    try {
      await tokenPlanApi.invoices.downloadPdf(app.id, `${app.applicationNo}.pdf`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"));
    }
  }

  return (
    <ConsolePage
      title={t("tokenPlan.billingPage.title")}
      description={t("tokenPlan.billingPage.description")}
      actions={
        <button type="button" className="api-btn" onClick={loadData}>
          <RefreshCw className="h-3.5 w-3.5" />
          {t("common.refresh")}
        </button>
      }
    >
      {error ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {error}
        </div>
      ) : null}

      <SectionPanel title={t("tokenPlan.billingPage.ordersTitle")}>
        {loading ? (
          <p className="py-10 text-center text-sm text-[#6B7280]">{t("common.loading")}</p>
        ) : (
          <div className="overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/45">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="border-b border-[#E7E1D7] bg-[#F8F6F1]/80 text-xs font-semibold text-[#6B7280]">
                  <tr>
                    <th className="px-4 py-3">{t("tokenPlan.billingPage.columns.date")}</th>
                    <th className="px-4 py-3">{t("tokenPlan.billingPage.columns.product")}</th>
                    <th className="px-4 py-3">{t("tokenPlan.billingPage.columns.validity")}</th>
                    <th className="px-4 py-3">{t("tokenPlan.billingPage.columns.total")}</th>
                    <th className="px-4 py-3">{t("tokenPlan.billingPage.columns.paymentStatus")}</th>
                    <th className="px-4 py-3 text-right">{t("tokenPlan.billingPage.columns.action")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDE6DA]">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-sm text-[#6B7280]">
                        {t("tokenPlan.billingPage.empty")}
                      </td>
                    </tr>
                  ) : (
                    rows.map((row) => (
                      <tr key={row.order.id} className="hover:bg-[#F8F6F1]/70">
                        <td className="px-4 py-3 text-[#2A2F3A]">
                          {formatDateTime(orderDate(row.order), locale, "-")}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#EEF0F3] text-[#0E2A47]">
                              <ReceiptText className="h-4 w-4" />
                            </span>
                            <span>
                              <span className="block text-sm font-medium text-[#2A2F3A]">{row.product.name}</span>
                              <span className="block text-xs text-[#8B94A3]">{row.groupLabel}</span>
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-[#6B7280]">{orderValidityLabel(row.order, t)}</td>
                        <td className="px-4 py-3 font-semibold text-[#2A2F3A]">{formatCents(row.order.amountCents)}</td>
                        <td className="px-4 py-3 text-[#6B7280]">{paymentStatusLabel(row.order, t)}</td>
                        <td className="px-4 py-3 text-right">
                          <TokenPlanBillingInvoiceAction
                            order={row.order}
                            application={row.application}
                            purchase={row.purchase}
                            onApply={() => setInvoiceTarget(row)}
                            onDownload={handleDownload}
                            t={t}
                          />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </SectionPanel>
      {useDomesticInvoiceDialog ? (
        <TokenPlanInvoiceDialog
          open={!!invoiceTarget}
          row={invoiceTarget}
          tokenPlanApi={tokenPlanApi}
          onOpenChange={(open) => {
            if (!open) setInvoiceTarget(null);
          }}
          onSubmitted={() => {
            setInvoiceTarget(null);
            void loadData();
          }}
        />
      ) : (
        <ObtainInvoiceDialog
          open={!!invoiceTarget}
          tenantId={tokenPlanApi.tenantId}
          onOpenChange={(open) => {
            if (!open) setInvoiceTarget(null);
          }}
          purchase={invoiceTarget?.purchase ?? null}
          onSubmitted={() => {
            setInvoiceTarget(null);
            void loadData();
          }}
        />
      )}
    </ConsolePage>
  );
}

function TokenPlanBillingInvoiceAction({
  order,
  application,
  purchase,
  onApply,
  onDownload,
  t,
}: {
  order: Order;
  application: InvoiceApplication | null;
  purchase: InvoiceablePurchase | null;
  onApply: () => void;
  onDownload: (app: InvoiceApplication) => void;
  t: (key: string) => string;
}) {
  const linkCls = "text-sm font-medium text-[#0E2A47] hover:underline";
  if (application) {
    if (application.status === "ISSUED") {
      if (!isInvoicePdfDownloadable(application)) {
        return <span className="text-[#8B94A3]">{t("creditDetails.invoices.actions.invoiceIssued")}</span>;
      }
      return (
        <button type="button" className={linkCls} onClick={() => onDownload(application)}>
          {t("creditDetails.invoices.actions.download")}
        </button>
      );
    }
    if (application.status === "PENDING_REVIEW" || application.status === "APPROVED_ISSUING") {
      return <span className="text-[#8B94A3]">{t("creditDetails.invoices.actions.inReview")}</span>;
    }
    return <span className="text-[#8B94A3]">{t(`creditDetails.invoices.status.${application.status}`)}</span>;
  }

  if (purchase && purchase.invoiceableCents > 0) {
    return (
      <button type="button" className={linkCls} onClick={onApply}>
        {t("tokenPlan.billingPage.invoiceAction")}
      </button>
    );
  }

  if (order.status !== OrderStatus.COMPLETED) {
    return <span className="text-[#8B94A3]">-</span>;
  }

  return <span className="text-[#8B94A3]">-</span>;
}

function TokenPlanInvoiceDialog({
  open,
  row,
  tokenPlanApi,
  onOpenChange,
  onSubmitted,
}: {
  open: boolean;
  row: BillingRow | null;
  tokenPlanApi: TokenPlanApi;
  onOpenChange: (open: boolean) => void;
  onSubmitted: () => void;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const purchase = row?.purchase ?? null;
  const [selectedProfileId, setSelectedProfileId] = useState("");
  const [profileForm, setProfileForm] = useState<CreateOrUpdateProfileBody>(() => emptyInvoiceProfileForm(user?.email));
  const [loadingProfiles, setLoadingProfiles] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const idempotencyKey = useMemo(
    () => randomIdempotencyKey(),
    [open, purchase?.orderId],
  );

  const loadProfiles = useCallback(async () => {
    setLoadingProfiles(true);
    try {
      const list = await tokenPlanApi.invoices.listProfiles();
      setSelectedProfileId((current) => {
        if (current && list.some((profile) => profile.id === current)) {
          const selected = list.find((profile) => profile.id === current) ?? null;
          setProfileForm(invoiceProfileToForm(selected, user?.email));
          return current;
        }
        const defaultProfile = list.find((profile) => profile.isDefault) ?? list[0] ?? null;
        setProfileForm(invoiceProfileToForm(defaultProfile, user?.email));
        return defaultProfile?.id ?? "";
      });
      return list;
    } finally {
      setLoadingProfiles(false);
    }
  }, [tokenPlanApi, user?.email]);

  useEffect(() => {
    if (!open) return;
    setSelectedProfileId("");
    setProfileForm(emptyInvoiceProfileForm(user?.email));
    loadProfiles()
      .then((list) => {
        if (list.length === 0) setProfileForm(emptyInvoiceProfileForm(user?.email));
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"));
      });
  }, [open, loadProfiles, t, user?.email]);

  function updateProfileForm<K extends keyof CreateOrUpdateProfileBody>(
    key: K,
    value: CreateOrUpdateProfileBody[K],
  ) {
    setProfileForm((current) => ({ ...current, [key]: value }));
  }

  function validateProfileForm() {
    if (!profileForm.title.trim()) {
      toast.error(t("creditDetails.invoices.errors.titleRequired"));
      return false;
    }
    if (profileForm.kind === "ENTERPRISE" && !String(profileForm.taxNo ?? "").trim()) {
      toast.error(t("creditDetails.invoices.errors.taxNoRequired"));
      return false;
    }
    if (!String(profileForm.recipientEmail ?? "").trim()) {
      toast.error(t("creditDetails.invoices.errors.emailRequired"));
      return false;
    }
    return true;
  }

  async function handleSubmit() {
    if (!purchase || !validateProfileForm()) return;
    setSubmitting(true);
    try {
      const payload = normalizeInvoiceProfileForm(profileForm);
      const savedProfile = selectedProfileId
        ? await tokenPlanApi.invoices.updateProfile(selectedProfileId, payload)
        : await tokenPlanApi.invoices.createProfile(payload);
      await tokenPlanApi.invoices.submitApplication({
        profileId: savedProfile.id,
        items: [{
          orderId: purchase.orderId,
          description: TOKEN_PLAN_INVOICE_DESCRIPTION,
          poNumber: null,
        }],
        idempotencyKey,
      });
      toast.success(t("creditDetails.invoices.toast.submitSuccess"));
      onSubmitted();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("creditDetails.invoices.errors.submitFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  const invoiceableCents = purchase?.invoiceableCents ?? 0;
  const canSubmit = !!purchase && invoiceableCents > 0 && !loadingProfiles;

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => (!submitting ? onOpenChange(nextOpen) : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto rounded-2xl p-0">
        <DialogHeader className="mb-0 flex flex-row items-start justify-between px-6 pt-6">
          <DialogTitle className="text-base">{t("tokenPlan.billingPage.invoiceDialog.title")}</DialogTitle>
          <button
            type="button"
            className="rounded-full p-1 text-[#2A2F3A] transition-colors hover:bg-[#F3F4F6]"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
            aria-label={t("tokenPlan.billingPage.invoiceDialog.close")}
          >
            <X className="h-5 w-5" />
          </button>
        </DialogHeader>

        <div className="space-y-5 px-6 pb-6 pt-4">
          {loadingProfiles ? (
            <div className="rounded-lg border border-dashed border-[#E0D8CA] px-4 py-6 text-center text-sm text-[#6B7280]">
              {t("common.loading")}
            </div>
          ) : (
            <div className="space-y-4">
              <TokenPlanRadioField<CreateOrUpdateProfileBody["kind"]>
                label="抬头类型"
                name="tokenplan-invoice-profile-kind"
                value={profileForm.kind}
                options={[
                  { value: "ENTERPRISE", label: "企业" },
                  { value: "PERSONAL", label: "个人" },
                ]}
                onChange={(value) => updateProfileForm("kind", value)}
              />

              {profileForm.kind === "ENTERPRISE" ? (
                <TokenPlanRadioField<CreateOrUpdateProfileBody["invoiceType"]>
                  label="发票类型"
                  name="tokenplan-invoice-type"
                  value={profileForm.invoiceType}
                  options={[
                    { value: "VAT_NORMAL", label: "增值税普通发票" },
                    { value: "VAT_SPECIAL", label: "增值税专用发票" },
                  ]}
                  onChange={(value) => updateProfileForm("invoiceType", value)}
                />
              ) : null}

              <TokenPlanInvoiceField label="发票抬头" required>
                <Input
                  value={profileForm.title}
                  onChange={(event) => updateProfileForm("title", event.target.value)}
                  maxLength={200}
                />
              </TokenPlanInvoiceField>

              {profileForm.kind === "ENTERPRISE" ? (
                <>
                  <TokenPlanInvoiceField label="纳税人识别号" required>
                    <Input
                      value={profileForm.taxNo ?? ""}
                      onChange={(event) => updateProfileForm("taxNo", event.target.value)}
                      maxLength={64}
                    />
                  </TokenPlanInvoiceField>
                  <TokenPlanInvoiceField label="基本开户银行">
                    <Input
                      value={profileForm.bankName ?? ""}
                      onChange={(event) => updateProfileForm("bankName", event.target.value)}
                      maxLength={120}
                    />
                  </TokenPlanInvoiceField>
                  <TokenPlanInvoiceField label="基本开户账号">
                    <Input
                      value={profileForm.bankAccount ?? ""}
                      onChange={(event) => updateProfileForm("bankAccount", event.target.value)}
                      maxLength={64}
                    />
                  </TokenPlanInvoiceField>
                  <TokenPlanInvoiceField label="企业注册地址">
                    <Input
                      value={profileForm.registeredAddress ?? ""}
                      onChange={(event) => updateProfileForm("registeredAddress", event.target.value)}
                      maxLength={400}
                    />
                  </TokenPlanInvoiceField>
                  <TokenPlanInvoiceField label="企业注册电话">
                    <Input
                      value={profileForm.registeredPhone ?? ""}
                      onChange={(event) => updateProfileForm("registeredPhone", event.target.value)}
                      maxLength={40}
                    />
                  </TokenPlanInvoiceField>
                </>
              ) : null}

              <TokenPlanInvoiceField label="发票接收邮箱" required>
                <Input
                  type="email"
                  value={profileForm.recipientEmail ?? ""}
                  onChange={(event) => updateProfileForm("recipientEmail", event.target.value)}
                  maxLength={120}
                />
              </TokenPlanInvoiceField>
            </div>
          )}

          <DialogFooter className="mt-0">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
              {t("tokenPlan.billingPage.invoiceDialog.cancel")}
            </Button>
            <Button type="button" onClick={handleSubmit} disabled={submitting || !canSubmit}>
              {submitting
                ? t("creditDetails.invoices.obtainDialog.submitting")
                : t("tokenPlan.billingPage.invoiceDialog.submit")}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TokenPlanRadioField<T extends string>({
  label,
  name,
  options,
  value,
  onChange,
}: {
  label: string;
  name: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="text-xs font-semibold text-[#6B7280]">{label}</div>
      <div className="flex flex-wrap items-center gap-6">
        {options.map((option) => (
          <label key={option.value} className="inline-flex items-center gap-2 text-sm font-medium text-[#0E2A47]">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="h-4 w-4 accent-[#1E5BFF]"
            />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  );
}

function TokenPlanInvoiceField({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-xs font-semibold text-[#6B7280]">
        {required ? <span className="mr-1 text-red-500">*</span> : null}
        {label}
      </span>
      {children}
    </label>
  );
}
