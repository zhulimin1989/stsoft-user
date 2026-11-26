import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  FileText,
  PackageCheck,
  ReceiptText,
  ShieldCheck,
  Store,
  WalletCards,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

interface TokenPlanNavItem {
  labelKey: string;
  to: string;
  icon: LucideIcon;
}

interface TokenPlanNavGroup {
  labelKey: string;
  items: TokenPlanNavItem[];
}

const tokenPlanNavGroups: TokenPlanNavGroup[] = [
  {
    labelKey: "tokenPlan.groups.raytone",
    items: [
      {
        labelKey: "tokenPlan.nav.quota",
        to: "/subscription/raytone/quota",
        icon: WalletCards,
      },
      {
        labelKey: "tokenPlan.nav.benefits",
        to: "/subscription/raytone/benefits",
        icon: ShieldCheck,
      },
    ],
  },
  {
    labelKey: "tokenPlan.groups.vendor",
    items: [
      {
        labelKey: "tokenPlan.nav.market",
        to: "/subscription/vendor/market",
        icon: Store,
      },
      {
        labelKey: "tokenPlan.nav.purchased",
        to: "/subscription/vendor/purchased",
        icon: PackageCheck,
      },
    ],
  },
  {
    labelKey: "tokenPlan.groups.billing",
    items: [
      {
        labelKey: "tokenPlan.nav.billing",
        to: "/subscription/billing",
        icon: ReceiptText,
      },
      {
        labelKey: "tokenPlan.nav.invoices",
        to: "/subscription/invoices",
        icon: FileText,
      },
    ],
  },
];

function isActiveRoute(pathname: string, to: string) {
  return pathname === to || pathname.startsWith(`${to}/`);
}

export function TokenPlanSidebar() {
  const { pathname } = useLocation();
  const { t } = useTranslation();

  return (
    <aside className="api-sidebar api-console-sidebar">
      <nav className="api-filter-list api-console-nav-groups" aria-label={t("tokenPlan.navigationLabel")}>
        {tokenPlanNavGroups.map((group) => (
          <section key={group.labelKey} className="api-console-nav-group">
            <h2 className="api-console-nav-heading">{t(group.labelKey)}</h2>
            <div className="api-console-nav-items">
              {group.items.map((item) => {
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
                    <span className="api-check-label">{t(item.labelKey)}</span>
                  </Link>
                );
              })}
            </div>
          </section>
        ))}
      </nav>
    </aside>
  );
}
