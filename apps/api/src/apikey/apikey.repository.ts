import { Injectable } from '@nestjs/common';
import { Prisma, ApiKey as PrismaApiKey } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ApiKeyRepository {
  constructor(private readonly prisma: PrismaService) {}

  // Generic API Platform quota excludes CodingPlan entitlement keys; those have
  // their own per-entitlement limit in createCodingPlanKeyWithinLimit.
  async countByTenant(tenantId: string, userId: string) {
    return this.prisma.apiKey.count({
      where: {
        tenantId,
        userId,
        codingPlanEntitlementId: null,
        deletedAt: null,
      },
    });
  }

  async countByUser(userId: string) {
    return this.prisma.apiKey.count({
      where: {
        userId,
        deletedAt: null,
      },
    });
  }

  async countByUserProduct(userId: string, productId: string | null) {
    return this.prisma.apiKey.count({
      where: {
        userId,
        productId,
        deletedAt: null,
      },
    });
  }

  async create(data: {
    id?: string;
    userId: string;
    tenantId: string;
    productId?: string | null;
    codingPlanEntitlementId?: string | null;
    name: string;
    prefix: string;
    keyHash: string;
    keyEncrypted?: string | null;
    allowedModels?: string | null;
    budgetUsd?: Prisma.Decimal | number | string | null;
    expiresAt?: Date | null;
    ipWhitelist?: string | null;
    rateLimitRpm?: number | null;
    rateLimitTpm?: number | null;
    concurrencyLimit?: number | null;
    sseConcurrency?: number | null;
    maxTokensPerCall?: number | null;
    maxMessages?: number | null;
    allowTools?: boolean;
    allowVision?: boolean;
    isActive?: boolean;
    provisioningStatus?: string;
    provisioningError?: string | null;
    provisioningSequence?: number;
    billingProvisionedSequence?: number;
    billingMirroredAt?: Date | null;
    activatedAt?: Date | null;
  }) {
    return this.prisma.apiKey.create({ data });
  }

  async createWithProvisioningOutbox(
    data: Parameters<ApiKeyRepository['create']>[0],
    payload: Prisma.InputJsonValue,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const key = await tx.apiKey.create({
        data: {
          ...data,
          provisioningSequence: data.provisioningSequence ?? 1,
          billingProvisionedSequence: data.billingProvisionedSequence ?? 0,
        },
      });
      await tx.apiKeyProvisioningOutbox.create({
        data: {
          apiKeyId: key.id,
          eventType: 'api_key.created',
          sequence: key.provisioningSequence,
          idempotencyKey: `api_key.created:${key.id}:${key.provisioningSequence}`,
          payload,
        },
      });
      return key;
    });
  }

  /**
   * API Platform keys are capped per workspace. Serialize creation for a tenant
   * so concurrent requests cannot both pass the count check.
   */
  async createApiPlatformKeyWithinWorkspaceLimit(
    data: Parameters<ApiKeyRepository['create']>[0],
    payload: Prisma.InputJsonValue,
    limit: number,
  ): Promise<{ created: PrismaApiKey | null; exceeded: boolean; memberInactive: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${data.tenantId})::bigint)`;
      const membership = await tx.tenantMember.findFirst({
        where: { tenantId: data.tenantId, userId: data.userId, status: 'active' },
        select: { id: true },
      });
      if (!membership) {
        return { created: null, exceeded: false, memberInactive: true };
      }
      const count = await tx.apiKey.count({
        where: {
          tenantId: data.tenantId,
          codingPlanEntitlementId: null,
          deletedAt: null,
        },
      });
      if (count >= limit) {
        return { created: null, exceeded: true, memberInactive: false };
      }
      const key = await tx.apiKey.create({
        data: {
          ...data,
          provisioningSequence: data.provisioningSequence ?? 1,
          billingProvisionedSequence: data.billingProvisionedSequence ?? 0,
        },
      });
      await tx.apiKeyProvisioningOutbox.create({
        data: {
          apiKeyId: key.id,
          eventType: 'api_key.created',
          sequence: key.provisioningSequence,
          idempotencyKey: `api_key.created:${key.id}:${key.provisioningSequence}`,
          payload,
        },
      });
      return { created: key, exceeded: false, memberInactive: false };
    });
  }

  /**
   * CodingPlan 套餐专属 key 的原子化创建（含每 entitlement 数量上限 + provisioning outbox）：
   * 同一事务内依次获取 workspace 和 entitlement 事务级 advisory lock，
   * 再 count + create + 入 outbox，杜绝「先查后写」竞态绕过上限。lock 在事务结束自动释放，
   * 不依赖 entitlement 行是否存在于本地库（billing 托管模式下可能不在）。
   */
  async createCodingPlanKeyWithinLimit(
    data: Parameters<ApiKeyRepository['create']>[0],
    payload: Prisma.InputJsonValue,
    codingPlanEntitlementId: string,
    limit: number,
  ): Promise<{ created: PrismaApiKey | null; exceeded: boolean; memberInactive: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${data.tenantId})::bigint)`;
      const membership = await tx.tenantMember.findFirst({
        where: { tenantId: data.tenantId, userId: data.userId, status: 'active' },
        select: { id: true },
      });
      if (!membership) {
        return { created: null, exceeded: false, memberInactive: true };
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${codingPlanEntitlementId})::bigint)`;
      const count = await tx.apiKey.count({
        where: { tenantId: data.tenantId, codingPlanEntitlementId, deletedAt: null },
      });
      if (count >= limit) {
        return { created: null, exceeded: true, memberInactive: false };
      }
      const key = await tx.apiKey.create({
        data: {
          ...data,
          provisioningSequence: data.provisioningSequence ?? 1,
          billingProvisionedSequence: data.billingProvisionedSequence ?? 0,
        },
      });
      await tx.apiKeyProvisioningOutbox.create({
        data: {
          apiKeyId: key.id,
          eventType: 'api_key.created',
          sequence: key.provisioningSequence,
          idempotencyKey: `api_key.created:${key.id}:${key.provisioningSequence}`,
          payload,
        },
      });
      return { created: key, exceeded: false, memberInactive: false };
    });
  }

  async findByTenant(
    tenantId: string,
    options: {
      userId?: string;
      limit?: number;
      productId?: string | null;
      codingPlanEntitlementId?: string | null;
      codingPlanEntitlementIdNotNull?: boolean;
    } = {},
  ) {
    return this.prisma.apiKey.findMany({
      where: {
        tenantId,
        ...(options.userId ? { userId: options.userId } : {}),
        ...(options.productId !== undefined ? { productId: options.productId } : {}),
        ...(options.codingPlanEntitlementId !== undefined
          ? { codingPlanEntitlementId: options.codingPlanEntitlementId }
          : options.codingPlanEntitlementIdNotNull
            ? { codingPlanEntitlementId: { not: null } }
            : {}),
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      ...(options.limit ? { take: options.limit } : {}),
    });
  }

  async findByUserProduct(userId: string, productId: string, options: { limit?: number } = {}) {
    return this.prisma.apiKey.findMany({
      where: {
        userId,
        productId,
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      ...(options.limit ? { take: options.limit } : {}),
    });
  }

  async findByIdAndTenant(id: string, tenantId: string, userId?: string) {
    return this.prisma.apiKey.findFirst({
      where: {
        id,
        tenantId,
        ...(userId ? { userId } : {}),
        deletedAt: null,
      },
    });
  }

  async findById(id: string) {
    return this.prisma.apiKey.findFirst({ where: { id, deletedAt: null } });
  }

  async findByIdForUser(id: string, userId: string) {
    return this.prisma.apiKey.findFirst({
      where: { id, userId, deletedAt: null },
    });
  }

  async findByIdsForUser(ids: string[], userId: string) {
    if (ids.length === 0) return [];
    return this.prisma.apiKey.findMany({
      where: {
        id: { in: ids },
        userId,
        deletedAt: null,
      },
    });
  }

  async findByIdsAndTenant(ids: string[], tenantId: string, userId?: string) {
    if (ids.length === 0) return [];
    return this.prisma.apiKey.findMany({
      where: {
        id: { in: ids },
        tenantId,
        ...(userId ? { userId } : {}),
        deletedAt: null,
      },
    });
  }

  async deleteById(id: string) {
    // Soft delete: billing keeps authoritative usage history and may still
    // reference this key mirror after the user-side key is revoked.
    return this.prisma.apiKey.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false, provisioningStatus: 'REVOKED' },
    });
  }

  async deleteByIdWithProvisioningOutbox(id: string, payload: Prisma.InputJsonValue) {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.apiKey.findUniqueOrThrow({
        where: { id },
        select: { tenantId: true },
      });
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${existing.tenantId})::bigint)`;
      const current = await tx.apiKey.findUnique({
        where: { id },
        select: { tenantId: true, deletedAt: true },
      });
      if (!current || current.tenantId !== existing.tenantId || current.deletedAt) {
        return null;
      }
      const key = await tx.apiKey.update({
        where: { id },
        data: {
          deletedAt: now,
          isActive: false,
          provisioningStatus: 'REVOKED',
          provisioningError: null,
          provisioningSequence: { increment: 1 },
        },
      });
      await tx.apiKeyProvisioningOutbox.create({
        data: {
          apiKeyId: id,
          eventType: 'api_key.revoked',
          sequence: key.provisioningSequence,
          idempotencyKey: `api_key.revoked:${id}:${key.provisioningSequence}`,
          payload,
        },
      });
      return key;
    });
  }

  async updateIsActive(id: string, isActive: boolean) {
    return this.prisma.apiKey.update({ where: { id }, data: { isActive } });
  }

  async updateIsActiveWithProvisioningOutbox(
    id: string,
    isActive: boolean,
    payload: Prisma.InputJsonValue,
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (!await this.canMutateApiKeyAfterWorkspaceLock(tx, id, isActive)) {
        return null;
      }
      const updated = await tx.apiKey.update({
        where: { id },
        data: {
          isActive,
          provisioningStatus: isActive ? 'PROVISIONING' : 'SUSPENDED',
          provisioningError: null,
          provisioningSequence: { increment: 1 },
        },
      });
      await tx.apiKeyProvisioningOutbox.create({
        data: {
          apiKeyId: id,
          eventType: 'api_key.updated',
          sequence: updated.provisioningSequence,
          idempotencyKey: `api_key.updated:${id}:${updated.provisioningSequence}`,
          payload,
        },
      });
      return updated;
    });
  }

  async updateConfigWithProvisioningOutbox(
    id: string,
    data: Prisma.ApiKeyUpdateInput,
    payload: Prisma.InputJsonValue,
    isActive: boolean,
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (!await this.canMutateApiKeyAfterWorkspaceLock(tx, id, isActive)) {
        return null;
      }
      const updated = await tx.apiKey.update({
        where: { id },
        data: {
          ...data,
          provisioningStatus: isActive ? 'PROVISIONING' : 'SUSPENDED',
          provisioningError: null,
          provisioningSequence: { increment: 1 },
        },
      });
      await tx.apiKeyProvisioningOutbox.create({
        data: {
          apiKeyId: id,
          eventType: 'api_key.updated',
          sequence: updated.provisioningSequence,
          idempotencyKey: `api_key.updated:${id}:${updated.provisioningSequence}`,
          payload,
        },
      });
      return updated;
    });
  }

  private async canMutateApiKeyAfterWorkspaceLock(
    tx: Prisma.TransactionClient,
    apiKeyId: string,
    requireActiveMembership: boolean,
  ): Promise<boolean> {
    const locator = await tx.apiKey.findUnique({
      where: { id: apiKeyId },
      select: { tenantId: true },
    });
    if (!locator) return false;

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${locator.tenantId})::bigint)`;
    const key = await tx.apiKey.findUnique({
      where: { id: apiKeyId },
      select: { tenantId: true, userId: true, deletedAt: true },
    });
    if (!key || key.tenantId !== locator.tenantId || key.deletedAt) return false;
    if (!requireActiveMembership) return true;

    const membership = await tx.tenantMember.findFirst({
      where: { tenantId: key.tenantId, userId: key.userId, status: 'active' },
      select: { id: true },
    });
    return Boolean(membership);
  }

  async findByKeyHash(keyHash: string) {
    return this.prisma.apiKey.findFirst({ where: { keyHash, deletedAt: null } });
  }

  async updateLastUsed(id: string) {
    return this.prisma.apiKey.update({
      where: { id },
      data: { lastUsedAt: new Date() },
    });
  }
}
