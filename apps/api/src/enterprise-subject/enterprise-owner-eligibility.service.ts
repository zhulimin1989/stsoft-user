import { ConflictException, HttpException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { EnterpriseAdminError as E, EnterpriseAdminErrorCode } from '@ruidong/shared';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { PrismaService } from '../prisma/prisma.service';

export function subjectFailure(code: EnterpriseAdminErrorCode, message: string, status = 409): never {
  throw new HttpException({ code, message, data: null }, status);
}

@Injectable()
export class EnterpriseOwnerEligibilityService {
  constructor(private readonly prisma: PrismaService, private readonly phones: PhoneLookupService) {}

  async findPhone(phone: string, tx: Prisma.TransactionClient = this.prisma) {
    try { return await this.phones.findUser(phone, tx); }
    catch (error) {
      if (error instanceof ConflictException) subjectFailure(E.PHONE_AMBIGUOUS, '手机号对应多个账号，请人工处理');
      subjectFailure(E.STATE_CONFLICT, '手机号映射无法可靠核实', 503);
    }
  }

  // Callers acquiring a USCC latch must do so BEFORE entering this function.
  async lockUsers(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
    const sorted = [...new Set(ids)].sort();
    if (sorted.length) await tx.$queryRaw(Prisma.sql`
      SELECT id FROM users WHERE id IN (${Prisma.join(sorted)}) ORDER BY id FOR UPDATE
    `);
  }

  async reason(tx: Prisma.TransactionClient, userId: string, reusableVerificationId?: string): Promise<EnterpriseAdminErrorCode | null> {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) return E.USER_NOT_FOUND;
    if (!user.isActive || user.deletedAt) return E.USER_INACTIVE;
    const [owner, identity, live, applications, provisioning] = await Promise.all([
      tx.tenant.findFirst({ where: { ownerUserId: userId, type: 'enterprise', deletedAt: null }, select: { id: true } }),
      tx.userIdentityState.findUnique({ where: { userId }, select: { currentType: true } }),
      tx.userVerification.findFirst({ where: { userId, type: 'ENTERPRISE', releaseSlot: 'live' }, select: { id: true } }),
      tx.enterpriseOnboardingApplication.findMany({ where: { userId, reviewStatus: { not: 'REJECTED' } }, select: { verificationId: true, reviewStatus: true } }),
      tx.enterpriseAccountProvisioning.findMany({ where: { userId, status: { notIn: ['VOIDED', 'FAILED_FINAL'] } }, select: { verificationId: true } }),
    ]);
    if (owner || identity?.currentType === 'ENTERPRISE') return E.OWNER_CONFLICT;
    if (live && live.id !== reusableVerificationId) return E.APPLICATION_CONFLICT;
    if (applications.some(a => a.verificationId !== reusableVerificationId || a.reviewStatus !== 'AWAITING_PAYMENT')) return E.APPLICATION_CONFLICT;
    // A running/retryable worker must not be reset by re-submission, even if review was rejected.
    if (provisioning.length) return E.APPLICATION_CONFLICT;
    return null;
  }

  async assertEligible(tx: Prisma.TransactionClient, userId: string, reusableVerificationId?: string): Promise<void> {
    const reason = await this.reason(tx, userId, reusableVerificationId);
    if (reason) subjectFailure(reason, '账号当前不能关联新企业，请先处理原企业或申请');
  }

  // Submission capability for EAC09; a lookup response never authorizes admission.
  async recheckSelectedOwner(tx: Prisma.TransactionClient, userId: string, phone: string, reservePhoneKey = true): Promise<void> {
    await this.lockUsers(tx, [userId]);
    const current = await this.findPhone(phone, tx);
    if (!current || current.id !== userId) subjectFailure(E.PHONE_CHANGED, '手机号归属已变化，请重新选择账号');
    await this.assertEligible(tx, userId);
    // Pin a legacy nullable key in the admission transaction so upgraded phone
    // writers cannot claim this canonical number on another user after the read.
    // Consultation (check) explicitly opts out and remains read-only.
    if (reservePhoneKey && current.phoneLookupKey === null) {
      try { await tx.user.update({ where: { id: userId }, data: { phoneLookupKey: this.phones.requireKey(phone) } }); }
      catch (error) {
        if ((error as { code?: string }).code === 'P2002') subjectFailure(E.PHONE_AMBIGUOUS, '手机号已存在其他归属，请重新选择');
        throw error;
      }
    }
  }
}
