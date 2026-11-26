import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { CryptoService } from '../common/security/crypto.service';
import { EnterpriseSubjectKeyService } from './enterprise-subject-key.service';
import { auditEnterpriseSubjects } from './enterprise-subject-audit';

// Full-suite transfer fixtures retain released history; audit expectations use their own scratch database.
const databaseUrl = process.env.USER_SUBJECT_AUDIT_DB_TEST_URL ?? process.env.USER_DB_TEST_URL;
if (!databaseUrl && process.env.CI) throw new Error('USER_DB_TEST_URL required for subject audit tests');
const describeDatabase = databaseUrl ? describe : describe.skip;
describeDatabase('read-only historical subject audit (real User PostgreSQL; Billing fixtures)', () => {
  const prefix = `eac-audit-${randomUUID()}`;
  const config = new ConfigService({ ENTERPRISE_USCC_HMAC_KEY: 'ad'.repeat(32), EMAIL_PHONE_ENCRYPTION_KEY: 'ea'.repeat(32) });
  const keys = new EnterpriseSubjectKeyService(config);
  const crypto = new CryptoService(config);
  let prisma: PrismaClient;
  const codes = ['91110000AAAAAAAAAA', '91110000BBBBBBBBBB', '91110000CCCCCCCCCC', '91110000DDDDDDDDDD'];
  const ids: string[] = [];
  const billing = {
    checkEnterpriseSubject: jest.fn(async (uscc: string) => ({ uscc, occupied: false, truncated: false, accounts: [] })),
    reconcileEnterpriseProvisioning: jest.fn(async () => ({ tombstoned: false, tombstonedAt: null, accountCount: 0, accounts: [], aggregate: {} } as never)),
  };
  beforeAll(async () => {
    if (!/test/i.test(new URL(databaseUrl!).pathname)) throw new Error('Test database required');
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    for (const [i, code] of [codes[0], codes[0].toLowerCase(), codes[1], codes[2], null, codes[3]].entries()) {
      const userId = `${prefix}-${i}`;
      await prisma.user.create({ data: { id: userId, password: 'unused-fixture' } });
      const verificationId = randomUUID();
      const v = await prisma.userVerification.create({ data: {
        id: verificationId, userId, type: 'ENTERPRISE', status: 'PENDING', uscc: code == null ? null : (i === 0 ? crypto.encrypt(code) : ` ${code} `),
        ...(i === 3 ? { releasedAt: new Date(), releaseSlot: verificationId, releaseReason: 'fixture' } : {}),
      } });
      ids.push(v.id);
      await prisma.enterpriseOnboardingApplication.create({ data: { userId, verificationId: v.id, applicationNo: `${prefix}-${i}` } });
      if (i === 5) await prisma.enterpriseAccountProvisioning.create({ data: { userId, verificationId: v.id, status: 'FAILED_RETRYABLE' } });
    }
  });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.enterpriseAccountProvisioning.deleteMany({ where: { verificationId: { in: ids } } });
    await prisma.enterpriseOnboardingApplication.deleteMany({ where: { verificationId: { in: ids } } });
    await prisma.enterpriseSubjectClaim.deleteMany({ where: { verificationId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { startsWith: prefix } } });
    await prisma.$disconnect();
  });
  it('finds encrypted/plaintext variants, duplicates, missing codes, released history and failed provisioning without choosing winners', async () => {
    const before = await prisma.userVerification.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } });
    const report = await auditEnterpriseSubjects(prisma, keys, crypto, billing);
    expect(report.complete).toBe(true);
    expect(report.automaticBackfillAllowed).toBe(false);
    const duplicate = report.subjects.find((s) => s.usccKey === keys.key(codes[0]))!;
    expect(duplicate.reasons).toContain('DUPLICATE_LIVE_VERIFICATIONS');
    expect(duplicate.candidate).toBeNull();
    expect(duplicate.normalizedVariantVerificationIds).toContain(ids[1]);
    expect(report.subjects.find((s) => s.usccKey === keys.key(codes[1]))?.classification).toBe('CANDIDATE_CLAIM');
    expect(report.subjects.find((s) => s.usccKey === keys.key(codes[2]))?.reasons).toContain('RELEASED_HISTORY_ONLY');
    expect(report.subjects.find((s) => s.usccKey === keys.key(codes[3]))?.reasons).toContain('FAILED_OR_VOID_PROVISIONING');
    expect(report.findings).toContainEqual({ kind: 'MISSING_USCC', verificationId: ids[4] });
    for (const code of codes) expect(JSON.stringify(report)).not.toContain(code);
    expect(await prisma.userVerification.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } })).toEqual(before);
    expect(await prisma.enterpriseSubjectClaim.count()).toBe(0);
  });
  it('reports an incomplete scan on unavailable Billing and leaves claims untouched', async () => {
    const report = await auditEnterpriseSubjects(prisma, keys, crypto, { ...billing, checkEnterpriseSubject: async () => { throw new Error('secret dependency data'); } });
    expect(report.complete).toBe(false);
    expect(report.subjects.every((s) => s.candidate === null)).toBe(true);
    expect(JSON.stringify(report)).not.toContain('secret dependency data');
  });
  it('does not reuse a released claim or a tombstoned subject', async () => {
    await prisma.enterpriseSubjectClaim.create({ data: { usccKey: keys.key(codes[1]), verificationId: ids[2], userId: `${prefix}-2`, releasedAt: new Date(), releaseReason: 'fixture' } });
    const report = await auditEnterpriseSubjects(prisma, keys, crypto, { ...billing,
      reconcileEnterpriseProvisioning: async () => ({ tombstoned: true, accountCount: 0, accounts: [] } as never),
    });
    expect(report.subjects.find((s) => s.usccKey === keys.key(codes[1]))?.reasons).toEqual(expect.arrayContaining(['RELEASED_CLAIM_REQUIRES_EVIDENCE', 'BILLING_TOMBSTONE']));
    expect(await prisma.enterpriseSubjectClaim.count({ where: { usccKey: keys.key(codes[1]), releasedAt: { not: null } } })).toBe(1);
  });
  it('fails closed when the bounded snapshot exceeds its limit', async () => {
    await expect(auditEnterpriseSubjects(prisma, keys, crypto, billing, 1)).rejects.toThrow('limit exceeded');
  });
  it('marks malformed Billing facts incomplete instead of proposing a claim', async () => {
    const report = await auditEnterpriseSubjects(prisma, keys, crypto, { ...billing,
      reconcileEnterpriseProvisioning: async () => ({ tombstoned: false, accountCount: 1, accounts: [{}] } as never),
    });
    expect(report.complete).toBe(false);
    expect(report.subjects.every((s) => s.candidate === null)).toBe(true);
  });
  it('uses a PostgreSQL read-only transaction that forbids DML', async () => {
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      await tx.user.update({ where: { id: `${prefix}-0` }, data: { nickname: 'forbidden' } });
    })).rejects.toThrow('read-only');
  });
});
