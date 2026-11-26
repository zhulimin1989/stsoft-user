import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { EnterpriseAdminError as E, EnterpriseAdminRecoveryScanInput } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { EnterpriseAdminCompletionService } from '../enterprise-admin/enterprise-admin-completion.service';
import { EnterpriseAdminRecoveryPolicyService, RecoveryAssessment } from '../enterprise-admin/enterprise-admin-recovery-policy.service';
import { EnterpriseAdminAuditService, EnterpriseAuditContext, AuditAction } from '../enterprise-admin/enterprise-admin-audit.service';
import { ADMIN_PROVISION_STEP, adminPayload } from '../enterprise-admin/enterprise-admin-state';
import { subjectFailure } from '../enterprise-subject/enterprise-owner-eligibility.service';

@Injectable()
export class EnterpriseAdminRecoveryService {
  constructor(private readonly prisma: PrismaService, private readonly completion: EnterpriseAdminCompletionService,
    private readonly policy: EnterpriseAdminRecoveryPolicyService, private readonly audit: EnterpriseAdminAuditService) {}
  private requireActor(ctx: EnterpriseAuditContext) {
    if (ctx.operatorType !== 'ADMIN' || !ctx.operatorId) subjectFailure(E.STATE_CONFLICT, '缺少可信运营身份');
  }
  private async receipt(ctx: EnterpriseAuditContext, id: string, actions: AuditAction[], tx: Prisma.TransactionClient = this.prisma) {
    for (const action of actions) if (await this.audit.actionReceipt(tx, ctx, action, id)) return true;
    return false;
  }
  async retry(ctx: EnterpriseAuditContext, id: string) {
    this.requireActor(ctx);
    if (await this.receipt(ctx, id, ['RETRY_QUEUED'])) return this.completion.record(id, false);
    const a = await this.policy.inspect(id); ctx.businessRequestId = id; ctx.idempotencyKey = a.snapshot.view.request.idempotencyKey;
    this.requireDecision(a, ['RETRY']);
    await this.prisma.$transaction(async tx => {
      await this.lock(tx, a);
      if (await this.receipt(ctx, id, ['RETRY_QUEUED'], tx)) return id;
      const fresh = await this.policy.readWithTx(tx, id);
      if (!this.policy.same(a.snapshot, fresh)) subjectFailure(E.NOT_RETRYABLE, '原记录已改变，不能重复排队');
      if (this.policy.ownerReason(fresh) || fresh.view.prov?.status !== 'FAILED_RETRYABLE') subjectFailure(E.NOT_RETRYABLE, '原记录当前不可重试');
      const j = fresh.view.job!;
      if (!['PENDING', 'FAILED'].includes(j.status) || j.attempts >= j.maxAttempts || j.lockedAt || j.claimedBy) subjectFailure(E.NOT_RETRYABLE, '原任务不能重排');
      const changed = await tx.onboardingProvisioningOutbox.updateMany({ where: { id: j.id, updatedAt: j.updatedAt, status: j.status, attempts: j.attempts },
        data: { status: 'PENDING', nextRunAt: fresh.now, lastError: null, processedAt: null } });
      const state = await tx.enterpriseAccountProvisioning.updateMany({ where: { verificationId: fresh.view.request.verificationId, status: 'FAILED_RETRYABLE' },
        data: { status: 'PENDING', lastError: null, nextRetryAt: null } });
      if (changed.count !== 1 || state.count !== 1) subjectFailure(E.STATE_CONFLICT, '原任务排队发生冲突');
      await this.audit.actionWithTx(tx, ctx, 'RETRY_QUEUED', id, 'retry_queued');
      return id;
    });
    return this.completion.record(id, false);
  }
  async recover(ctx: EnterpriseAuditContext, id: string) {
    this.requireActor(ctx);
    const actions: AuditAction[] = ['RECOVERY_JOB_REPAIRED', 'RECOVERY_JOB_SETTLED'];
    if (await this.receipt(ctx, id, actions)) return this.completion.record(id, false);
    const a = await this.policy.inspect(id); ctx.businessRequestId = id; ctx.idempotencyKey = a.snapshot.view.request.idempotencyKey;
    this.requireDecision(a, ['REPAIR_MISSING_JOB', 'SETTLE_ACTIVE']);
    await this.prisma.$transaction(async tx => {
      await this.lock(tx, a);
      if (await this.receipt(ctx, id, actions, tx)) return id;
      const fresh = await this.policy.readWithTx(tx, id);
      if (!this.policy.same(a.snapshot, fresh)) subjectFailure(E.STATE_CONFLICT, '恢复期间原记录发生变化');
      if (a.decision.kind === 'REPAIR_MISSING_JOB') {
        // Absence was proved outside and rechecked under the common user lock.
        // create (not upsert/redrive) cannot silently adopt or overwrite a racing writer.
        if (fresh.view.job || fresh.executionEvents || fresh.view.prov?.status !== 'PENDING' || this.policy.ownerReason(fresh)) subjectFailure(E.STATE_CONFLICT, '缺任务记录不能安全补齐');
        await tx.onboardingProvisioningOutbox.create({ data: { userId: fresh.view.request.ownerUserId, step: ADMIN_PROVISION_STEP,
          source: 'enterprise_admin', idempotencyKey: `ent-prov:${fresh.view.request.verificationId}`, payload: adminPayload(fresh.view) } });
        await this.audit.actionWithTx(tx, ctx, 'RECOVERY_JOB_REPAIRED', id, 'missing_initial_job');
      } else {
        const j = fresh.view.job!;
        if (!['PENDING', 'FAILED', 'PROCESSING'].includes(j.status) || (j.status === 'PROCESSING' && !this.policy.leaseStale(fresh))) subjectFailure(E.STATE_CONFLICT, '执行租约仍有效');
        const changed = await tx.onboardingProvisioningOutbox.updateMany({ where: { id: j.id, updatedAt: j.updatedAt, status: j.status, claimedBy: j.claimedBy },
          data: { status: 'SUCCEEDED', claimedBy: null, lockedAt: null, lastError: null, processedAt: fresh.now } });
        if (changed.count !== 1) subjectFailure(E.STATE_CONFLICT, '原任务结算发生冲突');
        await this.audit.actionWithTx(tx, ctx, 'RECOVERY_JOB_SETTLED', id, 'active_job_settled');
      }
      return id;
    });
    return this.completion.record(id, false);
  }
  private requireDecision(a: RecoveryAssessment, allowed: string[]) {
    if (a.decision.kind === 'UNKNOWN') subjectFailure(E.BILLING_UNAVAILABLE, '依赖暂不可用，未排队或恢复', 503);
    if (!allowed.includes(a.decision.kind)) subjectFailure(E.NOT_RETRYABLE, a.decision.message);
  }
  private async lock(tx: Prisma.TransactionClient, a: RecoveryAssessment) {
    const v = a.snapshot.view, users = [...new Set([v.request.ownerUserId, v.ver?.userId ?? v.request.ownerUserId])].sort();
    await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id IN (${Prisma.join(users)}) ORDER BY id FOR UPDATE`);
    await tx.$queryRaw`SELECT id FROM onboarding_provisioning_outbox WHERE idempotency_key=${`ent-prov:${v.request.verificationId}`} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM enterprise_account_provisionings WHERE verification_id=${v.request.verificationId} FOR UPDATE`;
  }
  async inspect(id: string) { return this.policy.report(await this.policy.inspect(id)); }
  async scan(input: EnterpriseAdminRecoveryScanInput) {
    const rows = await this.prisma.enterpriseAdminCreationRequest.findMany({ orderBy: { id: 'asc' }, take: input.limit + 1,
      ...(input.afterRequestId ? { where: { id: { gt: input.afterRequestId } } } : {}) });
    const hasMore = rows.length > input.limit, items = [];
    for (const r of rows.slice(0, input.limit)) items.push(await this.inspect(r.id));
    return { items, scanned: items.length, hasMore, nextCursor: hasMore ? items[items.length - 1].requestId : null,
      complete: !hasMore && !items.some(r => r.decision.kind === 'UNKNOWN'), scope: { afterRequestId: input.afterRequestId ?? null, limit: input.limit } };
  }
}
