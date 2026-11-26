// 国际版登录面板:邮箱密码登录 + Google / GitHub 社会化登录。
// 身份源为 Auth0 或 Logto(后端 AUTH_IDP=logto):Logto 下社交登录跳 Logto,忘记密码走邮箱验证码弹窗。
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Github } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { getAuthConfig } from "@/features/auth/auth-config";
import {
  redirectToAuth0,
  redirectToOverseasLogto,
  requestAuth0PasswordReset,
  type Auth0Connection,
} from "@/features/auth/oidc";
import { AuthAgreement, AuthSecondaryButton } from "../pages/auth-layout";
import { EmailPasswordForm } from "./email-password-form";
import { EmailForgotPasswordDialog } from "./email-forgot-password-dialog";
import type { LoginPanelProps } from "./login-panel-props";

export function InternationalLoginPanel({
  redirect,
  agreementAccepted,
  onAgreementChange,
  onError,
  onNotice,
  onSuccess,
}: LoginPanelProps) {
  const { t } = useTranslation();
  const { login, logout } = useAuth();
  const { auth0Configured, overseasLogto, logtoConfigured } = getAuthConfig();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [agreementAttention, setAgreementAttention] = useState(false);
  const agreementAttentionTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (agreementAttentionTimer.current !== null) {
        window.clearTimeout(agreementAttentionTimer.current);
      }
    };
  }, []);

  function ensureAgreement(): boolean {
    if (!agreementAccepted) {
      onNotice("");
      onError("");
      setAgreementAttention(true);
      if (agreementAttentionTimer.current !== null) {
        window.clearTimeout(agreementAttentionTimer.current);
      }
      agreementAttentionTimer.current = window.setTimeout(() => {
        setAgreementAttention(false);
        agreementAttentionTimer.current = null;
      }, 1400);
      toast.warning(t("auth.agreementRequired"), { id: "auth-agreement-required" });
      return false;
    }
    return true;
  }

  function handleAgreementChange(checked: boolean) {
    onAgreementChange(checked);
    if (checked) {
      setAgreementAttention(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    onError("");
    onNotice("");
    if (!email || !password) {
      onError(t("auth.emailPasswordRequired"));
      return;
    }
    if (!ensureAgreement()) return;
    setLoading(true);
    try {
      await login(email, password);
      onSuccess();
    } catch (err) {
      onError(err instanceof Error ? err.message : t("auth.loginFailed"));
    } finally {
      setLoading(false);
    }
  }

  async function handleForgotPassword() {
    onError("");
    onNotice("");
    if (overseasLogto) {
      setForgotOpen(true);
      return;
    }
    const normalizedEmail = email.trim();
    if (!normalizedEmail) {
      onError(t("auth.resetEmailRequired"));
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      onError(t("auth.emailInvalid"));
      return;
    }
    setResetting(true);
    try {
      await requestAuth0PasswordReset(
        normalizedEmail,
        t("auth.resetFailed"),
        t("auth.auth0NotConfigured"),
      );
      onNotice(t("auth.resetNotice"));
    } catch (err) {
      onError(err instanceof Error ? err.message : t("auth.resetFailed"));
    } finally {
      setResetting(false);
    }
  }

  async function handleSocialLogin(connection: Auth0Connection) {
    if (!ensureAgreement()) return;
    if (overseasLogto) {
      if (!logtoConfigured) {
        onNotice("");
        onError(t("auth.logtoNotConfigured"));
        return;
      }
      await redirectToOverseasLogto({ connection, redirect, logout });
      return;
    }
    if (!auth0Configured) {
      onNotice("");
      onError(t("auth.auth0NotConfigured"));
      return;
    }
    await redirectToAuth0({ connection, redirect, logout });
  }

  return (
    <>
      <EmailPasswordForm
        emailOnly
        email={email}
        password={password}
        onEmailChange={setEmail}
        onPasswordChange={setPassword}
        onSubmit={handleSubmit}
        onForgot={handleForgotPassword}
        loading={loading}
        resetting={resetting}
        passwordVisible={passwordVisible}
        onToggleVisible={() => setPasswordVisible((v) => !v)}
        beforeSubmit={
          <AuthAgreement
            checked={agreementAccepted}
            onCheckedChange={handleAgreementChange}
            attention={agreementAttention}
            className="mt-0"
          />
        }
      />

      <div className="mt-5 flex items-center gap-3">
        <div className="h-px flex-1 bg-[#0E2A47]/10" />
        <span className="text-xs font-medium uppercase text-[#8B94A3]">{t("auth.or")}</span>
        <div className="h-px flex-1 bg-[#0E2A47]/10" />
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3">
        <AuthSecondaryButton
          onClick={() => handleSocialLogin("google-oauth2")}
          icon={<GoogleIcon />}
        >
          Google
        </AuthSecondaryButton>
        <AuthSecondaryButton
          onClick={() => handleSocialLogin("github")}
          icon={<Github className="h-4 w-4" />}
        >
          GitHub
        </AuthSecondaryButton>
      </div>

      {overseasLogto ? (
        <EmailForgotPasswordDialog
          open={forgotOpen}
          onOpenChange={setForgotOpen}
          defaultEmail={email.trim()}
          onSuccess={(msg) => {
            onError("");
            onNotice(msg);
          }}
        />
      ) : null}
    </>
  );
}

function GoogleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" className="h-[18px] w-[18px]" focusable="false">
      <path
        fill="#FFC107"
        d="M43.61 20.08H42V20H24v8h11.3C33.65 32.66 29.22 36 24 36c-6.63 0-12-5.37-12-12s5.37-12 12-12c3.06 0 5.84 1.15 7.96 3.04l5.66-5.66C34.05 6.05 29.27 4 24 4 12.95 4 4 12.95 4 24s8.95 20 20 20 20-8.95 20-20c0-1.34-.14-2.65-.39-3.92z"
      />
      <path
        fill="#FF3D00"
        d="m6.31 14.69 6.57 4.82C14.65 15.11 18.96 12 24 12c3.06 0 5.84 1.15 7.96 3.04l5.66-5.66C34.05 6.05 29.27 4 24 4 16.32 4 9.66 8.34 6.31 14.69z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.17 0 9.86-1.98 13.41-5.19l-6.19-5.24C29.21 35.09 26.72 36 24 36c-5.2 0-9.62-3.32-11.28-7.95l-6.52 5.03C9.5 39.56 16.23 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.61 20.08H42V20H24v8h11.3a12.03 12.03 0 0 1-4.08 5.57l6.19 5.24C36.97 39.2 44 34 44 24c0-1.34-.14-2.65-.39-3.92z"
      />
    </svg>
  );
}
