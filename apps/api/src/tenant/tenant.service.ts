import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  createTenantSchema,
  InviteMemberResult,
  inviteMemberSchema,
  maskMainlandPhonesInText,
  MemberRole,
  MemberStatus,
  normalizeMainlandPhone,
  Tenant,
  TenantContext,
  TenantRole,
  updateTenantMemberSchema,
  updateTenantSchema,
  WorkspaceMember,
} from '@ruidong/shared';
import { BillingAccountClient, type BillingWorkspaceBalance } from '../billing/billing-account.client';
import {
  BillingEnterpriseAccountClient,
  BillingProvisioningClient,
} from '../billing/billing-provisioning.client';
import type { BillingWorkspaceMirrorRequest } from '../billing/billing-internal.client';
import { RedisService } from '../redis/redis.service';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { TenantRepository } from './tenant.repository';
import { WorkspaceMirrorOutboxService } from './workspace-mirror-outbox.service';

type TenantRow = Awaited<ReturnType<TenantRepository['findPersonalTenant']>>;
type TenantMembership = Awaited<ReturnType<TenantRepository['listMemberships']>>[number];
type TenantMemberRow = Awaited<ReturnType<TenantRepository['listMembers']>>[number];
type TenantInviteRow = Awaited<ReturnType<TenantRepository['listPendingInvites']>>[number];
type PendingInviteWithTenant = Awaited<
  ReturnType<TenantRepository['findPendingInvitesByVerifiedContacts']>
>[number];
type WorkspaceReportRow = Awaited<ReturnType<TenantRepository['listWorkspaceReports']>>[number];
type RemovedMemberApiKey = NonNullable<
  Awaited<ReturnType<TenantRepository['removeMemberAndSoftDeleteApiKeys']>>
>[number];
type SuspendedMemberApiKey = NonNullable<
  Awaited<ReturnType<TenantRepository['updateMemberAsCurrentOwner']>>
>['suspendedKeys'][number];
type TenantInviteContact =
  | { email: string; phone?: never }
  | { email?: never; phone: string };

const SUPPORTED_TENANT_ROLES = new Set<TenantRole>(['owner', 'member']);
const OWNER_ROLES: TenantRole[] = ['owner'];
const CURRENCY_SYMBOLS: Record<string, string> = {
  cny: '¥',
  eur: '€',
  gbp: '£',
  hkd: 'HK$',
  jpy: '¥',
  sgd: 'S$',
  usd: '$',
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isUniqueConstraintError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'P2002';
}

function normalizeCurrencyCode(value: string | null | undefined): string | undefined {
  const normalized = String(value ?? '').trim().toLowerCase();
  return /^[a-z]{3}$/.test(normalized) ? normalized : undefined;
}

function resolvePlatformCurrencySymbol(currency: string): string {
  return CURRENCY_SYMBOLS[currency] ?? `${currency.toUpperCase()} `;
}

function formatPlatformCurrencyAmount(amount: number, currency: string, symbol?: string | null): string {
  const prefix = symbol || resolvePlatformCurrencySymbol(currency);
  return `${prefix}${amount.toFixed(2)}`;
}

export interface WorkspaceReport {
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

@Injectable()
export class TenantService {
  private readonly logger = new Logger(TenantService.name);

  constructor(
    private readonly repo: TenantRepository,
    private readonly runtimeConfig: RuntimeConfigService,
    private readonly phoneLookup: PhoneLookupService,
    @Optional() private readonly billingAccount?: BillingAccountClient,
    @Optional() private readonly billingProvisioning?: BillingProvisioningClient,
    @Optional() private readonly billingEnterprise?: BillingEnterpriseAccountClient,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly workspaceMirrorOutbox?: WorkspaceMirrorOutboxService,
  ) {}

  async ensurePersonalTenantForUser(userOrId: string | {
    id: string;
    email?: string | null;
    phone?: string | null;
    nickname?: string | null;
    isActive?: boolean | null;
    updatedAt?: Date | string | null;
    currentTenantId?: string | null;
  }) {
    const user = typeof userOrId === 'string'
      ? await this.repo.findUserById(userOrId)
      : userOrId;
    if (!user?.id) return null;

    const existing = await this.repo.findPersonalTenant(user.id);
    if (existing) {
      if (!user.currentTenantId) {
        await this.repo.setCurrentTenant(user.id, existing.id);
      }
      this.mirrorWorkspaceToBillingInBackground(user, existing, {
        userId: user.id,
        role: 'owner',
        status: 'active',
      });
      return existing;
    }
    const tenant = await this.repo.createPersonalTenant(user);
    await this.mirrorWorkspaceToBilling(user, tenant, {
      userId: user.id,
      role: 'owner',
      status: 'active',
    });
    return tenant;
  }

  async getContext(userId: string, requestedTenantId?: string | null): Promise<TenantContext> {
    const user = await this.repo.findUserById(userId);
    if (!user) throw new NotFoundException('用户不存在');

    await this.ensurePersonalTenantForUser(user);
    const memberships = await this.repo.listMemberships(userId);
    if (memberships.length === 0) {
      throw new NotFoundException('没有可用团队');
    }

    const requested = requestedTenantId
      ? memberships.find((m) => m.tenantId === requestedTenantId)
      : null;
    if (requestedTenantId && !requested) {
      throw new ForbiddenException('无权访问该团队');
    }
    const currentMembership = memberships.find((m) => m.tenantId === user.currentTenantId);
    const personalMembership =
      memberships.find((m) => m.tenant.type === 'personal')
      ?? memberships.find((m) => m.tenant.type !== 'enterprise')
      ?? null;
    const current = requested
      ?? currentMembership
      ?? personalMembership
      ?? memberships[0];
    const serializedTenants = memberships.map((membership) =>
      this.toTenant(membership.tenant, membership, userId),
    );
    const billingIds = serializedTenants
      .map((tenant) => tenant.billingAccountId)
      .filter((id): id is string => Boolean(id));
    const [subjectNames, rootTenantIds] = await Promise.all([
      this.repo.resolveEnterpriseSubjectNames(billingIds),
      this.repo.resolveEnterpriseRootTenantIds(billingIds),
    ]);
    for (const tenant of serializedTenants) {
      if (tenant.type !== 'enterprise' || !tenant.billingAccountId) continue;
      const subjectName = subjectNames.get(tenant.billingAccountId);
      if (subjectName) tenant.accountSubjectName = subjectName;
      const rootId = rootTenantIds.get(tenant.billingAccountId);
      if (rootId) tenant.enterpriseRootTenantId = rootId;
    }
    const currentRole = this.requireTenantRole(current.role);

    if (user.currentTenantId !== current.tenantId) {
      await this.repo.setCurrentTenant(userId, current.tenantId);
    }
    this.mirrorWorkspaceToBillingInBackground(user, current.tenant, {
      userId,
      role: currentRole,
      status: current.status,
    });

    const currentTenant =
      serializedTenants.find((tenant) => tenant.id === current.tenantId)
      ?? this.toTenant(current.tenant, current, userId);

    return {
      user: this.toUser(user),
      currentTenant,
      tenants: serializedTenants,
    };
  }

  async resolveCurrentTenant(userId: string, requestedTenantId?: string | null): Promise<Tenant> {
    const context = await this.getContext(userId, requestedTenantId);
    return context.currentTenant;
  }

  async assertTenantAccess(
    userId: string,
    tenantId: string,
    allowedRoles?: TenantRole[],
  ) {
    const membership = await this.repo.findMembership(tenantId, userId);
    if (!membership || membership.status !== 'active' || membership.tenant.status !== 'active') {
      throw new ForbiddenException('无权访问该团队');
    }
    if (!SUPPORTED_TENANT_ROLES.has(membership.role as TenantRole)) {
      throw new ForbiddenException('工作区角色数据异常，请联系管理员处理');
    }
    if (
      (membership.role === 'owner' && membership.tenant.ownerUserId !== userId) ||
      (membership.role !== 'owner' && membership.tenant.ownerUserId === userId)
    ) {
      throw new ForbiddenException('工作区管理员归属数据异常，请联系管理员处理');
    }
    if (allowedRoles?.length && !allowedRoles.includes(membership.role as TenantRole)) {
      throw new ForbiddenException('当前角色无权执行该操作');
    }
    return membership;
  }

  async createTenant(
    userId: string,
    body: unknown,
    requestedTenantId?: string | null,
  ): Promise<Tenant> {
    const parsed = createTenantSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    const currentTenant = await this.resolveCurrentTenant(userId, requestedTenantId);

    if (currentTenant.type === 'enterprise') {
      return this.createEnterpriseWorkspaceUnderSubject(userId, currentTenant, parsed.data);
    }

    if (parsed.data.type === 'enterprise') {
      throw new BadRequestException('企业工作区只能通过企业认证开通');
    }
    const tenant = await this.repo.createTenant({
      ownerUserId: userId,
      name: parsed.data.name,
      slug: parsed.data.slug ?? null,
      type: parsed.data.type,
    }).catch((err: unknown) => {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException('团队 slug 已存在');
      }
      throw err;
    });
    const user = await this.repo.findUserById(userId);
    if (user) {
      await this.mirrorWorkspaceToBilling(user, tenant, {
        userId,
        role: 'owner',
        status: 'active',
      });
    }
    return this.toTenant(tenant);
  }

  private async createEnterpriseWorkspaceUnderSubject(
    userId: string,
    currentTenant: Tenant,
    input: { name: string; slug?: string },
  ): Promise<Tenant> {
    if (currentTenant.role !== 'owner') {
      throw new ForbiddenException('仅企业管理员可创建工作区');
    }

    const billingAccountId = await this.repo.findEnterpriseBillingAccountId(currentTenant.id);
    if (!billingAccountId) {
      throw new BadRequestException('当前企业账户状态异常，暂时无法创建新的工作区。请联系管理员恢复账户状态后再试。');
    }

    const provisioning = await this.repo.findActiveEnterpriseProvisioningByBillingAccountId(
      billingAccountId,
    );
    if (!provisioning?.verificationId || !provisioning.tenantId) {
      throw new BadRequestException('当前企业账户状态异常，暂时无法创建新的工作区。请联系管理员恢复账户状态后再试。');
    }
    if (currentTenant.id !== provisioning.tenantId) {
      throw new BadRequestException('请先切换到企业开通主区再创建部门工作区');
    }

    if (!this.billingEnterprise) {
      throw new ServiceUnavailableException('企业计费服务未配置，无法创建企业工作区');
    }

    try {
      const recon = await this.billingEnterprise.reconcileEnterpriseProvisioning(
        provisioning.verificationId,
      );
      if (
        !recon.aggregate.anyAccountActive
        || recon.aggregate.anyAccountSuspended
        || recon.aggregate.anyAccountQuarantined
      ) {
        throw new BadRequestException(
          '当前企业账户状态异常，暂时无法创建新的工作区。请联系管理员恢复账户状态后再试。',
        );
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      this.logger.warn(
        `enterprise account reconcile failed before create billingAccount=${billingAccountId}: ${(err as Error).message}`,
      );
      throw new ServiceUnavailableException('暂时无法校验企业账户状态，请稍后再试');
    }

    const name = input.name.trim();
    const duplicate = await this.repo.findActiveEnterpriseTenantByName(billingAccountId, name);
    if (duplicate) {
      throw new ConflictException('同一企业下已存在同名工作区');
    }

    // Q8-A：忽略客户端自定义 slug，强制 enterprise-ws-*，避免撞上主区形态。
    const slug = `enterprise-ws-${randomUUID().replace(/-/g, '').slice(0, 12)}`;

    const user = await this.repo.findUserById(userId);
    if (!user) {
      throw new NotFoundException('用户不存在');
    }

    const tenant = await this.repo.createTenant({
      ownerUserId: userId,
      name,
      slug,
      type: 'enterprise',
      billingAccountId,
    }).catch((err: unknown) => {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException('团队 slug 已存在');
      }
      throw err;
    });

    // Billing attach requires the workspace to already exist in billing (owner check).
    // Mirror first (enterprise special-case: no personal account binding), then attach.
    // Product: department workspace under the enterprise subject; persisted type stays enterprise
    // so Billing subject integrity (enterprise tenant ↔ enterprise account) holds.
    if (!this.billingProvisioning) {
      await this.repo.softDeleteTenantForFailedCreate(tenant.id, userId).catch(() => undefined);
      throw new ServiceUnavailableException('企业计费服务未配置，无法创建企业工作区');
    }
    try {
      await this.billingProvisioning.mirrorWorkspace({
        user: {
          id: user.id,
          email: user.email ?? null,
          phone: user.phone ?? null,
          nickname: user.nickname ?? null,
          isActive: user.isActive ?? true,
        },
        tenant: {
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          type: 'enterprise',
          status: tenant.status,
          ownerUserId: tenant.ownerUserId,
        },
        membership: { userId, role: 'owner', status: 'active' },
      });
      await this.billingEnterprise.attachEnterpriseTenant(billingAccountId, {
        tenantId: tenant.id,
        userId,
        idempotencyKey: `ent-attach-ws:${tenant.id}`,
      });
    } catch (err) {
      this.logger.warn(
        `enterprise workspace bind failed tenant=${tenant.id} account=${billingAccountId}: ${(err as Error).message}`,
      );
      await this.repo.softDeleteTenantForFailedCreate(tenant.id, userId).catch((cleanupErr) => {
        this.logger.error(
          `failed to rollback enterprise workspace after bind failure tenant=${tenant.id}: ${(cleanupErr as Error).message}`,
        );
      });
      throw new BadRequestException(
        '当前企业账户状态异常，暂时无法创建新的工作区。请联系管理员恢复账户状态后再试。',
      );
    }

    return this.toTenant(tenant, { role: 'owner', status: 'active' }, userId);
  }

  async switchTenant(userId: string, tenantId: string): Promise<TenantContext> {
    await this.assertTenantAccess(userId, tenantId);
    await this.repo.setCurrentTenant(userId, tenantId);
    return this.getContext(userId, tenantId);
  }

  async updateTenant(userId: string, tenantId: string, body: unknown): Promise<Tenant> {
    const parsed = updateTenantSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    await this.assertTenantAccess(userId, tenantId, OWNER_ROLES);

    const nextName = parsed.data.name?.trim();
    if (nextName) {
      const billingAccountId = await this.repo.findEnterpriseBillingAccountId(tenantId);
      if (billingAccountId) {
        const duplicate = await this.repo.findActiveEnterpriseTenantByName(
          billingAccountId,
          nextName,
          tenantId,
        );
        if (duplicate) {
          throw new ConflictException('同一企业下已存在同名工作区');
        }
      }
      parsed.data.name = nextName;
    }

    const tenant = await this.repo.updateTenantAsCurrentOwner(tenantId, userId, parsed.data);
    if (!tenant) {
      throw new ConflictException('工作区管理员已发生变化，请刷新后重试');
    }
    return this.toTenant(tenant);
  }

  async deleteTenant(userId: string, tenantId: string): Promise<void> {
    const membership = await this.assertTenantAccess(userId, tenantId, ['owner']);
    if (membership.tenant.type === 'personal') {
      throw new BadRequestException('个人 Workspace 不能删除');
    }

    if (await this.isEnterpriseRootTenant(membership.tenant)) {
      throw new BadRequestException('企业开通主区不能删除，如需交接请转让企业管理员');
    }

    const [blockers, billingBalance] = await Promise.all([
      this.repo.getTenantDeletionBlockers(tenantId),
      this.getRequiredBillingWorkspaceBalance(tenantId),
    ]);
    const reasons: string[] = [];
    if (blockers.apiKeyCount > 0) {
      reasons.push(`还有 ${blockers.apiKeyCount} 个 API Key`);
    }
    if (billingBalance.balanceCents > 0) {
      const billingCurrency = normalizeCurrencyCode(
        billingBalance.currency ?? billingBalance.currencyCode,
      );
      const deploymentCurrency = billingCurrency ?? normalizeCurrencyCode(
        (await this.runtimeConfig.getPlatformConfig()).currency,
      );
      if (!deploymentCurrency) {
        this.logger.error('deployment currency unavailable while formatting workspace balance');
        throw new BadRequestException('暂时无法验证 Workspace 余额，请稍后再试');
      }
      reasons.push(
        `还有余额 ${formatPlatformCurrencyAmount(
          billingBalance.balanceCents / 100,
          deploymentCurrency,
          billingBalance.currencySymbol,
        )}`,
      );
    }
    if (reasons.length > 0) {
      throw new BadRequestException(
        `不能删除该 Workspace：${reasons.join('，')}。请先删除 API Key 并处理余额。`,
      );
    }

    if (membership.tenant.type === 'enterprise' && this.billingEnterprise) {
      const billingAccountId = await this.repo.findEnterpriseBillingAccountId(tenantId);
      if (billingAccountId) {
        try {
          await this.billingEnterprise.detachEnterpriseTenant(billingAccountId, {
            tenantId,
            userId,
            idempotencyKey: `ent-detach-ws:${tenantId}`,
          });
        } catch (err) {
          this.logger.warn(
            `enterprise workspace detach failed before delete tenant=${tenantId} account=${billingAccountId}: ${(err as Error).message}`,
          );
        }
      }
    }

    const deleted = await this.repo.softDeleteTenant(tenantId, userId);
    if (!deleted) {
      throw new ConflictException('工作区管理员已发生变化，请刷新后重试');
    }
  }

  async listMembers(userId: string, requestedTenantId?: string | null): Promise<WorkspaceMember[]> {
    const tenant = await this.resolveCurrentTenant(userId, requestedTenantId);
    await this.assertTenantAccess(userId, tenant.id);
    const [members, pendingInvites] = await Promise.all([
      this.repo.listMembers(tenant.id),
      this.repo.listPendingInvites(tenant.id),
    ]);
    return [
      ...members.map((member) => this.toWorkspaceMember(member)),
      ...pendingInvites.map((invite) => this.toPendingWorkspaceMember(invite)),
    ];
  }

  async getWorkspaceReports(
    userId: string,
    requestedTenantId?: string | null,
  ): Promise<WorkspaceReport[]> {
    const context = await this.getContext(userId, requestedTenantId);
    const subjectTenants = context.tenants.filter((tenant) =>
      this.belongsToCurrentSubject(tenant, context.currentTenant),
    );
    const tenantIds = subjectTenants.map((tenant) => tenant.id);
    const [reports, balances] = await Promise.all([
      this.repo.listWorkspaceReports(tenantIds),
      this.getBillingWorkspaceBalances(tenantIds),
    ]);
    const reportByTenant = new Map(reports.map((report) => [report.tenantId, report]));
    const balanceByTenant = new Map(balances.map((balance) => [balance.tenantId, balance]));

    return subjectTenants.map((tenant) => {
      const report = reportByTenant.get(tenant.id);
      return this.toWorkspaceReport(tenant.id, report, balanceByTenant.get(tenant.id));
    });
  }

  async updateWorkspaceAllowance(
    userId: string,
    tenantId: string,
    body: unknown,
  ): Promise<WorkspaceReport> {
    await this.assertTenantAccess(userId, tenantId, OWNER_ROLES);
    const allowanceCents = this.parseAllowanceCents(body);
    if (!this.billingAccount) {
      throw new BadRequestException('billing service client is not configured');
    }

    const balance = await this.billingAccount.updateWorkspaceAllowance(
      tenantId,
      allowanceCents,
    ) as BillingWorkspaceBalance;
    const report = await this.repo.listWorkspaceReports([tenantId])
      .then((rows) => rows[0]);
    return this.toWorkspaceReport(tenantId, report, balance);
  }

  async inviteMember(
    userId: string,
    body: unknown,
    requestedTenantId?: string | null,
  ): Promise<InviteMemberResult> {
    const parsed = inviteMemberSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    const email = parsed.data.email ? normalizeEmail(parsed.data.email) : undefined;
    const phone = parsed.data.phone;
    if (phone) {
      if (!this.runtimeConfig.phoneMemberInvitesEnabled()) {
        throw new BadRequestException('手机号邀请功能尚未开放');
      }
      if ((await this.runtimeConfig.getPlatformConfig()).region !== 'domestic') {
        throw new BadRequestException('海外站仅支持通过邮箱邀请成员');
      }
    }
    const contact: TenantInviteContact = email ? { email } : { phone: phone! };
    const displayName = this.normalizeDisplayName(parsed.data.displayName);
    const tenant = await this.resolveCurrentTenant(userId, requestedTenantId);
    await this.assertTenantAccess(userId, tenant.id, OWNER_ROLES);

    const actor = await this.repo.findUserById(userId);
    const isSelfInvite = email
      ? !!actor?.email && normalizeEmail(actor.email) === email
      : this.phoneLookup.keyForStoredPhone(actor?.phone)
        === this.phoneLookup.keyFor(phone);
    if (isSelfInvite) {
      throw new BadRequestException('不能邀请自己');
    }

    const findTargetUser = () => email
      ? this.repo.findUserByEmail(email)
      : this.repo.findUserByPhone(phone!);
    const targetUser = await findTargetUser();
    const existing = targetUser
      ? await this.repo.findMemberByTenantAndUser(tenant.id, targetUser.id)
      : null;
    if (existing?.status === 'active') {
      throw new BadRequestException('该用户已是团队成员');
    }

    const pendingInviteData = {
      role: parsed.data.role,
      invitedByUserId: userId,
      displayName,
    };
    let invite = await this.createOrRefreshPendingInvite(
      tenant.id,
      contact,
      pendingInviteData,
    );
    if (!invite) {
      // A verified login may have claimed the pending row while this request was
      // refreshing it. Observe the committed membership before creating a new row.
      const concurrentTarget = await findTargetUser();
      const concurrentMember = concurrentTarget
        ? await this.repo.findMemberByTenantAndUser(tenant.id, concurrentTarget.id)
        : null;
      if (concurrentMember?.status === 'active') {
        return {
          member: this.toWorkspaceMember(concurrentMember),
          accepted: true,
          requiresRegistration: false,
        };
      }
      invite = await this.createOrRefreshPendingInvite(
        tenant.id,
        contact,
        pendingInviteData,
      );
      if (!invite) {
        throw new ConflictException('邀请状态已发生变化，请刷新后重试');
      }
    }

    // Preserve the existing invitation contract: a contact already owned by a
    // usable platform account joins immediately; only unknown contacts remain
    // pending. The repository re-validates the invite contact and owner under a
    // tenant row lock before activating the membership.
    if (targetUser?.isActive && !targetUser.deletedAt) {
      const membership = {
        userId: targetUser.id,
        role: parsed.data.role,
        status: 'active',
      };
      const mirrorPayload = this.buildWorkspaceMirrorPayload(
        targetUser,
        tenant,
        membership,
      );
      const outboxJob = this.workspaceMirrorOutbox?.buildCreateData(mirrorPayload);
      const member = await this.repo.activateInvitedMember({
        tenantId: tenant.id,
        userId: targetUser.id,
        expectedOwnerUserId: userId,
        setCurrentTenant: true,
        pendingInviteId: invite.id,
        workspaceMirrorOutbox: outboxJob,
      });
      if (member) {
        if (outboxJob) {
          this.processWorkspaceMirrorOutboxInBackground();
        } else {
          await this.mirrorWorkspacePayloadToBilling(mirrorPayload);
        }
        return {
          member: this.toWorkspaceMember(member),
          accepted: true,
          requiresRegistration: false,
        };
      }

      const concurrentMember = await this.repo.findMemberByTenantAndUser(
        tenant.id,
        targetUser.id,
      );
      if (concurrentMember?.status === 'active') {
        return {
          member: this.toWorkspaceMember(concurrentMember),
          accepted: true,
          requiresRegistration: false,
        };
      }
      throw new ConflictException('邀请状态已发生变化，请刷新后重试');
    }

    return {
      member: this.toPendingWorkspaceMember(invite),
      accepted: false,
      requiresRegistration: !targetUser,
    };
  }

  async updateMember(
    userId: string,
    memberId: string,
    body: unknown,
    requestedTenantId?: string | null,
  ): Promise<WorkspaceMember> {
    const parsed = updateTenantMemberSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    const tenant = await this.resolveCurrentTenant(userId, requestedTenantId);
    await this.assertTenantAccess(userId, tenant.id, OWNER_ROLES);
    const target = await this.repo.findMemberById(tenant.id, memberId);
    if (!target) throw new NotFoundException('成员不存在');
    if (target.userId === tenant.ownerUserId || target.role === 'owner') {
      throw new BadRequestException('工作区管理员不能被降级或停用');
    }
    const payload = this.buildWorkspaceMirrorPayload(
      target.user,
      tenant,
      {
        userId: target.userId,
        role: parsed.data.role ?? target.role,
        status: parsed.data.status ?? target.status,
      },
    );
    const outboxJob = this.workspaceMirrorOutbox?.buildCreateData(
      payload,
      'workspace_member.updated',
    );
    const result = await this.repo.updateMemberAsCurrentOwner(
      memberId,
      tenant.id,
      userId,
      parsed.data,
      outboxJob,
    );
    if (!result) {
      throw new ConflictException('企业管理员或成员角色已发生变化，请刷新后重试');
    }
    await this.clearMemberApiKeyCaches(result.suspendedKeys);
    if (outboxJob) {
      this.processWorkspaceMirrorOutboxInBackground();
    } else {
      await this.mirrorWorkspacePayloadToBilling(payload);
    }
    return this.toWorkspaceMember(result.member);
  }

  async transferEnterpriseOwner(
    userId: string,
    memberId: string,
    requestedTenantId?: string | null,
  ): Promise<WorkspaceMember> {
    const tenant = await this.resolveCurrentTenant(userId, requestedTenantId);
    await this.assertTenantAccess(userId, tenant.id, OWNER_ROLES);
    if (tenant.type !== 'enterprise') {
      throw new BadRequestException('只有企业工作区可以转让管理员');
    }
    if (
      !tenant.enterpriseRootTenantId
      || tenant.id !== tenant.enterpriseRootTenantId
    ) {
      throw new BadRequestException('只能在企业开通主区转让管理员');
    }
    if (!this.workspaceMirrorOutbox) {
      throw new ServiceUnavailableException('企业管理员转让服务暂不可用，请稍后重试');
    }

    const result = await this.repo.transferEnterpriseOwner({
      tenantId: tenant.id,
      previousOwnerUserId: userId,
      targetMemberId: memberId,
      buildOutbox: ({ billingAccountId, tenantId, previousOwnerUserId, newOwner }) =>
        this.workspaceMirrorOutbox!.buildEnterpriseOwnerTransferCreateData(
          billingAccountId,
          { tenantId, previousOwnerUserId, newOwner },
        ),
    });

    if (!result.ok) {
      switch (result.reason) {
        case 'TENANT_NOT_FOUND':
          throw new NotFoundException('企业工作区不存在或已停用');
        case 'TENANT_NOT_ENTERPRISE':
          throw new BadRequestException('只有企业工作区可以转让管理员');
        case 'SOURCE_OWNER_STATE_INVALID':
          throw new ConflictException('企业管理员已发生变化，请刷新后重试');
        case 'TARGET_MEMBER_NOT_ELIGIBLE':
          throw new BadRequestException('只能转让给当前企业中的有效普通成员');
        case 'ENTERPRISE_PROVISIONING_NOT_ACTIVE':
          throw new ConflictException('企业账户尚未完成开通，暂不能转让管理员');
        case 'SOURCE_ENTERPRISE_VERIFICATION_INVALID':
          throw new ConflictException('企业认证归属数据异常，请联系管理员处理');
        case 'TARGET_HAS_ENTERPRISE_SUBJECT':
          throw new ConflictException('目标成员已有企业认证主体，暂不能接收该企业');
        case 'TARGET_OWNS_ANOTHER_ENTERPRISE':
          throw new ConflictException('目标成员已是其他企业管理员，暂不能接收该企业');
      }
      throw new ConflictException('企业管理员转让失败，请稍后重试');
    }

    this.processWorkspaceMirrorOutboxInBackground();
    return this.toWorkspaceMember(result.member);
  }

  async removeMember(
    userId: string,
    memberId: string,
    requestedTenantId?: string | null,
  ): Promise<void> {
    const tenant = await this.resolveCurrentTenant(userId, requestedTenantId);
    await this.assertTenantAccess(userId, tenant.id, OWNER_ROLES);
    const target = await this.repo.findMemberById(tenant.id, memberId);
    if (!target) {
      const invite = await this.repo.findPendingInviteByIdAndTenant(memberId, tenant.id);
      if (!invite) throw new NotFoundException('成员不存在');
      const revoked = await this.repo.revokePendingInviteAsCurrentOwner(
        invite.id,
        tenant.id,
        userId,
      );
      if (!revoked) {
        throw new ConflictException('企业管理员或邀请状态已发生变化，请刷新后重试');
      }
      return;
    }
    if (target.userId === tenant.ownerUserId || target.role === 'owner') {
      throw new BadRequestException('工作区管理员不能被移除');
    }
    const payload = this.buildWorkspaceMirrorPayload(
      target.user,
      tenant,
      {
        userId: target.userId,
        role: target.role,
        status: 'inactive',
      },
    );
    const outboxJob = this.workspaceMirrorOutbox?.buildCreateData(
      payload,
      'workspace_member.removed',
    );
    if (!outboxJob) {
      await this.mirrorWorkspacePayloadToBilling(payload);
    }
    const removedKeys = outboxJob
      ? await this.repo.removeMemberAndSoftDeleteApiKeys(
          memberId,
          tenant.id,
          target.userId,
          userId,
          outboxJob,
        )
      : await this.repo.removeMemberAndSoftDeleteApiKeys(
          memberId,
          tenant.id,
          target.userId,
          userId,
        );
    if (!removedKeys) {
      throw new ConflictException('企业管理员或成员角色已发生变化，请刷新后重试');
    }
    if (outboxJob) {
      this.processWorkspaceMirrorOutboxInBackground();
    }
    await this.revokeRemovedMemberApiKeys(removedKeys);
  }

  /**
   * 仅根据身份提供方或 OTP 明确验证过的联系方式认领邀请。联系方式单独传入，
   * 不能从 User 快照推断：历史本地注册允许写入尚未验证的 email/phone。
   */
  async acceptPendingInvitesForUser(verifiedUser: {
    id: string;
    email?: string | null;
    phone?: string | null;
    nickname?: string | null;
    isActive?: boolean | null;
    updatedAt?: Date | string | null;
  }, verifiedContacts: {
    email?: string | null;
    phone?: string | null;
  }): Promise<void> {
    if (!verifiedUser.id || verifiedUser.isActive === false) return;
    const verifiedEmail = verifiedContacts.email && verifiedUser.email
      && normalizeEmail(verifiedContacts.email) === normalizeEmail(verifiedUser.email)
      ? normalizeEmail(verifiedContacts.email)
      : null;
    const normalizedVerifiedPhone = normalizeMainlandPhone(verifiedContacts.phone);
    const verifiedPhone = normalizedVerifiedPhone
      && this.phoneLookup.keyFor(normalizedVerifiedPhone)
        === this.phoneLookup.keyForStoredPhone(verifiedUser.phone)
      ? normalizedVerifiedPhone
      : null;
    if (!verifiedEmail && !verifiedPhone) return;
    const invites = await this.repo.findPendingInvitesByVerifiedContacts({
      email: verifiedEmail,
      phone: verifiedPhone,
    });
    if (invites.some((invite) => invite.role !== 'member')) {
      throw new ConflictException('存在旧版工作区角色邀请，请由管理员撤销后重新邀请');
    }
    let firstAcceptedTenantId: string | null = null;
    let queuedMirror = false;
    for (const invite of invites) {
      if (invite.tenant.ownerUserId === verifiedUser.id) {
        this.logger.warn(
          `revoking invalid owner self-invite invite=${invite.id} tenant=${invite.tenantId} user=${verifiedUser.id}`,
        );
        await this.repo.revokeInvite(invite.id);
        continue;
      }
      const membership = {
        userId: verifiedUser.id,
        role: invite.role,
        status: 'active',
      };
      const mirrorPayload = this.buildWorkspaceMirrorPayload(
        verifiedUser,
        invite.tenant,
        membership,
      );
      const outboxJob = this.workspaceMirrorOutbox?.buildCreateData(mirrorPayload);
      const member = await this.repo.activateInvitedMember({
        tenantId: invite.tenantId,
        userId: verifiedUser.id,
        expectedOwnerUserId: invite.tenant.ownerUserId,
        setCurrentTenant: firstAcceptedTenantId === null,
        pendingInviteId: invite.id,
        workspaceMirrorOutbox: outboxJob,
      });
      if (!member) continue;
      firstAcceptedTenantId ??= invite.tenantId;
      if (outboxJob) {
        queuedMirror = true;
      } else {
        await this.mirrorWorkspacePayloadToBilling(mirrorPayload);
      }
    }
    if (queuedMirror) this.processWorkspaceMirrorOutboxInBackground();
  }

  private toTenant(
    tenant: NonNullable<TenantRow> | TenantMembership['tenant'],
    membership?: Pick<TenantMembership, 'role' | 'status'>,
    memberUserId?: string,
  ): Tenant {
    return {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      type: tenant.type as Tenant['type'],
      status: tenant.status as Tenant['status'],
      ownerUserId: tenant.ownerUserId,
      billingAccountId: 'billingAccountId' in tenant
        ? (tenant.billingAccountId ?? null)
        : null,
      role: membership
        ? this.requireCanonicalTenantRole(memberUserId ?? '', tenant.ownerUserId, membership.role)
        : undefined,
      memberStatus: membership?.status,
      createdAt: tenant.createdAt.toISOString(),
      updatedAt: tenant.updatedAt.toISOString(),
      products: [],
    };
  }

  private toWorkspaceMember(member: TenantMemberRow): WorkspaceMember {
    const maskedPhone = this.phoneLookup.maskStoredPhone(member.user.phone);
    return {
      id: member.id,
      userId: member.userId,
      email: member.user.email ?? '',
      phone: maskedPhone,
      nickname: this.workspaceMemberNickname(
        member.displayName ?? member.user.nickname,
        member.user.email,
        maskedPhone,
      ),
      role: this.toWorkspaceRole(member.role),
      status: member.status === 'active' ? MemberStatus.ACTIVE : MemberStatus.INACTIVE,
      joinedAt: member.joinedAt.toISOString(),
      lastActiveAt: member.user.updatedAt.toISOString(),
    };
  }

  private toPendingWorkspaceMember(invite: TenantInviteRow | PendingInviteWithTenant): WorkspaceMember {
    const emailPrefix = invite.email
      ? this.normalizeDisplayName(invite.email.split('@')[0])
      : null;
    const maskedPhone = invite.phoneMasked ?? null;
    const displayName = this.normalizeDisplayName(invite.displayName);
    const safeDisplayName = displayName ? maskMainlandPhonesInText(displayName) : null;
    const nickname = safeDisplayName
      ?? emailPrefix
      ?? maskedPhone
      ?? 'Pending member';
    return {
      id: invite.id,
      userId: '',
      email: invite.email ?? '',
      phone: maskedPhone,
      nickname,
      role: this.toWorkspaceRole(invite.role),
      status: MemberStatus.PENDING,
      joinedAt: invite.createdAt.toISOString(),
      lastActiveAt: null,
    };
  }

  private belongsToCurrentSubject(tenant: Tenant, currentTenant: Tenant): boolean {
    if (currentTenant.type === 'enterprise') {
      if (!currentTenant.billingAccountId) {
        return tenant.id === currentTenant.id;
      }
      return (
        tenant.type === 'enterprise'
        && tenant.billingAccountId === currentTenant.billingAccountId
      );
    }
    return tenant.type !== 'enterprise';
  }

  private toWorkspaceReport(
    tenantId: string,
    report?: WorkspaceReportRow,
    billingBalance?: BillingWorkspaceBalance,
  ): WorkspaceReport {
    const balanceUsd = billingBalance?.balanceUsd ?? 0;
    const accountBalanceUsd = billingBalance?.accountBalanceUsd ?? balanceUsd;
    const allowanceUsd = billingBalance?.allowanceUsd ?? null;
    const allowanceUsedUsd = billingBalance?.allowanceUsedUsd ?? 0;
    const allowanceRemainingUsd = billingBalance?.allowanceRemainingUsd ?? null;
    return {
      tenantId,
      balanceCents: billingBalance?.balanceCents ?? Math.round(balanceUsd * 100),
      balanceUsd,
      accountBalanceCents: billingBalance?.accountBalanceCents ?? Math.round(accountBalanceUsd * 100),
      accountBalanceUsd,
      allowanceCents: billingBalance?.allowanceCents ?? null,
      allowanceUsd,
      allowanceUsedCents: billingBalance?.allowanceUsedCents ?? Math.round(allowanceUsedUsd * 100),
      allowanceUsedUsd,
      allowanceRemainingCents: billingBalance?.allowanceRemainingCents ?? (
        allowanceRemainingUsd === null ? null : Math.round(allowanceRemainingUsd * 100)
      ),
      allowanceRemainingUsd,
      keyCount: report?.keyCount ?? 0,
      activeKeyCount: report?.activeKeyCount ?? 0,
      totalTokens: billingBalance?.totalTokens ?? 0,
      costUsd: billingBalance?.costUsd ?? 0,
    };
  }

  /**
   * 企业开通主区不可删。优先认 slug（enterprise-* 且非 enterprise-ws-*），
   * 再认该计费账户 ACTIVE provisioning 解析出的主区 id。
   */
  private async isEnterpriseRootTenant(tenant: {
    id: string;
    type: string;
    slug?: string | null;
    billingAccountId?: string | null;
  }): Promise<boolean> {
    if (tenant.type !== 'enterprise') return false;
    const slug = tenant.slug ?? '';
    if (slug.startsWith('enterprise-') && !slug.startsWith('enterprise-ws-')) {
      return true;
    }
    const billingAccountId = tenant.billingAccountId
      ?? await this.repo.findEnterpriseBillingAccountId(tenant.id);
    if (!billingAccountId) return false;
    const rootIds = await this.repo.resolveEnterpriseRootTenantIds([billingAccountId]);
    return rootIds.get(billingAccountId) === tenant.id;
  }

  private parseAllowanceCents(body: unknown): number | null {
    // ¥9,999,999 → cents；与前端 Workspace 预算输入上限一致。
    const maxAllowanceCents = 999_999_900;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('allowanceCents is required');
    }
    const value = (body as { allowanceCents?: unknown }).allowanceCents;
    if (value === null) return null;
    const cents = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(cents) || !Number.isInteger(cents) || cents < 0) {
      throw new BadRequestException('allowanceCents must be a non-negative integer or null');
    }
    // 0 / null /「不限制」同义：工作区不设预算上限。
    if (cents === 0) return null;
    if (cents > maxAllowanceCents) {
      throw new BadRequestException('allowanceCents must not exceed 999999900');
    }
    return cents;
  }

  private toWorkspaceRole(role: string): MemberRole {
    if (role === 'owner') return MemberRole.OWNER;
    if (role === 'member') return MemberRole.MEMBER;
    throw new ConflictException('工作区角色数据异常，请联系管理员处理');
  }

  private requireTenantRole(role: string): TenantRole {
    if (SUPPORTED_TENANT_ROLES.has(role as TenantRole)) return role as TenantRole;
    throw new ConflictException('工作区角色数据异常，请联系管理员处理');
  }

  private requireCanonicalTenantRole(
    userId: string,
    ownerUserId: string,
    role: string,
  ): TenantRole {
    const supportedRole = this.requireTenantRole(role);
    if (
      (supportedRole === 'owner' && ownerUserId !== userId) ||
      (supportedRole !== 'owner' && ownerUserId === userId)
    ) {
      throw new ConflictException('工作区管理员归属数据异常，请联系管理员处理');
    }
    return supportedRole;
  }

  private normalizeDisplayName(value?: string | null): string | null {
    const normalized = value?.trim();
    return normalized || null;
  }

  private workspaceMemberNickname(
    nickname: string | null | undefined,
    email: string | null | undefined,
    maskedPhone: string | null,
  ): string {
    const normalizedNickname = this.normalizeDisplayName(nickname);
    if (normalizedNickname) return maskMainlandPhonesInText(normalizedNickname);
    return this.normalizeDisplayName(email?.split('@')[0])
      ?? maskedPhone
      ?? 'Unnamed member';
  }

  private async createOrRefreshPendingInvite(
    tenantId: string,
    contact: TenantInviteContact,
    data: {
      role: string;
      invitedByUserId: string;
      displayName: string | null;
    },
  ) {
    const findPending = () => contact.email
      ? this.repo.findPendingInviteByTenantAndEmail(tenantId, contact.email)
      : this.repo.findPendingInviteByTenantAndPhone(tenantId, contact.phone!);
    const existing = await findPending();
    if (existing) {
      return this.repo.updatePendingInvite(existing.id, data);
    }

    try {
      return await this.repo.createPendingInvite({ tenantId, ...contact, ...data });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const concurrent = await findPending();
      return concurrent
        ? this.repo.updatePendingInvite(concurrent.id, data)
        : null;
    }
  }

  private async revokeRemovedMemberApiKeys(keys: RemovedMemberApiKey[]): Promise<void> {
    await this.clearMemberApiKeyCaches(keys);
  }

  private async clearMemberApiKeyCaches(
    keys: Array<RemovedMemberApiKey | SuspendedMemberApiKey>,
  ): Promise<void> {
    if (keys.length === 0) return;
    await Promise.all(keys.map(async (key) => {
      try {
        await this.redis?.del(`apikey:${key.keyHash}`);
      } catch (err) {
        this.logger.warn(
          `api key cache cleanup failed key=${key.id}: ${(err as Error).message}`,
        );
      }
    }));
  }

  private async getBillingWorkspaceBalances(tenantIds: string[]): Promise<BillingWorkspaceBalance[]> {
    if (!this.billingAccount || tenantIds.length === 0) return [];
    try {
      const balances = await this.billingAccount.getWorkspaceBalances(tenantIds) as BillingWorkspaceBalance[];
      return Array.isArray(balances) ? balances : [];
    } catch (err) {
      this.logger.warn(
        `billing workspace balances unavailable: ${(err as Error).message}`,
      );
      return [];
    }
  }

  private async getRequiredBillingWorkspaceBalance(tenantId: string): Promise<BillingWorkspaceBalance> {
    if (!this.billingAccount) {
      throw new BadRequestException('暂时无法验证 Workspace 余额，请稍后再试');
    }
    try {
      const balances = await this.billingAccount.getWorkspaceBalances([tenantId]) as BillingWorkspaceBalance[];
      const balance = Array.isArray(balances) ? balances.find((item) => item.tenantId === tenantId) : null;
      return balance ?? { tenantId, balanceCents: 0, balanceUsd: 0 };
    } catch (err) {
      this.logger.warn(
        `billing workspace balance unavailable for deletion tenant=${tenantId}: ${(err as Error).message}`,
      );
      throw new BadRequestException('暂时无法验证 Workspace 余额，请稍后再试');
    }
  }

  private async mirrorWorkspaceToBilling(
    user: {
      id: string;
      email?: string | null;
      phone?: string | null;
      nickname?: string | null;
      isActive?: boolean | null;
      updatedAt?: Date | string | null;
    },
    tenant: {
      id: string;
      name: string;
      slug?: string | null;
      type?: string | null;
      status?: string | null;
      ownerUserId: string;
    },
    membership: {
      userId: string;
      role?: string | null;
      status?: string | null;
    },
  ): Promise<void> {
    await this.mirrorWorkspacePayloadToBilling(
      this.buildWorkspaceMirrorPayload(user, tenant, membership),
    );
  }

  private async mirrorWorkspacePayloadToBilling(
    payload: BillingWorkspaceMirrorRequest,
  ): Promise<void> {
    if (!this.billingProvisioning) return;
    try {
      await this.billingProvisioning.mirrorWorkspace(payload);
    } catch (err) {
      this.logger.warn(
        `billing workspace mirror failed tenant=${payload.tenant.id} user=${payload.membership.userId}: ${(err as Error).message}`,
      );
    }
  }

  private buildWorkspaceMirrorPayload(
    user: {
      id: string;
      email?: string | null;
      phone?: string | null;
      nickname?: string | null;
      isActive?: boolean | null;
      updatedAt?: Date | string | null;
    },
    tenant: {
      id: string;
      name: string;
      slug?: string | null;
      type?: string | null;
      status?: string | null;
      ownerUserId: string;
    },
    membership: {
      userId: string;
      role?: string | null;
      status?: string | null;
    },
  ): BillingWorkspaceMirrorRequest {
    return {
      user: {
        id: user.id,
        email: user.email ?? null,
        phone: user.phone ?? null,
        nickname: user.nickname ?? null,
        isActive: user.isActive ?? true,
        sourceUpdatedAt: this.userSourceUpdatedAt(user),
      },
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug ?? null,
        type: tenant.type ?? 'team',
        status: tenant.status ?? 'active',
        ownerUserId: tenant.ownerUserId,
      },
      membership: {
        userId: membership.userId,
        role: membership.role ?? 'member',
        status: membership.status ?? 'active',
      },
    };
  }

  private processWorkspaceMirrorOutboxInBackground(): void {
    if (!this.workspaceMirrorOutbox) return;
    void this.workspaceMirrorOutbox.processDue(5).catch((err) => {
      this.logger.warn(
        `workspace mirror outbox wake failed: ${(err as Error).message}`,
      );
    });
  }

  private mirrorWorkspaceToBillingInBackground(
    user: {
      id: string;
      email?: string | null;
      phone?: string | null;
      nickname?: string | null;
      isActive?: boolean | null;
      updatedAt?: Date | string | null;
    },
    tenant: {
      id: string;
      name: string;
      slug?: string | null;
      type?: string | null;
      status?: string | null;
      ownerUserId: string;
    },
    membership: {
      userId: string;
      role?: string | null;
      status?: string | null;
    },
  ): void {
    void this.mirrorWorkspaceToBilling(user, tenant, membership);
  }

  private userSourceUpdatedAt(user: { updatedAt?: Date | string | null }): string | null {
    if (!user.updatedAt) return null;
    const date = user.updatedAt instanceof Date ? user.updatedAt : new Date(user.updatedAt);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  private toUser(user: {
    id: string;
    email: string | null;
    phone: string | null;
    nickname: string;
    avatar: string | null;
    role: string;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
  }): TenantContext['user'] {
    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      nickname: user.nickname,
      avatar: user.avatar,
      role: user.role as TenantContext['user']['role'],
      isActive: user.isActive,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }
}
