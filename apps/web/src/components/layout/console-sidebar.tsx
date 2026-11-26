import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Activity,
  Building2,
  CreditCard,
  FileText,
  Gift,
  KeyRound,
  ReceiptText,
  ShieldCheck,
  UserRound,
  Users,
  Wallet,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { TeamSwitcher } from "@/features/tenant/components/team-switcher";
import { useTenantContext } from "@/features/tenant/tenant-context";
import { isMainAccountWorkspace } from "@/features/tenant/tenant-utils";
import { getAuthConfig, isDomesticDeployment } from "@/features/auth/auth-config";

export interface ConsoleNavItem {
  label: string;
  labelKey: string;
  description: string;
  descriptionKey: string;
  domesticLabelKey?: string;
  domesticDescriptionKey?: string;
  to: string;
  icon: LucideIcon;
  mainAccountOnly?: boolean;
  rechargeRoleOnly?: boolean;
  /** 仅国内版（logto，需实名）显示；国际版（auth0）隐藏。 */
  domesticOnly?: boolean;
}

export interface ConsoleNavGroup {
  labelKey: string;
  items: ConsoleNavItem[];
}

export const consoleNavGroups: ConsoleNavGroup[] = [
  {
    labelKey: "console.groups.account",
    items: [
      {
        label: "Profile",
        labelKey: "console.nav.accountInfo",
        description: "View account and UID.",
        descriptionKey: "console.navDescriptions.accountInfo",
        to: "/account",
        icon: UserRound,
      },
      {
        label: "Verification",
        labelKey: "console.nav.verification",
        description: "Complete identity verification.",
        descriptionKey: "console.navDescriptions.verification",
        to: "/verification",
        icon: ShieldCheck,
        domesticOnly: true,
      },
      {
        label: "Workspace",
        labelKey: "console.nav.workspace",
        description: "Create, switch, and remove workspaces.",
        descriptionKey: "console.navDescriptions.workspace",
        to: "/workspace",
        icon: Building2,
        mainAccountOnly: true,
      },
      {
        label: "Members",
        labelKey: "console.nav.members",
        description: "Invite and manage workspace members.",
        descriptionKey: "console.navDescriptions.members",
        to: "/members",
        icon: Users,
      },
      {
        label: "Referral program",
        labelKey: "console.nav.referral",
        description: "Get your referral link and invite others.",
        descriptionKey: "console.navDescriptions.referral",
        to: "/referral",
        icon: Gift,
      },
    ],
  },
  {
    labelKey: "console.groups.api",
    items: [
      {
        label: "Usage",
        labelKey: "console.nav.usage",
        description: "Inspect requests, token volume, cost, and latency.",
        descriptionKey: "console.navDescriptions.usage",
        to: "/activity",
        icon: Activity,
      },
      {
        label: "API Keys",
        labelKey: "console.nav.apiKeys",
        description: "Create, rotate, and disable gateway credentials.",
        descriptionKey: "console.navDescriptions.apiKeys",
        to: "/api-keys",
        icon: KeyRound,
      },
      {
        label: "Credits",
        labelKey: "console.nav.credits",
        description: "Buy API usage credits and review credit packs.",
        descriptionKey: "console.navDescriptions.credits",
        domesticLabelKey: "console.nav.recharge",
        domesticDescriptionKey: "console.navDescriptions.recharge",
        to: "/credits",
        icon: Wallet,
        mainAccountOnly: true,
      },
      {
        label: "Credits detail",
        labelKey: "console.nav.creditDetails",
        description: "Review orders, invoices, and payment status.",
        descriptionKey: "console.navDescriptions.creditDetails",
        domesticLabelKey: "console.nav.rechargeDetails",
        domesticDescriptionKey: "console.navDescriptions.rechargeDetails",
        to: "/credits-detail",
        icon: ReceiptText,
        mainAccountOnly: true,
        rechargeRoleOnly: true,
      },
      {
        label: "Billing",
        labelKey: "console.nav.billing",
        description: "Review API consumption and charge records.",
        descriptionKey: "console.navDescriptions.billing",
        to: "/billing",
        icon: CreditCard,
      },
      {
        label: "Invoices",
        labelKey: "console.nav.invoiceIssuance",
        description: "Apply for VAT invoices and manage invoice details.",
        descriptionKey: "console.navDescriptions.invoiceIssuance",
        to: "/invoices",
        icon: FileText,
        mainAccountOnly: true,
        rechargeRoleOnly: true,
        domesticOnly: true,
      },
    ],
  },
];

export const consoleNavItems = consoleNavGroups.flatMap((group) => group.items);
export const consoleActions = consoleNavItems;

export function getConsoleNavLabelKey(item: ConsoleNavItem) {
  return isDomesticDeployment() && item.domesticLabelKey ? item.domesticLabelKey : item.labelKey;
}

export function getConsoleNavDescriptionKey(item: ConsoleNavItem) {
  return isDomesticDeployment() && item.domesticDescriptionKey
    ? item.domesticDescriptionKey
    : item.descriptionKey;
}

function isActiveRoute(pathname: string, to: string) {
  return pathname === to || pathname.startsWith(`${to}/`);
}

export function ConsoleSidebar() {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const { currentTenant, tenants } = useTenantContext();
  const canRecharge = currentTenant?.role === "owner";
  const isMainWorkspace = isMainAccountWorkspace(currentTenant, tenants);
  const visibleNavGroups = consoleNavGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (item.mainAccountOnly && !isMainWorkspace) return false;
        if (item.rechargeRoleOnly && !canRecharge) return false;
        if (item.domesticOnly && !getAuthConfig().showLogto) return false;
        return true;
      }),
    }))
    .filter((group) => group.items.length > 0);

  function renderItem(item: ConsoleNavItem) {
    const active = isActiveRoute(pathname, item.to);
    return (
      <Link
        key={item.to}
        to={item.to}
        className={`api-check api-console-link ${active ? "is-on" : ""}`}
      >
        <span className="api-check-icon">
          <item.icon size={14} strokeWidth={1.8} />
        </span>
        <span className="api-check-label">{t(getConsoleNavLabelKey(item))}</span>
      </Link>
    );
  }

  return (
    <aside className="api-sidebar api-console-sidebar">
      <TeamSwitcher />
      <nav className="api-filter-list api-console-nav-groups" aria-label={t("console.navigationLabel")}>
        {visibleNavGroups.map((group) => (
          <section key={group.labelKey} className="api-console-nav-group">
            <h2 className="api-console-nav-heading">{t(group.labelKey)}</h2>
            <div className="api-console-nav-items">{group.items.map(renderItem)}</div>
          </section>
        ))}
      </nav>
    </aside>
  );
}
