import { UserAdminInternalService } from './user-admin-internal.service';

describe('UserAdminInternalService', () => {
  const now = new Date('2026-06-13T08:00:00.000Z');

  function buildPrisma() {
    const prisma = {
      user: {
        findMany: jest.fn(),
        count: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      userIdentity: {
        upsert: jest.fn(),
      },
      apiKey: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      apiKeyProvisioningOutbox: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      onboardingProvisioningOutbox: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      userMirrorOutbox: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation(async (fn: any): Promise<unknown> => fn(prisma));
    return prisma;
  }

  function buildRedis() {
    return {
      keys: jest.fn().mockResolvedValue([]),
      del: jest.fn(),
    };
  }

  function buildApiKeyRepository() {
    return {
      findById: jest.fn(),
      updateIsActiveWithProvisioningOutbox: jest.fn(),
      deleteByIdWithProvisioningOutbox: jest.fn(),
    };
  }

  function buildProvisioningOutbox() {
    return {
      buildMirrorPayload: jest.fn((key: Record<string, unknown>) => ({
        id: key.id,
        isActive: key.isActive,
        keyHash: key.keyHash,
      })),
    };
  }

  function buildUserMirrorOutbox() {
    return {
      enqueueWithTx: jest.fn().mockResolvedValue({ id: 'user-mirror-job-1' }),
    };
  }

  function buildPhoneLookup() {
    return {
      findUser: jest.fn().mockResolvedValue(null),
      writeData: jest.fn((phone: string | null) => ({
        phone,
        phoneLookupKey: phone?.startsWith('1') && phone.length === 11
          ? `lookup:${phone}`
          : null,
      })),
    };
  }

  function buildService(
    prisma = buildPrisma(),
    redis = buildRedis(),
    apiKeyRepository = buildApiKeyRepository(),
    provisioningOutbox = buildProvisioningOutbox(),
    userMirrorOutbox = buildUserMirrorOutbox(),
    phoneLookup = buildPhoneLookup(),
  ) {
    return {
      prisma,
      redis,
      apiKeyRepository,
      provisioningOutbox,
      userMirrorOutbox,
      phoneLookup,
      service: new UserAdminInternalService(
        prisma as never,
        redis as never,
        apiKeyRepository as never,
        provisioningOutbox as never,
        userMirrorOutbox as never,
        phoneLookup as never,
      ),
    };
  }

  function user(overrides: Record<string, unknown> = {}) {
    return {
      id: 'user-1',
      email: 'alice@example.com',
      phone: null,
      password: 'hash',
      nickname: 'Alice',
      avatar: null,
      role: 'USER',
      isActive: true,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      externalId: null,
      lastLoginAt: now,
      currentTenantId: 'tenant-1',
      identities: [
        {
          id: 'identity-1',
          provider: 'auth0',
          subject: 'auth0|alice',
          email: 'alice@example.com',
          emailVerified: true,
          createdAt: now,
        },
      ],
      verifications: [
        {
          type: 'ENTERPRISE',
          status: 'VERIFIED',
          updatedAt: now,
        },
      ],
      ...overrides,
    };
  }

  function apiKey(overrides: Record<string, unknown> = {}) {
    return {
      id: 'key-1',
      userId: 'user-1',
      tenantId: 'tenant-1',
      productId: 'prod-1',
      codingPlanEntitlementId: null,
      name: 'Primary',
      prefix: 'rk-abc12345',
      keyHash: 'hash-1',
      isActive: true,
      provisioningStatus: 'ACTIVE',
      provisioningSequence: 1,
      allowedModels: null,
      budgetUsd: null,
      expiresAt: null,
      ipWhitelist: null,
      rateLimitRpm: null,
      rateLimitTpm: null,
      concurrencyLimit: null,
      sseConcurrency: null,
      maxTokensPerCall: null,
      maxMessages: null,
      allowTools: true,
      allowVision: true,
      lastUsedAt: null,
      deletedAt: null,
      ...overrides,
    };
  }

  it('resolves a phone search through the authoritative phone index', async () => {
    const { prisma, phoneLookup, service } = buildService();
    prisma.user.findMany.mockResolvedValue([]);
    phoneLookup.findUser.mockResolvedValue(user({ id: 'phone-owner', phone: '13800138000' }));

    await expect(service.findFinanceUserIdsByContact('13800138000'))
      .resolves.toEqual({ ids: ['phone-owner'] });
    expect(phoneLookup.findUser).toHaveBeenCalledWith('13800138000');
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ deletedAt: null }),
      select: { id: true },
    }));
  });

  it('does not expose a deleted phone owner and deduplicates contact matches', async () => {
    const { prisma, phoneLookup, service } = buildService();
    prisma.user.findMany.mockResolvedValue([{ id: 'user-1' }]);
    phoneLookup.findUser.mockResolvedValue(user({ id: 'user-1', phone: '13800138000' }));
    await expect(service.findFinanceUserIdsByContact('13800138000'))
      .resolves.toEqual({ ids: ['user-1'] });

    prisma.user.findMany.mockResolvedValue([]);
    phoneLookup.findUser.mockResolvedValue(user({ id: 'deleted-owner', deletedAt: now }));
    await expect(service.findFinanceUserIdsByContact('13800138000'))
      .resolves.toEqual({ ids: [] });
  });

  it('returns identity summary fields for admin user lists', async () => {
    const { prisma, service } = buildService();
    prisma.user.findMany.mockResolvedValue([user()]);
    prisma.user.count.mockResolvedValue(1);

    const result = await service.listUsers(1, 20);

    // ⚠️ 嵌套的 verifications 必须排除已释放行（评审 P1）：转让后目标用户名下会同时有
    // 「迁入的活实名」与「自己被释放的旧实名」，两行通常都是 VERIFIED，后台会显示历史主体。
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({
        verifications: expect.objectContaining({ where: { releasedAt: null } }),
      }),
    }));

    expect(result).toEqual({
      items: [
        expect.objectContaining({
          id: 'user-1',
          email: 'alice@example.com',
          userType: 'ENTERPRISE',
          userTypes: ['ENTERPRISE'],
          identityCount: 1,
          identityProviders: ['auth0'],
          verifiedIdentityCount: 1,
          createdAt: now.toISOString(),
          lastLoginAt: now.toISOString(),
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
    });
  });

  it('returns every verified user type in stable enterprise-personal order', async () => {
    const { prisma, service } = buildService();
    prisma.user.findMany.mockResolvedValue([
      user({
        verifications: [
          { type: 'PERSONAL', status: 'VERIFIED', updatedAt: now },
          { type: 'ENTERPRISE', status: 'VERIFIED', updatedAt: new Date(now.getTime() - 1_000) },
        ],
      }),
    ]);
    prisma.user.count.mockResolvedValue(1);

    const result = await service.listUsers(1, 20);

    expect(result.items[0]).toEqual(expect.objectContaining({
      userType: 'PERSONAL',
      userTypes: ['ENTERPRISE', 'PERSONAL'],
    }));
  });

  it('excludes rejected user types and returns an empty list without verified records', async () => {
    const { prisma, service } = buildService();
    prisma.user.findMany.mockResolvedValue([
      user({
        id: 'enterprise-user',
        verifications: [
          { type: 'ENTERPRISE', status: 'VERIFIED', updatedAt: now },
          { type: 'PERSONAL', status: 'REJECTED', updatedAt: now },
        ],
      }),
      user({ id: 'unverified-user', verifications: [] }),
    ]);
    prisma.user.count.mockResolvedValue(2);

    const result = await service.listUsers(1, 20);

    expect(result.items).toEqual([
      expect.objectContaining({
        id: 'enterprise-user',
        userType: 'ENTERPRISE',
        userTypes: ['ENTERPRISE'],
      }),
      expect.objectContaining({
        id: 'unverified-user',
        userType: null,
        userTypes: [],
      }),
    ]);
  });

  it('returns dashboard user totals and fixed-window growth trends', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(now);
    try {
      const { prisma, service } = buildService();
      prisma.user.count.mockImplementation(({ where }: { where?: { createdAt?: { gte: Date; lt: Date } } } = {}) => {
        const range = where?.createdAt;
        if (!range) return Promise.resolve(42);
        const month = range.gte.getMonth() + 1;
        const day = range.gte.getDate();
        if (month === 6 && day === 13) return Promise.resolve(3);
        if (month === 6 && day === 12) return Promise.resolve(2);
        if (month === 1 && day === 1) return Promise.resolve(9);
        return Promise.resolve(0);
      });

      const result = await service.getUserStats();

      expect(result.totalUsers).toBe(42);
      expect(result.todayNewUsers).toBe(3);
      expect(result.trends.sevenDays).toContainEqual({ date: '06-12', value: 2 });
      expect(result.trends.sevenDays).toContainEqual({ date: '06-13', value: 3 });
      expect(result.trends.month.at(-1)).toEqual({ date: '06-13', value: 3 });
      expect(result.trends.year[0]).toEqual({ date: '01月', value: 9 });
      expect(result.generatedAt).toBe(now.toISOString());
    } finally {
      jest.useRealTimers();
    }
  });

  it('applies search, status, role, and local-provider filters', async () => {
    const { prisma, service } = buildService();
    prisma.user.findMany.mockResolvedValue([]);
    prisma.user.count.mockResolvedValue(0);

    await service.searchUsers({
      search: 'alice',
      status: 'inactive',
      role: 'USER',
      provider: 'local',
      page: 2,
      pageSize: 10,
    });

    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      skip: 10,
      take: 10,
      where: {
        AND: [
          { deletedAt: null },
          expect.objectContaining({ OR: expect.any(Array) }),
          { isActive: false },
          { role: 'USER' },
          { identities: { none: {} } },
        ],
      },
    }));
  });

  it('returns an overview shape accepted by the admin detail page', async () => {
    const { prisma, service } = buildService();
    prisma.user.findFirst.mockResolvedValue(user());

    const result = await service.getUserOverview('user-1');

    // 同上：单用户详情的嵌套 verifications 也必须只取活行。
    expect(prisma.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({
        verifications: expect.objectContaining({ where: { releasedAt: null } }),
      }),
    }));

    expect(result).toEqual(expect.objectContaining({
      id: 'user-1',
      email: 'alice@example.com',
      identities: [
        expect.objectContaining({
          provider: 'auth0',
          emailVerified: true,
        }),
      ],
      subscriptions: [],
      balanceCents: 0,
      totalCredits: 0,
    }));
  });

  it('updates API Key status through provisioning outbox and clears key cache', async () => {
    const { prisma, redis, apiKeyRepository, provisioningOutbox, service } = buildService();
    const existing = apiKey({ keyHash: 'hash-active' });
    const updated = apiKey({ keyHash: 'hash-active', isActive: false, provisioningStatus: 'SUSPENDED' });
    apiKeyRepository.findById.mockResolvedValue(existing);
    apiKeyRepository.updateIsActiveWithProvisioningOutbox.mockResolvedValue(updated);

    await expect(service.updateApiKeyStatus('key-1', false)).resolves.toBe(updated);

    expect(provisioningOutbox.buildMirrorPayload).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'key-1', isActive: false }),
    );
    expect(apiKeyRepository.updateIsActiveWithProvisioningOutbox).toHaveBeenCalledWith(
      'key-1',
      false,
      expect.objectContaining({ id: 'key-1', isActive: false }),
    );
    expect(redis.del).toHaveBeenCalledWith('apikey:hash-active');
    expect(prisma.apiKey.update).not.toHaveBeenCalled();
  });

  it('does not let an admin reactivate a key owned by an inactive workspace member', async () => {
    const { redis, apiKeyRepository, service } = buildService();
    apiKeyRepository.findById.mockResolvedValue(apiKey({ keyHash: 'hash-inactive-member' }));
    apiKeyRepository.updateIsActiveWithProvisioningOutbox.mockResolvedValue(null);

    await expect(service.updateApiKeyStatus('key-1', true)).rejects.toThrow(
      '工作区成员已被停用，不能启用 API Key',
    );

    expect(redis.del).not.toHaveBeenCalledWith('apikey:hash-inactive-member');
  });

  it('revokes API Key through provisioning outbox and clears key cache', async () => {
    const { prisma, redis, apiKeyRepository, service } = buildService();
    const existing = apiKey({ keyHash: 'hash-revoke' });
    apiKeyRepository.findById.mockResolvedValue(existing);
    apiKeyRepository.deleteByIdWithProvisioningOutbox.mockResolvedValue(
      apiKey({ keyHash: 'hash-revoke', isActive: false, deletedAt: now, provisioningStatus: 'REVOKED' }),
    );

    await expect(service.revokeApiKey('key-1')).resolves.toBeUndefined();

    expect(apiKeyRepository.deleteByIdWithProvisioningOutbox).toHaveBeenCalledWith(
      'key-1',
      { id: 'key-1' },
    );
    expect(redis.del).toHaveBeenCalledWith('apikey:hash-revoke');
    expect(prisma.apiKey.update).not.toHaveBeenCalled();
  });

  it('rejects repeat activation while API Key provisioning is pending', async () => {
    const { apiKeyRepository, service } = buildService();
    apiKeyRepository.findById.mockResolvedValue(apiKey({ provisioningStatus: 'PROVISIONING' }));

    await expect(service.updateApiKeyStatus('key-1', true))
      .rejects.toThrow('API Key 正在开通中，暂不能重复激活');

    expect(apiKeyRepository.updateIsActiveWithProvisioningOutbox).not.toHaveBeenCalled();
  });

  it('enqueues a billing user mirror when an admin updates identity fields', async () => {
    const { prisma, userMirrorOutbox, service } = buildService();
    prisma.user.findFirst.mockResolvedValue(user());
    prisma.user.update.mockResolvedValue(user({
      email: 'new@example.com',
      phone: '+15550000000',
      nickname: 'New Alice',
      updatedAt: new Date('2026-07-03T10:00:00.000Z'),
    }));

    await expect(service.updateUser('user-1', {
      email: 'new@example.com',
      phone: '+15550000000',
      nickname: 'New Alice',
    }, 'admin-1')).resolves.toEqual(expect.objectContaining({
      id: 'user-1',
      email: 'new@example.com',
      phone: '+15550000000',
    }));

    expect(userMirrorOutbox.enqueueWithTx).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        id: 'user-1',
        email: 'new@example.com',
        phone: '+15550000000',
        nickname: 'New Alice',
        updatedAt: new Date('2026-07-03T10:00:00.000Z'),
      }),
      'admin.user.updated',
    );
  });

  it('bans a user by suspending active API Keys through provisioning outbox', async () => {
    const { prisma, redis, provisioningOutbox, userMirrorOutbox, service } = buildService();
    const key1 = apiKey({ id: 'key-1', keyHash: 'hash-1', provisioningSequence: 1 });
    const key2 = apiKey({ id: 'key-2', keyHash: 'hash-2', provisioningSequence: 3 });
    prisma.user.findFirst.mockResolvedValue(user());
    prisma.user.update.mockResolvedValue(user({ isActive: false }));
    prisma.apiKey.findMany.mockResolvedValue([key1, key2]);
    prisma.apiKey.update.mockImplementation(({ where }: any) => {
      const key = where.id === 'key-1' ? key1 : key2;
      return Promise.resolve({
        ...key,
        isActive: false,
        provisioningStatus: 'SUSPENDED',
        provisioningSequence: Number(key.provisioningSequence) + 1,
      });
    });
    prisma.apiKeyProvisioningOutbox.create.mockResolvedValue({});

    await expect(service.banUser('user-1', 'risk', 'admin-1')).resolves.toEqual(
      expect.objectContaining({ id: 'user-1', isActive: false }),
    );

    expect(prisma.apiKey.updateMany).not.toHaveBeenCalled();
    expect(provisioningOutbox.buildMirrorPayload).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'key-1', isActive: false }),
    );
    expect(provisioningOutbox.buildMirrorPayload).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'key-2', isActive: false }),
    );
    expect(prisma.apiKeyProvisioningOutbox.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        apiKeyId: 'key-1',
        eventType: 'api_key.updated',
        sequence: 2,
        idempotencyKey: 'api_key.updated:key-1:2',
        payload: expect.objectContaining({ id: 'key-1', isActive: false, keyHash: 'hash-1' }),
      }),
    });
    expect(prisma.apiKeyProvisioningOutbox.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        apiKeyId: 'key-2',
        eventType: 'api_key.updated',
        sequence: 4,
        idempotencyKey: 'api_key.updated:key-2:4',
        payload: expect.objectContaining({ id: 'key-2', isActive: false, keyHash: 'hash-2' }),
      }),
    });
    expect(redis.del).toHaveBeenCalledWith('apikey:hash-1');
    expect(redis.del).toHaveBeenCalledWith('apikey:hash-2');
    expect(userMirrorOutbox.enqueueWithTx).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ id: 'user-1', isActive: false }),
      'admin.user.banned',
    );
  });

  it('redrives an exhausted API Key provisioning job', async () => {
    const { prisma, service } = buildService();
    prisma.apiKeyProvisioningOutbox.findUnique.mockResolvedValue({
      id: 'job-1',
      apiKeyId: 'key-1',
      sequence: 3,
      status: 'EXHAUSTED',
    });
    prisma.apiKey.findUnique.mockResolvedValue({ provisioningSequence: 3 });
    prisma.apiKeyProvisioningOutbox.update.mockResolvedValue({
      id: 'job-1',
      status: 'PENDING',
      attempts: 0,
    });

    await expect(service.redriveApiKeyProvisioningJob('job-1')).resolves.toEqual(
      expect.objectContaining({ id: 'job-1', status: 'PENDING' }),
    );

    expect(prisma.apiKeyProvisioningOutbox.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({
        status: 'PENDING',
        attempts: 0,
        nextRunAt: expect.any(Date),
        lockedAt: null,
        claimedBy: null,
        lastError: null,
        processedAt: null,
      }),
    });
  });

  it('rejects redrive of an API Key provisioning job superseded by a newer sequence', async () => {
    const { prisma, service } = buildService();
    prisma.apiKeyProvisioningOutbox.findUnique.mockResolvedValue({
      id: 'job-1',
      apiKeyId: 'key-1',
      sequence: 2,
      status: 'EXHAUSTED',
    });
    prisma.apiKey.findUnique.mockResolvedValue({ provisioningSequence: 3 });

    await expect(service.redriveApiKeyProvisioningJob('job-1')).rejects.toThrow(
      '该任务已被更高版本替代，不能重试',
    );

    expect(prisma.apiKeyProvisioningOutbox.update).not.toHaveBeenCalled();
  });

  it('redrives an exhausted onboarding provisioning job', async () => {
    const { prisma, service } = buildService();
    prisma.onboardingProvisioningOutbox.findUnique.mockResolvedValue({
      id: 'job-1',
      status: 'EXHAUSTED',
    });
    prisma.onboardingProvisioningOutbox.update.mockResolvedValue({
      id: 'job-1',
      status: 'PENDING',
      attempts: 0,
    });

    await expect(service.redriveOnboardingProvisioningJob('job-1')).resolves.toEqual(
      expect.objectContaining({ id: 'job-1', status: 'PENDING' }),
    );

    expect(prisma.onboardingProvisioningOutbox.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({
        status: 'PENDING',
        attempts: 0,
        nextRunAt: expect.any(Date),
        lockedAt: null,
        claimedBy: null,
        lastError: null,
        processedAt: null,
      }),
    });
  });
});

describe('UserAdminInternalService.getContactsByIds', () => {
  function make() {
    const prisma = { user: { findMany: jest.fn().mockResolvedValue([]) } };
    const service = new UserAdminInternalService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, prisma };
  }

  it('de-duplicates, trims and drops blank ids', async () => {
    const { service, prisma } = make();
    await service.getContactsByIds([' a ', 'a', '', 'b']);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['a', 'b'] } },
      select: { id: true, email: true, phone: true, nickname: true },
    });
  });

  it('never selects phoneLookupKey or realname fields', async () => {
    const { service, prisma } = make();
    await service.getContactsByIds(['u1']);
    const select = prisma.user.findMany.mock.calls[0][0].select;
    // 盲索引与实名信息不得随展示用接口外发。
    expect(Object.keys(select).sort()).toEqual(['email', 'id', 'nickname', 'phone']);
  });

  it('caps the batch at 200 so a caller cannot turn this into a table scan', async () => {
    const { service, prisma } = make();
    await service.getContactsByIds(Array.from({ length: 250 }, (_, i) => `u${i}`));
    expect(prisma.user.findMany.mock.calls[0][0].where.id.in).toHaveLength(200);
  });

  it('short-circuits without hitting the database when nothing is asked for', async () => {
    const { service, prisma } = make();
    await expect(service.getContactsByIds(['', '  '])).resolves.toEqual({ items: [] });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});

describe('UserAdminInternalService.resolveSubscriptionIdentityTargets', () => {
  function make() {
    const prisma = {
      tenant: { findMany: jest.fn().mockResolvedValue([]) },
      enterpriseAccountProvisioning: { findMany: jest.fn().mockResolvedValue([]) },
      userVerification: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const phoneLookup = {
      maskStoredPhone: jest.fn((phone: string | null) =>
        phone ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : null),
    };
    const service = new UserAdminInternalService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      phoneLookup as never,
    );
    return { service, prisma, phoneLookup };
  }

  it('resolves a legacy team subscription through the unique active enterprise binding', async () => {
    const { service, prisma } = make();
    prisma.userVerification.findMany.mockResolvedValue([{
      id: 'verification-sony',
      userId: 'user-current',
      enterpriseName: '索尼（中国）有限公司',
    }]);
    prisma.enterpriseAccountProvisioning.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        userId: 'user-current',
        tenantId: 'tenant-current',
        billingAccountId: 'billing-current',
        verificationId: 'verification-sony',
      }]);
    prisma.user.findMany.mockResolvedValue([{
      id: 'user-current',
      phone: '15828581090',
      isActive: true,
      deletedAt: null,
    }]);

    await expect(service.resolveSubscriptionIdentityTargets([{
      key: 'subscription-sony',
      creatorUserId: 'user-missing',
      tenantId: 'tenant-legacy',
      tenantType: 'team',
      accountName: '索尼（中国）有限公司',
      billingAccountId: 'ba_personal_user-missing',
    }])).resolves.toEqual({
      items: [
        {
          key: 'subscription-sony',
          targetUserId: 'user-current',
          status: 'ACTIVE',
          source: 'ENTERPRISE_BOUND_PHONE',
          phoneMasked: '158****1090',
        },
      ],
    });
    expect(prisma.userVerification.findMany).toHaveBeenCalledWith({
      where: {
        type: 'ENTERPRISE',
        status: 'VERIFIED',
        releasedAt: null,
        enterpriseName: { in: ['索尼（中国）有限公司'] },
      },
      select: { id: true, userId: true, enterpriseName: true },
    });
  });

  it('uses the creator identity for a personal subscription', async () => {
    const { service, prisma } = make();
    prisma.user.findMany.mockResolvedValue([{
      id: 'user-personal',
      phone: null,
      isActive: true,
      deletedAt: null,
    }]);

    await expect(service.resolveSubscriptionIdentityTargets([{
      key: 'subscription-personal',
      creatorUserId: 'user-personal',
      tenantType: 'personal',
      accountName: '个人工作区',
    }])).resolves.toEqual({
      items: [{
        key: 'subscription-personal',
        targetUserId: 'user-personal',
        status: 'ACTIVE',
        source: 'CREATOR',
        phoneMasked: null,
      }],
    });
    expect(prisma.userVerification.findMany).not.toHaveBeenCalled();
  });

  it('refuses to guess when an enterprise name has multiple active owners', async () => {
    const { service, prisma } = make();
    prisma.userVerification.findMany.mockResolvedValue([
      { id: 'v1', userId: 'u1', enterpriseName: '重复企业' },
      { id: 'v2', userId: 'u2', enterpriseName: '重复企业' },
    ]);
    prisma.enterpriseAccountProvisioning.findMany.mockResolvedValueOnce([
      { userId: 'u1', tenantId: null, billingAccountId: null, verificationId: 'v1' },
      { userId: 'u2', tenantId: null, billingAccountId: null, verificationId: 'v2' },
    ]);

    await expect(service.resolveSubscriptionIdentityTargets([{
      key: 'subscription-ambiguous',
      creatorUserId: 'legacy-user',
      tenantType: 'enterprise',
      accountName: '重复企业',
    }])).resolves.toEqual({
      items: [{
        key: 'subscription-ambiguous',
        targetUserId: null,
        status: 'AMBIGUOUS',
        source: 'ENTERPRISE_BOUND_PHONE',
        phoneMasked: null,
      }],
    });
  });

  it('caps the batch at 100 subscription rows', async () => {
    const { service, prisma } = make();
    await service.resolveSubscriptionIdentityTargets(Array.from({ length: 150 }, (_, index) => ({
      key: `s${index}`,
      creatorUserId: `u${index}`,
      tenantType: 'personal',
    })));
    expect(prisma.user.findMany.mock.calls[0][0].where.id.in).toHaveLength(100);
  });
});
