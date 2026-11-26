import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { InvoiceApplication, InvoiceApplicationStatus } from "@ruidong/shared";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCurrencyCents } from "@/lib/format";
import { invoicesApi } from "@/features/billing/api/invoices-api";
import { isInvoicePdfDownloadable } from "@/features/billing/invoice-pdf";

interface Props {
  open: boolean;
  applicationId: string | null;
  onOpenChange: (open: boolean) => void;
  /** 可选：显式寻址的工作区（TokenPlan 场景传个人 tenant）；不传沿用当前工作区。 */
  tenantId?: string;
}

const STATUS_VARIANT: Record<
  InvoiceApplicationStatus,
  "default" | "success" | "warning" | "destructive" | "info" | "outline"
> = {
  PENDING_REVIEW: "warning",
  APPROVED_ISSUING: "info",
  ISSUED: "success",
  REJECTED: "destructive",
  CANCELLED: "outline",
  FAILED: "destructive",
  VOIDED: "outline",
  RED_OFFSET: "outline",
};

const PROCESSING_STATUSES = new Set<InvoiceApplicationStatus>([
  "PENDING_REVIEW",
  "APPROVED_ISSUING",
]);

function formatDateTime(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString();
}
function formatDate(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString();
}

function isDomesticVatInvoice(application: InvoiceApplication) {
  return application.profileSnapshot.invoiceType === "VAT_NORMAL"
    || application.profileSnapshot.invoiceType === "VAT_SPECIAL";
}

export function InvoiceApplicationDetailDialog({
  open,
  applicationId,
  onOpenChange,
  tenantId,
}: Props) {
  const { t } = useTranslation();
  const [data, setData] = useState<InvoiceApplication | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !applicationId) {
      setData(null);
      return;
    }
    setLoading(true);
    invoicesApi
      .getApplicationDetail(applicationId, tenantId)
      .then(setData)
      .catch((err) => {
        toast.error(
          err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"),
        );
      })
      .finally(() => setLoading(false));
  }, [open, applicationId, t, tenantId]);

  const fld = (k: string) => t(`creditDetails.invoices.detailDialog.fields.${k}`);

  async function handleDownload() {
    if (!applicationId) return;
    try {
      await invoicesApi.downloadPdf(applicationId, tenantId, `${data?.applicationNo ?? applicationId}.pdf`);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"),
      );
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("creditDetails.invoices.detailDialog.title")}</DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="py-8 text-center text-sm text-[#6B7280]">…</div>
        ) : !data ? (
          <div className="py-8 text-center text-sm text-[#6B7280]">—</div>
        ) : (
          <div className="space-y-4 text-sm">
            <Section title={t("creditDetails.invoices.detailDialog.sections.application")}>
              <Row label={fld("applicationNo")} value={data.applicationNo} />
              <Row
                label={fld("status")}
                value={
                  <Badge variant={STATUS_VARIANT[data.status]}>
                    {t(`creditDetails.invoices.status.${data.status}`)}
                  </Badge>
                }
              />
              <Row
                label={fld("subtotal")}
                value={formatCurrencyCents(data.subtotalCents, data.currency)}
              />
              {data.taxAmountCents > 0 ? (
                <Row
                  label={fld("tax")}
                  value={formatCurrencyCents(data.taxAmountCents, data.currency)}
                />
              ) : null}
              <Row
                label={fld("total")}
                value={
                  <span className="font-medium">
                    {formatCurrencyCents(data.totalCents, data.currency)}
                  </span>
                }
              />
              <Row label={fld("submittedAt")} value={formatDateTime(data.createdAt)} />
              <Row label={fld("pdfStatus")} value={<PdfStatusBadge application={data} />} />
              {data.rejectReason ? (
                <Row label={fld("rejectReason")} value={data.rejectReason} />
              ) : null}
              {data.voidReason ? (
                <Row label={fld("voidReason")} value={data.voidReason} />
              ) : null}
              {data.failedReason ? (
                <Row label={fld("failedReason")} value={data.failedReason} />
              ) : null}
            </Section>

            {data.status === "ISSUED" || data.invoiceNumber ? (
              <Section title={t("creditDetails.invoices.detailDialog.sections.invoice")}>
                <Row label={fld("invoiceNumber")} value={data.invoiceNumber ?? "—"} />
                {data.issuingEntity ? (
                  <Row label={fld("issuingEntity")} value={data.issuingEntity} />
                ) : null}
                <Row label={fld("issueDate")} value={formatDate(data.issueDate)} />
                {!isDomesticVatInvoice(data) ? (
                  <Row label={fld("dueDate")} value={formatDate(data.dueDate)} />
                ) : null}
              </Section>
            ) : null}

            <Section title={t("creditDetails.invoices.detailDialog.sections.profile")}>
              <Row
                label={fld("description")}
                value={data.profileSnapshot.title ?? "—"}
              />
              {data.profileSnapshot.invoiceType ? (
                <Row
                  label={t("creditDetails.invoices.profile.invoiceTypeLabel")}
                  value={t(
                    `creditDetails.invoices.profile.invoiceType.${data.profileSnapshot.invoiceType}`,
                  )}
                />
              ) : null}
              {data.profileSnapshot.taxNo ? (
                <Row
                  label={t("creditDetails.invoices.profile.fields.taxNo")}
                  value={data.profileSnapshot.taxNo}
                />
              ) : null}
            </Section>

            <Section title={t("creditDetails.invoices.detailDialog.sections.items")}>
              <div className="overflow-hidden rounded-lg border border-[#E7E1D7]">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{fld("orderId")}</TableHead>
                      <TableHead>{fld("description")}</TableHead>
                      <TableHead className="text-right">{fld("principal")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((it) => (
                      <TableRow key={it.id}>
                        <TableCell className="font-mono text-xs">{it.orderId}</TableCell>
                        <TableCell>{it.description}</TableCell>
                        <TableCell className="text-right">
                          {formatCurrencyCents(it.principalCents, data.currency)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </Section>
          </div>
        )}

        <DialogFooter>
          {data?.status === "ISSUED" && isInvoicePdfDownloadable(data) ? (
            <Button variant="outline" onClick={handleDownload}>
              {t("creditDetails.invoices.detailDialog.downloadPdf")}
            </Button>
          ) : null}
          <Button onClick={() => onOpenChange(false)}>
            {t("creditDetails.invoices.detailDialog.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PdfStatusBadge({ application }: { application: InvoiceApplication }) {
  const { t } = useTranslation();

  if (isInvoicePdfDownloadable(application)) {
    return <Badge variant="success">{t("creditDetails.invoices.pdfStatus.ready")}</Badge>;
  }

  if (PROCESSING_STATUSES.has(application.status)) {
    return <Badge variant="info">{t("creditDetails.invoices.pdfStatus.processing")}</Badge>;
  }

  return <Badge variant="outline">{t("creditDetails.invoices.pdfStatus.notAvailable")}</Badge>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="text-xs font-semibold uppercase tracking-wide text-[#6B7280]">
        {title}
      </div>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <div className="w-32 shrink-0 text-xs text-[#6B7280]">{label}</div>
      <div className="flex-1 text-sm text-[#0E2A47]">{value}</div>
    </div>
  );
}
