import { Injectable } from '@nestjs/common';
import { EnterpriseSubjectClaimService } from '../enterprise-subject/enterprise-subject-claim.service';
import { EnterpriseAdminError } from '@ruidong/shared';
import { subjectFailure } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { Prisma } from '@prisma/client';
import { buildApiKeyMirrorPayload } from '../apikey/api-key-provisioning-payload';
import { PrismaService } from '../prisma/prisma.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { VERIFICATION_LIVE_SLOT } from '../verification/verification-release-slot';
import type { WorkspaceMirrorOutboxCreateData } from './workspace-mirror-outbox.service';

export const TENANT_MEMBER_INCLUDE = {
  user: {
    select: {
      id: true,
      email: true,
      phone: true,
      nickname: true,
      isActive: true,
      deletedAt: true,
      updatedAt: true,
    },
  },
} as const;

/**
 * 判断企业主体存活用到的两个字面量。
 *
 * 真源分别是 verification.service.ts 的 REVIEW_REJECTED 与企业开通状态机的 ACTIVE；
 * 这里刻意重复字面量而不 import，是为了避免 tenant 模块反向依赖 verification service
 * （那会形成循环依赖）。改动真源时必须同步这里 —— 下方单测会钉住取值。
 */
const REVIEW_STATUS_REJECTED = 'REJECTED';
const PROVISIONING_STATUS_ACTIVE = 'ACTIVE';

export type EnterpriseOwnerTransferFailureReason =
  | 'TENANT_NOT_FOUND'
  | 'TENANT_NOT_ENTERPRISE'
  | 'SOURCE_OWNER_STATE_INVALID'
  | 'TARGET_MEMBER_NOT_ELIGIBLE'
  | 'ENTERPRISE_PROVISIONING_NOT_ACTIVE'
  | 'SOURCE_ENTERPRISE_VERIFICATION_INVALID'
  | 'TARGET_HAS_ENTERPRISE_SUBJECT'
  | 'TARGET_OWNS_ANOTHER_ENTERPRISE';

export type EnterpriseOwnerTransferOutboxFactory = (input: {
  billingAccountId: string;
  tenantId: string;
  previousOwnerUserId: string;
  newOwner: {
    id: string;
    email: string | null;
    phone: string | null;
    nickname: string | null;
    isActive: boolean;
    sourceUpdatedAt: string;
  };
}) => WorkspaceMirrorOutboxCreateData;

export const TENANT_INVITE_INCLUDE = {
  tenant: true,
} as const;

type TenantInviteContact =
  | { email: string; phone?: never }
  | { email?: never; phone: string };

function countId(value: true | { id?: number } | undefined) {
  return typeof value === 'object' && value ? value.id ?? 0 : 0;
}

@Injectable()
export class TenantRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly phoneLookup: PhoneLookupService,
    private readonly subjects?: EnterpriseSubjectClaimService,
  ) {}

  async findUserById(userId: string) {
    return this.prisma.user.findUnique({ where: { id: userId } });
  }

  async findUserByEmail(email: string) {
    return this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
  }

  async findUserByPhone(phone: string) {
    return this.phoneLookup.findUser(phone);
  }

  async createUser(data: { email: string; password: string; nickname: string }) {
    return this.prisma.user.create({ data });
  }

  async findPersonalTenant(userId: string) {
    return this.prisma.tenant.findUnique({
      where: { slug: `personal-${userId}` },
    });
  }

  async listMemberships(userId: string) {
    return this.prisma.tenantMember.findMany({
      where: {
        userId,
        status: 'active',
        tenant: {
          status: 'active',
          deletedAt: null,
        },
      },
      include: {
        tenant: true,
      },
      orderBy: [{ joinedAt: 'asc' }],
    });
  }

  async listWorkspaceReports(tenantIds: string[]) {
    if (tenantIds.length === 0) {
      return [];
    }

    const [keyCounts, activeKeyCounts] = await this.prisma.$transaction([
      this.prisma.apiKey.groupBy({
        by: ['tenantId'],
        orderBy: { tenantId: 'asc' },
        where: {
          tenantId: { in: tenantIds },
          codingPlanEntitlementId: null,
          deletedAt: null,
        },
        _count: { id: true },
      }),
      this.prisma.apiKey.groupBy({
        by: ['tenantId'],
        orderBy: { tenantId: 'asc' },
        where: {
          tenantId: { in: tenantIds },
          codingPlanEntitlementId: null,
          deletedAt: null,
          isActive: true,
        },
        _count: { id: true },
      }),
    ]);

    const keyCountByTenant = new Map<string, number>();
    const activeKeyCountByTenant = new Map<string, number>();

    keyCounts.forEach((row) => {
      if (row.tenantId) keyCountByTenant.set(row.tenantId, countId(row._count));
    });
    activeKeyCounts.forEach((row) => {
      if (row.tenantId) activeKeyCountByTenant.set(row.tenantId, countId(row._count));
    });

    return tenantIds.map((tenantId) => {
      return {
        tenantId,
        keyCount: keyCountByTenant.get(tenantId) ?? 0,
        activeKeyCount: activeKeyCountByTenant.get(tenantId) ?? 0,
      };
    });
  }

  async findMembership(tenantId: string, userId: string) {
    return this.prisma.tenantMember.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
      include: { tenant: true },
    });
  }

  async createPersonalTenant(user: {
    id: string;
    email?: string | null;
    nickname?: string | null;
  }) {
    const name = user.nickname?.trim() || user.email?.split('@')[0] || 'Personal Workspace';
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const tenant = await tx.tenant.upsert({
        where: { slug: `personal-${user.id}` },
        update: {},
        create: {
          name,
          slug: `personal-${user.id}`,
          type: 'personal',
          ownerUserId: user.id,
        },
      });
      await tx.tenantMember.upsert({
        where: { tenantId_userId: { tenantId: tenant.id, userId: user.id } },
        update: { role: 'owner', status: 'active' },
        create: {
          tenantId: tenant.id,
          userId: user.id,
          role: 'owner',
          status: 'active',
        },
      });
      await tx.user.updateMany({
        where: { id: user.id, currentTenantId: null },
        data: { currentTenantId: tenant.id },
      });
      return tenant;
    });
  }

  async createTenant(data: {
    ownerUserId: string;
    name: string;
    slug?: string | null;
    type: string;
    billingAccountId?: string | null;
  }) {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // Departments reuse an existing subject; they cannot create a new enterprise Owner.
      // Serialize with transfer before trusting the outside root/Owner selection.
      if (data.type === 'enterprise' && this.subjects?.enabled) {
        this.subjects.requireReady();
        await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = ${data.ownerUserId} FOR UPDATE`);
        const user = await tx.user.findUnique({ where: { id: data.ownerUserId } });
        const roots = data.billingAccountId ? await tx.enterpriseAccountProvisioning.findMany({
          where: { userId: data.ownerUserId, billingAccountId: data.billingAccountId, status: 'ACTIVE' }, take: 2,
        }) : [];
        const root = roots.length === 1 && roots[0].tenantId ? await tx.tenant.findUnique({ where: { id: roots[0].tenantId } }) : null;
        if (!user?.isActive || user.deletedAt || !root || root.ownerUserId !== data.ownerUserId || root.deletedAt || root.status !== 'active') {
          subjectFailure(EnterpriseAdminError.STATE_CONFLICT, '企业主体或 Owner 已变化，请刷新后重试');
        }
        await this.subjects.assertClaim(tx, roots[0].verificationId, data.ownerUserId);
      }
      const tenant = await tx.tenant.create({
        data: {
          ownerUserId: data.ownerUserId,
          name: data.name,
          slug: data.slug ?? null,
          type: data.type,
          billingAccountId: data.billingAccountId ?? null,
        },
      });
      await tx.tenantMember.create({
        data: {
          tenantId: tenant.id,
          userId: data.ownerUserId,
          role: 'owner',
          status: 'active',
        },
      });
      await tx.user.update({
        where: { id: data.ownerUserId },
        data: { currentTenantId: tenant.id },
      });
      return tenant;
    });
  }

  async softDeleteTenantForFailedCreate(tenantId: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      if (this.subjects?.enabled) await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = ${actorUserId} FOR UPDATE`);
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId } });
      if (!tenant || tenant.ownerUserId !== actorUserId || tenant.deletedAt) {
        return null;
      }
      const user = await tx.user.findUnique({
        where: { id: actorUserId },
        select: { currentTenantId: true },
      });
      if (user?.currentTenantId === tenantId) {
        const fallback = await tx.tenant.findFirst({
          where: {
            ownerUserId: actorUserId,
            deletedAt: null,
            status: 'active',
            id: { not: tenantId },
            type: 'enterprise',
            billingAccountId: tenant.billingAccountId,
          },
          orderBy: { createdAt: 'asc' },
        });
        await tx.user.update({
          where: { id: actorUserId },
          data: { currentTenantId: fallback?.id ?? null },
        });
      }
      await tx.tenantMember.deleteMany({ where: { tenantId } });
      await tx.tenant.delete({ where: { id: tenantId } });
      return tenant;
    });
  }

  async findEnterpriseBillingAccountId(tenantId: string): Promise<string | null> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { billingAccountId: true, type: true },
    });
    if (!tenant || tenant.type !== 'enterprise') return null;
    if (tenant.billingAccountId) return tenant.billingAccountId;
    const provisioning = await this.prisma.enterpriseAccountProvisioning.findFirst({
      where: { tenantId, status: 'ACTIVE', billingAccountId: { not: null } },
      orderBy: { createdAt: 'desc' },
      select: { billingAccountId: true },
    });
    return provisioning?.billingAccountId ?? null;
  }

  /**
   * 同一企业 billing 账户下，是否已有同名（trim 后精确匹配）的活跃 enterprise 工作区。
   * 含开通主区与部门区；改名时传 excludeTenantId 排除自身。
   */
  async findActiveEnterpriseTenantByName(
    billingAccountId: string,
    name: string,
    excludeTenantId?: string,
  ) {
    const normalized = name.trim();
    if (!normalized || !billingAccountId.trim()) return null;
    return this.prisma.tenant.findFirst({
      where: {
        billingAccountId,
        type: 'enterprise',
        status: 'active',
        deletedAt: null,
        name: normalized,
        ...(excludeTenantId ? { id: { not: excludeTenantId } } : {}),
      },
      select: { id: true, name: true },
    });
  }

  async findActiveEnterpriseProvisioningByBillingAccountId(billingAccountId: string) {
    return this.prisma.enterpriseAccountProvisioning.findFirst({
      where: { billingAccountId, status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * 企业 Account Subject 展示名：优先认证企业名，其次开通主区 tenant.name。
   * 部门工作区成员看不到主区 membership 时仍需用此名做右上角账号标签。
   */
  async resolveEnterpriseSubjectNames(
    billingAccountIds: string[],
  ): Promise<Map<string, string>> {
    const uniqueIds = [...new Set(billingAccountIds.map((id) => id.trim()).filter(Boolean))];
    const result = new Map<string, string>();
    if (uniqueIds.length === 0) return result;

    const provisionings = await this.prisma.enterpriseAccountProvisioning.findMany({
      where: {
        billingAccountId: { in: uniqueIds },
        status: 'ACTIVE',
      },
      select: {
        billingAccountId: true,
        tenantId: true,
        verificationId: true,
        updatedAt: true,
      },
      orderBy: { updatedAt: 'desc' },
    });

    const bestByBilling = new Map<string, (typeof provisionings)[number]>();
    for (const row of provisionings) {
      const billingId = row.billingAccountId?.trim();
      if (!billingId || bestByBilling.has(billingId)) continue;
      bestByBilling.set(billingId, row);
    }

    const verificationIds = [...bestByBilling.values()]
      .map((row) => row.verificationId)
      .filter(Boolean);
    const rootTenantIds = [...bestByBilling.values()]
      .map((row) => row.tenantId)
      .filter((id): id is string => Boolean(id));

    const [verifications, rootTenants] = await Promise.all([
      verificationIds.length > 0
        ? this.prisma.userVerification.findMany({
            where: { id: { in: verificationIds } },
            select: { id: true, enterpriseName: true },
          })
        : Promise.resolve([] as Array<{ id: string; enterpriseName: string | null }>),
      rootTenantIds.length > 0
        ? this.prisma.tenant.findMany({
            where: { id: { in: rootTenantIds }, deletedAt: null },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as Array<{ id: string; name: string }>),
    ]);
    const nameByVerification = new Map(
      verifications.map((row) => [row.id, row.enterpriseName?.trim() || null]),
    );
    const nameByRootTenant = new Map(rootTenants.map((row) => [row.id, row.name.trim()]));

    for (const [billingId, row] of bestByBilling) {
      const fromVerification = nameByVerification.get(row.verificationId) || null;
      const fromRoot = row.tenantId ? nameByRootTenant.get(row.tenantId) || null : null;
      const name = fromVerification || fromRoot;
      if (name) result.set(billingId, name);
    }

    // 无 ACTIVE provisioning 时：同账户优先标准主区 slug，否则最早创建（仅展示名兜底）。
    const missing = uniqueIds.filter((id) => !result.has(id));
    if (missing.length > 0) {
      const tenants = await this.prisma.tenant.findMany({
        where: {
          billingAccountId: { in: missing },
          type: 'enterprise',
          deletedAt: null,
          status: 'active',
        },
        select: { billingAccountId: true, name: true, slug: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      });
      for (const tenant of tenants) {
        const billingId = tenant.billingAccountId?.trim();
        if (!billingId) continue;
        const slug = tenant.slug ?? '';
        const isRoot =
          slug.startsWith('enterprise-') && !slug.startsWith('enterprise-ws-');
        if (isRoot) {
          result.set(billingId, tenant.name.trim());
          continue;
        }
        if (!result.has(billingId)) {
          result.set(billingId, tenant.name.trim());
        }
      }
    }

    return result;
  }

  /**
   * 开通主区 id：ACTIVE provisioning.tenantId（按 billingAccountId）。
   * 无 ACTIVE 行时不猜测「最早一条」。
   */
  async resolveEnterpriseRootTenantIds(
    billingAccountIds: string[],
  ): Promise<Map<string, string>> {
    const uniqueIds = [...new Set(billingAccountIds.map((id) => id.trim()).filter(Boolean))];
    const result = new Map<string, string>();
    if (uniqueIds.length === 0) return result;

    const provisionings = await this.prisma.enterpriseAccountProvisioning.findMany({
      where: {
        billingAccountId: { in: uniqueIds },
        status: 'ACTIVE',
        tenantId: { not: null },
      },
      select: {
        billingAccountId: true,
        tenantId: true,
        updatedAt: true,
      },
      orderBy: { updatedAt: 'desc' },
    });

    for (const row of provisionings) {
      const billingId = row.billingAccountId?.trim();
      const rootId = row.tenantId?.trim();
      if (!billingId || !rootId || result.has(billingId)) continue;
      result.set(billingId, rootId);
    }
    return result;
  }

  async updateTenantAsCurrentOwner(
    tenantId: string,
    actorUserId: string,
    data: { name?: string },
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM tenants
        WHERE id = ${tenantId}
        FOR UPDATE
      `);
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId } });
      if (
        !tenant
        || tenant.ownerUserId !== actorUserId
        || tenant.status !== 'active'
        || tenant.deletedAt
      ) {
        return null;
      }
      return tx.tenant.update({
        where: { id: tenantId },
        data,
      });
    });
  }

  async getTenantDeletionBlockers(tenantId: string) {
    const apiKeyCount = await this.prisma.apiKey.count({
      where: {
        tenantId,
        codingPlanEntitlementId: null,
        deletedAt: null,
      },
    });

    return {
      apiKeyCount,
    };
  }

  async softDeleteTenant(tenantId: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      if (this.subjects?.enabled) await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = ${actorUserId} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM tenants
        WHERE id = ${tenantId}
        FOR UPDATE
      `);
      const tenant = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: {
          slug: true,
          ownerUserId: true,
          status: true,
          deletedAt: true,
        },
      });
      if (
        !tenant
        || tenant.ownerUserId !== actorUserId
        || tenant.status !== 'active'
        || tenant.deletedAt
      ) {
        return null;
      }
      const now = new Date();

      await tx.tenantMember.updateMany({
        where: { tenantId },
        data: { status: 'inactive' },
      });
      await tx.user.updateMany({
        where: { currentTenantId: tenantId },
        data: { currentTenantId: null },
      });

      return tx.tenant.update({
        where: { id: tenantId },
        data: {
          status: 'deleted',
          deletedAt: now,
          slug: tenant.slug ? `${tenant.slug}--deleted-${now.getTime()}` : null,
        },
      });
    });
  }

  async setCurrentTenant(userId: string, tenantId: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { currentTenantId: tenantId },
    });
  }

  async listMembers(tenantId: string) {
    return this.prisma.tenantMember.findMany({
      where: { tenantId },
      include: TENANT_MEMBER_INCLUDE,
      orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
    });
  }

  async listPendingInvites(tenantId: string) {
    return this.prisma.tenantInvite.findMany({
      where: {
        tenantId,
        status: 'pending',
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findMemberById(tenantId: string, memberId: string) {
    return this.prisma.tenantMember.findFirst({
      where: { id: memberId, tenantId },
      include: TENANT_MEMBER_INCLUDE,
    });
  }

  async findMemberByTenantAndUser(tenantId: string, userId: string) {
    return this.prisma.tenantMember.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
      include: TENANT_MEMBER_INCLUDE,
    });
  }

  /**
   * 将一个已开通企业工作区的所有权转给现有活跃成员。
   *
   * 企业认证与开通记录在当前模型中仍以 userId 为操作主体，因此必须和 Tenant.ownerUserId、
   * 两条成员角色一起原子迁移。账单同步通过同事务写入的专用 outbox 最终完成。
   */
  async transferEnterpriseOwner(data: {
    tenantId: string;
    previousOwnerUserId: string;
    targetMemberId: string;
    buildOutbox: EnterpriseOwnerTransferOutboxFactory;
  }) {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // Enabled writers share users -> tenant/verification/claim order with provisioning.
      // Read the candidate only to choose locks; all authorization is re-read below.
      if (this.subjects?.enabled) {
        this.subjects.requireReady();
        const candidate = await tx.tenantMember.findFirst({
          where: { id: data.targetMemberId, tenantId: data.tenantId }, select: { userId: true },
        });
        const users = [...new Set([data.previousOwnerUserId, ...(candidate ? [candidate.userId] : [])])].sort();
        await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id IN (${Prisma.join(users)}) ORDER BY id FOR UPDATE`);
      }
      // 兼容期开关关闭时保留旧 tenant -> users 顺序；开启后 users 已先取得。
      // 随后 tenant -> tenant members -> provisioning。并发移除成员、重复转让、
      // 目标用户并发开通另一企业时，后到事务会在锁后重新读取并拒绝，而不是留下双 owner。
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM tenants
        WHERE id = ${data.tenantId}
        FOR UPDATE
      `);

      const tenant = await tx.tenant.findUnique({ where: { id: data.tenantId } });
      if (!tenant || tenant.deletedAt || tenant.status !== 'active') {
        return { ok: false as const, reason: 'TENANT_NOT_FOUND' as const };
      }
      if (tenant.type !== 'enterprise') {
        return { ok: false as const, reason: 'TENANT_NOT_ENTERPRISE' as const };
      }
      if (tenant.ownerUserId !== data.previousOwnerUserId) {
        return { ok: false as const, reason: 'SOURCE_OWNER_STATE_INVALID' as const };
      }

      const targetBeforeLock = await tx.tenantMember.findFirst({
        where: { id: data.targetMemberId, tenantId: data.tenantId },
        select: { userId: true },
      });
      if (!targetBeforeLock || targetBeforeLock.userId === data.previousOwnerUserId) {
        return { ok: false as const, reason: 'TARGET_MEMBER_NOT_ELIGIBLE' as const };
      }

      // ⚠️ 这把 users 行锁同时是与「重新提交企业认证」互斥的那把锁：
      // submit 的门控在外部核验之前跑、upsert 在之后的事务里，若两者交叠，submit 会把
      // **刚转入**的企业实名改成提交者自己的企业名/USCC 并复位审核单。
      // submit 侧在自己的写事务里取同一把锁并锁内复查（verification.service.ts）。
      // 已按 id 排序，避免与其它同时锁两条 users 行的事务互等。
      const lockedUserIds = [data.previousOwnerUserId, targetBeforeLock.userId].sort();
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM users
        WHERE id IN (${Prisma.join(lockedUserIds)})
        ORDER BY id
        FOR UPDATE
      `);
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM tenant_members
        WHERE tenant_id = ${data.tenantId}
        ORDER BY user_id
        FOR UPDATE
      `);
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM enterprise_account_provisionings
        WHERE tenant_id = ${data.tenantId}
        ORDER BY id
        FOR UPDATE
      `);

      const [sourceMembership, target, provisioning] = await Promise.all([
        tx.tenantMember.findUnique({
          where: {
            tenantId_userId: {
              tenantId: data.tenantId,
              userId: data.previousOwnerUserId,
            },
          },
        }),
        tx.tenantMember.findFirst({
          where: { id: data.targetMemberId, tenantId: data.tenantId },
          include: TENANT_MEMBER_INCLUDE,
        }),
        tx.enterpriseAccountProvisioning.findFirst({
          where: { tenantId: data.tenantId },
          orderBy: { createdAt: 'desc' },
        }),
      ]);

      if (
        !sourceMembership
        || sourceMembership.role !== 'owner'
        || sourceMembership.status !== 'active'
      ) {
        return { ok: false as const, reason: 'SOURCE_OWNER_STATE_INVALID' as const };
      }
      if (
        !target
        || target.userId === data.previousOwnerUserId
        || target.role !== 'member'
        || target.status !== 'active'
        || !target.user.isActive
        || target.user.deletedAt
      ) {
        return { ok: false as const, reason: 'TARGET_MEMBER_NOT_ELIGIBLE' as const };
      }
      if (
        !provisioning
        || provisioning.status !== 'ACTIVE'
        || !provisioning.billingAccountId
      ) {
        return { ok: false as const, reason: 'ENTERPRISE_PROVISIONING_NOT_ACTIVE' as const };
      }

      const [
        sourceEnterpriseVerification,
        targetEnterpriseVerification,
        targetEnterpriseProvisionings,
        targetEnterpriseApplications,
        targetIdentityState,
        otherAccountRootProvisionings,
      ] =
        await Promise.all([
          tx.userVerification.findUnique({
            where: {
              userId_type_releaseSlot: {
                userId: data.previousOwnerUserId,
                type: 'ENTERPRISE',
                releaseSlot: VERIFICATION_LIVE_SLOT,
              },
            },
          }),
          tx.userVerification.findUnique({
            where: {
              userId_type_releaseSlot: {
                userId: target.userId,
                type: 'ENTERPRISE',
                releaseSlot: VERIFICATION_LIVE_SLOT,
              },
            },
          }),
          // ⚠️ 必须取出**状态**并用 findMany：
          // ① 只判「行是否存在」会把已被驳回/已作废的历史记录当成有效主体（本次 bug 的根因）；
          // ② 这两张表对 userId 只有普通索引（唯一键在 verificationId 上），
          //    原理上一个用户可能有多行，findFirst 无 orderBy 取到哪一行是不确定的。
          //    改成「是否存在**任一仍存活**的行」，与行数无关。
          tx.enterpriseAccountProvisioning.findMany({
            where: { userId: target.userId },
            select: { status: true },
          }),
          tx.enterpriseOnboardingApplication.findMany({
            where: { userId: target.userId },
            // verificationId 用于判「**当前**这条实名有没有对应审核单」（见下面兜底分支）；
            // id/rejectCategory 供释放事件记录用。
            select: { id: true, verificationId: true, reviewStatus: true, rejectCategory: true },
          }),
          tx.userIdentityState.findUnique({
            where: { userId: target.userId },
            select: { currentType: true, currentVerificationId: true },
          }),
          // 其他计费账户的 ACTIVE 开通主区 id，用于 TARGET_OWNS_ANOTHER_ENTERPRISE。
          tx.enterpriseAccountProvisioning.findMany({
            where: {
              status: 'ACTIVE',
              billingAccountId: { not: provisioning.billingAccountId },
              tenantId: { not: null },
            },
            select: { tenantId: true },
          }),
        ]);

      const otherAccountRootIds = [
        ...new Set(
          otherAccountRootProvisionings
            .map((row) => row.tenantId)
            .filter((id): id is string => Boolean(id && id !== data.tenantId)),
        ),
      ];
      const ownsOtherEnterpriseRoot = otherAccountRootIds.length > 0
        ? await tx.tenant.findFirst({
            where: {
              id: { in: otherAccountRootIds },
              ownerUserId: target.userId,
              type: 'enterprise',
              status: 'active',
              deletedAt: null,
            },
            select: { id: true },
          })
        : null;

      if (
        !sourceEnterpriseVerification
        || sourceEnterpriseVerification.id !== provisioning.verificationId
        || sourceEnterpriseVerification.status !== 'VERIFIED'
      ) {
        return {
          ok: false as const,
          reason: 'SOURCE_ENTERPRISE_VERIFICATION_INVALID' as const,
        };
      }
      // 目标成员是否已有**仍然生效或在途**的企业主体。
      //
      // ⚠️ 不能用 user_verifications.status 做判据：企业认证被驳回时
      // rejectApplicationCore 只改 application.reviewStatus，**从不碰** verification.status。
      // 43 实测 11 条 ENTERPRISE verification 全部是 VERIFIED（无 PENDING、无 REJECTED）
      // ⇒ 该列不携带存活信息，权威判据只有下面三个。
      const enterpriseSubjectAlive =
        // ① 已开通：identityState.currentType 只在开通成功时被写成 ENTERPRISE，最权威。
        targetIdentityState?.currentType === 'ENTERPRISE'
        // ② 已真正开通出企业账户：ACTIVE 是唯一能独立证明「主体活着」的 provisioning 取值。
        //
        // ⚠️ 这里**不能**写成 `status !== 'VOIDED'`（评审 P1）：`ProvisioningStatus` 联合类型
        // 只有 PENDING / VERIFYING / PROVISIONING / ACTIVE / FAILED_RETRYABLE / FAILED_FINAL，
        // 本分支基线（uat）上根本没有 VOIDED 这个取值 —— 那个判据会退化成「有行即判活」，
        // 也就是本次要修掉的那种 bug：目标成员曾开通失败到 FAILED_FINAL、运营点过「作废退回」
        // （只把 application 改成 REJECTED、不碰 provisioning），此后他将**永久**收不到企业转让。
        //
        // 在途状态不会被这条漏掉：PENDING / VERIFYING / PROVISIONING / FAILED_RETRYABLE 一定
        // 伴随一张非 REJECTED 的审核单（开通只由 approve 触发），由下面 ③ 判活。
        || targetEnterpriseProvisionings.some(
          (row) => row.status === PROVISIONING_STATUS_ACTIVE,
        )
        // ③ 在途申请：REJECTED 是唯一的终态死亡；AWAITING_PAYMENT / PENDING_REVIEW /
        //    APPROVED 都仍占用主体。
        || targetEnterpriseApplications.some(
          (row) => row.reviewStatus !== REVIEW_STATUS_REJECTED,
        )
        // ④ 兜底：有 verification 行、但**这条 verification** 没有对应审核单
        //    （刚提交尚未建单，或 legacy 无审核单的合法态）⇒ 按在途保守拦。
        //
        // ⚠️ 判据必须是「当前这条实名有没有对应审核单」，**不能**用该用户审核单的总数：
        // 若目标名下留着一张属于**旧** verification 的历史 REJECTED 单，而当前 verification
        // 恰好没有审核单，按总数判会得出「已死」，从而把**活的**实名行删掉。
        || (
          Boolean(targetEnterpriseVerification)
          && !targetEnterpriseApplications.some(
            (row) => row.verificationId === targetEnterpriseVerification?.id,
          )
        );

      if (enterpriseSubjectAlive) {
        return { ok: false as const, reason: 'TARGET_HAS_ENTERPRISE_SUBJECT' as const };
      }
      if (ownsOtherEnterpriseRoot) {
        return { ok: false as const, reason: 'TARGET_OWNS_ANOTHER_ENTERPRISE' as const };
      }

      const sourcePersonalVerification = await tx.userVerification.findUnique({
        where: {
          userId_type_releaseSlot: {
            userId: data.previousOwnerUserId,
            type: 'PERSONAL',
            releaseSlot: VERIFICATION_LIVE_SLOT,
          },
        },
        select: { id: true, status: true },
      });
      await tx.tenant.update({
        where: { id: data.tenantId },
        data: { ownerUserId: target.userId },
      });
      await tx.tenantMember.update({
        where: { id: sourceMembership.id },
        data: { role: 'member', status: 'active' },
      });
      const promoted = await tx.tenantMember.update({
        where: { id: target.id },
        data: { role: 'owner', status: 'active' },
        include: TENANT_MEMBER_INCLUDE,
      });

      // Q3-C：同 billing 账户下部门区级联——新管理员升为各区 owner，原 owner 降为 member。
      const siblingTenants = await tx.tenant.findMany({
        where: {
          billingAccountId: provisioning.billingAccountId,
          type: 'enterprise',
          status: 'active',
          deletedAt: null,
          id: { not: data.tenantId },
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      if (siblingTenants.length > 0) {
        const siblingIds = siblingTenants.map((row) => row.id);
        await tx.$queryRaw(Prisma.sql`
          SELECT id FROM tenants
          WHERE id IN (${Prisma.join(siblingIds)})
          ORDER BY id
          FOR UPDATE
        `);
        await tx.$queryRaw(Prisma.sql`
          SELECT id FROM tenant_members
          WHERE tenant_id IN (${Prisma.join(siblingIds)})
          ORDER BY tenant_id, user_id
          FOR UPDATE
        `);
        for (const sibling of siblingTenants) {
          await tx.tenant.update({
            where: { id: sibling.id },
            data: { ownerUserId: target.userId },
          });
          await tx.tenantMember.updateMany({
            where: {
              tenantId: sibling.id,
              role: 'owner',
              userId: { not: target.userId },
            },
            data: { role: 'member', status: 'active' },
          });
          await tx.tenantMember.upsert({
            where: {
              tenantId_userId: {
                tenantId: sibling.id,
                userId: target.userId,
              },
            },
            update: { role: 'owner', status: 'active' },
            create: {
              tenantId: sibling.id,
              userId: target.userId,
              role: 'owner',
              status: 'active',
            },
          });
        }
      }

      // ⚠️ 让位：目标成员名下可能残留一条**已死**的企业主体。
      //
      // 企业认证被驳回时 rejectApplicationCore 只改 application.reviewStatus，
      // **不会**清理 user_verifications 那一行（43 实测：驳回后它仍是 VERIFIED）。
      // 而 user_verifications 有 @@unique([userId, type, releaseSlot])，所以把源企业实名改挂到目标名下
      // 之前必须先给它让位，否则事务会撞唯一键回滚 —— 旧守卫一律拦住，反而掩盖了这一点。
      //
      const now = new Date();

      // 让位（软释放）：**不删**目标那条已死实名行，只把它标记为已释放并腾出唯一键槽位。
      //
      // 为什么不删：唯一键 (user_id, type, release_slot) 挡住的只是「同一 (user,type) 的第二条
      // 活行」。删行虽然也能腾位，但审核单、文件、管理列表/详情、执照接口、开通流程都还在
      // 引用它 —— 删了就要在每个引用点加闸（审计视图残缺、执照看不了、审核动作误报
      // 「未找到该企业实名记录」、已删行被 stale 审核/重试复活）。
      // 软释放直接取消这个前提：行还在，所有读路径天然照旧；已释放只是一个状态。
      //
      // 腾位手段：release_slot 从 'live' 改为**自身 id**（天然唯一，可与新的活行共存）。
      // Both users are already locked in stable order; never acquire a USCC advisory latch here.
      if (this.subjects?.enabled) {
        if (targetEnterpriseVerification) await this.subjects.assertClaim(tx, targetEnterpriseVerification.id, target.userId);
        await this.subjects.transferWithinTransaction(tx, sourceEnterpriseVerification.id, data.previousOwnerUserId, target.userId);
      }
      if (targetEnterpriseVerification) {
        await tx.userVerification.update({
          where: { id: targetEnterpriseVerification.id },
          data: {
            releasedAt: now,
            releaseReason: 'enterprise_owner_transfer',
            releaseSlot: targetEnterpriseVerification.id,
          },
        });
        await tx.userVerificationEvent.create({
          data: {
            userId: target.userId,
            type: 'ENTERPRISE',
            action: 'ENTERPRISE_SUBJECT_RELEASED',
            operatorType: 'USER',
            operatorId: data.previousOwnerUserId,
            detail: {
              reason: 'enterprise_owner_transfer',
              tenantId: data.tenantId,
              releasedVerificationId: targetEnterpriseVerification.id,
              releasedApplicationIds: targetEnterpriseApplications.map((row) => row.id),
              incomingVerificationId: sourceEnterpriseVerification.id,
            },
          },
        });
      }
      await tx.userVerification.update({
        where: { id: sourceEnterpriseVerification.id },
        data: { userId: target.userId },
      });
      await tx.enterpriseAccountProvisioning.update({
        where: { id: provisioning.id },
        data: { userId: target.userId },
      });
      await tx.enterpriseOnboardingApplication.updateMany({
        where: { verificationId: sourceEnterpriseVerification.id },
        data: { userId: target.userId },
      });
      await tx.enterpriseVerificationFile.updateMany({
        where: { verificationId: sourceEnterpriseVerification.id },
        data: { userId: target.userId },
      });

      await tx.userIdentityState.upsert({
        where: { userId: target.userId },
        update: {
          currentType: 'ENTERPRISE',
          currentVerificationId: sourceEnterpriseVerification.id,
          changedAt: now,
        },
        create: {
          userId: target.userId,
          currentType: 'ENTERPRISE',
          currentVerificationId: sourceEnterpriseVerification.id,
          changedAt: now,
        },
      });
      await tx.userIdentityState.upsert({
        where: { userId: data.previousOwnerUserId },
        update: {
          currentType:
            sourcePersonalVerification?.status === 'VERIFIED' ? 'PERSONAL' : 'NONE',
          currentVerificationId:
            sourcePersonalVerification?.status === 'VERIFIED'
              ? sourcePersonalVerification.id
              : null,
          changedAt: now,
        },
        create: {
          userId: data.previousOwnerUserId,
          currentType:
            sourcePersonalVerification?.status === 'VERIFIED' ? 'PERSONAL' : 'NONE',
          currentVerificationId:
            sourcePersonalVerification?.status === 'VERIFIED'
              ? sourcePersonalVerification.id
              : null,
          changedAt: now,
        },
      });

      await tx.userVerificationEvent.createMany({
        data: [
          {
            userId: data.previousOwnerUserId,
            type: 'ENTERPRISE',
            action: 'OWNER_TRANSFER_OUT',
            operatorType: 'USER',
            operatorId: data.previousOwnerUserId,
            detail: {
              tenantId: data.tenantId,
              newOwnerUserId: target.userId,
              verificationId: sourceEnterpriseVerification.id,
            },
          },
          {
            userId: target.userId,
            type: 'ENTERPRISE',
            action: 'OWNER_TRANSFER_IN',
            operatorType: 'USER',
            operatorId: data.previousOwnerUserId,
            detail: {
              tenantId: data.tenantId,
              previousOwnerUserId: data.previousOwnerUserId,
              verificationId: sourceEnterpriseVerification.id,
            },
          },
        ],
      });

      const outbox = data.buildOutbox({
        billingAccountId: provisioning.billingAccountId,
        tenantId: data.tenantId,
        previousOwnerUserId: data.previousOwnerUserId,
        newOwner: {
          id: target.user.id,
          email: target.user.email,
          phone: target.user.phone,
          nickname: target.user.nickname,
          isActive: target.user.isActive,
          sourceUpdatedAt: target.user.updatedAt.toISOString(),
        },
      });
      await tx.workspaceMirrorOutbox.create({ data: outbox });

      return { ok: true as const, member: promoted };
    });
  }

  /**
   * Atomically activates an invited member, records/claims the invitation, switches
   * the invited user's workspace, and persists the Billing mirror outbox event.
   * The pending claim is conditional so concurrent logins cannot process it twice.
   */
  async activateInvitedMember(data: {
    tenantId: string;
    userId: string;
    expectedOwnerUserId: string;
    setCurrentTenant: boolean;
    pendingInviteId: string;
    workspaceMirrorOutbox?: WorkspaceMirrorOutboxCreateData;
  }) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM tenants
        WHERE id = ${data.tenantId}
        FOR UPDATE
      `);
      const tenant = await tx.tenant.findUnique({
        where: { id: data.tenantId },
        select: { ownerUserId: true, status: true, deletedAt: true },
      });
      if (
        !tenant
        || tenant.status !== 'active'
        || tenant.deletedAt
        || tenant.ownerUserId !== data.expectedOwnerUserId
      ) {
        return null;
      }

      const now = new Date();
      const [invite, targetUser] = await Promise.all([
        tx.tenantInvite.findFirst({
        where: {
          id: data.pendingInviteId,
          tenantId: data.tenantId,
          status: 'pending',
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
          select: {
            email: true,
            phoneLookupKey: true,
            role: true,
            displayName: true,
          },
        }),
        tx.user.findUnique({
          where: { id: data.userId },
          select: { email: true, phone: true, isActive: true, deletedAt: true },
        }),
      ]);
      const contactMatchesUser = !!(
        (invite?.email && targetUser?.email
          && invite.email.toLowerCase() === targetUser.email.toLowerCase())
        || (invite?.phoneLookupKey
          && invite.phoneLookupKey === this.phoneLookup.keyForStoredPhone(targetUser?.phone))
      );
      if (
        !invite
        || invite.role !== 'member'
        || !targetUser?.isActive
        || targetUser.deletedAt
        || !contactMatchesUser
      ) {
        return null;
      }

      const claimed = await tx.tenantInvite.updateMany({
        where: {
          id: data.pendingInviteId,
          tenantId: data.tenantId,
          status: 'pending',
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        data: {
          status: 'accepted',
          acceptedAt: now,
        },
      });
      if (claimed.count === 0) return null;

      const otherContactFilters = [
        ...(targetUser.email
          ? [{ email: { equals: targetUser.email, mode: 'insensitive' as const } }]
          : []),
        ...(this.phoneLookup.keyForStoredPhone(targetUser.phone)
          ? [{ phoneLookupKey: this.phoneLookup.keyForStoredPhone(targetUser.phone)! }]
          : []),
      ];
      if (otherContactFilters.length > 0) {
        await tx.tenantInvite.updateMany({
          where: {
            tenantId: data.tenantId,
            status: 'pending',
            OR: otherContactFilters,
          },
          data: { status: 'revoked' },
        });
      }

      const member = await tx.tenantMember.upsert({
        where: {
          tenantId_userId: {
            tenantId: data.tenantId,
            userId: data.userId,
          },
        },
        create: {
          tenantId: data.tenantId,
          userId: data.userId,
          role: invite.role,
          status: 'active',
          displayName: invite.displayName,
        },
        update: {
          role: invite.role,
          status: 'active',
          displayName: invite.displayName,
        },
        include: TENANT_MEMBER_INCLUDE,
      });

      if (data.setCurrentTenant) {
        await tx.user.update({
          where: { id: data.userId },
          data: { currentTenantId: data.tenantId },
        });
      }

      if (data.workspaceMirrorOutbox) {
        await tx.workspaceMirrorOutbox.create({
          data: data.workspaceMirrorOutbox,
        });
      }

      return member;
    });
  }

  async updateMemberAsCurrentOwner(
    memberId: string,
    tenantId: string,
    actorUserId: string,
    data: { role?: string; status?: string },
    workspaceMirrorOutbox?: WorkspaceMirrorOutboxCreateData,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId})::bigint)`;
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM tenants
        WHERE id = ${tenantId}
        FOR UPDATE
      `);
      const [tenant, target] = await Promise.all([
        tx.tenant.findUnique({
          where: { id: tenantId },
          select: { ownerUserId: true, status: true, deletedAt: true },
        }),
        tx.tenantMember.findFirst({
          where: { id: memberId, tenantId },
          select: {
            userId: true,
            role: true,
            status: true,
            user: { select: { email: true, phone: true } },
          },
        }),
      ]);
      if (
        !tenant
        || tenant.status !== 'active'
        || tenant.deletedAt
        || tenant.ownerUserId !== actorUserId
        || !target
        || target.userId === tenant.ownerUserId
        || target.role === 'owner'
      ) {
        return null;
      }
      const updated = await tx.tenantMember.update({
        where: { id: memberId },
        data,
        include: TENANT_MEMBER_INCLUDE,
      });
      const suspendedKeys: Array<{ id: string; keyHash: string }> = [];
      const becameInactive = target.status === 'active' && data.status === 'inactive';
      if (becameInactive) {
        const keys = await tx.apiKey.findMany({
          where: {
            tenantId,
            userId: target.userId,
            deletedAt: null,
            provisioningStatus: { notIn: ['SUSPENDED', 'REVOKED'] },
          },
        });
        for (const key of keys) {
          const payload = buildApiKeyMirrorPayload({ ...key, isActive: false });
          const suspended = await tx.apiKey.update({
            where: { id: key.id },
            data: {
              isActive: false,
              provisioningStatus: 'SUSPENDED',
              provisioningError: null,
              provisioningSequence: { increment: 1 },
            },
            select: {
              id: true,
              keyHash: true,
              provisioningSequence: true,
            },
          });
          await tx.apiKeyProvisioningOutbox.create({
            data: {
              apiKeyId: suspended.id,
              eventType: 'api_key.updated',
              sequence: suspended.provisioningSequence,
              idempotencyKey: `api_key.updated:${suspended.id}:${suspended.provisioningSequence}`,
              payload: payload as Prisma.InputJsonValue,
            },
          });
          suspendedKeys.push({ id: suspended.id, keyHash: suspended.keyHash });
        }

        const contactFilters = [
          ...(target.user.email
            ? [{ email: { equals: target.user.email, mode: 'insensitive' as const } }]
            : []),
          ...(this.phoneLookup.keyForStoredPhone(target.user.phone)
            ? [{ phoneLookupKey: this.phoneLookup.keyForStoredPhone(target.user.phone)! }]
            : []),
        ];
        if (contactFilters.length > 0) {
          await tx.tenantInvite.updateMany({
            where: { tenantId, status: 'pending', OR: contactFilters },
            data: { status: 'revoked' },
          });
        }
      }
      if (workspaceMirrorOutbox) {
        await tx.workspaceMirrorOutbox.create({ data: workspaceMirrorOutbox });
      }
      return { member: updated, suspendedKeys };
    });
  }

  async removeMember(memberId: string) {
    return this.prisma.tenantMember.delete({ where: { id: memberId } });
  }

  async removeMemberAndSoftDeleteApiKeys(
    memberId: string,
    tenantId: string,
    userId: string,
    actorUserId: string,
    workspaceMirrorOutbox?: WorkspaceMirrorOutboxCreateData,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId})::bigint)`;
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM tenants
        WHERE id = ${tenantId}
        FOR UPDATE
      `);
      const [tenant, target] = await Promise.all([
        tx.tenant.findUnique({
          where: { id: tenantId },
          select: { ownerUserId: true, status: true, deletedAt: true },
        }),
        tx.tenantMember.findFirst({
          where: { id: memberId, tenantId, userId },
          select: {
            userId: true,
            role: true,
            user: { select: { email: true, phone: true } },
          },
        }),
      ]);
      if (
        !tenant
        || tenant.status !== 'active'
        || tenant.deletedAt
        || tenant.ownerUserId !== actorUserId
        || !target
        || target.userId === tenant.ownerUserId
        || target.role === 'owner'
      ) {
        return null;
      }
      const keys = await tx.apiKey.findMany({
        where: {
          tenantId,
          userId,
          deletedAt: null,
        },
        select: {
          id: true,
          keyHash: true,
        },
      });

      const now = new Date();
      const revokedKeys: Array<{ id: string; keyHash: string }> = [];
      for (const key of keys) {
        const updated = await tx.apiKey.update({
          where: { id: key.id },
          data: {
            deletedAt: now,
            isActive: false,
            provisioningStatus: 'REVOKED',
            provisioningError: null,
            provisioningSequence: { increment: 1 },
          },
          select: {
            id: true,
            keyHash: true,
            provisioningSequence: true,
          },
        });
        await tx.apiKeyProvisioningOutbox.create({
          data: {
            apiKeyId: updated.id,
            eventType: 'api_key.revoked',
            sequence: updated.provisioningSequence,
            idempotencyKey: `api_key.revoked:${updated.id}:${updated.provisioningSequence}`,
            payload: { id: updated.id },
          },
        });
        revokedKeys.push({ id: updated.id, keyHash: updated.keyHash });
      }

      if (workspaceMirrorOutbox) {
        await tx.workspaceMirrorOutbox.create({ data: workspaceMirrorOutbox });
      }
      const contactFilters = [
        ...(target.user.email
          ? [{ email: { equals: target.user.email, mode: 'insensitive' as const } }]
          : []),
        ...(this.phoneLookup.keyForStoredPhone(target.user.phone)
          ? [{ phoneLookupKey: this.phoneLookup.keyForStoredPhone(target.user.phone)! }]
          : []),
      ];
      if (contactFilters.length > 0) {
        await tx.tenantInvite.updateMany({
          where: { tenantId, status: 'pending', OR: contactFilters },
          data: { status: 'revoked' },
        });
      }
      await tx.tenantMember.delete({ where: { id: memberId } });
      return revokedKeys;
    });
  }

  async findPendingInviteByTenantAndEmail(tenantId: string, email: string) {
    return this.prisma.tenantInvite.findFirst({
      where: {
        tenantId,
        status: 'pending',
        email: { equals: email, mode: 'insensitive' },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findPendingInviteByTenantAndPhone(tenantId: string, phone: string) {
    const phoneLookupKey = this.phoneLookup.keyFor(phone);
    if (!phoneLookupKey) return null;
    return this.prisma.tenantInvite.findFirst({
      where: {
        tenantId,
        status: 'pending',
        phoneLookupKey,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findPendingInviteByIdAndTenant(id: string, tenantId: string) {
    return this.prisma.tenantInvite.findFirst({
      where: {
        id,
        tenantId,
        status: 'pending',
      },
    });
  }

  async findPendingInvitesByVerifiedContacts(contacts: {
    email?: string | null;
    phone?: string | null;
  }) {
    const phoneLookupKey = contacts.phone
      ? this.phoneLookup.keyFor(contacts.phone)
      : null;
    const contactFilters = [
      ...(contacts.email
        ? [{ email: { equals: contacts.email, mode: 'insensitive' as const } }]
        : []),
      ...(phoneLookupKey ? [{ phoneLookupKey }] : []),
    ];
    if (contactFilters.length === 0) return [];

    return this.prisma.tenantInvite.findMany({
      where: {
        OR: contactFilters,
        status: 'pending',
        AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }],
        tenant: {
          status: 'active',
          deletedAt: null,
        },
      },
      include: TENANT_INVITE_INCLUDE,
      orderBy: { createdAt: 'asc' },
    });
  }

  async createPendingInvite(data: {
    tenantId: string;
    role: string;
    invitedByUserId: string;
    displayName?: string | null;
  } & TenantInviteContact) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM tenants
        WHERE id = ${data.tenantId}
        FOR UPDATE
      `);
      const tenant = await tx.tenant.findUnique({
        where: { id: data.tenantId },
        select: { ownerUserId: true, status: true, deletedAt: true },
      });
      if (
        !tenant
        || tenant.ownerUserId !== data.invitedByUserId
        || tenant.status !== 'active'
        || tenant.deletedAt
      ) {
        return null;
      }
      const phoneUser = data.phone
        ? await this.phoneLookup.findUser(data.phone, tx)
        : null;
      const activeMember = data.email || phoneUser
        ? await tx.tenantMember.findFirst({
          where: {
            tenantId: data.tenantId,
            status: 'active',
            ...(data.email
              ? { user: { email: { equals: data.email, mode: 'insensitive' } } }
              : { userId: phoneUser!.id }),
          },
          select: { id: true },
        })
        : null;
      if (activeMember) return null;
      const inviteContact = data.email
        ? { email: data.email }
        : { email: null, ...this.phoneLookup.inviteData(data.phone!) };
      return tx.tenantInvite.create({
        data: {
          tenantId: data.tenantId,
          role: data.role,
          invitedByUserId: data.invitedByUserId,
          displayName: data.displayName,
          ...inviteContact,
          status: 'pending',
        },
      });
    });
  }

  async updatePendingInvite(
    id: string,
    data: {
      role?: string;
      invitedByUserId: string;
      displayName?: string | null;
    },
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const invite = await tx.tenantInvite.findUnique({
          where: { id },
          select: { tenantId: true, email: true, phoneLookupKey: true },
        });
        if (!invite) return null;

        await tx.$queryRaw(Prisma.sql`
          SELECT id FROM tenants
          WHERE id = ${invite.tenantId}
          FOR UPDATE
        `);
        const tenant = await tx.tenant.findUnique({
          where: { id: invite.tenantId },
          select: { ownerUserId: true, status: true, deletedAt: true },
        });
        if (
          !tenant
          || tenant.ownerUserId !== data.invitedByUserId
          || tenant.status !== 'active'
          || tenant.deletedAt
        ) {
          return null;
        }

        const phoneUser = invite.phoneLookupKey
          ? await this.phoneLookup.findUserByKey(invite.phoneLookupKey, tx)
          : null;
        const activeMember = invite.email || phoneUser
          ? await tx.tenantMember.findFirst({
            where: {
              tenantId: invite.tenantId,
              status: 'active',
              ...(invite.email
                ? { user: { email: { equals: invite.email, mode: 'insensitive' } } }
                : { userId: phoneUser!.id }),
            },
            select: { id: true },
          })
          : null;
        if (activeMember) return null;

        return tx.tenantInvite.update({
          where: { id, status: 'pending' },
          data: {
            ...data,
            acceptedAt: null,
            expiresAt: null,
          },
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2025'
      ) {
        return null;
      }
      throw error;
    }
  }

  async revokeInvite(id: string) {
    return this.prisma.tenantInvite.updateMany({
      where: { id, status: 'pending' },
      data: { status: 'revoked' },
    });
  }

  async revokePendingInviteAsCurrentOwner(
    id: string,
    tenantId: string,
    actorUserId: string,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM tenants
        WHERE id = ${tenantId}
        FOR UPDATE
      `);
      const tenant = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: { ownerUserId: true, status: true, deletedAt: true },
      });
      if (
        !tenant
        || tenant.ownerUserId !== actorUserId
        || tenant.status !== 'active'
        || tenant.deletedAt
      ) {
        return false;
      }
      const revoked = await tx.tenantInvite.updateMany({
        where: { id, tenantId, status: 'pending' },
        data: { status: 'revoked' },
      });
      return revoked.count === 1;
    });
  }

}
