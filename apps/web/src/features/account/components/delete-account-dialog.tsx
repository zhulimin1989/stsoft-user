// 注销账号弹窗（国内版）：当前手机或邮箱验证码 step-up + 显式勾选确认 → 后端注销 Logto 并本地软删 → 登出跳登录页。
// 高危不可逆，持有会话不足以注销，必须二次验证。
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, Link } from "react-router-dom";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AuthField } from "@/features/auth/pages/auth-layout";
import { useAuth } from "@/hooks/use-auth";
import { maskPhone, maskEmail } from "@/lib/utils";
import { sendSecuritySms, sendSecurityEmailCode, deleteAccount } from "@/lib/auth";
import { securityChannel } from "./security-contact";
import { SendCodeButton } from "./send-code-button";
import { withAppBasePath } from "@/lib/api-base";

export function DeleteAccountDialog({
  open,
  onOpenChange,
  phone,
  email = "",
  smsEnabled = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  phone: string;
  email?: string;
  smsEnabled?: boolean;
}) {
  const { t } = useTranslation();
  const channel = securityChannel(phone, email, smsEnabled);
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [code, setCode] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  function close() {
    setCode("");
    setConfirmed(false);
    setError("");
    onOpenChange(false);
  }

  async function handleDelete() {
    if (!confirmed || loading) return;
    setError("");
    if (!channel) { setError(t("profile.security.verificationUnavailable")); return; }
    if (!code) {
      setError(t("auth.smsCodePlaceholder"));
      return;
    }
    setLoading(true);
    try {
      await deleteAccount(code, channel);
      await logout();
      navigate("/login", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.loginFailed"));
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("profile.security.deleteAccountTitle")}</DialogTitle>
        </DialogHeader>

        <p className="rounded-lg border border-[#C85A54]/20 bg-[#C85A54]/10 p-3 text-sm leading-6 text-[#A33D38]">
          {t("profile.security.deleteWarning")}
        </p>

        <div className="mt-4">
          <p className="mb-2 block text-xs font-semibold uppercase text-[#8B94A3]">
            {channel === "email" ? t("auth.email") : t("profile.security.currentPhone")}
          </p>
          <p className="mb-3 font-mono text-sm font-semibold text-[#2A2F3A]">{channel === "email" ? maskEmail(email) : maskPhone(phone)}</p>
          <div className="flex items-end gap-3">
            <div className="flex-1">
              <AuthField
                id="del-code"
                label={t("auth.smsCode")}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={t("auth.smsCodePlaceholder")}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
              />
            </div>
            <SendCodeButton onSend={() => channel === "email" ? sendSecurityEmailCode("delete-account") : sendSecuritySms("delete-account")} onError={setError} disabled={!channel} />
          </div>
        </div>

        <label className="mt-4 flex items-start gap-2.5 text-sm leading-5 text-[#0E2A47]/70">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-[3px] h-4 w-4 shrink-0 rounded border-[#C9CDD3] accent-[#C85A54]"
          />
          <span>
            {t("profile.security.deleteConfirmHint")}{" "}
            <Link
              to={withAppBasePath("/docs/cancellation-agreement")}
              target="_blank"
              className="underline hover:text-[#0E2A47]"
            >
              {t("profile.security.cancellationAgreement")}
            </Link>
          </span>
        </label>

        {error ? (
          <p className="mt-4 rounded-lg border border-[#C85A54]/20 bg-[#C85A54]/10 p-2.5 text-sm text-[#A33D38]">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={close} disabled={loading}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={handleDelete}
            disabled={!confirmed || !code || loading || !channel}
          >
            {loading ? t("common.loading") : t("profile.security.confirmDelete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
