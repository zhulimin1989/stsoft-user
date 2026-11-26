import { ConfigService } from '@nestjs/config';
import { EnterpriseAdminError as E } from '@ruidong/shared';
import { EnterpriseAdminCreationInternalService } from './enterprise-admin-creation-internal.service';

const context = (operatorId = 'review-operator') => ({
  attemptId: '11111111-1111-4111-8111-111111111111',
  correlationId: '22222222-2222-4222-8222-222222222222',
  operatorType: 'ADMIN' as const,
  operatorId,
});

const base = {
  enterpriseName: '测试科技有限公司',
  uscc: '91310000AA12345678',
  ownerUserId: 'owner-1',
  ownerPhone: '13800138000',
  idempotencyKey: '33333333-3333-4333-8333-333333333333',
};

function fixture(outcome = 'consistent') {
  let inTransaction = false;
  const provider = { ready: true, verifyEnterprise: jest.fn(async () => {
    expect(inTransaction).toBe(false);
    return { outcome };
  }) };
  const tx = { enterpriseSubjectClaim: { findUnique: jest.fn().mockResolvedValue(null) } };
  const prisma = { $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => {
    inTransaction = true;
    try { return await work(tx); } finally { inTransaction = false; }
  }) };
  const config = new ConfigService({ ADMIN_TO_USER_CONTEXT_SECRET: 'test-enterprise-proof-secret',
    ENTERPRISE_ADMIN_CREATION_ENABLED: 'true' });
  const subjects = { requireReady: jest.fn(), checkBilling: jest.fn(), lockForAdmission: jest.fn() };
  const owners = { recheckSelectedOwner: jest.fn() };
  const service = new EnterpriseAdminCreationInternalService(prisma as never, config,
    { getDeploymentConfig: jest.fn().mockResolvedValue({ region: 'domestic', provider: 'authing' }) } as never,
    { enabled: true } as never, subjects as never, { key: jest.fn().mockReturnValue('a'.repeat(64)) } as never,
    owners as never, provider as never);
  return { service, provider, prisma, subjects, owners };
}

describe('admin assisted enterprise pair verification', () => {
  it('checks Aliyun outside the transaction and reuses the signed proof at admission', async () => {
    const f = fixture();
    const checked = await f.service.check(context(), base);
    expect(checked).toMatchObject({ available: true, enterpriseVerified: true });
    expect(checked.verificationProof).toMatch(/^[A-Za-z0-9_-]+\.[0-9a-f]{64}$/);
    expect(f.provider.verifyEnterprise).toHaveBeenCalledTimes(1);
    f.provider.verifyEnterprise.mockClear();
    await expect(f.service.assertEnterprisePairVerified(context(), {
      ...base, uploadSessionId: 'session-1', licenseUploadId: 'upload-1',
      enterpriseVerificationProof: checked.verificationProof,
    })).resolves.toBeUndefined();
    expect(f.provider.verifyEnterprise).not.toHaveBeenCalled();
  });

  it.each([
    ['inconsistent', E.ENTERPRISE_MISMATCH, 422],
    ['not_found', E.ENTERPRISE_NOT_FOUND, 422],
    ['not_configured', E.ENTERPRISE_VERIFY_UNAVAILABLE, 502],
    ['provider_quota_exhausted', E.ENTERPRISE_VERIFY_UNAVAILABLE, 502],
    ['provider_unavailable', E.ENTERPRISE_VERIFY_UNAVAILABLE, 502],
  ])('maps provider outcome %s to a stable fail-closed error', async (outcome, code, status) => {
    const f = fixture(outcome);
    await expect(f.service.check(context(), base)).rejects.toMatchObject({ response: { code }, status });
  });

  it('rejects proof reuse for changed enterprise data, idempotency key or operator', async () => {
    const f = fixture();
    const proof = (await f.service.check(context(), base)).verificationProof;
    const input = { ...base, uploadSessionId: 'session-1', licenseUploadId: 'upload-1', enterpriseVerificationProof: proof };
    for (const changed of [
      [{ ...input, enterpriseName: '其他企业有限公司' }, context()],
      [{ ...input, idempotencyKey: '44444444-4444-4444-8444-444444444444' }, context()],
      [input, context('other-operator')],
    ] as const) {
      await expect(f.service.assertEnterprisePairVerified(changed[1], changed[0])).rejects.toMatchObject({
        response: { code: E.ENTERPRISE_VERIFY_PROOF_INVALID }, status: 409,
      });
    }
  });

  it('rejects an expired proof and uses the provider for a trusted legacy request without proof', async () => {
    const f = fixture();
    const now = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
    const proof = (await f.service.check(context(), base)).verificationProof;
    nowSpy.mockReturnValue(now + 601_000);
    const input = { ...base, uploadSessionId: 'session-1', licenseUploadId: 'upload-1', enterpriseVerificationProof: proof };
    await expect(f.service.assertEnterprisePairVerified(context(), input)).rejects.toMatchObject({
      response: { code: E.ENTERPRISE_VERIFY_PROOF_EXPIRED }, status: 409,
    });
    nowSpy.mockRestore();
    f.provider.verifyEnterprise.mockClear();
    await expect(f.service.assertEnterprisePairVerified(context(), { ...input, enterpriseVerificationProof: undefined })).resolves.toBeUndefined();
    expect(f.provider.verifyEnterprise).toHaveBeenCalledTimes(1);
  });
});
