import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  BillingProvisioningClient,
  type BillingUserSnapshot,
} from '../billing/billing-provisioning.client';
import { PrismaService } from '../prisma/prisma.service';

const CLAIMABLE_STATUSES = ['PENDING', 'FAILED'] as const;
const EXHAUSTED_STATUS = 'EXHAUSTED';
const DEFAULT_STALE_PROCESSING_LOCK_MS = 5 * 60_000;
const DEFAULT_MAX_ATTEMPTS = 24;

type MirrorableUser = {
  id: string;
  email?: string | null;
  phone?: string | null;
  nickname?: string | null;
  isActive?: boolean | null;
  updatedAt?: Date | string | null;
  deletedAt?: Date | string | null;
};

@Injectable()
export class UserMirrorOutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UserMirrorOutboxService.name);
  private readonly workerId = `${process.pid}:${randomUUID()}`;
  private interval: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly billingProvisioning: BillingProvisioningClient,
    @Optional() private readonly config?: ConfigService,
  ) {}

  onModuleInit() {
    if (!this.workerEnabled()) return;
    this.interval = setInterval(() => {
      this.processDue(this.workerBatchSize()).catch((err) => {
        this.logger.error(
          `user mirror worker failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, this.workerIntervalMs());
    this.interval.unref();
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval);
  }

  async enqueueWithTx(
    tx: Prisma.TransactionClient,
    user: MirrorableUser,
    eventType = 'user.updated',
  ) {
    const payload = this.buildMirrorPayload(user);
    const sourceUpdatedAt = this.parseOptionalDate(payload.sourceUpdatedAt);
    return tx.userMirrorOutbox.create({
      data: {
        userId: user.id,
        eventType,
        idempotencyKey: `${eventType}:${user.id}:${sourceUpdatedAt?.toISOString() ?? 'unknown'}:${randomUUID()}`,
        payload: payload as Prisma.InputJsonValue,
        sourceUpdatedAt,
        maxAttempts: DEFAULT_MAX_ATTEMPTS,
      },
    });
  }

  buildMirrorPayload(user: MirrorableUser): BillingUserSnapshot & { id: string } {
    const sourceUpdatedAt = this.parseOptionalDate(user.updatedAt);
    return {
      id: user.id,
      email: user.email ?? null,
      phone: user.phone ?? null,
      nickname: user.nickname ?? null,
      isActive: user.isActive ?? true,
      sourceUpdatedAt: sourceUpdatedAt?.toISOString() ?? null,
      deletedAt: this.parseOptionalDate(user.deletedAt)?.toISOString() ?? null,
    };
  }

  async processDue(limit = 20): Promise<{ processed: number; succeeded: number; failed: number }> {
    const now = new Date();
    const staleBefore = this.staleProcessingLockedBefore(now);
    const jobs = await this.prisma.userMirrorOutbox.findMany({
      where: {
        OR: [
          {
            status: { in: [...CLAIMABLE_STATUSES] },
            nextRunAt: { lte: now },
          },
          {
            status: 'PROCESSING',
            lockedAt: { lt: staleBefore },
          },
        ],
      },
      orderBy: [{ sourceUpdatedAt: 'asc' }, { createdAt: 'asc' }],
      take: this.candidateLimit(limit),
    });

    let processed = 0;
    let succeeded = 0;
    let failed = 0;
    for (const job of jobs) {
      if (processed >= limit) break;
      if (job.attempts >= job.maxAttempts) {
        await this.markExhausted(
          job.id,
          job.userId,
          job.lastError ?? 'max attempts exhausted before claim',
        );
        continue;
      }
      const next = await this.processOne(job.id);
      if (!next) continue;
      processed += 1;
      if (next.status === 'SUCCEEDED') succeeded += 1;
      if (next.status === 'FAILED' || next.status === EXHAUSTED_STATUS) failed += 1;
    }
    return { processed, succeeded, failed };
  }

  async processOne(id: string) {
    const job = await this.prisma.userMirrorOutbox.findUnique({ where: { id } });
    if (!job || job.status === 'SUCCEEDED' || job.status === EXHAUSTED_STATUS) return job;
    if (job.attempts >= job.maxAttempts) {
      return this.markExhausted(
        job.id,
        job.userId,
        job.lastError ?? 'max attempts exhausted before claim',
      );
    }

    const now = new Date();
    const staleBefore = this.staleProcessingLockedBefore(now);
    const claimed = await this.prisma.userMirrorOutbox.updateMany({
      where: {
        id,
        attempts: { lt: job.maxAttempts },
        OR: [
          {
            status: { in: [...CLAIMABLE_STATUSES] },
            nextRunAt: { lte: now },
          },
          {
            status: 'PROCESSING',
            lockedAt: { lt: staleBefore },
          },
        ],
      },
      data: {
        status: 'PROCESSING',
        lockedAt: now,
        claimedBy: this.workerId,
      },
    });
    if (claimed.count === 0) {
      return this.prisma.userMirrorOutbox.findUnique({ where: { id } });
    }

    try {
      await this.dispatch(job.userId, job.payload);
      return this.recordSucceeded(job.id);
    } catch (err) {
      return this.recordFailed(job.id, job.userId, job.attempts, job.maxAttempts, err);
    }
  }

  private async dispatch(userId: string, payload: Prisma.JsonValue) {
    const user = this.payloadUserSnapshot(userId, this.objectPayload(payload));
    await this.billingProvisioning.mirrorUser(userId, user);
  }

  private async recordSucceeded(id: string) {
    return this.prisma.userMirrorOutbox.update({
      where: { id },
      data: {
        status: 'SUCCEEDED',
        lockedAt: null,
        claimedBy: null,
        lastError: null,
        processedAt: new Date(),
      },
    });
  }

  private async recordFailed(
    id: string,
    userId: string,
    attempts: number,
    maxAttempts: number,
    err: unknown,
  ) {
    const nextAttempts = attempts + 1;
    const exhausted = nextAttempts >= maxAttempts;
    const message = err instanceof Error ? err.message : String(err);
    if (exhausted) {
      this.logger.error(
        `User mirror outbox exhausted job=${id} user=${userId} attempts=${nextAttempts}/${maxAttempts}: ${message}`,
      );
    }
    return this.prisma.userMirrorOutbox.update({
      where: { id },
      data: {
        status: exhausted ? EXHAUSTED_STATUS : 'PENDING',
        attempts: nextAttempts,
        lockedAt: null,
        claimedBy: null,
        lastError: message,
        nextRunAt: exhausted ? new Date() : this.nextRunAt(nextAttempts),
        processedAt: exhausted ? new Date() : null,
      },
    });
  }

  private async markExhausted(id: string, userId: string, message: string) {
    this.logger.error(`User mirror outbox exhausted job=${id} user=${userId}: ${message}`);
    return this.prisma.userMirrorOutbox.update({
      where: { id },
      data: {
        status: EXHAUSTED_STATUS,
        lockedAt: null,
        claimedBy: null,
        lastError: message,
        processedAt: new Date(),
      },
    });
  }

  private payloadUserSnapshot(
    fallbackUserId: string,
    payload: Record<string, unknown>,
  ): BillingUserSnapshot {
    const id = typeof payload.id === 'string' && payload.id.trim()
      ? payload.id.trim()
      : fallbackUserId;
    return {
      id,
      email: typeof payload.email === 'string' ? payload.email : payload.email === null ? null : undefined,
      phone: typeof payload.phone === 'string' ? payload.phone : payload.phone === null ? null : undefined,
      nickname: typeof payload.nickname === 'string' ? payload.nickname : payload.nickname === null ? null : undefined,
      isActive: typeof payload.isActive === 'boolean' ? payload.isActive : payload.isActive === null ? null : undefined,
      sourceUpdatedAt: typeof payload.sourceUpdatedAt === 'string'
        ? payload.sourceUpdatedAt
        : payload.sourceUpdatedAt === null
          ? null
          : undefined,
      deletedAt: typeof payload.deletedAt === 'string'
        ? payload.deletedAt
        : payload.deletedAt === null
          ? null
          : undefined,
    };
  }

  private objectPayload(payload: Prisma.JsonValue): Record<string, unknown> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
    return payload as Record<string, unknown>;
  }

  private parseOptionalDate(value?: string | Date | null): Date | null {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  private staleProcessingLockedBefore(now: Date): Date {
    return new Date(now.getTime() - this.staleProcessingLockMs());
  }

  private staleProcessingLockMs(): number {
    const value = Number(this.config?.get<string | number>('USER_MIRROR_STALE_LOCK_MS') ?? DEFAULT_STALE_PROCESSING_LOCK_MS);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : DEFAULT_STALE_PROCESSING_LOCK_MS;
  }

  private nextRunAt(attempts: number): Date {
    const delayMs = Math.min(10 * 60_000, 1000 * 2 ** Math.max(0, attempts - 1));
    return new Date(Date.now() + delayMs);
  }

  private workerEnabled(): boolean {
    return this.config?.get<string>('USER_MIRROR_WORKER_ENABLED') !== 'false';
  }

  private workerIntervalMs(): number {
    const value = Number(this.config?.get<string | number>('USER_MIRROR_WORKER_INTERVAL_MS') ?? 5000);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 5000;
  }

  private workerBatchSize(): number {
    const value = Number(this.config?.get<string | number>('USER_MIRROR_WORKER_BATCH_SIZE') ?? 20);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 20;
  }

  private candidateLimit(limit: number): number {
    return Math.min(Math.max(limit * 5, limit + 20), 500);
  }
}
