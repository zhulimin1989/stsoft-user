import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PageShellProps {
  children: ReactNode;
  className?: string;
  width?: "default" | "wide" | "full";
}

export function PageShell({ children, className, width = "wide" }: PageShellProps) {
  return (
    <div
      className={cn(
        "min-h-full w-full px-5 py-5 sm:px-7 sm:py-7 lg:px-8 lg:py-8",
        width === "default" && "max-w-5xl",
        width === "wide" && "max-w-none",
        width === "full" && "max-w-none",
        className,
      )}
    >
      {children}
    </div>
  );
}

interface PageHeaderProps {
  title: string;
  description?: string;
  eyebrow?: string;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({
  title,
  description,
  eyebrow,
  actions,
  className,
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        "mb-5 flex flex-col gap-3 md:flex-row md:items-start md:justify-between",
        className,
      )}
    >
      <div className="min-w-0">
        {eyebrow ? (
          <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-[#8B94A3]">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="text-lg font-semibold leading-tight text-[#0E2A47]">
          {title}
        </h1>
        {description ? (
          <p className="mt-1 max-w-2xl text-xs leading-5 text-[#6B7280]">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}

interface ConsolePageProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  headerClassName?: string;
  listClassName?: string;
  innerClassName?: string;
}

export function ConsolePage({
  title,
  description,
  actions,
  children,
  headerClassName,
  listClassName,
  innerClassName,
}: ConsolePageProps) {
  return (
    <>
      <div className={cn("api-main-header", headerClassName)}>
        <header className="api-main-head">
          <div className="api-main-title-wrap">
            <div className="api-main-title-column">
              <h1 className="api-main-title">{title}</h1>
              {description ? (
                <p className="api-main-description">{description}</p>
              ) : null}
            </div>
          </div>
          {actions ? <div className="api-main-actions">{actions}</div> : null}
        </header>
      </div>

      <section className={cn("api-list", listClassName)}>
        <div className={cn("api-list-inner", innerClassName)}>{children}</div>
      </section>
    </>
  );
}

interface SectionPanelProps {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function SectionPanel({
  title,
  description,
  actions,
  children,
  className,
}: SectionPanelProps) {
  return (
    <section
      className={cn(
        "rounded-lg border border-[#E7E1D7] bg-white/55 p-4 shadow-[0_8px_18px_rgba(14,42,71,0.035)]",
        className,
      )}
    >
      {(title || description || actions) && (
        <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0">
            {title ? (
              <h2 className="text-sm font-semibold leading-5 text-[#2A2F3A]">{title}</h2>
            ) : null}
            {description ? (
              <p className="mt-1 text-xs leading-5 text-[#6B7280]">{description}</p>
            ) : null}
          </div>
          {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
        </div>
      )}
      {children}
    </section>
  );
}

interface MetricTileProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  tone?: "default" | "accent" | "warning";
  className?: string;
}

export function MetricTile({
  label,
  value,
  hint,
  icon,
  tone = "default",
  className,
}: MetricTileProps) {
  return (
    <div
      className={cn(
        "min-h-[116px] rounded-lg border bg-[linear-gradient(180deg,rgba(255,255,255,0.86),rgba(255,255,255,0.56))] p-3.5 shadow-[0_8px_18px_rgba(14,42,71,0.04)]",
        tone === "default" && "border-[#E7E1D7]",
        tone === "accent" && "border-[#E8B464]/55 bg-[#E8B464]/10",
        tone === "warning" && "border-chart-5/35 bg-chart-5/10",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-semibold leading-5 text-[#2A2F3A]">{label}</p>
        {icon ? (
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#EEF0F3] text-[#0E2A47]">
            {icon}
          </div>
        ) : null}
      </div>
      <div className="mt-3 text-[28px] font-semibold leading-none text-[#0A0F1A]">{value}</div>
      {hint ? <p className="mt-1.5 text-xs leading-5 text-[#6B7280]">{hint}</p> : null}
    </div>
  );
}
