import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import type { InvoiceProfile, InvoiceablePurchase } from "@ruidong/shared";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { formatCurrencyCents } from "@/lib/format";
import {
  invoicesApi,
  randomIdempotencyKey,
} from "@/features/billing/api/invoices-api";
import { InvoiceProfilesDialog } from "./invoice-profiles-dialog";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  purchase: InvoiceablePurchase | null;
  onSubmitted: () => void;
  /** 可选：显式寻址的工作区（TokenPlan 场景传个人 tenant）；不传沿用当前工作区。 */
  tenantId?: string;
}

export function ObtainInvoiceDialog({ open, onOpenChange, purchase, onSubmitted, tenantId }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [profiles, setProfiles] = useState<InvoiceProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [loadingProfiles, setLoadingProfiles] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [profilesOpen, setProfilesOpen] = useState(false);
  const idempotencyKey = useMemo(() => randomIdempotencyKey(), [open, purchase?.orderId]);

  const loadProfiles = useCallback(async () => {
    setLoadingProfiles(true);
    try {
      const list = await invoicesApi.listProfiles(tenantId);
      setProfiles(list);
      setSelectedProfileId((current) => {
        if (current && list.some((p) => p.id === current)) return current;
        const dft = list.find((p) => p.isDefault) ?? list[0] ?? null;
        return dft?.id ?? "";
      });
      return list;
    } finally {
      setLoadingProfiles(false);
    }
  }, [tenantId]);

  // TokenPlan 场景（传了 tenantId）：/invoices 被 MainAccountWorkspaceOnly 拦，非个人工作区跳过去
  // 看不到抬头维护 → 改为内联打开抬头维护弹窗（寻址同一 tenant）。个人页(credit-details)不传
  // tenantId，维持原路由跳转行为不变。
  const goCreateProfile = useCallback(() => {
    if (tenantId) {
      setProfilesOpen(true);
      return;
    }
    onOpenChange(false);
    navigate("/invoices?profile=create");
  }, [navigate, onOpenChange, tenantId]);

  const showNoProfileNotice = useCallback(() => {
    toast.warning(t("creditDetails.invoices.obtainDialog.noProfileTip"), {
      action: {
        label: t("creditDetails.invoices.profile.addNew"),
        onClick: goCreateProfile,
      },
    });
  }, [goCreateProfile, t]);

  useEffect(() => {
    if (!open) return;
    setSelectedProfileId("");
    loadProfiles()
      .then((list) => {
        if (list.length === 0) {
          showNoProfileNotice();
        }
      })
      .catch((err) => {
        toast.error(
          err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"),
        );
      });
  }, [open, loadProfiles, showNoProfileNotice, t]);

  async function handleSubmit() {
    if (!purchase) return;
    if (!selectedProfileId) {
      toast.error(t("creditDetails.invoices.errors.noProfileSelected"));
      return;
    }
    setSubmitting(true);
    try {
      await invoicesApi.submitApplication({
        profileId: selectedProfileId,
        items: [{ orderId: purchase.orderId, description: purchase.description }],
        idempotencyKey,
      }, tenantId);
      toast.success(t("creditDetails.invoices.toast.submitSuccess"));
      onSubmitted();
      onOpenChange(false);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t("creditDetails.invoices.errors.submitFailed"),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
    <Dialog open={open} onOpenChange={(v) => (!submitting ? onOpenChange(v) : undefined)}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("creditDetails.invoices.obtainDialog.title")}</DialogTitle>
        </DialogHeader>

        {purchase ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-[#E7E1D7] bg-[#FAF7F2] px-3 py-2 text-sm">
              <div className="text-xs text-[#6B7280]">
                {t("creditDetails.invoices.obtainDialog.intro")}
              </div>
              <div className="mt-1 text-base font-semibold text-[#0E2A47]">
                {formatCurrencyCents(purchase.invoiceableCents, purchase.currency)}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-xs text-[#6B7280]">
                {t("creditDetails.invoices.obtainDialog.chooseProfile")}
              </div>
              {loadingProfiles ? (
                <div className="py-4 text-center text-sm text-[#6B7280]">…</div>
              ) : profiles.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#E0D8CA] bg-white/45 px-3 py-4 text-sm leading-6 text-[#6B7280]">
                  <p>{t("creditDetails.invoices.obtainDialog.noProfileTip")}</p>
                  <Button type="button" className="mt-3" size="sm" onClick={goCreateProfile}>
                    {t("creditDetails.invoices.profile.addNew")}
                  </Button>
                </div>
              ) : (
                <Select
                  value={selectedProfileId}
                  onChange={(e) => setSelectedProfileId(e.target.value)}
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                      {p.isDefault ? ` · ${t("creditDetails.invoices.profile.isDefault")}` : ""}
                      {` · ${t(`creditDetails.invoices.profile.invoiceType.${p.invoiceType}`)}`}
                    </option>
                  ))}
                </Select>
              )}
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={submitting}
              >
                {t("creditDetails.invoices.obtainDialog.cancel")}
              </Button>
              <Button onClick={handleSubmit} disabled={submitting || !selectedProfileId}>
                {submitting
                  ? t("creditDetails.invoices.obtainDialog.submitting")
                  : t("creditDetails.invoices.obtainDialog.submit")}
              </Button>
            </DialogFooter>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
    {tenantId ? (
      <InvoiceProfilesDialog
        open={profilesOpen}
        initialMode="create"
        tenantId={tenantId}
        onOpenChange={setProfilesOpen}
        onChanged={() => {
          void loadProfiles().catch((err) => {
            toast.error(
              err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"),
            );
          });
        }}
        onSaved={(saved) => {
          // 新建/编辑保存后：刷新列表并显式选中该抬头（避免保留旧选中，codex P1）。
          void loadProfiles()
            .then(() => setSelectedProfileId(saved.id))
            .catch((err) => {
              toast.error(
                err instanceof Error ? err.message : t("creditDetails.invoices.errors.loadFailed"),
              );
            });
        }}
      />
    ) : null}
    </>
  );
}
