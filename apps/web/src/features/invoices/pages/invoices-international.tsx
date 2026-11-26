import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Download, FileText, Plus, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { InvoiceApplicationDetailDialog } from "@/features/billing/components/invoice-application-detail-dialog";
import { InvoiceProfilesDialog } from "@/features/billing/components/invoice-profiles-dialog";
import { invoicesApi } from "@/features/billing/api/invoices-api";
import { isInvoicePdfDownloadable } from "@/features/billing/invoice-pdf";
import { formatCurrencyCents } from "@/lib/format";
import type { InvoiceApplication, InvoiceApplicationStatus } from "@ruidong/shared";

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

type InvoiceFilter = "ALL" | "DOWNLOADABLE" | "PROCESSING" | "FAILED";

const PROCESSING_STATUSES = new Set<InvoiceApplicationStatus>([
  "PENDING_REVIEW",
  "APPROVED_ISSUING",
]);

function formatDateTime(value: string | null, locale: string) {
  if (!value) return "-";
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function profileTitle(application: InvoiceApplication) {
  return application.profileSnapshot.title ?? "-";
}

export default function InternationalInvoicesPage() {
  const { t, i18n } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";
  const [applications, setApplications] = useState<InvoiceApplication[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailAppId, setDetailAppId] = useState<string | null>(null);
  const [filter, setFilter] = useState<InvoiceFilter>("ALL");
  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const profileDialogMode = searchParams.get("profile") === "create" ? "create" : "list";

  const loadApplications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await invoicesApi.listAllApplications();
      setApplications(
        [...rows].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        ),
      );
    } catch (err) {
      setApplications([]);
      setError(err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadApplications();
  }, [loadApplications]);

  useEffect(() => {
    if (searchParams.get("profile") === "create") {
      setProfileDialogOpen(true);
    }
  }, [searchParams]);

  const totals = useMemo(() => {
    return {
      total: applications.length,
      downloadable: applications.filter(isInvoicePdfDownloadable).length,
      processing: applications.filter((application) => PROCESSING_STATUSES.has(application.status)).length,
      failed: applications.filter((application) => application.status === "FAILED").length,
    };
  }, [applications]);

  const filterOptions = useMemo(
    () => [
      { value: "ALL" as const, label: t("creditDetails.invoices.history.filters.all"), count: totals.total },
      {
        value: "DOWNLOADABLE" as const,
        label: t("creditDetails.invoices.pdfStatus.ready"),
        count: totals.downloadable,
      },
      {
        value: "PROCESSING" as const,
        label: t("creditDetails.invoices.pdfStatus.processing"),
        count: totals.processing,
      },
      {
        value: "FAILED" as const,
        label: t("creditDetails.invoices.status.FAILED"),
        count: totals.failed,
      },
    ],
    [t, totals.downloadable, totals.failed, totals.processing, totals.total],
  );

  const filteredApplications = useMemo(() => {
    switch (filter) {
      case "DOWNLOADABLE":
        return applications.filter(isInvoicePdfDownloadable);
      case "PROCESSING":
        return applications.filter((application) => PROCESSING_STATUSES.has(application.status));
      case "FAILED":
        return applications.filter((application) => application.status === "FAILED");
      case "ALL":
      default:
        return applications;
    }
  }, [applications, filter]);

  function updateProfileSearchParam(mode: "list" | "create" | null) {
    const next = new URLSearchParams(searchParams);
    if (mode === "create") next.set("profile", "create");
    else next.delete("profile");
    setSearchParams(next, { replace: mode === null });
  }

  function openProfileDialog(mode: "list" | "create") {
    updateProfileSearchParam(mode);
    setProfileDialogOpen(true);
  }

  function handleProfileDialogOpenChange(open: boolean) {
    setProfileDialogOpen(open);
    if (!open) updateProfileSearchParam(null);
  }

  async function handleDownload(application: InvoiceApplication) {
    try {
      await invoicesApi.downloadPdf(application.id, undefined, `${application.applicationNo}.pdf`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"));
    }
  }

  return (
    <ConsolePage
      title={t("creditDetails.sections.invoices")}
      description={t("creditDetails.sectionDescriptions.invoices")}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={() => openProfileDialog("list")}>
            {t("creditDetails.invoices.profile.manage")}
          </Button>
          <Button type="button" onClick={() => openProfileDialog("create")}>
            <Plus className="h-3.5 w-3.5" />
            {t("creditDetails.invoices.profile.addNew")}
          </Button>
          <Button type="button" variant="outline" onClick={() => void loadApplications()}>
            <RefreshCw className="h-3.5 w-3.5" />
            {t("common.refresh")}
          </Button>
        </div>
      }
    >
      {error ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {error}
        </div>
      ) : null}

      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <SummaryTile label={t("creditDetails.invoices.history.title")} value={String(totals.total)} />
        <SummaryTile
          label={t("creditDetails.invoices.pdfStatus.ready")}
          value={String(totals.downloadable)}
        />
        <SummaryTile label={t("creditDetails.invoices.pdfStatus.processing")} value={String(totals.processing)} />
        <SummaryTile label={t("creditDetails.invoices.status.FAILED")} value={String(totals.failed)} />
      </div>

      <SectionPanel
        title={t("creditDetails.invoices.history.title")}
        description={t("creditDetails.sectionDescriptions.invoices")}
      >
        <div className="overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/70">
          <div className="flex flex-wrap items-center gap-2 border-b border-[#E7E1D7] bg-[#F8F6F1]/70 px-3 py-2">
            {filterOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={filter === option.value}
                className={[
                  "inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition",
                  filter === option.value
                    ? "border-[#0E2A47] bg-[#0E2A47] text-white"
                    : "border-[#E0D8CA] bg-white text-[#536271] hover:border-[#C8BBA8] hover:text-[#0E2A47]",
                ].join(" ")}
                onClick={() => setFilter(option.value)}
              >
                <span>{option.label}</span>
                <span className={filter === option.value ? "text-white/75" : "text-[#8B94A3]"}>
                  {option.count}
                </span>
              </button>
            ))}
          </div>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("creditDetails.invoices.history.columns.appNo")}</TableHead>
                  <TableHead>{t("creditDetails.invoices.history.columns.submittedAt")}</TableHead>
                  <TableHead>{t("creditDetails.invoices.detailDialog.sections.profile")}</TableHead>
                  <TableHead className="text-right">{t("creditDetails.invoices.history.columns.amount")}</TableHead>
                  <TableHead>{t("creditDetails.invoices.history.columns.status")}</TableHead>
                  <TableHead>{t("creditDetails.invoices.detailDialog.fields.invoiceNumber")}</TableHead>
                  <TableHead>{t("creditDetails.invoices.history.columns.pdfStatus")}</TableHead>
                  <TableHead className="text-right">{t("creditDetails.invoices.history.columns.operation")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={8} className="h-32 text-center text-sm text-muted-foreground">
                      {t("common.loading")}
                    </TableCell>
                  </TableRow>
                ) : applications.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="h-40 text-center text-sm text-muted-foreground">
                      <div className="flex flex-col items-center gap-3">
                        <FileText className="h-9 w-9 text-[#8B94A3]" />
                        <span>{t("creditDetails.invoices.history.empty")}</span>
                        <div className="flex flex-wrap justify-center gap-2">
                          <Link to="/credits-detail" className="api-btn">
                            {t("creditDetails.sections.credits")}
                          </Link>
                          <Link to="/subscription/invoices" className="api-btn">
                            {t("tokenPlan.nav.invoices")}
                          </Link>
                        </div>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : filteredApplications.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="h-32 text-center text-sm text-muted-foreground">
                      {t("creditDetails.invoices.history.filteredEmpty")}
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredApplications.map((application) => (
                    <TableRow key={application.id}>
                      <TableCell className="font-mono text-xs text-[#0E2A47]">
                        {application.applicationNo}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {formatDateTime(application.createdAt, locale)}
                      </TableCell>
                      <TableCell>{profileTitle(application)}</TableCell>
                      <TableCell className="text-right font-medium">
                        {formatCurrencyCents(application.totalCents, application.currency)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={STATUS_VARIANT[application.status]}>
                          {t(`creditDetails.invoices.status.${application.status}`)}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs text-[#6B7280]">
                        {application.invoiceNumber ?? "-"}
                      </TableCell>
                      <TableCell>
                        <PdfStatusBadge application={application} />
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          {application.status === "ISSUED" && isInvoicePdfDownloadable(application) ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleDownload(application)}
                            >
                              <Download className="h-3.5 w-3.5" />
                              {t("creditDetails.invoices.history.actions.downloadPdf")}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setDetailAppId(application.id)}
                          >
                            {t("creditDetails.invoices.history.actions.viewDetail")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      </SectionPanel>

      <InvoiceApplicationDetailDialog
        open={!!detailAppId}
        applicationId={detailAppId}
        onOpenChange={(open) => (!open ? setDetailAppId(null) : undefined)}
      />
      <InvoiceProfilesDialog
        open={profileDialogOpen}
        initialMode={profileDialogMode}
        onOpenChange={handleProfileDialogOpenChange}
        onChanged={() => void loadApplications()}
      />
    </ConsolePage>
  );
}

function SummaryTile({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-lg border border-[#E7E1D7] bg-white/70 px-4 py-3">
      <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[#8B94A3]">{label}</p>
      <p className="mt-1 text-lg font-semibold text-[#0E2A47]">
        {value}
      </p>
    </div>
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
