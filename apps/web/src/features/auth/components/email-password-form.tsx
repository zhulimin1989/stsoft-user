// 共用的邮箱 + 密码登录表单(国内 logto 邮箱登录 / 国际 auth0 本地登录都用它,
// 只是 onSubmit / onForgot 接不同 handler)。纯展示,无业务逻辑。
// 账号字段文案按区域区分:国内(logto)邮箱登录支持「手机号或邮箱」;
// 国际(auth0)无手机号,传 emailOnly 改为纯「邮箱」文案。
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { AuthField, AuthPasswordField } from "../pages/auth-layout";

interface EmailPasswordFormProps {
  email: string;
  password: string;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  /** 忘记密码;不传则不展示该链接。 */
  onForgot?: () => void;
  loading: boolean;
  resetting?: boolean;
  /** 提交按钮额外禁用条件。 */
  disabled?: boolean;
  passwordVisible: boolean;
  onToggleVisible: () => void;
  /** 账号字段仅邮箱(国际版 auth0,无手机号):用「邮箱」文案与 email 输入类型。 */
  emailOnly?: boolean;
  /** 账号字段仅手机号(国内版 logto 已去邮箱):用「手机号」文案与 tel 输入类型。优先于 emailOnly。 */
  phoneOnly?: boolean;
  /** 紧贴登录按钮上方的额外渲染槽(如协议复选框)。 */
  beforeSubmit?: ReactNode;
}

export function EmailPasswordForm({
  email,
  password,
  onEmailChange,
  onPasswordChange,
  onSubmit,
  onForgot,
  loading,
  resetting,
  disabled,
  passwordVisible,
  onToggleVisible,
  emailOnly,
  phoneOnly,
  beforeSubmit,
}: EmailPasswordFormProps) {
  const { t } = useTranslation();
  return (
    <>
      <form onSubmit={onSubmit} className="mt-6 space-y-6">
        <AuthField
          id="account"
          label={phoneOnly ? t("auth.phone") : emailOnly ? t("auth.email") : t("auth.loginAccount")}
          type={phoneOnly ? "tel" : emailOnly ? "email" : "text"}
          inputMode={phoneOnly ? "numeric" : undefined}
          value={email}
          onChange={(e) => onEmailChange(e.target.value)}
          placeholder={
            phoneOnly
              ? t("auth.phonePlaceholder")
              : emailOnly
                ? t("auth.emailPlaceholder")
                : t("auth.loginAccountPlaceholder")
          }
          autoComplete={phoneOnly ? "tel" : emailOnly ? "email" : "username"}
        />

        <AuthPasswordField
          id="password"
          label={t("auth.password")}
          value={password}
          onChange={(e) => onPasswordChange(e.target.value)}
          placeholder={t("auth.passwordPlaceholder")}
          autoComplete="current-password"
          visible={passwordVisible}
          onToggleVisible={onToggleVisible}
        />

        {beforeSubmit}

        <Button
          type="submit"
          className="h-12 w-full rounded-xl bg-[#0E2A47] text-[15px] font-semibold text-white shadow-[0_12px_24px_-14px_rgba(14,42,71,0.55)] hover:bg-[#19295B]"
          size="lg"
          disabled={loading || disabled}
        >
          {loading ? t("auth.signingIn") : t("auth.login")}
        </Button>
      </form>

      {onForgot ? (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            onClick={onForgot}
            className="rounded-md px-3 py-2 text-sm font-medium text-[#7A5520] transition-colors hover:bg-[#E8B464]/12 hover:text-[#0E2A47]"
            disabled={resetting}
          >
            {resetting ? t("auth.sendingReset") : t("auth.forgotPassword")}
          </button>
        </div>
      ) : null}
    </>
  );
}
