import { Link } from "react-router-dom";
import type { ButtonHTMLAttributes, CSSProperties, InputHTMLAttributes, ReactNode } from "react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { withAppBasePath } from "@/lib/api-base";
import {
  getAuthConfig,
  isDomesticDeployment,
  platformBrandName,
  platformHomeUrl,
  platformLogoUrl,
  platformThemeColor,
} from "@/features/auth/auth-config";

type AuthMode = "login" | "register";

// Tab underline follows the kite's cyan, matching the mist-cyan canvas.
const AUTH_TAB_ACCENT = "#2EC6D6";

interface AuthLayoutProps {
  mode: AuthMode;
  title: string;
  description: string;
  error?: string;
  notice?: string;
  children: ReactNode;
}

export function AuthLayout({
  mode,
  title,
  description,
  error,
  notice,
  children,
}: AuthLayoutProps) {
  const { t } = useTranslation();
  // 国内版（logto）注册不再支持邮箱注册（手机号走登录页验证码自动建号），隐掉「注册」tab，只留「登录」。
  const isDomestic = isDomesticDeployment();
  const brandColor = platformThemeColor();
  const brandName = platformBrandName();
  return (
    <div
      className="auth-shell auth-canvas relative flex h-[100dvh] flex-col overflow-hidden text-[#0E2A47]"
      style={{ "--brand-color": brandColor } as CSSProperties}
    >
      <svg className="auth-kite-field" viewBox="-92 -92 184 184" aria-hidden="true">
        <defs>
          <path id="auth-kite-sail" d="M0 0C10-40 58-58 80-8C50-18 16-5 0 0Z" />
          <path id="auth-kite-fold" d="M0 0C8-44 28-40 38-8C22-14 8-4 0 0Z" />
        </defs>
        <g transform="rotate(45) translate(7 0)">
          <use href="#auth-kite-sail" fill="#2EC6D6" />
          <use href="#auth-kite-fold" fill="#1B365D" fillOpacity="0.16" />
        </g>
        <g transform="rotate(135) translate(7 0)">
          <use href="#auth-kite-sail" fill="#E89B3C" />
          <use href="#auth-kite-fold" fill="#1B365D" fillOpacity="0.16" />
        </g>
        <g transform="rotate(225) translate(7 0)">
          <use href="#auth-kite-sail" fill="#2A9B8F" />
          <use href="#auth-kite-fold" fill="#1B365D" fillOpacity="0.16" />
        </g>
        <g transform="rotate(315) translate(7 0)">
          <use href="#auth-kite-sail" fill="#1B365D" />
          <use href="#auth-kite-fold" fill="#F4F7F2" fillOpacity="0.18" />
        </g>
      </svg>

      <header className="relative z-10 flex h-20 items-center px-6 sm:px-8">
        <a href={platformHomeUrl()} aria-label={brandName} className="inline-flex items-center">
          <img src={platformLogoUrl()} alt={brandName} className="h-10 w-auto" />
        </a>
      </header>

      <main className="auth-scroll relative z-10 flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-5 pb-6 pt-1">
        <section className="auth-panel my-auto w-full max-w-[400px] rounded-[22px]">
          <nav className={`grid ${isDomestic ? "grid-cols-1" : "grid-cols-2"} border-b border-[#1B365D]/8 px-8 pt-7`}>
            <AuthTab to="/login" active={mode === "login"} accentColor={AUTH_TAB_ACCENT}>
              {isDomestic ? t("auth.loginOrRegister") : t("auth.login")}
            </AuthTab>
            {!isDomestic && (
              <AuthTab to="/register" active={mode === "register"} accentColor={AUTH_TAB_ACCENT}>
                {t("auth.register")}
              </AuthTab>
            )}
          </nav>

          <div className="px-8 pb-8 pt-7 sm:px-9">
            <h1 className="text-[26px] font-semibold leading-tight text-[#1B365D]">
              {title}
            </h1>
            <p className="mt-2 text-sm leading-6 text-[#0E2A47]/52">
              {description}
            </p>

            {error ? (
              <div className="mt-5 rounded-lg border border-[#C85A54]/20 bg-[#C85A54]/10 p-3 text-sm text-[#A33D38]">
                {error}
              </div>
            ) : null}

            {notice ? (
              <div className="mt-5 rounded-lg border border-[#E8B464]/35 bg-[#E8B464]/10 p-3 text-sm text-[#7A5520]">
                {notice}
              </div>
            ) : null}

            {children}
          </div>
        </section>
      </main>
    </div>
  );
}

function AuthTab({
  to,
  active,
  accentColor,
  children,
}: {
  to: string;
  active: boolean;
  accentColor: string;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      className={`relative flex h-12 items-start justify-center text-[17px] font-semibold transition-colors ${
        active ? "text-[#0E2A47]" : "text-[#8B94A3] hover:text-[#0E2A47]"
      }`}
      aria-current={active ? "page" : undefined}
    >
      {children}
      {active ? <span className="auth-tab-mark" style={{ backgroundColor: accentColor }} /> : null}
    </Link>
  );
}

interface AuthFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
}

export function AuthField({ label, id, className = "", ...props }: AuthFieldProps) {
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-[13px] font-medium text-[#0E2A47]/48">
        {label}
      </label>
      <input
        id={id}
        className={`block h-12 w-full rounded-none border-0 border-b border-[#1B365D]/18 bg-transparent px-0 text-[15px] text-[#0E2A47] outline-none transition-colors placeholder:text-[#8B94A3]/60 focus:border-[#2EC6D6] ${className}`}
        {...props}
      />
    </div>
  );
}

interface AuthPasswordFieldProps extends Omit<AuthFieldProps, "type"> {
  visible: boolean;
  onToggleVisible: () => void;
}

export function AuthPasswordField({
  visible,
  onToggleVisible,
  ...props
}: AuthPasswordFieldProps) {
  const { t } = useTranslation();
  return (
    <div className="relative">
      <AuthField
        {...props}
        type={visible ? "text" : "password"}
        className="pr-10"
      />
      <button
        type="button"
        onClick={onToggleVisible}
        className="absolute bottom-3 right-0 flex h-7 w-7 items-center justify-center rounded-md text-[#8B94A3] transition-colors hover:bg-[#2EC6D6]/10 hover:text-[#0E2A47]"
        aria-label={visible ? t("auth.hidePassword") : t("auth.showPassword")}
      >
        {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

export function AuthSecondaryButton({
  children,
  onClick,
  icon,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  icon: ReactNode;
} & Pick<ButtonHTMLAttributes<HTMLButtonElement>, "disabled">) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-[#1B365D]/12 bg-white/70 text-sm font-medium text-[#0E2A47] transition-all hover:border-[#2EC6D6]/45 hover:bg-white disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-[#1B365D]/12 disabled:hover:bg-white/70"
    >
      {icon}
      {children}
    </button>
  );
}

export function AuthAgreement({
  checked,
  onCheckedChange,
  attention = false,
  className,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  attention?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const agreementId = useId();

  // 服务条款/隐私政策严格按登录身份源区分：
  //   国内版（logto）走应用内法务页（/docs，渲染国内版）；国际版（auth0）走 stsoft.ai 外链。
  const isDomestic = isDomesticDeployment();
  const termsHref = isDomestic
    ? withAppBasePath("/docs/terms-of-service")
    : "https://stsoft.ai/statement/termsofservice";
  const privacyHref = isDomestic
    ? withAppBasePath("/docs/privacy-policy")
    : "https://stsoft.ai/statement/privacypolicy";

  return (
    <div
      className={cn(
        "mt-7 flex items-start gap-2.5 rounded-lg px-1 text-xs leading-5 transition-colors duration-200",
        attention && !checked ? "text-[#7A5520]" : "text-[#0E2A47]/55",
        className,
      )}
    >
      <input
        id={agreementId}
        type="checkbox"
        checked={checked}
        onChange={(event) => onCheckedChange(event.target.checked)}
        aria-label={t("auth.agreementAriaLabel")}
        className="mt-[3px] h-4 w-4 shrink-0 rounded border-[#C9CDD3] text-[#0E2A47] accent-[#2EC6D6]"
      />
      <p>
        <label htmlFor={agreementId} className="cursor-pointer">
          {t("auth.agreementPrefix")}
        </label>{" "}
        <a
          href={termsHref}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-[#0E2A47] underline underline-offset-2 hover:text-[#19295B]"
        >
          {t("auth.termsOfService")}
        </a>{" "}
        {t("auth.agreementAnd")}{" "}
        <a
          href={privacyHref}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-[#0E2A47] underline underline-offset-2 hover:text-[#19295B]"
        >
          {t("auth.privacyPolicy")}
        </a>
        {t("auth.agreementSuffix")}
      </p>
    </div>
  );
}
