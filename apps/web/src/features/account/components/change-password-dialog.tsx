// 修改登录密码弹窗（国内版）：当前手机或邮箱验证码 + 新密码 + 确认。
// 走 Logto 忘记密码流程（无需旧密码），设置的是 Logto 密码，与「手机号 + 密码」登录闭环。
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AuthField, AuthPasswordField } from "@/features/auth/pages/auth-layout";
import { maskPhone, maskEmail } from "@/lib/utils";
import { sendSecuritySms, sendSecurityEmailCode, resetLoginPasswordBySms } from "@/lib/auth";
import { securityChannel } from "./security-contact";
import { SendCodeButton } from "./send-code-button";

const PASSWORD_RE = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;

export function ChangePasswordDialog({
  open,
  onOpenChange,
  phone,
  email = "",
  smsEnabled = false,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  phone: string;
  email?: string;
  smsEnabled?: boolean;
  onSuccess: (msg: string) => void;
}) {
  const { t } = useTranslation();
  const channel = securityChannel(phone, email, smsEnabled);
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pwdVisible, setPwdVisible] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  function reset() {
    setCode("");
    setNewPassword("");
    setConfirm("");
    setError("");
  }

  function close() {
    reset();
    onOpenChange(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!channel) { setError(t("profile.security.verificationUnavailable")); return; }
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
      await resetLoginPasswordBySms(code, newPassword, channel);
      onSuccess(t("profile.security.passwordChanged"));
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("profile.toast.passwordSaveFailed"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("profile.security.changePasswordTitle")}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <p className="mb-2 block text-xs font-semibold uppercase text-[#8B94A3]">
              {channel === "email" ? t("auth.email") : t("profile.security.currentPhone")}
            </p>
            <p className="font-mono text-sm font-semibold text-[#2A2F3A]">{channel === "email" ? maskEmail(email) : maskPhone(phone)}</p>
          </div>

          <div className="flex items-end gap-3">
            <div className="flex-1">
              <AuthField
                id="cp-code"
                label={t("auth.smsCode")}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={t("auth.smsCodePlaceholder")}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
              />
            </div>
            <SendCodeButton onSend={() => channel === "email" ? sendSecurityEmailCode("reset-password") : sendSecuritySms("reset-password")} onError={setError} disabled={!channel} />
          </div>

          <AuthPasswordField
            id="cp-new"
            label={t("profile.fields.newPassword")}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={t("profile.security.passwordHint")}
            autoComplete="new-password"
            visible={pwdVisible}
            onToggleVisible={() => setPwdVisible((v) => !v)}
          />

          <AuthPasswordField
            id="cp-confirm"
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
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={loading}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={loading || !channel}>
              {loading ? t("common.loading") : t("common.confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
