import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { EnterpriseAdminCheckInput, EnterpriseAdminCreationInput, EnterpriseAdminError as E, EnterpriseAdminOwnerLookup } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { EnterpriseSubjectClaimService } from '../enterprise-subject/enterprise-subject-claim.service';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';
import { EnterpriseOwnerEligibilityService, subjectFailure } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { enterpriseFileMaxBytes, enterpriseUploadTtl } from '../enterprise-verify/enterprise-file-policy';
import { ENTERPRISE_VERIFY_PROVIDER, EnterpriseVerifyProvider } from '../verification/enterprise-verify.provider';
import { EnterpriseAuditContext } from '../enterprise-admin/enterprise-admin-audit.service';

interface EnterprisePairProofPayload {
  version: 1;
  subject: string;
  operator: string;
  idempotencyKey: string | null;
  verifiedAt: number;
  expiresAt: number;
}

const proofDomain = 'ruidong:enterprise-admin-pair-proof:v1\0';

@Injectable()
export class EnterpriseAdminCreationInternalService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService,
    private readonly runtime: RuntimeConfigService, private readonly phones: PhoneLookupService,
    private readonly subjects: EnterpriseSubjectClaimService, private readonly keys: EnterpriseSubjectKeyService,
    private readonly owners: EnterpriseOwnerEligibilityService,
    @Inject(ENTERPRISE_VERIFY_PROVIDER) private readonly enterpriseVerify: EnterpriseVerifyProvider) {}

  async capabilities() {
    const snapshot = await this.runtime.getDeploymentConfig();
    let ready = this.phones.enabled && this.enterpriseVerify.ready === true;
    try { this.subjects.requireReady(); } catch { ready = false; }
    return { enabled: ready && snapshot.region === 'domestic'
        && String(this.config.get('ENTERPRISE_ADMIN_CREATION_ENABLED')).toLowerCase() === 'true',
      supportedPlane: 'domestic' as const, licenseMaxBytes: enterpriseFileMaxBytes(this.config), uploadTtlSeconds: enterpriseUploadTtl(this.config) };
  }
  async requireEnabled(): Promise<void> {
    if (!(await this.capabilities()).enabled) subjectFailure(E.DISABLED, '当前环境未启用后台代办', 503);
  }
  async ownerLookup(phone: string): Promise<EnterpriseAdminOwnerLookup> {
    await this.requireEnabled();
    const user = await this.owners.findPhone(phone);
    if (!user) return { found: false, owner: null, eligible: false, reasonCode: E.USER_NOT_FOUND };
    // Read-only selection uses the same users lock/recheck as admission, without writing records.
    return this.prisma.$transaction(async tx => {
      await this.owners.lockUsers(tx, [user.id]);
      const current = await this.owners.findPhone(phone, tx);
      if (!current || current.id !== user.id) subjectFailure(E.PHONE_CHANGED, '手机号归属已变化，请重新查询');
      const reasonCode = await this.owners.reason(tx, user.id);
      return { found: true, owner: { userId: current.id, nickname: current.nickname,
        phoneMasked: this.phones.maskStoredPhone(current.phone) }, eligible: reasonCode === null, reasonCode };
    });
  }
  async check(ctx: EnterpriseAuditContext, input: EnterpriseAdminCheckInput) {
    await this.requireEnabled();
    await this.subjects.checkBilling(input.uscc); // Always outside the User transaction.
    await this.prisma.$transaction(async tx => {
      await this.subjects.lockForAdmission(tx, [input.uscc], input.ownerUserId ? [input.ownerUserId] : []);
      const claim = await tx.enterpriseSubjectClaim.findUnique({ where: { usccKey: this.keys.key(input.uscc) } });
      if (claim) subjectFailure(E.USCC_CONFLICT, '企业代码存在占用或历史记录');
      if (input.ownerUserId && input.ownerPhone) await this.owners.recheckSelectedOwner(tx, input.ownerUserId, input.ownerPhone, false);
    });
    await this.verifyPair(ctx, input.enterpriseName, input.uscc);
    const verifiedAt = Date.now();
    const expiresAt = verifiedAt + this.proofTtlSeconds() * 1000;
    return { available: true as const, enterpriseVerified: true as const,
      verificationProof: this.issueProof(ctx, input.enterpriseName, input.uscc, input.idempotencyKey ?? null, verifiedAt, expiresAt),
      verifiedAt: new Date(verifiedAt).toISOString(), expiresAt: new Date(expiresAt).toISOString() };
  }

  /** 最终受理必须持有匹配的短时证明；旧可信调用方无证明时在事务外补做一次核验。 */
  async assertEnterprisePairVerified(ctx: EnterpriseAuditContext, input: EnterpriseAdminCreationInput): Promise<void> {
    if (input.enterpriseVerificationProof) {
      this.verifyProof(ctx, input);
      return;
    }
    await this.verifyPair(ctx, input.enterpriseName, input.uscc);
  }

  private async verifyPair(ctx: EnterpriseAuditContext, enterpriseName: string, uscc: string) {
    if (ctx.operatorType !== 'ADMIN' || !ctx.operatorId) subjectFailure(E.STATE_CONFLICT, '缺少可信运营身份');
    const merchantBizId = `EA${createHash('sha256').update(`${ctx.attemptId}:${Date.now()}:${uscc}`).digest('hex').slice(0, 30)}`;
    const merchantUserId = `AO${createHash('sha256').update(ctx.operatorId).digest('hex').slice(0, 30)}`;
    const result = await this.enterpriseVerify.verifyEnterprise({ enterpriseName, uscc, merchantBizId, merchantUserId });
    switch (result.outcome) {
      case 'consistent': return result;
      case 'inconsistent': subjectFailure(E.ENTERPRISE_MISMATCH, '企业名称与统一社会信用代码不一致', 422);
      case 'not_found': subjectFailure(E.ENTERPRISE_NOT_FOUND, '未查得该企业主体', 422);
      case 'not_configured':
      case 'provider_quota_exhausted':
      case 'provider_unavailable':
      default: subjectFailure(E.ENTERPRISE_VERIFY_UNAVAILABLE, '企业二要素核验服务暂不可用，请稍后重试', 502);
    }
  }

  private proofTtlSeconds(): number {
    const value = Number(this.config.get('ENTERPRISE_ADMIN_VERIFICATION_PROOF_TTL_SECONDS') ?? 600);
    return Number.isInteger(value) && value >= 60 && value <= 3600 ? value : 600;
  }

  private proofSecret(): string {
    const value = String(this.config.get('ADMIN_TO_USER_CONTEXT_SECRET') ?? '').trim();
    if (!value) subjectFailure(E.ENTERPRISE_VERIFY_UNAVAILABLE, '企业核验凭证服务未配置', 503);
    return value;
  }

  private subjectDigest(enterpriseName: string, uscc: string): string {
    return createHash('sha256').update(JSON.stringify([enterpriseName.trim(), uscc.trim()])).digest('hex');
  }

  private operatorDigest(operatorId: string): string {
    return createHash('sha256').update(operatorId).digest('hex');
  }

  private signature(encoded: string): string {
    return createHmac('sha256', this.proofSecret()).update(proofDomain).update(encoded).digest('hex');
  }

  private issueProof(ctx: EnterpriseAuditContext, enterpriseName: string, uscc: string, idempotencyKey: string | null,
    verifiedAt: number, expiresAt: number): string {
    if (!ctx.operatorId) subjectFailure(E.STATE_CONFLICT, '缺少可信运营身份');
    const payload: EnterprisePairProofPayload = { version: 1, subject: this.subjectDigest(enterpriseName, uscc),
      operator: this.operatorDigest(ctx.operatorId), idempotencyKey, verifiedAt, expiresAt };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${encoded}.${this.signature(encoded)}`;
  }

  private verifyProof(ctx: EnterpriseAuditContext, input: EnterpriseAdminCreationInput): void {
    if (!ctx.operatorId) subjectFailure(E.STATE_CONFLICT, '缺少可信运营身份');
    const parts = input.enterpriseVerificationProof!.split('.');
    if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[0-9a-f]{64}$/.test(parts[1])) {
      subjectFailure(E.ENTERPRISE_VERIFY_PROOF_INVALID, '企业核验凭证无效，请重新核对资料');
    }
    const expected = Buffer.from(this.signature(parts[0]), 'hex');
    const actual = Buffer.from(parts[1], 'hex');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      subjectFailure(E.ENTERPRISE_VERIFY_PROOF_INVALID, '企业核验凭证无效，请重新核对资料');
    }
    let payload: EnterprisePairProofPayload;
    try { payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as EnterprisePairProofPayload; }
    catch { subjectFailure(E.ENTERPRISE_VERIFY_PROOF_INVALID, '企业核验凭证无效，请重新核对资料'); }
    if (payload.version !== 1 || payload.subject !== this.subjectDigest(input.enterpriseName, input.uscc)
      || payload.operator !== this.operatorDigest(ctx.operatorId) || payload.idempotencyKey !== input.idempotencyKey
      || !Number.isSafeInteger(payload.verifiedAt) || !Number.isSafeInteger(payload.expiresAt)
      || payload.expiresAt <= payload.verifiedAt || payload.expiresAt - payload.verifiedAt > 3600_000) {
      subjectFailure(E.ENTERPRISE_VERIFY_PROOF_INVALID, '企业核验凭证与提交资料不匹配，请重新核对资料');
    }
    if (payload.expiresAt <= Date.now()) subjectFailure(E.ENTERPRISE_VERIFY_PROOF_EXPIRED, '企业核验凭证已过期，请重新核对资料');
  }
}
