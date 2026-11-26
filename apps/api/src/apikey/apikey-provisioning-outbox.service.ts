import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiKey, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { BillingApiKeyMirrorRequest } from '../billing/billing-internal.client';
import { BillingProvisioningClient } from '../billing/billing-provisioning.client';
import { PrismaService } from '../prisma/prisma.service';
import { buildApiKeyMirrorPayload } from './api-key-provisioning-payload';
import type { MirrorableApiKey } from './api-key-provisioning-payload';

export const API_KEY_PROVISIONING_STATUSES = [
  'PROVISIONING',
  'ACTIVE',
  'SUSPENDED',
  'FAILED',
  'REVOKED',
] as const;

export type ApiKeyProvisioningStatus = typeof API_KEY_PROVISIONING_STATUSES[number];
export type ApiKeyProvisioningEventType =
  | 'api_key.created'
  | 'api_key.updated'
  | 'api_key.revoked';

const CLAIMABLE_STATUSES = ['PENDING', 'FAILED'] as const;
const EXHAUSTED_STATUS = 'EXHAUSTED';
const SUPERSEDED_STATUS = 'SUPERSEDED';
const DEFAULT_STALE_PROCESSING_LOCK_MS = 5 * 60_000;

@Injectable()
export class ApiKeyProvisioningOutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ApiKeyProvisioningOutboxService.name);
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
          `api key provisioning worker failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, this.workerIntervalMs());
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval);
  }

  async enqueueMirror(
    key: MirrorableApiKey,
    eventType: Extract<ApiKeyProvisioningEventType, 'api_key.created' | 'api_key.updated'>,
    billingProductId?: string | null,
  ) {
    return this.enqueue(eventType, key.id, this.buildMirrorPayload(key, billingProductId));
  }

  async enqueueRevoke(key: Pick<ApiKey, 'id'>) {
    return this.enqueue('api_key.revoked', key.id, { id: key.id });
  }

  async processDue(limit = 20): Promise<{ processed: number; succeeded: number; failed: number }> {
    const now = new Date();
    const staleBefore = this.staleProcessingLockedBefore(now);
    const jobs = await this.prisma.apiKeyProvisioningOutbox.findMany({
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
      orderBy: [{ apiKeyId: 'asc' }, { sequence: 'asc' }, { nextRunAt: 'asc' }],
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
          job.apiKeyId,
          job.sequence,
          job.lastError ?? 'max attempts exhausted before claim',
        );
        continue;
      }
      const next = await this.processOne(job.id);
      if (!next) continue;
      processed += 1;
      if (next.status === 'SUCCEEDED' || next.status === SUPERSEDED_STATUS) succeeded += 1;
      if (next.status === 'FAILED' || next.status === EXHAUSTED_STATUS) failed += 1;
    }
    return { processed, succeeded, failed };
  }

  async processOne(id: string) {
    const job = await this.prisma.apiKeyProvisioningOutbox.findUnique({ where: { id } });
    if (
      !job
      || job.status === 'SUCCEEDED'
      || job.status === EXHAUSTED_STATUS
      || job.status === SUPERSEDED_STATUS
    ) return job;
    if (job.attempts >= job.maxAttempts) {
      return this.markExhausted(
        job.id,
        job.apiKeyId,
        job.sequence,
        job.lastError ?? 'max attempts exhausted before claim',
      );
    }
    if (await this.hasUnfinishedEarlierJob(job.apiKeyId, job.sequence)) return job;

    const now = new Date();
    const staleBefore = this.staleProcessingLockedBefore(now);

    const claimed = await this.prisma.apiKeyProvisioningOutbox.updateMany({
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
      return this.prisma.apiKeyProvisioningOutbox.findUnique({ where: { id } });
    }
    const currentKey = await this.prisma.apiKey.findUnique({
      where: { id: job.apiKeyId },
      select: { provisioningSequence: true },
    });
    if (currentKey && job.sequence < currentKey.provisioningSequence) {
      return this.markSuperseded(job.id, currentKey.provisioningSequence);
    }

    try {
      await this.dispatch(job.eventType as ApiKeyProvisioningEventType, job.payload);
      return this.recordSucceeded(
        job.id,
        job.apiKeyId,
        job.sequence,
        job.eventType as ApiKeyProvisioningEventType,
        job.payload,
      );
    } catch (err) {
      return this.recordFailed(job.id, job.apiKeyId, job.sequence, job.attempts, job.maxAttempts, err);
    }
  }

  private async enqueue(
    eventType: ApiKeyProvisioningEventType,
    apiKeyId: string,
    payload: Record<string, unknown>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const key = await tx.apiKey.update({
        where: { id: apiKeyId },
        data: {
          provisioningSequence: { increment: 1 },
          provisioningStatus: eventType === 'api_key.revoked'
            ? 'REVOKED'
            : this.optionalPayloadBoolean(payload as Prisma.JsonValue, 'isActive') === false
              ? 'SUSPENDED'
              : 'PROVISIONING',
          provisioningError: null,
        },
      });
      return tx.apiKeyProvisioningOutbox.create({
        data: {
          apiKeyId,
          eventType,
          sequence: key.provisioningSequence,
          idempotencyKey: `${eventType}:${apiKeyId}:${key.provisioningSequence}`,
          payload: payload as Prisma.InputJsonValue,
        },
      });
    });
  }

  private async hasUnfinishedEarlierJob(apiKeyId: string, sequence: number): Promise<boolean> {
    if (sequence <= 1) return false;
    const earlierJobs = await this.prisma.apiKeyProvisioningOutbox.findMany({
      where: {
        apiKeyId,
        sequence: { lt: sequence },
        status: { notIn: ['SUCCEEDED', SUPERSEDED_STATUS] },
      },
      orderBy: { sequence: 'asc' },
    });
    return earlierJobs.some((earlierJob) => earlierJob.attempts < earlierJob.maxAttempts);
  }

  private async markSuperseded(id: string, currentSequence: number) {
    return this.prisma.apiKeyProvisioningOutbox.update({
      where: { id },
      data: {
        status: SUPERSEDED_STATUS,
        lockedAt: null,
        claimedBy: null,
        lastError: `superseded by api key sequence ${currentSequence}`,
        processedAt: new Date(),
      },
    });
  }

  private staleProcessingLockedBefore(now: Date): Date {
    return new Date(now.getTime() - this.staleProcessingLockMs());
  }

  private staleProcessingLockMs(): number {
    const value = Number(this.config?.get<string | number>('API_KEY_PROVISIONING_STALE_LOCK_MS') ?? DEFAULT_STALE_PROCESSING_LOCK_MS);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : DEFAULT_STALE_PROCESSING_LOCK_MS;
  }

  buildMirrorPayload(
    key: MirrorableApiKey,
    billingProductId?: string | null,
  ): BillingApiKeyMirrorRequest {
    return buildApiKeyMirrorPayload(key, billingProductId);
  }

  private async dispatch(eventType: ApiKeyProvisioningEventType, payload: Prisma.JsonValue) {
    if (eventType === 'api_key.revoked') {
      const id = this.requiredPayloadString(payload, 'id');
      await this.billingProvisioning.revokeApiKey(id);
      return;
    }
    await this.billingProvisioning.mirrorApiKey(payload as unknown as BillingApiKeyMirrorRequest);
  }

  private async recordSucceeded(
    id: string,
    apiKeyId: string,
    sequence: number,
    eventType: ApiKeyProvisioningEventType,
    payload: Prisma.JsonValue,
  ) {
    const now = new Date();
    const status = this.successStatus(eventType, payload);
    return this.prisma.$transaction(async (tx) => {
      const job = await tx.apiKeyProvisioningOutbox.update({
        where: { id },
        data: {
          status: 'SUCCEEDED',
          lockedAt: null,
          claimedBy: null,
          lastError: null,
          processedAt: now,
        },
      });
      await tx.apiKey.updateMany({
        where: { id: apiKeyId, provisioningSequence: sequence },
        data: {
          provisioningStatus: status,
          provisioningError: null,
          billingProvisionedSequence: sequence,
          billingMirroredAt: now,
          ...(status === 'ACTIVE' ? { isActive: true, activatedAt: now } : {}),
          ...(status === 'SUSPENDED' ? { isActive: false } : {}),
          ...(status === 'REVOKED' ? { isActive: false, deletedAt: now } : {}),
        },
      });
      return job;
    });
  }

  private async recordFailed(
    id: string,
    apiKeyId: string,
    sequence: number,
    attempts: number,
    maxAttempts: number,
    err: unknown,
  ) {
    const nextAttempts = attempts + 1;
    const exhausted = nextAttempts >= maxAttempts;
    const message = this.errorMessage(err);
    if (exhausted) {
      this.logger.error(
        `Api key provisioning outbox exhausted job=${id} apiKey=${apiKeyId} sequence=${sequence} attempts=${nextAttempts}/${maxAttempts}: ${message}`,
      );
    }
    return this.prisma.$transaction(async (tx) => {
      const job = await tx.apiKeyProvisioningOutbox.update({
        where: { id },
        data: {
          status: exhausted ? EXHAUSTED_STATUS : 'PENDING',
          attempts: nextAttempts,
          lockedAt: null,
          claimedBy: null,
          lastError: message,
          nextRunAt: exhausted ? new Date() : this.nextRunAt(nextAttempts, err),
          processedAt: exhausted ? new Date() : null,
        },
      });
      if (exhausted) {
        await tx.apiKey.updateMany({
          where: { id: apiKeyId, provisioningSequence: sequence },
          data: {
            provisioningStatus: 'FAILED',
            provisioningError: message,
            isActive: false,
          },
        });
      }
      return job;
    });
  }

  private async markExhausted(
    id: string,
    apiKeyId: string,
    sequence: number,
    message: string,
  ) {
    this.logger.error(
      `Api key provisioning outbox exhausted job=${id} apiKey=${apiKeyId} sequence=${sequence}: ${message}`,
    );

    return this.prisma.$transaction(async (tx) => {
      const job = await tx.apiKeyProvisioningOutbox.update({
        where: { id },
        data: {
          status: EXHAUSTED_STATUS,
          lockedAt: null,
          claimedBy: null,
          lastError: message,
          processedAt: new Date(),
        },
      });

      await tx.apiKey.updateMany({
        where: { id: apiKeyId, provisioningSequence: sequence },
        data: {
          provisioningStatus: 'FAILED',
          provisioningError: message,
          isActive: false,
        },
      });

      return job;
    });
  }

  private successStatus(
    eventType: ApiKeyProvisioningEventType,
    payload: Prisma.JsonValue,
  ): ApiKeyProvisioningStatus {
    if (eventType === 'api_key.revoked') return 'REVOKED';
    if (this.optionalPayloadString(payload, 'deletedAt')) return 'REVOKED';
    if (this.optionalPayloadBoolean(payload, 'isActive') === false) return 'SUSPENDED';
    return 'ACTIVE';
  }

  private requiredPayloadString(payload: Prisma.JsonValue, key: string): string {
    const value = this.optionalPayloadString(payload, key);
    if (!value) throw new Error(`api key provisioning payload missing ${key}`);
    return value;
  }

  private optionalPayloadString(payload: Prisma.JsonValue, key: string): string | null {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const value = (payload as Record<string, unknown>)[key];
    return typeof value === 'string' && value.trim() ? value : null;
  }

  private optionalPayloadBoolean(payload: Prisma.JsonValue, key: string): boolean | null {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const value = (payload as Record<string, unknown>)[key];
    return typeof value === 'boolean' ? value : null;
  }

  private nextRunAt(attempts: number, err?: unknown): Date {
    const delayMs = Math.min(5 * 60_000, 1000 * 2 ** Math.max(0, attempts - 1));
    return new Date(Date.now() + this.retryDelayMs(delayMs, err));
  }

  private retryDelayMs(delayMs: number, err?: unknown): number {
    const message = this.errorMessage(err);
    if (/用户镜像|user mirror|mirror.*missing|not found/i.test(message)) {
      return Math.max(delayMs, 60_000);
    }
    return delayMs;
  }

  private candidateLimit(limit: number): number {
    return Math.min(Math.max(limit * 5, limit + 20), 500);
  }

  private workerEnabled(): boolean {
    return this.config?.get<string>('API_KEY_PROVISIONING_WORKER_ENABLED') !== 'false';
  }

  private workerIntervalMs(): number {
    const value = Number(this.config?.get<string | number>('API_KEY_PROVISIONING_WORKER_INTERVAL_MS') ?? 5000);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 5000;
  }

  private workerBatchSize(): number {
    const value = Number(this.config?.get<string | number>('API_KEY_PROVISIONING_WORKER_BATCH_SIZE') ?? 20);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 20;
  }

  private errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }
}
