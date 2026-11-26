import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { EnterpriseAdminError as E } from '@ruidong/shared';
import { parseEnterpriseReconcile } from '../billing/enterprise-provisioning-reconcile';
import { BillingEnterpriseAccountClient } from '../billing/billing-provisioning.client';
import { parseEnterpriseSubjectCheck } from '../billing/enterprise-subject-check';
import { PrismaService } from '../prisma/prisma.service';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';
import { EnterpriseOwnerEligibilityService, subjectFailure } from './enterprise-owner-eligibility.service';

export interface SelfSubjectPreflight { uscc: string; key: string; verificationId: string | null }
export interface SubjectActor { type: 'USER' | 'ADMIN' | 'SYSTEM'; id: string | null }

@Injectable()
export class EnterpriseSubjectClaimService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService,
    private readonly keys: EnterpriseSubjectKeyService, private readonly billing: BillingEnterpriseAccountClient,
    private readonly owners: EnterpriseOwnerEligibilityService) {}

  get enabled(): boolean { return String(this.config.get('ENTERPRISE_SUBJECT_CLAIMS_ENABLED')).toLowerCase() === 'true'; }
  requireReady(): void {
    if (!this.enabled || String(this.config.get('ENTERPRISE_SUBJECT_CLAIMS_READY')).toLowerCase() !== 'true') {
      subjectFailure(E.DISABLED, '共同占用保护尚未完成启用准备', 503);
    }
    // Validates the independent key even for readers; never substitute a plaintext key.
    try { this.keys.key('91310000MA00000001'); }
    catch { subjectFailure(E.DISABLED, '企业主体独立密钥未就绪', 503); }
  }
  canonical(value: string): string {
    const canonical = this.keys.normalize(value);
    if (!canonical) subjectFailure(E.INVALID_INPUT, '统一社会信用代码格式不正确', 400);
    return canonical;
  }
  async checkBilling(uscc: string): Promise<void> {
    let result;
    try { result = parseEnterpriseSubjectCheck(await this.billing.checkEnterpriseSubject(uscc), uscc); }
    catch { subjectFailure(E.BILLING_UNAVAILABLE, '无法核实 Billing 企业占用', 503); }
    if (result.truncated) subjectFailure(E.BILLING_UNAVAILABLE, '企业占用查询被截断', 503);
    if (result.occupied) subjectFailure(E.USCC_CONFLICT, '该代码存在企业账户或历史占用，请人工处理');
  }
  async reconcileOutsideTransaction(verificationId: string): Promise<void> {
    let result;
    try {
      result = parseEnterpriseReconcile(await this.billing.reconcileEnterpriseProvisioning(verificationId));
    } catch { subjectFailure(E.BILLING_UNAVAILABLE, '无法可靠核实原企业回收状态', 503); }
    if (result.tombstoned || result.accountCount) subjectFailure(E.USCC_CONFLICT, '原企业存在墓碑或账户历史，请人工处理');
  }
  async prepareSelf(userId: string, code: string): Promise<SelfSubjectPreflight> {
    this.requireReady();
    const uscc = this.canonical(code), key = this.keys.key(uscc);
    const old = await this.prisma.userVerification.findUnique({ where: { userId_type_releaseSlot: { userId, type: 'ENTERPRISE', releaseSlot: 'live' } } });
    if (old) {
      if (this.keys.normalize(old.uscc) !== uscc) subjectFailure(E.STATE_CONFLICT, '改码需人工核实旧主体，不能覆盖原认证');
      await this.assertClaim(this.prisma, old.id, userId, uscc);
      await this.reconcileOutsideTransaction(old.id);
    }
    await this.checkBilling(uscc);
    return { uscc, key, verificationId: old?.id ?? null };
  }
  async lockForAdmission(tx: Prisma.TransactionClient, codes: string[], userIds: string[]): Promise<void> {
    this.requireReady();
    const keys = [...new Set(codes.map(code => this.keys.key(this.canonical(code))))].sort();
    for (const key of keys) await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(826104, hashtext(${key}::text))::text`);
    await this.owners.lockUsers(tx, userIds);
  }
  async recheckSelf(tx: Prisma.TransactionClient, userId: string, preflight: SelfSubjectPreflight): Promise<void> {
    const live = await tx.userVerification.findUnique({ where: { userId_type_releaseSlot: { userId, type: 'ENTERPRISE', releaseSlot: 'live' } } });
    if ((live?.id ?? null) !== preflight.verificationId || (live && this.keys.normalize(live.uscc) !== preflight.uscc)) {
      subjectFailure(E.STATE_CONFLICT, '核验期间企业主体发生变化，请重新提交');
    }
    if (live) {
      await this.assertClaim(tx, live.id, userId, preflight.uscc);
      const application = await tx.enterpriseOnboardingApplication.findUnique({ where: { verificationId: live.id } });
      if (application?.creationSource === 'ADMIN_ASSISTED' || (application && !['AWAITING_PAYMENT', 'REJECTED'].includes(application.reviewStatus))) {
        subjectFailure(E.APPLICATION_CONFLICT, '原申请不可通过自助重置');
      }
    }
    await this.owners.assertEligible(tx, userId, live?.id);
  }
  // users locks must already be held. Acquiring the actual claim row here never takes a USCC latch.
  async acquire(tx: Prisma.TransactionClient, uscc: string, userId: string, verificationId: string, actor: SubjectActor): Promise<void> {
    this.requireReady();
    const canonical = this.canonical(uscc), key = this.keys.key(canonical);
    await tx.$queryRaw(Prisma.sql`SELECT uscc_key FROM enterprise_subject_claims WHERE uscc_key = ${key} FOR UPDATE`);
    const prior = await tx.enterpriseSubjectClaim.findUnique({ where: { usccKey: key } });
    if (prior) {
      if (prior.verificationId !== verificationId || prior.userId !== userId || prior.releasedAt) subjectFailure(E.USCC_CONFLICT, '企业代码已被占用，历史释放不能自动复用');
      return;
    }
    const verification = await tx.userVerification.findUnique({ where: { id: verificationId } });
    if (!verification || verification.type !== 'ENTERPRISE' || verification.userId !== userId || verification.releasedAt || this.keys.normalize(verification.uscc) !== canonical) subjectFailure(E.STATE_CONFLICT, '认证与占用不一致');
    await tx.enterpriseSubjectClaim.create({ data: { usccKey: key, verificationId, userId } });
    await tx.userVerificationEvent.create({ data: { userId, type: 'ENTERPRISE', action: 'ENTERPRISE_SUBJECT_CLAIMED',
      operatorType: actor.type, operatorId: actor.id, detail: { verificationId, usccKey: key } } });
  }
  async assertClaim(tx: Prisma.TransactionClient, verificationId: string, userId: string, code?: string): Promise<void> {
    this.requireReady();
    const verification = await tx.userVerification.findUnique({ where: { id: verificationId } });
    if (!verification || verification.type !== 'ENTERPRISE' || verification.userId !== userId || verification.releasedAt) subjectFailure(E.STATE_CONFLICT, '企业认证已释放或改挂');
    const user = await tx.user.findUnique({ where: { id: userId }, select: { isActive: true, deletedAt: true } });
    if (!user?.isActive || user.deletedAt) subjectFailure(E.USER_INACTIVE, '企业 Owner 账号已停用或注销');
    const uscc = this.canonical(code ?? verification.uscc ?? '');
    if (this.keys.normalize(verification.uscc) !== uscc) subjectFailure(E.STATE_CONFLICT, '企业认证代码不一致');
    const claim = await tx.enterpriseSubjectClaim.findUnique({ where: { usccKey: this.keys.key(uscc) } });
    if (!claim || claim.verificationId !== verificationId || claim.userId !== userId || claim.releasedAt) subjectFailure(E.STATE_CONFLICT, '历史占用缺失或不一致，请人工处理');
  }
  async transferWithinTransaction(tx: Prisma.TransactionClient, verificationId: string, previousOwner: string, newOwner: string): Promise<void> {
    if (!this.enabled) return;
    await this.assertClaim(tx, verificationId, previousOwner);
    const changed = await tx.enterpriseSubjectClaim.updateMany({ where: { verificationId, userId: previousOwner, releasedAt: null }, data: { userId: newOwner } });
    if (changed.count !== 1) subjectFailure(E.STATE_CONFLICT, '企业占用转让发生冲突');
    await tx.userVerificationEvent.create({ data: { userId: newOwner, type: 'ENTERPRISE', action: 'ENTERPRISE_SUBJECT_CLAIM_TRANSFERRED',
      operatorType: 'USER', operatorId: previousOwner, detail: { verificationId, previousOwnerUserId: previousOwner, newOwnerUserId: newOwner } } });
  }
}
