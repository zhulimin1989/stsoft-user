// 国际版注册面板:「昵称 + 邮箱 + 密码 + 确认密码」注册。
// - Auth0：提交 /auth/auth0-register，注册后需收邮件完成验证，不自动登录。
// - Logto（后端 AUTH_IDP=logto）：多一个邮箱验证码，提交 /auth/logto/register，成功即登录。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { getAuthConfig } from "@/features/auth/auth-config";
import { useAuth } from "@/hooks/use-auth";
import { auth0Register, logtoRegister, sendLogtoEmailCode } from "@/lib/auth";
import { AuthField, AuthPasswordField } from "../pages/auth-layout";
import type { RegisterPanelProps } from "./register-panel-props";

export function InternationalRegisterPanel({
  agreementAccepted,
  onError,
  onNotice,
  onSuccess,
}: RegisterPanelProps) {
  const { t } = useTranslation();
  const { refresh } = useAuth();
  const { overseasLogto } = getAuthConfig();
  const [code, setCode] = useState("");
  const [countdown, setCountdown] = useState(0);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (countdown <= 0) return;
    const id = setTimeout(() => setCountdown((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [countdown]);

  async function handleSendCode() {
    onError("");
    onNotice("");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      onError(t("auth.emailInvalid"));
      return;
    }
    setSending(true);
    try {
      await sendLogtoEmailCode(email.trim(), "register");
      onNotice(t("auth.emailCodeSent"));
      setCountdown(60);
    } catch (err) {
      onError(err instanceof Error ? err.message : t("auth.emailCodeSendFailed"));
    } finally {
      setSending(false);
    }
  }

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [nickname, setNickname] = useState("");
  const [loading, setLoading] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [confirmPasswordVisible, setConfirmPasswordVisible] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    onError("");
    onNotice("");

    if (!email || !password) {
      onError(t("auth.emailPasswordRequired"));
      return;
    }
    if (password !== confirmPassword) {
      onError(t("auth.passwordMismatch"));
      return;
    }
    if (password.length < 8) {
      onError(t("auth.passwordTooShort"));
      return;
    }
    if (!agreementAccepted) {
      onError(t("auth.agreementRequired"));
      return;
    }
    if (overseasLogto && !code.trim()) {
      onError(t("auth.emailCodeRequired"));
      return;
    }

    setLoading(true);
    try {
      if (overseasLogto) {
        await logtoRegister(email.trim(), code.trim(), password, nickname.trim() || undefined);
        await refresh();
        onSuccess();
        return;
      }
      await auth0Register(email.trim(), password, nickname.trim() || undefined);
      setPassword("");
      setConfirmPassword("");
      onNotice(t("auth.registerVerifyNotice"));
    } catch (err) {
      onError(err instanceof Error ? err.message : t("auth.registerFailed"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-8 space-y-6">
      <AuthField
        id="nickname"
        label={t("auth.name")}
        type="text"
        value={nickname}
        onChange={(e) => setNickname(e.target.value)}
        placeholder={t("auth.namePlaceholder")}
        autoComplete="name"
        minLength={2}
        maxLength={20}
      />

      <AuthField
        id="email"
        label={t("auth.email")}
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="you@company.com"
        autoComplete="email"
      />

      {overseasLogto ? (
        <div className="flex items-end gap-3">
          <div className="flex-1">
            <AuthField
              id="emailCode"
              label={t("auth.emailCode")}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={t("auth.emailCodePlaceholder")}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
            />
          </div>
          <button
            type="button"
            disabled={countdown > 0 || sending || !email.trim()}
            onClick={handleSendCode}
            className="h-11 shrink-0 whitespace-nowrap rounded-lg border border-[#0E2A47]/12 px-4 text-sm font-medium text-[#0E2A47] transition-colors hover:bg-[#FAFAF7] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {countdown > 0
              ? t("auth.smsCodeResend", { seconds: countdown })
              : sending
                ? t("auth.emailCodeSending")
                : t("auth.sendEmailCode")}
          </button>
        </div>
      ) : null}

      <AuthPasswordField
        id="password"
        label={t("auth.password")}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder={t("auth.passwordMinPlaceholder")}
        autoComplete="new-password"
        visible={passwordVisible}
        onToggleVisible={() => setPasswordVisible((value) => !value)}
      />

      <AuthPasswordField
        id="confirmPassword"
        label={t("auth.confirmPassword")}
        value={confirmPassword}
        onChange={(e) => setConfirmPassword(e.target.value)}
        placeholder={t("auth.confirmPasswordPlaceholder")}
        autoComplete="new-password"
        visible={confirmPasswordVisible}
        onToggleVisible={() => setConfirmPasswordVisible((value) => !value)}
      />

      <Button
        type="submit"
        className="h-12 w-full rounded-xl bg-[#0E2A47] text-[15px] font-semibold text-white shadow-[0_12px_24px_-14px_rgba(14,42,71,0.55)] hover:bg-[#19295B]"
        size="lg"
        disabled={loading || !agreementAccepted}
      >
        {loading ? t("auth.registering") : t("auth.register")}
      </Button>
    </form>
  );
}
