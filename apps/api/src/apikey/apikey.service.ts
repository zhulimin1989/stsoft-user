import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { RedisService } from '../redis/redis.service';
import { ApiKeyRepository } from './apikey.repository';
import { BillingApiKeyMirrorSummary } from '../billing/billing-internal.client';
import { BillingProvisioningClient } from '../billing/billing-provisioning.client';
import { TenantService } from '../tenant/tenant.service';
import { VerificationService } from '../verification/verification.service';
import { centsToUsd, usdNumber } from '../billing/money';
import { apiKeyHashCandidates, hashApiKey } from './api-key-hash';
import { decrypt, encrypt } from '../common/utils/crypto';
import { resolveEncryptionKey } from '../common/utils/encryption-key';
import { ApiKey, API_KEY_PREFIX_LENGTH, RATE_LIMIT_PER_KEY, TenantRole, type UpdateApiKeyInput } from '@ruidong/shared';
import { ApiKey as PrismaApiKey, Prisma } from '@prisma/client';
import { ApiKeyProvisioningOutboxService } from './apikey-provisioning-outbox.service';

interface ApiKeyGatewayLimits {
  expiresAt?: string | null;
  ipWhitelist?: string[] | null;
  rateLimitRpm?: number | null;
  rateLimitTpm?: number | null;
  concurrencyLimit?: number | null;
  sseConcurrency?: number | null;
  maxTokensPerCall?: number | null;
  maxMessages?: number | null;
  allowTools?: boolean;
  allowVision?: boolean;
}

interface GetUserKeysOptions {
  includeSpend?: boolean;
  limit?: number;
  productId?: string | null;
}

type ApiKeyDomain = 'api-platform' | 'token-plan' | 'any';

interface ListUserKeysOptions extends GetUserKeysOptions {
  keyDomain?: ApiKeyDomain;
  codingPlanEntitlementId?: string | null;
  productTenantId?: string | null;
}

interface TenantKeyAccess {
  tenantId: string;
  role: TenantRole;
}

const WORKSPACE_KEY_ADMIN_ROLES = new Set<TenantRole>(['owner']);

// CodingPlan 每个 entitlement 的专属 Key 数量上限（env 可配，默认 5；全档一致）。
const DEFAULT_CODING_PLAN_KEYS_PER_ENTITLEMENT_LIMIT = 5;
const MAX_API_PLATFORM_KEYS_PER_WORKSPACE = 200;
// CodingPlanEntitlement.fulfillmentMode 为转售时的取值；其余视为自营。
const RESALE_FULFILLMENT_MODE = 'provider_resale';

function readModelDisplayName(row: unknown): string | undefined {
  if (!row || typeof row !== 'object') return undefined;
  const record = row as { displayName?: unknown; modelId?: unknown };
  for (const candidate of [record.displayName, record.modelId]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return undefined;
}

@Injectable()
export class ApiKeyService {
  private readonly logger = new Logger(ApiKeyService.name);

  constructor(
    private readonly apiKeyRepository: ApiKeyRepository,
    private readonly redis: RedisService,
    private readonly verification: VerificationService,
    @Optional() private readonly billingProvisioning?: BillingProvisioningClient,
    @Optional() private readonly provisioningOutbox?: ApiKeyProvisioningOutboxService,
    @Optional() private readonly tenantService?: TenantService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async createApiPlatformKey(
    userId: string,
    name: string,
    allowedModels?: string[],
    budgetCents?: number | null,
    productId?: string | null,
    requestedTenantId?: string | null,
    gatewayLimits: ApiKeyGatewayLimits = {},
  ): Promise<{ key: ApiKey; plainKey: string }> {
    return this.createKey(
      userId,
      name,
      allowedModels,
      budgetCents,
      productId,
      null,
      requestedTenantId ?? null,
      gatewayLimits,
    );
  }

  async createTokenPlanKey(
    userId: string,
    codingPlanEntitlementId: string,
    name: string,
    allowedModels?: string[],
    budgetCents?: number | null,
    productId?: string | null,
    requestedTenantId?: string | null,
    gatewayLimits: ApiKeyGatewayLimits = {},
  ): Promise<{ key: ApiKey; plainKey: string }> {
    const entitlementId = this.normalizeOptionalString(codingPlanEntitlementId);
    if (!entitlementId) {
      throw new BadRequestException('CodingPlan 权益 ID 不能为空');
    }
    return this.createKey(
      userId,
      name,
      allowedModels,
      budgetCents,
      productId,
      entitlementId,
      requestedTenantId ?? null,
      gatewayLimits,
    );
  }

  async getApiPlatformKeys(
    userId: string,
    requestedTenantId?: string | null,
    options: GetUserKeysOptions = {},
  ): Promise<ApiKey[]> {
    return this.listUserKeys(userId, requestedTenantId, {
      ...options,
      keyDomain: 'api-platform',
    });
  }

  async getTokenPlanKeys(
    userId: string,
    requestedTenantId?: string | null,
    options: GetUserKeysOptions = {},
  ): Promise<ApiKey[]> {
    const productId = this.normalizeOptionalString(options.productId);
    if (!productId) {
      throw new BadRequestException('productId 必填');
    }
    return this.listUserKeys(userId, requestedTenantId, {
      ...options,
      productId,
      keyDomain: 'token-plan',
    });
  }

  async getTokenPlanEntitlementKeys(
    userId: string,
    codingPlanEntitlementId: string,
    options: GetUserKeysOptions = {},
  ): Promise<ApiKey[]> {
    const entitlementId = this.normalizeOptionalString(codingPlanEntitlementId);
    if (!entitlementId) {
      throw new BadRequestException('CodingPlan 权益 ID 不能为空');
    }
    const requestedProductId = this.normalizeOptionalString(options.productId);
    const entitlementBinding = await this.assertCodingPlanEntitlementBinding(
      entitlementId,
      userId,
      requestedProductId,
    );
    return this.listUserKeys(userId, entitlementBinding.tenantId, {
      ...options,
      productId: entitlementBinding.productId,
      productTenantId: entitlementBinding.tenantId,
      keyDomain: 'token-plan',
      codingPlanEntitlementId: entitlementId,
    });
  }

  async revealApiPlatformKey(
    keyId: string,
    userId: string,
    requestedTenantId?: string | null,
  ): Promise<{ plainKey: string }> {
    const key = await this.findApiPlatformKeyForAccess(keyId, userId, requestedTenantId);
    return { plainKey: this.decryptApiKeyPlaintext(key) };
  }

  async revealTokenPlanKey(keyId: string, userId: string): Promise<{ plainKey: string }> {
    const key = await this.findTokenPlanKeyForAccess(keyId, userId);
    return { plainKey: this.decryptApiKeyPlaintext(key) };
  }

  async deleteApiPlatformKey(keyId: string, userId: string, requestedTenantId?: string | null): Promise<void> {
    const key = await this.findApiPlatformKeyForAccess(keyId, userId, requestedTenantId);
    await this.apiKeyRepository.deleteByIdWithProvisioningOutbox(keyId, { id: keyId });
    await this.redis.del(`apikey:${key.keyHash}`);
  }

  async deleteTokenPlanKey(keyId: string, userId: string): Promise<void> {
    const key = await this.findTokenPlanKeyForAccess(keyId, userId);
    await this.apiKeyRepository.deleteByIdWithProvisioningOutbox(keyId, { id: keyId });
    await this.redis.del(`apikey:${key.keyHash}`);
  }

  async toggleApiPlatformKey(
    keyId: string,
    userId: string,
    isActive: boolean,
    requestedTenantId?: string | null,
  ): Promise<ApiKey> {
    const key = await this.findApiPlatformKeyForAccess(keyId, userId, requestedTenantId);
    return this.toggleAccessibleKey(key, keyId, isActive);
  }

  async updateApiPlatformKey(
    keyId: string,
    userId: string,
    requestedTenantId: string | null | undefined,
    input: UpdateApiKeyInput,
  ): Promise<ApiKey> {
    const key = await this.findApiPlatformKeyForAccess(keyId, userId, requestedTenantId);
    const { data, nextKey } = await this.buildApiKeyUpdate(key, input);
    const payload = this.getRequiredProvisioningOutbox().buildMirrorPayload(nextKey);
    const updated = await this.apiKeyRepository.updateConfigWithProvisioningOutbox(
      keyId,
      data,
      payload as Prisma.InputJsonValue,
      nextKey.isActive,
    );
    if (!updated) {
      throw new ForbiddenException('工作区成员已被停用，不能更新启用中的 API Key');
    }
    await this.redis.del(`apikey:${key.keyHash}`);
    const usageUsd = await this.getApiKeySpend(keyId);
    return this.toApiKey(updated, usageUsd);
  }

  async toggleTokenPlanKey(keyId: string, userId: string, isActive: boolean): Promise<ApiKey> {
    const key = await this.findTokenPlanKeyForAccess(keyId, userId);
    return this.toggleAccessibleKey(key, keyId, isActive);
  }

  async createKey(
    userId: string,
    name: string,
    allowedModels?: string[],
    budgetCents?: number | null,
    productId?: string | null,
    codingPlanEntitlementId?: string | null,
    requestedTenantIdOrGatewayLimits?: string | null | ApiKeyGatewayLimits,
    gatewayLimits: ApiKeyGatewayLimits = {},
  ): Promise<{ key: ApiKey; plainKey: string }> {
    const requestedTenantId =
      typeof requestedTenantIdOrGatewayLimits === 'object' && requestedTenantIdOrGatewayLimits !== null
        ? null
        : requestedTenantIdOrGatewayLimits;
    const effectiveGatewayLimits =
      typeof requestedTenantIdOrGatewayLimits === 'object' && requestedTenantIdOrGatewayLimits !== null
        ? requestedTenantIdOrGatewayLimits
        : gatewayLimits;
    const normalizedEntitlementId = this.normalizeOptionalString(codingPlanEntitlementId) ?? null;
    const requestedProductId = this.normalizeOptionalString(productId) ?? null;
    // 计费分界硬闸：无 entitlement 的通用 key 不得绑定 CODING_PLAN 产品（须从套餐页创建专属 Key）。
    if (!normalizedEntitlementId && requestedProductId) {
      await this.assertNotCodingPlanProduct(requestedProductId);
    }
    const billingProductId = normalizedEntitlementId
      ? requestedProductId ?? undefined
      : await this.resolveBillingProductIdForMirror(productId);
    const entitlementBinding = normalizedEntitlementId
      ? await this.assertCodingPlanEntitlementBinding(normalizedEntitlementId, userId, billingProductId)
      : null;
    const tenantId = entitlementBinding?.tenantId
      ?? (await this.resolveTenantAccess(userId, requestedTenantId, ['owner', 'member'])).tenantId;
    // 创建 Key 前置实名校验：前端 /api-keys 有 RealnameGate，直调接口必须由服务端兜底。
    // 放在 tenant 解析之后（Key 归属工作区已确定），早于任何写入 / 计费镜像。
    await this.verification.assertCanCreateApiKey(userId, tenantId);
    const effectiveBillingProductId = entitlementBinding?.productId ?? billingProductId;
    // 自营 entitlement（非转售）：套餐专属 key，限额由套餐配额池承担，不应用 key 级缺省限流。
    const isSelfOperatedEntitlement =
      Boolean(entitlementBinding) && entitlementBinding!.fulfillmentMode !== RESALE_FULFILLMENT_MODE;
    const normalizedAllowedModels = allowedModels === undefined
      ? undefined
      : this.normalizeAllowedModels(allowedModels);
    const rawKey = `rk-${crypto.randomBytes(32).toString('hex')}`;
    const prefix = rawKey.slice(0, API_KEY_PREFIX_LENGTH + 3); // "rk-" + 8 chars
    const keyHash = hashApiKey(rawKey);
    const keyEncrypted = this.encryptApiKeyPlaintext(rawKey);
    const normalizedProductId = this.normalizeOptionalString(effectiveBillingProductId) ?? null;
    if (
      !normalizedEntitlementId &&
      normalizedProductId &&
      normalizedAllowedModels &&
      normalizedAllowedModels.length > 0
    ) {
      await this.assertAllowedModelsWithinPaygProduct(normalizedProductId, normalizedAllowedModels);
    }
    const allowedModelsJson = normalizedAllowedModels === undefined
      ? null
      : JSON.stringify(normalizedAllowedModels);
    const budgetUsd = budgetCents == null ? null : centsToUsd(budgetCents);
    const expiresAt = this.normalizeExpiresAt(effectiveGatewayLimits.expiresAt ?? null);
    const apiKeyId = crypto.randomUUID();
    const keyData = {
      id: apiKeyId,
      userId,
      tenantId,
      productId: normalizedProductId,
      codingPlanEntitlementId: normalizedEntitlementId,
      name,
      prefix,
      keyHash,
      keyEncrypted,
      // The plaintext may be returned immediately, but no key is locally
      // ACTIVE until Billing receives Publisher's atomic activation receipt.
      // This applies equally to API Platform and CodingPlan entitlement keys.
      isActive: false,
      provisioningStatus: 'PROVISIONING',
      allowedModels: allowedModelsJson,
      budgetUsd,
      expiresAt,
      ipWhitelist: this.stringifyStringArray(effectiveGatewayLimits.ipWhitelist ?? null),
      rateLimitRpm: effectiveGatewayLimits.rateLimitRpm === undefined
        ? (isSelfOperatedEntitlement ? null : RATE_LIMIT_PER_KEY)
        : this.normalizePositiveInt(effectiveGatewayLimits.rateLimitRpm),
      rateLimitTpm: this.normalizePositiveInt(effectiveGatewayLimits.rateLimitTpm ?? null),
      concurrencyLimit: this.normalizePositiveInt(effectiveGatewayLimits.concurrencyLimit ?? null),
      sseConcurrency: this.normalizePositiveInt(effectiveGatewayLimits.sseConcurrency ?? null),
      maxTokensPerCall: this.normalizePositiveInt(effectiveGatewayLimits.maxTokensPerCall ?? null),
      maxMessages: this.normalizePositiveInt(effectiveGatewayLimits.maxMessages ?? null),
      allowTools: effectiveGatewayLimits.allowTools ?? true,
      allowVision: effectiveGatewayLimits.allowVision ?? true,
      activatedAt: null,
      lastUsedAt: null,
      deletedAt: null,
    };
    const mirrorPayload = this.getRequiredProvisioningOutbox().buildMirrorPayload(
      {
        ...keyData,
        isActive: true,
      } as PrismaApiKey,
      effectiveBillingProductId,
    );
    // CodingPlan entitlement 和 API Platform 都在事务内 advisory-lock + count + create + outbox，
    // 保证数量上限不会被并发创建绕过。
    let created: PrismaApiKey;
    if (normalizedEntitlementId) {
      const perEntitlementLimit = this.codingPlanKeysPerEntitlementLimit();
      const result = await this.apiKeyRepository.createCodingPlanKeyWithinLimit(
        keyData,
        mirrorPayload as Prisma.InputJsonValue,
        normalizedEntitlementId,
        perEntitlementLimit,
      );
      if (result.memberInactive) {
        throw new ForbiddenException('工作区成员已被停用，不能创建 API Key');
      }
      if (result.exceeded || !result.created) {
        throw new BadRequestException(`每个套餐最多创建 ${perEntitlementLimit} 个专属 API Key`);
      }
      created = result.created;
    } else {
      const result = await this.apiKeyRepository.createApiPlatformKeyWithinWorkspaceLimit(
        keyData,
        mirrorPayload as Prisma.InputJsonValue,
        MAX_API_PLATFORM_KEYS_PER_WORKSPACE,
      );
      if (result.memberInactive) {
        throw new ForbiddenException('工作区成员已被停用，不能创建 API Key');
      }
      if (result.exceeded || !result.created) {
        throw new BadRequestException(`每个 Workspace 最多创建 ${MAX_API_PLATFORM_KEYS_PER_WORKSPACE} 个 API Key`);
      }
      created = result.created;
    }
    const apiKey = this.toApiKey(created, 0);
    if (effectiveBillingProductId) {
      apiKey.productId = effectiveBillingProductId;
    }
    if (normalizedEntitlementId) {
      apiKey.codingPlanEntitlementId = normalizedEntitlementId;
    }
    return {
      key: apiKey,
      plainKey: rawKey,
    };
  }

  async revealKey(
    keyId: string,
    userId: string,
    requestedTenantId?: string | null,
  ): Promise<{ plainKey: string }> {
    const productKey = await this.findApiKeyForUser(keyId, userId);
    if (productKey?.codingPlanEntitlementId) {
      await this.assertTenantAccessForKey(userId, productKey.tenantId, ['owner', 'member']);
      return { plainKey: this.decryptApiKeyPlaintext(productKey) };
    }

    const access = await this.resolveTenantAccess(userId, requestedTenantId, ['owner', 'member']);
    const keyUserId = this.canAccessWorkspaceKeys(access.role) ? undefined : userId;
    const key = await this.apiKeyRepository.findByIdAndTenant(keyId, access.tenantId, keyUserId);
    if (!key) {
      throw new NotFoundException('API Key 不存在');
    }
    return { plainKey: this.decryptApiKeyPlaintext(key) };
  }

  async getUserKeys(
    userId: string,
    requestedTenantId?: string | null,
    options: GetUserKeysOptions = {},
  ): Promise<ApiKey[]> {
    return this.getApiPlatformKeys(userId, requestedTenantId, options);
  }

  private async listUserKeys(
    userId: string,
    requestedTenantId?: string | null,
    options: ListUserKeysOptions = {},
  ): Promise<ApiKey[]> {
    const productId = this.normalizeOptionalString(options.productId);
    const keyDomain = options.keyDomain ?? 'any';
    const entitlementFilter = options.codingPlanEntitlementId === undefined
      ? undefined
      : this.normalizeOptionalString(options.codingPlanEntitlementId) ?? null;
    if (productId) {
      // 注：队友在 test(75e6c31) 已用 resolveTenantAccess(活跃工作区) 重构此分支，
      // 已覆盖本次「跨工作区 key 串显/无法删除」修复（缺 productTenantId 不再回退 personalTenant），
      // 故合并取队友版本，本次单独修复作废。
      const access = options.productTenantId
        ? await this.assertTenantAccessForKey(userId, options.productTenantId, ['owner', 'member'])
        : await this.resolveTenantAccess(userId, requestedTenantId);
      const keyUserId = this.canAccessWorkspaceKeys(access.role) ? undefined : userId;
      const mirrorById = await this.getProductMirrorById(keyUserId, access.tenantId, productId);
      const keys = mirrorById
        ? await this.findApiKeysByIdsForTenant(Array.from(mirrorById.keys()), access.tenantId, keyUserId)
        : await this.apiKeyRepository.findByTenant(access.tenantId, {
            userId: keyUserId,
            limit: options.limit,
            productId,
            ...this.repositoryKeyDomainFilter(keyDomain, entitlementFilter),
          });
      const keyById = new Map(keys.map((key: PrismaApiKey) => [key.id, key]));
      const orderedKeys = mirrorById
        ? Array.from(mirrorById.keys())
            .map((id) => keyById.get(id))
            .filter((key): key is PrismaApiKey => Boolean(key))
        : keys;
      const visibleKeys = orderedKeys
        .filter((key) => this.matchesKeyDomain(key, mirrorById?.get(key.id), keyDomain, entitlementFilter))
        .slice(0, options.limit);
      if (options.includeSpend === false) {
        return visibleKeys.map((k: PrismaApiKey) => this.toApiKey(k, 0, mirrorById?.get(k.id)));
      }
      const spendByKeyId = await this.getApiKeySpendById(visibleKeys.map((k: PrismaApiKey) => k.id));
      return visibleKeys.map((k: PrismaApiKey) => this.toApiKey(k, spendByKeyId.get(k.id) ?? 0, mirrorById?.get(k.id)));
    }

    const access = await this.resolveTenantAccess(userId, requestedTenantId);
    const keyUserId = this.canAccessWorkspaceKeys(access.role) ? undefined : userId;
    const keys = await this.apiKeyRepository.findByTenant(access.tenantId, {
      userId: keyUserId,
      limit: options.limit,
      ...this.repositoryKeyDomainFilter(keyDomain, entitlementFilter),
    });
    const visibleKeys = keys.filter((key) => this.matchesKeyDomain(key, undefined, keyDomain, entitlementFilter));
    if (options.includeSpend === false) {
      return visibleKeys.map((k: PrismaApiKey) => this.toApiKey(k, 0));
    }
    const spendByKeyId = await this.getApiKeySpendById(
      visibleKeys.map((k: PrismaApiKey) => k.id),
    );

    return visibleKeys.map((k: PrismaApiKey) => this.toApiKey(k, spendByKeyId.get(k.id) ?? 0));
  }

  async deleteKey(keyId: string, userId: string, requestedTenantId?: string | null): Promise<void> {
    const productKey = await this.findApiKeyForUser(keyId, userId);
    if (productKey?.codingPlanEntitlementId) {
      await this.assertTenantAccessForKey(userId, productKey.tenantId, ['owner', 'member']);
      await this.apiKeyRepository.deleteByIdWithProvisioningOutbox(keyId, { id: keyId });
      await this.redis.del(`apikey:${productKey.keyHash}`);
      return;
    }

    const access = await this.resolveTenantAccess(userId, requestedTenantId, ['owner', 'member']);
    const keyUserId = this.canAccessWorkspaceKeys(access.role) ? undefined : userId;
    const key = await this.apiKeyRepository.findByIdAndTenant(keyId, access.tenantId, keyUserId);
    if (!key) {
      throw new NotFoundException('API Key 不存在');
    }
    await this.apiKeyRepository.deleteByIdWithProvisioningOutbox(keyId, { id: keyId });
    // 清除 Redis 缓存
    await this.redis.del(`apikey:${key.keyHash}`);
  }

  async toggleKey(
    keyId: string,
    userId: string,
    isActive: boolean,
    requestedTenantId?: string | null,
  ): Promise<ApiKey> {
    const productKey = await this.findApiKeyForUser(keyId, userId);
    if (productKey?.codingPlanEntitlementId) {
      await this.assertTenantAccessForKey(userId, productKey.tenantId, ['owner', 'member']);
      this.assertCanQueueActivation(productKey, isActive);
      const payload = this.getRequiredProvisioningOutbox().buildMirrorPayload({
        ...productKey,
        isActive,
      });
      const updated = await this.apiKeyRepository.updateIsActiveWithProvisioningOutbox(
        keyId,
        isActive,
        payload as Prisma.InputJsonValue,
      );
      if (!updated) {
        throw new ForbiddenException('工作区成员已被停用，不能启用 API Key');
      }
      await this.redis.del(`apikey:${productKey.keyHash}`);
      const usageUsd = await this.getApiKeySpend(keyId);
      return this.toApiKey(updated, usageUsd);
    }

    const access = await this.resolveTenantAccess(userId, requestedTenantId, ['owner', 'member']);
    const keyUserId = this.canAccessWorkspaceKeys(access.role) ? undefined : userId;
    const key = await this.apiKeyRepository.findByIdAndTenant(keyId, access.tenantId, keyUserId);
    if (!key) {
      throw new NotFoundException('API Key 不存在');
    }
    this.assertCanQueueActivation(key, isActive);
    const payload = this.getRequiredProvisioningOutbox().buildMirrorPayload({
      ...key,
      isActive,
    });
    const updated = await this.apiKeyRepository.updateIsActiveWithProvisioningOutbox(
      keyId,
      isActive,
      payload as Prisma.InputJsonValue,
    );
    if (!updated) {
      throw new ForbiddenException('工作区成员已被停用，不能启用 API Key');
    }
    // 更新 Redis 缓存
    await this.redis.del(`apikey:${key.keyHash}`);
    const usageUsd = await this.getApiKeySpend(keyId);
    return this.toApiKey(updated, usageUsd);
  }

  async getBudgetStatus(apiKeyId: string): Promise<{
    budgetCents: number | null;
    usageCents: number;
  }> {
    const key = await this.apiKeyRepository.findById(apiKeyId);
    if (!key) {
      throw new NotFoundException('API Key 不存在');
    }

    const usageUsd = await this.getApiKeySpend(apiKeyId);

    return {
      budgetCents: key.budgetUsd == null ? null : Math.round(usdNumber(key.budgetUsd) * 100),
      usageCents: Math.round(usageUsd * 100),
    };
  }

  private async buildApiKeyUpdate(
    key: PrismaApiKey,
    input: UpdateApiKeyInput,
  ): Promise<{ data: Prisma.ApiKeyUpdateInput; nextKey: PrismaApiKey }> {
    const data: Prisma.ApiKeyUpdateInput = {};
    const nextKey: PrismaApiKey = { ...key };

    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name) throw new BadRequestException('Key 名称不能为空');
      data.name = name;
      nextKey.name = name;
    }

    if (input.allowedModels !== undefined) {
      if (input.allowedModels === null) {
        data.allowedModels = null;
        nextKey.allowedModels = null;
      } else {
        const allowedModels = this.normalizeAllowedModels(input.allowedModels);
        if (allowedModels.length === 0) {
          throw new BadRequestException('请至少选择一个模型');
        }
        if (key.productId) {
          await this.assertAllowedModelsWithinPaygProduct(key.productId, allowedModels);
        }
        const allowedModelsJson = JSON.stringify(allowedModels);
        data.allowedModels = allowedModelsJson;
        nextKey.allowedModels = allowedModelsJson;
      }
    }

    if (input.budgetCents !== undefined) {
      const budgetUsd = input.budgetCents == null ? null : centsToUsd(input.budgetCents);
      data.budgetUsd = budgetUsd;
      nextKey.budgetUsd = budgetUsd;
    }

    if (input.expiresAt !== undefined) {
      const expiresAt = this.normalizeExpiresAt(input.expiresAt ?? null);
      data.expiresAt = expiresAt;
      nextKey.expiresAt = expiresAt;
    }

    if (input.ipWhitelist !== undefined) {
      const ipWhitelist = this.stringifyStringArray(input.ipWhitelist ?? null);
      data.ipWhitelist = ipWhitelist;
      nextKey.ipWhitelist = ipWhitelist;
    }

    if (input.rateLimitRpm !== undefined) {
      const rateLimitRpm = this.normalizePositiveInt(input.rateLimitRpm ?? null);
      data.rateLimitRpm = rateLimitRpm;
      nextKey.rateLimitRpm = rateLimitRpm;
    }

    if (input.rateLimitTpm !== undefined) {
      const rateLimitTpm = this.normalizePositiveInt(input.rateLimitTpm ?? null);
      data.rateLimitTpm = rateLimitTpm;
      nextKey.rateLimitTpm = rateLimitTpm;
    }

    if (input.concurrencyLimit !== undefined) {
      const concurrencyLimit = this.normalizePositiveInt(input.concurrencyLimit ?? null);
      data.concurrencyLimit = concurrencyLimit;
      nextKey.concurrencyLimit = concurrencyLimit;
    }

    if (input.sseConcurrency !== undefined) {
      const sseConcurrency = this.normalizePositiveInt(input.sseConcurrency ?? null);
      data.sseConcurrency = sseConcurrency;
      nextKey.sseConcurrency = sseConcurrency;
    }

    if (input.maxTokensPerCall !== undefined) {
      const maxTokensPerCall = this.normalizePositiveInt(input.maxTokensPerCall ?? null);
      data.maxTokensPerCall = maxTokensPerCall;
      nextKey.maxTokensPerCall = maxTokensPerCall;
    }

    if (input.maxMessages !== undefined) {
      const maxMessages = this.normalizePositiveInt(input.maxMessages ?? null);
      data.maxMessages = maxMessages;
      nextKey.maxMessages = maxMessages;
    }

    if (input.allowTools !== undefined) {
      data.allowTools = input.allowTools;
      nextKey.allowTools = input.allowTools;
    }

    if (input.allowVision !== undefined) {
      data.allowVision = input.allowVision;
      nextKey.allowVision = input.allowVision;
    }

    if (Object.keys(data).length === 0) {
      throw new BadRequestException('没有可更新的字段');
    }

    return { data, nextKey };
  }

  /**
   * 通过 Bearer Token 验证 API Key，返回 userId
   * 用于 Gateway 鉴权
   */
  async validateKey(rawKey: string): Promise<{
    userId: string;
    tenantId: string;
    apiKeyId: string;
    allowedModels: string[] | null;
    productId?: string | null;
    codingPlanEntitlementId?: string | null;
    expiresAt?: string | null;
    ipWhitelist?: string[] | null;
    rateLimitRpm?: number | null;
    rateLimitTpm?: number | null;
    concurrencyLimit?: number | null;
    sseConcurrency?: number | null;
    maxTokensPerCall?: number | null;
    maxMessages?: number | null;
    allowTools?: boolean;
    allowVision?: boolean;
  } | null> {
    const keyHashes = apiKeyHashCandidates(rawKey);

    // 先查 Redis 缓存
    let hasMissingCache = false;
    let hasInvalidCache = false;
    for (const keyHash of keyHashes) {
      const cached = await this.redis.get(`apikey:${keyHash}`);
      if (!cached) {
        hasMissingCache = true;
        continue;
      }
      if (cached === 'INVALID') {
        hasInvalidCache = true;
        continue;
      }
      const {
        userId,
        tenantId,
        apiKeyId,
        allowedModels,
        productId,
        codingPlanEntitlementId,
        provisioningStatus,
        expiresAt,
        ipWhitelist,
        rateLimitRpm,
        rateLimitTpm,
        concurrencyLimit,
        sseConcurrency,
        maxTokensPerCall,
        maxMessages,
        allowTools,
        allowVision,
      } = JSON.parse(cached);
      if (provisioningStatus !== 'ACTIVE') {
        if (typeof provisioningStatus === 'string') {
          await this.redis.set(`apikey:${keyHash}`, 'INVALID', 'EX', 300);
          return null;
        }
        hasMissingCache = true;
        continue;
      }
      if (this.isExpired(expiresAt ?? null)) {
        await this.redis.set(`apikey:${keyHash}`, 'INVALID', 'EX', 300);
        return null;
      }
      return {
        userId,
        tenantId,
        apiKeyId,
        allowedModels: allowedModels ?? null,
        ...(productId ? { productId } : {}),
        ...(codingPlanEntitlementId ? { codingPlanEntitlementId } : {}),
        expiresAt: expiresAt ?? null,
        ipWhitelist: ipWhitelist ?? null,
        rateLimitRpm: rateLimitRpm ?? null,
        rateLimitTpm: rateLimitTpm ?? null,
        concurrencyLimit: concurrencyLimit ?? null,
        sseConcurrency: sseConcurrency ?? null,
        maxTokensPerCall: maxTokensPerCall ?? null,
        maxMessages: maxMessages ?? null,
        allowTools: allowTools ?? true,
        allowVision: allowVision ?? true,
      };
    }
    if (hasInvalidCache && !hasMissingCache) return null;

    // 查数据库
    let matchedHash: string | null = null;
    let key: PrismaApiKey | null = null;
    for (const keyHash of keyHashes) {
      key = await this.apiKeyRepository.findByKeyHash(keyHash);
      if (key) {
        matchedHash = keyHash;
        break;
      }
    }

    if (!key || !key.isActive || key.provisioningStatus !== 'ACTIVE' || this.isExpired(key.expiresAt ?? null)) {
      await Promise.all(
        keyHashes.map((keyHash) => this.redis.set(`apikey:${keyHash}`, 'INVALID', 'EX', 300)),
      );
      return null;
    }

    const allowedModels: string[] | null = key.allowedModels
      ? JSON.parse(key.allowedModels)
      : null;
    const result = {
      userId: key.userId,
      tenantId: key.tenantId,
      apiKeyId: key.id,
      provisioningStatus: key.provisioningStatus,
      allowedModels,
      ...(key.productId ? { productId: key.productId } : {}),
      ...(key.codingPlanEntitlementId ? { codingPlanEntitlementId: key.codingPlanEntitlementId } : {}),
      expiresAt: key.expiresAt?.toISOString() ?? null,
      ipWhitelist: this.parseStringArray(key.ipWhitelist ?? null),
      rateLimitRpm: key.rateLimitRpm ?? null,
      rateLimitTpm: key.rateLimitTpm ?? null,
      concurrencyLimit: key.concurrencyLimit ?? null,
      sseConcurrency: key.sseConcurrency ?? null,
      maxTokensPerCall: key.maxTokensPerCall ?? null,
      maxMessages: key.maxMessages ?? null,
      allowTools: key.allowTools,
      allowVision: key.allowVision,
    };
    await this.redis.set(`apikey:${matchedHash ?? keyHashes[0]}`, JSON.stringify(result), 'EX', 3600);

    // 更新最后使用时间（异步，不阻塞）
    this.apiKeyRepository.updateLastUsed(key.id).catch(() => {});

    return result;
  }

  async listAvailableModels(productId?: string): Promise<
    Array<{
      label: string;
      value: string;
      inputPrice: number;
      outputPrice: number;
      baseInputPrice?: number;
      baseOutputPrice?: number;
    }>
  > {
    const models = await this.listPublicModels(productId);
    return models.map((m) => ({
      label: m.displayName ?? m.modelName,
      value: m.modelName,
      inputPrice: m.inputPricePerMToken,
      outputPrice: m.outputPricePerMToken,
      ...(m.baseInputPricePerMToken == null ? {} : { baseInputPrice: m.baseInputPricePerMToken }),
      ...(m.baseOutputPricePerMToken == null ? {} : { baseOutputPrice: m.baseOutputPricePerMToken }),
    }));
  }

  private async listPublicModels(productId?: string): Promise<Array<{
    modelName: string;
    displayName?: string;
    inputPricePerMToken: number;
    outputPricePerMToken: number;
    baseInputPricePerMToken?: number;
    baseOutputPricePerMToken?: number;
  }>> {
    if (!this.billingProvisioning) return [];
    try {
      const normalizedProductId = productId?.trim();
      if (normalizedProductId) {
        const payload = await this.billingProvisioning.listPaygModelPricing(normalizedProductId);
        const rows = (payload as { items?: unknown })?.items;
        if (Array.isArray(rows)) {
          return rows
            .filter((row: any) => (
              row?.availability?.visible === true &&
              row.availability.active !== false &&
              row.modelActive !== false &&
              // 同 model-catalog：价格投影被 fail-closed 的模型不下发，避免 `effective ?? base`
              // 回落成基础价而与实际扣费不符（设计稿 §1.5b）
              row.pricingReason !== 'LEGACY_OVERRIDE_DETECTED'
            ))
            .sort((a: any, b: any) => String(a.modelName).localeCompare(String(b.modelName)))
            .map((row: any) => {
              const displayName = readModelDisplayName(row);
              return {
                modelName: String(row.modelName),
                ...(displayName ? { displayName } : {}),
                inputPricePerMToken: Number(row.effective?.input ?? row.base?.input ?? 0),
                outputPricePerMToken: Number(row.effective?.output ?? row.base?.output ?? 0),
                baseInputPricePerMToken: Number(row.base?.input ?? 0),
                baseOutputPricePerMToken: Number(row.base?.output ?? 0),
              };
            });
        }
        return [];
      }

      const rows = await this.billingProvisioning.listModelPricing();
      if (!Array.isArray(rows)) return [];
      return rows
        .filter((row: any) => row?.isActive === true)
        .sort((a: any, b: any) => String(a.modelName).localeCompare(String(b.modelName)))
        .map((row: any) => {
          const displayName = readModelDisplayName(row);
          return {
            modelName: String(row.modelName),
            ...(displayName ? { displayName } : {}),
            inputPricePerMToken: Number(row.inputPricePerMToken ?? 0),
            outputPricePerMToken: Number(row.outputPricePerMToken ?? 0),
          };
        });
    } catch (err) {
      this.logger.warn(
        `billing model list unavailable: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async getApiKeySpend(apiKeyId: string): Promise<number> {
    const spendByKeyId = await this.getApiKeySpendById([apiKeyId]);
    return spendByKeyId.get(apiKeyId) ?? 0;
  }

  private async getApiKeySpendById(apiKeyIds: string[]): Promise<Map<string, number>> {
    const ids = Array.from(new Set(apiKeyIds.filter(Boolean)));
    if (ids.length === 0) return new Map();
    if (!this.billingProvisioning) {
      throw new BadRequestException('billing service client is not configured');
    }
    const rows = await this.billingProvisioning.getApiKeySpend(ids);
    if (!Array.isArray(rows)) {
      throw new BadRequestException('billing api key spend response malformed');
    }
    return new Map(
      rows
        .filter((row: any) => typeof row?.apiKeyId === 'string')
        .map((row: any) => [
          row.apiKeyId,
          this.normalizeUsageUsd(row),
        ]),
    );
  }

  private normalizeUsageUsd(row: { usageUsd?: unknown; usageCents?: unknown }): number {
    if (row.usageUsd != null) {
      const usageUsd = Number(row.usageUsd);
      if (Number.isFinite(usageUsd)) return usageUsd;
    }
    if (row.usageCents != null) {
      const usageCents = Number(row.usageCents);
      if (Number.isFinite(usageCents)) return usageCents / 100;
    }
    return 0;
  }

  private canUseMirrorStatus(key: {
    provisioningSequence?: number | null;
    billingProvisionedSequence?: number | null;
  }, mirror?: BillingApiKeyMirrorSummary): boolean {
    if (!mirror) return false;
    if (
      typeof key.provisioningSequence !== 'number' ||
      typeof key.billingProvisionedSequence !== 'number'
    ) {
      return true;
    }
    return key.billingProvisionedSequence >= key.provisioningSequence;
  }

  private resolveApiKeyIsActive(
    key: { isActive: boolean },
    provisioningStatus: ApiKey['provisioningStatus'],
    mirror?: BillingApiKeyMirrorSummary,
  ): boolean {
    if (!mirror) return key.isActive;
    if (typeof mirror?.isActive === 'boolean') return mirror.isActive;
    if (provisioningStatus === 'ACTIVE') return true;
    if (provisioningStatus === 'SUSPENDED' || provisioningStatus === 'REVOKED') return false;
    return key.isActive;
  }

  private toApiKey(key: {
    id: string;
    userId: string;
    tenantId: string;
    productId?: string | null;
    codingPlanEntitlementId?: string | null;
    product?: { name: string } | null;
    name: string;
    prefix: string;
    keyEncrypted?: string | null;
    isActive: boolean;
    provisioningStatus?: string | null;
    provisioningError?: string | null;
    provisioningSequence?: number | null;
    billingProvisionedSequence?: number | null;
    allowedModels: string | null;
    budgetUsd: unknown | null;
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
    lastUsedAt: Date | null;
    createdAt: Date;
  }, usageUsd = 0, mirror?: BillingApiKeyMirrorSummary): ApiKey {
    const budgetUsd = key.budgetUsd == null ? null : usdNumber(key.budgetUsd as any);
    const effectiveMirror = this.canUseMirrorStatus(key, mirror) ? mirror : undefined;
    const effectiveUsageUsd = effectiveMirror?.usageUsd ?? usageUsd;
    const effectiveBudgetUsd = effectiveMirror?.budgetUsd ?? budgetUsd;
    const provisioningStatus = this.normalizeProvisioningStatus(
      effectiveMirror?.provisioningStatus ?? key.provisioningStatus,
    );
    return {
      id: key.id,
      userId: key.userId,
      tenantId: key.tenantId,
      productId: effectiveMirror?.productId ?? key.productId ?? null,
      codingPlanEntitlementId: effectiveMirror?.codingPlanEntitlementId ?? key.codingPlanEntitlementId ?? null,
      productName: effectiveMirror?.productName ?? key.product?.name ?? null,
      name: key.name,
      prefix: key.prefix,
      canReveal: Boolean(key.keyEncrypted),
      isActive: this.resolveApiKeyIsActive(key, provisioningStatus, effectiveMirror),
      provisioningStatus,
      provisioningError: effectiveMirror?.provisioningError ?? key.provisioningError ?? null,
      allowedModels: effectiveMirror?.allowedModels ?? (key.allowedModels ? JSON.parse(key.allowedModels) : null),
      budgetCents: effectiveMirror?.budgetCents ?? (effectiveBudgetUsd == null ? null : Math.round(effectiveBudgetUsd * 100)),
      usageCents: effectiveMirror?.usageCents ?? Math.round(effectiveUsageUsd * 100),
      budgetUsd: effectiveBudgetUsd,
      usageUsd: effectiveUsageUsd,
      expiresAt: effectiveMirror?.expiresAt ?? key.expiresAt?.toISOString() ?? null,
      ipWhitelist: effectiveMirror?.ipWhitelist ?? this.parseStringArray(key.ipWhitelist ?? null),
      rateLimitRpm: effectiveMirror?.rateLimitRpm ?? key.rateLimitRpm ?? null,
      rateLimitTpm: effectiveMirror?.rateLimitTpm ?? key.rateLimitTpm ?? null,
      concurrencyLimit: effectiveMirror?.concurrencyLimit ?? key.concurrencyLimit ?? null,
      sseConcurrency: effectiveMirror?.sseConcurrency ?? key.sseConcurrency ?? null,
      maxTokensPerCall: effectiveMirror?.maxTokensPerCall ?? key.maxTokensPerCall ?? null,
      maxMessages: effectiveMirror?.maxMessages ?? key.maxMessages ?? null,
      allowTools: effectiveMirror?.allowTools ?? key.allowTools ?? true,
      allowVision: effectiveMirror?.allowVision ?? key.allowVision ?? true,
      lastUsedAt: effectiveMirror?.lastUsedAt ?? key.lastUsedAt?.toISOString() ?? null,
      createdAt: key.createdAt.toISOString(),
    };
  }

  private async getProductMirrorById(
    userId: string | undefined,
    tenantId: string | null | undefined,
    productId: string,
  ): Promise<Map<string, BillingApiKeyMirrorSummary> | null> {
    if (this.billingProvisioning) {
      const rows = await this.billingProvisioning.listApiKeyMirrors({ userId, tenantId: tenantId ?? undefined, productId });
      return new Map(rows.map((row) => [row.id, row]));
    }
    return null;
  }

  private encryptApiKeyPlaintext(rawKey: string): string | null {
    const encryptionKey = this.resolveApiKeyEncryptionKey();
    return encryptionKey ? encrypt(rawKey, encryptionKey) : null;
  }

  private decryptApiKeyPlaintext(key: { keyEncrypted?: string | null; keyHash: string }): string {
    if (!key.keyEncrypted) {
      throw new BadRequestException('完整 API Key 不可恢复，请重新创建一个 Key');
    }
    const encryptionKey = this.resolveApiKeyEncryptionKey();
    if (!encryptionKey) {
      throw new ServiceUnavailableException('API Key 解密密钥未配置');
    }
    const plainKey = decrypt(key.keyEncrypted, encryptionKey);
    if (!apiKeyHashCandidates(plainKey).includes(key.keyHash)) {
      throw new ServiceUnavailableException('API Key 密文校验失败');
    }
    return plainKey;
  }

  private resolveApiKeyEncryptionKey(): string | null {
    if (!this.config) return null;
    const key = resolveEncryptionKey(this.config);
    return key || null;
  }

  private normalizeExpiresAt(value: string | null): Date | null {
    if (!value) return null;
    const expiresAt = new Date(value);
    if (Number.isNaN(expiresAt.getTime())) {
      throw new BadRequestException('过期时间格式不正确');
    }
    if (expiresAt <= new Date()) {
      throw new BadRequestException('过期时间必须晚于当前时间');
    }
    return expiresAt;
  }

  private isExpired(value: string | Date | null): boolean {
    if (!value) return false;
    const expiresAt = value instanceof Date ? value : new Date(value);
    return !Number.isNaN(expiresAt.getTime()) && expiresAt <= new Date();
  }

  private normalizePositiveInt(value: number | null): number | null {
    if (value == null) return null;
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  private stringifyStringArray(value: string[] | null): string | null {
    const items = (value ?? [])
      .map((item) => item.trim())
      .filter(Boolean);
    return items.length > 0 ? JSON.stringify(Array.from(new Set(items))) : null;
  }

  private normalizeAllowedModels(value: string[]): string[] {
    return Array.from(new Set(value
      .map((item) => item.trim())
      .filter(Boolean)));
  }

  private parseStringArray(raw: string | null): string[] | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return null;
      const items = parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
      return items.length > 0 ? items : null;
    } catch {
      return null;
    }
  }

  private async resolveBillingProductIdForMirror(productId?: string | null): Promise<string | undefined> {
    const requestedProductId = this.normalizeOptionalString(productId);
    if (requestedProductId || !this.billingProvisioning) return requestedProductId;

    const configuredProductId = this.configValue('PAYG_PRODUCT_ID') ??
      this.configValue('API_PRODUCT_ID') ??
      this.configValue('VITE_PRODUCT_ID');
    const configuredProductSlug = this.configValue('PAYG_PRODUCT_SLUG') ??
      this.configValue('API_PRODUCT_SLUG') ??
      this.configValue('VITE_PRODUCT_SLUG');
    const product = await this.billingProvisioning.getDefaultProduct({
      billingMode: 'PAY_AS_YOU_GO',
      ...(configuredProductId ? { productId: configuredProductId } : {}),
      ...(!configuredProductId && configuredProductSlug ? { productSlug: configuredProductSlug } : {}),
    });
    return product.id;
  }

  private async assertAllowedModelsWithinPaygProduct(productId: string, allowedModels: string[]): Promise<void> {
    if (!this.billingProvisioning) return;
    const isPaygProduct = await this.isPaygProductForModelGuard(productId);
    if (!isPaygProduct) return;

    let payload: unknown;
    try {
      payload = await this.billingProvisioning.listPaygModelPricing(productId);
    } catch (err) {
      this.logger.warn(
        `PAYG model authorization check failed for product=${productId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw new BadRequestException('无法校验产品模型授权，请稍后重试');
    }
    const rows = (payload as { items?: unknown })?.items;
    const authorizedModels = new Set(
      Array.isArray(rows)
        ? rows
            .filter((row: any) => (
              row?.availability &&
              row.availability.active !== false &&
              row.availability.apiEnabled !== false &&
              row.modelActive !== false
            ))
            .map((row: any) => String(row.modelName))
        : [],
    );
    const disallowed = allowedModels.filter((model) => !authorizedModels.has(model));
    if (disallowed.length > 0) {
      throw new BadRequestException(`模型未授权给当前 PAYG 产品: ${disallowed.join(', ')}`);
    }
  }

  private async isPaygProductForModelGuard(productId: string): Promise<boolean> {
    if (!this.billingProvisioning) return false;
    try {
      await this.billingProvisioning.getDefaultProduct({ billingMode: 'PAY_AS_YOU_GO', productId });
      return true;
    } catch (err) {
      if (err instanceof HttpException && err.getStatus() === 400) {
        return false;
      }
      this.logger.warn(
        `PAYG product gate check uncertain for product=${productId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return true;
    }
  }

  private configValue(key: string): string | undefined {
    return this.normalizeOptionalString(this.config?.get<string>(key));
  }

  private normalizeOptionalString(value?: string | null): string | undefined {
    const normalized = value?.trim();
    return normalized || undefined;
  }

  private normalizeProvisioningStatus(value?: string | null): ApiKey['provisioningStatus'] {
    if (
      value === 'PROVISIONING' ||
      value === 'ACTIVE' ||
      value === 'SUSPENDED' ||
      value === 'FAILED' ||
      value === 'REVOKED'
    ) {
      return value;
    }
    return undefined;
  }

  private getRequiredProvisioningOutbox(): ApiKeyProvisioningOutboxService {
    if (!this.provisioningOutbox) {
      throw new BadRequestException('api key provisioning outbox is not configured');
    }
    return this.provisioningOutbox;
  }

  private assertCanQueueActivation(key: { provisioningStatus?: string | null }, isActive: boolean): void {
    if (isActive && key.provisioningStatus === 'PROVISIONING') {
      throw new BadRequestException('API Key 正在开通中，暂不能重复激活');
    }
  }

  private async toggleAccessibleKey(key: PrismaApiKey, keyId: string, isActive: boolean): Promise<ApiKey> {
    this.assertCanQueueActivation(key, isActive);
    const payload = this.getRequiredProvisioningOutbox().buildMirrorPayload({
      ...key,
      isActive,
    });
    const updated = await this.apiKeyRepository.updateIsActiveWithProvisioningOutbox(
      keyId,
      isActive,
      payload as Prisma.InputJsonValue,
    );
    if (!updated) {
      throw new ForbiddenException('工作区成员已被停用，不能启用 API Key');
    }
    await this.redis.del(`apikey:${key.keyHash}`);
    const usageUsd = await this.getApiKeySpend(keyId);
    return this.toApiKey(updated, usageUsd);
  }

  private repositoryKeyDomainFilter(
    keyDomain: ApiKeyDomain,
    entitlementFilter: string | null | undefined,
  ): {
    codingPlanEntitlementId?: string | null;
    codingPlanEntitlementIdNotNull?: boolean;
  } {
    if (entitlementFilter !== undefined) {
      return { codingPlanEntitlementId: entitlementFilter };
    }
    if (keyDomain === 'api-platform') {
      return { codingPlanEntitlementId: null };
    }
    if (keyDomain === 'token-plan') {
      return { codingPlanEntitlementIdNotNull: true };
    }
    return {};
  }

  private matchesKeyDomain(
    key: PrismaApiKey,
    mirror: BillingApiKeyMirrorSummary | undefined,
    keyDomain: ApiKeyDomain,
    entitlementFilter: string | null | undefined,
  ): boolean {
    const entitlementId = mirror?.codingPlanEntitlementId ?? key.codingPlanEntitlementId ?? null;
    if (entitlementFilter !== undefined) {
      return entitlementId === entitlementFilter;
    }
    if (keyDomain === 'api-platform') {
      return !entitlementId;
    }
    if (keyDomain === 'token-plan') {
      return Boolean(entitlementId);
    }
    return true;
  }

  private async findApiPlatformKeyForAccess(
    keyId: string,
    userId: string,
    requestedTenantId?: string | null,
  ): Promise<PrismaApiKey> {
    const access = await this.resolveTenantAccess(userId, requestedTenantId, ['owner', 'member']);
    const keyUserId = this.canAccessWorkspaceKeys(access.role) ? undefined : userId;
    const key = await this.apiKeyRepository.findByIdAndTenant(keyId, access.tenantId, keyUserId);
    if (!key || key.codingPlanEntitlementId) {
      throw new NotFoundException('API Key 不存在');
    }
    return key;
  }

  private async findTokenPlanKeyForAccess(keyId: string, userId: string): Promise<PrismaApiKey> {
    const key = await this.findApiKeyForUser(keyId, userId);
    if (!key?.codingPlanEntitlementId) {
      throw new NotFoundException('API Key 不存在');
    }
    await this.assertTenantAccessForKey(userId, key.tenantId, ['owner', 'member']);
    return key;
  }

  private canAccessWorkspaceKeys(role: TenantRole): boolean {
    return WORKSPACE_KEY_ADMIN_ROLES.has(role);
  }

  private async findApiKeyForUser(keyId: string, userId: string): Promise<PrismaApiKey | null> {
    const repo = this.apiKeyRepository as unknown as {
      findByIdForUser?: (id: string, userId: string) => Promise<PrismaApiKey | null>;
    };
    if (repo.findByIdForUser) return repo.findByIdForUser(keyId, userId);
    const key = await this.apiKeyRepository.findById(keyId);
    return key?.userId === userId ? key : null;
  }

  private async findApiKeysByIdsForTenant(
    ids: string[],
    tenantId: string,
    userId?: string,
  ): Promise<PrismaApiKey[]> {
    const repo = this.apiKeyRepository as unknown as {
      findByIdsAndTenant?: (ids: string[], tenantId: string, userId?: string) => Promise<PrismaApiKey[]>;
    };
    if (repo.findByIdsAndTenant) return repo.findByIdsAndTenant(ids, tenantId, userId);
    const rows = await Promise.all(
      ids.map((id) => this.apiKeyRepository.findByIdAndTenant(id, tenantId, userId)),
    );
    return rows.filter((row): row is PrismaApiKey => Boolean(row));
  }

  private async assertCodingPlanEntitlementBinding(
    entitlementId: string,
    userId: string,
    productId?: string | null,
  ): Promise<{ tenantId: string; productId: string; fulfillmentMode: string | null }> {
    if (!this.billingProvisioning) {
      throw new BadRequestException('billing provisioning client is not configured');
    }
    const entitlement = await this.billingProvisioning.getCodingPlanEntitlement(entitlementId, {
      userId,
      productId,
    });
    await this.assertTenantAccessForKey(userId, entitlement.tenantId, ['owner', 'member']);
    return {
      tenantId: entitlement.tenantId,
      productId: entitlement.productId,
      fulfillmentMode: entitlement.fulfillmentMode ?? null,
    };
  }

  private codingPlanKeysPerEntitlementLimit(): number {
    const raw = this.configValue('CODING_PLAN_KEYS_PER_ENTITLEMENT_LIMIT');
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isInteger(parsed) && parsed > 0
      ? parsed
      : DEFAULT_CODING_PLAN_KEYS_PER_ENTITLEMENT_LIMIT;
  }

  /**
   * 计费分界硬闸：若 productId 指向启用中的 CODING_PLAN 产品，则拒绝创建（通用 key 不能绑套餐产品）。
   * 借 billing products/default（billingMode+productId 双过滤）探测：解析成功=确为 CODING_PLAN。
   * billing 不可用或瞬时故障时放行——前端已闸 + billing resolveBillingUnit（无 entitlement 恒 BALANCE）兜底。
   */
  private async assertNotCodingPlanProduct(productId: string): Promise<void> {
    if (!this.billingProvisioning) return;
    try {
      await this.billingProvisioning.getDefaultProduct({ billingMode: 'CODING_PLAN', productId });
    } catch (err) {
      if (!(err instanceof HttpException) || err.getStatus() !== 400) {
        this.logger.warn(
          `coding-plan product gate check skipped for product=${productId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      return;
    }
    throw new BadRequestException('套餐产品请在套餐页创建专属 Key，通用 API Key 不能绑定套餐产品');
  }

  private async assertTenantAccessForKey(
    userId: string,
    tenantId: string,
    allowedRoles?: TenantRole[],
  ): Promise<TenantKeyAccess> {
    if (!this.tenantService) {
      throw new BadRequestException('API Key 必须绑定账号 tenantId');
    }
    const membership = await this.tenantService.assertTenantAccess(userId, tenantId, allowedRoles);
    return {
      tenantId,
      role: membership.role as TenantRole,
    };
  }

  private async resolveTenantAccess(
    userId: string,
    requestedTenantId?: string | null,
    allowedRoles?: TenantRole[],
  ): Promise<TenantKeyAccess> {
    if (!this.tenantService) {
      throw new BadRequestException('API Key 必须绑定账号 tenantId');
    }
    const tenant = await this.tenantService.resolveCurrentTenant(userId, requestedTenantId);
    const membership = await this.tenantService.assertTenantAccess(userId, tenant.id, allowedRoles);
    return {
      tenantId: tenant.id,
      role: membership.role as TenantRole,
    };
  }
}
