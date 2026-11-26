import {
  HttpException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { EnterpriseAdminError as E } from '@ruidong/shared';
import { EnterpriseAdminAuditService } from '../enterprise-admin/enterprise-admin-audit.service';
import { EnterpriseAdminRecoveryPolicyService } from '../enterprise-admin/enterprise-admin-recovery-policy.service';
import { adminJobValid } from '../enterprise-admin/enterprise-admin-state';
import type { EnterpriseExecution } from '../enterprise-admin/enterprise-admin-completion.service';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import type {
  EnterpriseProvisioningPayload,
  EnterpriseProvisioningService,
} from './enterprise-provisioning.service';

/**
 * 企业账户开通异步补偿 outbox。**复用现有 onboarding_provisioning_outbox 表**（不新建任务表），
 * step="enterprise_account_provision"，idempotencyKey="ent-prov:<verificationId>"，
 * 严格对齐现有 SUCCEEDED / 可重试回 PENDING / EXHAUSTED / redrive 语义（见 M0 §10.1.5，不自造）。
 *
 * dispatch 通过 ModuleRef 惰性解析 EnterpriseProvisioningService，避免与其构造期循环依赖。
 */
const STEP = 'enterprise_account_provision';
const CLAIMABLE_STATUSES = ['PENDING', 'FAILED'] as const;
const EXHAUSTED_STATUS = 'EXHAUSTED';
const DEFAULT_STALE_PROCESSING_LOCK_MS = 5 * 60_000;
const DEFAULT_MAX_ATTEMPTS = 12;

@Injectable()
export class EnterpriseProvisioningOutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EnterpriseProvisioningOutboxService.name);
  private readonly workerId = `${process.pid}:${randomUUID()}`;
  private interval: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly moduleRef: ModuleRef,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly adminAudit?: EnterpriseAdminAuditService,
    @Optional() private readonly recoveryPolicy?: EnterpriseAdminRecoveryPolicyService,
  ) {}

  onModuleInit() {
    if (!this.workerEnabled()) return;
    this.interval = setInterval(() => {
      this.processDue(this.workerBatchSize()).catch((err) => {
        this.logger.error(
          `enterprise provisioning worker failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, this.workerIntervalMs());
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval);
  }

  /**
   * 初次受理的事务内入队：调用方的业务、审计与任务一起提交/回滚。
   * 空 update 只返回已有任务，绝不重排正在执行、已成功或已耗尽的行。
   */
  async enqueueWithTx(
    tx: Prisma.TransactionClient,
    payload: EnterpriseProvisioningPayload,
    source: 'enterprise_admin' | 'enterprise_verify' = 'enterprise_admin',
  ) {
    return tx.onboardingProvisioningOutbox.upsert({
      where: { idempotencyKey: `ent-prov:${payload.verificationId}` },
      update: {},
      create: {
        userId: payload.userId,
        step: STEP,
        source,
        idempotencyKey: `ent-prov:${payload.verificationId}`,
        payload: {
          userId: payload.userId,
          verificationId: payload.verificationId,
          enterpriseName: payload.enterpriseName,
          uscc: payload.uscc,
          verifiedAt: payload.verifiedAt,
        },
        maxAttempts: DEFAULT_MAX_ATTEMPTS,
      },
    });
  }

  /** 入队/重排（提交编排同步失败后调用）。幂等键=ent-prov:<verificationId>。 */
  async enqueue(payload: EnterpriseProvisioningPayload) {
    await this.rejectAssistedLegacyMutation(payload.verificationId);
    const idempotencyKey = `ent-prov:${payload.verificationId}`;
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.onboardingProvisioningOutbox.findUnique({
        where: { idempotencyKey },
      });
      if (existing?.status === 'SUCCEEDED') return existing;
      const data = {
        userId: payload.userId,
        verificationId: payload.verificationId,
        enterpriseName: payload.enterpriseName,
        uscc: payload.uscc,
        verifiedAt: payload.verifiedAt,
      };
      if (existing) {
        return tx.onboardingProvisioningOutbox.update({
          where: { id: existing.id },
          data: {
            payload: data as Prisma.InputJsonValue,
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
          userId: payload.userId,
          step: STEP,
          source: 'enterprise_verify',
          idempotencyKey,
          payload: data as Prisma.InputJsonValue,
          maxAttempts: DEFAULT_MAX_ATTEMPTS,
        },
      });
    });
  }

  /**
   * 强制重排（受控重入路径专用，方案 §3.3 G1 / §4.2）：把既有 outbox 行（含 SUCCEEDED/EXHAUSTED）
   * 更新为最新 payload 并重排为可执行的 PENDING（清 attempts/lastError/processedAt/lock/nextRunAt）。
   * 与 enqueue 的区别：enqueue 遇 SUCCEEDED 早退（不重跑已成功任务）；forceRedrive 不早退，
   * 允许把 SUCCEEDED/EXHAUSTED 旧行改回 PENDING —— 仅供 void 后重新认证的 provisioning 复位调用。
   */
  async forceRedrive(payload: EnterpriseProvisioningPayload) {
    await this.rejectAssistedLegacyMutation(payload.verificationId);
    const idempotencyKey = `ent-prov:${payload.verificationId}`;
    const data = {
      userId: payload.userId,
      verificationId: payload.verificationId,
      enterpriseName: payload.enterpriseName,
      uscc: payload.uscc,
      verifiedAt: payload.verifiedAt,
    };
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.onboardingProvisioningOutbox.findUnique({
        where: { idempotencyKey },
      });
      if (existing) {
        return tx.onboardingProvisioningOutbox.update({
          where: { id: existing.id },
          data: {
            payload: data as Prisma.InputJsonValue,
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
          userId: payload.userId,
          step: STEP,
          source: 'enterprise_verify',
          idempotencyKey,
          payload: data as Prisma.InputJsonValue,
          maxAttempts: DEFAULT_MAX_ATTEMPTS,
        },
      });
    });
  }

  async processDue(limit = 20): Promise<{ processed: number; succeeded: number; failed: number }> {
    const now = new Date();
    const staleBefore = this.staleProcessingLockedBefore(now);
    const jobs = await this.prisma.onboardingProvisioningOutbox.findMany({
      where: {
        step: STEP,
        OR: [
          { status: { in: [...CLAIMABLE_STATUSES] }, nextRunAt: { lte: now } },
          { status: 'PROCESSING', lockedAt: { lt: staleBefore } },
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
      if (job.attempts >= job.maxAttempts && job.source !== 'enterprise_admin') {
        await this.markExhausted(
          job.id,
          job.lastError ?? 'max attempts exhausted before claim',
          this.verificationIdOf(job),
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
    if (!job || job.step !== STEP || job.status === 'SUCCEEDED' || job.status === EXHAUSTED_STATUS) {
      return job;
    }
    if (job.source === 'enterprise_admin') return this.processAdmin(job);
    if (job.attempts >= job.maxAttempts) {
      return this.markExhausted(
        job.id,
        job.lastError ?? 'max attempts exhausted before claim',
        this.verificationIdOf(job),
      );
    }

    const now = new Date();
    const staleBefore = this.staleProcessingLockedBefore(now);
    const claimed = await this.prisma.onboardingProvisioningOutbox.updateMany({
      where: {
        id,
        attempts: { lt: job.maxAttempts },
        OR: [
          { status: { in: [...CLAIMABLE_STATUSES] }, nextRunAt: { lte: now } },
          { status: 'PROCESSING', lockedAt: { lt: staleBefore } },
        ],
      },
      data: { status: 'PROCESSING', lockedAt: now, claimedBy: this.workerId },
    });
    if (claimed.count === 0) {
      return this.prisma.onboardingProvisioningOutbox.findUnique({ where: { id } });
    }

    try {
      await this.dispatch(job.payload);
      return this.recordSucceeded(job.id);
    } catch (err) {
      return this.recordFailed(job.id, job.attempts, job.maxAttempts, err, this.verificationIdOf(job));
    }
  }

  private async dispatch(rawPayload: Prisma.JsonValue, execution?: EnterpriseExecution): Promise<void> {
    const payload = this.parsePayload(rawPayload);
    if (!payload) throw new Error('invalid enterprise provisioning payload');
    // 惰性解析，避免构造期循环依赖。
    const service = this.moduleRef.get<EnterpriseProvisioningService>(
      'ENTERPRISE_PROVISIONING_SERVICE',
      { strict: false },
    );
    const status = execution ? await service.runProvision(payload, execution) : await service.runProvision(payload);
    // outbox 语义：只有 ACTIVE 才算任务成功；可重试失败抛错交给 recordFailed 回排 PENDING；
    // FAILED_FINAL 视作耗尽（不再重排），标 EXHAUSTED。
    if (status === 'ACTIVE') return;
    if (status === 'FAILED_FINAL') {
      throw new EnterpriseFinalError(`provisioning final failure verificationId=${payload.verificationId}`);
    }
    throw new Error(`provisioning not active (status=${status})`);
  }

  private parsePayload(raw: Prisma.JsonValue): EnterpriseProvisioningPayload | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    if (
      typeof o.userId === 'string' &&
      typeof o.verificationId === 'string' &&
      typeof o.enterpriseName === 'string' &&
      typeof o.uscc === 'string'
    ) {
      return {
        userId: o.userId,
        verificationId: o.verificationId,
        enterpriseName: o.enterpriseName,
        uscc: o.uscc,
        verifiedAt: typeof o.verifiedAt === 'string' ? o.verifiedAt : new Date().toISOString(),
      };
    }
    return null;
  }

  private async processAdmin(job: { id: string; payload: Prisma.JsonValue; userId: string; attempts: number; maxAttempts: number; idempotencyKey: string }) {
    if (!this.adminAudit || !this.recoveryPolicy) throw new HttpException({ code: E.DISABLED, message: '代办执行与审计依赖未就绪' }, 503);
    const verificationId = job.idempotencyKey.startsWith('ent-prov:') ? job.idempotencyKey.slice(9) : '';
    const request = verificationId ? await this.prisma.enterpriseAdminCreationRequest.findUnique({ where: { verificationId } }) : null;
    if (request && this.recoveryPolicy) {
      const completed = await this.settleCompletedAdmin(job.id, request.id);
      if (completed.handled) return completed.job;
    }
    const claimToken = randomUUID();
    const execution = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${job.userId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM onboarding_provisioning_outbox WHERE id = ${job.id} FOR UPDATE`;
      const current = await tx.onboardingProvisioningOutbox.findUnique({ where: { id: job.id } });
      if (!current || current.source !== 'enterprise_admin' || current.step !== STEP || current.userId !== job.userId) return null;
      const clock = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`)[0].now;
      const due = (CLAIMABLE_STATUSES as readonly string[]).includes(current.status) && current.nextRunAt <= clock;
      const stale = current.status === 'PROCESSING' && current.lockedAt && current.lockedAt < this.staleProcessingLockedBefore(clock);
      if (!due && !stale) return null;
      const full = request && this.recoveryPolicy ? await this.recoveryPolicy.readWithTx(tx, request.id) : null;
      const valid = request && current.userId === request.ownerUserId && current.idempotencyKey === `ent-prov:${request.verificationId}`
        && this.parsePayload(current.payload)?.verificationId === request.verificationId && (!full || adminJobValid(full.view));
      if (!valid || current.attempts >= current.maxAttempts) {
        await tx.onboardingProvisioningOutbox.update({ where: { id: current.id }, data: { status: EXHAUSTED_STATUS, lastError: E.RESOURCE_INCOMPLETE,
          claimedBy: null, lockedAt: null, processedAt: clock } });
        if (request && current.userId === request.ownerUserId) {
          const settled = await tx.enterpriseAccountProvisioning.updateMany({ where: { verificationId: request.verificationId, userId: request.ownerUserId,
            status: { in: ['PENDING', 'VERIFYING', 'PROVISIONING', 'FAILED_RETRYABLE'] } }, data: { status: 'FAILED_FINAL', lastError: E.RESOURCE_INCOMPLETE } });
          if (settled.count) await this.adminAudit!.provisioningStateWithTx(tx, request.verificationId, JSON.stringify([current.id, current.updatedAt, 'invalid_or_exhausted']), E.RESOURCE_INCOMPLETE);
        }
        await this.adminAudit!.appendWithTx(tx, { operatorType: 'SYSTEM', operatorId: null, attemptId: current.id, correlationId: request?.id ?? randomUUID() },
          'OUTBOX_REJECTED', JSON.stringify([current.id, current.updatedAt.toISOString()]), { jobId: current.id, jobStatus: EXHAUSTED_STATUS,
            attempts: current.attempts, phase: valid ? 'budget_exhausted' : 'job_evidence_invalid' }, request?.id ?? null, E.RESOURCE_INCOMPLETE);
        return null;
      }
      // Assisted attempts count every durable execution claim, including a killed process.
      // Retry queues preserve this counter; legacy self-service counters are unchanged.
      const next = await tx.onboardingProvisioningOutbox.update({ where: { id: current.id }, data: {
        status: 'PROCESSING', lockedAt: clock, claimedBy: claimToken, attempts: { increment: 1 },
      } });
      if (this.adminAudit) await this.adminAudit.appendWithTx(tx, { operatorType: 'SYSTEM', operatorId: null, attemptId: claimToken, correlationId: request!.id },
        'OUTBOX_CLAIMED', JSON.stringify([next.id, claimToken]), { verificationId: request!.verificationId, jobId: next.id, jobStatus: next.status, attempts: next.attempts }, request!.id);
      return next;
    });
    if (!execution) return this.prisma.onboardingProvisioningOutbox.findUnique({ where: { id: job.id } });
    let error: unknown = null;
    try {
      await this.dispatch(execution.payload, { jobId: job.id, claimToken });
    } catch (err) { error = err; }
    return this.prisma.$transaction(async tx => {
      // Same users -> job -> provisioning order as the status writer. Never let
      // an expired execution overwrite a succeeding/newer job or ACTIVE.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${job.userId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM onboarding_provisioning_outbox WHERE id = ${job.id} FOR UPDATE`;
      const current = await tx.onboardingProvisioningOutbox.findUnique({ where: { id: job.id } });
      if (!current || current.status !== 'PROCESSING' || current.claimedBy !== claimToken) return current;
      const payload = this.parsePayload(execution.payload);
      const exhausted = Boolean(error) && (error instanceof EnterpriseFinalError || current.attempts >= current.maxAttempts);
      const responseCode = error instanceof HttpException ? (error.getResponse() as { code?: string }).code : null;
      const code = error ? (Object.values(E).includes(responseCode as typeof E[keyof typeof E]) ? responseCode! : error instanceof EnterpriseFinalError ? E.RESOURCE_INCOMPLETE : E.BILLING_UNAVAILABLE) : null;
      const changed = await tx.onboardingProvisioningOutbox.updateMany({ where: { id: job.id, status: 'PROCESSING', claimedBy: claimToken }, data: {
        status: error ? exhausted ? EXHAUSTED_STATUS : 'PENDING' : 'SUCCEEDED', claimedBy: null, lockedAt: null,
        lastError: code,
        nextRunAt: error ? this.nextRunAt(current.attempts) : current.nextRunAt, processedAt: !error || exhausted ? new Date() : null,
      } });
      if (changed.count && error && payload) {
        const settled = await tx.enterpriseAccountProvisioning.updateMany({ where: { verificationId: request!.verificationId, userId: request!.ownerUserId,
          status: { in: ['PENDING', 'VERIFYING', 'PROVISIONING', 'FAILED_RETRYABLE'] } }, data: { status: exhausted ? 'FAILED_FINAL' : 'FAILED_RETRYABLE', lastError: code } });
        if (settled.count) await this.adminAudit!.provisioningStateWithTx(tx, payload.verificationId, JSON.stringify([job.id, claimToken, 'settled']), code!);
      }
      return tx.onboardingProvisioningOutbox.findUnique({ where: { id: job.id } });
    });
  }
  private async rejectAssistedLegacyMutation(verificationId: string) {
    if (this.adminAudit && await this.prisma.enterpriseAdminCreationRequest.findUnique({ where: { verificationId } })) {
      throw new HttpException({ code: E.NOT_RETRYABLE, message: '原代办任务不可清零或强制重排' }, 409);
    }
  }
  private async settleCompletedAdmin(jobId: string, requestId: string) {
    const initial = await this.recoveryPolicy!.snapshot(requestId);
    if (initial.view.prov?.status !== 'ACTIVE') return { handled: false, job: initial.view.job };
    const assessment = await this.recoveryPolicy!.assess(initial);
    if (!['SETTLE_ACTIVE', 'MANUAL'].includes(assessment.decision.kind)) return { handled: true, job: initial.view.job };
    const next = await this.prisma.$transaction(async tx => {
      const users = [...new Set([initial.view.request.ownerUserId, initial.view.ver!.userId])].sort();
      await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id IN (${Prisma.join(users)}) ORDER BY id FOR UPDATE`);
      await tx.$queryRaw`SELECT id FROM onboarding_provisioning_outbox WHERE id = ${jobId} FOR UPDATE`;
      const fresh = await this.recoveryPolicy!.readWithTx(tx, requestId), j = fresh.view.job;
      if (!j || j.id !== jobId || !this.recoveryPolicy!.same(initial, fresh) || !['PENDING', 'FAILED', 'PROCESSING'].includes(j.status)
        || (j.status === 'PROCESSING' && !this.recoveryPolicy!.leaseStale(fresh))) return j;
      const success = assessment.decision.kind === 'SETTLE_ACTIVE';
      const updated = await tx.onboardingProvisioningOutbox.update({ where: { id: j.id }, data: { status: success ? 'SUCCEEDED' : EXHAUSTED_STATUS,
        lastError: success ? null : E.RESOURCE_INCOMPLETE, claimedBy: null, lockedAt: null, processedAt: fresh.now } });
      await this.adminAudit!.appendWithTx(tx, { operatorType: 'SYSTEM', operatorId: null, attemptId: `settle:${j.id}:${j.updatedAt.toISOString()}`, correlationId: requestId },
        'RECOVERY_JOB_SETTLED', JSON.stringify([j.id, j.updatedAt.toISOString()]), { verificationId: fresh.view.request.verificationId, jobId: j.id,
          jobStatus: updated.status, attempts: updated.attempts, phase: success ? 'active_job_settled' : 'active_resources_manual' }, requestId, success ? null : E.RESOURCE_INCOMPLETE);
      return updated;
    });
    return { handled: true, job: next };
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

  /**
   * 议题二批一：**EXHAUSTED 出口必须同事务把 provisioning 推进到 `FAILED_FINAL`**。
   * 否则最大重试耗尽后业务态仍是 `FAILED_RETRYABLE`，admin 只能继续点"重试"，
   * **拿不到作废出口**（`canVoid` 要求 FAILED_FINAL）——用户的企业绑定就永久残留。
   *
   * CAS 限定 `FAILED_RETRYABLE → FAILED_FINAL`，**不得覆盖 VOIDING/VOIDED**
   * （那意味着已在回收或已回收完成，普通 worker 无权改）。
   */
  private async settleExhaustedProvisioning(
    tx: Prisma.TransactionClient,
    verificationId: string | null,
    message: string,
  ): Promise<void> {
    if (!verificationId) return;
    await tx.enterpriseAccountProvisioning.updateMany({
      where: {
        verificationId,
        status: { in: ['PENDING', 'VERIFYING', 'PROVISIONING', 'FAILED_RETRYABLE'] },
      },
      data: { status: 'FAILED_FINAL', lastError: message.slice(0, 500) },
    });
    // 0 行是**合法**的：可能已被作废（VOIDING/VOIDED）或已是 FAILED_FINAL ⇒ 不抛错。
  }

  /** 从 outbox job 的 payload 里取 verificationId（幂等键也含它，但 payload 更直接）。 */
  private verificationIdOf(job: { payload: unknown; idempotencyKey?: string | null }): string | null {
    const fromPayload = (job.payload as { verificationId?: unknown } | null)?.verificationId;
    if (typeof fromPayload === 'string' && fromPayload) return fromPayload;
    const key = job.idempotencyKey ?? '';
    return key.startsWith('ent-prov:') ? key.slice('ent-prov:'.length) : null;
  }

  private async recordFailed(
    id: string,
    attempts: number,
    maxAttempts: number,
    err: unknown,
    verificationId: string | null = null,
  ) {
    const nextAttempts = attempts + 1;
    // FAILED_FINAL：直接耗尽，不再重排。
    const finalFailure = err instanceof EnterpriseFinalError;
    const exhausted = finalFailure || nextAttempts >= maxAttempts;
    const message = err instanceof Error ? err.message : String(err);
    if (exhausted) {
      this.logger.error(
        `enterprise provisioning outbox exhausted job=${id} attempts=${nextAttempts}/${maxAttempts}: ${message}`,
      );
    }
    // 耗尽时与 provisioning 的 FAILED_FINAL 回写**同一事务**：
    // 二者分开提交会出现"outbox 已 EXHAUSTED、业务态还停在 FAILED_RETRYABLE"的空档，
    // 那期间 admin 既不能重试成功、也拿不到作废出口。
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.onboardingProvisioningOutbox.update({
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
      if (exhausted) {
        await this.settleExhaustedProvisioning(tx, verificationId, message);
      }
      return updated;
    });
  }

  private async markExhausted(id: string, message: string, verificationId: string | null = null) {
    this.logger.error(`enterprise provisioning outbox exhausted job=${id}: ${message}`);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.onboardingProvisioningOutbox.update({
        where: { id },
        data: {
          status: EXHAUSTED_STATUS,
          lockedAt: null,
          claimedBy: null,
          lastError: message,
          processedAt: new Date(),
        },
      });
      await this.settleExhaustedProvisioning(tx, verificationId, message);
      return updated;
    });
  }

  private staleProcessingLockedBefore(now: Date): Date {
    return new Date(now.getTime() - this.staleProcessingLockMs());
  }

  private staleProcessingLockMs(): number {
    const value = Number(
      this.config?.get<string | number>('ONBOARDING_PROVISIONING_STALE_LOCK_MS') ??
        DEFAULT_STALE_PROCESSING_LOCK_MS,
    );
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : DEFAULT_STALE_PROCESSING_LOCK_MS;
  }

  private nextRunAt(attempts: number): Date {
    const delayMs = Math.min(10 * 60_000, 1000 * 2 ** Math.max(0, attempts - 1));
    return new Date(Date.now() + delayMs);
  }

  private workerEnabled(): boolean {
    return this.config?.get<string>('ENTERPRISE_PROVISIONING_WORKER_ENABLED') !== 'false';
  }

  private workerIntervalMs(): number {
    const value = Number(
      this.config?.get<string | number>('ENTERPRISE_PROVISIONING_WORKER_INTERVAL_MS') ?? 5000,
    );
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 5000;
  }

  private workerBatchSize(): number {
    const value = Number(
      this.config?.get<string | number>('ENTERPRISE_PROVISIONING_WORKER_BATCH_SIZE') ?? 20,
    );
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 20;
  }

  private candidateLimit(limit: number): number {
    return Math.min(Math.max(limit * 5, limit + 20), 500);
  }
}

/**
 * 不可重试的开通失败：让 outbox 直接标 EXHAUSTED（人工处理），不再重排。
 *
 * 两类子情形：
 *   · FAILED_FINAL（uscc/attach 冲突等）—— 直接用本类；
 *   · 主体不变量被破坏（已释放 / 已改挂 / 未通过审核）—— 用 EnterpriseSubjectInvariantError。
 *
 * ⚠️ 判据必须是**类型**而不是 message 字符串：先前用 message 比对，把常量删到只剩一条，
 * 111 条用例照旧全绿 —— 另外三条对测试完全不可见。
 */
export class EnterpriseFinalError extends Error {}

/**
 * 主体不变量类错误：重试永远不会成功。
 *
 * 继承 EnterpriseFinalError ⇒ outbox 的 `err instanceof EnterpriseFinalError` 判定天然覆盖它，
 * 迟到的任务会立刻 EXHAUSTED，而不是一路退避烧到 maxAttempts（白耗配额 + 告警噪音）。
 */
export class EnterpriseSubjectInvariantError extends EnterpriseFinalError {}
