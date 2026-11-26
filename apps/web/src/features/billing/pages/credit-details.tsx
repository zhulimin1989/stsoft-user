import { useState, useEffect, useCallback, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { isDomesticDeployment } from "@/features/auth/auth-config";
import { invoicesApi } from "@/features/billing/api/invoices-api";
import {
  API_INVOICE_DESCRIPTION,
  buildInvoiceApplicationMap,
} from "@/features/billing/invoice-scope";
import { InvoiceCell } from "@/features/billing/components/invoice-cell";
import { ObtainInvoiceDialog } from "@/features/billing/components/obtain-invoice-dialog";
import { InvoiceApplicationDetailDialog } from "@/features/billing/components/invoice-application-detail-dialog";
import { api } from "@/lib/api-client";
import { formatCurrencyCents } from "@/lib/format";
import type {
  CreditDetailItem,
  CreditDetailsResult,
  CreditDetailStatus,
  InvoiceApplication,
  InvoiceablePurchase,
  PaginatedResult,
  VoucherDetailItem,
} from "@ruidong/shared";

type BadgeVariant = "default" | "success" | "warning" | "destructive" | "info" | "outline";
type DetailRecord = CreditDetailItem | VoucherDetailItem;
type CreditDetailsTab = "credits" | "vouchers";

const PAGE_SIZE = 20;
const TABS: CreditDetailsTab[] = ["credits", "vouchers"];

const statusVariants: Record<CreditDetailStatus, BadgeVariant> = {
  ACTIVE: "success",
  USED_UP: "outline",
  EXPIRED: "warning",
};

function formatDate(dateStr: string, locale: string) {
  return new Date(dateStr).toLocaleString(locale);
}

function referenceText(record: DetailRecord) {
  return (record.orderId || record.grantId).slice(0, 12);
}

function emptyPage<T>(): PaginatedResult<T> {
  return {
    items: [],
    total: 0,
    page: 1,
    pageSize: PAGE_SIZE,
    totalPages: 0,
  };
}

interface DetailTableProps<T extends DetailRecord> {
  result: PaginatedResult<T>;
  locale: string;
  loading: boolean;
  emptyText: string;
  voucher?: boolean;
  onPageChange: (page: number) => void;
  /** 额外「开票」列表头（仅充值明细 + 海外传入）。 */
  invoiceColumnHeader?: string;
  /** 额外「开票」列单元格渲染器。 */
  renderInvoiceCell?: (record: T) => ReactNode;
  detailText: (key: string, options?: Record<string, unknown>) => string;
}

function DetailTable<T extends DetailRecord>({
  result,
  locale,
  loading,
  emptyText,
  voucher = false,
  onPageChange,
  invoiceColumnHeader,
  renderInvoiceCell,
  detailText,
}: DetailTableProps<T>) {
  const { t } = useTranslation();
  const totalPages = Math.max(1, result.totalPages);
  const hasInvoiceCol = !!renderInvoiceCell;
  const colCount = 7 + (hasInvoiceCol ? 1 : 0);

  return (
    <div className="space-y-3">
      {loading ? (
        <div className="py-8 text-center text-muted-foreground">{t("common.loading")}</div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-[#E7E1D7]">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{detailText("columns.time")}</TableHead>
                <TableHead>{detailText("columns.source")}</TableHead>
                <TableHead>{detailText("columns.reference")}</TableHead>
                <TableHead className="text-right">{detailText("columns.amount")}</TableHead>
                <TableHead className="text-right">{detailText("columns.remaining")}</TableHead>
                <TableHead>{detailText("columns.status")}</TableHead>
                <TableHead>{detailText("columns.expiresAt")}</TableHead>
                {hasInvoiceCol ? (
                  <TableHead className="text-right">{invoiceColumnHeader}</TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={colCount} className="text-center text-muted-foreground">
                    {emptyText}
                  </TableCell>
                </TableRow>
              ) : (
                result.items.map((record) => {
                  const statusLabel = detailText(`statuses.${record.status}`, { defaultValue: record.status });
                  const sourceLabel = detailText(`types.${record.source}`, { defaultValue: record.source });
                  return (
                    <TableRow key={record.id}>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {formatDate(record.createdAt, locale)}
                      </TableCell>
                      <TableCell className="text-sm">
                        {sourceLabel}
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {referenceText(record)}
                      </TableCell>
                      <TableCell className="text-right text-sm font-medium">
                        <span className={voucher ? "text-emerald-700" : undefined}>
                          {voucher ? "+ " : ""}{formatCurrencyCents(record.amountCents)}
                        </span>
                      </TableCell>
                      <TableCell className="text-right text-sm font-medium">
                        {formatCurrencyCents(record.remainingCents)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariants[record.status] ?? "outline"}>{statusLabel}</Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {record.expiresAt ? formatDate(record.expiresAt, locale) : "—"}
                      </TableCell>
                      {hasInvoiceCol ? (
                        <TableCell className="text-right text-sm">
                          {renderInvoiceCell(record)}
                        </TableCell>
                      ) : null}
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {result.totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            {detailText("pagination.summary", { total: result.total, page: result.page, totalPages })}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={result.page <= 1}
              onClick={() => onPageChange(result.page - 1)}
            >
              {detailText("pagination.prev")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={result.page >= totalPages}
              onClick={() => onPageChange(result.page + 1)}
            >
              {detailText("pagination.next")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function CreditDetailsPage() {
  const { t, i18n } = useTranslation();
  const isDomestic = isDomesticDeployment();
  const activeLanguage = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en" : "zh";

  function detailKey(key: string) {
    const domesticKey = `creditDetails.domestic.${key}`;
    return isDomestic && i18n.getResource(activeLanguage, "translation", domesticKey) !== undefined
      ? domesticKey
      : `creditDetails.${key}`;
  }

  function detailText(key: string, options?: Record<string, unknown>) {
    return t(detailKey(key), options);
  }
  const [details, setDetails] = useState<CreditDetailsResult>({
    credits: emptyPage<CreditDetailItem>(),
    vouchers: emptyPage<VoucherDetailItem>(),
  });
  const [creditPage, setCreditPage] = useState(1);
  const [voucherPage, setVoucherPage] = useState(1);
  const [activeTab, setActiveTab] = useState<CreditDetailsTab>("credits");
  const [loading, setLoading] = useState(false);
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";

  // ── 开票数据（仅海外）：按 orderId 把「可开票信息」「开票申请」并到充值明细行 ──
  const [purchasesMap, setPurchasesMap] = useState<Map<string, InvoiceablePurchase>>(new Map());
  const [appsMap, setAppsMap] = useState<Map<string, InvoiceApplication>>(new Map());
  const [obtainPurchase, setObtainPurchase] = useState<InvoiceablePurchase | null>(null);
  const [detailAppId, setDetailAppId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const fetchData = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    params.set("creditPage", String(creditPage));
    params.set("voucherPage", String(voucherPage));
    params.set("pageSize", String(PAGE_SIZE));
    api
      .get<CreditDetailsResult>(`/billing/credit-details?${params.toString()}`)
      .then((res) => setDetails(res))
      .catch(() => {
        setDetails({
          credits: emptyPage<CreditDetailItem>(),
          vouchers: emptyPage<VoucherDetailItem>(),
        });
      })
      .finally(() => setLoading(false));
  }, [creditPage, voucherPage]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // 拉取并按 orderId 归并开票数据。
  const fetchInvoiceData = useCallback(async (): Promise<Map<string, InvoiceApplication>> => {
    if (isDomestic) return new Map();
    try {
      const [purchases, appsRes] = await Promise.all([
        invoicesApi.listInvoiceablePurchases({ description: API_INVOICE_DESCRIPTION }),
        invoicesApi.listAllApplications({ description: API_INVOICE_DESCRIPTION }),
      ]);
      const pMap = new Map<string, InvoiceablePurchase>();
      purchases
        .filter((p) => p.description === API_INVOICE_DESCRIPTION)
        .forEach((p) => pMap.set(p.orderId, p));
      const aMap = buildInvoiceApplicationMap(appsRes, API_INVOICE_DESCRIPTION);
      setPurchasesMap(pMap);
      setAppsMap(aMap);
      return aMap;
    } catch {
      return new Map();
    }
  }, [isDomestic]);

  useEffect(() => {
    void fetchInvoiceData();
  }, [fetchInvoiceData]);

  async function handleDownload(app: InvoiceApplication) {
    try {
      await invoicesApi.downloadPdf(app.id, undefined, `${app.applicationNo}.pdf`);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"),
      );
    }
  }

  async function handleCancel(app: InvoiceApplication) {
    if (!window.confirm(t("creditDetails.invoices.history.cancelConfirm"))) return;
    setCancellingId(app.id);
    try {
      await invoicesApi.cancelApplication(app.id);
      toast.success(t("creditDetails.invoices.toast.cancelSuccess"));
      void fetchInvoiceData();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t("creditDetails.invoices.errors.cancelFailed"),
      );
    } finally {
      setCancellingId(null);
    }
  }

  const renderInvoiceCell = (record: CreditDetailItem): ReactNode => {
    const orderId = record.orderId;
    const purchase = orderId ? purchasesMap.get(orderId) ?? null : null;
    const application = orderId ? appsMap.get(orderId) ?? null : null;
    return (
      <InvoiceCell
        purchase={purchase}
        application={application}
        cancelling={!!application && cancellingId === application.id}
        onObtain={(p) => setObtainPurchase(p)}
        onDownload={handleDownload}
        onCancel={handleCancel}
        onDetail={(app) => setDetailAppId(app.id)}
      />
    );
  };

  return (
    <ConsolePage
      title={detailText("title")}
      description={detailText("description")}
    >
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
                  {detailText(`sections.${tab}`)}
                  {active ? (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-[#E8B464]" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-4 p-5">
          <p className="text-xs leading-5 text-[#6B7280]">
            {detailText(`sectionDescriptions.${activeTab}`)}
          </p>
          {activeTab === "credits" ? (
            <DetailTable
              result={details.credits}
              locale={locale}
              loading={loading}
              emptyText={detailText("emptyCredits")}
              onPageChange={setCreditPage}
              invoiceColumnHeader={!isDomestic ? detailText("columns.invoice") : undefined}
              renderInvoiceCell={!isDomestic ? renderInvoiceCell : undefined}
              detailText={detailText}
            />
          ) : (
            <DetailTable
              result={details.vouchers}
              locale={locale}
              loading={loading}
              emptyText={detailText("emptyVouchers")}
              voucher
              onPageChange={setVoucherPage}
              detailText={detailText}
            />
          )}
        </div>
      </SectionPanel>

      {!isDomestic ? (
        <>
          <ObtainInvoiceDialog
            open={!!obtainPurchase}
            onOpenChange={(o) => (!o ? setObtainPurchase(null) : undefined)}
            purchase={obtainPurchase}
            onSubmitted={() => {
              setObtainPurchase(null);
              void fetchInvoiceData();
            }}
          />
          <InvoiceApplicationDetailDialog
            open={!!detailAppId}
            applicationId={detailAppId}
            onOpenChange={(o) => (!o ? setDetailAppId(null) : undefined)}
          />
        </>
      ) : null}
    </ConsolePage>
  );
}
