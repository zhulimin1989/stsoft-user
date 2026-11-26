// 国内版(logto)登录面板:手机验证码 / 密码 两个 tab + 微信扫码。
// 短信「发验证码」前强制接阿里云验证码 2.0（人机验证），SceneId/prefix 为公开客户端标识、
// 写死在代码里，不再走构建期 VITE_ 注入——缺票即视为系统配置不完整。
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { AuthApiError, sendLogtoSms } from "@/lib/auth";
import { useLoginSmsCaptcha } from "../use-login-sms-captcha";
import { getAuthConfig } from "@/features/auth/auth-config";
import { redirectToLogto } from "@/features/auth/oidc";
import { AuthAgreement, AuthField, AuthSecondaryButton } from "../pages/auth-layout";
import { EmailPasswordForm } from "./email-password-form";
import { ForgotPasswordDialog } from "./forgot-password-dialog";
import type { LoginPanelProps } from "./login-panel-props";

const PHONE_RE = /^1\d{10}$/;
// 微信社会化登录暂未接通，先隐藏入口（接通后翻 true 即可恢复，代码保留）。
const WECHAT_ENABLED = false;

export function DomesticLoginPanel({
  redirect,
  agreementAccepted,
  onAgreementChange,
  onError,
  onNotice,
  onSuccess,
}: LoginPanelProps) {
  const { t } = useTranslation();
  const { loginByLogtoAccount, loginByPhoneCode, logout } = useAuth();
  const { logtoConfigured, smsEnabled } = getAuthConfig();

  const [loginMethod, setLoginMethod] = useState<"password" | "sms">(smsEnabled ? "sms" : "password");
  // account 可为手机号或邮箱（国内版密码登录支持手机号+密码 或 邮箱+密码）
  const [account, setAccount] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [smsCode, setSmsCode] = useState("");
  const [smsCountdown, setSmsCountdown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [agreementAttention, setAgreementAttention] = useState(false);
  const agreementAttentionTimer = useRef<number | null>(null);
  const captcha = useLoginSmsCaptcha();
  // 短信验证码重发倒计时
  useEffect(() => {
    if (smsCountdown <= 0) return;
    const timer = setTimeout(() => setSmsCountdown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [smsCountdown]);

  useEffect(() => {
    return () => {
      if (agreementAttentionTimer.current !== null) {
        window.clearTimeout(agreementAttentionTimer.current);
      }
    };
  }, []);

  const cbRef = useRef({ phone, agreementAccepted, loginMethod, forgotOpen });
  cbRef.current = { phone, agreementAccepted, loginMethod, forgotOpen };

  function handleForgotOpenChange(open: boolean) {
    captcha.cancel();
    setForgotOpen(open);
  }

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

  function isValidAccount(v: string): boolean {
    // 含 @ 则校验邮箱格式，否则按手机号格式
    return v.includes("@") ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) : PHONE_RE.test(v);
  }

  async function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    onError("");
    onNotice("");
    if (!isValidAccount(account)) {
      onError(t("auth.accountFormatInvalid"));
      return;
    }
    if (!password) {
      onError(t("auth.passwordEmpty"));
      return;
    }
    if (!ensureAgreement()) return;
    setLoading(true);
    try {
      await loginByLogtoAccount(account, password);
      onSuccess();
    } catch (err) {
      if (cbRef.current.loginMethod !== "password") return;
      if (err instanceof AuthApiError && err.code === "PASSWORD_MIGRATION_REQUIRED") {
        onError(err.message || t("auth.passwordMigrationRequired"));
        handleForgotOpenChange(true);
      } else {
        onError(err instanceof Error ? err.message : t("auth.loginFailed"));
      }
    } finally {
      setLoading(false);
    }
  }


  async function handleSmsSubmit(e: React.FormEvent) {
    e.preventDefault();
    onError("");
    onNotice("");
    if (!phone || !smsCode) {
      onError(t("auth.phoneCodeRequired"));
      return;
    }
    if (!ensureAgreement()) return;
    setLoading(true);
    try {
      await loginByPhoneCode(phone, smsCode);
      onSuccess();
    } catch (err) {
      onError(err instanceof Error ? err.message : t("auth.loginFailed"));
    } finally {
      setLoading(false);
    }
  }

  async function handleWechatLogin() {
    if (!ensureAgreement()) return;
    if (!logtoConfigured) {
      onNotice("");
      onError(t("auth.logtoNotConfigured"));
      return;
    }
    await redirectToLogto({ redirect, logout, social: true });
  }

  // 可见按钮只看手机号 / 倒计时；协议未勾不再禁用 —— 点击时提示后 return（不触发隐藏 trigger）。
  // 阿里云 SDK 仍只在隐藏 trigger 上绑 onclick，可见按钮永远不进入 SDK 的拼图流程。
  const phoneValid = PHONE_RE.test(phone);
  const sendDisabled = smsCountdown > 0 || !captcha.ready || !phoneValid;

  function handleSendCodeClick() {
    if (!phoneValid) return;
    if (!ensureAgreement()) return;
    const requestedPhone = phone;
    const started = captcha.request({
      verify: async (ticket) => {
        const current = cbRef.current;
        if (current.loginMethod !== "sms" || current.forgotOpen || current.phone !== requestedPhone) {
          return { captchaResult: true, bizResult: false };
        }
        if (!current.agreementAccepted) {
          onError(t("auth.agreementRequired"));
          return { captchaResult: true, bizResult: false };
        }
        const result = await sendLogtoSms(requestedPhone, ticket);
        if (result.captchaVerifyResult && !result.bizResult) throw new Error(t("auth.smsCodeSendFailed"));
        return { captchaResult: result.captchaVerifyResult, bizResult: result.bizResult };
      },
      onSuccess: () => {
        const current = cbRef.current;
        if (current.phone !== requestedPhone || current.loginMethod !== "sms" || current.forgotOpen) return;
        onNotice(t("auth.smsCodeSent"));
        setSmsCountdown(60);
      },
      onError: (err) => onError(err instanceof Error ? err.message : t("auth.smsCodeSendFailed")),
    });
    if (!started) onError(t("auth.smsCodeSendFailed"));
  }

  return (
    <>
      <div className="mt-6 grid grid-cols-2 gap-1 rounded-xl bg-[#F1ECE2] p-1">
        {(["sms", "password"] as const).map((method) => (
          <button
            key={method}
            disabled={method === "sms" && !smsEnabled}
            type="button"
            onClick={() => {
              captcha.cancel();
              setForgotOpen(false);
              setSmsCode("");
              setLoginMethod(method);
              onError("");
              onNotice("");
            }}
            className={`h-9 rounded-lg text-sm font-medium transition-colors ${
              loginMethod === method
                ? "bg-white text-[#0E2A47] shadow-sm"
                : "text-[#8B94A3] hover:text-[#0E2A47]"
            }`}
          >
            {method === "password" ? t("auth.passwordLogin") : t("auth.smsLogin")}
          </button>
        ))}
      </div>

      {/* Keep form inputs when changing login methods. The shared captcha lives outside both forms. */}
      <div className={loginMethod === "password" ? "" : "hidden"}>
        <EmailPasswordForm
          email={account}
          password={password}
          onEmailChange={setAccount}
          onPasswordChange={setPassword}
          onSubmit={handlePasswordSubmit}
          loading={loading}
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
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            onClick={() => handleForgotOpenChange(true)}
            className="rounded-md px-3 py-2 text-sm font-medium text-[#7A5520] transition-colors hover:bg-[#E8B464]/12 hover:text-[#0E2A47]"
          >
            {t("auth.forgotPassword")}
          </button>
        </div>
      </div>

      <form
        onSubmit={handleSmsSubmit}
        className={`mt-6 space-y-6 ${loginMethod === "sms" ? "" : "hidden"}`}
      >
        <AuthField
          id="phone"
          label={t("auth.phone")}
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder={t("auth.phonePlaceholder")}
          autoComplete="tel"
          inputMode="numeric"
        />

        <div className="flex items-end gap-3">
          <div className="flex-1">
            <AuthField
              id="smsCode"
              label={t("auth.smsCode")}
              value={smsCode}
              onChange={(e) => setSmsCode(e.target.value)}
              placeholder={t("auth.smsCodePlaceholder")}
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
            />
          </div>
          {/* 可见的「获取验证码」按钮：协议未勾时点击提示而不触发拼图。 */}
          <button
            type="button"
            disabled={sendDisabled}
            onClick={handleSendCodeClick}
            className="h-12 shrink-0 rounded-lg border border-[#0E2A47]/12 px-4 text-sm font-medium text-[#0E2A47] transition-colors hover:bg-[#FAFAF7] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {smsCountdown > 0
              ? t("auth.smsCodeResend", { seconds: smsCountdown })
              : t("auth.sendSmsCode")}
          </button>
        </div>

        <AuthAgreement
          checked={agreementAccepted}
          onCheckedChange={handleAgreementChange}
          attention={agreementAttention}
          className="mt-0"
        />

        <Button
          type="submit"
          className="h-12 w-full rounded-xl bg-[#0E2A47] text-[15px] font-semibold text-white shadow-[0_12px_24px_-14px_rgba(14,42,71,0.55)] hover:bg-[#19295B]"
          size="lg"
          disabled={loading}
        >
          {loading ? t("auth.signingIn") : t("auth.login")}
        </Button>

        <p className="text-xs text-[#8B94A3]">{t("auth.smsAutoRegisterHint")}</p>
      </form>

      {WECHAT_ENABLED && (
        <>
          <div className="mt-5 flex items-center gap-3">
            <div className="h-px flex-1 bg-[#0E2A47]/10" />
            <span className="text-xs font-medium uppercase text-[#8B94A3]">{t("auth.or")}</span>
            <div className="h-px flex-1 bg-[#0E2A47]/10" />
          </div>

          <div className="mt-5">
            <AuthSecondaryButton
              onClick={handleWechatLogin}
              icon={<MessageCircle className="h-4 w-4 text-[#07C160]" />}
              disabled={!agreementAccepted}
            >
              {t("auth.wechat")}
            </AuthSecondaryButton>
          </div>
        </>
      )}

      <ForgotPasswordDialog
        open={forgotOpen}
        onOpenChange={handleForgotOpenChange}
        requestCaptcha={captcha.request}
        captchaReady={captcha.ready}
        defaultPhone={account}
        onSuccess={onNotice}
      />
      <button ref={captcha.triggerRef} id={captcha.buttonId} type="button" className="hidden" aria-hidden="true" tabIndex={-1} />
      <div id={captcha.containerId} className="relative z-[1100]" />
    </>
  );
}
