import { TenantRepository } from './tenant.repository';

function makePhoneLookup(overrides: Record<string, unknown> = {}) {
  return {
    findUser: jest.fn().mockResolvedValue(null),
    findUserByKey: jest.fn().mockResolvedValue(null),
    keyFor: jest.fn((phone?: string | null) => phone ? `lookup:${phone.replace(/\D/g, '').slice(-11)}` : null),
    keyForStoredPhone: jest.fn((phone?: string | null) => phone ? `lookup:${phone.replace(/\D/g, '').slice(-11)}` : null),
    inviteData: jest.fn((phone: string) => ({
      phoneLookupKey: `lookup:${phone}`,
      phoneMasked: `${phone.slice(0, 3)}****${phone.slice(-4)}`,
    })),
    ...overrides,
  };
}

describe('TenantRepository canonical phone lookup', () => {
  it('delegates formatted legacy phones to the verified lookup boundary', async () => {
    const legacyUser = { id: 'legacy-user', phone: '+86 138-0013-8000' };
    const prisma: any = {
      user: {},
    };
    const phoneLookup = makePhoneLookup({
      findUser: jest.fn().mockResolvedValue(legacyUser),
    });
    const repository = new TenantRepository(prisma, phoneLookup as any);

    await expect(repository.findUserByPhone('13800138000')).resolves.toBe(legacyUser);

    expect(phoneLookup.findUser).toHaveBeenCalledWith('13800138000');
  });
});

function makeRepository() {
  const prisma: any = {
    apiKey: {
      groupBy: jest.fn(),
      count: jest.fn(),
    },
    $transaction: jest.fn(async (queries: Array<Promise<unknown>>) => Promise.all(queries)),
  };
  return {
    prisma,
    repository: new TenantRepository(prisma, makePhoneLookup() as any),
  };
}

describe('TenantRepository workspace key counts', () => {
  it('counts only API Platform keys in workspace reports', async () => {
    const { prisma, repository } = makeRepository();
    prisma.apiKey.groupBy
      .mockResolvedValueOnce([{ tenantId: 'tenant-1', _count: { id: 1 } }])
      .mockResolvedValueOnce([{ tenantId: 'tenant-1', _count: { id: 1 } }]);

    await expect(repository.listWorkspaceReports(['tenant-1', 'tenant-2'])).resolves.toEqual([
      { tenantId: 'tenant-1', keyCount: 1, activeKeyCount: 1 },
      { tenantId: 'tenant-2', keyCount: 0, activeKeyCount: 0 },
    ]);

    expect(prisma.apiKey.groupBy).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: {
        tenantId: { in: ['tenant-1', 'tenant-2'] },
        codingPlanEntitlementId: null,
        deletedAt: null,
      },
    }));
    expect(prisma.apiKey.groupBy).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: {
        tenantId: { in: ['tenant-1', 'tenant-2'] },
        codingPlanEntitlementId: null,
        deletedAt: null,
        isActive: true,
      },
    }));
  });

  it('ignores TokenPlan keys when checking workspace deletion blockers', async () => {
    const { prisma, repository } = makeRepository();
    prisma.apiKey.count.mockResolvedValue(0);

    await expect(repository.getTenantDeletionBlockers('tenant-1')).resolves.toEqual({
      apiKeyCount: 0,
    });

    expect(prisma.apiKey.count).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        codingPlanEntitlementId: null,
        deletedAt: null,
      },
    });
  });
});

describe('TenantRepository.transferEnterpriseOwner', () => {
  it('atomically moves enterprise ownership, operational verification state, and an outbox event', async () => {
    const now = new Date('2026-08-06T08:00:00.000Z');
    const targetUser = {
      id: 'member-2',
      email: 'member@example.com',
      phone: '13900139000',
      nickname: 'New owner',
      isActive: true,
      deletedAt: null,
      updatedAt: now,
    };
    const targetMember = {
      id: 'member-row-2',
      tenantId: 'tenant-1',
      userId: targetUser.id,
      role: 'member',
      status: 'active',
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
      user: targetUser,
    };
    const promotedMember = { ...targetMember, role: 'owner' };
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'tenant-1',
          type: 'enterprise',
          status: 'active',
          deletedAt: null,
          ownerUserId: 'owner-1',
        }),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve([
          { id: 'tenant-1', billingAccountId: 'billing-enterprise-1', type: 'enterprise', status: 'active', deletedAt: null },
        ].filter(tenant => tenant.billingAccountId === where.billingAccountId
          && tenant.type === where.type && tenant.status === where.status
          && tenant.deletedAt === where.deletedAt && tenant.id !== where.id.not))),
        update: jest.fn().mockResolvedValue({}),
      },
      tenantMember: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({ userId: targetUser.id })
          .mockResolvedValueOnce(targetMember),
        findUnique: jest.fn().mockResolvedValue({
          id: 'owner-row-1',
          tenantId: 'tenant-1',
          userId: 'owner-1',
          role: 'owner',
          status: 'active',
        }),
        update: jest.fn().mockImplementation(({ where }: any) =>
          Promise.resolve(where.id === targetMember.id ? promotedMember : {})),
      },
      enterpriseAccountProvisioning: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({
            id: 'provisioning-1',
            userId: 'owner-1',
            verificationId: 'verification-enterprise-1',
            tenantId: 'tenant-1',
            billingAccountId: 'billing-enterprise-1',
            status: 'ACTIVE',
            createdAt: now,
          })
          .mockResolvedValueOnce(null),
        // 目标侧改为按状态判存活，故用 findMany（源侧仍是 findFirst by tenantId）。
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      },
      userVerification: {
        findUnique: jest.fn()
          .mockResolvedValueOnce({
            id: 'verification-enterprise-1',
            userId: 'owner-1',
            type: 'ENTERPRISE',
            status: 'VERIFIED',
          })
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'verification-personal-1', status: 'VERIFIED' }),
        update: jest.fn().mockResolvedValue({}),
      },
      enterpriseOnboardingApplication: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      enterpriseVerificationFile: {
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      userIdentityState: {
        findUnique: jest.fn().mockResolvedValue({
          currentType: 'PERSONAL',
          currentVerificationId: 'verification-personal-target',
        }),
        upsert: jest.fn().mockResolvedValue({}),
      },
      userVerificationEvent: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      workspaceMirrorOutbox: {
        create: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);
    const outbox = {
      tenantId: 'tenant-1',
      userId: targetUser.id,
      eventType: 'workspace.owner.transferred' as const,
      idempotencyKey: 'workspace.owner.transferred:test',
      payload: {},
      maxAttempts: 24,
    };
    const buildOutbox = jest.fn().mockReturnValue(outbox);

    await expect(repository.transferEnterpriseOwner({
      tenantId: 'tenant-1',
      previousOwnerUserId: 'owner-1',
      targetMemberId: targetMember.id,
      buildOutbox,
    })).resolves.toEqual({ ok: true, member: promotedMember });

    expect(tx.tenant.update).toHaveBeenCalledWith({
      where: { id: 'tenant-1' },
      data: { ownerUserId: targetUser.id },
    });
    expect(tx.tenant.findMany).toHaveBeenCalledWith({
      where: { billingAccountId: 'billing-enterprise-1', type: 'enterprise', status: 'active', deletedAt: null, id: { not: 'tenant-1' } },
      select: { id: true }, orderBy: { id: 'asc' },
    });
    expect(tx.tenantMember.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'owner-row-1' },
      data: { role: 'member', status: 'active' },
    });
    expect(tx.tenantMember.update).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: { id: targetMember.id },
      data: { role: 'owner', status: 'active' },
    }));
    expect(tx.userVerification.update).toHaveBeenCalledWith({
      where: { id: 'verification-enterprise-1' },
      data: { userId: targetUser.id },
    });
    expect(tx.enterpriseAccountProvisioning.update).toHaveBeenCalledWith({
      where: { id: 'provisioning-1' },
      data: { userId: targetUser.id },
    });
    expect(tx.enterpriseOnboardingApplication.updateMany).toHaveBeenCalledWith({
      where: { verificationId: 'verification-enterprise-1' },
      data: { userId: targetUser.id },
    });
    expect(tx.enterpriseVerificationFile.updateMany).toHaveBeenCalledWith({
      where: { verificationId: 'verification-enterprise-1' },
      data: { userId: targetUser.id },
    });
    expect(tx.userIdentityState.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: targetUser.id },
      update: expect.objectContaining({
        currentType: 'ENTERPRISE',
        currentVerificationId: 'verification-enterprise-1',
      }),
    }));
    expect(tx.userIdentityState.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 'owner-1' },
      update: expect.objectContaining({
        currentType: 'PERSONAL',
        currentVerificationId: 'verification-personal-1',
      }),
    }));
    expect(buildOutbox).toHaveBeenCalledWith(expect.objectContaining({
      billingAccountId: 'billing-enterprise-1',
      previousOwnerUserId: 'owner-1',
      newOwner: expect.objectContaining({ id: targetUser.id }),
    }));
    expect(tx.workspaceMirrorOutbox.create).toHaveBeenCalledWith({ data: outbox });
  });
});

describe('TenantRepository.activateInvitedMember', () => {
  it('claims a pending invite, activates membership, switches workspace, and enqueues Billing atomically', async () => {
    const member = {
      id: 'member-1',
      tenantId: 'tenant-1',
      userId: 'user-1',
      role: 'member',
      status: 'active',
    };
    const outbox = {
      tenantId: 'tenant-1',
      userId: 'user-1',
      eventType: 'workspace_member.mirrored' as const,
      idempotencyKey: 'workspace_member.mirrored:test',
      payload: {},
      maxAttempts: 24,
    };
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'owner-1',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantInvite: {
        findFirst: jest.fn().mockResolvedValue({
          email: null,
          phoneLookupKey: 'lookup:13800138000',
          role: 'member',
          displayName: '受邀成员',
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn(),
      },
      tenantMember: {
        upsert: jest.fn().mockResolvedValue(member),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          email: 'member@example.com',
          phone: '+8613800138000',
          isActive: true,
          deletedAt: null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      workspaceMirrorOutbox: {
        create: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.activateInvitedMember({
      tenantId: 'tenant-1',
      userId: 'user-1',
      expectedOwnerUserId: 'owner-1',
      setCurrentTenant: true,
      pendingInviteId: 'invite-1',
      workspaceMirrorOutbox: outbox,
    })).resolves.toBe(member);

    expect(tx.tenantInvite.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'invite-1',
        tenantId: 'tenant-1',
        status: 'pending',
        OR: expect.any(Array),
      },
      data: { status: 'accepted', acceptedAt: expect.any(Date) },
    });
    expect(tx.tenantInvite.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        status: 'pending',
        OR: [
          { email: { equals: 'member@example.com', mode: 'insensitive' } },
          { phoneLookupKey: 'lookup:13800138000' },
        ],
      },
      data: { status: 'revoked' },
    });
    expect(tx.tenantMember.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        tenantId_userId: { tenantId: 'tenant-1', userId: 'user-1' },
      },
      create: expect.objectContaining({ role: 'member', status: 'active' }),
      update: { role: 'member', status: 'active', displayName: '受邀成员' },
    }));
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { currentTenantId: 'tenant-1' },
    });
    expect(tx.tenantInvite.create).not.toHaveBeenCalled();
    expect(tx.workspaceMirrorOutbox.create).toHaveBeenCalledWith({ data: outbox });
  });

  it('does not process a pending invite that another login already claimed', async () => {
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'owner-1',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantInvite: {
        findFirst: jest.fn().mockResolvedValue({
          email: null,
          phone: '13800138000',
          role: 'member',
          displayName: null,
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn(),
      },
      tenantMember: { upsert: jest.fn() },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          email: null,
          phone: '13800138000',
          isActive: true,
          deletedAt: null,
        }),
        update: jest.fn(),
      },
      workspaceMirrorOutbox: { create: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.activateInvitedMember({
      tenantId: 'tenant-1',
      userId: 'user-1',
      expectedOwnerUserId: 'owner-1',
      setCurrentTenant: true,
      pendingInviteId: 'invite-1',
    })).resolves.toBeNull();

    expect(tx.tenantMember.upsert).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.workspaceMirrorOutbox.create).not.toHaveBeenCalled();
  });

  it('keeps the invite pending when the tenant owner changed before activation', async () => {
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'new-owner',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantInvite: { findFirst: jest.fn(), updateMany: jest.fn() },
      tenantMember: { upsert: jest.fn() },
      user: { update: jest.fn() },
      workspaceMirrorOutbox: { create: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.activateInvitedMember({
      tenantId: 'tenant-1',
      userId: 'user-1',
      expectedOwnerUserId: 'owner-1',
      setCurrentTenant: true,
      pendingInviteId: 'invite-1',
    })).resolves.toBeNull();

    expect(tx.tenantInvite.findFirst).not.toHaveBeenCalled();
    expect(tx.tenantInvite.updateMany).not.toHaveBeenCalled();
    expect(tx.workspaceMirrorOutbox.create).not.toHaveBeenCalled();
  });

});

describe('TenantRepository pending invitation owner guards', () => {
  it('does not let a former owner create a pending invitation', async () => {
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'new-owner',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantInvite: { create: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.createPendingInvite({
      tenantId: 'tenant-1',
      phone: '13800138000',
      role: 'member',
      invitedByUserId: 'former-owner',
    })).resolves.toBeNull();

    expect(tx.tenantInvite.create).not.toHaveBeenCalled();
  });

  it('does not let a former owner refresh a pending invitation', async () => {
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'new-owner',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantInvite: {
        findUnique: jest.fn().mockResolvedValue({ tenantId: 'tenant-1' }),
        update: jest.fn(),
      },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.updatePendingInvite('invite-1', {
      role: 'member',
      invitedByUserId: 'former-owner',
      displayName: '不应生效',
    })).resolves.toBeNull();

    expect(tx.tenantInvite.update).not.toHaveBeenCalled();
  });

  it('does not let a former owner revoke a pending invitation', async () => {
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'new-owner',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantInvite: { updateMany: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.revokePendingInviteAsCurrentOwner(
      'invite-1',
      'tenant-1',
      'former-owner',
    )).resolves.toBe(false);

    expect(tx.tenantInvite.updateMany).not.toHaveBeenCalled();
  });
});

describe('TenantRepository owner mutation guards', () => {
  it('does not let a former owner disable the newly promoted owner', async () => {
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'new-owner',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantMember: {
        findFirst: jest.fn().mockResolvedValue({
          userId: 'new-owner',
          role: 'owner',
        }),
        update: jest.fn(),
      },
      workspaceMirrorOutbox: { create: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.updateMemberAsCurrentOwner(
      'new-owner-member-row',
      'tenant-1',
      'former-owner',
      { status: 'inactive' },
    )).resolves.toBeNull();

    expect(tx.tenantMember.update).not.toHaveBeenCalled();
    expect(tx.workspaceMirrorOutbox.create).not.toHaveBeenCalled();
  });

  it('does not let a former owner remove the newly promoted owner or revoke their keys', async () => {
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'new-owner',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantMember: {
        findFirst: jest.fn().mockResolvedValue({
          userId: 'new-owner',
          role: 'owner',
        }),
        delete: jest.fn(),
      },
      apiKey: {
        findMany: jest.fn(),
        update: jest.fn(),
      },
      apiKeyProvisioningOutbox: { create: jest.fn() },
      workspaceMirrorOutbox: { create: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.removeMemberAndSoftDeleteApiKeys(
      'new-owner-member-row',
      'tenant-1',
      'new-owner',
      'former-owner',
    )).resolves.toBeNull();

    expect(tx.apiKey.findMany).not.toHaveBeenCalled();
    expect(tx.tenantMember.delete).not.toHaveBeenCalled();
  });

  it('revokes matching contact invites when the owner disables a member', async () => {
    const member = { id: 'member-row-1', userId: 'user-1', status: 'inactive' };
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'owner-1',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantMember: {
        findFirst: jest.fn().mockResolvedValue({
          userId: 'user-1',
          role: 'member',
          status: 'active',
          user: { email: 'member@example.com', phone: '13800138000' },
        }),
        update: jest.fn().mockResolvedValue(member),
      },
      tenantInvite: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
      apiKey: { findMany: jest.fn().mockResolvedValue([]) },
      workspaceMirrorOutbox: { create: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.updateMemberAsCurrentOwner(
      'member-row-1',
      'tenant-1',
      'owner-1',
      { status: 'inactive' },
    )).resolves.toEqual({ member, suspendedKeys: [] });

    expect(tx.tenantInvite.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        status: 'pending',
        OR: [
          { email: { equals: 'member@example.com', mode: 'insensitive' } },
          { phoneLookupKey: 'lookup:13800138000' },
        ],
      },
      data: { status: 'revoked' },
    });
  });

  it('atomically supersedes active, provisioning, and failed keys when a member becomes inactive', async () => {
    const member = { id: 'member-row-1', userId: 'user-1', status: 'inactive' };
    const key = (overrides: Record<string, unknown>) => ({
      id: 'key-active',
      userId: 'user-1',
      tenantId: 'tenant-1',
      productId: null,
      codingPlanEntitlementId: null,
      name: 'Member key',
      prefix: 'rk-12345678',
      keyHash: 'hash-active',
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
      provisioningSequence: 3,
      billingProvisionedSequence: 3,
      billingMirroredAt: null,
      activatedAt: null,
      lastUsedAt: null,
      createdAt: new Date('2026-08-18T00:00:00.000Z'),
      deletedAt: null,
      ...overrides,
    });
    const keys = [
      key({}),
      key({
        id: 'key-provisioning',
        keyHash: 'hash-provisioning',
        isActive: false,
        provisioningStatus: 'PROVISIONING',
        provisioningSequence: 1,
      }),
      key({
        id: 'key-failed',
        keyHash: 'hash-failed',
        isActive: false,
        provisioningStatus: 'FAILED',
        provisioningSequence: 5,
      }),
    ];
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'owner-1',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantMember: {
        findFirst: jest.fn().mockResolvedValue({
          userId: 'user-1',
          role: 'member',
          status: 'active',
          user: { email: null, phone: null },
        }),
        update: jest.fn().mockResolvedValue(member),
      },
      tenantInvite: { updateMany: jest.fn() },
      apiKey: {
        findMany: jest.fn().mockResolvedValue(keys),
        update: jest.fn().mockImplementation(({ where }: any) => {
          const current = keys.find((candidate) => candidate.id === where.id)!;
          return Promise.resolve({
            id: current.id,
            keyHash: current.keyHash,
            provisioningSequence: current.provisioningSequence + 1,
          });
        }),
      },
      apiKeyProvisioningOutbox: { create: jest.fn().mockResolvedValue({}) },
      workspaceMirrorOutbox: { create: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.updateMemberAsCurrentOwner(
      'member-row-1',
      'tenant-1',
      'owner-1',
      { status: 'inactive' },
    )).resolves.toEqual({
      member,
      suspendedKeys: [
        { id: 'key-active', keyHash: 'hash-active' },
        { id: 'key-provisioning', keyHash: 'hash-provisioning' },
        { id: 'key-failed', keyHash: 'hash-failed' },
      ],
    });

    expect(tx.apiKey.findMany).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        userId: 'user-1',
        deletedAt: null,
        provisioningStatus: { notIn: ['SUSPENDED', 'REVOKED'] },
      },
    });
    expect(tx.$executeRaw.mock.invocationCallOrder[0])
      .toBeLessThan(tx.$queryRaw.mock.invocationCallOrder[0]);
    expect(tx.apiKey.update).toHaveBeenCalledTimes(3);
    expect(tx.apiKeyProvisioningOutbox.create).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        apiKeyId: 'key-active',
        eventType: 'api_key.updated',
        sequence: 4,
        idempotencyKey: 'api_key.updated:key-active:4',
        payload: expect.objectContaining({ id: 'key-active', isActive: false }),
      }),
    });
    expect(tx.apiKeyProvisioningOutbox.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        apiKeyId: 'key-provisioning',
        eventType: 'api_key.updated',
        sequence: 2,
        idempotencyKey: 'api_key.updated:key-provisioning:2',
        payload: expect.objectContaining({ id: 'key-provisioning', isActive: false }),
      }),
    });
    expect(tx.apiKeyProvisioningOutbox.create).toHaveBeenNthCalledWith(3, {
      data: expect.objectContaining({
        apiKeyId: 'key-failed',
        eventType: 'api_key.updated',
        sequence: 6,
        idempotencyKey: 'api_key.updated:key-failed:6',
        payload: expect.objectContaining({ id: 'key-failed', isActive: false }),
      }),
    });
  });

  it('does not resuspend keys when inactive is submitted repeatedly or the member is re-enabled', async () => {
    const member = { id: 'member-row-1', userId: 'user-1', status: 'inactive' };
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'owner-1',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantMember: {
        findFirst: jest.fn().mockResolvedValue({
          userId: 'user-1',
          role: 'member',
          status: 'inactive',
          user: { email: null, phone: null },
        }),
        update: jest.fn().mockResolvedValue(member),
      },
      apiKey: { findMany: jest.fn(), update: jest.fn() },
      apiKeyProvisioningOutbox: { create: jest.fn() },
      workspaceMirrorOutbox: { create: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.updateMemberAsCurrentOwner(
      'member-row-1',
      'tenant-1',
      'owner-1',
      { status: 'inactive' },
    )).resolves.toEqual({ member, suspendedKeys: [] });
    await expect(repository.updateMemberAsCurrentOwner(
      'member-row-1',
      'tenant-1',
      'owner-1',
      { status: 'active' },
    )).resolves.toEqual({ member, suspendedKeys: [] });

    expect(tx.apiKey.findMany).not.toHaveBeenCalled();
    expect(tx.apiKey.update).not.toHaveBeenCalled();
    expect(tx.apiKeyProvisioningOutbox.create).not.toHaveBeenCalled();
  });

  it('revokes matching contact invites before removing a member', async () => {
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: 'owner-1',
          status: 'active',
          deletedAt: null,
        }),
      },
      tenantMember: {
        findFirst: jest.fn().mockResolvedValue({
          userId: 'user-1',
          role: 'member',
          user: { email: 'member@example.com', phone: '13800138000' },
        }),
        delete: jest.fn().mockResolvedValue({}),
      },
      tenantInvite: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
      apiKey: { findMany: jest.fn().mockResolvedValue([]) },
      apiKeyProvisioningOutbox: { create: jest.fn() },
      workspaceMirrorOutbox: { create: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);

    await expect(repository.removeMemberAndSoftDeleteApiKeys(
      'member-row-1',
      'tenant-1',
      'user-1',
      'owner-1',
    )).resolves.toEqual([]);

    expect(tx.tenantInvite.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        status: 'pending',
        OR: [
          { email: { equals: 'member@example.com', mode: 'insensitive' } },
          { phoneLookupKey: 'lookup:13800138000' },
        ],
      },
      data: { status: 'revoked' },
    });
    expect(tx.tenantMember.delete).toHaveBeenCalledWith({ where: { id: 'member-row-1' } });
  });
});

/**
 * 企业认证**被驳回**后仍被判为「已有企业认证主体」，导致企业转让被永久拦住。
 *
 * 43 环境实测的真实状态（用户尾号 3149，企业「北京一手店食品有限公司」owner 尾号 7108）：
 *   enterprise_onboarding_applications.review_status = REJECTED
 *   user_verifications(type=ENTERPRISE).status       = **VERIFIED**
 *   enterprise_account_provisionings                  = 无
 *   user_identity_states                              = 无
 *
 * 旧守卫只判「行是否存在」，verification 行与 application 行都还在 ⇒ 两个条件同时命中。
 * ⚠️ 关键：不能靠 verification.status 判死活 —— rejectApplicationCore 只改
 * application.reviewStatus，从不碰它；43 上 11 条 ENTERPRISE verification 全是 VERIFIED。
 */
describe('TenantRepository.transferEnterpriseOwner 目标成员企业主体存活判定', () => {
  const now = new Date('2026-08-28T02:21:17.528Z');

  function makeTx(target: {
    verification?: Record<string, unknown> | null;
    provisionings?: Array<{ status: string }>;
    applications?: Array<{ id?: string; verificationId?: string; reviewStatus: string; rejectCategory?: string | null }>;
    identityState?: Record<string, unknown> | null;
    ownsAnotherEnterprise?: boolean;
  }) {
    const targetUser = {
      id: 'user-a',
      email: null,
      phone: '13870063149',
      nickname: null,
      isActive: true,
      deletedAt: null,
      updatedAt: now,
    };
    const targetMember = {
      id: 'member-row-a',
      tenantId: 'tenant-ent',
      userId: targetUser.id,
      role: 'member',
      status: 'active',
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
      user: targetUser,
    };
    const promoted = { ...targetMember, role: 'owner' };
    // 库里已被占用的 (user_id, ENTERPRISE) 唯一键。user-b 恒占（源企业实名）；
    // 目标若已有企业实名行，则 user-a 也占 —— 让位必须把它释放掉。
    const occupiedEnterpriseKeys = new Set<string>(['user-b:ENTERPRISE:live']);
    if (target.verification) occupiedEnterpriseKeys.add('user-a:ENTERPRISE:live');
    return {
      promoted,
      targetMember,
      occupied: occupiedEnterpriseKeys,
      tx: {
        $queryRaw: jest.fn().mockResolvedValue([]),
        // 快照按列 COALESCE 用的是原生 SQL（updateMany 表达不了按列条件写入）。
        $executeRaw: jest.fn().mockResolvedValue(1),
        tenant: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'tenant-ent',
            type: 'enterprise',
            status: 'active',
            deletedAt: null,
            ownerUserId: 'user-b',
          }),
          // 其他账户开通主区是否由目标拥有；同账户部门区 findMany 为空
          findFirst: jest.fn().mockResolvedValue(
            target.ownsAnotherEnterprise ? { id: 'tenant-other' } : null,
          ),
          findMany: jest.fn().mockResolvedValue([]),
          update: jest.fn().mockResolvedValue({}),
        },
        tenantMember: {
          findFirst: jest.fn()
            .mockResolvedValueOnce({ userId: targetUser.id })
            .mockResolvedValueOnce(targetMember),
          findUnique: jest.fn().mockResolvedValue({
            id: 'member-row-b',
            tenantId: 'tenant-ent',
            userId: 'user-b',
            role: 'owner',
            status: 'active',
          }),
          update: jest.fn().mockImplementation(({ where }: any) =>
            Promise.resolve(where.id === targetMember.id ? promoted : {})),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          upsert: jest.fn().mockResolvedValue({}),
        },
        enterpriseAccountProvisioning: {
          // 源侧：按 tenantId 查当前企业的开通记录
          findFirst: jest.fn().mockResolvedValue({
            id: 'provisioning-b',
            userId: 'user-b',
            verificationId: 'verif-ent-b',
            tenantId: 'tenant-ent',
            billingAccountId: 'billing-ent',
            status: 'ACTIVE',
            createdAt: now,
          }),
          // ① 目标侧按 userId 取全部 provisioning；② 其他账户 ACTIVE 主区列表
          findMany: jest.fn()
            .mockResolvedValueOnce(target.provisionings ?? [])
            .mockResolvedValueOnce(
              target.ownsAnotherEnterprise ? [{ tenantId: 'tenant-other' }] : [],
            ),
          update: jest.fn().mockResolvedValue({}),
        },
        userVerification: {
          findUnique: jest.fn()
            // ① 源 owner 的企业实名
            .mockResolvedValueOnce({
              id: 'verif-ent-b',
              userId: 'user-b',
              type: 'ENTERPRISE',
              status: 'VERIFIED',
            })
            // ② 目标的企业实名
            .mockResolvedValueOnce(target.verification ?? null)
            // ③ 源 owner 的个人实名
            .mockResolvedValueOnce({ id: 'verif-personal-b', status: 'VERIFIED' }),
          // ⚠️ 模拟 user_verifications 的 @@unique([userId, type])：
          // 不模拟这条约束，就测不出「让位」是否真的做了 —— 旧实现在这里会撞 P2002。
          // ⚠️ 模拟 UNIQUE(user_id, type, release_slot)：不模拟就测不出「腾槽位」是否真做了。
          update: jest.fn().mockImplementation(async ({ where, data }: any) => {
            // 软释放：把已死行的槽位改成自身 id ⇒ 腾出 'live' 槽位。
            if (where.id === 'verif-ent-a' && data?.releaseSlot) {
              occupiedEnterpriseKeys.delete('user-a:ENTERPRISE:live');
            }
            // 搬入：源实名改挂到目标名下，仍要占 'live' 槽位。
            if (where.id === 'verif-ent-b' && data?.userId) {
              const key = `${data.userId}:ENTERPRISE:live`;
              if (occupiedEnterpriseKeys.has(key)) {
                const err: any = new Error(
                  'Unique constraint failed on the fields:'
                  + ' (`user_id`,`type`,`release_slot`)',
                );
                err.code = 'P2002';
                throw err;
              }
              occupiedEnterpriseKeys.add(key);
            }
            return {};
          }),
          delete: jest.fn().mockResolvedValue({}),
        },
        enterpriseOnboardingApplication: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue(target.applications ?? []),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        enterpriseVerificationFile: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        userIdentityState: {
          findUnique: jest.fn().mockResolvedValue(target.identityState ?? null),
          upsert: jest.fn().mockResolvedValue({}),
        },
        userVerificationEvent: {
          createMany: jest.fn().mockResolvedValue({ count: 2 }),
          create: jest.fn().mockResolvedValue({}),
        },
        workspaceMirrorOutbox: {
          create: jest.fn().mockResolvedValue({}),
        },
      } as any,
    };
  }

  async function run(target: Parameters<typeof makeTx>[0]) {
    const { tx, targetMember, promoted } = makeTx(target);
    const prisma: any = {
      $transaction: jest.fn(async (cb: (c: typeof tx) => unknown) => cb(tx)),
    };
    const repository = new TenantRepository(prisma, makePhoneLookup() as any);
    const result = await repository.transferEnterpriseOwner({
      tenantId: 'tenant-ent',
      previousOwnerUserId: 'user-b',
      targetMemberId: targetMember.id,
      buildOutbox: () => ({
        tenantId: 'tenant-ent',
        userId: 'user-a',
        eventType: 'workspace.owner.transferred' as const,
        idempotencyKey: 'workspace.owner.transferred:test',
        payload: {},
        maxAttempts: 24,
      }),
    });
    return { result, promoted, tx };
  }

  const VERIFIED_ENTERPRISE_VERIFICATION = {
    id: 'verif-ent-a',
    userId: 'user-a',
    type: 'ENTERPRISE',
    // ⚠️ 就是 VERIFIED —— 驳回不会把它改掉，这正是旧实现被误导的地方。
    status: 'VERIFIED',
    realNameMasked: null,
    idCardMasked: null,
    enterpriseName: '甲方公司',
    uscc: '91110000AAAAAAAAAA',
    verifiedAt: new Date('2026-08-27T02:19:40.603Z'),
    licenseFileId: 'file-a',
    licenseObjectKey: 'license/a',
    licenseFileHash: 'sha256-a',
    licenseUploadedAt: new Date('2026-08-27T02:18:00.000Z'),
    createdAt: new Date('2026-08-27T02:19:40.603Z'),
  };

  it('企业认证被驳回（43 实测形态）⇒ 允许转让，且为搬入的企业实名让位', async () => {
    const { result, promoted, tx } = await run({
      verification: VERIFIED_ENTERPRISE_VERIFICATION,
      applications: [{ verificationId: 'verif-ent-a', id: 'app-a', reviewStatus: 'REJECTED', rejectCategory: 'enterprise_info' }],
      provisionings: [],
      identityState: null,
    });
    expect(result).toEqual({ ok: true, member: promoted });

    // 让位必须真的发生（腾出 'live' 槽位），否则搬入会撞唯一键（桩已模拟该约束）。
    // ⚠️ 而且**不能是删除** —— 软释放的全部价值就在于行还在，引用它的读路径天然照旧。
    expect(tx.userVerification.delete).not.toHaveBeenCalled();
    const releaseCall = tx.userVerification.update.mock.calls
      .find((call: any[]) => call[0]?.data?.releasedAt !== undefined);
    expect(releaseCall).toBeDefined();
    expect(releaseCall[0]).toMatchObject({
      where: { id: 'verif-ent-a' },
      data: {
        releaseReason: 'enterprise_owner_transfer',
        // 槽位改为自身 id：天然唯一，可与新的活行共存。
        releaseSlot: 'verif-ent-a',
      },
    });
    // 审核单与文件一个字都不用动（软释放后不再需要快照）。
    expect(tx.enterpriseOnboardingApplication.deleteMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();

    // 事件只留可追溯的 id 与原因。
    const released = tx.userVerificationEvent.create.mock.calls[0][0].data;
    expect(released).toMatchObject({
      userId: 'user-a',
      type: 'ENTERPRISE',
      action: 'ENTERPRISE_SUBJECT_RELEASED',
    });
    expect(released.detail).toMatchObject({
      reason: 'enterprise_owner_transfer',
      releasedVerificationId: 'verif-ent-a',
      incomingVerificationId: 'verif-ent-b',
    });

    // 顺序：释放（腾槽位）必须早于搬入，否则搬入时槽位还被占着。
    const calls = tx.userVerification.update.mock.calls;
    const releaseIdx = calls.findIndex((c: any[]) => c[0]?.data?.releasedAt !== undefined);
    const moveIdx = calls.findIndex((c: any[]) => c[0]?.where?.id === 'verif-ent-b');
    expect(releaseIdx).toBeGreaterThanOrEqual(0);
    expect(moveIdx).toBeGreaterThanOrEqual(0);
    expect(tx.userVerification.update.mock.invocationCallOrder[releaseIdx])
      .toBeLessThan(tx.userVerification.update.mock.invocationCallOrder[moveIdx]);
  });

  it('目标没有企业实名残留 ⇒ 不做任何让位删除（不误删干净用户的数据）', async () => {
    const { result, tx } = await run({
      verification: null,
      applications: [],
      provisionings: [],
    });
    expect(result).toMatchObject({ ok: true });
    expect(tx.userVerification.delete).not.toHaveBeenCalled();
    // 干净用户不该被误释放。
    expect(tx.userVerification.update.mock.calls.some(
      (call: any[]) => call[0]?.data?.releasedAt !== undefined,
    )).toBe(false);
    expect(tx.userVerificationEvent.create).not.toHaveBeenCalled();
  });

  // ⚠️ provisioning 分支的判据是「**是否 ACTIVE**」，不是「是否非 VOIDED」（评审 P1）。
  // VOIDING/VOIDED 属议题二批一的作废编排，只在 test 分支存在；本分支基线（uat）的
  // ProvisioningStatus 只有 6 态。用 `!== 'VOIDED'` 会在 uat 上退化成「有行即判活」，
  // 那正是本次要修掉的 bug 形态 —— 下面第一条用例就是它的复现。
  it.each([
    ['FAILED_FINAL', '开通失败后运营点了「作废退回」：只改审核单不碰 provisioning'],
    ['FAILED_RETRYABLE', '开通失败可重试，但审核单已被驳回 ⇒ 主体已死'],
    ['VOIDED', '批一合入后的显式作废终态'],
    ['VOIDING', '批一合入后的作废中间态，审核单已驳回'],
    ['PENDING', '开通任务留下的幽灵行，审核单已驳回'],
  ])('驳回 + 开通记录停在 %s ⇒ 允许转让（%s）', async (status) => {
    const { result, promoted } = await run({
      verification: VERIFIED_ENTERPRISE_VERIFICATION,
      applications: [{ verificationId: 'verif-ent-a', reviewStatus: 'REJECTED' }],
      provisionings: [{ status }],
      identityState: { currentType: 'PERSONAL', currentVerificationId: 'verif-personal-a' },
    });
    expect(result).toEqual({ ok: true, member: promoted });
  });

  it('开通记录是 ACTIVE ⇒ 必须拦（企业账户真的开着，哪怕审核单被驳回）', async () => {
    const { result, tx } = await run({
      verification: VERIFIED_ENTERPRISE_VERIFICATION,
      applications: [{ verificationId: 'verif-ent-a', reviewStatus: 'REJECTED' }],
      provisionings: [{ status: 'ACTIVE' }],
      identityState: { currentType: 'PERSONAL', currentVerificationId: 'verif-personal-a' },
    });
    expect(result).toEqual({ ok: false, reason: 'TARGET_HAS_ENTERPRISE_SUBJECT' });
    expect(tx.userVerification.update.mock.calls.some(
      (call: any[]) => call[0]?.data?.releasedAt !== undefined,
    )).toBe(false);
  });

  it.each([
    ['PENDING'],
    ['VERIFYING'],
    ['PROVISIONING'],
    ['FAILED_RETRYABLE'],
  ])('在途开通（provisioning=%s）+ 审核单未驳回 ⇒ 由审核单分支拦住', async (status) => {
    // 在途状态一定伴随一张非 REJECTED 的审核单（开通只由 approve 触发），
    // 所以 ② 只认 ACTIVE 并不会漏放在途主体。
    const { result } = await run({
      verification: VERIFIED_ENTERPRISE_VERIFICATION,
      applications: [{ verificationId: 'verif-ent-a', reviewStatus: 'APPROVED' }],
      provisionings: [{ status }],
    });
    expect(result).toEqual({ ok: false, reason: 'TARGET_HAS_ENTERPRISE_SUBJECT' });
  });

  it.each([
    ['AWAITING_PAYMENT'],
    ['PENDING_REVIEW'],
    ['APPROVED'],
  ])('在途申请 reviewStatus=%s ⇒ 仍拦', async (reviewStatus) => {
    const { result } = await run({
      verification: VERIFIED_ENTERPRISE_VERIFICATION,
      applications: [{ verificationId: 'verif-ent-a', reviewStatus }],
    });
    expect(result).toEqual({ ok: false, reason: 'TARGET_HAS_ENTERPRISE_SUBJECT' });
  });

  it('已开通（identityState.currentType=ENTERPRISE）⇒ 仍拦，即便申请是 REJECTED', async () => {
    const { result } = await run({
      verification: VERIFIED_ENTERPRISE_VERIFICATION,
      applications: [{ verificationId: 'verif-ent-a', reviewStatus: 'REJECTED' }],
      provisionings: [{ status: 'FAILED_FINAL' }],
      identityState: { currentType: 'ENTERPRISE', currentVerificationId: 'verif-ent-a' },
    });
    expect(result).toEqual({ ok: false, reason: 'TARGET_HAS_ENTERPRISE_SUBJECT' });
  });

  it('当前实名没有对应审核单、但名下有属于旧实名的历史 REJECTED 单 ⇒ 仍必须拦（不得误删活实名）', async () => {
    // ⚠️ 兜底判据必须是「**当前这条**实名有没有对应审核单」，不能用该用户审核单的总数：
    // 按总数判会得出「已死」，从而把活的实名行删掉 —— 这是数据丢失。
    const { result, tx } = await run({
      verification: VERIFIED_ENTERPRISE_VERIFICATION,
      // 这张历史单属于**别的** verification。
      applications: [{ id: 'app-old', verificationId: 'verif-ent-old', reviewStatus: 'REJECTED' }],
      provisionings: [],
    });
    expect(result).toEqual({ ok: false, reason: 'TARGET_HAS_ENTERPRISE_SUBJECT' });
    // 不得误释放活实名。
    expect(tx.userVerification.update.mock.calls.some(
      (call: any[]) => call[0]?.data?.releasedAt !== undefined,
    )).toBe(false);
  });
  it('有企业实名但一条申请都没有 ⇒ 按在途保守拦', async () => {
    const { result } = await run({
      verification: VERIFIED_ENTERPRISE_VERIFICATION,
      applications: [],
      provisionings: [],
    });
    expect(result).toEqual({ ok: false, reason: 'TARGET_HAS_ENTERPRISE_SUBJECT' });
  });

  it('多条申请里只要有一条在途 ⇒ 仍拦（对 userId 多行稳健）', async () => {
    const { result } = await run({
      verification: VERIFIED_ENTERPRISE_VERIFICATION,
      applications: [{ verificationId: 'verif-ent-a', reviewStatus: 'REJECTED' }, { verificationId: 'verif-ent-a', reviewStatus: 'PENDING_REVIEW' }],
    });
    expect(result).toEqual({ ok: false, reason: 'TARGET_HAS_ENTERPRISE_SUBJECT' });
  });

  it('完全没有任何企业痕迹 ⇒ 允许转让（回归：不因改动而误拦干净用户）', async () => {
    const { result, promoted } = await run({
      verification: null,
      applications: [],
      provisionings: [],
      identityState: { currentType: 'PERSONAL', currentVerificationId: 'verif-personal-a' },
    });
    expect(result).toEqual({ ok: true, member: promoted });
  });

  it('驳回但已是其他企业管理员 ⇒ 按 TARGET_OWNS_ANOTHER_ENTERPRISE 拦（不与本次判定混淆）', async () => {
    const { result } = await run({
      verification: VERIFIED_ENTERPRISE_VERIFICATION,
      applications: [{ verificationId: 'verif-ent-a', reviewStatus: 'REJECTED' }],
      provisionings: [],
      ownsAnotherEnterprise: true,
    });
    expect(result).toEqual({ ok: false, reason: 'TARGET_OWNS_ANOTHER_ENTERPRISE' });
  });
});
