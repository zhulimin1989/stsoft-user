import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Suspense, useEffect, useRef, useState } from "react";
import { Building2, Check, ChevronDown, Globe, Loader2, LogOut, UserRound } from "lucide-react";
import { AnnouncementProvider } from "@/features/announcements/announcement-context";
import { AnnouncementBell } from "@/features/announcements/announcement-bell";
import { AnnouncementBanner } from "@/features/announcements/announcement-banner";
import { AnnouncementDetailDialog } from "@/features/announcements/announcement-detail-dialog";
import { useTranslation } from "react-i18next";
import type { Tenant } from "@ruidong/shared";
import { ConsoleSidebar } from "@/components/layout/console-sidebar";
import { TokenPlanSidebar } from "@/components/layout/token-plan-sidebar";
import { RealnameBanner } from "@/components/layout/realname-banner";
import { RaytoneNavigation } from "@/components/raytone/raytone-navigation";
import { RaytoneFooter } from "@/components/raytone/raytone-footer";
import { useAuth } from "@/hooks/use-auth";
import { TenantProvider, useTenantContext } from "@/features/tenant/tenant-context";
import { pickEnterpriseRootTenant } from "@/features/tenant/tenant-utils";
import { TokenPlanProvider } from "@/features/subscription/token-plan-context";
import {
  accountSwitchReplacePath,
  isTokenPlanPath,
  shouldShowTokenPlanNavigation,
} from "@/components/layout/platform-account-navigation";

const navTabs = [
  { labelKey: "nav.models", to: "/models" },
  { labelKey: "nav.docs", to: "/docs" },
  { labelKey: "nav.console", to: "/activity" },
  { labelKey: "nav.tokenPlan", to: "/subscription/raytone/quota" },
];

export function PlatformLayout() {
  return (
    <TenantProvider>
      <AnnouncementProvider>
        <PlatformLayoutShell />
      </AnnouncementProvider>
    </TenantProvider>
  );
}

function PlatformLayoutShell() {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const { user, logout, updateProfile } = useAuth();
  const { t, i18n } = useTranslation();
  const tenantContext = useTenantContext();
  const [accountOpen, setAccountOpen] = useState(false);
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(null);
  const [accountSwitchError, setAccountSwitchError] = useState<string | null>(null);
  const accountRef = useRef<HTMLDivElement>(null);
  const lang = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en" : "zh";
  const isTokenPlanPage = isTokenPlanPath(pathname);
  const isStandalonePage =
    pathname.startsWith("/models") ||
    pathname.startsWith("/docs");
  const isConsoleRoute = !isStandalonePage && !isTokenPlanPage;
  const isShellRoute = isConsoleRoute || isTokenPlanPage;
  const accountName = user?.nickname?.trim() || user?.email || user?.phone || t("account.userFallback");
  const accountSubjects = accountSwitchSubjects(tenantContext.tenants, accountName);
  const activeSubject =
    accountSubjects.find((subject) =>
      subjectOwnsCurrentWorkspace(subject, tenantContext.currentTenant),
    )
    ?? (tenantContext.currentTenant?.type === "enterprise"
      ? accountSubjects.find((subject) => subject.type === "enterprise")
      : accountSubjects.find((subject) => subject.type === "personal"))
    ?? null;
  const navAccountName = activeSubject?.label ?? accountName;
  const loginPath = `/login?redirect=${encodeURIComponent(`${pathname}${search}${hash}`)}`;
  const visibleNavTabs = shouldShowTokenPlanNavigation(tenantContext.currentTenant?.type)
    ? navTabs
    : navTabs.filter((tab) => !isTokenPlanPath(tab.to));

  useEffect(() => {
    if (!accountOpen) return;

    function handlePointerDown(event: PointerEvent) {
      if (!accountRef.current?.contains(event.target as Node)) {
        setAccountOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setAccountOpen(false);
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [accountOpen]);

  async function handleLogout() {
    setAccountOpen(false);
    await logout();
    navigate("/login");
  }

  async function handleLanguageToggle() {
    const next = lang === "en" ? "zh" : "en";
    await updateProfile({ preferredLanguage: next });
    setAccountOpen(false);
  }

  function handleAccountMenuToggle() {
    const nextOpen = !accountOpen;
    setAccountOpen(nextOpen);
    if (nextOpen) {
      void tenantContext.refreshTenants();
    }
  }

  async function handleAccountSwitch(subject: AccountSwitchSubject) {
    if (switchingAccountId || subjectOwnsCurrentWorkspace(subject, tenantContext.currentTenant)) {
      return;
    }
    setAccountSwitchError(null);
    setSwitchingAccountId(subject.tenant.id);
    try {
      await tenantContext.switchTenant(subject.tenant.id, {
        replacePath: accountSwitchReplacePath(pathname, subject.tenant.type),
      });
    } catch (err) {
      setSwitchingAccountId(null);
      setAccountSwitchError(err instanceof Error ? err.message : t("account.switchFailed"));
    }
  }

  return (
    <div className={`api-platform-root ${isShellRoute ? "is-console" : "is-standalone"}`}>
      <RaytoneNavigation
        alwaysSolid
        fullWidth
        logoBadge={t("platform.logoBadge")}
        rightContent={
          <div className="api-nav-right">
            <nav className="api-nav-tabs" role="tablist">
              {visibleNavTabs.map((tab) => {
                const active =
                  tab.to === "/activity"
                    ? isConsoleRoute
                    : tab.to.startsWith("/subscription")
                      ? isTokenPlanPage
                      : pathname.startsWith(tab.to);
                return (
                  <Link
                    key={tab.to}
                    to={tab.to}
                    role="tab"
                    aria-selected={active}
                    className={`api-nav-tab ${active ? "is-active" : ""}`}
                  >
                    {t(tab.labelKey)}
                  </Link>
                );
              })}
            </nav>

            <div className="api-nav-tools">
            {user ? <AnnouncementBell /> : null}
            {user ? (
              <div className="api-account-wrap" ref={accountRef}>
                <button
                  type="button"
                  className={`api-account-user ${accountOpen ? "is-open" : ""}`}
                  onClick={handleAccountMenuToggle}
                  aria-haspopup="menu"
                  aria-expanded={accountOpen}
                  aria-label={t("account.menu")}
                >
                  <span className="api-account-user-name">{navAccountName}</span>
                  <ChevronDown size={13} strokeWidth={1.8} className="api-account-user-chevron" />
                </button>

                {accountOpen && (
                  <div className="api-account-menu" role="menu">
                    {accountSubjects.length > 0 ? (
                      <>
                        <div className="api-account-section">
                          <div className="api-account-section-title">{t("account.switchAccount")}</div>
                          <div className="api-account-subject-list">
                            {accountSubjects.map((subject) => {
                              const active = subjectOwnsCurrentWorkspace(
                                subject,
                                tenantContext.currentTenant,
                              );
                              const switching = switchingAccountId === subject.tenant.id;
                              return (
                                <button
                                  key={subject.tenant.id}
                                  type="button"
                                  className={`api-account-subject ${active ? "is-active" : ""}`}
                                  onClick={() => handleAccountSwitch(subject)}
                                  disabled={active || switchingAccountId !== null}
                                  role="menuitemradio"
                                  aria-checked={active}
                                >
                                  <span className="api-account-subject-icon" aria-hidden>
                                    {subject.type === "enterprise" ? (
                                      <Building2 size={14} strokeWidth={1.8} />
                                    ) : (
                                      <UserRound size={14} strokeWidth={1.8} />
                                    )}
                                  </span>
                                  <span className="api-account-subject-copy">
                                    <span className="api-account-subject-name">{subject.label}</span>
                                    <span className="api-account-subject-meta">{t(subject.metaKey)}</span>
                                  </span>
                                  {switching ? (
                                    <Loader2 size={14} className="api-account-subject-state animate-spin" />
                                  ) : active ? (
                                    <Check size={14} className="api-account-subject-state" />
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                          {accountSwitchError ? (
                            <p className="api-account-error">{accountSwitchError}</p>
                          ) : null}
                        </div>
                        <div className="api-account-divider" aria-hidden />
                      </>
                    ) : null}
                    <button
                      type="button"
                      className="api-account-item"
                      onClick={handleLanguageToggle}
                      role="menuitem"
                    >
                      <Globe size={14} strokeWidth={1.8} />
                      <span>{t("account.language")}</span>
                      <span className="api-account-item-meta">
                        {lang === "en" ? t("account.languages.en") : t("account.languages.zh")}
                      </span>
                    </button>
                    <div className="api-account-divider" aria-hidden />
                    <button
                      type="button"
                      className="api-account-item is-danger"
                      onClick={handleLogout}
                      role="menuitem"
                    >
                      <LogOut size={14} strokeWidth={1.8} />
                      <span>{t("account.signOut")}</span>
                      <span className="api-account-item-meta">
                        {user.email ? t("account.account") : t("account.session")}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <Link className="api-account-user api-account-login" to={loginPath}>
                <span className="api-account-user-name">{t("auth.login")}</span>
              </Link>
            )}
            </div>
          </div>
        }
      />

      <RealnameBanner />

      {isStandalonePage ? (
        <div className="api-standalone-outlet" data-loading-label={lang === "en" ? "Loading..." : "加载中..."}>
          <Suspense fallback={<PlatformRouteFallback label={lang === "en" ? "Loading..." : "加载中..."} standalone />}>
            <Outlet />
          </Suspense>
        </div>
      ) : isTokenPlanPage ? (
        <TokenPlanProvider>
          <div className="api-shell api-console-shell">
            <TokenPlanSidebar />
            <span className="api-divider" aria-hidden />
            <main className="api-main api-console-main">
              <AnnouncementBanner />
              <Suspense fallback={<PlatformRouteFallback label={lang === "en" ? "Loading..." : "加载中..."} />}>
                <Outlet />
              </Suspense>
            </main>
          </div>
        </TokenPlanProvider>
      ) : (
        <div className="api-shell api-console-shell">
          <ConsoleSidebar />
          <span className="api-divider" aria-hidden />
          <main className="api-main api-console-main">
            <AnnouncementBanner />
            <Suspense fallback={<PlatformRouteFallback label={lang === "en" ? "Loading..." : "加载中..."} />}>
              <Outlet />
            </Suspense>
          </main>
        </div>
      )}
      <AnnouncementDetailDialog />
      <RaytoneFooter />
    </div>
  );
}

interface AccountSwitchSubject {
  type: "personal" | "enterprise";
  tenant: Tenant;
  label: string;
  metaKey: string;
}


/**
 * 右上角只切换 Account Subject：
 * - 个人账号：一条（落在 personal tenant）
 * - 企业账号：每个 billingAccountId 一条（落在该企业代表工作区）
 * team / 企业下自建工作区只出现在左上角「当前工作区」。
 */
function accountSwitchSubjects(tenants: Tenant[], accountName: string): AccountSwitchSubject[] {
  const personal = tenants.find((tenant) => tenant.type === "personal");
  const enterprises = tenants.filter((tenant) => tenant.type === "enterprise");
  const subjects: AccountSwitchSubject[] = [];
  if (personal) {
    subjects.push({
      type: "personal",
      tenant: personal,
      label: accountName,
      metaKey: "account.subjects.personal",
    });
  }

  const seenBillingAccounts = new Set<string>();
  for (const tenant of enterprises) {
    const groupKey = tenant.billingAccountId || tenant.id;
    if (seenBillingAccounts.has(groupKey)) continue;
    seenBillingAccounts.add(groupKey);

    const siblings = tenant.billingAccountId
      ? enterprises.filter((item) => item.billingAccountId === tenant.billingAccountId)
      : [tenant];
    const representative = pickEnterpriseRootTenant(siblings) ?? siblings[0];
    if (!representative) continue;
    subjects.push({
      type: "enterprise",
      tenant: representative,
      label: representative.accountSubjectName?.trim() || representative.name,
      metaKey: "account.subjects.enterprise",
    });
  }
  return subjects;
}

function subjectOwnsCurrentWorkspace(
  subject: AccountSwitchSubject,
  current: Tenant | null | undefined,
): boolean {
  if (!current) return false;
  if (subject.type === "personal") {
    return current.type !== "enterprise";
  }
  if (current.type !== "enterprise") return false;
  if (subject.tenant.billingAccountId && current.billingAccountId) {
    return subject.tenant.billingAccountId === current.billingAccountId;
  }
  return subject.tenant.id === current.id;
}

// 路由 lazy 加载的过渡占位：保留容器留出最小高度，不渲染 spinner / 文字，
// 避免顶级导航切换瞬间的 spinner 闪烁。真正长时加载（首次访问大页）也仅显示空白，
// 优先消除"切几下都闪一下"的视觉抖动。
function PlatformRouteFallback({ standalone = false }: { label?: string; standalone?: boolean }) {
  return <div className={standalone ? "api-standalone-loading" : "api-route-loading"} aria-hidden />;
}
