import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { REALNAME_CONSENT_VERSION, EnterpriseAdminError as E } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/security/crypto.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';
import { EnterpriseSubjectClaimService } from './enterprise-subject-claim.service';
import { EnterpriseOwnerEligibilityService } from './enterprise-owner-eligibility.service';
import { VerificationService } from '../verification/verification.service';
import { EnterpriseVerificationFileService } from '../enterprise-verify/enterprise-verification-file.service';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { TenantRepository } from '../tenant/tenant.repository';
import { EnterpriseProvisioningService } from '../verification/enterprise-provisioning.service';

const url = process.env.USER_DB_TEST_URL;
if (!url && process.env.CI) throw new Error('USER_DB_TEST_URL required');
const db = url ? describe : describe.skip;
jest.setTimeout(25000);
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
const emptyReconcile = () => ({ tombstoned: false, tombstonedAt: null, accountCount: 0, accounts: [],
  aggregate: { allBindingsCleared: true, totalActiveMembers: 0, anyAccountActive: false,
    anyAccountSuspended: false, anyAccountQuarantined: false, minBalanceUsd: null } });

db('EAC05/06 shared subject protection, real PostgreSQL', () => {
  const prefix = `eac03-${randomUUID()}`;
  let left: PrismaService, right: PrismaService, observer: PrismaClient;
  let config: ConfigService, owners: EnterpriseOwnerEligibilityService, subjects: EnterpriseSubjectClaimService;
  let phones: PhoneLookupService, keys: EnterpriseSubjectKeyService;
  const billing = { checkEnterpriseSubject: jest.fn(), reconcileEnterpriseProvisioning: jest.fn(), voidEnterpriseProvisioning: jest.fn() };
  let seq = 0;
  const code = () => `91310000AA${String(++seq).padStart(8, '0')}`;
  beforeAll(async () => {
    if (!/test/i.test(new URL(url!).pathname)) throw new Error('scratch test database required');
    config = new ConfigService({ DATABASE_URL: `${url}?connection_limit=1`,
      EMAIL_PHONE_ENCRYPTION_KEY: '11'.repeat(32), PHONE_LOOKUP_HMAC_KEY: '22'.repeat(32),
      ENTERPRISE_USCC_HMAC_KEY: '33'.repeat(32), ENTERPRISE_SUBJECT_CLAIMS_ENABLED: 'true',
      ENTERPRISE_SUBJECT_CLAIMS_READY: 'true', REALNAME_FAKE_PASS: 'false',
      PLATFORM_REGION: 'domestic', AUTH_PROVIDER: 'authing' });
    const crypto = new CryptoService(config);
    left = new PrismaService(config, crypto); right = new PrismaService(config, crypto);
    observer = new PrismaClient({ datasources: { db: { url } } });
    await Promise.all([left.$connect(), right.$connect(), observer.$connect()]);
    phones = new PhoneLookupService(left, crypto); keys = new EnterpriseSubjectKeyService(config);
    owners = new EnterpriseOwnerEligibilityService(left, phones);
    subjects = new EnterpriseSubjectClaimService(left, config, keys, billing as never, owners);
  });
  beforeEach(() => {
    billing.checkEnterpriseSubject.mockImplementation(async (uscc: string) => ({ uscc, occupied: false, truncated: false, accounts: [] }));
    billing.reconcileEnterpriseProvisioning.mockImplementation(async () => emptyReconcile());
    billing.voidEnterpriseProvisioning.mockResolvedValue({ accountCount: 0, accounts: [] });
  });
  afterAll(async () => {
    if (!observer) return;
    // Owned fixtures only; never truncate or touch other test suites.
    await observer.enterpriseSubjectClaim.deleteMany({ where: { userId: { startsWith: prefix } } });
    await observer.enterpriseOnboardingApplication.deleteMany({ where: { userId: { startsWith: prefix } } });
    await observer.enterpriseAccountProvisioning.deleteMany({ where: { userId: { startsWith: prefix } } });
    await observer.enterpriseVerificationFile.deleteMany({ where: { userId: { startsWith: prefix } } });
    await observer.workspaceMirrorOutbox.deleteMany({ where: { tenantId: { startsWith: prefix } } });
    await observer.tenant.deleteMany({ where: { id: { startsWith: prefix } } });
    await observer.userVerificationEvent.deleteMany({ where: { userId: { startsWith: prefix } } });
    await observer.user.deleteMany({ where: { id: { startsWith: prefix } } });
    await Promise.all([left.$disconnect(), right.$disconnect(), observer.$disconnect()]);
  });
  async function user(phone?: string) {
    return left.user.create({ data: { id: `${prefix}-${randomUUID()}`, password: 'unused', nickname: '测试账号',
      ...(phone ? phones.writeData(phone) : {}) } });
  }
  it('restored encrypted Prisma delegates preserve legacy contact reads and fail closed on duplicate exact mappings', async () => {
    const email = `${randomUUID()}@test.invalid`, phone = '13699999999';
    const legacy = await observer.user.create({ data: { id: `${prefix}-${randomUUID()}`, password: 'unused', email, phone } });
    expect(await left.user.findUnique({ where: { email } })).toMatchObject({ id: legacy.id });
    expect(await left.user.findUniqueOrThrow({ where: { phone } })).toMatchObject({ id: legacy.id });
    expect(await left.user.findFirst({ where: { email } })).toMatchObject({ id: legacy.id });
    const fresh = await user('13599999999');
    await left.$transaction(async tx => { await tx.user.update({ where: { id: fresh.id }, data: { email } }); });
    expect((await observer.user.findUniqueOrThrow({ where: { id: fresh.id } })).email).not.toBe(email);
    const tenant = await left.tenant.create({ data: { id: `${prefix}-tenant-${randomUUID()}`, name: '个人', ownerUserId: fresh.id } });
    expect(await left.tenant.findUnique({ where: { id: tenant.id }, include: { owner: true } })).toMatchObject({ owner: { email, phone: '13599999999' } });
    await expect(left.user.findUnique({ where: { email } })).rejects.toThrow('多个历史账号');
    await expect(left.user.findUniqueOrThrow({ where: { email } })).rejects.toThrow('多个历史账号');
    await expect(left.user.findUnique({ where: { email }, select: { email: true } })).rejects.toThrow('多个历史账号');
  });
  async function domainAdmission(tx: Prisma.TransactionClient, userId: string, uscc: string, actor: 'USER' | 'ADMIN') {
    await subjects.lockForAdmission(tx, [uscc], [userId]);
    await owners.assertEligible(tx, userId);
    const v = await tx.userVerification.create({ data: { userId, type: 'ENTERPRISE', uscc, status: 'VERIFIED' } });
    await subjects.acquire(tx, uscc, userId, v.id, { type: actor, id: actor === 'USER' ? userId : 'eac-test-operator' });
    await tx.enterpriseOnboardingApplication.create({ data: { applicationNo: `EVR-${randomUUID()}`, userId,
      verificationId: v.id, creationSource: actor === 'USER' ? 'SELF_SERVICE' : 'ADMIN_ASSISTED' } });
    return v;
  }
  async function waitForLock(pid: number) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const rows = await observer.$queryRaw<Array<{ wait_event_type: string | null; wait_event: string | null }>>`
        SELECT wait_event_type, wait_event FROM pg_stat_activity WHERE pid = ${pid}`;
      if (rows[0]?.wait_event_type === 'Lock') return rows[0];
      await new Promise(r => setTimeout(r, 15));
    }
    throw new Error(`connection ${pid} did not overlap on a real lock`);
  }
  async function contested(a: { userId: string; uscc: string }, b: { userId: string; uscc: string }) {
    const held = deferred(), release = deferred(), entered = deferred();
    let pidA = 0, pidB = 0;
    const first = left.$transaction(async tx => {
      pidA = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid;
      const v = await domainAdmission(tx, a.userId, a.uscc, 'USER'); held.resolve();
      await release.promise; return v;
    }, { timeout: 12000 });
    await held.promise;
    const second = right.$transaction(async tx => {
      pidB = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid;
      entered.resolve(); return domainAdmission(tx, b.userId, b.uscc, 'ADMIN');
    }, { timeout: 12000 });
    const resultsPromise = Promise.allSettled([first, second]);
    try {
      await entered.promise; expect(pidA).not.toBe(pidB);
      const wait = await waitForLock(pidB);
      console.info('EAC overlap proof', { pidA, pidB, ...wait, sameCode: a.uscc === b.uscc, sameUser: a.userId === b.userId });
    } finally { release.resolve(); }
    return resultsPromise;
  }
  it('two independent connections: same USCC, self/admin domain callers, at most one succeeds', async () => {
    const a = await user(), b = await user(), uscc = code();
    const results = await contested({ userId: a.id, uscc }, { userId: b.id, uscc });
    expect(results.map(x => x.status)).toEqual(['fulfilled', 'rejected']);
    expect(await left.enterpriseSubjectClaim.count({ where: { usccKey: keys.key(uscc) } })).toBe(1);
    expect(await left.userVerification.count({ where: { userId: b.id } })).toBe(0);
    expect(await left.userVerificationEvent.count({ where: { userId: b.id } })).toBe(0);
  });
  it('same user / different USCC: second waits on users, cannot create or overwrite another application', async () => {
    const a = await user(), one = code(), two = code();
    const results = await contested({ userId: a.id, uscc: one }, { userId: a.id, uscc: two });
    expect(results.map(x => x.status)).toEqual(['fulfilled', 'rejected']);
    expect(await left.enterpriseSubjectClaim.count({ where: { userId: a.id } })).toBe(1);
    expect(await left.userVerification.findFirst({ where: { userId: a.id } })).toMatchObject({ uscc: one });
  });
  it('different users / subjects can both hold admission locks before either commits', async () => {
    const a = await user(), b = await user(), both = deferred(), release = deferred();
    let held = 0;
    const run = (client: PrismaService, userId: string, uscc: string) => client.$transaction(async tx => {
      await domainAdmission(tx, userId, uscc, 'ADMIN');
      if (++held === 2) both.resolve(); await release.promise;
    }, { timeout: 10000 });
    const results = Promise.allSettled([run(left, a.id, code()), run(right, b.id, code())]);
    try { await Promise.race([both.promise, new Promise((_, reject) => setTimeout(() => reject(new Error('global serialization')), 4000))]); }
    finally { release.resolve(); }
    expect((await results).map(x => x.status)).toEqual(['fulfilled', 'fulfilled']);
  });
  it('business/audit failure rolls back verification, claim, application and claim audit', async () => {
    const a = await user(), uscc = code();
    await expect(left.$transaction(async tx => { await domainAdmission(tx, a.id, uscc, 'ADMIN');
      await tx.userVerificationEvent.create({ data: { userId: a.id, type: 'ENTERPRISE', action: 'FAILURE', detail: { x: 'ok' } } });
      throw new Error('business/audit failure'); })).rejects.toThrow('business/audit failure');
    expect(await left.enterpriseSubjectClaim.count({ where: { userId: a.id } })).toBe(0);
    expect(await left.userVerification.count({ where: { userId: a.id } })).toBe(0);
    expect(await left.enterpriseOnboardingApplication.count({ where: { userId: a.id } })).toBe(0);
    expect(await left.userVerificationEvent.count({ where: { userId: a.id } })).toBe(0);
  });
  it('real PostgreSQL rejection of the critical claim audit rolls back the claim and verification', async () => {
    const a = await user(), uscc = code();
    await observer.$executeRawUnsafe(`CREATE FUNCTION eac03_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.user_id = current_setting('eac03.audit_fail_user', true) AND NEW.action = 'ENTERPRISE_SUBJECT_CLAIMED'
      THEN RAISE EXCEPTION 'eac03 critical audit failure'; END IF; RETURN NEW; END $$`);
    await observer.$executeRawUnsafe(`CREATE TRIGGER eac03_audit_fail_trigger BEFORE INSERT ON user_verification_events FOR EACH ROW EXECUTE FUNCTION eac03_audit_fail()`);
    try {
      await expect(left.$transaction(async tx => {
        await tx.$queryRaw`SELECT set_config('eac03.audit_fail_user', ${a.id}, true)`;
        await domainAdmission(tx, a.id, uscc, 'USER');
      })).rejects.toThrow('eac03 critical audit failure');
      expect(await left.enterpriseSubjectClaim.count({ where: { userId: a.id } })).toBe(0);
      expect(await left.userVerification.count({ where: { userId: a.id } })).toBe(0);
      expect(await left.enterpriseOnboardingApplication.count({ where: { userId: a.id } })).toBe(0);
      expect(await left.userVerificationEvent.count({ where: { userId: a.id } })).toBe(0);
    } finally {
      await observer.$executeRawUnsafe('DROP TRIGGER eac03_audit_fail_trigger ON user_verification_events');
      await observer.$executeRawUnsafe('DROP FUNCTION eac03_audit_fail()');
    }
  });
  function selfService(client: PrismaService, verify = jest.fn().mockResolvedValue({ outcome: 'consistent' })) {
    const runtime = new RuntimeConfigService(client, config);
    const files = new EnterpriseVerificationFileService(client, config, {} as never);
    return { verify, service: new VerificationService(client, config, {} as never, runtime,
      { verifyEnterprise: verify } as never, files, {} as never, billing as never, subjects) };
  }
  async function license(userId: string) {
    return left.enterpriseVerificationFile.create({ data: { userId, objectKey: `fixture/${randomUUID()}`,
      sha256: 'a'.repeat(64), contentType: 'image/png', size: 8, originalFilename: 'fixture.png' } });
  }
  const submit = (service: VerificationService, userId: string, uscc: string, licenseFileId: string) =>
    service.submitVerification(userId, 'ENTERPRISE', { enterpriseName: '测试企业', uscc, licenseFileId, consentVersion: REALNAME_CONSENT_VERSION });
  it('actual self-service keeps provider, consent, payment/review state, same-record retry and explicit provenance', async () => {
    const a = await user(), uscc = code(), file = await license(a.id), { service, verify } = selfService(left);
    await submit(service, a.id, uscc.toLowerCase(), file.id);
    const original = await left.userVerification.findFirstOrThrow({ where: { userId: a.id } });
    expect(original.uscc).toBe(uscc);
    const raw = await observer.userVerification.findUniqueOrThrow({ where: { id: original.id } });
    expect(raw.uscc).not.toBe(uscc); // Exercise production encryption/decryption path.
    await submit(service, a.id, uscc, file.id);
    expect(verify).toHaveBeenCalledTimes(2);
    expect(await left.userVerification.count({ where: { userId: a.id } })).toBe(1);
    expect(await left.enterpriseSubjectClaim.count({ where: { userId: a.id } })).toBe(1);
    expect(await left.enterpriseOnboardingApplication.findUnique({ where: { verificationId: original.id } })).toMatchObject({
      reviewStatus: 'AWAITING_PAYMENT', creationSource: 'SELF_SERVICE', paymentMode: 'CUSTOMER_TRANSFER', paymentSubmittedAt: null });
    expect(await left.enterpriseAccountProvisioning.count({ where: { userId: a.id } })).toBe(0);
    expect(await left.user.findUnique({ where: { id: a.id } })).toMatchObject({ currentTenantId: null });
  });
  it('actual self submit rechecks a review change made during the external provider call', async () => {
    const a = await user(), uscc = code(), file = await license(a.id);
    await submit(selfService(left).service, a.id, uscc, file.id);
    const v = await left.userVerification.findFirstOrThrow({ where: { userId: a.id } });
    const entered = deferred(), release = deferred();
    const verify = jest.fn(async () => { entered.resolve(); await release.promise; return { outcome: 'consistent' }; });
    const pending = submit(selfService(right, verify).service, a.id, uscc, file.id);
    const outcome = Promise.allSettled([pending]);
    await entered.promise;
    await left.$transaction(async tx => { await owners.lockUsers(tx, [a.id]);
      await tx.enterpriseOnboardingApplication.update({ where: { verificationId: v.id }, data: { reviewStatus: 'PENDING_REVIEW' } }); });
    release.resolve();
    expect((await outcome)[0].status).toBe('rejected');
    expect(await left.enterpriseOnboardingApplication.findUnique({ where: { verificationId: v.id } })).toMatchObject({ reviewStatus: 'PENDING_REVIEW' });
  });
  it('two actual self submits overlap in the provider and cannot overwrite one user with different subjects', async () => {
    const a = await user(), file = await license(a.id), ready = deferred(), release = deferred();
    let entered = 0;
    const verify = jest.fn(async () => { if (++entered === 2) ready.resolve(); await release.promise; return { outcome: 'consistent' }; });
    const one = code(), two = code();
    const outcomes = Promise.allSettled([submit(selfService(left, verify).service, a.id, one, file.id), submit(selfService(right, verify).service, a.id, two, file.id)]);
    await ready.promise; release.resolve();
    expect((await outcomes).filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await left.enterpriseSubjectClaim.count({ where: { userId: a.id } })).toBe(1);
    expect(await left.userVerification.count({ where: { userId: a.id } })).toBe(1);
    expect(await left.enterpriseOnboardingApplication.count({ where: { userId: a.id } })).toBe(1);
  });
  it('code edits cannot overwrite a claim or verification, including concurrent edits', async () => {
    const a = await user(), original = code();
    const v = await left.$transaction(tx => domainAdmission(tx, a.id, original, 'USER'));
    const results = await Promise.allSettled([subjects.prepareSelf(a.id, code()), subjects.prepareSelf(a.id, code())]);
    expect(results.every(r => r.status === 'rejected')).toBe(true);
    expect(await left.userVerification.findUnique({ where: { id: v.id } })).toMatchObject({ uscc: original });
    expect(await left.enterpriseSubjectClaim.count({ where: { userId: a.id } })).toBe(1);
  });
  it.each(['FAILED_FINAL', 'VOIDED'])('failed/void state %s retains the claim', async status => {
    const a = await user(), uscc = code();
    const v = await left.$transaction(tx => domainAdmission(tx, a.id, uscc, 'USER'));
    await left.enterpriseAccountProvisioning.create({ data: { userId: a.id, verificationId: v.id, status } });
    expect(await left.enterpriseSubjectClaim.findUnique({ where: { usccKey: keys.key(uscc) } })).toMatchObject({ releasedAt: null });
  });
  it.each(['suspended', 'deleted', 'quarantined'])('Billing %s history remains occupied', async status => {
    const uscc = code();
    billing.checkEnterpriseSubject.mockResolvedValue({ uscc, occupied: true, truncated: false, accounts: [{
      accountId: 'history', type: 'enterprise', status: status === 'suspended' ? status : 'active', ownerUserId: 'old', verificationId: 'old',
      deletedAt: status === 'deleted' ? new Date().toISOString() : null, quarantinedAt: status === 'quarantined' ? new Date().toISOString() : null }] });
    await expect(subjects.checkBilling(uscc)).rejects.toMatchObject({ response: { code: E.USCC_CONFLICT } });
  });
  it('dependency failures, malformed/contradictory and truncated replies fail closed', async () => {
    const uscc = code();
    for (const value of [null, { uscc, occupied: true, truncated: false, accounts: [] },
      { uscc, occupied: true, truncated: true, accounts: Array.from({ length: 100 }, (_, i) => ({ accountId: String(i), type: 'enterprise', status: 'active', ownerUserId: null, verificationId: null, deletedAt: null, quarantinedAt: null })) }]) {
      billing.checkEnterpriseSubject.mockResolvedValue(value);
      await expect(subjects.checkBilling(uscc)).rejects.toMatchObject({ response: { code: E.BILLING_UNAVAILABLE } });
    }
    billing.checkEnterpriseSubject.mockRejectedValue(new Error('404/timeout'));
    await expect(subjects.checkBilling(uscc)).rejects.toMatchObject({ response: { code: E.BILLING_UNAVAILABLE } });
    billing.reconcileEnterpriseProvisioning.mockResolvedValue({ ...emptyReconcile(), accountCount: 1 });
    await expect(subjects.reconcileOutsideTransaction('old')).rejects.toMatchObject({ response: { code: E.BILLING_UNAVAILABLE } });
    billing.reconcileEnterpriseProvisioning.mockResolvedValue({ ...emptyReconcile(), tombstoned: true, tombstonedAt: new Date().toISOString() });
    await expect(subjects.reconcileOutsideTransaction('old')).rejects.toMatchObject({ response: { code: E.USCC_CONFLICT } });
  });
  it('missing historical claim and missing key/readiness fail closed before self provider', async () => {
    const a = await user(), uscc = code();
    await left.userVerification.create({ data: { userId: a.id, type: 'ENTERPRISE', uscc } });
    await expect(subjects.prepareSelf(a.id, uscc)).rejects.toMatchObject({ response: { code: E.STATE_CONFLICT } });
    config.set('ENTERPRISE_SUBJECT_CLAIMS_READY', 'false');
    try { expect(() => subjects.requireReady()).toThrow(); } finally { config.set('ENTERPRISE_SUBJECT_CLAIMS_READY', 'true'); }
    config.set('ENTERPRISE_USCC_HMAC_KEY', '');
    try { expect(() => subjects.requireReady()).toThrow(); } finally { config.set('ENTERPRISE_USCC_HMAC_KEY', '33'.repeat(32)); }
  });
  async function transferFixture() {
    const a = await user(`139${String(++seq + 80000).padStart(8, '0')}`), b = await user(`139${String(++seq + 80000).padStart(8, '0')}`), uscc = code();
    const v = await left.$transaction(tx => domainAdmission(tx, a.id, uscc, 'USER'));
    const tenant = await left.tenant.create({ data: { id: `${prefix}-tenant-${randomUUID()}`, name: '企业', type: 'enterprise', ownerUserId: a.id, billingAccountId: 'test-billing' } });
    await left.tenantMember.createMany({ data: [{ tenantId: tenant.id, userId: a.id, role: 'owner' }, { tenantId: tenant.id, userId: b.id, role: 'member' }] });
    await left.enterpriseOnboardingApplication.update({ where: { verificationId: v.id }, data: { reviewStatus: 'APPROVED' } });
    await left.enterpriseAccountProvisioning.create({ data: { verificationId: v.id, userId: a.id, status: 'ACTIVE', tenantId: tenant.id, billingAccountId: 'test-billing' } });
    await left.userIdentityState.create({ data: { userId: a.id, currentType: 'ENTERPRISE', currentVerificationId: v.id } });
    return { a, b, uscc, v, tenant };
  }
  it('a previously eligible phone selection is rejected after the actual Owner transfer', async () => {
    const f = await transferFixture();
    expect((await owners.findPhone(f.b.phone!))?.id).toBe(f.b.id);
    expect(await owners.reason(left, f.b.id)).toBeNull();
    await expect(transferWith(left, f)).resolves.toMatchObject({ ok: true });
    await expect(left.$transaction(tx => owners.recheckSelectedOwner(tx, f.b.id, f.b.phone!))).rejects.toMatchObject({ response: { code: E.OWNER_CONFLICT } });
  });
  it('actual void retains the claim; zero-account tombstone prevents automatic resubmission', async () => {
    const a = await user(), uscc = code();
    const v = await left.$transaction(tx => domainAdmission(tx, a.id, uscc, 'USER'));
    await left.enterpriseOnboardingApplication.update({ where: { verificationId: v.id }, data: { reviewStatus: 'APPROVED' } });
    await left.enterpriseAccountProvisioning.create({ data: { verificationId: v.id, userId: a.id, status: 'FAILED_FINAL' } });
    await selfService(left).service.reviewEnterpriseVerification(v.id, { action: 'void', operatorId: 'test-review' });
    expect(await left.enterpriseAccountProvisioning.findUnique({ where: { verificationId: v.id } })).toMatchObject({ status: 'VOIDED' });
    expect(await left.enterpriseSubjectClaim.findUnique({ where: { usccKey: keys.key(uscc) } })).toMatchObject({ verificationId: v.id, releasedAt: null });
    billing.reconcileEnterpriseProvisioning.mockResolvedValue({ ...emptyReconcile(), tombstoned: true, tombstonedAt: new Date().toISOString() });
    await expect(subjects.prepareSelf(a.id, uscc)).rejects.toMatchObject({ response: { code: E.USCC_CONFLICT } });
  });
  it('department creation reuses the current root claim and rejects a stale Owner after actual transfer', async () => {
    const f = await transferFixture();
    const repository = new TenantRepository(left, phones, subjects);
    const workspace = await repository.createTenant({ ownerUserId: f.a.id, name: '部门', type: 'enterprise', billingAccountId: 'test-billing' });
    // IDs are generated by the production writer; tag only for owned cleanup.
    await left.tenant.update({ where: { id: workspace.id }, data: { id: `${prefix}-department-${randomUUID()}` } });
    expect(await left.enterpriseSubjectClaim.count({ where: { verificationId: f.v.id } })).toBe(1);
    await expect(transferWith(left, f)).resolves.toMatchObject({ ok: true });
    await expect(repository.createTenant({ ownerUserId: f.a.id, name: '陈旧选择', type: 'enterprise', billingAccountId: 'test-billing' })).rejects.toMatchObject({ response: { code: E.STATE_CONFLICT } });
  });
  function instrument(client: PrismaService, started: (pid: number) => void, completed?: () => Promise<void>): PrismaService {
    return new Proxy(client, { get(target, property) {
      if (property === '$transaction') return (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) => client.$transaction(async tx => {
        started((await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid);
        const result = await fn(tx); if (completed) await completed(); return result;
      }, { timeout: 12000 });
      const value = Reflect.get(target, property, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
  }
  async function transferWith(client: PrismaService, f: Awaited<ReturnType<typeof transferFixture>>) {
    const member = await client.tenantMember.findUniqueOrThrow({ where: { tenantId_userId: { tenantId: f.tenant.id, userId: f.b.id } } });
    return new TenantRepository(client, phones, subjects).transferEnterpriseOwner({ tenantId: f.tenant.id,
      previousOwnerUserId: f.a.id, targetMemberId: member.id,
      buildOutbox: () => ({ tenantId: f.tenant.id, userId: f.b.id, eventType: 'workspace.owner.transferred',
        idempotencyKey: `eac-transfer-${randomUUID()}`, payload: {}, maxAttempts: 24 }) });
  }
  it('actual transfer waits for an overlapping admission and rejects the newly occupied target', async () => {
    const f = await transferFixture(), other = code(), held = deferred(), release = deferred(), entered = deferred();
    let pid = 0;
    const admission = left.$transaction(async tx => {
      await domainAdmission(tx, f.b.id, other, 'USER'); held.resolve(); await release.promise;
    }, { timeout: 12000 });
    await held.promise;
    const transfer = transferWith(instrument(right, n => { pid = n; entered.resolve(); }), f);
    const results = Promise.allSettled([admission, transfer]);
    try { await entered.promise; const wait = await waitForLock(pid); console.info('EAC admission/transfer overlap', { pid, ...wait }); }
    finally { release.resolve(); }
    const outcome = await results;
    expect(outcome[0].status).toBe('fulfilled');
    expect(outcome[1]).toMatchObject({ status: 'fulfilled', value: { ok: false, reason: 'TARGET_HAS_ENTERPRISE_SUBJECT' } });
    expect(await left.enterpriseSubjectClaim.findUnique({ where: { usccKey: keys.key(f.uscc) } })).toMatchObject({ userId: f.a.id });
    expect(await left.enterpriseSubjectClaim.findUnique({ where: { usccKey: keys.key(other) } })).toMatchObject({ userId: f.b.id });
  });
  it('department soft deletion waits for actual transfer and cannot delete the new Owner workspace or release its claim', async () => {
    const f = await transferFixture(), repository = new TenantRepository(left, phones, subjects);
    const workspace = await repository.createTenant({ ownerUserId: f.a.id, name: '待删除部门', type: 'enterprise', billingAccountId: 'test-billing' });
    const id = `${prefix}-department-${randomUUID()}`;
    await left.tenant.update({ where: { id: workspace.id }, data: { id } });
    const held = deferred(), release = deferred(), entered = deferred(); let pid = 0;
    const transfer = transferWith(instrument(right, () => {}, async () => { held.resolve(); await release.promise; }), f);
    const transferResult = Promise.allSettled([transfer]); await held.promise;
    const deletion = new TenantRepository(instrument(left, n => { pid = n; entered.resolve(); }), phones, subjects).softDeleteTenant(id, f.a.id);
    const deleteResult = Promise.allSettled([deletion]);
    try { await entered.promise; await waitForLock(pid); } finally { release.resolve(); }
    expect((await transferResult)[0]).toMatchObject({ status: 'fulfilled', value: { ok: true } });
    expect((await deleteResult)[0]).toMatchObject({ status: 'fulfilled', value: null });
    expect(await left.tenant.findUnique({ where: { id } })).toMatchObject({ ownerUserId: f.b.id, deletedAt: null });
    expect(await left.enterpriseSubjectClaim.findUnique({ where: { usccKey: keys.key(f.uscc) } })).toMatchObject({ userId: f.b.id, releasedAt: null });
  });
  it('actual self submit waits for an overlapping transfer, then rejects its stale provider/preflight selection', async () => {
    const f = await transferFixture(), other = code(), file = await license(f.b.id);
    const providerEntered = deferred(), providerRelease = deferred(), transferHeld = deferred(), transferRelease = deferred(), submitEntered = deferred();
    let pid = 0;
    const selectedClient = instrument(left, n => { pid = n; submitEntered.resolve(); });
    const verify = jest.fn(async () => { providerEntered.resolve(); await providerRelease.promise; return { outcome: 'consistent' }; });
    const submission = submit(selfService(selectedClient, verify).service, f.b.id, other, file.id);
    const submissionResult = Promise.allSettled([submission]);
    await providerEntered.promise;
    const transfer = transferWith(instrument(right, () => {}, async () => { transferHeld.resolve(); await transferRelease.promise; }), f);
    const transferResult = Promise.allSettled([transfer]);
    await transferHeld.promise; providerRelease.resolve();
    try { await submitEntered.promise; const wait = await waitForLock(pid); console.info('EAC transfer/self-submit overlap', { pid, ...wait }); }
    finally { transferRelease.resolve(); }
    expect((await transferResult)[0]).toMatchObject({ status: 'fulfilled', value: { ok: true } });
    expect((await submissionResult)[0]).toMatchObject({ status: 'rejected', reason: { response: { code: E.STATE_CONFLICT } } });
    expect(await left.userVerification.findUnique({ where: { id: f.v.id } })).toMatchObject({ userId: f.b.id, uscc: f.uscc });
    expect(await left.enterpriseSubjectClaim.count({ where: { usccKey: keys.key(other) } })).toBe(0);
  });
  it('actual transfer continuously moves the source claim and preserves soft-released target history', async () => {
    const f = await transferFixture(), other = code();
    const old = await left.$transaction(tx => domainAdmission(tx, f.b.id, other, 'USER'));
    await left.enterpriseOnboardingApplication.update({ where: { verificationId: old.id }, data: { reviewStatus: 'REJECTED' } });
    const repository = new TenantRepository(left, phones, subjects);
    const result = await repository.transferEnterpriseOwner({ tenantId: f.tenant.id, previousOwnerUserId: f.a.id, targetMemberId: (await left.tenantMember.findUniqueOrThrow({ where: { tenantId_userId: { tenantId: f.tenant.id, userId: f.b.id } } })).id,
      buildOutbox: () => ({ tenantId: f.tenant.id, userId: f.b.id, eventType: 'workspace.owner.transferred',
        idempotencyKey: `eac-transfer-${randomUUID()}`, payload: {}, maxAttempts: 24 }) });
    expect(result).toMatchObject({ ok: true });
    expect(await left.enterpriseSubjectClaim.findUnique({ where: { usccKey: keys.key(f.uscc) } })).toMatchObject({ userId: f.b.id, verificationId: f.v.id, releasedAt: null });
    expect(await left.userVerification.findUnique({ where: { id: old.id } })).toMatchObject({ releaseSlot: old.id, releasedAt: expect.any(Date) });
    expect(await left.enterpriseSubjectClaim.findUnique({ where: { usccKey: keys.key(other) } })).toMatchObject({ userId: f.b.id, verificationId: old.id, releasedAt: null });
    await expect(subjects.assertClaim(left, f.v.id, f.a.id)).rejects.toThrow();
    const provisioning = new EnterpriseProvisioningService(left, {} as never, {} as never, {} as never, subjects);
    await expect(provisioning.startProvisioning({ userId: f.a.id, verificationId: f.v.id, uscc: f.uscc, enterpriseName: '旧任务', verifiedAt: new Date().toISOString() })).rejects.toThrow('enterprise_provision_claim_invalid');
  });
});
