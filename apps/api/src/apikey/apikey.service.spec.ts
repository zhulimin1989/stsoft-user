import { Test } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as crypto from 'crypto';
import { ApiKeyService } from './apikey.service';
import { ApiKeyRepository } from './apikey.repository';
import { BillingProvisioningClient } from '../billing/billing-provisioning.client';
import { RedisService } from '../redis/redis.service';
import { TenantService } from '../tenant/tenant.service';
import { VerificationService } from '../verification/verification.service';
import { RATE_LIMIT_PER_KEY } from '@ruidong/shared';
import { ApiKeyProvisioningOutboxService } from './apikey-provisioning-outbox.service';
import { encrypt } from '../common/utils/crypto';

const ORIGINAL_API_KEY_HASH_SECRET = process.env.API_KEY_HASH_SECRET;
const ORIGINAL_USER_API_KEY_HASH_SECRET = process.env.USER_API_KEY_HASH_SECRET;
const HMAC_TEST_SECRET = '1'.repeat(64);
const ENCRYPTION_TEST_KEY = '2'.repeat(64);

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function makePrismaKey(overrides: Partial<{
  id: string;
  userId: string;
  tenantId: string;
  productId: string | null;
  codingPlanEntitlementId: string | null;
  name: string;
  prefix: string;
  keyHash: string;
  keyEncrypted: string | null;
  isActive: boolean;
  allowedModels: string | null;
  budgetUsd: Prisma.Decimal | number | string | null;
  expiresAt: Date | null;
  ipWhitelist: string | null;
  rateLimitRpm: number | null;
  rateLimitTpm: number | null;
  concurrencyLimit: number | null;
  sseConcurrency: number | null;
  maxTokensPerCall: number | null;
  maxMessages: number | null;
  allowTools: boolean;
  allowVision: boolean;
  provisioningStatus: string;
  provisioningError: string | null;
  provisioningSequence: number;
  billingProvisionedSequence: number;
  billingMirroredAt: Date | null;
  activatedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}> = {}) {
  return {
    id: 'key-1',
    userId: 'user-1',
    tenantId: 'tenant-1',
    productId: null,
    codingPlanEntitlementId: null,
    name: 'Test Key',
    prefix: 'rk-12345678',
    keyHash: 'hash-abc',
    keyEncrypted: null,
    isActive: true,
    allowedModels: null,
    budgetUsd: null,
    expiresAt: null,
    ipWhitelist: null,
    rateLimitRpm: 60,
    rateLimitTpm: null,
    concurrencyLimit: null,
    sseConcurrency: null,
    maxTokensPerCall: null,
    maxMessages: null,
    allowTools: true,
    allowVision: true,
    provisioningStatus: 'ACTIVE',
    provisioningError: null,
    provisioningSequence: 0,
    billingProvisionedSequence: 0,
    billingMirroredAt: new Date('2025-01-01'),
    activatedAt: new Date('2025-01-01'),
    lastUsedAt: null,
    createdAt: new Date('2025-01-01'),
    ...overrides,
  };
}

describe('ApiKeyService', () => {
  let service: ApiKeyService;
  let repo: any;
  let redis: any;
  let billingInternal: any;
  let provisioningOutbox: any;
  let tenantService: any;
  let verification: any;

  beforeEach(async () => {
    process.env.API_KEY_HASH_SECRET = HMAC_TEST_SECRET;
    delete process.env.USER_API_KEY_HASH_SECRET;

    repo = {
      countByTenant: jest.fn(),
      create: jest.fn(),
      createWithProvisioningOutbox: jest.fn(),
      createApiPlatformKeyWithinWorkspaceLimit: jest.fn(),
      createCodingPlanKeyWithinLimit: jest.fn(),
      findByTenant: jest.fn(),
      findByIdAndTenant: jest.fn(),
      findById: jest.fn().mockResolvedValue(null),
      deleteById: jest.fn(),
      deleteByIdWithProvisioningOutbox: jest.fn(),
      updateIsActive: jest.fn(),
      updateIsActiveWithProvisioningOutbox: jest.fn(),
      updateConfigWithProvisioningOutbox: jest.fn(),
      findByKeyHash: jest.fn(),
      updateLastUsed: jest.fn(),
    };
    repo.createWithProvisioningOutbox.mockImplementation(async (data: any) => repo.create(data));
    repo.createApiPlatformKeyWithinWorkspaceLimit.mockImplementation(async (data: any) => ({
      created: await repo.create(data),
      exceeded: false,
    }));
    repo.createCodingPlanKeyWithinLimit.mockImplementation(async (data: any) => ({
      created: await repo.create(data),
      exceeded: false,
    }));
    repo.deleteByIdWithProvisioningOutbox.mockImplementation(async (id: string) => repo.deleteById(id));
    repo.updateIsActiveWithProvisioningOutbox.mockImplementation(async (id: string, isActive: boolean) => {
      return repo.updateIsActive(id, isActive);
    });
    repo.updateConfigWithProvisioningOutbox.mockImplementation(async (_id: string, data: any) => {
      return makePrismaKey({
        ...data,
        provisioningStatus: 'PROVISIONING',
        provisioningSequence: 1,
      });
    });
    redis = {
      get: jest.fn(),
      set: jest.fn(),
      del: jest.fn(),
    };
    billingInternal = {
      listModelPricing: jest.fn(),
      listPaygModelPricing: jest.fn().mockResolvedValue({
        items: [
          {
            modelName: 'gpt-4',
            modelActive: true,
            availability: { active: true, apiEnabled: true, visible: true },
            base: { input: 5, output: 15 },
            effective: { input: 5, output: 15 },
          },
          {
            modelName: 'claude-opus',
            modelActive: true,
            availability: { active: true, apiEnabled: true, visible: true },
            base: { input: 15, output: 75 },
            effective: { input: 15, output: 75 },
          },
        ],
      }),
      getDefaultProduct: jest.fn().mockImplementation((params?: { billingMode?: string }) => {
        // 硬闸用 CODING_PLAN 模式探测 productId；默认测试产品非套餐产品 → 400（计费模式不匹配）。
        if (params?.billingMode === 'CODING_PLAN') {
          return Promise.reject(new HttpException('计费模式不匹配', 400));
        }
        return Promise.resolve({
          id: 'prod-payg',
          slug: 'payg',
          name: 'PAYG',
          billingMode: 'PAY_AS_YOU_GO',
          isActive: true,
        });
      }),
      getApiKeySpend: jest.fn().mockResolvedValue([]),
      listApiKeyMirrors: jest.fn().mockResolvedValue([]),
      mirrorApiKey: jest.fn().mockResolvedValue({}),
      revokeApiKey: jest.fn().mockResolvedValue({}),
      getCodingPlanEntitlement: jest.fn(),
    };
    provisioningOutbox = {
      buildMirrorPayload: jest.fn((key: any, productId?: string | null) => ({
        id: key.id,
        userId: key.userId,
        tenantId: key.tenantId,
        productId: productId ?? key.productId ?? null,
        codingPlanEntitlementId: key.codingPlanEntitlementId ?? null,
        name: key.name,
        prefix: key.prefix,
        keyHash: key.keyHash,
        isActive: key.isActive,
        allowedModels: key.allowedModels ?? null,
        budgetUsd: key.budgetUsd == null ? null : String(key.budgetUsd),
        expiresAt: key.expiresAt?.toISOString?.() ?? null,
        ipWhitelist: key.ipWhitelist ?? null,
        rateLimitRpm: key.rateLimitRpm ?? null,
        rateLimitTpm: key.rateLimitTpm ?? null,
        concurrencyLimit: key.concurrencyLimit ?? null,
        sseConcurrency: key.sseConcurrency ?? null,
        maxTokensPerCall: key.maxTokensPerCall ?? null,
        maxMessages: key.maxMessages ?? null,
        allowTools: key.allowTools ?? true,
        allowVision: key.allowVision ?? true,
        lastUsedAt: key.lastUsedAt?.toISOString?.() ?? null,
        deletedAt: key.deletedAt?.toISOString?.() ?? null,
      })),
    };
    tenantService = {
      ensurePersonalTenantForUser: jest.fn().mockResolvedValue({ id: 'tenant-1' }),
      resolveCurrentTenant: jest.fn().mockResolvedValue({ id: 'tenant-1' }),
      assertTenantAccess: jest.fn().mockResolvedValue({ id: 'member-1', role: 'owner' }),
    };
    verification = {
      assertCanCreateApiKey: jest.fn().mockResolvedValue(undefined),
    };

    const m = await Test.createTestingModule({
      providers: [
        ApiKeyService,
        { provide: ApiKeyRepository, useValue: repo },
        { provide: RedisService, useValue: redis },
        { provide: VerificationService, useValue: verification },
        { provide: BillingProvisioningClient, useValue: billingInternal },
        { provide: ApiKeyProvisioningOutboxService, useValue: provisioningOutbox },
        { provide: TenantService, useValue: tenantService },
      ],
    }).compile();
    service = m.get(ApiKeyService);
  });

  afterAll(() => {
    restoreEnvVar('API_KEY_HASH_SECRET', ORIGINAL_API_KEY_HASH_SECRET);
    restoreEnvVar('USER_API_KEY_HASH_SECRET', ORIGINAL_USER_API_KEY_HASH_SECRET);
  });

  // ============================================================
  // listAvailableModels
  // ============================================================
  describe('listAvailableModels', () => {
    it('returns active platform models mapped to UI shape (label/value/prices)', async () => {
      billingInternal.listModelPricing.mockResolvedValue([
        {
          modelName: 'gpt-4',
          displayName: 'GPT-4 用户版',
          inputPricePerMToken: 5,
          outputPricePerMToken: 15,
          isActive: true,
          isPublished: true,
        },
        {
          modelName: 'claude-opus',
          displayName: '   ',
          modelId: 'Claude Opus 展示版',
          inputPricePerMToken: 15,
          outputPricePerMToken: 75,
          isActive: true,
          isPublished: false,
        },
      ]);
      const r = await service.listAvailableModels();
      expect(r).toEqual([
        { label: 'Claude Opus 展示版', value: 'claude-opus', inputPrice: 15, outputPrice: 75 },
        { label: 'GPT-4 用户版', value: 'gpt-4', inputPrice: 5, outputPrice: 15 },
      ]);
    });

    it('uses PAYG effective prices when productId is provided', async () => {
      billingInternal.listPaygModelPricing.mockResolvedValue({
        items: [
          {
            modelName: 'gpt-4',
            displayName: 'GPT-4 PAYG',
            modelActive: true,
            availability: { active: true, apiEnabled: true, visible: true },
            base: { input: 5, output: 15 },
            effective: { input: 2.5, output: 7.5 },
          },
          {
            modelName: 'hidden-model',
            modelActive: true,
            availability: { active: true, apiEnabled: true, visible: false },
            base: { input: 1, output: 1 },
            effective: { input: 1, output: 1 },
          },
        ],
      });

      const r = await service.listAvailableModels('prod-payg');

      expect(billingInternal.listPaygModelPricing).toHaveBeenCalledWith('prod-payg');
      expect(r).toEqual([
        {
          label: 'GPT-4 PAYG',
          value: 'gpt-4',
          inputPrice: 2.5,
          outputPrice: 7.5,
          baseInputPrice: 5,
          baseOutputPrice: 15,
        },
      ]);
    });

    it('returns empty array when no active platform models', async () => {
      billingInternal.listModelPricing.mockResolvedValue([]);
      expect(await service.listAvailableModels()).toEqual([]);
    });
  });

  // ============================================================
  // createKey
  // ============================================================
  describe('createKey', () => {
    it('rejects creation when the workspace is not realname-verified', async () => {
      verification.assertCanCreateApiKey.mockRejectedValueOnce(
        new ForbiddenException({
          code: 'REALNAME_REQUIRED',
          message: '创建 API Key 前需完成实名认证',
          data: null,
        }),
      );

      await expect(service.createKey('user-1', 'My Key')).rejects.toMatchObject({
        response: { code: 'REALNAME_REQUIRED' },
      });

      // 直调接口也必须先过实名校验，且不得落任何 Key 行 / 计费镜像。
      expect(verification.assertCanCreateApiKey).toHaveBeenCalledWith('user-1', 'tenant-1');
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).not.toHaveBeenCalled();
      expect(repo.create).not.toHaveBeenCalled();
      expect(provisioningOutbox.buildMirrorPayload).not.toHaveBeenCalled();
    });

    it('checks realname against the entitlement workspace for coding plan keys', async () => {
      billingInternal.getCodingPlanEntitlement.mockResolvedValue({
        id: 'ent-1',
        userId: 'user-1',
        tenantId: 'tenant-ent',
        productId: 'prod-coding',
        fulfillmentMode: 'platform_model_package',
        status: 'ACTIVE',
      });
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey({ codingPlanEntitlementId: 'ent-1' }));

      await service.createKey('user-1', 'Coding Key', undefined, null, undefined, 'ent-1', null);

      expect(verification.assertCanCreateApiKey).toHaveBeenCalledWith('user-1', 'tenant-ent');
    });

    it('creates a key and returns plainKey + ApiKey shape', async () => {
      repo.countByTenant.mockResolvedValue(0);
      const now = new Date('2025-01-01');
      repo.create.mockResolvedValue(makePrismaKey({
        createdAt: now,
        isActive: false,
        provisioningStatus: 'PROVISIONING',
        billingMirroredAt: null,
        activatedAt: null,
      }));

      const result = await service.createKey('user-1', 'My Key');

      expect(repo.countByTenant).not.toHaveBeenCalled();
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          name: 'My Key',
          allowedModels: null,
          budgetUsd: null,
        }),
      );
      expect(result.plainKey).toMatch(/^rk-[0-9a-f]{64}$/);
      expect(result.key.id).toBe('key-1');
      expect(result.key.isActive).toBe(false);
      expect(result.key.provisioningStatus).toBe('PROVISIONING');
      expect(result.key.allowedModels).toBeNull();
      expect(result.key.budgetCents).toBeNull();
      expect(result.key.usageCents).toBe(0);
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: false, provisioningStatus: 'PROVISIONING' }),
        expect.objectContaining({ id: expect.any(String), isActive: true }),
        200,
      );
      expect(provisioningOutbox.buildMirrorPayload).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: true, provisioningStatus: 'PROVISIONING' }),
        'prod-payg',
      );
    });

    it('stores HMAC-SHA256 hash of plain key for downstream compatibility', async () => {
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey());

      const result = await service.createKey('user-1', 'My Key');
      const expectedHash = crypto
        .createHmac('sha256', HMAC_TEST_SECRET)
        .update(result.plainKey)
        .digest('hex');

      const createArg = repo.create.mock.calls[0][0];
      expect(createArg.keyHash).toBe(expectedHash);
    });

    it('stores encrypted plaintext when ENCRYPTION_KEY is configured', async () => {
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey());
      const configMock = {
        get: jest.fn((key: string) => (key === 'ENCRYPTION_KEY' ? ENCRYPTION_TEST_KEY : undefined)),
      };
      const svc = new ApiKeyService(
        repo,
        redis,
        verification as any,
        billingInternal as any,
        provisioningOutbox as any,
        tenantService as any,
        configMock as any,
      );

      const result = await svc.createKey('user-1', 'My Key');

      const createArg = repo.create.mock.calls[0][0];
      expect(createArg.keyEncrypted).toEqual(expect.any(String));
      expect(createArg.keyEncrypted).not.toContain(result.plainKey);
    });

    it('prefix starts with rk- and is API_KEY_PREFIX_LENGTH+3 chars', async () => {
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey());

      const result = await service.createKey('user-1', 'My Key');

      const createArg = repo.create.mock.calls[0][0];
      // rk- (3) + 8 chars = 11
      expect(createArg.prefix).toMatch(/^rk-[0-9a-f]{8}$/);
      // Verify it matches beginning of plainKey
      expect(result.plainKey.startsWith(createArg.prefix)).toBe(true);
    });

    it('stores JSON-stringified allowedModels when provided', async () => {
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(
        makePrismaKey({ allowedModels: '["gpt-4","claude-opus"]' }),
      );

      const result = await service.createKey('user-1', 'My Key', ['gpt-4', 'claude-opus']);

      const createArg = repo.create.mock.calls[0][0];
      expect(createArg.allowedModels).toBe('["gpt-4","claude-opus"]');
      expect(result.key.allowedModels).toEqual(['gpt-4', 'claude-opus']);
    });

    it('rejects PAYG key allowedModels outside product authorization', async () => {
      repo.countByTenant.mockResolvedValue(0);
      billingInternal.listPaygModelPricing.mockResolvedValueOnce({
        items: [
          {
            modelName: 'gpt-4',
            modelActive: true,
            availability: { active: true, apiEnabled: true, visible: true },
          },
        ],
      });

      await expect(
        service.createKey('user-1', 'Sneaky Key', ['gpt-4', 'unauthorized-model']),
      ).rejects.toThrow('模型未授权给当前 PAYG 产品: unauthorized-model');

      expect(repo.create).not.toHaveBeenCalled();
    });

    it('stores budget as USD Decimal when budgetCents is provided', async () => {
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey({ budgetUsd: new Prisma.Decimal('20') }));

      const result = await service.createKey('user-1', 'Budget Key', undefined, 2000);

      const createArg = repo.create.mock.calls[0][0];
      expect(createArg.budgetUsd.toString()).toBe('20');
      expect(result.key.budgetCents).toBe(2000);
      expect(result.key.budgetUsd).toBe(20);
    });

    it('stores gateway limit options for provisioning mirror', async () => {
      repo.countByTenant.mockResolvedValue(0);
      const expiresAt = '2030-01-01T15:59:59.999Z';
      repo.create.mockResolvedValue(makePrismaKey({
        expiresAt: new Date(expiresAt),
        ipWhitelist: '["203.0.113.10","10.0.0.0/8"]',
        rateLimitRpm: 120,
        rateLimitTpm: 50000,
        concurrencyLimit: 8,
        sseConcurrency: 4,
        maxTokensPerCall: 8192,
        maxMessages: 50,
        allowTools: false,
        allowVision: true,
      }));

      const result = await service.createKey(
        'user-1',
        'Limited Key',
        undefined,
        null,
        null,
        null,
        {
          expiresAt,
          ipWhitelist: ['203.0.113.10', '10.0.0.0/8'],
          rateLimitRpm: 120,
          rateLimitTpm: 50000,
          concurrencyLimit: 8,
          sseConcurrency: 4,
          maxTokensPerCall: 8192,
          maxMessages: 50,
          allowTools: false,
          allowVision: true,
        },
      );

      expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({
        expiresAt: new Date(expiresAt),
        ipWhitelist: '["203.0.113.10","10.0.0.0/8"]',
        rateLimitRpm: 120,
        rateLimitTpm: 50000,
        concurrencyLimit: 8,
        sseConcurrency: 4,
        maxTokensPerCall: 8192,
        maxMessages: 50,
        allowTools: false,
        allowVision: true,
      }));
      expect(result.key.ipWhitelist).toEqual(['203.0.113.10', '10.0.0.0/8']);
      expect(result.key.rateLimitRpm).toBe(120);
      expect(result.key.allowTools).toBe(false);
    });

    it('stores the billing product id as an external reference without local product lookup', async () => {
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey({ productId: 'billing-product-id' }));

      await service.createKey('user-1', 'PAYG Key', undefined, null, 'billing-product-id');

      expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({
        productId: 'billing-product-id',
      }));
      // 硬闸探测该 productId 是否 CODING_PLAN 产品（非套餐 → 放行）。
      expect(billingInternal.getDefaultProduct).toHaveBeenCalledWith({
        billingMode: 'CODING_PLAN',
        productId: 'billing-product-id',
      });
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          productId: 'billing-product-id',
        }),
        200,
      );
    });

    it('binds CodingPlan keys to the entitlement tenant instead of current workspace', async () => {
      billingInternal.getCodingPlanEntitlement.mockResolvedValue({
        id: 'ent-1',
        userId: 'user-1',
        tenantId: 'tenant-personal',
        productId: 'prod-token',
        status: 'ACTIVE',
      });
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey({
        tenantId: 'tenant-personal',
        productId: null,
        codingPlanEntitlementId: 'ent-1',
      }));

      await service.createKey(
        'user-1',
        'TokenPlan Key',
        undefined,
        null,
        undefined,
        'ent-1',
        'tenant-team',
      );

      expect(billingInternal.getCodingPlanEntitlement).toHaveBeenCalledWith('ent-1', {
        userId: 'user-1',
        productId: undefined,
      });
      expect(tenantService.assertTenantAccess).toHaveBeenCalledWith(
        'user-1',
        'tenant-personal',
        ['owner', 'member'],
      );
      expect(repo.countByTenant).not.toHaveBeenCalled();
      expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({
        tenantId: 'tenant-personal',
        codingPlanEntitlementId: 'ent-1',
      }));
      // 自营 entitlement（无 fulfillmentMode → 非转售）走事务化创建（含每 entitlement 上限），不走 API Platform 创建。
      expect(repo.createCodingPlanKeyWithinLimit).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          tenantId: 'tenant-personal',
          productId: 'prod-token',
          codingPlanEntitlementId: 'ent-1',
        }),
        'ent-1',
        expect.any(Number),
      );
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).not.toHaveBeenCalled();
    });

    it('keeps CodingPlan entitlement keys provisioning until the billing mirror activates atomically', async () => {
      billingInternal.getCodingPlanEntitlement.mockResolvedValue({
        id: 'ent-1',
        userId: 'user-1',
        tenantId: 'tenant-personal',
        productId: 'prod-coding',
        fulfillmentMode: 'platform_model_package',
        status: 'ACTIVE',
      });
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockImplementation(async (data: any) => makePrismaKey(data));

      const result = await service.createKey(
        'user-1',
        'Coding Key',
        undefined,
        null,
        undefined,
        'ent-1',
        null,
      );

      expect(result.key.isActive).toBe(false);
      expect(result.key.provisioningStatus).toBe('PROVISIONING');
      expect(repo.createCodingPlanKeyWithinLimit).toHaveBeenCalledWith(
        expect.objectContaining({
          codingPlanEntitlementId: 'ent-1',
          isActive: false,
          provisioningStatus: 'PROVISIONING',
          activatedAt: null,
        }),
        expect.objectContaining({
          codingPlanEntitlementId: 'ent-1',
          isActive: true,
        }),
        'ent-1',
        expect.any(Number),
      );
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).not.toHaveBeenCalled();
    });

    it('resolves the default PAYG product from billing config when no product is requested', async () => {
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey());

      await service.createKey('user-1', 'PAYG Key');

      expect(billingInternal.getDefaultProduct).toHaveBeenCalledWith({
        billingMode: 'PAY_AS_YOU_GO',
      });
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          productId: 'prod-payg',
        }),
        200,
      );
    });

    it('enqueues provisioning instead of calling downstream services inline', async () => {
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey());
      const billingInternal = {
        getDefaultProduct: jest.fn().mockResolvedValue({ id: 'prod-payg' }),
        mirrorApiKey: jest.fn().mockResolvedValue({}),
      };
      const provisioningOutbox = {
        buildMirrorPayload: jest.fn((key: any, productId?: string | null) => ({
          id: key.id,
          productId,
          isActive: key.isActive,
          expiresAt: key.expiresAt,
          ipWhitelist: key.ipWhitelist,
          rateLimitRpm: key.rateLimitRpm,
        })),
      };
      const serviceWithBilling = new ApiKeyService(
        repo,
        redis,
        verification as any,
        billingInternal as any,
        provisioningOutbox as any,
        tenantService as any,
      );

      await serviceWithBilling.createKey('user-1', 'PAYG Key');

      expect(billingInternal.mirrorApiKey).not.toHaveBeenCalled();
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: false }),
        expect.objectContaining({
          productId: 'prod-payg',
          isActive: true,
          expiresAt: null,
          ipWhitelist: null,
          rateLimitRpm: 60,
        }),
        200,
      );
    });

    it('does not roll back the local key when billing is temporarily unavailable', async () => {
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey({ id: 'key-rollback' }));
      billingInternal.mirrorApiKey.mockRejectedValue(new Error('billing down'));

      await expect(service.createKey('user-1', 'PAYG Key')).resolves.toEqual(
        expect.objectContaining({ plainKey: expect.stringMatching(/^rk-/) }),
      );

      expect(billingInternal.mirrorApiKey).not.toHaveBeenCalled();
      expect(repo.deleteById).not.toHaveBeenCalled();
    });

    it('caps API Platform keys at 200 per workspace', async () => {
      repo.createApiPlatformKeyWithinWorkspaceLimit.mockResolvedValue({ created: null, exceeded: true });

      await expect(service.createKey('user-1', 'Extra Key')).rejects.toThrow(
        '每个 Workspace 最多创建 200 个 API Key',
      );
      expect(repo.countByTenant).not.toHaveBeenCalled();
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: 'tenant-1', codingPlanEntitlementId: null }),
        expect.any(Object),
        200,
      );
    });

    it('rejects a key creation that lost active membership while waiting for the workspace lock', async () => {
      repo.createApiPlatformKeyWithinWorkspaceLimit.mockResolvedValue({
        created: null,
        exceeded: false,
        memberInactive: true,
      });

      await expect(service.createKey('user-1', 'Late Key')).rejects.toThrow(
        '工作区成员已被停用，不能创建 API Key',
      );

      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).toHaveBeenCalled();
    });

    // ---- P3: 计费分界硬闸 / 自营专属 key 限流豁免 + 每 entitlement 上限（provisioning-outbox 架构） ----

    it('rejects a generic key whose productId points to a CODING_PLAN product (no entitlement)', async () => {
      repo.countByTenant.mockResolvedValue(0);
      billingInternal.getDefaultProduct.mockImplementation((params?: { billingMode?: string }) =>
        params?.billingMode === 'CODING_PLAN'
          ? Promise.resolve({ id: 'prod-coding', billingMode: 'CODING_PLAN', isActive: true })
          : Promise.resolve({ id: 'prod-payg', billingMode: 'PAY_AS_YOU_GO', isActive: true }),
      );

      await expect(
        service.createKey('user-1', 'Sneaky Key', undefined, null, 'prod-coding'),
      ).rejects.toThrow(BadRequestException);
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).not.toHaveBeenCalled();
    });

    it('allows a generic key when the coding-plan product probe fails transiently (non-400)', async () => {
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey());
      billingInternal.getDefaultProduct.mockImplementation((params?: { billingMode?: string }) =>
        params?.billingMode === 'CODING_PLAN'
          ? Promise.reject(new HttpException('billing down', 502))
          : Promise.resolve({ id: 'prod-payg', billingMode: 'PAY_AS_YOU_GO', isActive: true }),
      );

      await expect(
        service.createKey('user-1', 'PAYG Key', undefined, null, 'billing-product-id'),
      ).resolves.toBeTruthy();
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).toHaveBeenCalled();
    });

    it('keeps CodingPlan entitlement keys on the entitlement-specific limit path', async () => {
      billingInternal.getCodingPlanEntitlement.mockResolvedValue({
        id: 'ent-1',
        userId: 'user-1',
        tenantId: 'tenant-personal',
        productId: 'prod-coding',
        fulfillmentMode: 'platform_model_package',
        status: 'ACTIVE',
      });
      repo.countByTenant.mockResolvedValue(10_000);
      repo.create.mockResolvedValue(makePrismaKey({ codingPlanEntitlementId: 'ent-1' }));

      await expect(
        service.createKey('user-1', 'Coding Key', undefined, null, undefined, 'ent-1', null),
      ).resolves.toEqual(expect.objectContaining({
        plainKey: expect.stringMatching(/^rk-/),
      }));

      expect(repo.countByTenant).not.toHaveBeenCalled();
      expect(repo.createCodingPlanKeyWithinLimit).toHaveBeenCalledWith(
        expect.objectContaining({ codingPlanEntitlementId: 'ent-1' }),
        expect.any(Object),
        'ent-1',
        expect.any(Number),
      );
    });

    it('does not apply the default key-level RPM for self-operated entitlement keys', async () => {
      billingInternal.getCodingPlanEntitlement.mockResolvedValue({
        id: 'ent-1',
        userId: 'user-1',
        tenantId: 'tenant-personal',
        productId: 'prod-coding',
        fulfillmentMode: 'platform_model_package',
        status: 'ACTIVE',
      });
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey({ codingPlanEntitlementId: 'ent-1' }));

      await service.createKey('user-1', 'Coding Key', undefined, null, undefined, 'ent-1', null);

      expect(repo.createCodingPlanKeyWithinLimit).toHaveBeenCalledWith(
        expect.objectContaining({ rateLimitRpm: null, codingPlanEntitlementId: 'ent-1' }),
        expect.any(Object),
        'ent-1',
        expect.any(Number),
      );
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).not.toHaveBeenCalled();
    });

    it('enforces the per-entitlement key limit atomically for self-operated entitlements', async () => {
      billingInternal.getCodingPlanEntitlement.mockResolvedValue({
        id: 'ent-1',
        userId: 'user-1',
        tenantId: 'tenant-personal',
        productId: 'prod-coding',
        fulfillmentMode: 'platform_model_package',
        status: 'ACTIVE',
      });
      repo.countByTenant.mockResolvedValue(0);
      repo.createCodingPlanKeyWithinLimit.mockResolvedValue({ created: null, exceeded: true });

      await expect(
        service.createKey('user-1', 'Sixth Key', undefined, null, undefined, 'ent-1', null),
      ).rejects.toThrow(BadRequestException);
      expect(repo.createCodingPlanKeyWithinLimit).toHaveBeenCalled();
    });

    it('honors CODING_PLAN_KEYS_PER_ENTITLEMENT_LIMIT env override', async () => {
      billingInternal.getCodingPlanEntitlement.mockResolvedValue({
        id: 'ent-1',
        userId: 'user-1',
        tenantId: 'tenant-personal',
        productId: 'prod-coding',
        fulfillmentMode: 'platform_model_package',
        status: 'ACTIVE',
      });
      repo.countByTenant.mockResolvedValue(0);
      repo.createCodingPlanKeyWithinLimit.mockResolvedValue({ created: null, exceeded: true });
      const configMock = { get: jest.fn().mockReturnValue('2') };
      const svc = new ApiKeyService(
        repo,
        redis,
        verification as any,
        billingInternal as any,
        provisioningOutbox as any,
        tenantService as any,
        configMock as any,
      );

      await expect(
        svc.createKey('user-1', 'Third Key', undefined, null, undefined, 'ent-1', null),
      ).rejects.toThrow(/2/);
      expect(configMock.get).toHaveBeenCalledWith('CODING_PLAN_KEYS_PER_ENTITLEMENT_LIMIT');
      expect(repo.createCodingPlanKeyWithinLimit).toHaveBeenCalledWith(
        expect.any(Object),
        expect.any(Object),
        'ent-1',
        2,
      );
    });

    it('keeps default RPM and enforces the per-entitlement limit for resale entitlements', async () => {
      billingInternal.getCodingPlanEntitlement.mockResolvedValue({
        id: 'ent-resale',
        userId: 'user-1',
        tenantId: 'tenant-personal',
        productId: 'prod-resale',
        fulfillmentMode: 'provider_resale',
        status: 'ACTIVE',
      });
      repo.countByTenant.mockResolvedValue(0);
      repo.create.mockResolvedValue(makePrismaKey({ codingPlanEntitlementId: 'ent-resale' }));

      await service.createKey('user-1', 'Resale Key', undefined, null, undefined, 'ent-resale', null);

      expect(repo.createCodingPlanKeyWithinLimit).toHaveBeenCalledWith(
        expect.objectContaining({ rateLimitRpm: RATE_LIMIT_PER_KEY }),
        expect.objectContaining({ codingPlanEntitlementId: 'ent-resale' }),
        'ent-resale',
        expect.any(Number),
      );
      expect(repo.createApiPlatformKeyWithinWorkspaceLimit).not.toHaveBeenCalled();
    });
  });

  // ============================================================
  // revealKey
  // ============================================================
  describe('revealKey', () => {
    function encryptedKeyService() {
      const configMock = {
        get: jest.fn((key: string) => (key === 'ENCRYPTION_KEY' ? ENCRYPTION_TEST_KEY : undefined)),
      };
      return new ApiKeyService(
        repo,
        redis,
        verification as any,
        billingInternal as any,
        provisioningOutbox as any,
        tenantService as any,
        configMock as any,
      );
    }

    it('decrypts and returns a stored API key plaintext', async () => {
      const plainKey = `rk-${'a'.repeat(64)}`;
      const keyHash = crypto
        .createHmac('sha256', HMAC_TEST_SECRET)
        .update(plainKey)
        .digest('hex');
      repo.findByIdAndTenant.mockResolvedValue(makePrismaKey({
        keyHash,
        keyEncrypted: encrypt(plainKey, ENCRYPTION_TEST_KEY),
      }));

      const result = await encryptedKeyService().revealKey('key-1', 'user-1', 'tenant-1');

      expect(result).toEqual({ plainKey });
      expect(repo.findByIdAndTenant).toHaveBeenCalledWith('key-1', 'tenant-1', undefined);
    });

    it('rejects old keys without encrypted plaintext', async () => {
      repo.findByIdAndTenant.mockResolvedValue(makePrismaKey({ keyEncrypted: null }));

      await expect(
        encryptedKeyService().revealKey('key-1', 'user-1', 'tenant-1'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ============================================================
  // getUserKeys
  // ============================================================
  describe('getUserKeys', () => {
    it('returns mapped ApiKey array', async () => {
      repo.findByTenant.mockResolvedValue([
        makePrismaKey({ id: 'k1', name: 'Key1' }),
        makePrismaKey({ id: 'k2', name: 'Key2' }),
      ]);

      const keys = await service.getUserKeys('user-1');
      expect(keys).toHaveLength(2);
      expect(keys[0].id).toBe('k1');
      expect(keys[1].id).toBe('k2');
      expect(billingInternal.getApiKeySpend).toHaveBeenCalledWith(['k1', 'k2']);
    });

    it('includes total spend for each key', async () => {
      repo.findByTenant.mockResolvedValue([
        makePrismaKey({ id: 'k1', name: 'Key1', budgetUsd: new Prisma.Decimal('10') }),
        makePrismaKey({ id: 'k2', name: 'Key2', budgetUsd: null }),
      ]);
      billingInternal.getApiKeySpend.mockResolvedValue([
        { apiKeyId: 'k1', usageUsd: 4.5 },
      ]);

      const keys = await service.getUserKeys('user-1');

      expect(keys[0].usageCents).toBe(450);
      expect(keys[0].usageUsd).toBe(4.5);
      expect(keys[0].budgetCents).toBe(1000);
      expect(keys[1].usageCents).toBe(0);
    });

    it('treats null costUsd aggregate as zero spend', async () => {
      repo.findByTenant.mockResolvedValue([makePrismaKey({ id: 'k1', name: 'Key1' })]);
      billingInternal.getApiKeySpend.mockResolvedValue([
        { apiKeyId: 'k1', usageUsd: null },
      ]);

      const [key] = await service.getUserKeys('user-1');

      expect(key.usageCents).toBe(0);
      expect(key.usageUsd).toBe(0);
    });

    it('accepts usageCents from billing spend response', async () => {
      repo.findByTenant.mockResolvedValue([makePrismaKey({ id: 'k1', name: 'Key1' })]);
      billingInternal.getApiKeySpend.mockResolvedValue([
        { apiKeyId: 'k1', usageCents: 1234 },
      ]);

      const [key] = await service.getUserKeys('user-1');

      expect(key.usageCents).toBe(1234);
      expect(key.usageUsd).toBe(12.34);
    });

    it('returns empty array when user has no keys', async () => {
      repo.findByTenant.mockResolvedValue([]);
      const keys = await service.getUserKeys('user-1');
      expect(keys).toEqual([]);
      expect(billingInternal.getApiKeySpend).not.toHaveBeenCalled();
    });

    it('can return a limited key list without billing spend', async () => {
      repo.findByTenant.mockResolvedValue([
        makePrismaKey({ id: 'k1', name: 'Key1' }),
      ]);

      const keys = await service.getUserKeys('user-1', null, {
        includeSpend: false,
        limit: 3,
      });

      expect(repo.findByTenant).toHaveBeenCalledWith('tenant-1', {
        userId: undefined,
        limit: 3,
        codingPlanEntitlementId: null,
      });
      expect(keys).toHaveLength(1);
      expect(keys[0].usageCents).toBe(0);
      expect(billingInternal.getApiKeySpend).not.toHaveBeenCalled();
    });

    it('filters product keys through billing mirror ordering and metadata', async () => {
      repo.findByTenant.mockResolvedValue([
        makePrismaKey({ id: 'k1', name: 'PAYG Key', productId: null }),
        makePrismaKey({ id: 'k2', name: 'Coding Key', productId: null }),
      ]);
      billingInternal.listApiKeyMirrors.mockResolvedValue([
        {
          id: 'k2',
          userId: 'user-1',
          tenantId: 'tenant-1',
          productId: 'prod-token',
          productName: 'Token Plan',
          usageCents: 250,
          rateLimitRpm: 120,
        },
      ]);
      repo.findByIdAndTenant.mockResolvedValue(makePrismaKey({ id: 'k2', name: 'Coding Key', productId: null }));

      const keys = await service.getUserKeys('user-1', null, {
        includeSpend: false,
        productId: 'prod-token',
      });

      expect(repo.findByTenant).not.toHaveBeenCalled();
      expect(billingInternal.listApiKeyMirrors).toHaveBeenCalledWith({
        userId: undefined,
        tenantId: 'tenant-1',
        productId: 'prod-token',
      });
      expect(keys).toHaveLength(1);
      expect(keys[0]).toEqual(expect.objectContaining({
        id: 'k2',
        productId: 'prod-token',
        productName: 'Token Plan',
        usageCents: 250,
        rateLimitRpm: 120,
      }));
      expect(billingInternal.getApiKeySpend).not.toHaveBeenCalled();
    });

    it('uses the requested workspace when listing PAYG product keys', async () => {
      tenantService.resolveCurrentTenant.mockResolvedValueOnce({ id: 'tenant-2' });
      billingInternal.listApiKeyMirrors.mockResolvedValue([]);
      repo.findByTenant.mockResolvedValue([]);

      await service.getApiPlatformKeys('user-1', 'tenant-2', {
        includeSpend: false,
        productId: 'prod-payg',
      });

      expect(tenantService.resolveCurrentTenant).toHaveBeenCalledWith('user-1', 'tenant-2');
      expect(billingInternal.listApiKeyMirrors).toHaveBeenCalledWith({
        userId: undefined,
        tenantId: 'tenant-2',
        productId: 'prod-payg',
      });
      expect(repo.findByTenant).not.toHaveBeenCalled();
    });

    it('keeps PAYG product key lists scoped to the current member', async () => {
      tenantService.resolveCurrentTenant.mockResolvedValueOnce({ id: 'tenant-2' });
      tenantService.assertTenantAccess.mockResolvedValueOnce({ id: 'member-2', role: 'member' });
      billingInternal.listApiKeyMirrors.mockResolvedValue([]);
      repo.findByTenant.mockResolvedValue([]);

      await service.getApiPlatformKeys('user-1', 'tenant-2', {
        includeSpend: false,
        productId: 'prod-payg',
      });

      expect(billingInternal.listApiKeyMirrors).toHaveBeenCalledWith({
        userId: 'user-1',
        tenantId: 'tenant-2',
        productId: 'prod-payg',
      });
      expect(repo.findByTenant).not.toHaveBeenCalled();
    });

    it('filters key list to the current user for member role', async () => {
      tenantService.assertTenantAccess.mockResolvedValueOnce({ id: 'member-1', role: 'member' });
      repo.findByTenant.mockResolvedValue([]);

      await service.getUserKeys('user-1');

      expect(repo.findByTenant).toHaveBeenCalledWith('tenant-1', {
        userId: 'user-1',
        limit: undefined,
        codingPlanEntitlementId: null,
      });
    });

    it('lastUsedAt is null when not set', async () => {
      repo.findByTenant.mockResolvedValue([makePrismaKey({ lastUsedAt: null })]);
      const [key] = await service.getUserKeys('user-1');
      expect(key.lastUsedAt).toBeNull();
    });

    it('lastUsedAt is ISO string when set', async () => {
      const date = new Date('2025-06-01T12:00:00.000Z');
      repo.findByTenant.mockResolvedValue([makePrismaKey({ lastUsedAt: date })]);
      const [key] = await service.getUserKeys('user-1');
      expect(key.lastUsedAt).toBe(date.toISOString());
    });
  });

  // ============================================================
  // domain scoped API key lists
  // ============================================================
  describe('domain scoped key lists', () => {
    it('keeps API Platform product lists separate from TokenPlan mirrors', async () => {
      billingInternal.listApiKeyMirrors.mockResolvedValue([
        { id: 'api-key', userId: 'user-1', tenantId: 'tenant-1', productId: 'prod-payg' },
        {
          id: 'token-key',
          userId: 'user-1',
          tenantId: 'tenant-1',
          productId: 'prod-payg',
          codingPlanEntitlementId: 'ent-1',
        },
      ]);
      repo.findByIdAndTenant.mockImplementation(async (id: string) =>
        makePrismaKey({
          id,
          tenantId: 'tenant-1',
          productId: 'prod-payg',
          codingPlanEntitlementId: id === 'token-key' ? 'ent-1' : null,
        }),
      );

      const keys = await service.getApiPlatformKeys('user-1', null, {
        includeSpend: false,
        productId: 'prod-payg',
      });

      expect(keys.map((key) => key.id)).toEqual(['api-key']);
    });

    it('keeps pending local API Platform status when the billing mirror is stale', async () => {
      billingInternal.listApiKeyMirrors.mockResolvedValue([
        {
          id: 'api-key',
          userId: 'user-1',
          tenantId: 'tenant-1',
          productId: 'prod-payg',
          isActive: false,
          provisioningStatus: 'SUSPENDED',
          rateLimitTpm: 111,
        },
      ]);
      repo.findByIdAndTenant.mockResolvedValue(
        makePrismaKey({
          id: 'api-key',
          tenantId: 'tenant-1',
          productId: 'prod-payg',
          isActive: true,
          provisioningStatus: 'PROVISIONING',
          provisioningSequence: 2,
          billingProvisionedSequence: 1,
          rateLimitTpm: 50000,
        }),
      );

      const keys = await service.getApiPlatformKeys('user-1', null, {
        includeSpend: false,
        productId: 'prod-payg',
      });

      expect(keys).toHaveLength(1);
      expect(keys[0]).toEqual(expect.objectContaining({
        id: 'api-key',
        isActive: true,
        provisioningStatus: 'PROVISIONING',
        rateLimitTpm: 50000,
      }));
    });

    it('uses the synchronized billing mirror status for API Platform product keys', async () => {
      billingInternal.listApiKeyMirrors.mockResolvedValue([
        {
          id: 'api-key',
          userId: 'user-1',
          tenantId: 'tenant-1',
          productId: 'prod-payg',
          isActive: false,
          provisioningStatus: 'SUSPENDED',
          rateLimitTpm: 12000,
        },
      ]);
      repo.findByIdAndTenant.mockResolvedValue(
        makePrismaKey({
          id: 'api-key',
          tenantId: 'tenant-1',
          productId: 'prod-payg',
          isActive: true,
          provisioningStatus: 'ACTIVE',
          provisioningSequence: 2,
          billingProvisionedSequence: 2,
        }),
      );

      const keys = await service.getApiPlatformKeys('user-1', null, {
        includeSpend: false,
        productId: 'prod-payg',
      });

      expect(keys).toHaveLength(1);
      expect(keys[0]).toEqual(expect.objectContaining({
        id: 'api-key',
        isActive: false,
        provisioningStatus: 'SUSPENDED',
        rateLimitTpm: 12000,
      }));
    });

    it('lists only TokenPlan keys for a TokenPlan product', async () => {
      billingInternal.listApiKeyMirrors.mockResolvedValue([
        { id: 'api-key', userId: 'user-1', tenantId: 'tenant-1', productId: 'prod-token' },
        {
          id: 'token-key',
          userId: 'user-1',
          tenantId: 'tenant-1',
          productId: 'prod-token',
          codingPlanEntitlementId: 'ent-1',
        },
      ]);
      repo.findByIdAndTenant.mockImplementation(async (id: string) =>
        makePrismaKey({
          id,
          tenantId: 'tenant-1',
          productId: 'prod-token',
          codingPlanEntitlementId: id === 'token-key' ? 'ent-1' : null,
        }),
      );

      const keys = await service.getTokenPlanKeys('user-1', null, {
        includeSpend: false,
        productId: 'prod-token',
      });

      expect(keys.map((key) => key.id)).toEqual(['token-key']);
    });

    it('lists only keys for the requested TokenPlan entitlement', async () => {
      billingInternal.getCodingPlanEntitlement.mockResolvedValue({
        id: 'ent-1',
        userId: 'user-1',
        tenantId: 'tenant-personal',
        productId: 'prod-token',
        fulfillmentMode: 'provider_resale',
        status: 'ACTIVE',
      });
      billingInternal.listApiKeyMirrors.mockResolvedValue([
        {
          id: 'token-key-1',
          userId: 'user-1',
          tenantId: 'tenant-personal',
          productId: 'prod-token',
          codingPlanEntitlementId: 'ent-1',
        },
        {
          id: 'token-key-2',
          userId: 'user-1',
          tenantId: 'tenant-personal',
          productId: 'prod-token',
          codingPlanEntitlementId: 'ent-2',
        },
      ]);
      repo.findByIdAndTenant.mockImplementation(async (id: string) =>
        makePrismaKey({
          id,
          tenantId: 'tenant-personal',
          productId: 'prod-token',
          codingPlanEntitlementId: id === 'token-key-1' ? 'ent-1' : 'ent-2',
        }),
      );

      const keys = await service.getTokenPlanEntitlementKeys('user-1', 'ent-1', {
        includeSpend: false,
        productId: 'prod-token',
      });

      expect(billingInternal.getCodingPlanEntitlement).toHaveBeenCalledWith('ent-1', {
        userId: 'user-1',
        productId: 'prod-token',
      });
      expect(billingInternal.listApiKeyMirrors).toHaveBeenCalledWith({
        userId: undefined,
        tenantId: 'tenant-personal',
        productId: 'prod-token',
      });
      expect(keys.map((key) => key.id)).toEqual(['token-key-1']);
    });

    it('requires productId when listing TokenPlan product keys', async () => {
      await expect(service.getTokenPlanKeys('user-1')).rejects.toThrow(BadRequestException);
    });
    // 注：跨工作区 key scope 修复已被队友 test(75e6c31) 的 resolveTenantAccess 重构覆盖，
    // 本次单独修复及其针对旧实现的断言用例一并作废（见 apikey.service.ts listUserKeys 注释）。
  });

  // ============================================================
  // deleteKey
  // ============================================================
  describe('deleteKey', () => {
    it('deletes key and clears Redis cache', async () => {
      repo.findByIdAndTenant.mockResolvedValue(makePrismaKey({ keyHash: 'hash-1' }));
      repo.deleteById.mockResolvedValue(undefined);
      redis.del.mockResolvedValue(1);

      await service.deleteKey('key-1', 'user-1');

      expect(repo.findByIdAndTenant).toHaveBeenCalledWith('key-1', 'tenant-1', undefined);
      expect(repo.deleteByIdWithProvisioningOutbox).toHaveBeenCalledWith('key-1', { id: 'key-1' });
      expect(redis.del).toHaveBeenCalledWith('apikey:hash-1');
      expect(billingInternal.revokeApiKey).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when key not found or not owned by user', async () => {
      repo.findByIdAndTenant.mockResolvedValue(null);

      await expect(service.deleteKey('missing', 'user-1')).rejects.toThrow(
        NotFoundException,
      );
      expect(repo.deleteByIdWithProvisioningOutbox).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
    });

    it('only deletes own keys for member role', async () => {
      tenantService.assertTenantAccess.mockResolvedValueOnce({ id: 'member-1', role: 'member' });
      repo.findByIdAndTenant.mockResolvedValue(makePrismaKey({ keyHash: 'hash-1' }));
      repo.deleteById.mockResolvedValue(undefined);

      await service.deleteKey('key-1', 'user-1');

      expect(repo.findByIdAndTenant).toHaveBeenCalledWith('key-1', 'tenant-1', 'user-1');
    });
  });

  // ============================================================
  // updateApiPlatformKey
  // ============================================================
  describe('updateApiPlatformKey', () => {
    it('updates editable key config, queues mirror update, and clears Redis cache', async () => {
      const current = makePrismaKey({
        keyHash: 'h-edit',
        productId: 'prod-payg',
        allowedModels: null,
        rateLimitRpm: 60,
        rateLimitTpm: null,
      });
      repo.findByIdAndTenant.mockResolvedValue(current);
      repo.updateConfigWithProvisioningOutbox.mockImplementation(async (_id: string, data: any) =>
        makePrismaKey({
          ...current,
          ...data,
          provisioningStatus: 'PROVISIONING',
          provisioningSequence: 1,
        }),
      );
      billingInternal.getApiKeySpend.mockResolvedValue([{ apiKeyId: 'key-1', usageUsd: 1.23 }]);

      const result = await service.updateApiPlatformKey('key-1', 'user-1', null, {
        name: 'Updated Key',
        allowedModels: ['gpt-4'],
        budgetCents: 2500,
        rateLimitRpm: null,
        rateLimitTpm: 50000,
        maxTokensPerCall: 8192,
      });

      expect(billingInternal.listPaygModelPricing).toHaveBeenCalledWith('prod-payg');
      expect(repo.updateConfigWithProvisioningOutbox).toHaveBeenCalledWith(
        'key-1',
        expect.objectContaining({
          name: 'Updated Key',
          allowedModels: JSON.stringify(['gpt-4']),
          budgetUsd: new Prisma.Decimal(25),
          rateLimitRpm: null,
          rateLimitTpm: 50000,
          maxTokensPerCall: 8192,
        }),
        expect.objectContaining({
          name: 'Updated Key',
          allowedModels: JSON.stringify(['gpt-4']),
          rateLimitRpm: null,
          rateLimitTpm: 50000,
          maxTokensPerCall: 8192,
        }),
        true,
      );
      expect(redis.del).toHaveBeenCalledWith('apikey:h-edit');
      expect(result.name).toBe('Updated Key');
      expect(result.allowedModels).toEqual(['gpt-4']);
      expect(result.budgetCents).toBe(2500);
      expect(result.rateLimitRpm).toBeNull();
      expect(result.rateLimitTpm).toBe(50000);
      expect(result.maxTokensPerCall).toBe(8192);
      expect(result.usageUsd).toBe(1.23);
    });
  });

  // ============================================================
  // toggleKey
  // ============================================================
  describe('toggleKey', () => {
    it('deactivates key and clears Redis cache', async () => {
      const prismaKey = makePrismaKey({ isActive: false });
      repo.findByIdAndTenant.mockResolvedValue(makePrismaKey({ keyHash: 'h-123' }));
      repo.updateIsActive.mockResolvedValue(prismaKey);
      repo.findById.mockResolvedValue(prismaKey);
      redis.del.mockResolvedValue(1);

      const result = await service.toggleKey('key-1', 'user-1', false);

      expect(repo.updateIsActiveWithProvisioningOutbox).toHaveBeenCalledWith(
        'key-1',
        false,
        expect.objectContaining({ id: 'key-1', isActive: false }),
      );
      expect(redis.del).toHaveBeenCalledWith('apikey:h-123');
      expect(billingInternal.getApiKeySpend).toHaveBeenCalledWith(['key-1']);
      expect(billingInternal.mirrorApiKey).not.toHaveBeenCalled();
      expect(result.isActive).toBe(false);
    });

    it('activates key and clears Redis cache', async () => {
      const prismaKey = makePrismaKey({ isActive: true });
      repo.findByIdAndTenant.mockResolvedValue(makePrismaKey({ keyHash: 'h-456' }));
      repo.updateIsActive.mockResolvedValue(prismaKey);
      repo.findById.mockResolvedValue(prismaKey);
      redis.del.mockResolvedValue(1);

      const result = await service.toggleKey('key-1', 'user-1', true);

      expect(repo.updateIsActiveWithProvisioningOutbox).toHaveBeenCalledWith(
        'key-1',
        true,
        expect.objectContaining({ id: 'key-1', isActive: true }),
      );
      expect(redis.del).toHaveBeenCalledWith('apikey:h-456');
      expect(result.isActive).toBe(true);
    });

    it('rejects activation when the key owner membership became inactive', async () => {
      repo.findByIdAndTenant.mockResolvedValue(makePrismaKey({ keyHash: 'h-disabled-member' }));
      repo.updateIsActiveWithProvisioningOutbox.mockResolvedValue(null);

      await expect(service.toggleKey('key-1', 'user-1', true)).rejects.toThrow(
        '工作区成员已被停用，不能启用 API Key',
      );

      expect(redis.del).not.toHaveBeenCalledWith('apikey:h-disabled-member');
    });

    it('throws NotFoundException when key not found', async () => {
      repo.findByIdAndTenant.mockResolvedValue(null);

      await expect(service.toggleKey('missing', 'user-1', true)).rejects.toThrow(
        NotFoundException,
      );
      expect(repo.updateIsActiveWithProvisioningOutbox).not.toHaveBeenCalled();
    });
  });

  // ============================================================
  // getBudgetStatus
  // ============================================================
  describe('getBudgetStatus', () => {
    it('returns budget and total usage', async () => {
      repo.findById.mockResolvedValue(makePrismaKey({ budgetUsd: new Prisma.Decimal('25') }));
      billingInternal.getApiKeySpend.mockResolvedValue([{ apiKeyId: 'key-1', usageUsd: 12 }]);

      const result = await service.getBudgetStatus('key-1');

      expect(repo.findById).toHaveBeenCalledWith('key-1');
      expect(billingInternal.getApiKeySpend).toHaveBeenCalledWith(['key-1']);
      expect(result).toEqual({
        budgetCents: 2500,
        usageCents: 1200,
      });
    });

    it('returns null budget when no budget is configured', async () => {
      repo.findById.mockResolvedValue(makePrismaKey({ budgetUsd: null }));
      billingInternal.getApiKeySpend.mockResolvedValue([{ apiKeyId: 'key-1', usageUsd: 1.23 }]);

      const result = await service.getBudgetStatus('key-1');

      expect(result).toEqual({
        budgetCents: null,
        usageCents: 123,
      });
    });

    it('throws NotFoundException when key is missing', async () => {
      repo.findById.mockResolvedValue(null);

      await expect(service.getBudgetStatus('missing')).rejects.toThrow(
        NotFoundException,
      );
      expect(billingInternal.getApiKeySpend).not.toHaveBeenCalled();
    });
  });

  // ============================================================
  // validateKey
  // ============================================================
  describe('validateKey', () => {
    it('returns cached valid result from Redis', async () => {
      const cached = JSON.stringify({
        userId: 'user-1',
        tenantId: 'tenant-1',
        apiKeyId: 'key-1',
        provisioningStatus: 'ACTIVE',
        allowedModels: ['gpt-4'],
      });
      redis.get.mockResolvedValue(cached);

      const result = await service.validateKey('rk-some-raw-key');

      expect(result).toEqual(expect.objectContaining({
        userId: 'user-1',
        tenantId: 'tenant-1',
        apiKeyId: 'key-1',
        allowedModels: ['gpt-4'],
      }));
      expect(repo.findByKeyHash).not.toHaveBeenCalled();
    });

    it('returns null from Redis when cached INVALID', async () => {
      redis.get.mockResolvedValue('INVALID');

      const result = await service.validateKey('rk-bad-key');
      expect(result).toBeNull();
      expect(repo.findByKeyHash).not.toHaveBeenCalled();
    });

    it('returns null when allowedModels is missing from cache (defaults to null)', async () => {
      const cached = JSON.stringify({ userId: 'u1', tenantId: 'tenant-1', apiKeyId: 'k1', provisioningStatus: 'ACTIVE' });
      redis.get.mockResolvedValue(cached);

      const result = await service.validateKey('rk-raw');
      expect(result).toEqual(expect.objectContaining({
        userId: 'u1',
        tenantId: 'tenant-1',
        apiKeyId: 'k1',
        allowedModels: null,
      }));
    });

    it('ignores legacy cache entries without provisioningStatus and refreshes from DB', async () => {
      redis.get.mockResolvedValueOnce(JSON.stringify({
        userId: 'user-1',
        tenantId: 'tenant-1',
        apiKeyId: 'key-1',
        allowedModels: null,
      }));
      redis.set.mockResolvedValue('OK');
      repo.findByKeyHash.mockResolvedValue(makePrismaKey({ isActive: true, provisioningStatus: 'ACTIVE' }));
      repo.updateLastUsed.mockResolvedValue(undefined);

      const result = await service.validateKey('rk-raw-key');

      expect(result?.apiKeyId).toBe('key-1');
      expect(repo.findByKeyHash).toHaveBeenCalled();
    });

    it('queries DB when not cached — valid active key returns result and caches it', async () => {
      redis.get.mockResolvedValue(null);
      redis.set.mockResolvedValue('OK');
      repo.findByKeyHash.mockResolvedValue(
        makePrismaKey({ isActive: true, allowedModels: null }),
      );
      repo.updateLastUsed.mockResolvedValue(undefined);

      const result = await service.validateKey('rk-raw-key');

      expect(result).toEqual(expect.objectContaining({
        userId: 'user-1',
        tenantId: 'tenant-1',
        apiKeyId: 'key-1',
        allowedModels: null,
        expiresAt: null,
        ipWhitelist: null,
        rateLimitRpm: 60,
      }));

      // Cache should have been set with EX 3600
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining('apikey:'),
        expect.any(String),
        'EX',
        3600,
      );
    });

    it('caches INVALID (300s) and returns null when key is inactive in DB', async () => {
      redis.get.mockResolvedValue(null);
      redis.set.mockResolvedValue('OK');
      repo.findByKeyHash.mockResolvedValue(
        makePrismaKey({ isActive: false }),
      );

      const result = await service.validateKey('rk-raw-key');

      expect(result).toBeNull();
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining('apikey:'),
        'INVALID',
        'EX',
        300,
      );
    });

    it('caches INVALID and returns null when key is not actively provisioned in DB', async () => {
      redis.get.mockResolvedValue(null);
      redis.set.mockResolvedValue('OK');
      repo.findByKeyHash.mockResolvedValue(
        makePrismaKey({ isActive: true, provisioningStatus: 'PROVISIONING' }),
      );

      const result = await service.validateKey('rk-raw-key');

      expect(result).toBeNull();
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining('apikey:'),
        'INVALID',
        'EX',
        300,
      );
    });

    it('caches INVALID and returns null when key is expired in DB', async () => {
      redis.get.mockResolvedValue(null);
      redis.set.mockResolvedValue('OK');
      repo.findByKeyHash.mockResolvedValue(
        makePrismaKey({ isActive: true, expiresAt: new Date('2020-01-01T00:00:00.000Z') }),
      );

      const result = await service.validateKey('rk-expired-key');

      expect(result).toBeNull();
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining('apikey:'),
        'INVALID',
        'EX',
        300,
      );
    });

    it('rejects cached key metadata when cached expiresAt is in the past', async () => {
      redis.get.mockResolvedValue(JSON.stringify({
        userId: 'user-1',
        tenantId: 'tenant-1',
        apiKeyId: 'key-1',
        provisioningStatus: 'ACTIVE',
        allowedModels: null,
        expiresAt: '2020-01-01T00:00:00.000Z',
      }));

      const result = await service.validateKey('rk-expired-cache');

      expect(result).toBeNull();
      expect(repo.findByKeyHash).not.toHaveBeenCalled();
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining('apikey:'),
        'INVALID',
        'EX',
        300,
      );
    });

    it('caches INVALID (300s) and returns null when key not found in DB', async () => {
      redis.get.mockResolvedValue(null);
      redis.set.mockResolvedValue('OK');
      repo.findByKeyHash.mockResolvedValue(null);

      const result = await service.validateKey('rk-raw-key');

      expect(result).toBeNull();
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining('apikey:'),
        'INVALID',
        'EX',
        300,
      );
    });

    it('parses allowedModels JSON when key has allowed models', async () => {
      redis.get.mockResolvedValue(null);
      redis.set.mockResolvedValue('OK');
      repo.findByKeyHash.mockResolvedValue(
        makePrismaKey({ isActive: true, allowedModels: '["gpt-4","claude"]' }),
      );
      repo.updateLastUsed.mockResolvedValue(undefined);

      const result = await service.validateKey('rk-raw-key');

      expect(result?.allowedModels).toEqual(['gpt-4', 'claude']);
    });

    it('hashes the raw key using HMAC-SHA256 for validation', async () => {
      const rawKey = 'rk-testkey123';
      const expectedHash = crypto
        .createHmac('sha256', HMAC_TEST_SECRET)
        .update(rawKey)
        .digest('hex');
      redis.get.mockResolvedValue(null);
      redis.set.mockResolvedValue('OK');
      repo.findByKeyHash.mockResolvedValue(null);

      await service.validateKey(rawKey);

      expect(redis.get).toHaveBeenNthCalledWith(1, `apikey:${expectedHash}`);
      expect(repo.findByKeyHash).toHaveBeenNthCalledWith(1, expectedHash);
    });

    it('falls back to legacy SHA-256 hashes for existing stored keys', async () => {
      const rawKey = 'rk-legacy-key';
      const expectedHash = crypto
        .createHmac('sha256', HMAC_TEST_SECRET)
        .update(rawKey)
        .digest('hex');
      const legacyHash = crypto
        .createHash('sha256')
        .update(rawKey)
        .digest('hex');
      redis.get.mockResolvedValue(null);
      redis.set.mockResolvedValue('OK');
      repo.updateLastUsed.mockResolvedValue(undefined);
      repo.findByKeyHash
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(makePrismaKey({ keyHash: legacyHash, isActive: true }));

      const result = await service.validateKey(rawKey);

      expect(result?.apiKeyId).toBe('key-1');
      expect(repo.findByKeyHash).toHaveBeenNthCalledWith(1, expectedHash);
      expect(repo.findByKeyHash).toHaveBeenNthCalledWith(2, legacyHash);
      expect(redis.set).toHaveBeenCalledWith(
        `apikey:${legacyHash}`,
        expect.any(String),
        'EX',
        3600,
      );
    });

    it('fires updateLastUsed asynchronously after successful validation', async () => {
      redis.get.mockResolvedValue(null);
      redis.set.mockResolvedValue('OK');
      repo.findByKeyHash.mockResolvedValue(makePrismaKey({ isActive: true }));
      // Simulate async success
      repo.updateLastUsed.mockResolvedValue(undefined);

      await service.validateKey('rk-raw-key');

      // Give microtasks a tick
      await Promise.resolve();
      expect(repo.updateLastUsed).toHaveBeenCalledWith('key-1');
    });

    it('updateLastUsed failure does not bubble up (fire-and-forget)', async () => {
      redis.get.mockResolvedValue(null);
      redis.set.mockResolvedValue('OK');
      repo.findByKeyHash.mockResolvedValue(makePrismaKey({ isActive: true }));
      repo.updateLastUsed.mockRejectedValue(new Error('DB down'));

      // Should NOT throw
      await expect(service.validateKey('rk-raw-key')).resolves.not.toBeNull();
    });
  });

  describe('toApiKey defaults', () => {
    it('defaults usageUsd to zero when omitted by an internal caller', () => {
      const result = (service as any).toApiKey(makePrismaKey());

      expect(result.usageUsd).toBe(0);
      expect(result.usageCents).toBe(0);
    });
  });
});
