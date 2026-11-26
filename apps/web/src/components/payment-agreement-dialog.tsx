import { useTranslation } from "react-i18next";
import {
  RECHARGE_AGREEMENT_VERSION,
  SUBSCRIPTION_AGREEMENT_VERSION,
} from "@ruidong/shared";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { isDomesticDeployment } from "@/features/auth/auth-config";
import { withAppBasePath } from "@/lib/api-base";

export type AgreementOrderType = "RECHARGE" | "SUBSCRIPTION" | "BUNDLE";

export function requiresPaymentAgreement(): boolean {
  return isDomesticDeployment();
}

export function paymentAgreementVersions(orderType: AgreementOrderType) {
  if (!requiresPaymentAgreement()) return {};
  if (orderType === "RECHARGE") {
    return { rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION };
  }
  return {
    rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
    subscriptionAgreementVersion: SUBSCRIPTION_AGREEMENT_VERSION,
  };
}

interface PaymentAgreementDialogProps {
  open: boolean;
  loading?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function PaymentAgreementDialog({
  open,
  loading = false,
  onCancel,
  onConfirm,
}: PaymentAgreementDialogProps) {
  const { t } = useTranslation();

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => {
      if (!nextOpen && !loading) onCancel();
    }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("paymentAgreement.title")}</DialogTitle>
        </DialogHeader>

        <p className="text-sm leading-6 text-[#0E2A47]/70">
          {t("paymentAgreement.descriptionPrefix")}
          <a
            href={withAppBasePath("/docs/subscription-agreement")}
            target="_blank"
            rel="noreferrer"
            className="mx-0.5 font-medium text-[#0E2A47] underline underline-offset-4 hover:text-[#19295B]"
          >
            {t("paymentAgreement.subscriptionAgreement")}
          </a>
          {t("paymentAgreement.and")}
          <a
            href={withAppBasePath("/docs/recharge-agreement")}
            target="_blank"
            rel="noreferrer"
            className="mx-0.5 font-medium text-[#0E2A47] underline underline-offset-4 hover:text-[#19295B]"
          >
            {t("paymentAgreement.rechargeAgreement")}
          </a>
        </p>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel} disabled={loading}>
            {t("paymentAgreement.cancel")}
          </Button>
          <Button type="button" onClick={onConfirm} disabled={loading}>
            {loading ? t("paymentAgreement.continuing") : t("paymentAgreement.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
