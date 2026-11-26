import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, PortalAnnouncement } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AnnouncementAudienceService } from './announcement-audience.service';
import { AnnouncementEvents } from './announcement-events.service';

type Tx = Prisma.TransactionClient;
export type PortalAnnouncementView = {
  id: string;
  revision: string;
  title: string;
  content: string;
  type: string;
  targetAudience: string;
  isImportant: boolean;
  publishedAt: string;
  updatedAt: string;
  read: boolean;
  expired: boolean;
  withdrawn: boolean;
};
export type PortalAnnouncementList = {
  items: PortalAnnouncementView[];
  unreadCount: number;
  banner: PortalAnnouncementView | null;
};
export const isImportantAnnouncementType = (type: string) =>
  ['important', 'warning', 'maintenance'].includes(type);
export function isAnnouncementCurrentlyVisible(
  row: { isActive: boolean; startAt: Date | null; endAt: Date | null },
  now = new Date(),
) {
  return (
    row.isActive &&
    (!row.startAt || row.startAt <= now) &&
    (!row.endAt || row.endAt > now)
  );
}
export function isAnnouncementRetained(
  row: { isActive: boolean; startAt: Date | null },
  _read: boolean,
  now = new Date(),
) {
  return row.isActive && (!row.startAt || row.startAt <= now);
}
const isUuid = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
function date(value: unknown, optional = false): Date | null {
  if (optional && (value == null || value === '')) return null;
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    Number.isNaN(Date.parse(value))
  )
    throw new BadRequestException('公告日期不合法');
  return new Date(value);
}

@Injectable()
export class AnnouncementService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AnnouncementService.name);
  private timer?: NodeJS.Timeout;
  private reconciling?: Promise<void>;
  private lastReconcile = 0;
  constructor(
    private readonly prisma: PrismaService,
    private readonly audience: AnnouncementAudienceService,
    private readonly events: AnnouncementEvents,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      void this.reconcile().catch(() =>
        this.logger.warn('公告受众补偿失败，将重试'),
      );
    }, 15_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // 同一把事务锁序列化同步、投递与已读写入，避免编辑重置被旧请求覆盖。
  private async locked<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(20810, 22)`;
        return fn(tx);
      },
      { timeout: 30_000 },
    );
  }

  async replaceAll(body: {
    items?: unknown;
    version?: unknown;
    validateOnly?: boolean;
  }) {
    if (!body || !Array.isArray(body.items) || body.items.length > 1000)
      throw new BadRequestException('items 必须是数组，最多 1000 条');
    if (!Number.isSafeInteger(body.version) || Number(body.version) < 1)
      throw new BadRequestException('同步 version 不合法');
    if (
      body.validateOnly !== undefined &&
      typeof body.validateOnly !== 'boolean'
    )
      throw new BadRequestException('validateOnly 必须是布尔值');
    const snapshots = body.items.map((item) => this.parseSnapshot(item));
    const ids = snapshots.map((s) => s.id);
    if (new Set(ids).size !== ids.length)
      throw new BadRequestException('公告 id 重复');
    const recipients = await this.audience.resolve(
      body.validateOnly
        ? snapshots
        : snapshots.filter((s) => isAnnouncementCurrentlyVisible(s)),
    );
    if (body.validateOnly) return { count: snapshots.length, applied: false };
    const applied = await this.locked(async (tx) => {
      const state = await tx.portalAnnouncementSyncState.findUnique({
        where: { id: 1 },
      });
      if (state && state.version > Number(body.version)) return false;
      for (const row of snapshots) {
        const previous = await tx.portalAnnouncement.findUnique({
          where: { id: row.id },
        });
        if (previous && previous.revision !== row.revision) {
          await tx.portalAnnouncementRead.deleteMany({
            where: { announcementId: row.id },
          });
          await tx.portalAnnouncementDelivery.deleteMany({
            where: { announcementId: row.id },
          });
        }
        await tx.portalAnnouncement.upsert({
          where: { id: row.id },
          create: row,
          update: row,
        });
        await this.deliver(tx, row.id, recipients.get(row.id) ?? []);
      }
      await tx.portalAnnouncement.deleteMany({ where: { id: { notIn: ids } } });
      await tx.portalAnnouncementSyncState.upsert({
        where: { id: 1 },
        create: { id: 1, version: Number(body.version) },
        update: { version: Number(body.version) },
      });
      return true;
    });
    if (applied) await this.events.notify();
    return { count: snapshots.length, applied };
  }

  private async deliver(tx: Tx, announcementId: string, userIds: string[]) {
    let count = 0;
    for (let i = 0; i < userIds.length; i += 500) {
      const result = await tx.portalAnnouncementDelivery.createMany({
        data: userIds
          .slice(i, i + 500)
          .map((userId) => ({ userId, announcementId })),
        skipDuplicates: true,
      });
      count += result.count;
    }
    return count;
  }

  // 覆盖定时生效和新注册账号；已成功投递的历史不会因身份变化而消失。
  async reconcile(): Promise<void> {
    if (this.reconciling) return this.reconciling;
    this.reconciling = (async () => {
      const rows = await this.prisma.portalAnnouncement.findMany({
        where: { isActive: true },
      });
      const active = rows.filter((r) => isAnnouncementCurrentlyVisible(r));
      const recipients = active.length
        ? await this.audience.resolve(active)
        : new Map<string, string[]>();
      await this.locked(async (tx) => {
        for (const row of active) {
          const current = await tx.portalAnnouncement.findUnique({
            where: { id: row.id },
          });
          if (
            current?.revision === row.revision &&
            isAnnouncementCurrentlyVisible(current)
          ) {
            await this.deliver(tx, row.id, recipients.get(row.id) ?? []);
          }
        }
      });
      this.lastReconcile = Date.now();
      await this.events.notify();
    })().finally(() => {
      this.reconciling = undefined;
    });
    return this.reconciling;
  }

  private async views(
    tx: Tx,
    userId: string,
  ): Promise<PortalAnnouncementView[]> {
    const rows = await tx.portalAnnouncement.findMany({
      where: { isActive: true, deliveries: { some: { userId } } },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      include: { reads: { where: { userId }, select: { userId: true } } },
    });
    const now = new Date();
    return rows
      .filter((r) => isAnnouncementRetained(r, r.reads.length > 0, now))
      .map((row) => ({
        id: row.id,
        revision: row.revision,
        title: row.title,
        content: row.content,
        type: row.type,
        targetAudience: row.targetAudience,
        isImportant: isImportantAnnouncementType(row.type),
        publishedAt: row.publishedAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        read: row.reads.length > 0,
        expired: Boolean(row.endAt && row.endAt <= now),
        withdrawn: !row.isActive,
      }));
  }

  async listForUser(
    userId: string,
    query: { filter?: string; q?: string } = {},
  ): Promise<PortalAnnouncementList> {
    if (Date.now() - this.lastReconcile > 15_000) {
      // Billing 不可用时仍能读取已投递记录，不把依赖故障误判为免费用户。
      await this.reconcile().catch(() =>
        this.logger.warn('公告新受众投递延迟，保留现有收件箱'),
      );
    }
    const visible = await this.prisma.$transaction(
      (tx) => this.views(tx, userId),
      { isolationLevel: 'RepeatableRead' },
    );
    const unread = visible.filter((r) => !r.read && !r.expired && !r.withdrawn);
    let items =
      query.filter === 'unread'
        ? unread
        : query.filter === 'important'
          ? visible.filter((r) => r.isImportant)
          : visible;
    const keyword = query.q?.trim().toLowerCase();
    if (keyword)
      items = items.filter((r) =>
        `${r.title}\n${r.content}`.toLowerCase().includes(keyword),
      );
    return {
      items,
      unreadCount: unread.length,
      banner: unread.find((r) => r.isImportant) ?? null,
    };
  }

  async getForUser(userId: string, id: string) {
    const { items } = await this.listForUser(userId);
    const row = items.find((r) => r.id === id);
    if (!row) throw new NotFoundException('公告不存在');
    return row;
  }

  async markRead(
    userId: string,
    id: string,
    revision?: string,
    opened = false,
  ) {
    await this.locked(async (tx) => {
      const row = (await this.views(tx, userId)).find((r) => r.id === id);
      if (!row) throw new NotFoundException('公告不存在');
      if (revision && revision !== row.revision)
        throw new ConflictException('公告已更新，请刷新后重试');
      await tx.portalAnnouncementRead.upsert({
        where: { userId_announcementId: { userId, announcementId: id } },
        create: { userId, announcementId: id },
        update: {},
      });
      if (opened)
        await tx.portalAnnouncementOpen.create({
          data: { userId, announcementId: id },
        });
    });
    await this.events.notify(userId);
    return this.listForUser(userId);
  }

  async markAllRead(
    userId: string,
    requested?: Array<{ id: string; revision: string }>,
  ) {
    await this.locked(async (tx) => {
      const rows = (await this.views(tx, userId)).filter(
        (r) =>
          !r.read &&
          !r.expired &&
          !r.withdrawn &&
          (!requested ||
            requested.some((s) => s.id === r.id && s.revision === r.revision)),
      );
      if (rows.length)
        await tx.portalAnnouncementRead.createMany({
          data: rows.map((r) => ({ userId, announcementId: r.id })),
          skipDuplicates: true,
        });
    });
    await this.events.notify(userId);
    return this.listForUser(userId);
  }

  async readCounts(announcementIds: string[]) {
    const ids = [...new Set(announcementIds.filter(isUuid))];
    if (!ids.length) return { items: [] };
    const where = { announcementId: { in: ids } };
    return this.prisma.$transaction(
      async (tx) => {
        const reads = await tx.portalAnnouncementRead.groupBy({
          by: ['announcementId'],
          where,
          _count: { _all: true },
        });
        const delivered = await tx.portalAnnouncementDelivery.groupBy({
          by: ['announcementId'],
          where,
          _count: { _all: true },
        });
        const opens = await tx.portalAnnouncementOpen.groupBy({
          by: ['announcementId'],
          where: {
            ...where,
            openedAt: { gte: new Date(Date.now() - 30 * 86_400_000) },
          },
          _count: { _all: true },
        });
        const count = (
          rows: Array<{ announcementId: string; _count: { _all: number } }>,
          id: string,
        ) => rows.find((r) => r.announcementId === id)?._count._all ?? 0;
        return {
          items: ids.map((id) => ({
            id,
            readCount: count(reads, id),
            deliveredCount: count(delivered, id),
            clickCount30: count(opens, id),
          })),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private parseSnapshot(raw: unknown): PortalAnnouncement {
    if (!raw || typeof raw !== 'object')
      throw new BadRequestException('公告快照不合法');
    const r = raw as Record<string, unknown>;
    if (
      typeof r.id !== 'string' ||
      !isUuid(r.id) ||
      typeof r.revision !== 'string' ||
      !isUuid(r.revision)
    )
      throw new BadRequestException('公告 id/revision 不合法');
    if (
      r.title != null &&
      (typeof r.title !== 'string' || r.title.length > 200)
    )
      throw new BadRequestException('标题最长 200 字');
    if (
      typeof r.content !== 'string' ||
      !r.content.trim() ||
      r.content.length > 20_000
    )
      throw new BadRequestException('正文必填，最长 20000 字');
    if (
      !['normal', 'important'].includes(String(r.type)) ||
      !['all', 'free', 'plan', 'api'].includes(String(r.targetAudience))
    )
      throw new BadRequestException('公告类型/受众不合法');
    if (
      typeof r.isActive !== 'boolean' ||
      (r.segmentId != null &&
        (typeof r.segmentId !== 'string' || !isUuid(r.segmentId)))
    )
      throw new BadRequestException('公告状态/分群不合法');
    const startAt = date(r.startAt, true);
    const endAt = date(r.endAt, true);
    if (startAt && endAt && startAt >= endAt)
      throw new BadRequestException('结束时间必须晚于开始时间');
    return {
      id: r.id,
      revision: r.revision,
      segmentId: (r.segmentId as string) || null,
      title: String(r.title ?? '').trim(),
      content: r.content,
      type: String(r.type),
      targetAudience: String(r.targetAudience),
      isActive: r.isActive,
      startAt,
      endAt,
      publishedAt: date(r.publishedAt)!,
      updatedAt: date(r.updatedAt)!,
    };
  }
}
