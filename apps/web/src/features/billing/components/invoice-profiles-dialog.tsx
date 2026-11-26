import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { toast } from "sonner";
import type { InvoiceProfile } from "@ruidong/shared";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { isDomesticDeployment } from "@/features/auth/auth-config";
import { invoicesApi } from "@/features/billing/api/invoices-api";
import { InvoiceProfileForm } from "./invoice-profile-form";

interface Props {
  open: boolean;
  initialMode?: "list" | "create";
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
  /** 可选：新建/编辑保存成功时回传该 profile（父级可据此选中新建抬头）。 */
  onSaved?: (profile: InvoiceProfile) => void;
  /** 可选：显式寻址的工作区（TokenPlan 场景传个人 tenant）；不传沿用当前工作区。 */
  tenantId?: string;
}

type Mode = { kind: "list" } | { kind: "create" } | { kind: "edit"; target: InvoiceProfile };

const PROFILE_PAGE_SIZE = 5;

export function InvoiceProfilesDialog({
  open,
  initialMode = "list",
  onOpenChange,
  onChanged,
  onSaved,
  tenantId,
}: Props) {
  const { t } = useTranslation();
  const domestic = isDomesticDeployment();
  const [profiles, setProfiles] = useState<InvoiceProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [profilePage, setProfilePage] = useState(1);
  const profileTotalPages = Math.max(1, Math.ceil(profiles.length / PROFILE_PAGE_SIZE));
  const currentProfilePage = Math.min(profilePage, profileTotalPages);
  const pagedProfiles = profiles.slice(
    (currentProfilePage - 1) * PROFILE_PAGE_SIZE,
    currentProfilePage * PROFILE_PAGE_SIZE,
  );

  const loadProfiles = useCallback(async () => {
    setLoading(true);
    try {
      const list = await invoicesApi.listProfiles(tenantId);
      setProfiles(list);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"),
      );
    } finally {
      setLoading(false);
    }
  }, [t, tenantId]);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode === "create" ? { kind: "create" } : { kind: "list" });
    setProfilePage(1);
    loadProfiles();
  }, [initialMode, loadProfiles, open]);

  useEffect(() => {
    if (profilePage > profileTotalPages) {
      setProfilePage(profileTotalPages);
    }
  }, [profilePage, profileTotalPages]);

  async function handleDelete(id: string) {
    if (!window.confirm(t("creditDetails.invoices.profile.deleteConfirm"))) return;
    try {
      await invoicesApi.deleteProfile(id, tenantId);
      toast.success(t("creditDetails.invoices.toast.profileDeleted"));
      await loadProfiles();
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t("creditDetails.invoices.errors.profileDeleteFailed"),
      );
    }
  }

  async function handleSetDefault(p: InvoiceProfile) {
    try {
      await invoicesApi.updateProfile(p.id, { ...stripForUpdate(p), isDefault: true }, tenantId);
      await loadProfiles();
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t("creditDetails.invoices.errors.profileSaveFailed"),
      );
    }
  }

  function handleSaved(saved: InvoiceProfile) {
    setMode({ kind: "list" });
    setProfilePage(1);
    loadProfiles();
    onChanged();
    onSaved?.(saved);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto rounded-2xl p-0">
        <DialogHeader className="mb-0 flex flex-row items-start justify-between px-6 pt-6">
          <DialogTitle className="text-base">
            {t("creditDetails.invoices.profile.dialogTitle")}
          </DialogTitle>
          <button
            type="button"
            className="rounded-full p-1 text-[#2A2F3A] transition-colors hover:bg-[#F3F4F6]"
            onClick={() => onOpenChange(false)}
            aria-label={t("common.close", { defaultValue: "关闭" })}
          >
            <X className="h-5 w-5" />
          </button>
        </DialogHeader>

        <div className="px-6 pb-6 pt-4">
          {mode.kind === "list" ? (
            <div className="space-y-3">
              {loading ? (
                <div className="rounded-xl border border-dashed border-[#E0D8CA] px-4 py-8 text-center text-sm text-[#6B7280]">
                  {t("common.loading")}
                </div>
              ) : profiles.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#E0D8CA] px-4 py-6 text-center text-sm text-[#6B7280]">
                  {t("creditDetails.invoices.profile.empty")}
                </div>
              ) : (
                <div className="divide-y divide-[#E7E1D7] rounded-xl border border-[#E7E1D7] bg-white">
                  {pagedProfiles.map((p) => (
                    <div
                      key={p.id}
                      className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start sm:justify-between"
                    >
                      <div className="flex-1 space-y-1 text-sm">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-[#0E2A47]">{p.title}</span>
                          {p.isDefault ? (
                            <Badge variant="default">
                              {t("creditDetails.invoices.profile.isDefault")}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="text-xs text-[#6B7280]">
                          {domestic
                            ? `${t(`creditDetails.invoices.profile.invoiceType.${p.invoiceType}`)}${p.taxNo ? ` · ${p.taxNo}` : ""}`
                            : [p.recipientEmail, p.recipientAddress]
                                .filter(Boolean)
                                .join(" · ")}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1 sm:justify-end">
                        {!p.isDefault ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleSetDefault(p)}
                          >
                            {t("creditDetails.invoices.profile.setDefault")}
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setMode({ kind: "edit", target: p })}
                        >
                          {t("creditDetails.invoices.profile.edit")}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDelete(p.id)}
                        >
                          {t("creditDetails.invoices.profile.delete")}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {!loading && profiles.length > PROFILE_PAGE_SIZE ? (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E7E1D7] px-3 py-2 text-xs text-[#6B7280]">
                  <span>
                    {t("billing.pagination.page", {
                      page: currentProfilePage,
                      totalPages: profileTotalPages,
                    })}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={currentProfilePage <= 1}
                      onClick={() => setProfilePage((page) => Math.max(1, page - 1))}
                    >
                      {t("billing.pagination.prev")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={currentProfilePage >= profileTotalPages}
                      onClick={() =>
                        setProfilePage((page) => Math.min(profileTotalPages, page + 1))
                      }
                    >
                      {t("billing.pagination.next")}
                    </Button>
                  </div>
                </div>
              ) : null}
              <DialogFooter className="mt-0">
                <Button variant="default" onClick={() => setMode({ kind: "create" })}>
                  {t("creditDetails.invoices.profile.addNew")}
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <InvoiceProfileForm
              key={mode.kind === "edit" ? mode.target.id : "create"}
              initial={mode.kind === "edit" ? mode.target : null}
              tenantId={tenantId}
              onSaved={handleSaved}
              onCancel={() => setMode({ kind: "list" })}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function stripForUpdate(p: InvoiceProfile) {
  return {
    kind: p.kind,
    invoiceType: p.invoiceType,
    title: p.title,
    taxNo: p.taxNo,
    bankName: p.bankName,
    bankAccount: p.bankAccount,
    registeredAddress: p.registeredAddress,
    registeredPhone: p.registeredPhone,
    recipientName: p.recipientName,
    recipientEmail: p.recipientEmail,
    recipientPhone: p.recipientPhone,
    recipientAddress: p.recipientAddress,
  };
}
