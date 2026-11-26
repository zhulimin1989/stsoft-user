// 登录页「忘记密码」弹窗（海外 Logto，未登录）：邮箱 + 邮箱验证码 + 新密码。
// 发码接口对未注册邮箱也返回成功（后端不暴露账号是否存在），所以这里只提示「若已注册会收到验证码」。
import { useEffect, useState } from "react";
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
import { logtoResetPassword, sendLogtoEmailCode } from "@/lib/auth";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function EmailForgotPasswordDialog({
  open,
  onOpenChange,
  defaultEmail = "",
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 预填登录页已输入的邮箱。 */
  defaultEmail?: string;
  /** 重置成功后通知登录页（展示「请用新密码登录」提示）。 */
  onSuccess: (msg: string) => void;
}) {
  const { t } = useTranslation();
  const [email, setEmail] = useState(defaultEmail);
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pwdVisible, setPwdVisible] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (open) setEmail(defaultEmail);
  }, [open, defaultEmail]);

  useEffect(() => {
    if (countdown <= 0) return;
    const id = setTimeout(() => setCountdown((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [countdown]);

  const emailValid = EMAIL_RE.test(email.trim());

  async function handleSend() {
    setError("");
    setNotice("");
    if (!emailValid) {
      setError(t("auth.emailInvalid"));
      return;
    }
    setSending(true);
    try {
      await sendLogtoEmailCode(email.trim(), "reset");
      setNotice(t("auth.forgotPasswordEmailHint"));
      setCountdown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.emailCodeSendFailed"));
    } finally {
      setSending(false);
    }
  }

  function close() {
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
    if (!emailValid) {
      setError(t("auth.emailInvalid"));
      return;
    }
    if (!code.trim()) {
      setError(t("auth.emailCodeRequired"));
      return;
    }
    if (newPassword.length < 8) {
      setError(t("auth.passwordTooShort"));
      return;
    }
    if (newPassword !== confirm) {
      setError(t("auth.passwordMismatch"));
      return;
    }
    setLoading(true);
    try {
      await logtoResetPassword(email.trim(), code.trim(), newPassword);
      onSuccess(t("auth.resetPasswordDone"));
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.resetFailed"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("auth.forgotPasswordTitle")}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5">
          <AuthField
            id="efp-email"
            label={t("auth.email")}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            autoComplete="email"
          />

          <div className="flex items-end gap-3">
            <div className="flex-1">
              <AuthField
                id="efp-code"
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
              disabled={countdown > 0 || sending || !emailValid}
              onClick={handleSend}
              className="h-11 shrink-0 whitespace-nowrap rounded-lg border border-[#0E2A47]/12 px-4 text-sm font-medium text-[#0E2A47] transition-colors hover:bg-[#FAFAF7] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {countdown > 0
                ? t("auth.smsCodeResend", { seconds: countdown })
                : sending
                  ? t("auth.emailCodeSending")
                  : t("auth.sendEmailCode")}
            </button>
          </div>

          <AuthPasswordField
            id="efp-new"
            label={t("profile.fields.newPassword")}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={t("auth.passwordMinPlaceholder")}
            autoComplete="new-password"
            visible={pwdVisible}
            onToggleVisible={() => setPwdVisible((v) => !v)}
          />

          <AuthPasswordField
            id="efp-confirm"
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
