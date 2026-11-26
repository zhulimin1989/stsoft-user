import { ApiKeyRepository } from './apikey.repository';

function makeRepository(count = 0) {
  const createdKey = {
    id: 'key-1',
    provisioningSequence: 1,
  };
  const tx: any = {
    $executeRaw: jest.fn().mockResolvedValue(0),
    tenantMember: {
      findFirst: jest.fn().mockResolvedValue({ id: 'member-row-1' }),
    },
    apiKey: {
      count: jest.fn().mockResolvedValue(count),
      create: jest.fn().mockResolvedValue(createdKey),
    },
    apiKeyProvisioningOutbox: {
      create: jest.fn().mockResolvedValue({ id: 'job-1' }),
    },
  };
  const prisma: any = {
    $transaction: jest.fn(async (fn: (tx: any) => Promise<unknown>) => fn(tx)),
  };
  return {
    createdKey,
    prisma,
    repository: new ApiKeyRepository(prisma),
    tx,
  };
}

describe('ApiKeyRepository.createApiPlatformKeyWithinWorkspaceLimit', () => {
  const data = {
    id: 'key-1',
    userId: 'user-1',
    tenantId: 'tenant-1',
    productId: 'prod-payg',
    codingPlanEntitlementId: null,
    name: 'API Platform Key',
    prefix: 'rk-12345678',
    keyHash: 'hash-1',
  };

  it('counts only API Platform keys in the workspace before creating', async () => {
    const { createdKey, repository, tx } = makeRepository(19);
    const payload = { id: 'key-1', tenantId: 'tenant-1' };

    await expect(
      repository.createApiPlatformKeyWithinWorkspaceLimit(data, payload, 20),
    ).resolves.toEqual({ created: createdKey, exceeded: false, memberInactive: false });

    expect(tx.apiKey.count).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        codingPlanEntitlementId: null,
        deletedAt: null,
      },
    });
    expect(tx.apiKey.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 'tenant-1',
        codingPlanEntitlementId: null,
        provisioningSequence: 1,
        billingProvisionedSequence: 0,
      }),
    });
    expect(tx.apiKeyProvisioningOutbox.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        apiKeyId: 'key-1',
        eventType: 'api_key.created',
        sequence: 1,
        payload,
      }),
    });
  });

  it('does not create the key when the workspace limit is reached', async () => {
    const { repository, tx } = makeRepository(20);

    await expect(
      repository.createApiPlatformKeyWithinWorkspaceLimit(data, { id: 'key-1' }, 20),
    ).resolves.toEqual({ created: null, exceeded: true, memberInactive: false });

    expect(tx.apiKey.create).not.toHaveBeenCalled();
    expect(tx.apiKeyProvisioningOutbox.create).not.toHaveBeenCalled();
  });

  it('does not create a key for an inactive workspace member after taking the tenant lock', async () => {
    const { repository, tx } = makeRepository();
    tx.tenantMember.findFirst.mockResolvedValue(null);

    await expect(
      repository.createApiPlatformKeyWithinWorkspaceLimit(data, { id: 'key-1' }, 20),
    ).resolves.toEqual({ created: null, exceeded: false, memberInactive: true });

    expect(tx.apiKey.count).not.toHaveBeenCalled();
    expect(tx.apiKey.create).not.toHaveBeenCalled();
    expect(tx.apiKeyProvisioningOutbox.create).not.toHaveBeenCalled();
  });
});

describe('ApiKeyRepository.createCodingPlanKeyWithinLimit', () => {
  it('takes the workspace lock before the entitlement lock', async () => {
    const { repository, tx, createdKey } = makeRepository();
    const order: string[] = [];
    tx.$executeRaw.mockImplementation(() => {
      order.push('lock');
      return Promise.resolve(0);
    });
    tx.tenantMember.findFirst.mockImplementation(() => {
      order.push('membership');
      return Promise.resolve({ id: 'member-row-1' });
    });
    const data = {
      userId: 'user-1',
      tenantId: 'tenant-1',
      codingPlanEntitlementId: 'entitlement-1',
      name: 'CodingPlan Key',
      prefix: 'rk-12345678',
      keyHash: 'hash-1',
    };

    await expect(
      repository.createCodingPlanKeyWithinLimit(data, { id: 'key-1' }, 'entitlement-1', 5),
    ).resolves.toEqual({ created: createdKey, exceeded: false, memberInactive: false });

    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(order).toEqual(['lock', 'membership', 'lock']);
    expect(tx.apiKeyProvisioningOutbox.create).toHaveBeenCalled();
  });
});

describe('ApiKeyRepository activation membership guard', () => {
  function makeActivationRepository(memberActive: boolean) {
    const updated = { id: 'key-1', provisioningSequence: 8 };
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      tenantMember: {
        findFirst: jest.fn().mockResolvedValue(memberActive ? { id: 'member-row-1' } : null),
      },
      apiKey: {
        findUnique: jest.fn()
          .mockResolvedValueOnce({ tenantId: 'tenant-1' })
          .mockResolvedValue({
            tenantId: 'tenant-1',
            userId: 'user-1',
            deletedAt: null,
          }),
        update: jest.fn().mockResolvedValue(updated),
      },
      apiKeyProvisioningOutbox: {
        create: jest.fn().mockResolvedValue({ id: 'job-1' }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    };
    return { repository: new ApiKeyRepository(prisma), tx, updated };
  }

  it('rejects activation when the key owner is no longer an active workspace member', async () => {
    const { repository, tx } = makeActivationRepository(false);

    await expect(repository.updateIsActiveWithProvisioningOutbox(
      'key-1',
      true,
      { id: 'key-1', isActive: true },
    )).resolves.toBeNull();

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.apiKey.update).not.toHaveBeenCalled();
    expect(tx.apiKeyProvisioningOutbox.create).not.toHaveBeenCalled();
  });

  it('allows activation after the locked membership recheck succeeds', async () => {
    const { repository, tx, updated } = makeActivationRepository(true);

    await expect(repository.updateIsActiveWithProvisioningOutbox(
      'key-1',
      true,
      { id: 'key-1', isActive: true },
    )).resolves.toBe(updated);

    expect(tx.tenantMember.findFirst).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-1', userId: 'user-1', status: 'active' },
      select: { id: true },
    });
    expect(tx.apiKeyProvisioningOutbox.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        apiKeyId: 'key-1',
        eventType: 'api_key.updated',
        sequence: 8,
      }),
    });
  });

  it('rejects activation when the key is deleted while waiting for the workspace lock', async () => {
    const { repository, tx } = makeActivationRepository(true);
    tx.apiKey.findUnique
      .mockReset()
      .mockResolvedValueOnce({ tenantId: 'tenant-1' })
      .mockResolvedValueOnce({
        tenantId: 'tenant-1',
        userId: 'user-1',
        deletedAt: new Date('2026-08-18T00:00:00.000Z'),
      });

    await expect(repository.updateIsActiveWithProvisioningOutbox(
      'key-1',
      true,
      { id: 'key-1', isActive: true },
    )).resolves.toBeNull();

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.tenantMember.findFirst).not.toHaveBeenCalled();
    expect(tx.apiKey.update).not.toHaveBeenCalled();
    expect(tx.apiKeyProvisioningOutbox.create).not.toHaveBeenCalled();
  });

  it('permits deactivation after locking and confirming the key is not deleted', async () => {
    const { repository, tx, updated } = makeActivationRepository(false);

    await expect(repository.updateIsActiveWithProvisioningOutbox(
      'key-1',
      false,
      { id: 'key-1', isActive: false },
    )).resolves.toBe(updated);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.apiKey.findUnique).toHaveBeenCalledTimes(2);
    expect(tx.tenantMember.findFirst).not.toHaveBeenCalled();
    expect(tx.apiKey.update).toHaveBeenCalled();
  });
});

describe('ApiKeyRepository.deleteByIdWithProvisioningOutbox', () => {
  it('takes the workspace lock before revoking the key', async () => {
    const calls: string[] = [];
    const revoked = { id: 'key-1', provisioningSequence: 9 };
    const tx: any = {
      $executeRaw: jest.fn().mockImplementation(() => {
        calls.push('tenant-lock');
        return Promise.resolve(0);
      }),
      apiKey: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ tenantId: 'tenant-1' }),
        findUnique: jest.fn().mockResolvedValue({ tenantId: 'tenant-1', deletedAt: null }),
        update: jest.fn().mockImplementation(() => {
          calls.push('key-update');
          return Promise.resolve(revoked);
        }),
      },
      apiKeyProvisioningOutbox: {
        create: jest.fn().mockResolvedValue({ id: 'job-1' }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    };
    const repository = new ApiKeyRepository(prisma);

    await expect(repository.deleteByIdWithProvisioningOutbox(
      'key-1',
      { id: 'key-1' },
    )).resolves.toBe(revoked);

    expect(calls).toEqual(['tenant-lock', 'key-update']);
    expect(tx.apiKeyProvisioningOutbox.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        apiKeyId: 'key-1',
        eventType: 'api_key.revoked',
        sequence: 9,
      }),
    });
  });
});
