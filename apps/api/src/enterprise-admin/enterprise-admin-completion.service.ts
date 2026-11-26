import { Injectable, Optional } from '@nestjs/common';
import { Prisma, EnterpriseAdminCreationRequest } from '@prisma/client';
import { EnterpriseAdminCreationRecord, EnterpriseAdminError as E, EnterpriseAdminListInput, EnterpriseAdminPublicStatus,
  EnterpriseAdminHistoryInput, EnterpriseAdminHistory, ENTERPRISE_ADMIN_HISTORY_ACTIONS, ErrorCode } from '@ruidong/shared';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';
import { BillingEnterpriseAccountClient } from '../billing/billing-provisioning.client';
import { EnterpriseProofInput, EnterpriseProvisioningProof, parseEnterpriseProof, proofComplete } from '../billing/enterprise-provisioning-proof';
import { EnterpriseSubjectInvariantError } from '../verification/enterprise-provisioning-outbox.service';
import type { EnterpriseProvisioningPayload } from '../verification/enterprise-provisioning.service';
import { subjectFailure } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { readAdminView, adminAdmitted, adminCompleteLocal, adminSealed, adminJobValid } from './enterprise-admin-state';
import { EnterpriseAdminRecoveryPolicyService } from './enterprise-admin-recovery-policy.service';

export interface EnterpriseExecution { jobId: string; claimToken: string; }
type Client = Prisma.TransactionClient;

@Injectable()
export class EnterpriseAdminCompletionService {
  constructor(private readonly prisma: PrismaService, private readonly billing: BillingEnterpriseAccountClient,
    private readonly phones: PhoneLookupService, private readonly keys: EnterpriseSubjectKeyService,
    @Optional() private readonly recoveryPolicy?: EnterpriseAdminRecoveryPolicyService) {}
  request(verificationId: string, tx: Client = this.prisma) { return tx.enterpriseAdminCreationRequest.findUnique({ where: { verificationId } }); }
  async licenseVerificationId(requestId: string) {
    const request = await this.prisma.enterpriseAdminCreationRequest.findUnique({ where: { id: requestId } });
    if (!request || request.source !== 'ADMIN_ASSISTED') subjectFailure(E.NOT_FOUND, '未找到代办记录', 404);
    return request.verificationId;
  }
  async lockOwner(tx: Client, userId: string) { await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`; }
  async assertExecution(tx: Client, execution?: EnterpriseExecution) {
    if (!execution) return;
    await tx.$queryRaw`SELECT id FROM onboarding_provisioning_outbox WHERE id = ${execution.jobId} FOR UPDATE`;
    const job = await tx.onboardingProvisioningOutbox.findUnique({ where: { id: execution.jobId } });
    if (!job || job.status !== 'PROCESSING' || job.claimedBy !== execution.claimToken) throw new EnterpriseSubjectInvariantError('enterprise_provision_execution_fenced');
  }
  async assertWorker(tx: Client, payload: EnterpriseProvisioningPayload, execution?: EnterpriseExecution) {
    const request = await this.request(payload.verificationId, tx);
    if (!request) return null;
    if (!this.recoveryPolicy) throw new EnterpriseSubjectInvariantError('enterprise_admin_recovery_policy_unavailable');
    await this.assertExecution(tx, execution);
    const view = await this.local(tx, request);
    if (!execution || view.job?.id !== execution.jobId || !adminJobValid(view)) throw new EnterpriseSubjectInvariantError('enterprise_provision_job_scope_invalid');
    if (this.recoveryPolicy) {
      const full = await this.recoveryPolicy.readWithTx(tx, request.id);
      if (this.recoveryPolicy.ownerReason(full)) throw new EnterpriseSubjectInvariantError('enterprise_provision_admission_evidence_invalid');
    }
    if (!this.admitted(view) || request.ownerUserId !== payload.userId || view.ver?.userId !== payload.userId
      || view.ver.uscc !== payload.uscc || this.phones.keyForStoredPhone(view.user?.phone) !== request.ownerPhoneLookupKey
      || (view.identity?.currentType === 'ENTERPRISE' && view.identity.currentVerificationId !== payload.verificationId)) {
      throw new EnterpriseSubjectInvariantError('enterprise_provision_owner_or_admission_changed');
    }
    const others = await tx.enterpriseAccountProvisioning.count({ where: { userId: payload.userId, verificationId: { not: payload.verificationId }, status: 'ACTIVE' } });
    if (others) throw new EnterpriseSubjectInvariantError('enterprise_provision_other_owner');
    return request;
  }
  async proof(input: EnterpriseProofInput, uscc: string) {
    let proof: EnterpriseProvisioningProof;
    try { proof = parseEnterpriseProof(await this.billing.provisioningProof(input), input); }
    catch { subjectFailure(E.BILLING_UNAVAILABLE, '无法核实完整开通资源', 503); }
    if (!proofComplete(proof, uscc)) subjectFailure(E.RESOURCE_INCOMPLETE, '开通资源不完整或归属已变化');
    return proof;
  }
  receipt(payload: EnterpriseProvisioningPayload, proof: EnterpriseProvisioningProof): Prisma.InputJsonObject {
    return { version: 1, verificationId: payload.verificationId, accountId: proof.accountId, tenantId: proof.tenantId,
      ownerUserId: proof.ownerUserId, observedAt: proof.observedAt,
      proofHash: createHash('sha256').update(JSON.stringify(proof)).digest('hex') };
  }
  async local(tx: Client, request: EnterpriseAdminCreationRequest) {
    return readAdminView(tx, request, this.keys);
  }
  admitted(v: Awaited<ReturnType<EnterpriseAdminCompletionService['local']>>) {
    return adminAdmitted(v);
  }
  completeLocal(v: Awaited<ReturnType<EnterpriseAdminCompletionService['local']>>, accountId = v.prov?.billingAccountId, activating = false) {
    return adminCompleteLocal(v, accountId, activating);
  }
  private sealed(v: Awaited<ReturnType<EnterpriseAdminCompletionService['local']>>) {
    return adminSealed(v);
  }
  private ownerPhone(v: Awaited<ReturnType<EnterpriseAdminCompletionService['local']>>): string | null {
    const snapshot = this.phones.readSnapshot(v.request.ownerPhoneCiphertext);
    if (snapshot) return snapshot;
    const legacy = this.phones.readSnapshot(v.user?.phone);
    return legacy && this.phones.keyFor(legacy) === v.request.ownerPhoneLookupKey ? legacy : null;
  }
  private dto(v: Awaited<ReturnType<EnterpriseAdminCompletionService['local']>>): EnterpriseAdminCreationRecord {
    const raw = v.prov?.status ?? null;
    const status: Record<string, EnterpriseAdminPublicStatus> = { PENDING: 'SUBMITTED', VERIFYING: 'SUBMITTED', PROVISIONING: 'PROVISIONING',
      ACTIVE: 'SUCCEEDED', FAILED_RETRYABLE: 'FAILED_RETRYABLE', FAILED_FINAL: 'FAILED_MANUAL', VOIDING: 'VOIDING', VOIDED: 'VOIDED' };
    let publicStatus = raw ? status[raw] ?? 'FAILED_MANUAL' : 'FAILED_MANUAL';
    let errorCode: string | null = null;
    if (raw === 'ACTIVE' && (!this.sealed(v) || !this.completeLocal(v))) { publicStatus = 'FAILED_MANUAL'; errorCode = E.RESOURCE_INCOMPLETE; }
    if (raw !== 'ACTIVE' && v.job?.status === 'EXHAUSTED' && publicStatus !== 'VOIDED' && publicStatus !== 'VOIDING') publicStatus = 'FAILED_MANUAL';
    if (['FAILED_MANUAL', 'FAILED_RETRYABLE'].includes(publicStatus)) errorCode ??= Object.values(E).includes(v.prov?.lastError as typeof E[keyof typeof E]) ? v.prov!.lastError : E.STATE_CONFLICT;
    const canRetry = false; // Only the same external + locked recovery policy may authorize retry.
    return { requestId: v.request.id, applicationId: v.request.applicationId, verificationId: v.request.verificationId,
      source: 'ADMIN_ASSISTED', verificationMethod: 'ADMIN_OFFLINE', paymentMode: 'ADMIN_WAIVED', enterpriseName: v.ver?.enterpriseName ?? '', uscc: v.ver?.uscc ?? '',
      ownerUserId: v.request.ownerUserId, ownerPhone: this.ownerPhone(v), ownerPhoneMasked: v.request.ownerPhoneMasked,
      createdByAdminId: v.request.createdByAdminId, createdAt: v.request.createdAt.toISOString(),
      publicStatus, provisioningStatus: raw, tenantId: v.prov?.tenantId ?? null, billingAccountId: v.prov?.billingAccountId ?? null, canRetry,
      errorCode, errorMessage: errorCode ? (errorCode === E.RESOURCE_INCOMPLETE ? '资源不完整，请核实原记录' : '原记录未完成，请核实状态或按原记录恢复') : null };
  }
  // Replay returns the sealed, authoritative local result without any external dependency.
  async record(id: string, inspectExternal = true): Promise<EnterpriseAdminCreationRecord> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const request = await this.prisma.enterpriseAdminCreationRequest.findUnique({ where: { id } });
      if (!request) subjectFailure(E.NOT_FOUND, '未找到代办记录', 404);
      const view = await this.prisma.$transaction(tx => this.local(tx, request), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
      const dto = this.dto(view);
      if (inspectExternal && this.recoveryPolicy && dto.publicStatus !== 'SUCCEEDED') {
        const assessed = await this.recoveryPolicy.inspect(id);
        if (JSON.stringify(assessed.snapshot.view) !== JSON.stringify(view)) continue;
        dto.recovery = assessed.decision;
        dto.canRetry = assessed.decision.kind === 'RETRY';
      }
      if (inspectExternal && dto.publicStatus === 'SUCCEEDED') {
        try { await this.proof({ verificationId: request.verificationId, accountId: dto.billingAccountId!, tenantId: dto.tenantId!, ownerUserId: view.ver!.userId }, dto.uscc); }
        catch (error) {
          if ((error as { getResponse?: () => { code?: string } }).getResponse?.()?.code !== E.RESOURCE_INCOMPLETE) throw error;
          dto.publicStatus = 'FAILED_MANUAL'; dto.errorCode = E.RESOURCE_INCOMPLETE; dto.errorMessage = '资源不完整或归属已变化，请核实原记录'; dto.canRetry = false;
        }
        const after = await this.prisma.$transaction(tx => this.local(tx, request), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
        if (JSON.stringify(after) !== JSON.stringify(view)) continue;
      }
      return dto;
    }
    subjectFailure(E.STATE_CONFLICT, '查询期间资源状态变化，请重试', 503);
  }
  async resolve(adminId: string, key: string) {
    const request = await this.prisma.enterpriseAdminCreationRequest.findUnique({ where: { createdByAdminId_idempotencyKey: { createdByAdminId: adminId, idempotencyKey: key } } });
    return { found: Boolean(request), record: request ? await this.record(request.id) : null };
  }
  async history(id: string, input: EnterpriseAdminHistoryInput): Promise<EnterpriseAdminHistory> {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const request = await tx.enterpriseAdminCreationRequest.findUnique({where:{id}});
      if (!request || request.source !== 'ADMIN_ASSISTED') subjectFailure(E.NOT_FOUND, '未找到代办记录', 404);
      // Include pre-admission refusals only when their verified operator and original key digest both match.
      const scope: Prisma.EnterpriseAdminCreationEventWhereInput = {OR:[{requestId:id},
        {requestId:null,operatorId:request.createdByAdminId,idempotencyKey:createHash('sha256').update(request.idempotencyKey).digest('hex')}]};
      const cursor: Prisma.EnterpriseAdminCreationEventWhereInput = input.beforeAt ? {OR:[
        {createdAt:{lt:new Date(input.beforeAt)}},{createdAt:new Date(input.beforeAt),id:{lt:input.beforeId!}},
      ]} : {};
      const rows = await tx.enterpriseAdminCreationEvent.findMany({where:{AND:[scope,cursor,...(input.operationId?[{correlationId:input.operationId}]:[])]},
        orderBy:[{createdAt:'desc'},{id:'desc'}],take:input.limit+1,
        select:{id:true,action:true,createdAt:true,operatorType:true,operatorId:true,correlationId:true,errorCode:true,detail:true}});
      const page=rows.slice(0,input.limit), hasMore=rows.length>input.limit;
      const codes = new Set<string>([...Object.values(E),...Object.values(ErrorCode)]);
      const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const items: EnterpriseAdminHistory['items'] = page.map(row => {
        const detail = row.detail && typeof row.detail==='object' && !Array.isArray(row.detail) ? row.detail as Record<string,unknown> : {};
        return {id:row.id,createdAt:row.createdAt.toISOString(),
          action:ENTERPRISE_ADMIN_HISTORY_ACTIONS.includes(row.action as never)?row.action as EnterpriseAdminHistory['items'][number]['action']:'UNKNOWN',
          operatorType:row.operatorType==='ADMIN'||row.operatorType==='SYSTEM'?row.operatorType:'UNKNOWN', operatorId:row.operatorId,
          correlationId:uuid.test(row.correlationId)?row.correlationId:null,errorCode:row.errorCode&&codes.has(row.errorCode)?row.errorCode:row.errorCode?'ENTERPRISE_ADMIN_STATE_CONFLICT':null,
          provisioningStatus:['PENDING','VERIFYING','PROVISIONING','ACTIVE','FAILED_RETRYABLE','FAILED_FINAL','VOIDING','VOIDED'].includes(detail.provisioningStatus as string)?detail.provisioningStatus as string:null,
          jobStatus:['PENDING','PROCESSING','FAILED','SUCCEEDED','EXHAUSTED'].includes(detail.jobStatus as string)?detail.jobStatus as string:null,
          attempts:typeof detail.attempts==='number'&&Number.isSafeInteger(detail.attempts)&&detail.attempts>=0?detail.attempts:null};
      });
      const last=page[page.length-1];
      return {items,hasMore,nextCursor:hasMore&&last?{id:last.id,createdAt:last.createdAt.toISOString()}:null,scope:'REQUEST_AND_ORIGINAL_KEY'};
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }
  async list(input: EnterpriseAdminListInput) {
    const where: Prisma.EnterpriseAdminCreationRequestWhereInput = { ...(input.requestId ? { id: input.requestId } : {}), ...(input.ownerUserId ? { ownerUserId: input.ownerUserId } : {}) };
    if (input.uscc) {
      const claim = await this.prisma.enterpriseSubjectClaim.findUnique({ where: { usccKey: this.keys.key(input.uscc) } });
      if (!claim) return { items: [], total: 0, page: input.page, pageSize: input.pageSize };
      where.verificationId = claim.verificationId;
    }
    const orderBy: Prisma.EnterpriseAdminCreationRequestOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];
    if (!input.status) {
      const [rows, total] = await this.prisma.$transaction([this.prisma.enterpriseAdminCreationRequest.findMany({ where, orderBy, skip: (input.page - 1) * input.pageSize, take: input.pageSize }), this.prisma.enterpriseAdminCreationRequest.count({ where })]);
      const items: EnterpriseAdminCreationRecord[] = [];
      for (const row of rows) items.push(await this.record(row.id));
      return { items, total, page: input.page, pageSize: input.pageSize };
    }
    // Exact filtered counts need resource validation, not an inaccurate ACTIVE->SUCCESS SQL shortcut.
    let cursor: string | undefined, scanned = 0, total = 0;
    const items: EnterpriseAdminCreationRecord[] = [], start = (input.page - 1) * input.pageSize;
    for (;;) {
      const rows = await this.prisma.enterpriseAdminCreationRequest.findMany({ where, orderBy, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
      if (!rows.length) break;
      if ((scanned += rows.length) > 10000) subjectFailure(E.STATE_CONFLICT, '无法完整核实筛选，请缩小条件', 503);
      for (const row of rows) { const record = await this.record(row.id); if (record.publicStatus === input.status) { if (total >= start && items.length < input.pageSize) items.push(record); total++; } }
      cursor = rows[rows.length - 1].id;
    }
    return { items, total, page: input.page, pageSize: input.pageSize };
  }
}
