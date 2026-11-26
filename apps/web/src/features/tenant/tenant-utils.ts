import type { Tenant } from "@ruidong/shared";

/**
 * 开通根企业工作区：优先 ACTIVE provisioning 下发的 enterpriseRootTenantId；
 * 无该字段时仅用标准 slug（enterprise-* 非 enterprise-ws-*）。不再用「最早创建」兜底。
 */
export function pickEnterpriseRootTenant(enterprises: Tenant[]): Tenant | null {
  if (enterprises.length === 0) return null;
  const byRootId = enterprises.find((item) => {
    const rootId = item.enterpriseRootTenantId?.trim();
    return Boolean(rootId && item.id === rootId);
  });
  if (byRootId) return byRootId;

  const sharedRootId = enterprises
    .map((item) => item.enterpriseRootTenantId?.trim())
    .find((id): id is string => Boolean(id));
  if (sharedRootId) {
    const matched = enterprises.find((item) => item.id === sharedRootId);
    if (matched) return matched;
  }

  return enterprises.find((item) => {
    const slug = item.slug ?? "";
    return slug.startsWith("enterprise-") && !slug.startsWith("enterprise-ws-");
  }) ?? null;
}

/** 当前 tenant 是否为企业计费账户下的开通主区。 */
export function isEnterpriseRootWorkspace(
  tenant: Tenant | null | undefined,
  allTenants?: Tenant[] | null,
): boolean {
  if (!tenant || tenant.type !== "enterprise") return false;

  const rootId = tenant.enterpriseRootTenantId?.trim();
  if (rootId) return tenant.id === rootId;

  if (allTenants && allTenants.length > 0) {
    const siblings = tenant.billingAccountId
      ? allTenants.filter(
          (item) =>
            item.type === "enterprise"
            && item.billingAccountId === tenant.billingAccountId,
        )
      : allTenants.filter((item) => item.id === tenant.id);
    const root = pickEnterpriseRootTenant(siblings);
    return root?.id === tenant.id;
  }

  const slug = tenant.slug ?? "";
  if (slug.startsWith("enterprise-ws-")) return false;
  if (slug.startsWith("enterprise-")) return true;
  return false;
}

/**
 * 主账务工作区判定（工作区管理/充值/充值明细/发票等主账户入口的可见性）。
 *
 * 个人账号与企业账号并存：
 * - 个人工作区是个人账号的主入口；
 * - 企业开通主区（owner）是企业账号主入口；
 * - 企业下自建部门工作区（仍为 type=enterprise）与普通 team 一样，不展示主账号账务入口。
 */
export function isMainAccountWorkspace(
  tenant: Tenant | null | undefined,
  allTenants?: Tenant[] | null,
) {
  if (!tenant) return false;
  if (tenant.type === "personal") return true;
  if (tenant.type === "enterprise") {
    return tenant.role === "owner" && isEnterpriseRootWorkspace(tenant, allTenants);
  }
  return false;
}

export function belongsToCurrentAccountSubject(
  tenant: Tenant,
  currentTenant: Tenant | null | undefined,
) {
  if (!currentTenant) return true;
  if (currentTenant.type === "enterprise") {
    if (!currentTenant.billingAccountId) {
      return tenant.id === currentTenant.id;
    }
    return (
      tenant.type === "enterprise"
      && tenant.billingAccountId === currentTenant.billingAccountId
    );
  }
  return tenant.type !== "enterprise";
}

/**
 * 当前主体下工作区列表排序：开通主区置顶，其余按创建时间升序。
 */
export function sortWorkspacesForSwitcher(
  tenants: Tenant[],
  allTenants?: Tenant[] | null,
): Tenant[] {
  return [...tenants].sort((left, right) => {
    const leftRoot = isEnterpriseRootWorkspace(left, allTenants ?? tenants);
    const rightRoot = isEnterpriseRootWorkspace(right, allTenants ?? tenants);
    if (leftRoot !== rightRoot) return leftRoot ? -1 : 1;
    return left.createdAt.localeCompare(right.createdAt);
  });
}
