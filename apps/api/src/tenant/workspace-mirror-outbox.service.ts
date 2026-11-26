import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, WorkspaceMirrorOutbox } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  BillingProvisioningClient,
} from '../billing/billing-provisioning.client';
import {
  BillingEnterpriseOwnerTransferRequest,
  BillingWorkspaceMirrorRequest,
} from '../billing/billing-internal.client';
import { PrismaService } from '../prisma/prisma.service';

export type WorkspaceMirrorEventType =
  | 'workspace_member.updated'
  | 'workspace_member.removed'
  | 'workspace_member.mirrored'
  | 'workspace.owner.transferred';

export type WorkspaceMirrorOutboxCreateData = {
  tenantId: string;
  userId: string;
  eventType: WorkspaceMirrorEventType;
  idempotencyKey: string;
  payload: Prisma.InputJsonValue;
  maxAttempts: number;
};

const CLAIMABLE_STATUSES = ['PENDING', 'FAILED'] as const;
const EXHAUSTED_STATUS = 'EXHAUSTED';
const DEFAULT_STALE_PROCESSING_LOCK_MS = 5 * 60_000;
const DEFAULT_MAX_ATTEMPTS = 24;

@Injectable()
export class WorkspaceMirrorOutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkspaceMirrorOutboxService.name);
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
          `workspace mirror worker failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, this.workerIntervalMs());
    this.interval.unref();
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval);
  }

  buildCreateData(
    payload: BillingWorkspaceMirrorRequest,
    eventType: WorkspaceMirrorEventType = 'workspace_member.mirrored',
  ): WorkspaceMirrorOutboxCreateData {
    const tenantId = this.requireString(payload.tenant?.id, 'tenant.id');
    const userId = this.requireString(
      payload.membership?.userId ?? payload.user?.id,
      'membership.userId',
    );
    return {
      tenantId,
      userId,
      eventType,
      idempotencyKey: `${eventType}:${tenantId}:${userId}:${randomUUID()}`,
      payload: payload as unknown as Prisma.InputJsonValue,
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
    };
  }

  buildEnterpriseOwnerTransferCreateData(
    billingAccountId: string,
    payload: BillingEnterpriseOwnerTransferRequest,
  ): WorkspaceMirrorOutboxCreateData {
    const normalizedAccountId = this.requireString(billingAccountId, 'billingAccountId');
    const tenantId = this.requireString(payload.tenantId, 'tenantId');
    const newOwnerUserId = this.requireString(payload.newOwner?.id, 'newOwner.id');
    const previousOwnerUserId = this.requireString(
      payload.previousOwnerUserId,
      'previousOwnerUserId',
    );
    const eventType: WorkspaceMirrorEventType = 'workspace.owner.transferred';
    return {
      tenantId,
      userId: newOwnerUserId,
      eventType,
      // 同一企业可能经过多次合法的 owner 往返转让；幂等由同一 outbox 行的重试保证，
      // 这里保留事件实例 UUID，避免未来再次 old -> new 时撞上历史唯一键。
      idempotencyKey:
        `${eventType}:${tenantId}:${previousOwnerUserId}:${newOwnerUserId}:${randomUUID()}`,
      payload: {
        billingAccountId: normalizedAccountId,
        ...payload,
      } as unknown as Prisma.InputJsonValue,
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
    };
  }

  async enqueueWithTx(
    tx: Prisma.TransactionClient,
    payload: BillingWorkspaceMirrorRequest,
    eventType: WorkspaceMirrorEventType = 'workspace_member.mirrored',
  ) {
    return tx.workspaceMirrorOutbox.create({
      data: this.buildCreateData(payload, eventType),
    });
  }

  async enqueue(
    payload: BillingWorkspaceMirrorRequest,
    eventType: WorkspaceMirrorEventType = 'workspace_member.mirrored',
  ) {
    return this.prisma.workspaceMirrorOutbox.create({
      data: this.buildCreateData(payload, eventType),
    });
  }

  async processDue(limit = 20): Promise<{ processed: number; succeeded: number; failed: number }> {
    const now = new Date();
    const staleBefore = this.staleProcessingLockedBefore(now);
    const jobs = await this.prisma.workspaceMirrorOutbox.findMany({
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
      orderBy: [{ tenantId: 'asc' }, { userId: 'asc' }, { createdAt: 'asc' }],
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
          job.tenantId,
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
    const job = await this.prisma.workspaceMirrorOutbox.findUnique({ where: { id } });
    if (!job || job.status === 'SUCCEEDED' || job.status === EXHAUSTED_STATUS) return job;
    if (job.attempts >= job.maxAttempts) {
      return this.markExhausted(
        job.id,
        job.tenantId,
        job.userId,
        job.lastError ?? 'max attempts exhausted before claim',
      );
    }
    if (await this.hasUnfinishedEarlierJob(job)) return job;

    const now = new Date();
    const staleBefore = this.staleProcessingLockedBefore(now);
    const claimed = await this.prisma.workspaceMirrorOutbox.updateMany({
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
      return this.prisma.workspaceMirrorOutbox.findUnique({ where: { id } });
    }

    try {
      await this.dispatch(job.eventType, job.payload);
      return this.recordSucceeded(job.id);
    } catch (err) {
      return this.recordFailed(
        job.id,
        job.tenantId,
        job.userId,
        job.attempts,
        job.maxAttempts,
        err,
      );
    }
  }

  private async hasUnfinishedEarlierJob(job: WorkspaceMirrorOutbox): Promise<boolean> {
    const earlier = await this.prisma.workspaceMirrorOutbox.findFirst({
      where: {
        tenantId: job.tenantId,
        status: { not: 'SUCCEEDED' },
        OR: [
          { createdAt: { lt: job.createdAt } },
          { createdAt: job.createdAt, id: { lt: job.id } },
        ],
      },
      select: { id: true, attempts: true, maxAttempts: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return !!earlier && earlier.attempts < earlier.maxAttempts;
  }

  private async dispatch(eventType: string, payload: Prisma.JsonValue) {
    if (eventType === 'workspace.owner.transferred') {
      const parsed = this.payloadEnterpriseOwnerTransferRequest(
        this.objectPayload(payload),
      );
      await this.billingProvisioning.transferEnterpriseOwner(
        parsed.billingAccountId,
        parsed.body,
      );
      return;
    }
    await this.billingProvisioning.mirrorWorkspace(
      this.payloadWorkspaceMirrorRequest(this.objectPayload(payload)),
    );
  }

  private payloadEnterpriseOwnerTransferRequest(payload: Record<string, unknown>): {
    billingAccountId: string;
    body: BillingEnterpriseOwnerTransferRequest;
  } {
    const newOwner = this.objectPayload(payload.newOwner);
    const newOwnerId = this.requireString(newOwner.id, 'newOwner.id');
    return {
      billingAccountId: this.requireString(payload.billingAccountId, 'billingAccountId'),
      body: {
        tenantId: this.requireString(payload.tenantId, 'tenantId'),
        previousOwnerUserId: this.requireString(
          payload.previousOwnerUserId,
          'previousOwnerUserId',
        ),
        newOwner: {
          id: newOwnerId,
          email: this.optionalStringOrNull(newOwner.email),
          phone: this.optionalStringOrNull(newOwner.phone),
          nickname: this.optionalStringOrNull(newOwner.nickname),
          isActive:
            typeof newOwner.isActive === 'boolean'
              ? newOwner.isActive
              : newOwner.isActive === null
                ? null
                : undefined,
          sourceUpdatedAt: this.optionalStringOrNull(newOwner.sourceUpdatedAt),
        },
      },
    };
  }

  private async recordSucceeded(id: string) {
    return this.prisma.workspaceMirrorOutbox.update({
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
    tenantId: string,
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
        `Workspace mirror outbox exhausted job=${id} tenant=${tenantId} user=${userId} attempts=${nextAttempts}/${maxAttempts}: ${message}`,
      );
    }
    return this.prisma.workspaceMirrorOutbox.update({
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

  private async markExhausted(id: string, tenantId: string, userId: string, message: string) {
    this.logger.error(`Workspace mirror outbox exhausted job=${id} tenant=${tenantId} user=${userId}: ${message}`);
    return this.prisma.workspaceMirrorOutbox.update({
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

  private payloadWorkspaceMirrorRequest(
    payload: Record<string, unknown>,
  ): BillingWorkspaceMirrorRequest {
    const user = this.objectPayload(payload.user as Prisma.JsonValue);
    const tenant = this.objectPayload(payload.tenant as Prisma.JsonValue);
    const membership = this.objectPayload(payload.membership as Prisma.JsonValue);
    const userId = this.requireString(
      membership.userId ?? user.id,
      'membership.userId',
    );
    return {
      user: {
        id: this.requireString(user.id ?? userId, 'user.id'),
        email: this.optionalStringOrNull(user.email),
        phone: this.optionalStringOrNull(user.phone),
        nickname: this.optionalStringOrNull(user.nickname),
        isActive: typeof user.isActive === 'boolean' ? user.isActive : user.isActive === null ? null : undefined,
        sourceUpdatedAt: this.optionalStringOrNull(user.sourceUpdatedAt),
      },
      tenant: {
        id: this.requireString(tenant.id, 'tenant.id'),
        name: this.requireString(tenant.name, 'tenant.name'),
        slug: this.optionalStringOrNull(tenant.slug),
        type: this.optionalStringOrNull(tenant.type),
        status: this.optionalStringOrNull(tenant.status),
        ownerUserId: this.optionalStringOrNull(tenant.ownerUserId),
      },
      membership: {
        userId,
        role: this.optionalStringOrNull(membership.role),
        status: this.optionalStringOrNull(membership.status),
      },
    };
  }

  private objectPayload(payload: Prisma.JsonValue | unknown): Record<string, unknown> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
    return payload as Record<string, unknown>;
  }

  private requireString(value: unknown, field: string): string {
    if (typeof value === 'string' && value.trim()) return value.trim();
    throw new Error(`workspace mirror payload missing ${field}`);
  }

  private optionalStringOrNull(value: unknown): string | null | undefined {
    if (typeof value === 'string') return value;
    if (value === null) return null;
    return undefined;
  }

  private staleProcessingLockedBefore(now: Date): Date {
    return new Date(now.getTime() - this.staleProcessingLockMs());
  }

  private staleProcessingLockMs(): number {
    const value = Number(this.config?.get<string | number>('WORKSPACE_MIRROR_STALE_LOCK_MS') ?? DEFAULT_STALE_PROCESSING_LOCK_MS);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : DEFAULT_STALE_PROCESSING_LOCK_MS;
  }

  private nextRunAt(attempts: number): Date {
    const delayMs = Math.min(10 * 60_000, 1000 * 2 ** Math.max(0, attempts - 1));
    return new Date(Date.now() + delayMs);
  }

  private workerEnabled(): boolean {
    return this.config?.get<string>('WORKSPACE_MIRROR_WORKER_ENABLED') !== 'false';
  }

  private workerIntervalMs(): number {
    const value = Number(this.config?.get<string | number>('WORKSPACE_MIRROR_WORKER_INTERVAL_MS') ?? 5000);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 5000;
  }

  private workerBatchSize(): number {
    const value = Number(this.config?.get<string | number>('WORKSPACE_MIRROR_WORKER_BATCH_SIZE') ?? 20);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 20;
  }

  private candidateLimit(limit: number): number {
    return Math.min(Math.max(limit * 5, limit + 20), 500);
  }
}
