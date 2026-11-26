import { useEffect, useMemo, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Check,
  Loader2,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import type { Tenant, TenantRole } from "@ruidong/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { useTenantContext } from "@/features/tenant/tenant-context";
import {
  belongsToCurrentAccountSubject,
  isEnterpriseRootWorkspace,
  sortWorkspacesForSwitcher,
} from "@/features/tenant/tenant-utils";
import {
  hasWorkspaceAllowanceLimit,
  MAX_WORKSPACE_ALLOWANCE_AMOUNT,
  resolveAllowanceCents,
  type AllowanceMode,
} from "@/features/settings/workspace-allowance";
import { api } from "@/lib/api-client";
import { currencySymbol, formatCurrencyCents } from "@/lib/format";
import { toast } from "sonner";

interface WorkspaceReport {
  tenantId: string;
  balanceCents: number;
  balanceUsd: number;
  accountBalanceCents: number;
  accountBalanceUsd: number;
  allowanceCents: number | null;
  allowanceUsd: number | null;
  allowanceUsedCents: number;
  allowanceUsedUsd: number;
  allowanceRemainingCents: number | null;
  allowanceRemainingUsd: number | null;
  keyCount: number;
  activeKeyCount: number;
  totalTokens: number;
  costUsd: number;
}

export default function WorkspaceSettingsPage() {
  const [searchParams] = useSearchParams();
  const { t, i18n } = useTranslation();
  const {
    currentTenant,
    tenants,
    loading: tenantsLoading,
    refreshTenants,
    switchTenant,
    createTenant,
  } = useTenantContext();

  const [reports, setReports] = useState<WorkspaceReport[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [newWorkspaceSlug, setNewWorkspaceSlug] = useState("");
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [editingTenant, setEditingTenant] = useState<Tenant | null>(null);
  const [editingName, setEditingName] = useState("");
  const [allowanceTenant, setAllowanceTenant] = useState<Tenant | null>(null);
  const [allowanceMode, setAllowanceMode] = useState<AllowanceMode>("unlimited");
  const [allowanceAmount, setAllowanceAmount] = useState("");
  const [savingTenantId, setSavingTenantId] = useState<string | null>(null);
  const [savingAllowanceId, setSavingAllowanceId] = useState<string | null>(null);
  const [switchingTenantId, setSwitchingTenantId] = useState<string | null>(null);
  const [deletingTenantId, setDeletingTenantId] = useState<string | null>(null);
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";

  const reportByTenant = useMemo(
    () => new Map(reports.map((report) => [report.tenantId, report])),
    [reports],
  );
  const visibleTenants = useMemo(
    () =>
      sortWorkspacesForSwitcher(
        tenants.filter((tenant) => belongsToCurrentAccountSubject(tenant, currentTenant)),
        tenants,
      ),
    [tenants, currentTenant],
  );
  const canCreateWorkspace =
    currentTenant?.type !== "enterprise"
    || (
      currentTenant.role === "owner"
      && isEnterpriseRootWorkspace(currentTenant, tenants)
    );

  useEffect(() => {
    void fetchWorkspaceReports();
  }, [tenants.length, currentTenant?.id]);

  if (searchParams.get("tab") === "members") {
    return <Navigate to="/members" replace />;
  }

  async function fetchWorkspaceReports() {
    try {
      const data = await api.get<WorkspaceReport[]>("/tenants/reports");
      setReports(Array.isArray(data) ? data : []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("workspace.errors.reportsFailed"));
    }
  }

  async function handleCreateWorkspace() {
    if (!canCreateWorkspace) return;
    const name = newWorkspaceName.trim();
    const slug = newWorkspaceSlug.trim();
    if (!name) {
      toast.error(t("workspace.errors.nameRequired"));
      return;
    }

    setCreatingWorkspace(true);
    try {
      await createTenant({ name, slug: slug || undefined });
      setNewWorkspaceName("");
      setNewWorkspaceSlug("");
      setCreateOpen(false);
      await fetchWorkspaceReports();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("workspace.errors.createFailed"));
    } finally {
      setCreatingWorkspace(false);
    }
  }

  function openEditWorkspace(tenant: Tenant) {
    setEditingTenant(tenant);
    setEditingName(tenant.name);
  }

  function openAllowanceDialog(tenant: Tenant) {
    const report = reportByTenant.get(tenant.id);
    const hasLimit = hasWorkspaceAllowanceLimit(report?.allowanceCents);
    setAllowanceTenant(tenant);
    setAllowanceMode(hasLimit ? "limited" : "unlimited");
    setAllowanceAmount(hasLimit ? formatDollarInput(report!.allowanceCents!) : "");
  }

  async function handleSaveWorkspaceName() {
    if (!editingTenant || savingTenantId) return;
    const nextName = editingName.trim();
    if (!nextName) {
      toast.error(t("workspace.errors.nameEmpty"));
      return;
    }

    setSavingTenantId(editingTenant.id);
    try {
      await api.patch<Tenant>(`/tenants/${editingTenant.id}`, { name: nextName });
      await refreshTenants();
      await fetchWorkspaceReports();
      setEditingTenant(null);
      setEditingName("");
      toast.success(t("workspace.toast.updated"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("workspace.errors.saveFailed"));
    } finally {
      setSavingTenantId(null);
    }
  }

  async function handleSaveAllowance() {
    if (!allowanceTenant || savingAllowanceId) return;
    const allowanceCents = resolveAllowanceCents(allowanceMode, allowanceAmount);
    if (allowanceCents === "invalid") {
      toast.error(t("workspace.errors.allowanceInvalid"));
      return;
    }

    setSavingAllowanceId(allowanceTenant.id);
    try {
      const report = await api.patch<WorkspaceReport>(
        `/tenants/${allowanceTenant.id}/allowance`,
        { allowanceCents },
      );
      setReports((current) => {
        const exists = current.some((item) => item.tenantId === report.tenantId);
        return exists
          ? current.map((item) => (item.tenantId === report.tenantId ? report : item))
          : [...current, report];
      });
      setAllowanceTenant(null);
      setAllowanceAmount("");
      toast.success(t("workspace.toast.allowanceUpdated"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("workspace.errors.allowanceSaveFailed"));
    } finally {
      setSavingAllowanceId(null);
    }
  }

  async function handleSwitchWorkspace(tenant: Tenant) {
    if (tenant.id === currentTenant?.id || switchingTenantId) return;
    setSwitchingTenantId(tenant.id);
    try {
      await switchTenant(tenant.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("workspace.errors.switchFailed"));
    } finally {
      setSwitchingTenantId(null);
    }
  }

  async function handleDeleteWorkspace(tenant: Tenant) {
    if (!canDeleteWorkspace(tenant, tenants) || deletingTenantId) return;
    if (!confirm(t("workspace.confirmDelete", { name: tenant.name }))) {
      return;
    }

    setDeletingTenantId(tenant.id);
    try {
      await api.delete<null>(`/tenants/${tenant.id}`);
      if (tenant.id === currentTenant?.id) {
        api.setTenantId(null);
      }
      await refreshTenants();
      await fetchWorkspaceReports();
      toast.success(t("workspace.toast.deleted"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("workspace.errors.deleteFailed"));
    } finally {
      setDeletingTenantId(null);
    }
  }

  return (
    <ConsolePage
      title={t("workspace.title")}
      description={t("workspace.description")}
      actions={
        canCreateWorkspace ? (
          <button type="button" onClick={() => setCreateOpen(true)} className="api-btn is-on">
            <Plus className="h-4 w-4" />
            {t("workspace.create")}
          </button>
        ) : null
      }
    >
      <SectionPanel title={t("workspace.listTitle")}>
        {tenantsLoading ? (
          <div className="py-8 text-center text-muted-foreground">{t("common.loading")}</div>
        ) : visibleTenants.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#E7E1D7] p-8 text-center text-sm text-muted-foreground">
            {t("workspace.empty")}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-[#E7E1D7]">
            <Table className="min-w-[1220px]">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("workspace.columns.name")}</TableHead>
                  <TableHead>{t("workspace.columns.balance")}</TableHead>
                  <TableHead>{t("workspace.columns.allowance")}</TableHead>
                  <TableHead>{t("workspace.columns.accountBalance")}</TableHead>
                  <TableHead>{t("workspace.columns.tokens")}</TableHead>
                  <TableHead>{t("workspace.columns.apiKeys")}</TableHead>
                  <TableHead>{t("workspace.columns.type")}</TableHead>
                  <TableHead>{t("workspace.columns.role")}</TableHead>
                  <TableHead>{t("workspace.columns.status")}</TableHead>
                  <TableHead>{t("workspace.columns.createdAt")}</TableHead>
                  <TableHead className="text-right">{t("workspace.columns.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleTenants.map((tenant) => {
                  const report = reportByTenant.get(tenant.id);
                  const active = tenant.id === currentTenant?.id;
                  const switching = switchingTenantId === tenant.id;
                  const deleting = deletingTenantId === tenant.id;
                  const canManage = canManageWorkspace(tenant);
                  const canManageBudget = canManageWorkspaceBudget(tenant);
                  return (
                    <TableRow key={tenant.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#EEF0F3] text-xs font-semibold text-[#0E2A47]">
                            {workspaceInitial(tenant)}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p className="truncate font-medium">{tenant.name}</p>
                              {canManage ? (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6"
                                  onClick={() => openEditWorkspace(tenant)}
                                  title={t("workspace.actions.editName")}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </Button>
                              ) : null}
                            </div>
                            <p className="truncate text-xs text-muted-foreground">
                              {tenant.slug || tenant.id}
                            </p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="font-medium text-[#0E2A47]">
                        {formatMoney(report?.balanceCents ?? 0)}
                      </TableCell>
                      <TableCell className="text-sm">
                        <div className="font-medium text-[#0E2A47]">
                          {formatAllowance(report, t)}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {t("workspace.allowanceUsed", {
                            amount: formatMoney(report?.allowanceUsedCents ?? 0),
                          })}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm font-medium text-[#0E2A47]">
                        {formatMoney(report?.accountBalanceCents ?? report?.balanceCents ?? 0)}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatTokens(report?.totalTokens ?? 0)}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        <span className="font-medium text-[#2A2F3A]">
                          {report?.activeKeyCount ?? 0}
                        </span>
                        <span className="mx-1 text-[#A0A7B3]">/</span>
                        {report?.keyCount ?? 0}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {tenantTypeLabel(tenant, tenants, t)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={tenant.role === "owner" ? "info" : "default"}>
                          {tenantRoleLabel(tenant.role, t)}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant={tenant.status === "active" ? "success" : "outline"}>
                          {tenantStatusLabel(tenant.status, t)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDate(tenant.createdAt, locale, t)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant={active ? "outline" : "ghost"}
                            size="sm"
                            disabled={active || switchingTenantId !== null || deletingTenantId !== null}
                            onClick={() => handleSwitchWorkspace(tenant)}
                          >
                            {switching ? (
                              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                            ) : active ? (
                              <Check className="mr-1.5 h-3.5 w-3.5" />
                            ) : null}
                            {active ? t("workspace.actions.current") : t("workspace.actions.switch")}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={!canManageBudget || switchingTenantId !== null || deletingTenantId !== null}
                            onClick={() => openAllowanceDialog(tenant)}
                            title={t("workspace.actions.setAllowance")}
                          >
                            <SlidersHorizontal className="h-4 w-4 text-[#0E2A47]" />
                          </Button>
                          {canDeleteWorkspace(tenant, tenants) ? (
                            <Button
                              variant="ghost"
                              size="icon"
                              disabled={switchingTenantId !== null || deletingTenantId !== null}
                              onClick={() => handleDeleteWorkspace(tenant)}
                              title={t("workspace.actions.delete")}
                            >
                              {deleting ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Trash2 className="h-4 w-4 text-red-500" />
                              )}
                            </Button>
                          ) : (
                            <span
                              className="inline-flex size-8 items-center justify-center rounded-lg opacity-40"
                              title={deleteBlockedTitle(tenant, tenants, t)}
                            >
                              <Trash2 className="h-4 w-4 text-red-500" />
                            </span>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </SectionPanel>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("workspace.dialogs.createTitle")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-sm font-medium">{t("workspace.dialogs.name")}</label>
              <Input
                value={newWorkspaceName}
                onChange={(event) => setNewWorkspaceName(event.target.value)}
                placeholder={t("workspace.dialogs.namePlaceholder")}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium">{t("workspace.dialogs.slug")}</label>
              <Input
                value={newWorkspaceSlug}
                onChange={(event) => setNewWorkspaceSlug(event.target.value)}
                placeholder={t("workspace.dialogs.slugPlaceholder")}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                {t("workspace.dialogs.slugHelp")}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              onClick={handleCreateWorkspace}
              disabled={!newWorkspaceName.trim() || creatingWorkspace}
            >
              {creatingWorkspace ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Plus className="mr-1.5 h-4 w-4" />
              )}
              {t("common.create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(editingTenant)}
        onOpenChange={(open) => {
          if (!open) {
            setEditingTenant(null);
            setEditingName("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("workspace.dialogs.editTitle")}</DialogTitle>
          </DialogHeader>
          <div>
            <label className="mb-1.5 block text-sm font-medium">{t("workspace.dialogs.name")}</label>
            <Input
              value={editingName}
              onChange={(event) => setEditingName(event.target.value)}
              placeholder={t("workspace.dialogs.nameEditPlaceholder")}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setEditingTenant(null);
                setEditingName("");
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              onClick={handleSaveWorkspaceName}
              disabled={!editingName.trim() || savingTenantId !== null}
            >
              {savingTenantId ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : null}
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(allowanceTenant)}
        onOpenChange={(open) => {
          if (!open) {
            setAllowanceTenant(null);
            setAllowanceAmount("");
            setAllowanceMode("unlimited");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("workspace.dialogs.allowanceTitle")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-5">
            <div>
              <div className="mb-2 text-sm font-medium text-[#0E2A47]">
                {allowanceTenant?.name}
              </div>
              <p className="text-sm text-muted-foreground">
                {t("workspace.dialogs.allowanceHelp")}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAllowanceMode("unlimited")}
                className={`h-11 rounded-lg border text-sm font-semibold transition ${
                  allowanceMode === "unlimited"
                    ? "border-[#D99A2B] bg-[#FFF6E8] text-[#0E2A47]"
                    : "border-[#E7E1D7] bg-white text-[#6B7280] hover:bg-[#FAF8F4]"
                }`}
              >
                {t("workspace.dialogs.allowanceUnlimited")}
              </button>
              <button
                type="button"
                onClick={() => setAllowanceMode("limited")}
                className={`h-11 rounded-lg border text-sm font-semibold transition ${
                  allowanceMode === "limited"
                    ? "border-[#D99A2B] bg-[#FFF6E8] text-[#0E2A47]"
                    : "border-[#E7E1D7] bg-white text-[#6B7280] hover:bg-[#FAF8F4]"
                }`}
              >
                {t("workspace.dialogs.allowanceLimited")}
              </button>
            </div>
            {allowanceMode === "limited" ? (
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium">
                  {t("workspace.dialogs.allowanceAmount")}
                </span>
                <span className="flex h-11 items-center rounded-lg border border-[#D6CBB9] bg-white px-3 focus-within:border-[#0E2A47] focus-within:ring-2 focus-within:ring-[#0E2A47]/10">
                  <span className="mr-2 text-sm font-semibold text-[#8B94A3]">{currencySymbol()}</span>
                  <input
                    value={allowanceAmount}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (next.trim() === "") {
                        setAllowanceAmount(next);
                        return;
                      }
                      const numeric = Number(next);
                      if (
                        Number.isFinite(numeric) &&
                        numeric > MAX_WORKSPACE_ALLOWANCE_AMOUNT
                      ) {
                        setAllowanceAmount(String(MAX_WORKSPACE_ALLOWANCE_AMOUNT));
                        return;
                      }
                      setAllowanceAmount(next);
                    }}
                    type="number"
                    min={0}
                    max={MAX_WORKSPACE_ALLOWANCE_AMOUNT}
                    step="0.01"
                    placeholder={t("workspace.dialogs.allowancePlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                  />
                </span>
              </label>
            ) : null}
            {allowanceTenant ? (
              <div className="grid gap-2 rounded-lg border border-[#E7E1D7] bg-[#FAF8F4] p-3 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{t("workspace.columns.accountBalance")}</span>
                  <span className="font-semibold text-[#0E2A47]">
                    {formatMoney(reportByTenant.get(allowanceTenant.id)?.accountBalanceCents ?? 0)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{t("workspace.allowanceUsedLabel")}</span>
                  <span className="font-semibold text-[#0E2A47]">
                    {formatMoney(reportByTenant.get(allowanceTenant.id)?.allowanceUsedCents ?? 0)}
                  </span>
                </div>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setAllowanceTenant(null);
                setAllowanceAmount("");
                setAllowanceMode("unlimited");
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              onClick={handleSaveAllowance}
              disabled={Boolean(savingAllowanceId)}
            >
              {savingAllowanceId ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : null}
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ConsolePage>
  );
}

function formatDate(value: string, locale: string, t: (key: string) => string) {
  if (!value) return t("workspace.statuses.unknown");
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t("workspace.statuses.unknown");
  return date.toLocaleDateString(locale);
}

function formatMoney(cents: number) {
  return formatCurrencyCents(cents);
}

function formatDollarInput(cents: number) {
  return (cents / 100).toFixed(2);
}

function formatAllowance(report: WorkspaceReport | undefined, t: (key: string) => string) {
  if (!hasWorkspaceAllowanceLimit(report?.allowanceCents)) {
    return t("workspace.statuses.unlimited");
  }
  return formatMoney(report!.allowanceCents!);
}

function formatTokens(value: number) {
  if (value >= 1_000_000_000) return `${trimNumber(value / 1_000_000_000)}B`;
  if (value >= 1_000_000) return `${trimNumber(value / 1_000_000)}M`;
  if (value >= 1_000) return `${trimNumber(value / 1_000)}K`;
  return String(value);
}

function trimNumber(value: number) {
  return value.toFixed(value >= 10 ? 0 : 1).replace(/\.0$/, "");
}

function workspaceInitial(tenant: Tenant | null | undefined) {
  const name = tenant?.name?.trim();
  return name ? name.slice(0, 1).toUpperCase() : "W";
}

function tenantTypeLabel(tenant: Tenant, allTenants: Tenant[], t: (key: string) => string) {
  if (tenant.type === "personal") {
    return t("workspace.types.personal");
  }
  if (tenant.type === "enterprise") {
    return isEnterpriseRootWorkspace(tenant, allTenants)
      ? t("workspace.types.enterprise")
      : t("workspace.types.department");
  }
  return t("workspace.types.team");
}

function tenantRoleLabel(role: TenantRole | undefined, t: (key: string) => string) {
  if (role === "owner") return t("workspace.roles.owner");
  if (role === "member") return t("workspace.roles.member");
  return t("workspace.roles.member");
}

function tenantStatusLabel(status: Tenant["status"] | undefined, t: (key: string) => string) {
  if (status === "active") return t("workspace.statuses.active");
  if (status === "suspended") return t("workspace.statuses.suspended");
  if (status === "deleted") return t("workspace.statuses.deleted");
  return t("workspace.statuses.unknown");
}

function canManageWorkspace(tenant: Tenant) {
  return tenant.role === "owner";
}

function canManageWorkspaceBudget(tenant: Tenant) {
  return tenant.role === "owner";
}

function deleteBlockedTitle(
  tenant: Tenant,
  allTenants: Tenant[] | undefined,
  t: (key: string) => string,
) {
  if (tenant.type === "personal") return t("workspace.actions.personalCannotDelete");
  if (tenant.type === "enterprise" && isEnterpriseRootWorkspace(tenant, allTenants)) {
    return t("workspace.actions.enterpriseCannotDelete");
  }
  return t("workspace.actions.delete");
}

function canDeleteWorkspace(tenant: Tenant, allTenants?: Tenant[]) {
  if (tenant.type === "personal" || tenant.role !== "owner") return false;
  if (tenant.type === "enterprise" && isEnterpriseRootWorkspace(tenant, allTenants)) {
    return false;
  }
  return true;
}
