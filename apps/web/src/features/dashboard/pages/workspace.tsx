import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Activity,
  ArrowRight,
  Hash,
  KeyRound,
  Wallet,
} from "lucide-react";
import {
  consoleActions,
  getConsoleNavDescriptionKey,
  getConsoleNavLabelKey,
} from "@/components/layout/console-sidebar";
import { getAuthConfig } from "@/features/auth/auth-config";
import { useAuth } from "@/hooks/use-auth";
import { useOptionalTenantContext } from "@/features/tenant/tenant-context";
import { isMainAccountWorkspace } from "@/features/tenant/tenant-utils";
import { useWorkspaceData } from "@/features/workspace/hooks/use-workspace-data";
import type { UsageRange } from "@/features/workspace/types";
import { formatCurrencyCents, formatCurrencyDetail, formatTokens } from "@/lib/format";

const rangeOptions: Array<{ value: UsageRange; label: string }> = [
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "90d", label: "90D" },
];

export default function WorkspacePage() {
  const { t } = useTranslation();
  const { loading: authLoading } = useAuth();
  const tenantContext = useOptionalTenantContext();
  const currentTenant = tenantContext?.currentTenant ?? null;
  const [range, setRange] = useState<UsageRange>("30d");
  const { balance, stats, keys, recentCalls, loading, errors } = useWorkspaceData(range);
  const isMainWorkspace = !tenantContext || isMainAccountWorkspace(currentTenant, tenantContext.tenants);
  const hasRechargeRole =
    !tenantContext ||
    currentTenant?.role === "owner";
  const canRecharge = isMainWorkspace && hasRechargeRole;

  const activeKeys = keys.length;
  const balanceCents = balance?.balanceCents ?? 0;
  const modelUsage = stats?.modelUsage ?? [];
  const topModels = useMemo(() => modelUsage.slice(0, 4), [modelUsage]);
  const visibleConsoleActions = useMemo(
    () =>
      consoleActions.filter((item) => {
        if (item.mainAccountOnly && !isMainWorkspace) return false;
        if (item.rechargeRoleOnly && !canRecharge) return false;
        if (item.domesticOnly && !getAuthConfig().showLogto) return false;
        return true;
      }),
    [canRecharge, isMainWorkspace],
  );
  const modelTotal = modelUsage.reduce((sum, model) => sum + model.tokens, 0);
  const periodCostUsd = stats?.totalCostUsd ?? ((stats?.totalCostCents ?? 0) / 100);

  const statItems = [
    {
      label: "Credits",
      value: errors.balance ? "—" : formatCurrencyCents(balanceCents),
      hint: errors.balance
        ? "Load failed"
        : balanceCents === 0
          ? canRecharge
            ? "Buy credits before gateway calls"
            : "Ask the workspace administrator to recharge"
          : "Deducted in real time",
      icon: Wallet,
    },
    {
      label: "Spend",
      value: errors.stats ? "—" : formatCurrencyDetail(periodCostUsd),
      hint: "API call cost",
      icon: Activity,
    },
    {
      label: "Requests",
      value: errors.stats ? "—" : (stats?.totalRequests ?? 0).toLocaleString(),
      hint: `${formatTokens(stats?.totalTokens ?? 0)} tokens`,
      icon: Hash,
    },
    {
      label: "Active keys",
      value: errors.keys ? "—" : activeKeys.toLocaleString(),
      hint: activeKeys === 0 ? "Create a key first" : "Ready for routing",
      icon: KeyRound,
    },
  ];

  return (
    <>
        <div className="api-main-header">
          <header className="api-main-head">
            <div className="api-main-title-wrap">
              <h1 className="api-main-title">Console</h1>
            </div>
            <div className="api-main-actions">
              <Link to="/api-keys" className="api-btn is-on">
                <KeyRound size={14} strokeWidth={1.8} />
                Create key
              </Link>
              {canRecharge ? (
                <Link to="/credits" className="api-btn">
                  <Wallet size={14} strokeWidth={1.8} />
                  Buy credits
                </Link>
              ) : null}
            </div>
          </header>

          <nav className="api-tabs" role="tablist">
            {rangeOptions.map((item) => {
              const active = range === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  className={`api-tab ${active ? "is-on" : ""}`}
                  onClick={() => setRange(item.value)}
                  role="tab"
                  aria-selected={active}
                >
                  <Activity size={13} strokeWidth={1.8} />
                  <span>{item.label}</span>
                  {active && <span className="api-tab-underline" />}
                </button>
              );
            })}
          </nav>
        </div>

        <section className="api-list">
          <div className="api-list-inner is-grid">
            {(authLoading || loading ? statItems.map((item) => ({ ...item, value: "…", hint: "Loading" })) : statItems).map((item) => (
              <article key={item.label} className="api-model">
                <header className="api-model-head">
                  <div className="api-model-title">
                    <span className="api-model-provider-icon">
                      <item.icon size={18} strokeWidth={1.8} />
                    </span>
                    <h3 className="api-model-name">
                      <span className="api-model-name-text">{item.label}</span>
                    </h3>
                  </div>
                  <div className="api-model-tokens">
                    <span>Live</span>
                  </div>
                </header>
                <p
                  className="api-model-desc"
                  style={{ fontSize: 34, lineHeight: 1.05, color: "var(--navy-900)", fontWeight: 600 }}
                >
                  {item.value}
                </p>
                <footer className="api-model-meta">
                  <div className="api-model-meta-row">
                    <span>{item.hint}</span>
                  </div>
                </footer>
              </article>
            ))}
          </div>

          <div className="api-list-inner is-grid" style={{ marginTop: 18 }}>
            {visibleConsoleActions.map((item) => (
              <Link key={item.to} to={item.to} className="api-model">
                <header className="api-model-head">
                  <div className="api-model-title">
                    <span className="api-model-provider-icon">
                      <item.icon size={18} strokeWidth={1.8} />
                  </span>
                  <h3 className="api-model-name">
                    <span className="api-model-name-text">
                      {t(getConsoleNavLabelKey(item), { defaultValue: item.label })}
                    </span>
                  </h3>
                </div>
                <ArrowRight size={15} strokeWidth={1.9} />
              </header>
                <p className="api-model-desc">
                  {t(getConsoleNavDescriptionKey(item), { defaultValue: item.description })}
                </p>
              </Link>
            ))}
          </div>

          <div className="api-list-inner is-grid" style={{ marginTop: 18 }}>
            <article className="api-model">
              <header className="api-model-head">
                <div className="api-model-title">
                  <h3 className="api-model-name">
                    <span className="api-model-name-text">Top models</span>
                  </h3>
                </div>
                <Link to="/models" className="api-btn">
                  All models
                </Link>
              </header>
              {topModels.length === 0 ? (
                <p className="api-model-desc">No model usage yet.</p>
              ) : (
                <div className="api-model-meta">
                  {topModels.map((model) => {
                    const pct = modelTotal > 0 ? Math.max(4, (model.tokens / modelTotal) * 100) : 0;
                    return (
                      <div key={model.model}>
                        <div className="api-model-meta-row" style={{ justifyContent: "space-between" }}>
                          <span>{model.model}</span>
                          <span>{formatTokens(model.tokens)}</span>
                        </div>
                        <div
                          style={{
                            height: 6,
                            marginTop: 8,
                            borderRadius: 999,
                            background: "var(--navy-line-soft)",
                            overflow: "hidden",
                          }}
                        >
                          <div
                            style={{
                              width: `${pct}%`,
                              height: "100%",
                              borderRadius: 999,
                              background: "var(--gold)",
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </article>

            <article className="api-model">
              <header className="api-model-head">
                <div className="api-model-title">
                  <h3 className="api-model-name">
                    <span className="api-model-name-text">Recent calls</span>
                  </h3>
                </div>
                <Link to="/activity" className="api-btn">
                  Activity
                </Link>
              </header>
              {errors.recentCalls ? (
                <p className="api-model-desc">Recent calls failed to load.</p>
              ) : recentCalls.length === 0 ? (
                <p className="api-model-desc">No API calls yet.</p>
              ) : (
                <div className="api-model-meta">
                  {recentCalls.slice(0, 5).map((call) => (
                    <div key={call.id} className="api-model-meta-row" style={{ justifyContent: "space-between" }}>
                      <span>{call.model}</span>
                      <span>{formatTokens(call.totalTokens)}</span>
                    </div>
                  ))}
                </div>
              )}
            </article>
          </div>
        </section>
    </>
  );
}
