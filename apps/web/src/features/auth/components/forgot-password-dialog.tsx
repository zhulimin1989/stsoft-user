// 登录页「忘记密码」弹窗（国内版，未登录）：手机号 + 验证码 + 新密码。
// 发码前强制接阿里云验证码 2.0 人机验证，与登录共用一个实例。
// 流程：校验账号已注册，再向共享控件提交本次重置密码发码任务。
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AuthField, AuthPasswordField } from "../pages/auth-layout";
import type { LoginSmsCaptchaRequest } from "../use-login-sms-captcha";
import { checkForgotPhoneRegistered, sendForgotPasswordSms, resetForgotPassword } from "@/lib/auth";

const PHONE_RE = /^1\d{10}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_RE = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;

export function ForgotPasswordDialog({
  open,
  onOpenChange,
  defaultPhone = "",
  onSuccess,
  requestCaptcha,
  captchaReady,
}: {
  requestCaptcha: (request: LoginSmsCaptchaRequest) => boolean;
  captchaReady: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 预填登录页已输入的手机号。 */
  defaultPhone?: string;
  /** 重置成功后通知登录页（展示「请用新密码登录」提示）。 */
  onSuccess: (msg: string) => void;
}) {
  const { t } = useTranslation();
  const [phone, setPhone] = useState(defaultPhone);
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pwdVisible, setPwdVisible] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (countdown <= 0) return;
    const id = setTimeout(() => setCountdown((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [countdown]);

  const isEmail = phone.includes("@");
  const phoneValid = PHONE_RE.test(phone) || EMAIL_RE.test(phone);

  useEffect(() => { if (open) setPhone(defaultPhone); }, [open, defaultPhone]);

  const currentRef = useRef({ open, phone });
  currentRef.current = { open, phone };
  const attemptRef = useRef(0);
  useEffect(() => {
    attemptRef.current += 1;
    setChecking(false);
    if (!open) {
      setCode("");
      setNewPassword("");
      setConfirm("");
      setError("");
      setNotice("");
    }
  }, [open, phone]);

  async function handleSendClick() {
    setError("");
    setNotice("");
    if (!phoneValid) {
      setError(t("auth.phoneInvalid"));
      return;
    }
    const requestedPhone = phone;
    const attempt = ++attemptRef.current;
    const isCurrent = () => currentRef.current.open && currentRef.current.phone === requestedPhone && attemptRef.current === attempt;
    setChecking(true);
    try {
      await checkForgotPhoneRegistered(requestedPhone);
      // A registration check may finish after recovery was closed or reopened.
      if (!isCurrent()) return;
      const started = requestCaptcha({
        verify: async (ticket) => {
          if (!isCurrent()) return { captchaResult: true, bizResult: false };
          const result = await sendForgotPasswordSms(requestedPhone, ticket);
          if (result.captchaVerifyResult && !result.bizResult) throw new Error(t("auth.smsCodeSendFailed"));
          return { captchaResult: result.captchaVerifyResult, bizResult: result.bizResult };
        },
        onSuccess: () => {
          if (!isCurrent()) return;
          setError("");
          setNotice(t("auth.smsCodeSent"));
          setCountdown(60);
        },
        onError: (err) => {
          if (isCurrent()) setError(err instanceof Error ? err.message : t("auth.smsCodeSendFailed"));
        },
      });
      if (!started) setError(t("auth.smsCodeSendFailed"));
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : t("auth.smsCodeSendFailed"));
    } finally {
      if (isCurrent()) setChecking(false);
    }
  }

  function close() {
    attemptRef.current += 1;
    setCode("");
    setNewPassword("");
    setConfirm("");
    setError("");
    setNotice("");
    onOpenChange(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    if (!phoneValid) {
      setError(t("auth.phoneInvalid"));
      return;
    }
    if (!code) {
      setError(t("auth.smsCodePlaceholder"));
      return;
    }
    if (!PASSWORD_RE.test(newPassword)) {
      setError(t("profile.security.passwordPolicy"));
      return;
    }
    if (newPassword !== confirm) {
      setError(t("auth.passwordMismatch"));
      return;
    }
    setLoading(true);
    try {
      await resetForgotPassword(phone, code, newPassword);
      onSuccess(t("auth.resetPasswordDone"));
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.loginFailed"));
    } finally {
      setLoading(false);
    }
  }

  const sendDisabled = countdown > 0 || !captchaReady || checking || !phoneValid;

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("auth.forgotPasswordTitle")}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5">
          <AuthField
            id="fp-phone"
            label={isEmail ? t("auth.email") : t("auth.phone")}
            type="text"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder={t("auth.phonePlaceholder")}
            autoComplete="tel"
          />

          <div className="flex items-end gap-3">
            <div className="flex-1">
              <AuthField
                id="fp-code"
                label={t("auth.smsCode")}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={t("auth.smsCodePlaceholder")}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
              />
            </div>
            {/* Validate registration before requesting the shared captcha. */}
            <button
              id="forgot-send-btn"
              type="button"
              disabled={sendDisabled}
              onClick={handleSendClick}
              className="h-11 shrink-0 whitespace-nowrap rounded-lg border border-[#0E2A47]/12 px-4 text-sm font-medium text-[#0E2A47] transition-colors hover:bg-[#FAFAF7] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {countdown > 0
                ? t("auth.smsCodeResend", { seconds: countdown })
                : checking
                  ? t("common.loading")
                  : t("auth.sendSmsCode")}
            </button>
          </div>

          <AuthPasswordField
            id="fp-new"
            label={t("profile.fields.newPassword")}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={t("profile.security.passwordHint")}
            autoComplete="new-password"
            visible={pwdVisible}
            onToggleVisible={() => setPwdVisible((v) => !v)}
          />

          <AuthPasswordField
            id="fp-confirm"
            label={t("profile.fields.confirmPassword")}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder={t("profile.fields.confirmPassword")}
            autoComplete="new-password"
            visible={pwdVisible}
            onToggleVisible={() => setPwdVisible((v) => !v)}
          />

          {error ? (
            <p className="rounded-lg border border-[#C85A54]/20 bg-[#C85A54]/10 p-2.5 text-sm text-[#A33D38]">
              {error}
            </p>
          ) : notice ? (
            <p className="rounded-lg border border-[#E8B464]/35 bg-[#E8B464]/10 p-2.5 text-sm text-[#7A5520]">
              {notice}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={loading}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={loading}>
              {loading ? t("common.loading") : t("common.confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
