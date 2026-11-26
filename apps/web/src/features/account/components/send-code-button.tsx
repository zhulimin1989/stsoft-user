// 账号安全弹窗共用的「获取验证码」按钮：自管 60s 倒计时 + 发送中状态；
// onSend 抛错时通过 onError 上抛文案。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

export function SendCodeButton({
  onSend,
  onError,
  disabled,
}: {
  /** 实际发码动作，成功才启动倒计时；抛错则 onError。 */
  onSend: () => Promise<void>;
  onError: (msg: string) => void;
  /** 外部禁用条件（如手机号非法）。 */
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [seconds, setSeconds] = useState(0);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (seconds <= 0) return;
    const id = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [seconds]);

  async function handleClick() {
    if (sending || seconds > 0) return;
    onError("");
    setSending(true);
    try {
      await onSend();
      setSeconds(60);
    } catch (err) {
      onError(err instanceof Error ? err.message : t("auth.smsCodeSendFailed"));
    } finally {
      setSending(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled || sending || seconds > 0}
      className="h-11 shrink-0 whitespace-nowrap rounded-lg border border-[#0E2A47]/12 px-4 text-sm font-medium text-[#0E2A47] transition-colors hover:bg-[#FAFAF7] disabled:cursor-not-allowed disabled:opacity-45"
    >
      {seconds > 0
        ? t("auth.smsCodeResend", { seconds })
        : sending
          ? t("auth.smsCodeSending")
          : t("auth.sendSmsCode")}
    </button>
  );
}
