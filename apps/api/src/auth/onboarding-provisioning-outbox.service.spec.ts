import { OnboardingProvisioningOutboxService } from './onboarding-provisioning-outbox.service';

describe('OnboardingProvisioningOutboxService', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');

  function makeJob(overrides: Record<string, unknown> = {}) {
    return {
      id: 'job-1',
      userId: 'user-1',
      step: 'default_free_plan',
      source: 'register_free',
      idempotencyKey: 'onboarding.default_free_plan:user-1:register_free',
      payload: {
        userId: 'user-1',
        source: 'register_free',
        user: {
          id: 'user-1',
          email: 'user@example.com',
          phone: null,
          nickname: 'User',
          isActive: true,
        },
      },
      status: 'PENDING',
      attempts: 0,
      maxAttempts: 12,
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
      onboardingProvisioningOutbox: {
        findUnique: jest.fn().mockResolvedValue(job),
        findMany: jest.fn().mockResolvedValue([job]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({ ...job, status: 'SUCCEEDED' }),
        create: jest.fn().mockResolvedValue(job),
      },
      $transaction: jest.fn(async (fn: any): Promise<unknown> => fn(prisma)),
    };
    const billing = {
      ensureDefaultFreePlan: jest.fn().mockResolvedValue({
        userId: 'user-1',
        subscriptionId: 'sub-free',
        created: true,
      }),
      attribute: jest.fn().mockResolvedValue(undefined),
    };
    const service = new OnboardingProvisioningOutboxService(
      prisma as any,
      billing as any,
      { get: jest.fn().mockReturnValue('false') } as any,
    );
    return { service, prisma, billing };
  }

  it('enqueues default free plan provisioning idempotently', async () => {
    const { service, prisma } = makeService(null as any);
    prisma.onboardingProvisioningOutbox.findUnique.mockResolvedValue(null);

    await service.enqueueDefaultFreePlan(
      {
        id: 'user-1',
        email: 'user@example.com',
        phone: null,
        nickname: 'User',
        isActive: true,
      },
      'register_free',
    );

    expect(prisma.onboardingProvisioningOutbox.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        step: 'default_free_plan',
        source: 'register_free',
        idempotencyKey: 'onboarding.default_free_plan:user-1:register_free',
        maxAttempts: 12,
        payload: expect.objectContaining({
          userId: 'user-1',
          user: expect.objectContaining({ id: 'user-1', email: 'user@example.com' }),
        }),
      }),
    });
  });

  it('does not reset a succeeded idempotent onboarding job', async () => {
    const existing = makeJob({ status: 'SUCCEEDED' });
    const { service, prisma } = makeService(existing);
    prisma.onboardingProvisioningOutbox.findUnique.mockResolvedValue(existing);

    await service.enqueueDefaultFreePlan('user-1', 'register_free');

    expect(prisma.onboardingProvisioningOutbox.update).not.toHaveBeenCalled();
    expect(prisma.onboardingProvisioningOutbox.create).not.toHaveBeenCalled();
  });

  it('retries growth attribution with consent and UTM context', async () => {
    const growthJob = makeJob({
      step: 'growth_attribution',
      source: 'user_registration',
      idempotencyKey: 'onboarding.growth_attribution:user-1:user_registration',
      payload: {
        inviteeUserId: 'user-1',
        utmSource: 'engineering-blog',
        analyticsConsent: true,
        analyticsClientId: '123.456',
        user: {
          id: 'user-1',
          email: 'user@example.com',
          phone: null,
          nickname: 'User',
          isActive: true,
        },
      },
    });
    const { service, billing } = makeService(growthJob);

    await service.processOne('job-1');

    expect(billing.attribute).toHaveBeenCalledWith(expect.objectContaining({
      inviteeUserId: 'user-1',
      utmSource: 'engineering-blog',
      analyticsConsent: true,
      analyticsClientId: '123.456',
      user: expect.objectContaining({ id: 'user-1', email: 'user@example.com' }),
    }));
  });

  it('dispatches default free plan provisioning and marks the job succeeded', async () => {
    const { service, prisma, billing } = makeService();

    await service.processOne('job-1');

    expect(prisma.onboardingProvisioningOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'job-1',
        OR: expect.arrayContaining([
          expect.objectContaining({ status: { in: ['PENDING', 'FAILED'] } }),
          expect.objectContaining({ status: 'PROCESSING' }),
        ]),
      }),
      data: expect.objectContaining({
        status: 'PROCESSING',
        claimedBy: expect.any(String),
      }),
    }));
    expect(billing.ensureDefaultFreePlan).toHaveBeenCalledWith(
      'user-1',
      'register_free',
      expect.objectContaining({
        id: 'user-1',
        email: 'user@example.com',
        isActive: true,
      }),
    );
    expect(prisma.onboardingProvisioningOutbox.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({
        status: 'SUCCEEDED',
        lockedAt: null,
        claimedBy: null,
        lastError: null,
        processedAt: expect.any(Date),
      }),
    });
  });

  it('never claims jobs owned by another outbox worker', async () => {
    const enterpriseJob = makeJob({
      id: 'enterprise-job',
      step: 'enterprise_account_provision',
      source: 'enterprise_admin',
      idempotencyKey: 'ent-prov:verification-1',
    });
    const { service, prisma, billing } = makeService(enterpriseJob);
    prisma.onboardingProvisioningOutbox.findMany.mockResolvedValue([]);

    await expect(service.processDue(20)).resolves.toEqual({
      processed: 0,
      succeeded: 0,
      failed: 0,
    });
    expect(prisma.onboardingProvisioningOutbox.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          step: { in: ['default_free_plan', 'growth_attribution'] },
        }),
      }),
    );

    prisma.onboardingProvisioningOutbox.updateMany.mockClear();
    prisma.onboardingProvisioningOutbox.update.mockClear();
    await expect(service.processOne('enterprise-job')).resolves.toBe(enterpriseJob);
    expect(prisma.onboardingProvisioningOutbox.updateMany).not.toHaveBeenCalled();
    expect(prisma.onboardingProvisioningOutbox.update).not.toHaveBeenCalled();
    expect(billing.ensureDefaultFreePlan).not.toHaveBeenCalled();
    expect(billing.attribute).not.toHaveBeenCalled();
  });

  it('keeps retryable failures pending with backoff metadata', async () => {
    const job = makeJob({ attempts: 2, maxAttempts: 12 });
    const { service, prisma, billing } = makeService(job);
    billing.ensureDefaultFreePlan.mockRejectedValue(new Error('billing down'));

    await service.processOne('job-1');

    expect(prisma.onboardingProvisioningOutbox.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({
        status: 'PENDING',
        attempts: 3,
        lockedAt: null,
        claimedBy: null,
        lastError: 'billing down',
        nextRunAt: expect.any(Date),
      }),
    });
  });

  it('marks exhausted failures terminal for operator visibility', async () => {
    const job = makeJob({ attempts: 11, maxAttempts: 12 });
    const { service, prisma, billing } = makeService(job);
    billing.ensureDefaultFreePlan.mockRejectedValue(new Error('billing down'));

    await service.processOne('job-1');

    expect(prisma.onboardingProvisioningOutbox.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({
        status: 'EXHAUSTED',
        attempts: 12,
        lastError: 'billing down',
        processedAt: expect.any(Date),
      }),
    });
  });

  it('moves exhausted jobs to a terminal status without starving new onboarding jobs', async () => {
    const exhaustedJobs = Array.from({ length: 20 }, (_, index) => makeJob({
      id: `dead-${index}`,
      userId: `dead-user-${index}`,
      idempotencyKey: `onboarding.default_free_plan:dead-user-${index}:register_free`,
      status: 'FAILED',
      attempts: 12,
      maxAttempts: 12,
      lastError: 'billing down',
    }));
    const pendingJob = makeJob({
      id: 'fresh-1',
      userId: 'fresh-user-1',
      idempotencyKey: 'onboarding.default_free_plan:fresh-user-1:register_free',
      payload: {
        userId: 'fresh-user-1',
        source: 'register_free',
        user: {
          id: 'fresh-user-1',
          email: 'fresh@example.com',
          phone: null,
          nickname: 'Fresh',
          isActive: true,
        },
      },
    });
    const { service, prisma, billing } = makeService(pendingJob);
    prisma.onboardingProvisioningOutbox.findMany.mockResolvedValue([...exhaustedJobs, pendingJob]);
    prisma.onboardingProvisioningOutbox.findUnique.mockImplementation(({ where }: any) => {
      if (where.id === pendingJob.id) return Promise.resolve(pendingJob);
      return Promise.resolve(exhaustedJobs.find((job) => job.id === where.id) ?? null);
    });
    prisma.onboardingProvisioningOutbox.update.mockImplementation(({ where, data }: any) =>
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

    expect(billing.ensureDefaultFreePlan).toHaveBeenCalledWith(
      'fresh-user-1',
      'register_free',
      expect.objectContaining({ id: 'fresh-user-1', email: 'fresh@example.com' }),
    );
    const exhaustedUpdates = prisma.onboardingProvisioningOutbox.update.mock.calls.filter(
      ([args]: any[]) => args.data.status === 'EXHAUSTED',
    );
    expect(exhaustedUpdates).toHaveLength(20);
  });
});
