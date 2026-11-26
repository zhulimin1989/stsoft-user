// 国内版(logto)注册面板:昵称(可选) + 邮箱 + 邮箱验证码 + 密码 + 确认密码,
// 验证码走 /auth/logto/email/register-send(CHANNEL_REGISTER),提交走
// /auth/logto/email-register,注册即登录。手机号用户不在此注册:登录页验证码登录会自动注册。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { sendLogtoRegisterEmail } from "@/lib/auth";
import { AuthField, AuthPasswordField } from "../pages/auth-layout";
import type { RegisterPanelProps } from "./register-panel-props";

export function DomesticRegisterPanel({
  agreementAccepted,
  onError,
  onNotice,
  onSuccess,
}: RegisterPanelProps) {
  const { t } = useTranslation();
  const { registerByLogtoEmail } = useAuth();

  const [email, setEmail] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [nickname, setNickname] = useState("");
  const [codeCountdown, setCodeCountdown] = useState(0);
  // 验证码实际发往的邮箱：换邮箱后旧验证码/倒计时作废
  const [sentEmail, setSentEmail] = useState("");
  const [sendLoading, setSendLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [confirmPasswordVisible, setConfirmPasswordVisible] = useState(false);

  // 验证码重发倒计时
  useEffect(() => {
    if (codeCountdown <= 0) return;
    const timer = setTimeout(() => setCodeCountdown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [codeCountdown]);

  function ensureAgreement(): boolean {
    if (!agreementAccepted) {
      onNotice("");
      onError(t("auth.agreementRequired"));
      return false;
    }
    return true;
  }

  function handleEmailChange(value: string) {
    setEmail(value);
    // 换了邮箱：旧验证码和倒计时随之作废，避免「码发给 A、提交时填 B」
    if (sentEmail && value.trim() !== sentEmail) {
      setEmailCode("");
      setCodeCountdown(0);
      setSentEmail("");
    }
  }

  async function handleSendEmailCode() {
    if (sendLoading) return;
    onError("");
    onNotice("");
    const normalizedEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      onError(t("auth.emailInvalid"));
      return;
    }
    if (!ensureAgreement()) return;
    setSendLoading(true);
    try {
      await sendLogtoRegisterEmail(normalizedEmail);
      setSentEmail(normalizedEmail);
      onNotice(t("auth.smsCodeSent"));
      setCodeCountdown(60);
    } catch (err) {
      onError(err instanceof Error ? err.message : t("auth.registerFailed"));
    } finally {
      setSendLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    onError("");
    onNotice("");

    if (!email.trim() || !emailCode) {
      onError(t("auth.emailCodeRequired"));
      return;
    }
    if (!password) {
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
    if (!ensureAgreement()) return;

    setLoading(true);
    try {
      await registerByLogtoEmail(
        email.trim(),
        emailCode.trim(),
        password,
        nickname.trim() || undefined,
      );
      onSuccess();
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
        onChange={(e) => handleEmailChange(e.target.value)}
        placeholder="you@company.com"
        autoComplete="email"
      />

      <div className="flex items-end gap-3">
        <div className="flex-1">
          <AuthField
            id="emailCode"
            label={t("auth.smsCode")}
            value={emailCode}
            onChange={(e) => setEmailCode(e.target.value)}
            placeholder={t("auth.smsCodePlaceholder")}
            autoComplete="one-time-code"
            inputMode="numeric"
            maxLength={6}
          />
        </div>
        <button
          type="button"
          onClick={handleSendEmailCode}
          disabled={codeCountdown > 0 || sendLoading}
          className="h-12 shrink-0 rounded-lg border border-[#0E2A47]/12 px-4 text-sm font-medium text-[#0E2A47] transition-colors hover:bg-[#FAFAF7] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {codeCountdown > 0
            ? t("auth.smsCodeResend", { seconds: codeCountdown })
            : sendLoading
              ? t("auth.smsCodeSending")
              : t("auth.sendSmsCode")}
        </button>
      </div>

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
