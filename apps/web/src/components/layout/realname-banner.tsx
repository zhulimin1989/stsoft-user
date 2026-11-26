import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useRealnameStatus } from "@/features/verification/use-realname-status";

/**
 * 实名软引导条。登录后若未实名则提示前往实名页（非阻断，可继续浏览）；
 * 功能页由 RealnameGate 引导，购买等关键操作由后端 REALNAME_REQUIRED 硬拦。
 */
export function RealnameBanner() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { loading, verified, managedByEnterpriseOwner } = useRealnameStatus();

  if (loading || verified || pathname.startsWith("/verification")) return null;

  if (managedByEnterpriseOwner) {
    return (
      <div className="api-realname-banner flex flex-wrap items-center justify-center gap-2 bg-[#E8B464]/15 px-4 py-2 text-sm text-[#7A5520]">
        <span>{t("verification.enterpriseManagedBanner")}</span>
      </div>
    );
  }

  return (
    <div className="api-realname-banner flex flex-wrap items-center justify-center gap-2 bg-[#E8B464]/15 px-4 py-2 text-sm text-[#7A5520]">
      <span>{t("verification.bannerHint")}</span>
      <Link
        to={`/verification?redirect=${encodeURIComponent(pathname)}`}
        className="font-medium text-[#0E2A47] underline underline-offset-2 hover:text-[#19295B]"
      >
        {t("verification.bannerAction")}
      </Link>
    </div>
  );
}
