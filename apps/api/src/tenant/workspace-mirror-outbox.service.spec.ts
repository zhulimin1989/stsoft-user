import { WorkspaceMirrorOutboxService } from './workspace-mirror-outbox.service';

function makePrisma() {
  const job = {
    id: 'job-1',
    tenantId: 'tenant-1',
    userId: 'user-1',
    eventType: 'workspace_member.removed',
    payload: {
      user: { id: 'user-1', email: 'user@example.com', isActive: true },
      tenant: {
        id: 'tenant-1',
        name: 'Team',
        slug: 'team',
        type: 'team',
        status: 'active',
        ownerUserId: 'owner-1',
      },
      membership: { userId: 'user-1', role: 'member', status: 'inactive' },
    },
    status: 'PENDING',
    attempts: 0,
    maxAttempts: 24,
    nextRunAt: new Date('2026-07-05T00:00:00.000Z'),
    lockedAt: null,
    claimedBy: null,
    lastError: null,
    processedAt: null,
    createdAt: new Date('2026-07-05T00:00:00.000Z'),
    updatedAt: new Date('2026-07-05T00:00:00.000Z'),
  };
  const prisma = {
    workspaceMirrorOutbox: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn().mockResolvedValue(job),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ ...job, ...data })),
    },
  };
  return { prisma, job };
}

describe('WorkspaceMirrorOutboxService', () => {
  it('builds workspace mirror outbox create data from the mirror payload', () => {
    const { prisma } = makePrisma();
    const billing = { mirrorWorkspace: jest.fn() };
    const service = new WorkspaceMirrorOutboxService(prisma as any, billing as any);

    const data = service.buildCreateData({
      user: { id: 'user-1', email: 'user@example.com' },
      tenant: { id: 'tenant-1', name: 'Team', ownerUserId: 'owner-1' },
      membership: { userId: 'user-1', role: 'member', status: 'inactive' },
    }, 'workspace_member.removed');

    expect(data).toMatchObject({
      tenantId: 'tenant-1',
      userId: 'user-1',
      eventType: 'workspace_member.removed',
      maxAttempts: 24,
    });
    expect(data.idempotencyKey).toContain('workspace_member.removed:tenant-1:user-1:');
  });

  it('builds a unique enterprise owner transfer event with the billing account reference', () => {
    const { prisma } = makePrisma();
    const service = new WorkspaceMirrorOutboxService(prisma as any, {} as any);
    const payload = {
      tenantId: 'tenant-1',
      previousOwnerUserId: 'owner-1',
      newOwner: {
        id: 'member-2',
        email: 'member@example.com',
        phone: '13900139000',
        nickname: 'New owner',
        isActive: true,
        sourceUpdatedAt: '2026-08-06T08:00:00.000Z',
      },
    };

    const first = service.buildEnterpriseOwnerTransferCreateData(
      'billing-enterprise-1',
      payload,
    );
    const second = service.buildEnterpriseOwnerTransferCreateData(
      'billing-enterprise-1',
      payload,
    );

    expect(first).toMatchObject({
      tenantId: 'tenant-1',
      userId: 'member-2',
      eventType: 'workspace.owner.transferred',
      payload: {
        billingAccountId: 'billing-enterprise-1',
        ...payload,
      },
      maxAttempts: 24,
    });
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
  });

  it('mirrors the workspace payload and marks the job succeeded', async () => {
    const { prisma } = makePrisma();
    const billing = { mirrorWorkspace: jest.fn().mockResolvedValue(null) };
    const service = new WorkspaceMirrorOutboxService(prisma as any, billing as any);

    await expect(service.processOne('job-1')).resolves.toEqual(
      expect.objectContaining({ status: 'SUCCEEDED' }),
    );

    expect(billing.mirrorWorkspace).toHaveBeenCalledWith({
      user: {
        id: 'user-1',
        email: 'user@example.com',
        isActive: true,
        nickname: undefined,
        phone: undefined,
        sourceUpdatedAt: undefined,
      },
      tenant: {
        id: 'tenant-1',
        name: 'Team',
        slug: 'team',
        type: 'team',
        status: 'active',
        ownerUserId: 'owner-1',
      },
      membership: { userId: 'user-1', role: 'member', status: 'inactive' },
    });
    expect(prisma.workspaceMirrorOutbox.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({
        status: 'SUCCEEDED',
        lastError: null,
      }),
    });
  });

  it('dispatches enterprise owner transfer jobs to the dedicated billing endpoint', async () => {
    const { prisma, job } = makePrisma();
    prisma.workspaceMirrorOutbox.findUnique.mockResolvedValue({
      ...job,
      userId: 'member-2',
      eventType: 'workspace.owner.transferred',
      payload: {
        billingAccountId: 'billing-enterprise-1',
        tenantId: 'tenant-1',
        previousOwnerUserId: 'owner-1',
        newOwner: {
          id: 'member-2',
          email: 'member@example.com',
          phone: '13900139000',
          nickname: 'New owner',
          isActive: true,
          sourceUpdatedAt: '2026-08-06T08:00:00.000Z',
        },
      },
    });
    const billing = {
      mirrorWorkspace: jest.fn(),
      transferEnterpriseOwner: jest.fn().mockResolvedValue(null),
    };
    const service = new WorkspaceMirrorOutboxService(prisma as any, billing as any);

    await expect(service.processOne('job-1')).resolves.toEqual(
      expect.objectContaining({ status: 'SUCCEEDED' }),
    );

    expect(billing.transferEnterpriseOwner).toHaveBeenCalledWith(
      'billing-enterprise-1',
      {
        tenantId: 'tenant-1',
        previousOwnerUserId: 'owner-1',
        newOwner: {
          id: 'member-2',
          email: 'member@example.com',
          phone: '13900139000',
          nickname: 'New owner',
          isActive: true,
          sourceUpdatedAt: '2026-08-06T08:00:00.000Z',
        },
      },
    );
    expect(billing.mirrorWorkspace).not.toHaveBeenCalled();
  });

  it('orders all workspace events tenant-wide so member events cannot overtake a transfer', async () => {
    const { prisma, job } = makePrisma();
    prisma.workspaceMirrorOutbox.findFirst.mockResolvedValue({
      id: 'earlier-other-member-job',
      attempts: 0,
      maxAttempts: 24,
    });
    const billing = {
      mirrorWorkspace: jest.fn(),
      transferEnterpriseOwner: jest.fn(),
    };
    const service = new WorkspaceMirrorOutboxService(prisma as any, billing as any);

    await expect(service.processOne(job.id)).resolves.toEqual(job);

    const earlierQuery = prisma.workspaceMirrorOutbox.findFirst.mock.calls[0][0];
    expect(earlierQuery.where.tenantId).toBe('tenant-1');
    expect(earlierQuery.where).not.toHaveProperty('userId');
    expect(prisma.workspaceMirrorOutbox.updateMany).not.toHaveBeenCalled();
    expect(billing.mirrorWorkspace).not.toHaveBeenCalled();
    expect(billing.transferEnterpriseOwner).not.toHaveBeenCalled();
  });
});
