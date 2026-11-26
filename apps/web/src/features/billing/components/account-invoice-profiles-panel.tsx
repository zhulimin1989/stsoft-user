import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { InvoiceProfile } from "@ruidong/shared";
import { SectionPanel } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { isDomesticDeployment } from "@/features/auth/auth-config";
import { invoicesApi } from "@/features/billing/api/invoices-api";
import { InvoiceProfilesDialog } from "./invoice-profiles-dialog";

/**
 * 账户信息页的「开票抬头」面板。原先挂在充值明细的发票 Tab 内，
 * 现迁到账户页统一管理抬头（创建/编辑/删除走 InvoiceProfilesDialog）。
 * 发票为海外专属能力 —— 国内（logto）不展示。
 */
export function AccountInvoiceProfilesPanel() {
  const { t } = useTranslation();
  const [profiles, setProfiles] = useState<InvoiceProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    invoicesApi
      .listProfiles()
      .then(setProfiles)
      .catch((err) => {
        toast.error(
          err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"),
        );
      })
      .finally(() => setLoading(false));
  }, [t]);

  useEffect(() => {
    if (isDomesticDeployment()) return;
    load();
  }, [load]);

  if (isDomesticDeployment()) return null;

  const defaultProfile = profiles.find((p) => p.isDefault) ?? profiles[0];

  return (
    <SectionPanel className="mt-4 w-full max-w-none px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[#2A2F3A]">
            {t("profile.invoiceProfiles.title")}
          </h2>
          <p className="mt-1 text-xs leading-5 text-[#6B7280]">
            {t("profile.invoiceProfiles.description")}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setDialogOpen(true)}>
          {defaultProfile
            ? t("creditDetails.invoices.profile.manage")
            : t("creditDetails.invoices.profile.createFirst")}
        </Button>
      </div>

      <div className="mt-4 rounded-lg border border-[#E7E1D7] bg-[#FAF7F2] px-4 py-3 text-sm">
        {loading ? (
          <span className="text-[#6B7280]">…</span>
        ) : defaultProfile ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-[#6B7280]">
              {t("creditDetails.invoices.profile.defaultLabel")}
            </span>
            <span className="font-medium text-[#0E2A47]">{defaultProfile.title}</span>
            {defaultProfile.recipientEmail ? (
              <span className="text-xs text-[#6B7280]">{defaultProfile.recipientEmail}</span>
            ) : null}
          </div>
        ) : (
          <span className="text-[#6B7280]">{t("creditDetails.invoices.profile.noneTip")}</span>
        )}
      </div>

      <InvoiceProfilesDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onChanged={load}
      />
    </SectionPanel>
  );
}
