import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ShieldCheck } from "lucide-react";
import { useRealnameStatus } from "./use-realname-status";

/**
 * 功能页实名引导门：包住需要实名后才能使用的页面（例如 API Keys）。
 * - 国际版 / 已实名：直接渲染功能内容；
 * - 国内版未实名：渲染引导卡片（登录与浏览不受限，使用功能前先实名）；
 * - 购买套餐另有后端 REALNAME_REQUIRED 硬拦，本组件只负责前端引导。
 */
export function RealnameGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { loading, verified, managedByEnterpriseOwner } = useRealnameStatus();

  if (verified) return <>{children}</>;

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-[#8B94A3]">
        {t("verification.gateChecking")}
      </div>
    );
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center px-4">
      <div className="w-full max-w-md rounded-2xl bg-white px-8 py-10 text-center shadow-sm ring-1 ring-[#0E2A47]/10">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#E8B464]/15">
          <ShieldCheck className="h-6 w-6 text-[#7A5520]" aria-hidden="true" />
        </div>
        <h2 className="mt-5 text-lg font-semibold text-[#19295B]">
          {t(
            managedByEnterpriseOwner
              ? "verification.enterpriseManagedGateTitle"
              : "verification.gateTitle",
          )}
        </h2>
        <p className="mt-2 text-sm leading-6 text-[#0E2A47]/60">
          {t(
            managedByEnterpriseOwner
              ? "verification.enterpriseManagedGateDescription"
              : "verification.gateDescription",
          )}
        </p>
        {!managedByEnterpriseOwner ? (
          <Link
            to={`/verification?redirect=${encodeURIComponent(pathname)}`}
            className="mt-6 inline-flex h-11 items-center justify-center rounded-xl bg-[#0E2A47] px-6 text-sm font-semibold text-white hover:bg-[#19295B]"
          >
            {t("verification.gateAction")}
          </Link>
        ) : null}
      </div>
    </div>
  );
}
