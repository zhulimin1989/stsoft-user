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
      className="auth-shell relative flex min-h-screen flex-col overflow-hidden bg-[#FAF7F2] text-[#0E2A47]"
      style={{ "--brand-color": brandColor } as CSSProperties}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 h-44 bg-[linear-gradient(180deg,rgba(232,180,100,0.12),rgba(232,180,100,0))]" />

      <header className="relative z-10 flex h-20 items-center px-6 sm:px-8">
        <a href={platformHomeUrl()} aria-label={brandName} className="inline-flex items-center">
          <img src={platformLogoUrl()} alt={brandName} className="h-7 w-auto" />
        </a>
      </header>

      <main className="relative z-10 flex flex-1 items-center justify-center px-5 pb-12 pt-4">
        <section className="w-full max-w-[430px] rounded-2xl border border-[#0E2A47]/10 bg-white shadow-[0_24px_70px_-40px_rgba(14,42,71,0.35)]">
          <nav className={`grid ${isDomestic ? "grid-cols-1" : "grid-cols-2"} border-b border-[#0E2A47]/10 px-8 pt-7`}>
            <AuthTab to="/login" active={mode === "login"} accentColor={brandColor}>
              {isDomestic ? t("auth.loginOrRegister") : t("auth.login")}
            </AuthTab>
            {!isDomestic && (
              <AuthTab to="/register" active={mode === "register"} accentColor={brandColor}>
                {t("auth.register")}
              </AuthTab>
            )}
          </nav>

          <div className="px-8 pb-8 pt-7 sm:px-9">
            <h1 className="text-[28px] font-semibold leading-tight text-[#19295B]">
              {title}
            </h1>
            <p className="mt-2 text-sm leading-6 text-[#0E2A47]/60">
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
      {active ? (
        <span
          className="absolute bottom-[-1px] left-0 right-0 h-0.5 rounded-full"
          style={{ backgroundColor: accentColor }}
        />
      ) : null}
    </Link>
  );
}

interface AuthFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
}

export function AuthField({ label, id, className = "", ...props }: AuthFieldProps) {
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-xs font-semibold uppercase text-[#8B94A3]">
        {label}
      </label>
      <input
        id={id}
        className={`block h-12 w-full rounded-none border-0 border-b border-[#C9CDD3] bg-transparent px-0 text-[15px] text-[#0E2A47] outline-none transition-colors placeholder:text-[#8B94A3]/60 focus:border-[#E8B464] ${className}`}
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
        className="absolute bottom-3 right-0 flex h-7 w-7 items-center justify-center rounded-md text-[#8B94A3] transition-colors hover:bg-[#F1ECE2] hover:text-[#0E2A47]"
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
      className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-[#0E2A47]/12 bg-white text-sm font-medium text-[#0E2A47] transition-all hover:border-[#0E2A47]/22 hover:bg-[#FAFAF7] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-[#0E2A47]/12 disabled:hover:bg-white"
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
  //   国内版（logto）走应用内法务页（/docs，渲染国内版）；国际版（auth0）走 raytone.ai 外链。
  const isDomestic = isDomesticDeployment();
  const termsHref = isDomestic
    ? withAppBasePath("/docs/terms-of-service")
    : "https://raytone.ai/statement/termsofservice";
  const privacyHref = isDomestic
    ? withAppBasePath("/docs/privacy-policy")
    : "https://raytone.ai/statement/privacypolicy";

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
        className="mt-[3px] h-4 w-4 shrink-0 rounded border-[#C9CDD3] text-[#0E2A47] accent-[#0E2A47]"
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
