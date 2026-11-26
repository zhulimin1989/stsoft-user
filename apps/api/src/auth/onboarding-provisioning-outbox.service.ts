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

type OnboardingProvisioningStep = 'default_free_plan' | 'growth_attribution';
type OnboardingProvisioningSource = 'register_free' | 'auto_free' | 'user_registration';

const ONBOARDING_PROVISIONING_STEPS = [
  'default_free_plan',
  'growth_attribution',
] as const satisfies readonly OnboardingProvisioningStep[];

export type GrowthAttributionInput = {
  inviteeUserId: string;
  referralCode?: string | null;
  inviteeIp?: string | null;
  deviceId?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  utmTerm?: string | null;
  landingUrl?: string | null;
  capturedAt?: string | Date | null;
  referrer?: string | null;
  analyticsConsent?: boolean | null;
  analyticsClientId?: string | null;
  user?: BillingUserSnapshot;
};

const CLAIMABLE_STATUSES = ['PENDING', 'FAILED'] as const;
const EXHAUSTED_STATUS = 'EXHAUSTED';
const DEFAULT_STALE_PROCESSING_LOCK_MS = 5 * 60_000;
const DEFAULT_MAX_ATTEMPTS = 12;

@Injectable()
export class OnboardingProvisioningOutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OnboardingProvisioningOutboxService.name);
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
          `onboarding provisioning worker failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, this.workerIntervalMs());
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval);
  }

  async enqueueDefaultFreePlan(
    userOrId: string | BillingUserSnapshot,
    source: OnboardingProvisioningSource = 'register_free',
  ) {
    const userId = typeof userOrId === 'string' ? userOrId : userOrId.id;
    if (!userId) return null;
    const user = typeof userOrId === 'string'
      ? null
      : this.toBillingUserSnapshot(userOrId);
    return this.enqueue('default_free_plan', userId, source, {
      userId,
      source,
      user,
    });
  }

  async enqueueGrowthAttribution(input: GrowthAttributionInput) {
    const userId = input.inviteeUserId.trim();
    if (!userId) return null;
    const capturedAt = input.capturedAt instanceof Date
      ? input.capturedAt.toISOString()
      : input.capturedAt ?? null;
    return this.enqueue('growth_attribution', userId, 'user_registration', {
      ...input,
      inviteeUserId: userId,
      capturedAt,
      user: input.user ? this.toBillingUserSnapshot(input.user) : undefined,
    });
  }

  async processDue(limit = 20): Promise<{ processed: number; succeeded: number; failed: number }> {
    const now = new Date();
    const staleBefore = this.staleProcessingLockedBefore(now);
    const jobs = await this.prisma.onboardingProvisioningOutbox.findMany({
      where: {
        step: { in: [...ONBOARDING_PROVISIONING_STEPS] },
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
      orderBy: [{ nextRunAt: 'asc' }, { createdAt: 'asc' }],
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
    const job = await this.prisma.onboardingProvisioningOutbox.findUnique({ where: { id } });
    if (
      !job
      || !ONBOARDING_PROVISIONING_STEPS.includes(job.step as OnboardingProvisioningStep)
      || job.status === 'SUCCEEDED'
      || job.status === EXHAUSTED_STATUS
    ) return job;
    if (job.attempts >= job.maxAttempts) {
      return this.markExhausted(
        job.id,
        job.lastError ?? 'max attempts exhausted before claim',
      );
    }

    const now = new Date();
    const staleBefore = this.staleProcessingLockedBefore(now);
    const claimed = await this.prisma.onboardingProvisioningOutbox.updateMany({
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
      return this.prisma.onboardingProvisioningOutbox.findUnique({ where: { id } });
    }

    try {
      await this.dispatch(job);
      return this.recordSucceeded(job.id);
    } catch (err) {
      return this.recordFailed(job.id, job.attempts, job.maxAttempts, err);
    }
  }

  private async enqueue(
    step: OnboardingProvisioningStep,
    userId: string,
    source: OnboardingProvisioningSource,
    payload: Record<string, unknown>,
  ) {
    const idempotencyKey = `onboarding.${step}:${userId}:${source}`;
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.onboardingProvisioningOutbox.findUnique({
        where: { idempotencyKey },
      });
      if (existing?.status === 'SUCCEEDED') return existing;

      if (existing) {
        return tx.onboardingProvisioningOutbox.update({
          where: { id: existing.id },
          data: {
            payload: payload as Prisma.InputJsonValue,
            status: 'PENDING',
            attempts: 0,
            nextRunAt: new Date(),
            lockedAt: null,
            claimedBy: null,
            lastError: null,
            processedAt: null,
          },
        });
      }

      return tx.onboardingProvisioningOutbox.create({
        data: {
          userId,
          step,
          source,
          idempotencyKey,
          payload: payload as Prisma.InputJsonValue,
          maxAttempts: DEFAULT_MAX_ATTEMPTS,
        },
      });
    });
  }

  private async dispatch(job: {
    userId: string;
    step: string;
    source: string;
    payload: Prisma.JsonValue;
  }) {
    if (job.step === 'default_free_plan') {
      const payload = this.objectPayload(job.payload);
      const source = payload.source === 'auto_free' ? 'auto_free' : 'register_free';
      const user = this.payloadUserSnapshot(payload);
      await this.billingProvisioning.ensureDefaultFreePlan(job.userId, source, user);
      return;
    }

    if (job.step === 'growth_attribution') {
      const payload = this.objectPayload(job.payload);
      await this.billingProvisioning.attribute({
        inviteeUserId: job.userId,
        referralCode: this.nullableString(payload.referralCode),
        inviteeIp: this.nullableString(payload.inviteeIp),
        deviceId: this.nullableString(payload.deviceId),
        utmSource: this.nullableString(payload.utmSource),
        utmMedium: this.nullableString(payload.utmMedium),
        utmCampaign: this.nullableString(payload.utmCampaign),
        utmContent: this.nullableString(payload.utmContent),
        utmTerm: this.nullableString(payload.utmTerm),
        landingUrl: this.nullableString(payload.landingUrl),
        capturedAt: this.nullableString(payload.capturedAt),
        referrer: this.nullableString(payload.referrer),
        analyticsConsent: typeof payload.analyticsConsent === 'boolean'
          ? payload.analyticsConsent
          : null,
        analyticsClientId: this.nullableString(payload.analyticsClientId),
        user: this.payloadUserSnapshot(payload),
      });
      return;
    }

    throw new Error(`unsupported onboarding provisioning step: ${job.step}`);
  }

  private async recordSucceeded(id: string) {
    return this.prisma.onboardingProvisioningOutbox.update({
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
    attempts: number,
    maxAttempts: number,
    err: unknown,
  ) {
    const nextAttempts = attempts + 1;
    const exhausted = nextAttempts >= maxAttempts;
    const message = err instanceof Error ? err.message : String(err);
    if (exhausted) {
      this.logger.error(
        `Onboarding provisioning outbox exhausted job=${id} attempts=${nextAttempts}/${maxAttempts}: ${message}`,
      );
    }
    return this.prisma.onboardingProvisioningOutbox.update({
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

  private async markExhausted(id: string, message: string) {
    this.logger.error(`Onboarding provisioning outbox exhausted job=${id}: ${message}`);
    return this.prisma.onboardingProvisioningOutbox.update({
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

  private objectPayload(payload: Prisma.JsonValue): Record<string, unknown> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
    return payload as Record<string, unknown>;
  }

  private nullableString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private payloadUserSnapshot(payload: Record<string, unknown>): BillingUserSnapshot | undefined {
    const user = payload.user;
    if (!user || typeof user !== 'object' || Array.isArray(user)) return undefined;
    const raw = user as Record<string, unknown>;
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined;
    if (!id) return undefined;
    return {
      id,
      email: typeof raw.email === 'string' ? raw.email : raw.email === null ? null : undefined,
      phone: typeof raw.phone === 'string' ? raw.phone : raw.phone === null ? null : undefined,
      nickname: typeof raw.nickname === 'string' ? raw.nickname : raw.nickname === null ? null : undefined,
      isActive: typeof raw.isActive === 'boolean' ? raw.isActive : raw.isActive === null ? null : undefined,
      sourceUpdatedAt: typeof raw.sourceUpdatedAt === 'string'
        ? raw.sourceUpdatedAt
        : raw.sourceUpdatedAt === null
          ? null
          : undefined,
    };
  }

  private toBillingUserSnapshot(user: BillingUserSnapshot): BillingUserSnapshot {
    const updatedAt = (user as BillingUserSnapshot & { updatedAt?: Date | string | null }).updatedAt;
    const sourceUpdatedAt = updatedAt
      ? (updatedAt instanceof Date ? updatedAt : new Date(updatedAt))
      : null;
    return {
      id: user.id,
      email: user.email ?? null,
      phone: user.phone ?? null,
      nickname: user.nickname ?? null,
      isActive: user.isActive ?? true,
      sourceUpdatedAt: sourceUpdatedAt && !Number.isNaN(sourceUpdatedAt.getTime())
        ? sourceUpdatedAt.toISOString()
        : null,
    };
  }

  private staleProcessingLockedBefore(now: Date): Date {
    return new Date(now.getTime() - this.staleProcessingLockMs());
  }

  private staleProcessingLockMs(): number {
    const value = Number(this.config?.get<string | number>('ONBOARDING_PROVISIONING_STALE_LOCK_MS') ?? DEFAULT_STALE_PROCESSING_LOCK_MS);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : DEFAULT_STALE_PROCESSING_LOCK_MS;
  }

  private nextRunAt(attempts: number): Date {
    const delayMs = Math.min(10 * 60_000, 1000 * 2 ** Math.max(0, attempts - 1));
    return new Date(Date.now() + delayMs);
  }

  private workerEnabled(): boolean {
    return this.config?.get<string>('ONBOARDING_PROVISIONING_WORKER_ENABLED') !== 'false';
  }

  private workerIntervalMs(): number {
    const value = Number(this.config?.get<string | number>('ONBOARDING_PROVISIONING_WORKER_INTERVAL_MS') ?? 5000);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 5000;
  }

  private workerBatchSize(): number {
    const value = Number(this.config?.get<string | number>('ONBOARDING_PROVISIONING_WORKER_BATCH_SIZE') ?? 20);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 20;
  }

  private candidateLimit(limit: number): number {
    return Math.min(Math.max(limit * 5, limit + 20), 500);
  }
}
