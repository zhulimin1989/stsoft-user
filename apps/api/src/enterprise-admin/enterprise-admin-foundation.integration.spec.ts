import { PrismaClient, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { EnterpriseProvisioningOutboxService } from '../verification/enterprise-provisioning-outbox.service';

const databaseUrl = process.env.USER_DB_TEST_URL;
if (!databaseUrl && process.env.CI) {
  throw new Error('USER_DB_TEST_URL is required for enterprise admin foundation database tests');
}
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase('Enterprise admin foundation (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  const prefix = `eac-foundation-${randomUUID()}`;
  const actor = `${prefix}-admin`;
  const fingerprint = 'a'.repeat(64);
  const lookupKey = 'b'.repeat(64);
  const payload = {
    userId: `${prefix}-outbox-user`,
    verificationId: `${prefix}-outbox-verification`,
    enterpriseName: '数据库测试企业',
    uscc: '91110000AAAAAAAAAA',
    verifiedAt: '2026-09-30T00:00:00.000Z',
  };
  let outbox: EnterpriseProvisioningOutboxService;

  beforeAll(async () => {
    const name = new URL(databaseUrl as string).pathname.slice(1);
    if (!/test/i.test(name)) throw new Error('Refusing database tests against a database without test in its name');
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    await prisma.$connect();
    outbox = new EnterpriseProvisioningOutboxService(prisma as never, {} as never);
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$transaction(async (tx) => {
      await tx.enterpriseAdminCreationEvent.deleteMany({ where: { correlationId: prefix } });
      await tx.enterpriseAdminCreationRequest.deleteMany({ where: { createdByAdminId: actor } });
      await tx.enterpriseSubjectClaim.deleteMany({ where: { userId: { startsWith: prefix } } });
      await tx.enterpriseAdminLicenseUpload.deleteMany({
        where: { session: { uploaderAdminId: actor } },
      });
      await tx.enterpriseAdminUploadSession.deleteMany({ where: { uploaderAdminId: actor } });
      await tx.enterpriseOnboardingApplication.deleteMany({ where: { userId: { startsWith: prefix } } });
      await tx.userVerification.deleteMany({ where: { userId: { startsWith: prefix } } });
      await tx.user.deleteMany({ where: { id: { startsWith: prefix } } });
      await tx.onboardingProvisioningOutbox.deleteMany({
        where: { userId: payload.userId },
      });
    });
    await prisma.$disconnect();
  });

  async function seed() {
    const suffix = randomUUID();
    const userId = `${prefix}-${suffix}`;
    const verificationId = randomUUID();
    const applicationId = randomUUID();
    const sessionId = randomUUID();
    const uploadId = randomUUID();
    await prisma.$transaction(async (tx) => {
      await tx.user.create({ data: { id: userId, password: 'unused-fixture', nickname: 'test' } });
      await tx.userVerification.create({
        data: { id: verificationId, userId, type: 'ENTERPRISE', status: 'VERIFIED' },
      });
      await tx.enterpriseOnboardingApplication.create({
        data: { id: applicationId, userId, verificationId, applicationNo: `EVR-${suffix}` },
      });
      await tx.enterpriseAdminUploadSession.create({
        data: { id: sessionId, uploaderAdminId: actor, expiresAt: new Date(Date.now() + 86_400_000) },
      });
      await tx.enterpriseAdminLicenseUpload.create({
        data: {
          id: uploadId, sessionId, objectKey: `test/${prefix}/${suffix}`,
          sha256: fingerprint, contentType: 'image/png', size: 8,
          originalFilename: 'test.png', status: 'READY', uploadedAt: new Date(),
        },
      });
    });
    const request: Prisma.EnterpriseAdminCreationRequestUncheckedCreateInput = {
      createdByAdminId: actor, idempotencyKey: randomUUID(), fingerprint,
      ownerUserId: userId, ownerPhoneLookupKey: lookupKey, ownerPhoneMasked: '138****8000',
      verificationId, applicationId, uploadSessionId: sessionId, licenseUploadId: uploadId,
    };
    return { userId, verificationId, applicationId, sessionId, uploadId, request };
  }

  it('preserves legacy application semantics when an old writer omits new columns', async () => {
    const fixture = await seed();
    const application = await prisma.enterpriseOnboardingApplication.findUniqueOrThrow({
      where: { id: fixture.applicationId },
    });
    expect(application).toMatchObject({
      reviewStatus: 'AWAITING_PAYMENT', creationSource: null, paymentMode: null,
      paymentAmount: null, paymentSubmittedAt: null,
    });
  });

  it('stores explicit admin provenance without duplicating a provisioning status', async () => {
    const fixture = await seed();
    const request = await prisma.enterpriseAdminCreationRequest.create({ data: fixture.request });
    expect(request).toMatchObject({
      source: 'ADMIN_ASSISTED', verificationMethod: 'ADMIN_OFFLINE', paymentMode: 'ADMIN_WAIVED',
      fingerprintVersion: 1,
    });
    expect(request).not.toHaveProperty('status');
  });

  it('enforces per-operator idempotency and allows the same key in another operator scope', async () => {
    const first = await seed();
    const second = await seed();
    const third = await seed();
    const key = randomUUID();
    await prisma.enterpriseAdminCreationRequest.create({ data: { ...first.request, idempotencyKey: key } });
    await expect(prisma.enterpriseAdminCreationRequest.create({
      data: { ...second.request, idempotencyKey: key },
    })).rejects.toMatchObject({ code: 'P2002' });
    // Retain cleanup scope: different actor is tested with an intentionally rolled back transaction.
    await expect(prisma.$transaction(async (tx) => {
      await tx.enterpriseAdminCreationRequest.create({
        data: { ...third.request, createdByAdminId: `${actor}-other`, idempotencyKey: key },
      });
      throw new Error('rollback-successful-other-actor');
    })).rejects.toThrow('rollback-successful-other-actor');
  });

  it('prevents associating an application from a different verification', async () => {
    const first = await seed();
    const second = await seed();
    await expect(prisma.enterpriseAdminCreationRequest.create({
      data: { ...first.request, applicationId: second.applicationId },
    })).rejects.toMatchObject({ code: 'P2003' });
  });

  it('prevents linking a license uploaded in a different session', async () => {
    const first = await seed();
    const second = await seed();
    await expect(prisma.enterpriseAdminCreationRequest.create({
      data: { ...first.request, licenseUploadId: second.uploadId },
    })).rejects.toMatchObject({ code: 'P2003' });
  });

  it('prevents consuming a license for a second creation', async () => {
    const first = await seed();
    const second = await seed();
    await prisma.enterpriseAdminCreationRequest.create({ data: first.request });
    await expect(prisma.enterpriseAdminCreationRequest.create({
      data: { ...second.request, licenseUploadId: first.uploadId, uploadSessionId: first.sessionId },
    })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('protects accepted request and event history from physical deletion of dependencies', async () => {
    const fixture = await seed();
    const request = await prisma.enterpriseAdminCreationRequest.create({ data: fixture.request });
    await prisma.enterpriseAdminCreationEvent.create({
      data: { requestId: request.id, operatorId: actor, correlationId: prefix, action: 'ACCEPTED' },
    });
    await expect(prisma.userVerification.delete({
      where: { id: fixture.verificationId },
    })).rejects.toMatchObject({ code: 'P2003' });
    await expect(prisma.enterpriseAdminLicenseUpload.delete({
      where: { id: fixture.uploadId },
    })).rejects.toMatchObject({ code: 'P2003' });
    await expect(prisma.enterpriseAdminCreationRequest.delete({
      where: { id: request.id },
    })).rejects.toMatchObject({ code: 'P2003' });
  });

  it('allows rejected-attempt auditing before any request is accepted', async () => {
    const event = await prisma.enterpriseAdminCreationEvent.create({
      data: {
        operatorId: actor, correlationId: prefix, action: 'REJECTED',
        errorCode: 'ENTERPRISE_ADMIN_USCC_CONFLICT',
      },
    });
    expect(event.requestId).toBeNull();
  });

  it('enforces release evidence and unique enterprise subject keys', async () => {
    const first = await seed();
    const second = await seed();
    const key = randomUUID().replace(/-/g, '').repeat(2);
    await prisma.enterpriseSubjectClaim.create({
      data: { usccKey: key, userId: first.userId, verificationId: first.verificationId },
    });
    await expect(prisma.enterpriseSubjectClaim.create({
      data: { usccKey: key, userId: second.userId, verificationId: second.verificationId },
    })).rejects.toMatchObject({ code: 'P2002' });
    await expect(prisma.enterpriseSubjectClaim.update({
      where: { usccKey: key }, data: { releasedAt: new Date() },
    })).rejects.toThrow();
    expect((await prisma.enterpriseSubjectClaim.findUniqueOrThrow({ where: { usccKey: key } })).releasedAt).toBeNull();
  });

  it('prevents marking an unuploaded license consumed or erasing a consumption receipt', async () => {
    const fixture = await seed();
    await expect(prisma.enterpriseAdminLicenseUpload.update({
      where: { id: fixture.uploadId }, data: { status: 'CONSUMED' },
    })).rejects.toThrow();
    await prisma.enterpriseAdminLicenseUpload.update({
      where: { id: fixture.uploadId }, data: { status: 'CONSUMED', consumedAt: new Date() },
    });
    await expect(prisma.enterpriseAdminLicenseUpload.update({
      where: { id: fixture.uploadId }, data: { status: 'CLEANUP_PENDING' },
    })).rejects.toThrow();
    expect((await prisma.enterpriseAdminLicenseUpload.findUniqueOrThrow({
      where: { id: fixture.uploadId },
    })).status).toBe('CONSUMED');
  });

  it('rolls back request, audit and initial outbox together when acceptance aborts', async () => {
    const fixture = await seed();
    const rollbackPayload = { ...payload, userId: fixture.userId, verificationId: fixture.verificationId };
    await expect(prisma.$transaction(async (tx) => {
      const request = await tx.enterpriseAdminCreationRequest.create({ data: fixture.request });
      await tx.enterpriseAdminCreationEvent.create({
        data: { requestId: request.id, operatorId: actor, correlationId: prefix, action: 'ACCEPTED' },
      });
      await outbox.enqueueWithTx(tx, rollbackPayload);
      throw new Error('simulate-acceptance-failure');
    })).rejects.toThrow('simulate-acceptance-failure');
    expect(await prisma.enterpriseAdminCreationRequest.count({
      where: { verificationId: fixture.verificationId },
    })).toBe(0);
    expect(await prisma.onboardingProvisioningOutbox.count({
      where: { idempotencyKey: `ent-prov:${fixture.verificationId}` },
    })).toBe(0);
  });

  it.each(['PROCESSING', 'SUCCEEDED', 'EXHAUSTED'])(
    'initial enqueue preserves an existing %s task and every retry/lease field',
    async (status) => {
      await prisma.onboardingProvisioningOutbox.deleteMany({ where: { userId: payload.userId } });
      const existing = await prisma.onboardingProvisioningOutbox.create({
        data: {
          userId: payload.userId,
          step: 'enterprise_account_provision', source: 'enterprise_verify',
          idempotencyKey: `ent-prov:${payload.verificationId}`, payload,
          status, attempts: 12, maxAttempts: 12,
          lockedAt: new Date(), claimedBy: 'original-worker', lastError: 'retained-error',
          processedAt: status === 'PROCESSING' ? null : new Date(),
        },
      });
      const result = await prisma.$transaction((tx) => outbox.enqueueWithTx(tx, {
        ...payload, enterpriseName: 'must-not-replace-payload',
      }));
      expect(result).toEqual(existing);
    },
  );

  it('commits a durable PENDING enterprise task in the caller transaction', async () => {
    await prisma.onboardingProvisioningOutbox.deleteMany({ where: { idempotencyKey: `ent-prov:${payload.verificationId}` } });
    const result = await prisma.$transaction((tx) => outbox.enqueueWithTx(tx, payload));
    expect(result).toMatchObject({
      status: 'PENDING', source: 'enterprise_admin', step: 'enterprise_account_provision',
      attempts: 0, payload, lockedAt: null, claimedBy: null,
    });
    expect(await prisma.onboardingProvisioningOutbox.findUnique({
      where: { idempotencyKey: `ent-prov:${payload.verificationId}` },
    })).toEqual(result);
  });
});
