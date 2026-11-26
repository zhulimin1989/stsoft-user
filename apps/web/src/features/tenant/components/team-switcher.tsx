import {
  FormEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Building2, Check, ChevronDown, Loader2, Plus, UserRound } from "lucide-react";
import type { Tenant } from "@ruidong/shared";
import { useTenantContext } from "@/features/tenant/tenant-context";
import {
  belongsToCurrentAccountSubject,
  isEnterpriseRootWorkspace,
  sortWorkspacesForSwitcher,
} from "@/features/tenant/tenant-utils";

function tenantInitial(tenant: Tenant | null) {
  const name = tenant?.name?.trim();
  if (!name) return "T";
  return name.slice(0, 1).toUpperCase();
}

export function TeamSwitcher() {
  const { currentTenant, tenants, loading, error, switchTenant, createTenant, refreshTenants } =
    useTenantContext();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [teamName, setTeamName] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const visibleTenants = sortWorkspacesForSwitcher(
    tenants.filter((tenant) => belongsToCurrentAccountSubject(tenant, currentTenant)),
    tenants,
  );
  const canCreateWorkspace =
    currentTenant?.type !== "enterprise"
    || (
      currentTenant.role === "owner"
      && isEnterpriseRootWorkspace(currentTenant, tenants)
    );

  useLayoutEffect(() => {
    if (!open) return;

    function updateMenuPosition() {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      const menuWidth = Math.min(320, Math.max(260, rect.width));
      const left = Math.min(
        Math.max(16, rect.left),
        Math.max(16, window.innerWidth - menuWidth - 16),
      );
      setMenuStyle({
        position: "fixed",
        top: rect.bottom + 8,
        left,
        width: menuWidth,
        maxHeight: Math.max(260, window.innerHeight - rect.bottom - 24),
      });
    }

    updateMenuPosition();
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    return () => {
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (
        !rootRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function handleSwitch(tenant: Tenant) {
    if (tenant.id === currentTenant?.id || switchingId) return;
    setActionError(null);
    setSwitchingId(tenant.id);
    try {
      await switchTenant(tenant.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("team.errors.switchFailed"));
    } finally {
      setSwitchingId(null);
    }
  }

  function handleMenuToggle() {
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen) {
      void refreshTenants();
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = teamName.trim();
    if (!name || creating) return;
    setActionError(null);
    setCreating(true);
    try {
      await createTenant({ name });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("team.errors.createFailed"));
    } finally {
      setCreating(false);
    }
  }

  const menu = open ? (
    <div
      className="api-team-menu"
      ref={menuRef}
      role="menu"
      style={menuStyle}
    >
      <div className="api-team-menu-head">
        <span>{t("team.switchWorkspace")}</span>
        <button type="button" onClick={refreshTenants} disabled={loading}>
          {loading ? <Loader2 size={13} className="animate-spin" /> : t("common.refresh")}
        </button>
      </div>

      {error || actionError ? (
        <p className="api-team-error">{actionError ?? error}</p>
      ) : null}

      <div className="api-team-list">
        {visibleTenants.map((tenant) => {
          const active = tenant.id === currentTenant?.id;
          const switching = switchingId === tenant.id;
          return (
            <button
              key={tenant.id}
              type="button"
              className={`api-team-option ${active ? "is-active" : ""}`}
              onClick={() => handleSwitch(tenant)}
              disabled={active || switchingId !== null}
              role="menuitemradio"
              aria-checked={active}
            >
              <span className="api-team-option-icon" aria-hidden>
                {tenant.type === "personal" ? (
                  <UserRound size={14} strokeWidth={1.8} />
                ) : (
                  <Building2 size={14} strokeWidth={1.8} />
                )}
              </span>
              <span className="api-team-option-main">
                <span className="api-team-option-name">{tenant.name}</span>
                <span className="api-team-option-meta">
                  {tenantTypeLabel(tenant, tenants, t)} · {tenantRoleLabel(tenant.role, t)}
                </span>
              </span>
              {switching ? (
                <Loader2 size={14} className="api-team-option-state animate-spin" />
              ) : active ? (
                <Check size={14} className="api-team-option-state" />
              ) : null}
            </button>
          );
        })}
      </div>

      {canCreateWorkspace ? (
        <form className="api-team-create" onSubmit={handleCreate}>
          <label htmlFor="workspace-name">{t("team.createWorkspace")}</label>
          <div className="api-team-create-row">
            <input
              id="workspace-name"
              value={teamName}
              onChange={(event) => setTeamName(event.target.value)}
              placeholder={t("team.workspaceName")}
              maxLength={80}
            />
            <button
              type="submit"
              disabled={!teamName.trim() || creating}
              aria-label={t("team.createWorkspace")}
            >
              {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  ) : null;

  return (
    <div className="api-team-switcher" ref={rootRef}>
      <button
        type="button"
        className={`api-team-trigger ${open ? "is-open" : ""}`}
        onClick={handleMenuToggle}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <span className="api-team-avatar" aria-hidden>
          {currentTenant?.type === "personal" ? (
            <UserRound size={15} strokeWidth={1.9} />
          ) : (
            <span>{tenantInitial(currentTenant)}</span>
          )}
        </span>
        <span className="api-team-copy">
          <span className="api-team-kicker">{t("team.currentWorkspace")}</span>
          <span className="api-team-name">
            {loading && !currentTenant ? t("common.loading") : currentTenant?.name ?? t("team.noWorkspace")}
          </span>
        </span>
        <ChevronDown className="api-team-chevron" size={15} strokeWidth={1.8} />
      </button>

      {menu
        ? createPortal(
            menu,
            rootRef.current?.closest(".api-platform-root") ?? document.body,
          )
        : null}
    </div>
  );
}

function tenantTypeLabel(tenant: Tenant, allTenants: Tenant[], t: (key: string) => string) {
  if (tenant.type === "personal") {
    return t("team.types.personal");
  }
  if (tenant.type === "enterprise") {
    return isEnterpriseRootWorkspace(tenant, allTenants)
      ? t("team.types.enterprise")
      : t("team.types.department");
  }
  return t("team.types.team");
}

function tenantRoleLabel(role: Tenant["role"] | undefined, t: (key: string) => string) {
  if (role === "owner") return t("team.roles.owner");
  if (role === "member") return t("team.roles.member");
  return t("team.roles.member");
}
