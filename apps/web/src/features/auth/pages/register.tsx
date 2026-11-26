// 注册页编排者:按 provider 二选一渲染国内(logto:邮箱验证码+密码,注册即登录;手机号走登录页验证码自动注册)
// / 国际(auth0:邮箱密码,需邮件链接验证)注册面板,
// 共用部分(已登录跳转、AuthLayout 外壳、协议勾选、error/notice、注册后导航)留在这里。
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/use-auth";
import { getSafeAuthRedirect, isExternalAuthRedirect } from "@/features/auth/auth-redirect";
import { isDomesticDeployment } from "@/features/auth/auth-config";
import { AuthAgreement, AuthLayout } from "./auth-layout";
import { DomesticRegisterPanel } from "../components/domestic-register-panel";
import { InternationalRegisterPanel } from "../components/international-register-panel";
import type { RegisterPanelProps } from "../components/register-panel-props";

export function RegisterPage() {
  // provider 二选一:logto(国内)/ auth0(国际)。非 logto 一律走国际面板。
  const isDomestic = isDomesticDeployment();

  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [agreementAccepted, setAgreementAccepted] = useState(false);
  const redirect = getSafeAuthRedirect(searchParams.get("redirect"));

  useEffect(() => {
    if (user && isExternalAuthRedirect(redirect)) {
      window.location.replace(redirect);
    }
  }, [redirect, user]);

  const finishRegister = useCallback(() => {
    navigate("/api-keys?create=1");
  }, [navigate]);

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

  // 国内版（logto）注册不再支持邮箱注册：手机号经登录页验证码登录自动建号，
  // 故直接访问 /register 一律导回登录页（注册 tab 也已隐藏，见 auth-layout）。
  if (isDomestic) {
    return <Navigate to={`/login${redirect ? `?redirect=${encodeURIComponent(redirect)}` : ""}`} replace />;
  }

  const panelProps: RegisterPanelProps = {
    agreementAccepted,
    onError: setError,
    onNotice: setNotice,
    onSuccess: finishRegister,
  };

  return (
    <AuthLayout
      mode="register"
      title={t("auth.registerPageTitle")}
      description={t(isDomestic ? "auth.registerDescriptionLogto" : "auth.registerDescription")}
      error={error}
      notice={notice}
    >
      {isDomestic ? (
        <DomesticRegisterPanel {...panelProps} />
      ) : (
        <InternationalRegisterPanel {...panelProps} />
      )}

      <AuthAgreement
        checked={agreementAccepted}
        onCheckedChange={(checked) => {
          setAgreementAccepted(checked);
          if (checked && error === t("auth.agreementRequired")) {
            setError("");
          }
        }}
      />
    </AuthLayout>
  );
}
