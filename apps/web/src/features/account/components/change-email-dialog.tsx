// 邮箱绑定 / 换绑 / 解绑弹窗（国内版 logto）：
// - bind（首次绑定，email 为空）：邮箱输入框 + 验证码
// - change（换绑，email 已有值）：当前邮箱验证码（授权）+ 新邮箱 + 新邮箱验证码
// - unbind（解绑，email 已有值）：当前邮箱验证码 step-up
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
import { maskEmail } from "@/lib/utils";
import { sendSecurityEmailCode, bindEmail, changeEmail, unbindEmail } from "@/lib/auth";
import { SendCodeButton } from "./send-code-button";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type EmailDialogMode = "bind" | "change" | "unbind";

export function ChangeEmailDialog({
  open,
  onOpenChange,
  email,
  mode,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 当前已绑定邮箱（"" 表示未绑定，仅 change/unbind 模式用于脱敏展示）。 */
  email: string;
  /** 必传，调用方显式决定弹窗模式，不与 email 值耦合。 */
  mode: EmailDialogMode;
  onSuccess: (msg: string) => void;
}) {
  const { t } = useTranslation();
  const { refresh } = useAuth();

  const [currentCode, setCurrentCode] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newCode, setNewCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const newEmailValid = EMAIL_RE.test(newEmail);

  function reset() {
    setCurrentCode("");
    setNewEmail("");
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

    if (mode === "unbind") {
      if (!currentCode) {
        setError(t("auth.smsCodePlaceholder"));
        return;
      }
      setLoading(true);
      try {
        await unbindEmail(currentCode);
        await refresh();
        onSuccess(t("profile.security.emailUnbound"));
        close();
      } catch (err) {
        setError(err instanceof Error ? err.message : t("auth.loginFailed"));
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === "change") {
      if (!currentCode || !newCode) {
        setError(t("auth.smsCodePlaceholder"));
        return;
      }
      if (!newEmailValid) {
        setError(t("auth.emailInvalid"));
        return;
      }
      setLoading(true);
      try {
        await changeEmail(currentCode, newEmail, newCode);
        await refresh();
        onSuccess(t("profile.security.emailChanged"));
        close();
      } catch (err) {
        setError(err instanceof Error ? err.message : t("auth.loginFailed"));
      } finally {
        setLoading(false);
      }
      return;
    }

    // mode === "bind"
    if (!newEmailValid) {
      setError(t("auth.emailInvalid"));
      return;
    }
    if (!newCode) {
      setError(t("auth.smsCodePlaceholder"));
      return;
    }
    setLoading(true);
    try {
      await bindEmail(newEmail, newCode);
      await refresh();
      onSuccess(t("profile.security.emailBound"));
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.loginFailed"));
    } finally {
      setLoading(false);
    }
  }

  const titleKey =
    mode === "unbind"
      ? "profile.security.unbindEmailTitle"
      : mode === "change"
        ? "profile.security.changeEmailTitle"
        : "profile.security.bindEmailTitle";

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t(titleKey)}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5">
          {/* change / unbind：第一步验证当前邮箱（授权） */}
          {(mode === "change" || mode === "unbind") && (
            <div>
              <p className="mb-2 block text-xs font-semibold uppercase text-[#8B94A3]">
                {t("profile.security.currentEmail")}
              </p>
              <p className="mb-3 font-mono text-sm font-semibold text-[#2A2F3A]">{maskEmail(email)}</p>
              <div className="flex items-end gap-3">
                <div className="flex-1">
                  <AuthField
                    id="em-current-code"
                    label={t("profile.security.currentEmailCodeLabel")}
                    value={currentCode}
                    onChange={(e) => setCurrentCode(e.target.value)}
                    placeholder={t("auth.smsCodePlaceholder")}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                  />
                </div>
                <SendCodeButton
                  onSend={() =>
                    sendSecurityEmailCode(
                      mode === "unbind" ? "unbind-email" : "change-email-current",
                    )
                  }
                  onError={setError}
                />
              </div>
            </div>
          )}

          {/* bind / change：新邮箱 */}
          {(mode === "bind" || mode === "change") && (
            <>
              <AuthField
                id="em-new"
                label={mode === "change" ? t("profile.security.newEmail") : t("profile.fields.email")}
                type="email"
                inputMode="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder={
                  mode === "change"
                    ? t("profile.security.newEmailPlaceholder")
                    : t("auth.emailPlaceholder")
                }
                autoComplete="email"
              />

              <div className="flex items-end gap-3">
                <div className="flex-1">
                  <AuthField
                    id="em-new-code"
                    label={
                      mode === "change"
                        ? t("profile.security.newEmailCodeLabel")
                        : t("profile.security.bindEmailCodeLabel")
                    }
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value)}
                    placeholder={t("auth.smsCodePlaceholder")}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                  />
                </div>
                <SendCodeButton
                  onSend={() =>
                    sendSecurityEmailCode(
                      mode === "change" ? "change-email-new" : "bind-email",
                      newEmail,
                    )
                  }
                  onError={setError}
                  disabled={!newEmailValid}
                />
              </div>
            </>
          )}

          {/* unbind 模式下高危不可逆警告 */}
          {mode === "unbind" && (
            <p className="rounded-lg border border-[#C85A54]/20 bg-[#C85A54]/10 p-2.5 text-sm text-[#A33D38]">
              {t("profile.security.unbindEmailWarning")}
            </p>
          )}

          {error ? (
            <p className="rounded-lg border border-[#C85A54]/20 bg-[#C85A54]/10 p-2.5 text-sm text-[#A33D38]">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={loading}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant={mode === "unbind" ? "destructive" : "default"}
              disabled={loading}
            >
              {loading ? t("common.loading") : t("common.confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
