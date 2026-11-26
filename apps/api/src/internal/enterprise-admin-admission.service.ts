import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { EnterpriseAdminCreationInput, EnterpriseAdminError as E } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { EnterpriseSubjectClaimService } from '../enterprise-subject/enterprise-subject-claim.service';
import { EnterpriseOwnerEligibilityService, subjectFailure } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { EnterpriseAdminUploadService } from '../enterprise-admin/enterprise-admin-upload.service';
import { EnterpriseAdminAuditService, EnterpriseAuditContext } from '../enterprise-admin/enterprise-admin-audit.service';
import { EnterpriseAdminCompletionService } from '../enterprise-admin/enterprise-admin-completion.service';
import { EnterpriseProvisioningOutboxService } from '../verification/enterprise-provisioning-outbox.service';
import { EnterpriseAdminCreationInternalService } from './enterprise-admin-creation-internal.service';

export function enterpriseCreationFingerprint(input: EnterpriseAdminCreationInput): string {
  return createHash('sha256').update(JSON.stringify(['v1', input.enterpriseName, input.uscc, input.ownerUserId, input.ownerPhone, input.uploadSessionId, input.licenseUploadId])).digest('hex');
}
@Injectable()
export class EnterpriseAdminAdmissionService {
  constructor(private readonly prisma: PrismaService, private readonly feature: EnterpriseAdminCreationInternalService,
    private readonly subjects: EnterpriseSubjectClaimService, private readonly owners: EnterpriseOwnerEligibilityService,
    private readonly phones: PhoneLookupService, private readonly files: EnterpriseAdminUploadService,
    private readonly audit: EnterpriseAdminAuditService, private readonly outbox: EnterpriseProvisioningOutboxService,
    private readonly completion: EnterpriseAdminCompletionService) {}
  private async existing(adminId: string, input: EnterpriseAdminCreationInput, fingerprint: string, tx: Prisma.TransactionClient = this.prisma) {
    const request = await tx.enterpriseAdminCreationRequest.findUnique({ where: { createdByAdminId_idempotencyKey: { createdByAdminId: adminId, idempotencyKey: input.idempotencyKey } } });
    if (request && (request.fingerprintVersion !== 1 || request.fingerprint !== fingerprint)) subjectFailure(E.IDEMPOTENCY_CONFLICT, '幂等键内容不一致');
    return request;
  }
  async admit(ctx: EnterpriseAuditContext, input: EnterpriseAdminCreationInput) {
    if (ctx.operatorType !== 'ADMIN' || !ctx.operatorId) subjectFailure(E.STATE_CONFLICT, '缺少可信运营身份');
    const adminId = ctx.operatorId, fingerprint = enterpriseCreationFingerprint(input);
    const old = await this.existing(adminId, input, fingerprint);
    if (old) return this.completion.record(old.id, false);
    try {
      await this.feature.requireEnabled();
      await this.subjects.checkBilling(input.uscc); // No remote work in the User transaction.
      await this.feature.assertEnterprisePairVerified(ctx, input); // Proof check or Aliyun call, always outside the transaction.
      await this.feature.requireEnabled();
    } catch (error) {
      const replay = await this.existing(adminId, input, fingerprint);
      if (replay) return this.completion.record(replay.id, false);
      throw error;
    }
    const id = await this.prisma.$transaction(async tx => {
      const latch = createHash('sha256').update(JSON.stringify([adminId, input.idempotencyKey])).digest('hex');
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(826105, hashtext(${latch}::text))::text`;
      const replay = await this.existing(adminId, input, fingerprint, tx);
      if (replay) return replay.id;
      await this.subjects.lockForAdmission(tx, [input.uscc], [input.ownerUserId]);
      await this.owners.recheckSelectedOwner(tx, input.ownerUserId, input.ownerPhone);
      const now = await this.files.now(tx);
      const verification = await tx.userVerification.create({ data: { userId: input.ownerUserId, type: 'ENTERPRISE', status: 'VERIFIED',
        enterpriseName: input.enterpriseName, uscc: input.uscc, verifiedAt: now } });
      await this.subjects.acquire(tx, input.uscc, input.ownerUserId, verification.id, { type: 'ADMIN', id: adminId });
      const application = await tx.enterpriseOnboardingApplication.create({ data: { applicationNo: `EVR-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        userId: input.ownerUserId, verificationId: verification.id, reviewStatus: 'APPROVED', verifyOutcome: 'admin_offline', verifiedAt: now,
        creationSource: 'ADMIN_ASSISTED', paymentMode: 'ADMIN_WAIVED', reviewedBy: adminId, reviewedAt: now } });
      await tx.enterpriseAccountProvisioning.create({ data: { userId: input.ownerUserId, verificationId: verification.id, status: 'PENDING' } });
      const { session, upload } = await this.files.lockFile(tx, input.uploadSessionId, input.licenseUploadId);
      const fileNow = await this.files.now(tx);
      if (!session || session.uploaderAdminId !== adminId || !upload || upload.sessionId !== session.id) subjectFailure(E.UPLOAD_INVALID, '执照会话或归属不一致');
      if (session.expiresAt <= fileNow) subjectFailure(E.UPLOAD_EXPIRED, '执照会话已过期');
      if (upload.status !== 'READY' || upload.consumedAt || upload.cleanupOwner || upload.request) subjectFailure(E.UPLOAD_USED, '执照不可重复消费');
      const phone = this.phones.snapshot(input.ownerPhone);
      const request = await tx.enterpriseAdminCreationRequest.create({ data: { createdByAdminId: adminId, idempotencyKey: input.idempotencyKey, fingerprintVersion: 1, fingerprint,
        ownerUserId: input.ownerUserId, ownerPhoneLookupKey: phone.lookupKey, ownerPhoneMasked: phone.masked, ownerPhoneCiphertext: phone.ciphertext,
        verificationId: verification.id, applicationId: application.id, uploadSessionId: session.id, licenseUploadId: upload.id } });
      await this.files.consumeWithTx(tx, ctx, request.id);
      await this.audit.acceptedWithTx(tx, ctx, request.id);
      await this.outbox.enqueueWithTx(tx, { userId: input.ownerUserId, verificationId: verification.id, enterpriseName: input.enterpriseName, uscc: input.uscc, verifiedAt: now.toISOString() });
      return request.id;
    });
    return this.completion.record(id, false);
  }
}
