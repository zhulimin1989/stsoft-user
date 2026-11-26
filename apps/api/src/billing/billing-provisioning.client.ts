import { Injectable } from '@nestjs/common';
import { EnterpriseProofInput, parseEnterpriseProof } from './enterprise-provisioning-proof';
import { EnterpriseSubjectCheck, parseEnterpriseSubjectCheck } from './enterprise-subject-check';
import {
  BillingApiKeyMirrorRequest,
  BillingApiKeyMirrorSummary,
  BillingCodingPlanEntitlementSummary,
  BillingEnterpriseOwnerTransferRequest,
  BillingInternalClient,
  BillingProduct,
  BillingUserSnapshot,
  BillingWorkspaceMirrorRequest,
} from './billing-internal.client';

@Injectable()
export class BillingProvisioningClient {
  constructor(private readonly internal: BillingInternalClient) {}

  getDefaultProduct(params: {
    billingMode: 'SUBSCRIPTION' | 'PAY_AS_YOU_GO' | 'CODING_PLAN';
    productId?: string;
    productSlug?: string;
  }): Promise<BillingProduct> {
    return this.internal.request('GET', '/products/default', params);
  }

  ensureDefaultFreePlan(
    userId: string,
    source: 'register_free' | 'auto_free' = 'register_free',
    user?: BillingUserSnapshot,
  ) {
    return this.internal.request(
      'POST',
      `/users/${encodeURIComponent(userId)}/ensure-default-free-plan`,
      undefined,
      { source, user },
    );
  }

  attribute(input: {
    inviteeUserId: string;
    referralCode?: string | null;
    inviteeIp?: string | null;
    deviceId?: string | null;
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
    utmTerm?: string | null;
    landingUrl?: string | null;
    capturedAt?: string | Date | null;
    referrer?: string | null;
    analyticsConsent?: boolean | null;
    analyticsClientId?: string | null;
    user?: BillingUserSnapshot;
  }) {
    return this.internal.request(
      'POST',
      '/referrals/attribute',
      undefined,
      {
        userId: input.inviteeUserId,
        referralCode: input.referralCode ?? null,
        inviteeIp: input.inviteeIp ?? null,
        deviceId: input.deviceId ?? null,
        utmSource: input.utmSource ?? null,
        utmMedium: input.utmMedium ?? null,
        utmCampaign: input.utmCampaign ?? null,
        utmContent: input.utmContent ?? null,
        utmTerm: input.utmTerm ?? null,
        landingUrl: input.landingUrl ?? null,
        capturedAt: input.capturedAt ?? null,
        referrer: input.referrer ?? null,
        analyticsConsent: input.analyticsConsent ?? false,
        analyticsClientId: input.analyticsClientId ?? null,
        user: input.user,
      },
    );
  }

  recordReferralClick(input: {
    referralCode?: string | null;
    visitorKey?: string | null;
    inviteeIp?: string | null;
    referrer?: string | null;
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
  }) {
    return this.internal.request('POST', '/referrals/click', undefined, {
      referralCode: input.referralCode ?? null,
      visitorKey: input.visitorKey ?? null,
      inviteeIp: input.inviteeIp ?? null,
      referrer: input.referrer ?? null,
      utmSource: input.utmSource ?? null,
      utmMedium: input.utmMedium ?? null,
      utmCampaign: input.utmCampaign ?? null,
      utmContent: input.utmContent ?? null,
    });
  }

  mirrorWorkspace(body: BillingWorkspaceMirrorRequest) {
    return this.internal.request('POST', '/workspaces/mirror', undefined, body);
  }

  transferEnterpriseOwner(
    billingAccountId: string,
    body: BillingEnterpriseOwnerTransferRequest,
  ) {
    return this.internal.request(
      'POST',
      `/enterprise-accounts/${encodeURIComponent(billingAccountId)}/transfer-owner`,
      undefined,
      body,
    );
  }

  mirrorUser(userId: string, body: BillingUserSnapshot) {
    return this.internal.request(
      'PUT',
      `/users/${encodeURIComponent(userId)}/mirror`,
      undefined,
      { ...body, id: userId },
    );
  }

  mirrorApiKey(body: BillingApiKeyMirrorRequest) {
    return this.internal.request(
      'PUT',
      `/api-keys/${encodeURIComponent(body.id)}/mirror`,
      undefined,
      body,
    );
  }

  listApiKeyMirrors(params: {
    userId?: string;
    tenantId?: string | null;
    productId?: string | null;
    apiKeyIds?: string[];
  }): Promise<BillingApiKeyMirrorSummary[]> {
    return this.internal.request('GET', '/api-keys/mirror', {
      userId: params.userId,
      tenantId: params.tenantId ?? undefined,
      productId: params.productId ?? undefined,
      apiKeyIds: params.apiKeyIds?.join(',') || undefined,
    });
  }

  revokeApiKey(id: string) {
    return this.internal.request('DELETE', `/api-keys/${encodeURIComponent(id)}/mirror`);
  }

  getCodingPlanEntitlement(
    id: string,
    params: { userId?: string; productId?: string | null } = {},
  ): Promise<BillingCodingPlanEntitlementSummary> {
    return this.internal.request('GET', `/coding-plan/entitlements/${encodeURIComponent(id)}`, {
      userId: params.userId,
      productId: params.productId ?? undefined,
    });
  }

  getApiKeySpend(apiKeyIds: string[]) {
    return this.internal.request('POST', '/api-keys/spend', undefined, { apiKeyIds });
  }

  listPaygModelPricing(productId: string) {
    return this.internal.request('GET', '/payg-model-pricing', { productId });
  }

  listModelPricing() {
    return this.internal.request('GET', '/model-pricing');
  }
}

// ============================================================================
// 企业账户 internal 方法（M0 §10.2.3）。走 billing 内部 admin 前缀 /internal/billing/admin，
// 由 BillingInternalClient 统一带 x-internal-caller: user-api + x-internal-token(USER_TO_BILLING_TOKEN)
// + x-billing-api-version。所有写方法带 idempotencyKey（对齐 admin e1ff63f 幂等键透传约定）。
// ============================================================================

export interface CreateEnterpriseAccountRequest {
  userId: string;
  tenantId: string;
  verificationId: string;
  enterpriseName: string;
  uscc: string;
  verifiedAt: string | Date;
  idempotencyKey: string;
}

export interface EnterpriseAccountResult {
  id: string;
  type: string;
  ownerUserId?: string;
  walletCreated?: boolean;
  ownerMemberCreated?: boolean;
  attached?: boolean;
  idempotent?: boolean;
}

export interface UpsertEnterpriseOwnerMemberRequest {
  userId: string;
  idempotencyKey: string;
}

export interface AttachEnterpriseTenantRequest {
  tenantId: string;
  userId: string;
  idempotencyKey: string;
}

export interface VoidEnterpriseProvisioningRequest {
  verificationId: string;
  reason: string;
}

export interface VoidEnterpriseProvisioningResult {
  accountCount: number;
  accounts: Array<{
    accountId: string;
    detachedTenantIds: string[];
    deactivatedMemberCount: number;
    accountStatus: string;
    /** 负余额账户保持 active、转人工：不 suspend，但仍被 quarantine 挡住后续开通类写入。 */
    pendingManual: boolean;
  }>;
}

export interface EnterpriseProvisioningReconcileResult {
  /** verification 级事实：区分「零账户但已回收」与「零账户且从未开通」的唯一手段。 */
  tombstoned: boolean;
  tombstonedAt: string | null;
  accountCount: number;
  accounts: Array<{
    accountId: string;
    status: string;
    deletedAt: string | null;
    quarantinedAt: string | null;
    tenantBindingCleared: boolean;
    activeMemberCount: number;
    balanceUsd: string | null;
  }>;
  aggregate: {
    allBindingsCleared: boolean;
    totalActiveMembers: number;
    anyAccountActive: boolean;
    anyAccountSuspended: boolean;
    anyAccountQuarantined: boolean;
    minBalanceUsd: string | null;
  };
}

@Injectable()
export class BillingEnterpriseAccountClient {
  constructor(private readonly internal: BillingInternalClient) {}
  async provisioningProof(input: EnterpriseProofInput) {
    return parseEnterpriseProof(await this.internal.request('POST', '/enterprise-accounts/provisioning-proof', undefined, input), input);
  }

  async checkEnterpriseSubject(uscc: string): Promise<EnterpriseSubjectCheck> {
    if (!/^[0-9A-HJ-NP-RTUWXY]{18}$/.test(uscc)) throw new Error('Canonical USCC required');
    const result = await this.internal.request('POST', '/enterprise-accounts/subject-check', undefined, { uscc });
    return parseEnterpriseSubjectCheck(result, uscc);
  }

  createEnterpriseAccount(body: CreateEnterpriseAccountRequest): Promise<EnterpriseAccountResult> {
    return this.internal.request('POST', '/enterprise-accounts', undefined, {
      ...body,
      verifiedAt:
        body.verifiedAt instanceof Date ? body.verifiedAt.toISOString() : body.verifiedAt,
    });
  }

  upsertEnterpriseAccountOwnerMember(
    accountId: string,
    body: UpsertEnterpriseOwnerMemberRequest,
  ): Promise<EnterpriseAccountResult> {
    return this.internal.request(
      'POST',
      `/enterprise-accounts/${encodeURIComponent(accountId)}/owner-members`,
      undefined,
      body,
    );
  }

  attachEnterpriseTenant(
    accountId: string,
    body: AttachEnterpriseTenantRequest,
  ): Promise<EnterpriseAccountResult> {
    return this.internal.request(
      'POST',
      `/enterprise-accounts/${encodeURIComponent(accountId)}/attach-tenant`,
      undefined,
      body,
    );
  }

  /**
   * 从企业账户解绑单个 tenant（attach 的逆操作）。Billing 若尚未部署该路由，调用方应 catch 后降级。
   */
  detachEnterpriseTenant(
    accountId: string,
    body: AttachEnterpriseTenantRequest,
  ): Promise<EnterpriseAccountResult> {
    return this.internal.request(
      'POST',
      `/enterprise-accounts/${encodeURIComponent(accountId)}/detach-tenant`,
      undefined,
      body,
    );
  }

  /**
   * 议题二批一：企业开通的**复合回收**（唯一写入口，按 verificationId 聚合）。
   * 不按 accountId 寻址 —— 批一恰恰要覆盖「回执丢失、billingAccountId 为空」
   * 与「同一 verificationId 多个账户」两种情形。
   * 幂等性由 billing 侧资源状态的条件更新天然保证；**返回的变更计数在重放时为 0，
   * 调用方不得依赖计数做判定**。
   */
  voidEnterpriseProvisioning(
    body: VoidEnterpriseProvisioningRequest,
  ): Promise<VoidEnterpriseProvisioningResult> {
    // ⚠️ 单独放宽超时（评审 P1）：billing 侧回收事务是 timeout=60s + maxWait=10s，
    // 而内部调用默认超时只有 10s ⇒ 客户端 10s 就 abort 抛 502，**而 billing 仍在跑并会提交**。
    // 稍具规模的回收（多账户×多 tenant×多 key）会每次都给运营报错，没有一次成功路径。
    //
    // 钉死这条不等式：maxWait(10s) + transaction(60s) + 网络余量 < HTTP(90s) < 执行租约(120s)。
    // 不放大全局 INTERNAL_SERVICE_TIMEOUT_MS —— 那会让所有内部调用一起变慢失败。
    return this.internal.request(
      'POST', '/enterprise-accounts/void-provisioning', undefined, body,
      VOID_PROVISIONING_TIMEOUT_MS,
    );
  }

  /** 议题二批一：只读核账（重提守卫用）。`tombstoned` 独立于账户数返回。 */
  reconcileEnterpriseProvisioning(
    verificationId: string,
  ): Promise<EnterpriseProvisioningReconcileResult> {
    return this.internal.request(
      'GET',
      `/enterprise-accounts/reconcile?verificationId=${encodeURIComponent(verificationId)}`,
    );
  }
}

/**
 * 复合回收的 HTTP 超时。
 *
 * 必须满足：billing 事务上界(70s) < 本值 < user 侧执行租约(120s)。
 * 下界保证原请求能等到 billing 提交；上界保证不会在租约到期后还占着一个在跑的请求。
 */
const VOID_PROVISIONING_TIMEOUT_MS = 90_000;

export type {
  BillingApiKeyMirrorRequest,
  BillingApiKeyMirrorSummary,
  BillingCodingPlanEntitlementSummary,
  BillingEnterpriseOwnerTransferRequest,
  BillingProduct,
  BillingUserSnapshot,
  BillingWorkspaceMirrorRequest,
};
