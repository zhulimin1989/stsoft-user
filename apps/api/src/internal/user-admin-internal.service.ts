import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Prisma, User, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { BCRYPT_SALT_ROUNDS } from '@ruidong/shared';
import { ApiKeyProvisioningOutboxService } from '../apikey/apikey-provisioning-outbox.service';
import { ApiKeyRepository } from '../apikey/apikey.repository';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { UserMirrorOutboxService } from './user-mirror-outbox.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const FALLBACK_LOCAL_PROVIDER = 'local';
const VERIFIED_USER_TYPE_ORDER = ['ENTERPRISE', 'PERSONAL'] as const;

type UserVerificationSummary = {
  type: string;
  status: string;
  updatedAt: Date;
};

type UserWithAdminRelations = Prisma.UserGetPayload<{
  include: {
    identities: {
      select: {
        id: true;
        provider: true;
        subject: true;
        email: true;
        emailVerified: true;
        createdAt: true;
      };
    };
    verifications: {
      // 与运行时一致：只取活行（已释放的历史实名不参与 userType 判定）。
      where: { releasedAt: null };
      select: {
        type: true;
        status: true;
        updatedAt: true;
      };
    };
  };
}>;

export interface UserAdminSearchParams {
  search?: string;
  status?: string;
  role?: string;
  provider?: string;
  page?: number;
  pageSize?: number;
}

export interface UserAdminApiKeyListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  email?: string;
  status?: string;
}

export interface SubscriptionIdentityTargetInput {
  key: string;
  creatorUserId: string;
  tenantId?: string | null;
  tenantType?: string | null;
  accountName?: string | null;
  billingAccountId?: string | null;
}

type SubscriptionIdentityUser = {
  id: string;
  phone: string | null;
  isActive: boolean;
  deletedAt: Date | null;
};

type EnterpriseTenantLink = {
  id: string;
  ownerUserId: string;
  billingAccountId: string | null;
};

type EnterpriseProvisioningLink = {
  userId: string;
  tenantId: string | null;
  billingAccountId: string | null;
  verificationId: string;
};

type EnterpriseVerificationLink = {
  id: string;
  userId: string;
  enterpriseName: string | null;
};

function normalizePage(value: number | undefined): number {
  return Number.isFinite(value) && value && value > 0 ? Math.floor(value) : DEFAULT_PAGE;
}

function normalizePageSize(value: number | undefined): number {
  if (!Number.isFinite(value) || !value || value <= 0) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(value), MAX_PAGE_SIZE);
}

function normalizeRole(role: string | undefined): UserRole | undefined {
  const normalized = role?.trim().toUpperCase();
  if (normalized === UserRole.ADMIN || normalized === UserRole.USER) return normalized;
  return undefined;
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function startOfDay(value: Date): Date {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

function startOfMonth(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), 1);
}

function startOfYear(value: Date): Date {
  return new Date(value.getFullYear(), 0, 1);
}

function addDays(value: Date, days: number): Date {
  const date = new Date(value);
  date.setDate(date.getDate() + days);
  return date;
}

function addMonths(value: Date, months: number): Date {
  return new Date(value.getFullYear(), value.getMonth() + months, 1);
}

function dayLabel(value: Date): string {
  return `${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`;
}

function monthLabel(value: Date): string {
  return `${pad2(value.getMonth() + 1)}月`;
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}

interface UserTrendPoint {
  date: string;
  value: number;
}

@Injectable()
export class UserAdminInternalService {
  private readonly logger = new Logger(UserAdminInternalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly apiKeyRepository: ApiKeyRepository,
    private readonly provisioningOutbox: ApiKeyProvisioningOutboxService,
    private readonly userMirrorOutbox: UserMirrorOutboxService,
    private readonly phoneLookup: PhoneLookupService,
  ) {}

  /**
   * 按 id 批量取联系方式(admin 邀请裂变等列表用)。
   *
   * 为什么需要:billing 的用户镜像表里约 4 成用户 email/phone 都是空的
   * (nprod 实测 91 个用户有 37 个),而 user 域是权威源、明文手机号在这里。
   * admin 拿 billing 返回的邀请记录后，对缺联系方式的用户来这里补齐。
   *
   * 用批量而不是逐个 getUser：一页 20 条邀请记录涉及最多 40 个用户，
   * 逐个查是 N+1，会明显拖慢列表并给 user-api 放大压力。
   *
   * 只返回展示必需的最小字段 —— 不含实名信息、不含 phoneLookupKey(盲索引)。
   * 上限 200 是为了防止调用方一次要太多把这条查询变成全表扫。
   */
  async getContactsByIds(ids: string[]) {
    const unique = Array.from(
      new Set(ids.map((id) => id?.trim()).filter((id): id is string => Boolean(id))),
    ).slice(0, 200);
    if (unique.length === 0) return { items: [] };
    const items = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, email: true, phone: true, nickname: true },
    });
    return { items };
  }

  /**
   * 为订阅列表批量解析真正可查看的身份。
   *
   * 个人账号使用订阅创建人；企业账号优先使用 ACTIVE 企业开通关系绑定的 owner。
   * 存量订阅可能仍挂在旧 team/个人账务主体上，因此允许用完全一致的企业实名名称
   * 回链，但只有唯一的 ACTIVE 企业开通候选才可跳转，歧义时绝不猜测。
   */
  async resolveSubscriptionIdentityTargets(accounts: SubscriptionIdentityTargetInput[]) {
    const normalized = accounts
      .map((account) => ({
        key: account.key?.trim(),
        creatorUserId: account.creatorUserId?.trim(),
        tenantId: account.tenantId?.trim() || null,
        tenantType: account.tenantType?.trim().toLowerCase() || null,
        accountName: account.accountName?.trim() || null,
        billingAccountId: account.billingAccountId?.trim() || null,
      }))
      .filter((account) => account.key && account.creatorUserId)
      .slice(0, 100);
    if (normalized.length === 0) return { items: [] };

    const tenantIds = unique(normalized.map((item) => item.tenantId).filter((id): id is string => Boolean(id)));
    const billingAccountIds = unique(normalized.map((item) => item.billingAccountId).filter((id): id is string => Boolean(id)));
    const enterpriseNames = unique(normalized
      .filter((item) => item.tenantType !== 'personal')
      .map((item) => item.accountName)
      .filter((name): name is string => Boolean(name)));

    const [tenantRows, referencedProvisioningRows, verificationRows] = await Promise.all([
      tenantIds.length > 0
        ? this.prisma.tenant.findMany({
            where: { id: { in: tenantIds }, type: 'enterprise', status: 'active', deletedAt: null },
            select: { id: true, ownerUserId: true, billingAccountId: true },
          })
        : Promise.resolve([]),
      tenantIds.length > 0 || billingAccountIds.length > 0
        ? this.prisma.enterpriseAccountProvisioning.findMany({
            where: {
              status: 'ACTIVE',
              OR: [
                ...(tenantIds.length > 0 ? [{ tenantId: { in: tenantIds } }] : []),
                ...(billingAccountIds.length > 0 ? [{ billingAccountId: { in: billingAccountIds } }] : []),
              ],
            },
            select: { userId: true, tenantId: true, billingAccountId: true, verificationId: true },
          })
        : Promise.resolve([]),
      enterpriseNames.length > 0
        ? this.prisma.userVerification.findMany({
            where: {
              type: 'ENTERPRISE',
              status: 'VERIFIED',
              releasedAt: null,
              enterpriseName: { in: enterpriseNames },
            },
            select: { id: true, userId: true, enterpriseName: true },
          })
        : Promise.resolve([]),
    ]);
    const tenants = tenantRows as EnterpriseTenantLink[];
    const referencedProvisionings = referencedProvisioningRows as EnterpriseProvisioningLink[];
    const verifications = verificationRows as EnterpriseVerificationLink[];

    const verificationIds = verifications.map((verification) => verification.id);
    const namedProvisionings = (verificationIds.length > 0
      ? await this.prisma.enterpriseAccountProvisioning.findMany({
          where: { verificationId: { in: verificationIds }, status: 'ACTIVE' },
          select: { userId: true, tenantId: true, billingAccountId: true, verificationId: true },
        })
      : []) as EnterpriseProvisioningLink[];
    const userIds = unique([
      ...normalized.map((item) => item.creatorUserId),
      ...tenants.map((tenant) => tenant.ownerUserId),
      ...referencedProvisionings.map((item) => item.userId),
      ...namedProvisionings.map((item) => item.userId),
    ]);
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, phone: true, isActive: true, deletedAt: true },
    });
    const userById = new Map(users.map((user) => [user.id, user]));
    const tenantById = new Map(tenants.map((tenant) => [tenant.id, tenant]));

    const enterpriseUsersByName = new Map<string, Set<string>>();
    const activeProvisioningByVerification = new Map(
      namedProvisionings.map((item) => [item.verificationId, item]),
    );
    for (const verification of verifications) {
      const name = verification.enterpriseName?.trim();
      const provisioning = activeProvisioningByVerification.get(verification.id);
      if (!name || !provisioning || provisioning.userId !== verification.userId) continue;
      const ids = enterpriseUsersByName.get(name) ?? new Set<string>();
      ids.add(provisioning.userId);
      enterpriseUsersByName.set(name, ids);
    }

    const referencedUserIds = (account: typeof normalized[number]): string[] => unique([
      ...referencedProvisionings
        .filter((item) => (
          (account.tenantId && item.tenantId === account.tenantId)
          || (account.billingAccountId && item.billingAccountId === account.billingAccountId)
        ))
        .map((item) => item.userId),
      ...(account.tenantId && tenantById.has(account.tenantId)
        ? [tenantById.get(account.tenantId)!.ownerUserId]
        : []),
    ]);

    return {
      items: normalized.map((account) => {
        const directEnterpriseIds = referencedUserIds(account);
        const namedEnterpriseIds = account.accountName
          ? [...(enterpriseUsersByName.get(account.accountName) ?? [])]
          : [];
        const enterpriseIds = directEnterpriseIds.length > 0
          ? directEnterpriseIds
          : namedEnterpriseIds;
        const explicitEnterprise = account.tenantType === 'enterprise';
        const enterpriseMatch = enterpriseIds.length > 0 || explicitEnterprise;

        if (enterpriseIds.length > 1) {
          return {
            key: account.key,
            targetUserId: null,
            status: 'AMBIGUOUS',
            source: 'ENTERPRISE_BOUND_PHONE',
            phoneMasked: null,
          };
        }
        if (enterpriseMatch) {
          return this.subscriptionIdentityResult(
            account.key,
            enterpriseIds[0] ? userById.get(enterpriseIds[0]) : undefined,
            'ENTERPRISE_BOUND_PHONE',
          );
        }
        return this.subscriptionIdentityResult(
          account.key,
          userById.get(account.creatorUserId),
          'CREATOR',
        );
      }),
    };
  }

  private subscriptionIdentityResult(
    key: string,
    user: SubscriptionIdentityUser | undefined,
    source: 'ENTERPRISE_BOUND_PHONE' | 'CREATOR',
  ) {
    if (!user) {
      return { key, targetUserId: null, status: 'MISSING', source, phoneMasked: null };
    }
    const phoneMasked = this.phoneLookup.maskStoredPhone(user.phone);
    const status = user.deletedAt
      ? 'DELETED'
      : source === 'ENTERPRISE_BOUND_PHONE' && !phoneMasked
          ? 'UNBOUND'
          : !user.isActive
            ? 'INACTIVE'
            : 'ACTIVE';
    return { key, targetUserId: user.id, status, source, phoneMasked };
  }

  async findFinanceUserIdsByContact(value: unknown): Promise<{ ids: string[] }> {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 256) {
      throw new BadRequestException('查询内容必须是 1 到 256 个字符');
    }
    const contact = value.trim();
    const [users, phoneOwner] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          deletedAt: null,
          OR: [
            { id: contact },
            { email: { equals: contact, mode: 'insensitive' } },
          ],
        },
        select: { id: true },
        take: 3,
      }),
      this.phoneLookup.findUser(contact),
    ]);
    const ids = new Set(users.map((user) => user.id));
    if (phoneOwner && !phoneOwner.deletedAt) ids.add(phoneOwner.id);
    return { ids: [...ids] };
  }

  async listUsers(page = DEFAULT_PAGE, pageSize = DEFAULT_PAGE_SIZE) {
    return this.searchUsers({ page, pageSize });
  }

  async getUserStats() {
    const now = new Date();
    const todayStart = startOfDay(now);
    const tomorrowStart = addDays(todayStart, 1);
    const sevenDaysStart = addDays(todayStart, -6);
    const monthStart = startOfMonth(now);
    const yearStart = startOfYear(now);

    const [totalUsers, todayNewUsers, sevenDays, month, year] = await Promise.all([
      this.prisma.user.count({ where: { deletedAt: null } }),
      this.countUsersInRange(todayStart, tomorrowStart),
      this.countDailyUsers(sevenDaysStart, todayStart),
      this.countDailyUsers(monthStart, todayStart),
      this.countMonthlyUsers(yearStart, startOfMonth(now)),
    ]);

    return {
      totalUsers,
      todayNewUsers,
      trends: {
        sevenDays,
        month,
        year,
      },
      generatedAt: now.toISOString(),
    };
  }

  async searchUsers(params: UserAdminSearchParams) {
    const page = normalizePage(params.page);
    const pageSize = normalizePageSize(params.pageSize);
    const where = this.buildUserWhere(params);
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          identities: {
            select: {
              id: true,
              provider: true,
              subject: true,
              email: true,
              emailVerified: true,
              createdAt: true,
            },
          },
          verifications: {
            // ⚠️ 只取活行（评审 P1）：userType() 会被已释放的历史实名污染。
            where: { releasedAt: null },
            select: {
              type: true,
              status: true,
              updatedAt: true,
            },
            orderBy: { updatedAt: 'desc' },
          },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items: items.map((user) => this.toListItem(user)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async getUser(id: string) {
    const user = await this.findUser(id);
    return {
      ...this.toPublicUser(user),
      identities: this.toIdentities(user),
      identityProviders: this.identityProviders(user),
      identityCount: user.identities.length,
      verifiedIdentityCount: user.identities.filter((identity) => identity.emailVerified).length,
      balanceCents: 0,
    };
  }

  async getUserOverview(id: string) {
    const user = await this.findUser(id);
    return {
      ...this.toPublicUser(user),
      lastLoginAt: iso(user.lastLoginAt),
      identities: this.toIdentities(user),
      subscriptions: [],
      balanceCents: 0,
      totalCredits: 0,
      quotaCredits: 0,
      bonusCredits: 0,
      productCredits: 0,
      sharedGrantCredits: 0,
      totalSpentCents: 0,
      totalRefundedCents: 0,
      netRevenueCents: 0,
    };
  }

  async getUserSubscriptions(id: string) {
    await this.ensureUserExists(id);
    return [];
  }

  async getUserApiKeys(id: string) {
    await this.ensureUserExists(id);
    const rows = await this.prisma.apiKey.findMany({
      where: { userId: id, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        prefix: true,
        isActive: true,
        lastUsedAt: true,
        createdAt: true,
      },
    });
    return rows.map((row) => ({
      ...row,
      lastUsedAt: iso(row.lastUsedAt),
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async getUserAuditLogs(id: string, page = DEFAULT_PAGE, pageSize = DEFAULT_PAGE_SIZE) {
    await this.ensureUserExists(id);
    return {
      items: [],
      total: 0,
      page: normalizePage(page),
      pageSize: normalizePageSize(pageSize),
      totalPages: 0,
    };
  }

  async listApiKeys(params: UserAdminApiKeyListParams) {
    const page = normalizePage(params.page);
    const pageSize = normalizePageSize(params.pageSize);
    const where = this.buildApiKeyWhere(params);
    const [items, total] = await Promise.all([
      this.prisma.apiKey.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              phone: true,
              nickname: true,
            },
          },
          tenant: {
            select: {
              id: true,
              name: true,
              type: true,
            },
          },
        },
      }),
      this.prisma.apiKey.count({ where }),
    ]);

    return {
      items: items.map((row) => ({
        id: row.id,
        name: row.name,
        prefix: row.prefix,
        fullPrefix: row.prefix,
        allowedModels: this.parseAllowedModels(row.allowedModels),
        isActive: row.isActive,
        createdAt: row.createdAt.toISOString(),
        lastUsedAt: iso(row.lastUsedAt),
        userId: row.userId,
        userEmail: row.user.email,
        userNickname: row.user.nickname,
        tenantId: row.tenantId,
        tenantName: row.tenant?.name ?? null,
        tenantType: row.tenant?.type ?? null,
        accountName: row.tenant?.name ?? row.user.email ?? row.user.phone ?? row.user.nickname,
        productId: row.productId,
        productName: null,
        monthlyCalls: 0,
        monthlyCost: 0,
      })),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async updateApiKeyStatus(id: string, isActive: boolean) {
    const key = await this.apiKeyRepository.findById(id);
    if (!key) throw new BadRequestException('API Key 不存在');
    if (isActive && key.provisioningStatus === 'PROVISIONING') {
      throw new BadRequestException('API Key 正在开通中，暂不能重复激活');
    }

    const payload = this.provisioningOutbox.buildMirrorPayload({
      ...key,
      isActive,
    });
    const updated = await this.apiKeyRepository.updateIsActiveWithProvisioningOutbox(
      id,
      isActive,
      payload as Prisma.InputJsonValue,
    );
    if (!updated) {
      throw new ForbiddenException('工作区成员已被停用，不能启用 API Key');
    }
    await this.redis.del(`apikey:${key.keyHash}`);
    return updated;
  }

  async revokeApiKey(id: string) {
    const key = await this.apiKeyRepository.findById(id);
    if (!key) throw new BadRequestException('API Key 不存在');

    await this.apiKeyRepository.deleteByIdWithProvisioningOutbox(id, { id });
    await this.redis.del(`apikey:${key.keyHash}`);
  }

  async createUser(
    data: { email?: string; nickname?: string; phone?: string; role?: string },
    performedBy: string,
  ) {
    const email = this.normalizeNullable(data.email);
    const phone = this.normalizeNullable(data.phone);
    if (!email && !phone) throw new BadRequestException('邮箱或手机号不能为空');

    const role = normalizeRole(data.role) ?? UserRole.USER;
    const temporaryPassword = crypto.randomBytes(12).toString('hex');
    const password = await bcrypt.hash(temporaryPassword, BCRYPT_SALT_ROUNDS);
    const nickname = this.normalizeNullable(data.nickname)
      ?? email?.split('@')[0]
      ?? phone
      ?? '';

    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          ...this.phoneLookup.writeData(phone),
          nickname,
          role,
          password,
        },
      }).catch((err: unknown) => {
        if (this.isUniqueViolation(err)) {
          throw new BadRequestException('邮箱或手机号已存在');
        }
        throw err;
      });

      const tenant = await tx.tenant.create({
        data: {
          name: this.personalTenantName(created),
          type: 'personal',
          status: 'active',
          ownerUserId: created.id,
        },
      });
      await tx.tenantMember.create({
        data: {
          tenantId: tenant.id,
          userId: created.id,
          role: 'owner',
          status: 'active',
        },
      });
      const finalUser = await tx.user.update({
        where: { id: created.id },
        data: { currentTenantId: tenant.id },
        include: { identities: true },
      });
      await this.userMirrorOutbox.enqueueWithTx(tx, finalUser, 'admin.user.created');
      return finalUser;
    });

    this.logger.log(`admin user created user=${user.id} performedBy=${performedBy}`);
    return {
      ...this.toPublicUser(user),
      oneTimePassword: temporaryPassword,
      temporaryPassword,
    };
  }

  async updateUser(
    id: string,
    data: { email?: string; nickname?: string; phone?: string; role?: string; isActive?: boolean },
    performedBy: string,
  ) {
    await this.ensureUserExists(id);
    const update: Prisma.UserUpdateInput = {};
    if ('email' in data) update.email = this.normalizeNullable(data.email);
    if ('phone' in data) {
      Object.assign(update, this.phoneLookup.writeData(this.normalizeNullable(data.phone)));
    }
    if ('nickname' in data) update.nickname = this.normalizeNullable(data.nickname) ?? '';
    if ('isActive' in data && typeof data.isActive === 'boolean') update.isActive = data.isActive;
    const role = normalizeRole(data.role);
    if (role) update.role = role;

    const updated = await this.prisma.$transaction(async (tx) => {
      const nextUser = await tx.user.update({
        where: { id },
        data: update,
        include: { identities: true },
      });
      await this.userMirrorOutbox.enqueueWithTx(tx, nextUser, 'admin.user.updated');
      return nextUser;
    }).catch((err: unknown) => {
      if (this.isUniqueViolation(err)) {
        throw new BadRequestException('邮箱或手机号已存在');
      }
      throw err;
    });
    this.logger.log(`admin user updated user=${id} performedBy=${performedBy}`);
    return this.toPublicUser(updated);
  }

  async resetUserPassword(userId: string, performedBy: string) {
    await this.ensureUserExists(userId);
    const temporaryPassword = crypto.randomBytes(12).toString('hex');
    const password = await bcrypt.hash(temporaryPassword, BCRYPT_SALT_ROUNDS);
    await this.prisma.user.update({
      where: { id: userId },
      data: { password },
    });
    this.logger.log(`admin user password reset user=${userId} performedBy=${performedBy}`);
    return {
      oneTimePassword: temporaryPassword,
      temporaryPassword,
    };
  }

  async toggleUserStatus(id: string, performedBy: string) {
    const user = await this.findUser(id);
    const updated = await this.prisma.$transaction(async (tx) => {
      const nextUser = await tx.user.update({
        where: { id },
        data: { isActive: !user.isActive },
        include: { identities: true },
      });
      await this.userMirrorOutbox.enqueueWithTx(tx, nextUser, 'admin.user.status_toggled');
      return nextUser;
    });
    this.logger.log(`admin user status toggled user=${id} active=${updated.isActive} performedBy=${performedBy}`);
    return {
      message: updated.isActive ? '已启用' : '已停用',
      data: this.toPublicUser(updated),
    };
  }

  async banUser(userId: string, reason: string | undefined, performedBy: string) {
    const user = await this.findUser(userId);
    if (!user.isActive) throw new BadRequestException('用户已处于封禁状态');
    const { updated, suspendedKeys } = await this.prisma.$transaction(async (tx) => {
      const nextUser = await tx.user.update({
        where: { id: userId },
        data: { isActive: false },
        include: { identities: true },
      });
      await this.userMirrorOutbox.enqueueWithTx(tx, nextUser, 'admin.user.banned');

      const activeKeys = await tx.apiKey.findMany({
        where: { userId, isActive: true, deletedAt: null },
      });

      for (const key of activeKeys) {
        const payload = this.provisioningOutbox.buildMirrorPayload({
          ...key,
          isActive: false,
        });
        const suspended = await tx.apiKey.update({
          where: { id: key.id },
          data: {
            isActive: false,
            provisioningSequence: { increment: 1 },
            provisioningStatus: 'SUSPENDED',
            provisioningError: null,
          },
        });
        await tx.apiKeyProvisioningOutbox.create({
          data: {
            apiKeyId: key.id,
            eventType: 'api_key.updated',
            sequence: suspended.provisioningSequence,
            idempotencyKey: `api_key.updated:${key.id}:${suspended.provisioningSequence}`,
            payload: payload as Prisma.InputJsonValue,
          },
        });
      }

      return { updated: nextUser, suspendedKeys: activeKeys };
    });
    await Promise.all(suspendedKeys.map((key) => this.redis.del(`apikey:${key.keyHash}`)));
    await this.clearUserSessions(userId);
    this.logger.log(
      `admin user banned user=${userId} performedBy=${performedBy} reason=${reason?.trim() || 'admin'}`,
    );
    return this.toPublicUser(updated);
  }

  async unbanUser(userId: string, performedBy: string) {
    const user = await this.findUser(userId);
    if (user.isActive) throw new BadRequestException('用户未被封禁');
    const updated = await this.prisma.$transaction(async (tx) => {
      const nextUser = await tx.user.update({
        where: { id: userId },
        data: { isActive: true },
        include: { identities: true },
      });
      await this.userMirrorOutbox.enqueueWithTx(tx, nextUser, 'admin.user.unbanned');
      return nextUser;
    });
    this.logger.log(`admin user unbanned user=${userId} performedBy=${performedBy}`);
    return this.toPublicUser(updated);
  }

  async redriveApiKeyProvisioningJob(id: string) {
    const job = await this.prisma.apiKeyProvisioningOutbox.findUnique({ where: { id } });
    if (!job) throw new BadRequestException('API Key provisioning outbox 任务不存在');
    if (job.status === 'SUCCEEDED') throw new BadRequestException('已成功任务不能重试');
    const key = await this.prisma.apiKey.findUnique({
      where: { id: job.apiKeyId },
      select: { provisioningSequence: true },
    });
    if (job.status === 'SUPERSEDED' || (key && job.sequence < key.provisioningSequence)) {
      throw new BadRequestException('该任务已被更高版本替代，不能重试');
    }
    return this.prisma.apiKeyProvisioningOutbox.update({
      where: { id },
      data: {
        status: 'PENDING',
        attempts: 0,
        nextRunAt: new Date(),
        lockedAt: null,
        claimedBy: null,
        lastError: null,
        processedAt: null,
      },
    });
  }

  async redriveOnboardingProvisioningJob(id: string) {
    const job = await this.prisma.onboardingProvisioningOutbox.findUnique({ where: { id } });
    if (!job) throw new BadRequestException('onboarding provisioning outbox 任务不存在');
    if (job.status === 'SUCCEEDED') throw new BadRequestException('已成功任务不能重试');
    return this.prisma.onboardingProvisioningOutbox.update({
      where: { id },
      data: {
        status: 'PENDING',
        attempts: 0,
        nextRunAt: new Date(),
        lockedAt: null,
        claimedBy: null,
        lastError: null,
        processedAt: null,
      },
    });
  }

  async redriveUserMirrorJob(id: string) {
    const job = await this.prisma.userMirrorOutbox.findUnique({ where: { id } });
    if (!job) throw new BadRequestException('user mirror outbox 任务不存在');
    if (job.status === 'SUCCEEDED') throw new BadRequestException('已成功任务不能重试');
    return this.prisma.userMirrorOutbox.update({
      where: { id },
      data: {
        status: 'PENDING',
        attempts: 0,
        nextRunAt: new Date(),
        lockedAt: null,
        claimedBy: null,
        lastError: null,
        processedAt: null,
      },
    });
  }

  async backfillUsers(users: Array<{ email: string; externalId: string; nickname?: string }>) {
    let created = 0;
    let updated = 0;
    for (const row of users) {
      const email = this.normalizeNullable(row.email);
      if (!email) continue;
      const existing = await this.prisma.user.findUnique({ where: { email } });
      if (existing) {
        await this.prisma.user.update({
          where: { id: existing.id },
          data: {
            externalId: row.externalId || existing.externalId,
            nickname: this.normalizeNullable(row.nickname) ?? existing.nickname,
          },
        });
        updated += 1;
      } else {
        await this.createUser({
          email,
          nickname: row.nickname,
        }, 'backfill');
        created += 1;
      }
      if (row.externalId) {
        const user = await this.prisma.user.findUnique({ where: { email } });
        if (user) {
          await this.prisma.userIdentity.upsert({
            where: { provider_subject: { provider: 'auth0', subject: row.externalId } },
            update: { userId: user.id, email },
            create: {
              userId: user.id,
              provider: 'auth0',
              subject: row.externalId,
              email,
              emailVerified: false,
            },
          });
        }
      }
    }
    return { created, updated };
  }

  private buildUserWhere(params: UserAdminSearchParams): Prisma.UserWhereInput {
    const and: Prisma.UserWhereInput[] = [{ deletedAt: null }];
    const search = params.search?.trim();
    if (search) {
      and.push({
        OR: [
          { id: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search, mode: 'insensitive' } },
          { nickname: { contains: search, mode: 'insensitive' } },
          {
            identities: {
              some: {
                OR: [
                  { email: { contains: search, mode: 'insensitive' } },
                  { subject: { contains: search, mode: 'insensitive' } },
                ],
              },
            },
          },
        ],
      });
    }

    if (params.status === 'active') and.push({ isActive: true });
    if (params.status === 'inactive' || params.status === 'disabled') {
      and.push({ isActive: false });
    }

    const role = normalizeRole(params.role);
    if (role) and.push({ role });

    const provider = params.provider?.trim().toLowerCase();
    if (provider && provider !== 'all') {
      if (provider === FALLBACK_LOCAL_PROVIDER) {
        and.push({ identities: { none: {} } });
      } else {
        and.push({ identities: { some: { provider } } });
      }
    }

    return and.length === 1 ? and[0] : { AND: and };
  }

  private countUsersInRange(start: Date, end: Date): Promise<number> {
    return this.prisma.user.count({
      where: {
        deletedAt: null,
        createdAt: { gte: start, lt: end },
      },
    });
  }

  private async countDailyUsers(start: Date, endInclusive: Date): Promise<UserTrendPoint[]> {
    const dates: Date[] = [];
    for (let cursor = new Date(start); cursor <= endInclusive; cursor = addDays(cursor, 1)) {
      dates.push(new Date(cursor));
    }
    const values = await Promise.all(
      dates.map((date) => this.countUsersInRange(date, addDays(date, 1))),
    );
    return dates.map((date, index) => ({
      date: dayLabel(date),
      value: values[index] ?? 0,
    }));
  }

  private async countMonthlyUsers(start: Date, endInclusive: Date): Promise<UserTrendPoint[]> {
    const months: Date[] = [];
    for (let cursor = new Date(start); cursor <= endInclusive; cursor = addMonths(cursor, 1)) {
      months.push(new Date(cursor));
    }
    const values = await Promise.all(
      months.map((date) => this.countUsersInRange(date, addMonths(date, 1))),
    );
    return months.map((date, index) => ({
      date: monthLabel(date),
      value: values[index] ?? 0,
    }));
  }

  private buildApiKeyWhere(params: UserAdminApiKeyListParams): Prisma.ApiKeyWhereInput {
    const and: Prisma.ApiKeyWhereInput[] = [{ deletedAt: null }];
    if (params.status === 'active') and.push({ isActive: true });
    if (params.status === 'inactive' || params.status === 'disabled') {
      and.push({ isActive: false });
    }

    const search = params.search?.trim();
    if (search) {
      and.push({
        OR: [
          { prefix: { contains: search, mode: 'insensitive' } },
          { name: { contains: search, mode: 'insensitive' } },
          { user: { email: { contains: search, mode: 'insensitive' } } },
          { user: { phone: { contains: search, mode: 'insensitive' } } },
        ],
      });
    }

    const email = params.email?.trim();
    if (email) {
      and.push({ user: { email: { contains: email, mode: 'insensitive' } } });
    }

    return and.length === 1 ? and[0] : { AND: and };
  }

  private async findUser(id: string): Promise<UserWithAdminRelations> {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      include: {
        identities: {
          select: {
            id: true,
            provider: true,
            subject: true,
            email: true,
            emailVerified: true,
            createdAt: true,
          },
        },
        verifications: {
          // ⚠️ 只取活行（评审 P1）：userType() 会被已释放的历史实名污染。
          where: { releasedAt: null },
          select: {
            type: true,
            status: true,
            updatedAt: true,
          },
          orderBy: { updatedAt: 'desc' },
        },
      },
    });
    if (!user) throw new BadRequestException('用户不存在');
    return user;
  }

  private async ensureUserExists(id: string): Promise<void> {
    await this.findUser(id);
  }

  private toListItem(user: UserWithAdminRelations) {
    const identityProviders = this.identityProviders(user);
    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      userType: this.userType(user),
      userTypes: this.userTypes(user),
      nickname: user.nickname,
      role: user.role,
      isActive: user.isActive,
      createdAt: user.createdAt.toISOString(),
      lastLoginAt: iso(user.lastLoginAt),
      identityCount: user.identities.length,
      identityProviders,
      verifiedIdentityCount: user.identities.filter((identity) => identity.emailVerified).length,
    };
  }

  private toPublicUser(user: User & { verifications?: UserVerificationSummary[] }) {
    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      userType: this.userType(user),
      userTypes: this.userTypes(user),
      nickname: user.nickname,
      avatar: user.avatar,
      role: user.role,
      isActive: user.isActive,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }

  private toIdentities(user: UserWithAdminRelations) {
    return user.identities.map((identity) => ({
      id: identity.id,
      provider: identity.provider,
      subject: identity.subject,
      email: identity.email,
      emailVerified: identity.emailVerified,
      createdAt: identity.createdAt.toISOString(),
    }));
  }

  private identityProviders(user: UserWithAdminRelations): string[] {
    const providers = unique(
      user.identities
        .map((identity) => identity.provider.trim().toLowerCase())
        .filter(Boolean),
    );
    return providers.length > 0 ? providers : [FALLBACK_LOCAL_PROVIDER];
  }

  private userType(user: { verifications?: UserVerificationSummary[] }): string | null {
    const verifications = user.verifications ?? [];
    const verified = verifications.find((verification) => verification.status === 'VERIFIED');
    const fallback = verifications[0];
    return verified?.type ?? fallback?.type ?? null;
  }

  private userTypes(user: { verifications?: UserVerificationSummary[] }): string[] {
    const verifiedTypes = new Set(
      (user.verifications ?? [])
        .filter((verification) => verification.status === 'VERIFIED')
        .map((verification) => verification.type.trim().toUpperCase()),
    );
    return VERIFIED_USER_TYPE_ORDER.filter((type) => verifiedTypes.has(type));
  }

  private normalizeNullable(value: string | null | undefined): string | null {
    const normalized = value?.trim();
    return normalized ? normalized : null;
  }

  private parseAllowedModels(raw: string | null): string[] {
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      // Legacy rows may store comma-separated values.
    }
    return raw.split(',').map((item) => item.trim()).filter(Boolean);
  }

  private personalTenantName(user: { email: string | null; phone: string | null; nickname: string; id: string }) {
    const label = user.nickname || user.email || user.phone || user.id;
    return `${label} Workspace`;
  }

  private async clearUserSessions(userId: string) {
    try {
      const sessionKeys = await this.redis.keys(`session:${userId}:*`);
      if (sessionKeys.length > 0) await this.redis.del(...sessionKeys);
    } catch (err) {
      this.logger.warn(`failed to clear sessions for user=${userId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && 'code' in err &&
      (err as { code?: string }).code === 'P2002';
  }

  private isRecordNotFound(err: unknown): boolean {
    return typeof err === 'object' && err !== null && 'code' in err &&
      (err as { code?: string }).code === 'P2025';
  }
}
