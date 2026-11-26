import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { getAuthConfig } from "@/features/auth/auth-config";
import { useOptionalTenantContext } from "@/features/tenant/tenant-context";
import {
  getVerificationStatus,
  hasVerifiedVerification,
  verificationTypeForTenantType,
  type VerificationItem,
  type VerificationStatusResult,
} from "@/lib/verification";

/**
 * 实名状态共享 hook。Banner / 功能页 RealnameGate / 账户页认证面板共用，
 * 模块级缓存（按 userId + tenantId）避免同一次导航里多个组件各打一次 /verification/status。
 *
 * 口径与既有逻辑一致：
 * - 仅国内版（logto，getAuthConfig().showLogto）需要实名，国际版 required=false 直接视为通过；
 * - 企业 ACTIVE 后普通成员继承当前工作区主体认证；未 ACTIVE 时只提示联系 owner，
 *   owner 本人仍走既有企业认证与开通状态流程；
 * - 查询失败按"已实名"宽松处理（不把用户卡死在引导页/空态），
 *   购买等关键动作仍有后端 REALNAME_REQUIRED 硬拦兜底。
 */

/** fetch 结果：对象 = 查询成功；null = 查询失败（宽松放行） */
type FetchResult = VerificationStatusResult | null;

interface CacheEntry {
  userId: string;
  tenantId: string | null;
  promise: Promise<FetchResult> | null;
  /** 最近一次成功查询的状态；同步命中它可以避免页面导航时先渲染 loading/未认证再回填。 */
  data?: VerificationStatusResult;
  fetchedAt?: number;
}

let cache: CacheEntry | null = null;
const REALNAME_STATUS_CACHE_TTL_MS = 30_000;

/** 清空缓存（实名提交成功后调用；当前实名页是整页跳转，此函数主要为将来 SPA 化兜底）。 */
export function invalidateRealnameStatus(): void {
  cache = null;
}

function matchesCache(entry: CacheEntry | null, userId: string, tenantId: string | null): boolean {
  return entry?.userId === userId && entry.tenantId === tenantId;
}

function getCachedRealnameStatus(
  userId: string,
  tenantId: string | null,
): VerificationStatusResult | undefined {
  return matchesCache(cache, userId, tenantId) ? cache?.data : undefined;
}

function isCachedRealnameStatusFresh(userId: string, tenantId: string | null): boolean {
  return Boolean(
    matchesCache(cache, userId, tenantId) &&
      cache?.data !== undefined &&
      cache.fetchedAt !== undefined &&
      Date.now() - cache.fetchedAt < REALNAME_STATUS_CACHE_TTL_MS,
  );
}

function fetchRealnameStatus(
  userId: string,
  tenantId: string | null,
  force = false,
): Promise<FetchResult> {
  const current = matchesCache(cache, userId, tenantId) ? cache : null;
  if (current?.promise && !force) return current.promise;
  if (current && !force && isCachedRealnameStatusFresh(userId, tenantId)) {
    return Promise.resolve(current.data ?? null);
  }

  const entry: CacheEntry = force
    ? {
        userId,
        tenantId,
        promise: null,
      }
    : current ?? {
        userId,
        tenantId,
        promise: null,
      };
  const promise = getVerificationStatus(tenantId)
    .then((res): FetchResult => {
      entry.data = res;
      entry.fetchedAt = Date.now();
      return res;
    })
    .catch((): FetchResult => {
      if (entry.data !== undefined) return entry.data;
      // 失败不缓存，下次进入重试；本次返回 null 由调用方宽松放行
      if (cache === entry) cache = null;
      return null;
    })
    .finally(() => {
      if (cache === entry) entry.promise = null;
    });
  entry.promise = promise;
  cache = entry;
  return promise;
}

export interface RealnameStatus {
  /** 是否仍在加载（仅国内版且已登录时会经历 loading） */
  loading: boolean;
  /** 当前运行时配置是否要求实名（国内版 logto） */
  required: boolean;
  /** 是否已通过实名（required=false 或查询失败时恒为 true） */
  verified: boolean;
  /** 当前企业工作区的普通成员是否继承企业主体认证。 */
  inheritedFromEnterprise: boolean;
  /** 当前企业主体是否由企业管理员维护（未 ACTIVE 时成员也不应自行重复认证）。 */
  managedByEnterpriseOwner: boolean;
  /** 企业成员继承展示用的企业主体名（非部门工作区名）。 */
  enterpriseSubjectName: string | null;
  /** 实名记录明细（脱敏），账户页展示用；加载中为 null */
  items: VerificationItem[] | null;
  /** 强制刷新当前用户实名记录，供提交成功后的页面原地同步使用。 */
  refresh: () => Promise<void>;
}

/** state: undefined=加载中, null=查询失败, 对象=已加载 */
export function useRealnameStatus(): RealnameStatus {
  const { user } = useAuth();
  const tenantContext = useOptionalTenantContext();
  const required = getAuthConfig().showLogto;
  const userId = user?.id;
  const tenantId = tenantContext?.currentTenant?.id ?? null;
  const requiredVerificationType = verificationTypeForTenantType(
    tenantContext?.currentTenant?.type,
  );
  const [state, setState] = useState<{
    userId: string;
    tenantId: string | null;
    result: FetchResult | undefined;
  } | null>(() =>
    required && userId && !tenantContext?.loading
      ? { userId, tenantId, result: getCachedRealnameStatus(userId, tenantId) }
      : null,
  );
  const refresh = useCallback(async () => {
    if (!required || !userId || tenantContext?.loading) {
      setState(null);
      return;
    }
    const result = await fetchRealnameStatus(userId, tenantId, true);
    setState({ userId, tenantId, result });
  }, [required, tenantContext?.loading, tenantId, userId]);

  useEffect(() => {
    if (!required || !userId || tenantContext?.loading) {
      setState(null);
      return;
    }
    let active = true;
    const cached = getCachedRealnameStatus(userId, tenantId);
    setState({ userId, tenantId, result: cached });
    if (cached !== undefined && isCachedRealnameStatusFresh(userId, tenantId)) {
      return () => {
        active = false;
      };
    }
    fetchRealnameStatus(userId, tenantId, cached !== undefined).then((r) => {
      if (active) setState({ userId, tenantId, result: r });
    });
    return () => {
      active = false;
    };
  }, [required, tenantContext?.loading, tenantId, userId]);

  if (!required || !userId) {
    return {
      loading: false,
      required: false,
      verified: true,
      inheritedFromEnterprise: false,
      managedByEnterpriseOwner: false,
      enterpriseSubjectName: null,
      items: [],
      refresh,
    };
  }
  const result =
    state?.userId === userId && state.tenantId === tenantId
      ? state.result
      : undefined;
  if (tenantContext?.loading || result === undefined) {
    return {
      loading: true,
      required: true,
      verified: false,
      inheritedFromEnterprise: false,
      managedByEnterpriseOwner: false,
      enterpriseSubjectName: null,
      items: null,
      refresh,
    };
  }
  if (result === null) {
    // 查询失败：宽松放行，明细按空展示
    const managedByEnterpriseOwner = Boolean(
      tenantContext?.currentTenant?.type === "enterprise" &&
        tenantContext.currentTenant.role === "member" &&
        tenantContext.currentTenant.ownerUserId !== userId,
    );
    return {
      loading: false,
      required: true,
      verified: true,
      inheritedFromEnterprise: false,
      managedByEnterpriseOwner,
      enterpriseSubjectName:
        tenantContext?.currentTenant?.accountSubjectName?.trim() || null,
      items: [],
      refresh,
    };
  }
  const enterpriseWorkspace =
    result.enterpriseWorkspace?.tenantId === tenantId
      ? result.enterpriseWorkspace
      : null;
  const managedByEnterpriseOwner = Boolean(enterpriseWorkspace?.managedByOwner);
  const inheritedFromEnterprise = Boolean(
    managedByEnterpriseOwner && enterpriseWorkspace?.verified,
  );
  return {
    loading: false,
    required: true,
    verified:
      inheritedFromEnterprise ||
      (!managedByEnterpriseOwner &&
        hasVerifiedVerification(result.items, requiredVerificationType)),
    inheritedFromEnterprise,
    managedByEnterpriseOwner,
    enterpriseSubjectName:
      enterpriseWorkspace?.enterpriseName?.trim()
      || tenantContext?.currentTenant?.accountSubjectName?.trim()
      || null,
    items: result.items,
    refresh,
  };
}
