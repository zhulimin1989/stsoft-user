import { HttpException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { EnterpriseAdminError as E, ErrorCode } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { subjectFailure } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';

export type AuditAction = 'ACCESS_REJECTED' | 'LOOKUP_REJECTED' | 'CHECK_REJECTED' | 'UPLOAD_REJECTED' | 'LICENSE_READ_REJECTED'
  | 'HTTP_REJECTED' | 'UPLOAD_SESSION_CREATED' | 'UPLOAD_RESERVED' | 'UPLOAD_READY' | 'UPLOAD_CONSUMED'
  | 'CLEANUP_CLAIMED' | 'CLEANUP_DELETED' | 'CLEANUP_FAILED' | 'ACCEPTED' | 'PROVISION_STATE_CHANGED' | 'ADMISSION_REJECTED' | 'RECORD_READ_REJECTED'
  | 'RETRY_QUEUED' | 'RECOVERY_JOB_REPAIRED' | 'RECOVERY_JOB_SETTLED' | 'RETRY_REJECTED' | 'RECOVERY_REJECTED' | 'OUTBOX_CLAIMED' | 'OUTBOX_REJECTED';
export interface EnterpriseAuditContext {
  attemptId: string; correlationId: string; operatorType: 'ADMIN' | 'SYSTEM'; operatorId: string | null; reported?: boolean; idempotencyKey?: string; businessRequestId?: string;
}
export interface AuditRequest { enterpriseAudit?: EnterpriseAuditContext; }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const detailKeys = ['ownerUserId', 'usccKey', 'sessionId', 'uploadId', 'licenseFileId', 'verificationId', 'applicationId',
  'source', 'verificationMethod', 'paymentMode', 'phase', 'size', 'contentType', 'provisioningStatus', 'jobId', 'jobStatus', 'attempts'];

@Injectable()
export class EnterpriseAdminAuditService {
  private readonly logger = new Logger(EnterpriseAdminAuditService.name);
  constructor(private readonly prisma: PrismaService, private readonly keys: EnterpriseSubjectKeyService) {}
  subjectDetail(code: string): Record<string, string> {
    const canonical = this.keys.normalize(code);
    if (!canonical) return {};
    try { return { usccKey: this.keys.key(canonical) }; } catch { return {}; }
  }
  context(req: AuditRequest, trusted?: { adminId: string; requestId?: string }): EnterpriseAuditContext {
    const context = req.enterpriseAudit ??= { attemptId: randomUUID(), correlationId: randomUUID(), operatorType: 'SYSTEM', operatorId: null };
    if (trusted) {
      context.operatorType = 'ADMIN'; context.operatorId = trusted.adminId;
      if (trusted.requestId) context.correlationId = uuid.test(trusted.requestId) ? trusted.requestId : hash(trusted.requestId);
    }
    return context;
  }
  errorCode(error: unknown): string {
    if (error instanceof HttpException) {
      const response = error.getResponse() as { code?: unknown };
      const codes: string[] = [...Object.values(E), ...Object.values(ErrorCode)];
      if (typeof response?.code === 'string' && codes.includes(response.code)) return response.code;
      if (error.getStatus() === 401) return ErrorCode.AUTH_UNAUTHORIZED;
      if (error.getStatus() === 403) return ErrorCode.AUTH_FORBIDDEN;
      if (error.getStatus() === 400) return E.INVALID_INPUT;
    }
    return E.STATE_CONFLICT;
  }
  private cleanDetail(input: Record<string, unknown>): Prisma.InputJsonObject {
    const detail: Record<string, string | number> = {};
    for (const key of detailKeys) {
      const value = input[key];
      if (key === 'size' || key === 'attempts') { if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) detail[key] = value; continue; }
      if (typeof value !== 'string' || value.length > 128) continue;
      if (key === 'usccKey' && !/^[0-9a-f]{64}$/.test(value)) continue;
      detail[key] = value;
    }
    return detail;
  }
  async appendWithTx(tx: Prisma.TransactionClient, ctx: EnterpriseAuditContext, action: AuditAction, eventKey: string,
    detail: Record<string, unknown> = {}, requestId: string | null = null, errorCode: string | null = null, idempotencyKey?: string) {
    if (!ctx.operatorId && ctx.operatorType === 'ADMIN') subjectFailure(E.STATE_CONFLICT, '缺少可信审计身份');
    const data = { requestId, operatorType: ctx.operatorType, operatorId: ctx.operatorId, correlationId: ctx.correlationId,
      action, detail: this.cleanDetail(detail), errorCode,
      idempotencyKey: idempotencyKey && uuid.test(idempotencyKey) ? hash(idempotencyKey) : null };
    const dedupKey = hash(JSON.stringify(['enterprise-admin-audit-v1', ctx.operatorType, ctx.operatorId, action, eventKey]));
    const fingerprint = hash(JSON.stringify(data));
    try {
      let event = await tx.enterpriseAdminCreationEvent.findUnique({ where: { dedupKey } });
      if (!event) {
        await tx.enterpriseAdminCreationEvent.createMany({ data: [{ ...data, dedupKey, fingerprint }], skipDuplicates: true });
        event = await tx.enterpriseAdminCreationEvent.findUnique({ where: { dedupKey } });
      }
      if (!event) subjectFailure(E.AUDIT_UNAVAILABLE, '关键审计写入不可确认', 503);
      if (event.fingerprint !== fingerprint) subjectFailure(E.STATE_CONFLICT, '审计重投内容冲突');
      return event;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      subjectFailure(E.AUDIT_UNAVAILABLE, '关键审计暂不可用', 503);
    }
  }
  actionKey(ctx: EnterpriseAuditContext, action: AuditAction, requestId: string) {
    return hash(JSON.stringify(['enterprise-admin-audit-v1', ctx.operatorType, ctx.operatorId, action, JSON.stringify([requestId, ctx.correlationId])]));
  }
  actionReceipt(tx: Prisma.TransactionClient, ctx: EnterpriseAuditContext, action: AuditAction, requestId: string) {
    return tx.enterpriseAdminCreationEvent.findUnique({ where: { dedupKey: this.actionKey(ctx, action, requestId) } });
  }
  async actionWithTx(tx: Prisma.TransactionClient, ctx: EnterpriseAuditContext, action: AuditAction, requestId: string, phase: string) {
    const request = await tx.enterpriseAdminCreationRequest.findUniqueOrThrow({ where: { id: requestId } });
    const job = await tx.onboardingProvisioningOutbox.findUniqueOrThrow({ where: { idempotencyKey: `ent-prov:${request.verificationId}` } });
    return this.appendWithTx(tx, ctx, action, JSON.stringify([requestId, ctx.correlationId]), { verificationId: request.verificationId,
      applicationId: request.applicationId, ownerUserId: request.ownerUserId, phase, jobId: job.id, jobStatus: job.status, attempts: job.attempts }, requestId);
  }
  async rejected(ctx: EnterpriseAuditContext, action: AuditAction, code: string, detail: Record<string, unknown> = {}) {
    try { await this.prisma.$transaction(tx => this.appendWithTx(tx, ctx, action, ctx.attemptId, detail, ctx.businessRequestId ?? null, code, ctx.idempotencyKey)); ctx.reported = true; }
    catch { this.logger.warn('enterprise_admin_attempt_audit_unavailable'); subjectFailure(E.AUDIT_UNAVAILABLE, '操作未受理，审计暂不可用', 503); }
  }
  async attempt<T>(ctx: EnterpriseAuditContext, action: AuditAction, work: () => Promise<T>, detail: Record<string, unknown> = {}): Promise<T> {
    try { return await work(); }
    catch (error) { if (!ctx.reported) await this.rejected(ctx, action, this.errorCode(error), detail);
      if (error instanceof HttpException) throw error;
      subjectFailure(E.STATE_CONFLICT, '操作暂不可用，未完成', 503);
    }
  }
  // EAC09 must call this after request creation/consumption in its SAME transaction.
  async acceptedWithTx(tx: Prisma.TransactionClient, ctx: EnterpriseAuditContext, requestId: string) {
    const request = await tx.enterpriseAdminCreationRequest.findUnique({ where: { id: requestId } });
    if (!request || ctx.operatorType !== 'ADMIN' || request.createdByAdminId !== ctx.operatorId) subjectFailure(E.STATE_CONFLICT, '受理审计关联不一致');
    const upload = await tx.enterpriseAdminLicenseUpload.findUnique({ where: { id: request.licenseUploadId } });
    if (upload?.status !== 'CONSUMED') subjectFailure(E.STATE_CONFLICT, '执照尚未关联，不能记录已受理');
    const verification = await tx.userVerification.findUnique({ where: { id: request.verificationId } });
    const summary = this.subjectDetail(verification?.uscc ?? '');
    if (!summary.usccKey) subjectFailure(E.AUDIT_UNAVAILABLE, '受理审计主体摘要不可用', 503);
    return this.appendWithTx(tx, { ...ctx, correlationId: request.id }, 'ACCEPTED', request.id, {
      ...summary,
      ownerUserId: request.ownerUserId, verificationId: request.verificationId, applicationId: request.applicationId,
      sessionId: request.uploadSessionId, uploadId: request.licenseUploadId,
      source: request.source, verificationMethod: request.verificationMethod, paymentMode: request.paymentMode,
    }, request.id, null, request.idempotencyKey);
  }
  // EAC10 producers call this AFTER their fenced status write, in the same tx.
  // A state observation is not a proof of downstream resource completeness.
  async provisioningStateWithTx(tx: Prisma.TransactionClient, verificationId: string, transitionId: string, errorCode?: string) {
    const request = await tx.enterpriseAdminCreationRequest.findUnique({ where: { verificationId } });
    if (!request) return null; // Legacy self-service continues its existing USER/SYSTEM events.
    const provisioning = await tx.enterpriseAccountProvisioning.findUnique({ where: { verificationId } });
    if (!provisioning || !['PENDING', 'VERIFYING', 'PROVISIONING', 'ACTIVE', 'FAILED_RETRYABLE', 'FAILED_FINAL', 'VOIDING', 'VOIDED'].includes(provisioning.status)) {
      subjectFailure(E.STATE_CONFLICT, '审计开通状态不可核实');
    }
    const ctx: EnterpriseAuditContext = { attemptId: transitionId, correlationId: request.id, operatorType: 'SYSTEM', operatorId: null };
    const safeError = errorCode ? (Object.values(E).includes(errorCode as typeof E[keyof typeof E]) ? errorCode : E.STATE_CONFLICT) : null;
    return this.appendWithTx(tx, ctx, 'PROVISION_STATE_CHANGED', JSON.stringify([request.id, transitionId]), {
      verificationId, applicationId: request.applicationId, ownerUserId: request.ownerUserId, provisioningStatus: provisioning.status,
      source: request.source, verificationMethod: request.verificationMethod, paymentMode: request.paymentMode,
    }, request.id, safeError);
  }
}
