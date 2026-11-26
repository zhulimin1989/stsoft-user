import { useTranslation } from "react-i18next";
import type { InvoiceApplication, InvoiceablePurchase } from "@ruidong/shared";
import { isInvoicePdfDownloadable } from "@/features/billing/invoice-pdf";

interface Props {
  /** 该订单的可开票信息（来自 listInvoiceablePurchases，按 orderId 匹配）。 */
  purchase?: InvoiceablePurchase | null;
  /** 该订单关联的开票申请（按 items[].orderId 匹配，优先 ISSUED）。 */
  application?: InvoiceApplication | null;
  cancelling: boolean;
  onObtain: (purchase: InvoiceablePurchase) => void;
  onDownload: (app: InvoiceApplication) => void;
  onCancel: (app: InvoiceApplication) => void;
  onDetail: (app: InvoiceApplication) => void;
}

const LINK_CLS =
  "text-[#0E2A47] underline underline-offset-2 transition-colors hover:text-[#E8B464] disabled:opacity-50";

/**
 * 充值明细行「开票」列单元格。按订单状态优先级渲染：
 *   已有申请 → 展示申请状态/下载/详情；无有效申请且可开票 → 申请开票；否则 —。
 * 取代旧的独立「可开票订单表 + 开票历史表」，把动作内联到充值明细每一行。
 */
export function InvoiceCell({
  purchase,
  application,
  cancelling,
  onObtain,
  onDownload,
  onCancel,
  onDetail,
}: Props) {
  const { t } = useTranslation();
  const detailBtn = application ? (
    <button type="button" className={LINK_CLS} onClick={() => onDetail(application)}>
      {t("creditDetails.invoices.history.actions.viewDetail")}
    </button>
  ) : null;

  // 1) 已存在申请，按其状态决定动作。避免失败/处理中状态下重复发起申请。
  if (application) {
    switch (application.status) {
      case "ISSUED":
        return (
          <div className="flex items-center justify-end gap-2">
            {isInvoicePdfDownloadable(application) ? (
              <button
                type="button"
                className={LINK_CLS}
                onClick={() => onDownload(application)}
              >
                {t("creditDetails.invoices.actions.download")}
              </button>
            ) : (
              <span className="text-muted-foreground">
                {t("creditDetails.invoices.actions.invoiceIssued")}
              </span>
            )}
            {detailBtn}
          </div>
        );
      case "PENDING_REVIEW":
        return (
          <div className="flex items-center justify-end gap-2">
            <span className="text-muted-foreground">
              {t("creditDetails.invoices.actions.inReview")}
            </span>
            <button
              type="button"
              className={LINK_CLS}
              disabled={cancelling}
              onClick={() => onCancel(application)}
            >
              {t("creditDetails.invoices.history.actions.cancel")}
            </button>
            {detailBtn}
          </div>
        );
      case "APPROVED_ISSUING":
        return (
          <div className="flex items-center justify-end gap-2">
            <span className="text-muted-foreground">
              {t("creditDetails.invoices.actions.inReview")}
            </span>
            {detailBtn}
          </div>
        );
      case "FAILED":
        return (
          <div className="flex items-center justify-end gap-2">
            <span className="text-muted-foreground">
              {t("creditDetails.invoices.status.FAILED")}
            </span>
            {detailBtn}
          </div>
        );
      case "REJECTED":
        return (
          <div className="flex items-center justify-end gap-2">
            <span className="text-muted-foreground">
              {t(`creditDetails.invoices.status.${application.status}`)}
            </span>
            {detailBtn}
          </div>
        );
      default:
        return detailBtn ?? <span className="text-muted-foreground">—</span>;
    }
  }

  // 2) 仍有可开票余额 → 申请开票（含驳回/撤回后重新申请的场景）。
  if (purchase && purchase.invoiceableCents > 0) {
    return (
      <button type="button" className={LINK_CLS} onClick={() => onObtain(purchase)}>
        {t("creditDetails.invoices.actions.obtainInvoice")}
      </button>
    );
  }

  // 3) 兜底：被占用但拿不到申请记录（理论上不出现）。
  if (purchase && purchase.occupiedInvoiceCents > 0) {
    return (
      <span className="text-muted-foreground">
        {t("creditDetails.invoices.actions.inReview")}
      </span>
    );
  }

  // 4) 不可开票（非充值订单 / 冷静期内 / 已退款）。
  return <span className="text-muted-foreground">—</span>;
}
