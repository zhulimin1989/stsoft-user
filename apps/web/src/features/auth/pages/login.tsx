// 登录页编排者:按 provider 二选一渲染国内(logto)/ 国际(auth0)登录面板,
// 共用部分(已登录跳转、?auto=auth0 直拉、AuthLayout 外壳、协议勾选、error/notice、登录后导航)留在这里。
import { useNavigate, useSearchParams, Navigate } from "react-router-dom";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/use-auth";
import { getSafeAuthRedirect, isExternalAuthRedirect } from "@/features/auth/auth-redirect";
import { getAuthConfig, isDomesticDeployment } from "@/features/auth/auth-config";
import { redirectToAuth0 } from "@/features/auth/oidc";
import { AuthLayout } from "./auth-layout";
import { DomesticLoginPanel } from "../components/domestic-login-panel";
import { InternationalLoginPanel } from "../components/international-login-panel";
import type { LoginPanelProps } from "../components/login-panel-props";

export function LoginPage() {
  // provider 二选一:logto(国内)/ auth0(国际)。非 logto 一律走国际面板。
  const { auth0Configured } = getAuthConfig();
  const isDomestic = isDomesticDeployment();

  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user, loading: authLoading, logout } = useAuth();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [agreementAccepted, setAgreementAccepted] = useState(false);

  const redirect = getSafeAuthRedirect(searchParams.get("redirect"));
  const autoAuth0 = searchParams.get("auto") === "auth0";

  // ?auto=auth0 深链:直接拉起 Auth0(仅国际版响应)。
  const startAutoAuth0 = useCallback(async () => {
    if (!auth0Configured) {
      setNotice("");
      setError(t("auth.auth0NotConfigured"));
      return;
    }
    await redirectToAuth0({ redirect, logout });
  }, [auth0Configured, redirect, logout, t]);

  useEffect(() => {
    if (!authLoading && !user && autoAuth0 && !isDomestic) {
      startAutoAuth0();
    }
  }, [authLoading, autoAuth0, isDomestic, startAutoAuth0, user]);

  useEffect(() => {
    if (user && isExternalAuthRedirect(redirect)) {
      window.location.replace(redirect);
    }
  }, [redirect, user]);

  const finishLogin = useCallback(() => {
    if (isExternalAuthRedirect(redirect)) {
      window.location.assign(redirect);
      return;
    }
    navigate(redirect);
  }, [navigate, redirect]);

  if (user) {
    if (isExternalAuthRedirect(redirect)) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] text-sm text-[#0E2A47]/60">
          {t("auth.autoDescription")}
        </div>
      );
    }
    return <Navigate to={redirect} replace />;
  }

  if (autoAuth0 && !isDomestic) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] px-4">
        <div className="w-full max-w-sm text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-white shadow-sm ring-1 ring-[#0E2A47]/10">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#0E2A47]/20 border-t-[#0E2A47]" />
          </div>
          <h1 className="mt-5 text-lg font-semibold text-[#19295B]">{t("auth.autoTitle")}</h1>
          <p className={`mt-2 text-sm ${error ? "text-red-600" : "text-[#0E2A47]/60"}`}>
            {error || t("auth.autoDescription")}
          </p>
          <button
            type="button"
            onClick={startAutoAuth0}
            className="mt-6 text-sm font-medium text-[#0E2A47] hover:text-[#19295B]"
          >
            {t("auth.autoContinue")}
          </button>
        </div>
      </div>
    );
  }

  const handleAgreementChange = (checked: boolean) => {
    setAgreementAccepted(checked);
    if (checked && error === t("auth.agreementRequired")) {
      setError("");
    }
  };

  const panelProps: LoginPanelProps = {
    redirect,
    agreementAccepted,
    onAgreementChange: handleAgreementChange,
    onError: setError,
    onNotice: setNotice,
    onSuccess: finishLogin,
  };

  return (
    <AuthLayout
      mode="login"
      title={t("auth.loginPageTitle")}
      description={t(isDomestic ? "auth.loginDescriptionLogto" : "auth.loginDescription")}
      error={error}
      notice={notice}
    >
      {isDomestic ? (
        <DomesticLoginPanel {...panelProps} />
      ) : (
        <InternationalLoginPanel {...panelProps} />
      )}
    </AuthLayout>
  );
}
