import { UserMirrorOutboxService } from './user-mirror-outbox.service';

describe('UserMirrorOutboxService', () => {
  function buildPrisma() {
    return {
      userMirrorOutbox: {
        create: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        updateMany: jest.fn(),
        update: jest.fn(),
      },
    };
  }

  function buildBilling() {
    return {
      mirrorUser: jest.fn(),
    };
  }

  it('builds a billing user payload with sourceUpdatedAt', () => {
    const prisma = buildPrisma();
    const billing = buildBilling();
    const service = new UserMirrorOutboxService(prisma as never, billing as never);

    expect(service.buildMirrorPayload({
      id: 'user-1',
      email: 'alice@example.com',
      phone: null,
      nickname: 'Alice',
      isActive: false,
      updatedAt: new Date('2026-07-03T10:00:00.000Z'),
    })).toEqual({
      id: 'user-1',
      email: 'alice@example.com',
      phone: null,
      nickname: 'Alice',
      isActive: false,
      sourceUpdatedAt: '2026-07-03T10:00:00.000Z',
      deletedAt: null,
    });
  });

  it('dispatches a due mirror job to billing and marks it succeeded', async () => {
    const prisma = buildPrisma();
    const billing = buildBilling();
    const service = new UserMirrorOutboxService(prisma as never, billing as never);
    prisma.userMirrorOutbox.findUnique.mockResolvedValue({
      id: 'job-1',
      userId: 'user-1',
      status: 'PENDING',
      attempts: 0,
      maxAttempts: 24,
      payload: {
        id: 'user-1',
        email: 'alice@example.com',
        isActive: false,
        sourceUpdatedAt: '2026-07-03T10:00:00.000Z',
      },
    });
    prisma.userMirrorOutbox.updateMany.mockResolvedValue({ count: 1 });
    prisma.userMirrorOutbox.update.mockResolvedValue({ id: 'job-1', status: 'SUCCEEDED' });
    billing.mirrorUser.mockResolvedValue({ id: 'user-1' });

    await expect(service.processOne('job-1')).resolves.toEqual({
      id: 'job-1',
      status: 'SUCCEEDED',
    });

    expect(billing.mirrorUser).toHaveBeenCalledWith('user-1', {
      id: 'user-1',
      email: 'alice@example.com',
      phone: undefined,
      nickname: undefined,
      isActive: false,
      sourceUpdatedAt: '2026-07-03T10:00:00.000Z',
      deletedAt: undefined,
    });
    expect(prisma.userMirrorOutbox.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({
        status: 'SUCCEEDED',
        processedAt: expect.any(Date),
      }),
    });
  });

  it('preserves a deletion tombstone in the outbox payload', () => {
    const service = new UserMirrorOutboxService(buildPrisma() as never, buildBilling() as never);

    expect(service.buildMirrorPayload({
      id: 'user-1',
      isActive: false,
      updatedAt: new Date('2026-10-12T01:00:00.000Z'),
      deletedAt: new Date('2026-10-12T01:00:00.000Z'),
    })).toMatchObject({
      id: 'user-1',
      isActive: false,
      sourceUpdatedAt: '2026-10-12T01:00:00.000Z',
      deletedAt: '2026-10-12T01:00:00.000Z',
    });
  });
});
