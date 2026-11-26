import { ApiKeyProvisioningOutboxService } from './apikey-provisioning-outbox.service';

describe('ApiKeyProvisioningOutboxService', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');

  function makeJob(overrides: Record<string, unknown> = {}) {
    return {
      id: 'job-1',
      apiKeyId: 'key-1',
      eventType: 'api_key.created',
      sequence: 1,
      idempotencyKey: 'api_key.created:key-1:1',
      payload: { id: 'key-1', isActive: true },
      status: 'PENDING',
      attempts: 0,
      maxAttempts: 24,
      nextRunAt: now,
      lockedAt: null,
      claimedBy: null,
      lastError: null,
      processedAt: null,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    };
  }

  function makeService(job = makeJob()) {
    const prisma: any = {
      apiKeyProvisioningOutbox: {
        findUnique: jest.fn().mockResolvedValue(job),
        findMany: jest.fn().mockResolvedValue([job]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({ ...job, status: 'SUCCEEDED' }),
        upsert: jest.fn(),
      },
      apiKey: {
        findUnique: jest.fn().mockResolvedValue({ provisioningSequence: job.sequence }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn(async (fn: any): Promise<unknown> => fn(prisma)),
    };
    const billing = {
      mirrorApiKey: jest.fn().mockResolvedValue({ id: 'key-1', provisioningStatus: 'ACTIVE' }),
      revokeApiKey: jest.fn().mockResolvedValue(null),
    };
    const service = new ApiKeyProvisioningOutboxService(
      prisma as any,
      billing as any,
      { get: jest.fn().mockReturnValue('false') } as any,
    );
    return { service, prisma, billing };
  }

  it('mirrors an api key and marks it active after billing accepts it', async () => {
    const { service, prisma, billing } = makeService();

    await service.processOne('job-1');

    expect(billing.mirrorApiKey).toHaveBeenCalledWith({ id: 'key-1', isActive: true });
    expect(prisma.apiKeyProvisioningOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'job-1',
        OR: expect.arrayContaining([
          expect.objectContaining({ status: { in: ['PENDING', 'FAILED'] } }),
          expect.objectContaining({ status: 'PROCESSING' }),
        ]),
      }),
    }));
    expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
      where: { id: 'key-1', provisioningSequence: 1 },
      data: expect.objectContaining({
        provisioningStatus: 'ACTIVE',
        provisioningError: null,
        billingProvisionedSequence: 1,
        isActive: true,
        activatedAt: expect.any(Date),
      }),
    });
  });

  it('revokes a mirrored api key through billing and marks it revoked locally', async () => {
    const job = makeJob({
      eventType: 'api_key.revoked',
      idempotencyKey: 'api_key.revoked:key-1:1',
      payload: { id: 'key-1' },
    });
    const { service, prisma, billing } = makeService(job);

    await service.processOne('job-1');

    expect(billing.revokeApiKey).toHaveBeenCalledWith('key-1');
    expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
      where: { id: 'key-1', provisioningSequence: 1 },
      data: expect.objectContaining({
        provisioningStatus: 'REVOKED',
        isActive: false,
        deletedAt: expect.any(Date),
      }),
    });
  });

  it('marks an accepted inactive mirror payload as suspended locally', async () => {
    const job = makeJob({
      eventType: 'api_key.updated',
      idempotencyKey: 'api_key.updated:key-1:2',
      sequence: 2,
      payload: { id: 'key-1', isActive: false },
    });
    const { service, prisma, billing } = makeService(job);
    prisma.apiKeyProvisioningOutbox.findMany.mockResolvedValue([]);

    await service.processOne('job-1');

    expect(billing.mirrorApiKey).toHaveBeenCalledWith({ id: 'key-1', isActive: false });
    expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
      where: { id: 'key-1', provisioningSequence: 2 },
      data: expect.objectContaining({
        provisioningStatus: 'SUSPENDED',
        isActive: false,
        billingProvisionedSequence: 2,
      }),
    });
  });

  it('marks the local key failed when retries are exhausted', async () => {
    const job = makeJob({ attempts: 23, maxAttempts: 24 });
    const { service, prisma, billing } = makeService(job);
    billing.mirrorApiKey.mockRejectedValue(new Error('billing down'));
    prisma.apiKeyProvisioningOutbox.update.mockResolvedValue({ ...job, status: 'EXHAUSTED', attempts: 24 });

    await service.processOne('job-1');

    expect(prisma.apiKeyProvisioningOutbox.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({
        status: 'EXHAUSTED',
        attempts: 24,
        lastError: 'billing down',
        processedAt: expect.any(Date),
      }),
    });
    expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
      where: { id: 'key-1', provisioningSequence: 1 },
      data: {
        provisioningStatus: 'FAILED',
        provisioningError: 'billing down',
        isActive: false,
      },
    });
  });

  it('reclaims stale processing jobs instead of leaving them stuck', async () => {
    const staleJob = makeJob({
      status: 'PROCESSING',
      lockedAt: new Date('2025-12-31T23:50:00.000Z'),
    });
    const { service, prisma, billing } = makeService(staleJob);

    await service.processOne('job-1');

    expect(billing.mirrorApiKey).toHaveBeenCalledWith({ id: 'key-1', isActive: true });
    expect(prisma.apiKeyProvisioningOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: expect.arrayContaining([
          expect.objectContaining({ status: 'PROCESSING' }),
        ]),
      }),
      data: expect.objectContaining({
        status: 'PROCESSING',
        claimedBy: expect.any(String),
      }),
    }));
  });

  it('does not process a newer sequence while an earlier retryable job is unfinished', async () => {
    const newerJob = makeJob({
      id: 'job-2',
      sequence: 2,
      idempotencyKey: 'api_key.updated:key-1:2',
    });
    const earlierJob = makeJob({
      id: 'job-1',
      sequence: 1,
      idempotencyKey: 'api_key.created:key-1:1',
      status: 'FAILED',
      attempts: 2,
      maxAttempts: 8,
    });
    const { service, prisma, billing } = makeService(newerJob);
    prisma.apiKeyProvisioningOutbox.findMany.mockResolvedValue([earlierJob]);

    await service.processOne('job-2');

    expect(prisma.apiKeyProvisioningOutbox.updateMany).not.toHaveBeenCalled();
    expect(billing.mirrorApiKey).not.toHaveBeenCalled();
  });

  it('marks an older sequence superseded without replaying its stale active payload', async () => {
    const staleJob = makeJob({
      sequence: 2,
      idempotencyKey: 'api_key.updated:key-1:2',
      payload: { id: 'key-1', isActive: true },
    });
    const { service, prisma, billing } = makeService(staleJob);
    prisma.apiKey.findUnique.mockResolvedValue({ provisioningSequence: 3 });
    prisma.apiKeyProvisioningOutbox.findMany.mockResolvedValue([]);
    prisma.apiKeyProvisioningOutbox.update.mockResolvedValue({
      ...staleJob,
      status: 'SUPERSEDED',
    });

    await expect(service.processOne('job-1')).resolves.toEqual(
      expect.objectContaining({ status: 'SUPERSEDED' }),
    );

    expect(prisma.apiKeyProvisioningOutbox.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({
        status: 'SUPERSEDED',
        lastError: 'superseded by api key sequence 3',
        processedAt: expect.any(Date),
      }),
    });
    expect(prisma.apiKeyProvisioningOutbox.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'job-1' }) }),
    );
    expect(billing.mirrorApiKey).not.toHaveBeenCalled();
    expect(prisma.apiKey.updateMany).not.toHaveBeenCalled();
  });

  it('moves exhausted jobs to a terminal status without starving new pending jobs', async () => {
    const exhaustedJobs = Array.from({ length: 20 }, (_, index) => makeJob({
      id: `dead-${index}`,
      apiKeyId: `dead-key-${index}`,
      idempotencyKey: `api_key.created:dead-key-${index}:1`,
      status: 'FAILED',
      attempts: 24,
      maxAttempts: 24,
      lastError: 'billing down',
    }));
    const pendingJob = makeJob({
      id: 'fresh-1',
      apiKeyId: 'fresh-key-1',
      idempotencyKey: 'api_key.created:fresh-key-1:1',
      payload: { id: 'fresh-key-1', isActive: true },
    });
    const { service, prisma, billing } = makeService(pendingJob);
    prisma.apiKeyProvisioningOutbox.findMany.mockResolvedValue([...exhaustedJobs, pendingJob]);
    prisma.apiKeyProvisioningOutbox.findUnique.mockImplementation(({ where }: any) => {
      if (where.id === pendingJob.id) return Promise.resolve(pendingJob);
      return Promise.resolve(exhaustedJobs.find((job) => job.id === where.id) ?? null);
    });
    prisma.apiKeyProvisioningOutbox.update.mockImplementation(({ where, data }: any) =>
      Promise.resolve({
        ...(where.id === pendingJob.id ? pendingJob : exhaustedJobs.find((job) => job.id === where.id)),
        ...data,
      }),
    );

    await expect(service.processDue(20)).resolves.toEqual({
      processed: 1,
      succeeded: 1,
      failed: 0,
    });

    expect(billing.mirrorApiKey).toHaveBeenCalledWith({ id: 'fresh-key-1', isActive: true });
    const exhaustedUpdates = prisma.apiKeyProvisioningOutbox.update.mock.calls.filter(
      ([args]: any[]) => args.data.status === 'EXHAUSTED',
    );
    expect(exhaustedUpdates).toHaveLength(20);
  });
});
