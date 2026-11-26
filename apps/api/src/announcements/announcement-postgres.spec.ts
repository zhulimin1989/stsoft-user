import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { AnnouncementService } from './announcement.service';
import { AnnouncementAudienceService } from './announcement-audience.service';

// 必须显式提供独立测试库；本文件绝不读取应用的 DATABASE_URL。
const url = process.env.TEST_ANNOUNCEMENTS_DATABASE_URL;
const suite = url ? describe : describe.skip;
suite('announcement lifecycle on PostgreSQL', () => {
  const db = new PrismaClient({
    datasources: { db: { url: url || 'postgresql://unused' } },
  });
  const users = [randomUUID(), randomUUID()];
  const notify = jest.fn(async () => undefined);
  const audience = {
    resolve: jest.fn(
      async (rows: Array<{ id: string }>) =>
        new Map(rows.map((r) => [r.id, users])),
    ),
  };
  const service = new AnnouncementService(
    db as never,
    audience as never,
    { notify } as never,
  );
  const snapshot = (overrides: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    revision: randomUUID(),
    title: '',
    content: '**公告正文**',
    type: 'important',
    targetAudience: 'all',
    segmentId: null,
    isActive: true,
    startAt: null,
    endAt: null,
    publishedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  });
  beforeAll(async () => {
    await db.user.createMany({
      data: users.map((id) => ({ id, password: 'test-only-unused' })),
    });
  });
  beforeEach(async () => {
    await db.portalAnnouncement.deleteMany();
    await db.portalAnnouncementSyncState.deleteMany();
    (service as unknown as { lastReconcile: number }).lastReconcile =
      Date.now();
    notify.mockClear();
  });
  afterAll(async () => {
    await db.portalAnnouncement.deleteMany();
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  });

  it('delivers, counts repeated detail opens, preserves manual sync and resets reads on edit', async () => {
    const row = snapshot();
    await service.replaceAll({ items: [row], version: 1 });
    expect((await service.listForUser(users[0])).unreadCount).toBe(1);
    await service.markRead(users[0], row.id, row.revision, true);
    await service.markRead(users[0], row.id, row.revision, true);
    expect((await service.readCounts([row.id])).items[0]).toMatchObject({
      readCount: 1,
      deliveredCount: 2,
      clickCount30: 2,
    });
    await service.replaceAll({ items: [row], version: 1 });
    expect((await service.listForUser(users[0])).unreadCount).toBe(0);
    const edited = { ...row, revision: randomUUID(), content: '修改后的正文' };
    await service.replaceAll({ items: [edited], version: 2 });
    expect((await service.listForUser(users[0])).banner?.content).toBe(
      '修改后的正文',
    );
    await expect(
      service.markRead(users[0], row.id, row.revision, true),
    ).rejects.toThrow('公告已更新');
    expect((await service.readCounts([row.id])).items[0]).toMatchObject({
      readCount: 0,
      deliveredCount: 2,
      clickCount30: 2,
    });
  });
  it('hides withdrawn notices from every reader and direct detail while retaining statistics', async () => {
    const row = snapshot();
    await service.replaceAll({ items: [row], version: 1 });
    await service.markRead(users[0], row.id, row.revision);
    await service.replaceAll({
      items: [{ ...row, isActive: false }],
      version: 2,
    });
    expect((await service.listForUser(users[0])).items).toHaveLength(0);
    for (const user of users) {
      for (const filter of ['all', 'important', 'unread']) {
        const result = await service.listForUser(user, { filter });
        expect(result.items).toHaveLength(0);
        expect(result.unreadCount).toBe(0);
        expect(result.banner).toBeNull();
      }
      await expect(service.getForUser(user, row.id)).rejects.toThrow('公告不存在');
      await expect(service.markRead(user, row.id)).rejects.toThrow('公告不存在');
    }
    expect((await service.readCounts([row.id])).items[0]).toMatchObject({ readCount: 1, deliveredCount: 2 });
    expect((await service.listForUser(users[1])).items).toHaveLength(0);
    await expect(service.markRead(users[1], row.id)).rejects.toThrow(
      '公告不存在',
    );
    await service.replaceAll({
      items: [{ ...row, endAt: new Date(Date.now() - 1000).toISOString() }],
      version: 3,
    });
    expect((await service.listForUser(users[1])).items[0]).toMatchObject({
      read: false,
      expired: true,
    });
    expect(
      (await service.listForUser(users[1], { filter: 'unread' })).items,
    ).toHaveLength(0);
    await service.replaceAll({ items: [], version: 4 });
    expect(
      (await service.replaceAll({ items: [row], version: 1 })).applied,
    ).toBe(false);
    expect(await db.portalAnnouncementDelivery.count()).toBe(0);
    expect(await db.portalAnnouncementRead.count()).toBe(0);
  });
  it('marks only visible supplied revisions and never logs banner-close or all-read as clicks', async () => {
    const a = snapshot(),
      b = snapshot();
    await service.replaceAll({ items: [a, b], version: 1 });
    await service.markAllRead(users[0], [{ id: a.id, revision: 'stale' }]);
    expect((await service.listForUser(users[0])).unreadCount).toBe(2);
    await service.markAllRead(users[0], [{ id: a.id, revision: a.revision }]);
    expect((await service.listForUser(users[0])).unreadCount).toBe(1);
    await service.markRead(users[0], b.id, b.revision);
    expect(await db.portalAnnouncementOpen.count()).toBe(0);
    expect(notify).toHaveBeenCalledWith(users[0]);
  });
  it('delivers scheduled notices only when effective, including newly registered recipients', async () => {
    const row = snapshot({
      startAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await service.replaceAll({ items: [row], version: 1 });
    expect((await service.listForUser(users[0])).items).toHaveLength(0);
    await db.portalAnnouncement.update({
      where: { id: row.id },
      data: { startAt: new Date(Date.now() - 1000) },
    });
    await service.reconcile();
    expect((await service.listForUser(users[0])).unreadCount).toBe(1);
  });
  it('normalizes identity across all active workspaces: plan > API > free; fails closed on Billing failure', async () => {
    const tenant = await db.tenant.create({
      data: {
        name: '公告身份测试',
        ownerUserId: users[0],
        members: { create: users.map((userId) => ({ userId })) },
      },
    });
    await db.apiKey.create({
      data: {
        userId: users[0],
        tenantId: tenant.id,
        name: 'test',
        prefix: 'test',
        keyHash: randomUUID(),
        provisioningStatus: 'ACTIVE',
      },
    });
    const billing = {
      request: jest.fn(async () => ({
        planUserIds: [users[0]],
        planTenantIds: [],
        segments: [{ id: 'segment', userIds: users }],
      })),
    };
    const resolver = new AnnouncementAudienceService(
      db as never,
      billing as never,
    );
    const rows = [
      { id: 'p', targetAudience: 'plan', segmentId: null },
      { id: 'a', targetAudience: 'api', segmentId: null },
      { id: 'f', targetAudience: 'free', segmentId: 'segment' },
    ];
    const recipients = await resolver.resolve(rows);
    expect(recipients.get('p')).toContain(users[0]);
    expect(recipients.get('a')).toEqual([users[1]]);
    expect(recipients.get('f')).toEqual(users);
    billing.request.mockRejectedValueOnce(
      new Error('billing offline') as never,
    );
    await expect(resolver.resolve(rows)).rejects.toThrow('billing offline');
    await db.apiKey.deleteMany({ where: { tenantId: tenant.id } });
    await db.tenant.delete({ where: { id: tenant.id } });
  });
});
