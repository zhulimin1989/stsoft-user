import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { FileText, RefreshCw } from "lucide-react";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { InvoiceApplicationDetailDialog } from "@/features/billing/components/invoice-application-detail-dialog";
import {
  TOKEN_PLAN_INVOICE_DESCRIPTION,
  invoiceApplicationMatchesDescription,
} from "@/features/billing/invoice-scope";
import { isInvoicePdfDownloadable } from "@/features/billing/invoice-pdf";
import { useTokenPlanApi, type TokenPlanApi } from "@/features/subscription/token-plan-api";
import { useTokenPlanContext } from "@/features/subscription/token-plan-context";
import { formatCurrencyCents } from "@/lib/format";
import { formatDateTime } from "@/features/subscription/subscription-utils";
import type { InvoiceApplication } from "@ruidong/shared";

// TokenPlan 发票归属独立 personal scope；页面不读取 API 控制台的当前 workspace。
export default function TokenPlanInvoicesPage() {
  const { t } = useTranslation();
  const { loading: contextLoading, error: contextError } = useTokenPlanContext();
  const tokenPlanApi = useTokenPlanApi();

  if (contextLoading) {
    return (
      <ConsolePage title={t("tokenPlan.invoicesPage.title")} description={t("tokenPlan.invoicesPage.description")}>
        <p className="py-10 text-center text-sm text-[#6B7280]">{t("common.loading")}</p>
      </ConsolePage>
    );
  }
  if (!tokenPlanApi) {
    return (
      <ConsolePage title={t("tokenPlan.invoicesPage.title")} description={t("tokenPlan.invoicesPage.description")}>
        <SectionPanel title={t("tokenPlan.invoicesPage.tokenPlanAccountTitle")}>
          <p className="py-10 text-center text-sm text-[#6B7280]">
            {contextError || t("tokenPlan.invoicesPage.tokenPlanAccountMissing")}
          </p>
        </SectionPanel>
      </ConsolePage>
    );
  }
  return <TokenPlanInvoiceOrdersPage tokenPlanApi={tokenPlanApi} />;
}

type LoadDataOptions = {
  silent?: boolean;
};

function TokenPlanInvoiceOrdersPage({ tokenPlanApi }: { tokenPlanApi: TokenPlanApi }) {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";
  const [applications, setApplications] = useState<InvoiceApplication[]>([]);
  const [detailAppId, setDetailAppId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async (options: LoadDataOptions = {}) => {
    const silent = options.silent === true;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const appsRes = await tokenPlanApi.invoices.listAllApplications({ description: TOKEN_PLAN_INVOICE_DESCRIPTION });
      const scopedApplications = appsRes.filter((app) =>
        invoiceApplicationMatchesDescription(app, TOKEN_PLAN_INVOICE_DESCRIPTION),
      );
      const nextApplications = scopedApplications.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );

      setApplications(nextApplications);
    } catch (err) {
      if (!silent) {
        setApplications([]);
        setError(err instanceof Error ? err.message : t("subscription.errors.loadFailed"));
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [t, tokenPlanApi]);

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

  async function handleCancel(app: InvoiceApplication) {
    if (!window.confirm(t("creditDetails.invoices.history.cancelConfirm"))) return;
    setCancellingId(app.id);
    try {
      await tokenPlanApi.invoices.cancelApplication(app.id);
      toast.success(t("creditDetails.invoices.toast.cancelSuccess"));
      void loadData({ silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("creditDetails.invoices.errors.cancelFailed"));
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <ConsolePage
      title={t("tokenPlan.invoicesPage.title")}
      description={t("tokenPlan.invoicesPage.description")}
      actions={
        <button type="button" className="api-btn" onClick={() => void loadData()}>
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

      <SectionPanel title={t("tokenPlan.invoicesPage.recordsTitle")}>
        {loading ? (
          <p className="py-10 text-center text-sm text-[#6B7280]">{t("common.loading")}</p>
        ) : applications.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#E0D8CA] bg-white/45 px-4 py-10 text-center">
            <FileText className="mx-auto h-9 w-9 text-[#8B94A3]" />
            <p className="mt-3 text-sm font-semibold text-[#2A2F3A]">{t("tokenPlan.invoicesPage.emptyTitle")}</p>
            <p className="mt-1 text-xs leading-5 text-[#6B7280]">{t("tokenPlan.invoicesPage.emptyDescription")}</p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/45">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="border-b border-[#E7E1D7] bg-[#F8F6F1]/80 text-xs font-semibold text-[#6B7280]">
                  <tr>
                    <th className="px-4 py-3">{t("tokenPlan.invoicesPage.columns.date")}</th>
                    <th className="px-4 py-3">{t("tokenPlan.invoicesPage.columns.product")}</th>
                    <th className="px-4 py-3">{t("tokenPlan.invoicesPage.columns.amount")}</th>
                    <th className="px-4 py-3">{t("tokenPlan.invoicesPage.columns.status")}</th>
                    <th className="px-4 py-3 text-right">{t("tokenPlan.invoicesPage.columns.action")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDE6DA]">
                  {applications.map((application) => (
                    <tr key={application.id} className="hover:bg-[#F8F6F1]/70">
                      <td className="px-4 py-3 text-[#2A2F3A]">{formatDateTime(application.createdAt, locale, "-")}</td>
                      <td className="px-4 py-3 font-medium text-[#2A2F3A]">
                        {invoiceApplicationProductNames(application, t)}
                      </td>
                      <td className="px-4 py-3 font-semibold text-[#2A2F3A]">
                        {formatCurrencyCents(invoiceApplicationAmountCents(application), application.currency)}
                      </td>
                      <td className="px-4 py-3 text-[#6B7280]">
                        {t(`creditDetails.invoices.status.${application.status}`)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <TokenPlanInvoiceRecordAction
                          application={application}
                          cancelling={cancellingId === application.id}
                          onDownload={handleDownload}
                          onCancel={handleCancel}
                          onDetail={(app) => setDetailAppId(app.id)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </SectionPanel>

      <InvoiceApplicationDetailDialog
        open={!!detailAppId}
        applicationId={detailAppId}
        tenantId={tokenPlanApi.tenantId}
        onOpenChange={(open) => (!open ? setDetailAppId(null) : undefined)}
      />
    </ConsolePage>
  );
}

function invoiceApplicationTokenPlanItems(application: InvoiceApplication) {
  return application.items.filter((item) => item.description === TOKEN_PLAN_INVOICE_DESCRIPTION);
}

function invoiceApplicationProductNames(application: InvoiceApplication, t: (key: string) => string) {
  const names = Array.from(
    new Set(invoiceApplicationTokenPlanItems(application).map((item) => item.productName).filter(Boolean)),
  );
  return names.length > 0 ? names.join(" / ") : t("tokenPlan.invoicesPage.defaultProduct");
}

function invoiceApplicationAmountCents(application: InvoiceApplication) {
  const amountCents = invoiceApplicationTokenPlanItems(application).reduce(
    (total, item) => total + item.principalCents,
    0,
  );
  return amountCents > 0 ? amountCents : application.totalCents;
}

function TokenPlanInvoiceRecordAction({
  application,
  cancelling,
  onDownload,
  onCancel,
  onDetail,
}: {
  application: InvoiceApplication;
  cancelling: boolean;
  onDownload: (app: InvoiceApplication) => void;
  onCancel: (app: InvoiceApplication) => void;
  onDetail: (app: InvoiceApplication) => void;
}) {
  const { t } = useTranslation();
  const linkCls = "text-[#0E2A47] underline underline-offset-2 transition-colors hover:text-[#E8B464] disabled:opacity-50";
  const detailButton = (
    <button type="button" className={linkCls} onClick={() => onDetail(application)}>
      {t("creditDetails.invoices.history.actions.viewDetail")}
    </button>
  );

  if (application.status === "ISSUED") {
    return (
      <div className="flex items-center justify-end gap-2">
        {isInvoicePdfDownloadable(application) ? (
          <button type="button" className={linkCls} onClick={() => onDownload(application)}>
            {t("creditDetails.invoices.actions.download")}
          </button>
        ) : (
          <span className="text-muted-foreground">{t("creditDetails.invoices.actions.invoiceIssued")}</span>
        )}
        {detailButton}
      </div>
    );
  }

  if (application.status === "PENDING_REVIEW") {
    return (
      <div className="flex items-center justify-end gap-2">
        <span className="text-muted-foreground">{t("creditDetails.invoices.actions.inReview")}</span>
        <button type="button" className={linkCls} disabled={cancelling} onClick={() => onCancel(application)}>
          {t("creditDetails.invoices.history.actions.cancel")}
        </button>
        {detailButton}
      </div>
    );
  }

  if (application.status === "APPROVED_ISSUING") {
    return (
      <div className="flex items-center justify-end gap-2">
        <span className="text-muted-foreground">{t("creditDetails.invoices.actions.inReview")}</span>
        {detailButton}
      </div>
    );
  }

  if (application.status === "FAILED") {
    return (
      <div className="flex items-center justify-end gap-2">
        <span className="text-muted-foreground">{t("creditDetails.invoices.status.FAILED")}</span>
        {detailButton}
      </div>
    );
  }

  return detailButton;
}
