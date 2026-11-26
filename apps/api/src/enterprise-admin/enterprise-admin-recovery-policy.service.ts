import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { EnterpriseAdminError as E, EnterpriseAdminRecoveryDecision as Decision, EnterpriseAdminRecoveryReport } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { BillingEnterpriseAccountClient } from '../billing/billing-provisioning.client';
import { parseEnterpriseReconcile } from '../billing/enterprise-provisioning-reconcile';
import { parseEnterpriseSubjectCheck } from '../billing/enterprise-subject-check';
import { parseEnterpriseProof, proofComplete } from '../billing/enterprise-provisioning-proof';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { subjectFailure } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { readAdminView, AdminView, adminAdmitted, adminCompleteLocal, adminSealed, adminJobValid, adminFingerprintValid } from './enterprise-admin-state';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
export const recoveryDecision = (kind: Decision['kind'], reason: string, message: string, action: Decision['action']): Decision => ({ kind, reason, message, action });
const manual = (reason: string) => {
  const guidance: Record<string, string> = {
    WALLET_MISSING_CHECK_LEDGER: '企业钱包缺失，请由账务维护人员核对原钱包及账务记录，不能补零钱包',
    OWNER_TRANSFERRED: '企业已转让，请核对当前Owner；原指定Owner不能重试此申请',
    MISSING_JOB_AFTER_EXECUTION: '原任务缺失且已有执行记录，请核对备份和累计尝试次数，不能自动补初次任务',
    JOB_EVIDENCE_INVALID: '任务资料不一致，请由运维核实原任务、执行记录和预算，不能强制重排',
    JOB_LEASE_INVALID: '执行租约资料不完整，请由运维核实原执行记录和预算，不能清零或强制重排',
    BILLING_TOMBSTONE: '原企业已有回收墓碑，请由具备企业管理权限的运营核实原回收结果',
    ACTIVE_EVIDENCE_INVALID: '原完成回执或关系不完整，请核实原企业资源，不能重新开户',
    ACTIVE_RESOURCES_INCOMPLETE: '原开通后资源已变化，请核实当前企业资源，不能重新开户',
  };
  return recoveryDecision('MANUAL', reason, guidance[reason] ?? '原记录需人工核实，请按原资源和既有管理流程处理', 'CHECK_ORIGINAL_RESOURCES');
};
@Injectable()
export class EnterpriseAdminRecoveryPolicyService {
  constructor(private readonly prisma: PrismaService, private readonly billing: BillingEnterpriseAccountClient,
    private readonly phones: PhoneLookupService, private readonly keys: EnterpriseSubjectKeyService, private readonly config: ConfigService) {}
  async readWithTx(tx: Prisma.TransactionClient, requestId: string) {
    const request = await tx.enterpriseAdminCreationRequest.findUnique({ where: { id: requestId } });
    if (!request) subjectFailure(E.NOT_FOUND, '未找到代办记录', 404);
    const view = await readAdminView(tx, request, this.keys);
    const root = view.tenant ?? await tx.tenant.findUnique({ where: { slug: `enterprise-${request.verificationId}` } });
    const [member, upload, session, file, accepted, acceptedCount, executionEvents, otherOwner, otherSubject, clock] = await Promise.all([
      root ? tx.tenantMember.findUnique({ where: { tenantId_userId: { tenantId: root.id, userId: view.ver?.userId ?? request.ownerUserId } } }) : null,
      tx.enterpriseAdminLicenseUpload.findUnique({ where: { id: request.licenseUploadId } }),
      tx.enterpriseAdminUploadSession.findUnique({ where: { id: request.uploadSessionId } }),
      view.ver?.licenseFileId ? tx.enterpriseVerificationFile.findUnique({ where: { id: view.ver.licenseFileId } }) : null,
      tx.enterpriseAdminCreationEvent.findFirst({ where: { requestId, action: 'ACCEPTED' } }),
      tx.enterpriseAdminCreationEvent.count({ where: { requestId, action: 'ACCEPTED' } }),
      tx.enterpriseAdminCreationEvent.count({ where: { requestId, action: { in: ['OUTBOX_CLAIMED', 'OUTBOX_REJECTED', 'PROVISION_STATE_CHANGED', 'RETRY_QUEUED', 'RECOVERY_JOB_SETTLED'] } } }),
      tx.tenant.count({ where: { ownerUserId: request.ownerUserId, type: 'enterprise', deletedAt: null, slug: { not: `enterprise-${request.verificationId}` } } }),
      tx.enterpriseAccountProvisioning.count({ where: { userId: request.ownerUserId, verificationId: { not: request.verificationId }, status: { notIn: ['VOIDED', 'FAILED_FINAL'] } } }),
      tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`,
    ]);
    let mappedUserId: string | null = null, phoneAmbiguous = false;
    if (view.user?.phone) {
      try { mappedUserId = (await this.phones.findUser(view.user.phone, tx))?.id ?? null; }
      catch { phoneAmbiguous = true; }
    }
    return { view, root, member, upload, session, file, accepted, acceptedCount, executionEvents, otherOwner, otherSubject,
      mappedUserId, phoneAmbiguous, now: clock[0].now };
  }
  snapshot(id: string) { return this.prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    return this.readWithTx(tx, id);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }); }
  same(a: RecoverySnapshot, b: RecoverySnapshot) { return this.signature(a) === this.signature(b); }
  private signature(s: RecoverySnapshot) { const { now, ...data } = s; return hash(JSON.stringify(data)); }
  originValid(s: RecoverySnapshot) {
    const v = s.view, r = v.request, a = s.accepted;
    const d = a?.detail as Record<string, unknown> | null;
    return Boolean(r.source === 'ADMIN_ASSISTED' && r.verificationMethod === 'ADMIN_OFFLINE' && r.paymentMode === 'ADMIN_WAIVED'
      && r.fingerprintVersion === 1 && s.acceptedCount === 1 && a?.operatorType === 'ADMIN' && a.operatorId === r.createdByAdminId
      && a.idempotencyKey === hash(r.idempotencyKey) && a.dedupKey && a.fingerprint
      && d?.verificationId === r.verificationId && d.applicationId === r.applicationId && d.ownerUserId === r.ownerUserId
      && d.usccKey === v.claim?.usccKey && d.source === r.source && d.paymentMode === r.paymentMode
      && s.session?.uploaderAdminId === r.createdByAdminId && s.upload?.sessionId === r.uploadSessionId && s.upload.status === 'CONSUMED'
      && s.upload.consumedAt && !s.upload.cleanupOwner && s.file?.status === 'active' && s.file.kind === 'license'
      && s.file.userId === v.ver?.userId && s.file.verificationId === r.verificationId && s.file.objectKey === s.upload.objectKey
      && s.file.sha256 === s.upload.sha256 && s.file.size === s.upload.size && v.ver?.licenseObjectKey === s.upload.objectKey);
  }
  ownerReason(s: RecoverySnapshot) {
    const v = s.view;
    if (!v.user?.isActive || v.user.deletedAt) return 'OWNER_INACTIVE';
    if (v.ver?.userId !== v.request.ownerUserId) return 'OWNER_TRANSFERRED';
    if (s.phoneAmbiguous || s.mappedUserId !== v.request.ownerUserId) return 'PHONE_AMBIGUOUS';
    if (this.phones.keyForStoredPhone(v.user.phone) !== v.request.ownerPhoneLookupKey) return 'PHONE_CHANGED';
    if (v.user.phoneLookupKey !== v.request.ownerPhoneLookupKey) return 'PHONE_KEY_CHANGED';
    if (!adminAdmitted(v) || !adminFingerprintValid(v) || !this.originValid(s)) return 'ADMISSION_EVIDENCE_INVALID';
    if (s.otherOwner || s.otherSubject || (v.identity?.currentType === 'ENTERPRISE' && v.identity.currentVerificationId !== v.request.verificationId)) return 'OTHER_ENTERPRISE_SUBJECT';
    if (s.root && (s.root.slug !== `enterprise-${v.request.verificationId}` || s.root.ownerUserId !== v.request.ownerUserId
      || s.root.type !== 'enterprise' || s.root.deletedAt || s.root.status !== 'active' || (v.prov?.tenantId && v.prov.tenantId !== s.root.id))) return 'USER_TENANT_INVALID';
    if (s.member && (s.member.role !== 'owner' || s.member.status !== 'active')) return 'USER_OWNER_MEMBER_INVALID';
    if (s.root?.billingAccountId && s.root.billingAccountId !== v.prov?.billingAccountId) return 'USER_ACCOUNT_BINDING_CHANGED';
    return null;
  }
  leaseStale(s: RecoverySnapshot) {
    const ms = Number(this.config.get('ONBOARDING_PROVISIONING_STALE_LOCK_MS') ?? 300000);
    return Boolean(s.view.job?.lockedAt && s.view.job.lockedAt.getTime() < s.now.getTime() - (Number.isFinite(ms) && ms > 0 ? Math.trunc(ms) : 300000));
  }
  async assess(s: RecoverySnapshot, executing = false): Promise<RecoveryAssessment> {
    const v = s.view, j = v.job;
    let accountId = v.prov?.billingAccountId ?? null;
    const result = (decision: Decision): RecoveryAssessment => ({ snapshot: s, accountId, decision });
    if (j?.status === 'PROCESSING' && (!j.lockedAt || !Number.isFinite(j.lockedAt.getTime()) || !j.claimedBy)) return result(manual('JOB_LEASE_INVALID'));
    if (v.prov?.status === 'ACTIVE') {
      if (!adminSealed(v) || !adminCompleteLocal(v) || !this.originValid(s)) return result(manual('ACTIVE_EVIDENCE_INVALID'));
      try {
        const proof = parseEnterpriseProof(await this.billing.provisioningProof({ verificationId: v.request.verificationId, accountId: v.prov.billingAccountId!, tenantId: v.prov.tenantId!, ownerUserId: v.ver!.userId }),
          { verificationId: v.request.verificationId, accountId: v.prov.billingAccountId!, tenantId: v.prov.tenantId!, ownerUserId: v.ver!.userId });
        if (!proofComplete(proof, v.ver!.uscc!)) return result(manual('ACTIVE_RESOURCES_INCOMPLETE'));
      } catch { return result(recoveryDecision('UNKNOWN', 'BILLING_UNAVAILABLE', '依赖暂不可用，尚不能判断恢复资格', 'WAIT_FOR_DEPENDENCY')); }
      if (!adminJobValid(v)) return result(manual('ACTIVE_JOB_INVALID'));
      if (j!.status === 'SUCCEEDED') return result(recoveryDecision('NONE', 'COMPLETE', '原记录资源完整', 'NONE'));
      if (['PENDING', 'FAILED'].includes(j!.status) || (j!.status === 'PROCESSING' && this.leaseStale(s))) return result(recoveryDecision('SETTLE_ACTIVE', 'ACTIVE_JOB_UNSETTLED', '开通已完整提交，可核实后结算原任务', 'RECOVER_ORIGINAL'));
      return result(j!.status === 'PROCESSING' ? recoveryDecision('PROCESSING', 'LIVE_LEASE', '原任务仍有有效执行租约', 'WAIT_FOR_WORKER') : manual('ACTIVE_JOB_TERMINAL_CONFLICT'));
    }
    if (!v.prov || ['FAILED_FINAL', 'VOIDING', 'VOIDED'].includes(v.prov.status)) return result(recoveryDecision('MANUAL', 'TERMINAL_OR_VOIDED', '原记录不可普通重试，请按既有管理权限核实或继续回收', 'USE_EXISTING_MANAGE'));
    const owner = this.ownerReason(s); if (owner) return result(manual(owner));
    if (j && (!adminJobValid(v) || (j.status !== 'PROCESSING' && (j.lockedAt || j.claimedBy)))) return result(manual('JOB_EVIDENCE_INVALID'));
    if (j && ((executing ? j.attempts > j.maxAttempts : j.attempts >= j.maxAttempts) || ['EXHAUSTED', 'SUCCEEDED'].includes(j.status))) return result(manual('JOB_TERMINAL_OR_EXHAUSTED'));
    if (!executing && j?.status === 'PROCESSING' && !this.leaseStale(s)) return result(recoveryDecision('PROCESSING', 'LIVE_LEASE', '原任务正在执行', 'WAIT_FOR_WORKER'));
    if (!j && (v.prov.status !== 'PENDING' || v.prov.tenantId || v.prov.billingAccountId || v.prov.completionVerifiedAt || s.root || s.executionEvents)) return result(manual('MISSING_JOB_AFTER_EXECUTION'));
    try {
      const subject = parseEnterpriseSubjectCheck(await this.billing.checkEnterpriseSubject(v.ver!.uscc!), v.ver!.uscc!);
      if (subject.truncated) throw new Error('truncated subject');
      const reconcile = parseEnterpriseReconcile(await this.billing.reconcileEnterpriseProvisioning(v.request.verificationId));
      if (reconcile.tombstoned) return result(manual('BILLING_TOMBSTONE'));
      if (reconcile.accounts.some(a => a.status === 'active_pending_manual' || (a.balanceUsd !== null && new Prisma.Decimal(a.balanceUsd).lt(0)))) return result(manual('BILLING_BALANCE_MANUAL'));
      if (reconcile.accountCount > 1 || subject.accounts.some(a => a.verificationId !== v.request.verificationId || a.ownerUserId !== v.request.ownerUserId || a.type !== 'enterprise' || a.deletedAt || a.quarantinedAt || a.status !== 'active')) return result(manual('BILLING_HISTORY_OR_OWNER_CONFLICT'));
      if (subject.accounts.length !== reconcile.accountCount || subject.accounts.some(a => !reconcile.accounts.some(r => r.accountId === a.accountId))) throw new Error('contradictory subject/reconcile');
      if (!reconcile.accountCount) {
        if (accountId || s.root?.billingAccountId) return result(manual('KNOWN_ACCOUNT_MISSING'));
      } else {
        const observed = subject.accounts[0].accountId;
        if (accountId && accountId !== observed) return result(manual('ACCOUNT_ID_CHANGED'));
        accountId = observed;
        if (!s.root) return result(manual('USER_TENANT_MISSING_WITH_ACCOUNT'));
        const input = { verificationId: v.request.verificationId, accountId, tenantId: s.root.id, ownerUserId: v.request.ownerUserId };
        const p = parseEnterpriseProof(await this.billing.provisioningProof(input), input);
        if (p.accountCount !== reconcile.accountCount || p.tombstoned !== reconcile.tombstoned) throw new Error('contradictory proof/reconcile');
        if (p.tombstoned || p.accountCount !== 1 || !p.account || p.account.verificationId !== input.verificationId || p.account.ownerUserId !== input.ownerUserId || p.account.uscc !== v.ver!.uscc
          || p.account.type !== 'enterprise' || p.account.status !== 'active' || p.account.deletedAt || p.account.quarantinedAt) return result(manual('BILLING_ACCOUNT_INVALID'));
        if (!p.walletExists) return result(manual('WALLET_MISSING_CHECK_LEDGER'));
        if (p.ownerMember && (p.ownerMember.role !== 'owner' || p.ownerMember.status !== 'active')) return result(manual('BILLING_OWNER_MEMBER_INVALID'));
        if (p.tenant && (p.tenant.type !== 'enterprise' || p.tenant.status !== 'active' || p.tenant.deletedAt || p.tenant.ownerUserId !== input.ownerUserId || (p.tenant.billingAccountId && p.tenant.billingAccountId !== accountId))) return result(manual('BILLING_TENANT_INVALID'));
        if (p.tenantMember && (p.tenantMember.role !== 'owner' || p.tenantMember.status !== 'active')) return result(manual('BILLING_TENANT_MEMBER_INVALID'));
      }
    } catch { return result(recoveryDecision('UNKNOWN', 'BILLING_UNAVAILABLE', '依赖暂不可用，尚不能判断恢复资格', 'WAIT_FOR_DEPENDENCY')); }
    if (!j) return result(recoveryDecision('REPAIR_MISSING_JOB', 'VIRGIN_JOB_MISSING', '受理证据完整且尚未执行，可补原初次任务', 'RECOVER_ORIGINAL'));
    if (j.status === 'PROCESSING') return result(recoveryDecision('TAKEOVER', 'STALE_LEASE', '原任务租约过期，可由原Worker安全接管', 'WAIT_FOR_WORKER'));
    if (!['PENDING', 'FAILED'].includes(j.status)) return result(manual('JOB_STATE_UNKNOWN'));
    if (v.prov.status === 'FAILED_RETRYABLE') return result(recoveryDecision('RETRY', 'RETRYABLE_ORIGINAL', '可按原记录排队重试', 'RETRY_ORIGINAL'));
    if (['PENDING', 'VERIFYING', 'PROVISIONING'].includes(v.prov.status)) return result(recoveryDecision('QUEUED', 'ORIGINAL_JOB_QUEUED', '原任务已持久化，等待Worker推进', 'WAIT_FOR_WORKER'));
    return result(manual('PROVISIONING_STATE_UNKNOWN'));
  }
  async inspect(id: string) {
    for (let n = 0; n < 2; n++) {
      const s = await this.snapshot(id), a = await this.assess(s), after = await this.snapshot(id);
      if (this.same(s, after)) return a;
    }
    subjectFailure(E.STATE_CONFLICT, '核实期间原记录发生变化，请重试', 503);
  }
  report(a: RecoveryAssessment): EnterpriseAdminRecoveryReport {
    const s = a.snapshot, v = s.view;
    return { requestId: v.request.id, verificationId: v.request.verificationId, applicationId: v.request.applicationId,
      ownerUserId: v.request.ownerUserId, currentOwnerUserId: v.ver?.userId ?? null, tenantId: s.root?.id ?? null, billingAccountId: a.accountId,
      observedAt: s.now.toISOString(), decision: a.decision };
  }
}
export type RecoverySnapshot = Awaited<ReturnType<EnterpriseAdminRecoveryPolicyService['readWithTx']>>;
export type RecoveryAssessment = { snapshot: RecoverySnapshot; decision: Decision; accountId: string | null };
