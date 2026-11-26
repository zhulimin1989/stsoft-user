// 修改手机号弹窗（国内版）：当前手机验证码（授权）+ 新手机号 + 新手机验证码。
// 首次绑定使用当前邮箱验证授权；换绑使用旧手机验证授权；再校验新号并同步本地 user.phone。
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
import { AuthField } from "@/features/auth/pages/auth-layout";
import { useAuth } from "@/hooks/use-auth";
import { maskPhone, maskEmail } from "@/lib/utils";
import { sendSecuritySms, sendSecurityEmailCode, changePhone } from "@/lib/auth";
import { SendCodeButton } from "./send-code-button";

const PHONE_RE = /^1\d{10}$/;

export function ChangePhoneDialog({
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
  const { refresh } = useAuth();
  const [currentCode, setCurrentCode] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newCode, setNewCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const newPhoneValid = PHONE_RE.test(newPhone);

  function reset() {
    setCurrentCode("");
    setNewPhone("");
    setNewCode("");
    setError("");
  }

  function close() {
    reset();
    onOpenChange(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!smsEnabled || (!phone && !email)) { setError(t("profile.security.verificationUnavailable")); return; }
    if (!currentCode || !newCode) {
      setError(t("auth.smsCodePlaceholder"));
      return;
    }
    if (!newPhoneValid) {
      setError(t("auth.phoneInvalid"));
      return;
    }
    setLoading(true);
    try {
      await changePhone(currentCode, newPhone, newCode);
      await refresh();
      onSuccess(t("profile.security.phoneChanged"));
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.loginFailed"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t(phone ? "profile.security.changePhoneTitle" : "profile.security.bindPhoneTitle")}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5">
          {/* 第一步：当前手机验证码（授权） */}
          <div>
            <p className="mb-2 block text-xs font-semibold uppercase text-[#8B94A3]">
              {phone ? t("profile.security.currentPhone") : t("auth.email")}
            </p>
            <p className="mb-3 font-mono text-sm font-semibold text-[#2A2F3A]">{phone ? maskPhone(phone) : maskEmail(email)}</p>
            <div className="flex items-end gap-3">
              <div className="flex-1">
                <AuthField
                  id="ph-current-code"
                  label={t("auth.smsCode")}
                  value={currentCode}
                  onChange={(e) => setCurrentCode(e.target.value)}
                  placeholder={t("auth.smsCodePlaceholder")}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                />
              </div>
              <SendCodeButton
                onSend={() => phone ? sendSecuritySms("change-phone-current") : sendSecurityEmailCode("bind-phone-current")}
                onError={setError}
                disabled={!smsEnabled || (!phone && !email)}
              />
            </div>
          </div>

          {/* 第二步：新手机号 + 新号验证码 */}
          <AuthField
            id="ph-new"
            label={t("profile.security.newPhone")}
            type="tel"
            inputMode="numeric"
            value={newPhone}
            onChange={(e) => setNewPhone(e.target.value)}
            placeholder={t("profile.security.newPhonePlaceholder")}
            autoComplete="tel"
          />

          <div className="flex items-end gap-3">
            <div className="flex-1">
              <AuthField
                id="ph-new-code"
                label={t("profile.security.newPhoneCodeLabel")}
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
                placeholder={t("auth.smsCodePlaceholder")}
                inputMode="numeric"
                autoComplete="one-time-code"
              />
            </div>
            <SendCodeButton
              onSend={() => sendSecuritySms("change-phone-new", newPhone)}
              onError={setError}
              disabled={!newPhoneValid || !smsEnabled}
            />
          </div>

          {error ? (
            <p className="rounded-lg border border-[#C85A54]/20 bg-[#C85A54]/10 p-2.5 text-sm text-[#A33D38]">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={loading}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={loading || !smsEnabled || (!phone && !email)}>
              {loading ? t("common.loading") : t("common.confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
