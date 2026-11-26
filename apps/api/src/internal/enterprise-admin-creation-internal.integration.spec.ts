import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { NestFastifyApplication, FastifyAdapter } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { createHmac, randomUUID } from 'crypto';
import { ENTERPRISE_ADMIN_PERMISSION, EnterpriseAdminError as E } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/security/crypto.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';
import { ENTERPRISE_VERIFY_PROVIDER } from '../verification/enterprise-verify.provider';
import { BillingEnterpriseAccountClient } from '../billing/billing-provisioning.client';
import { EnterpriseSubjectClaimService } from '../enterprise-subject/enterprise-subject-claim.service';
import { EnterpriseOwnerEligibilityService } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { InternalTokenGuard } from './internal-token.guard';
import { ForwardedAdminPermissionGuard } from './forwarded-admin-permission.guard';
import { EnterpriseAdminCreationInternalService } from './enterprise-admin-creation-internal.service';
import { EnterpriseAdminCreationInternalController } from './enterprise-admin-creation-internal.controller';
import { EnterpriseAdminAccessGuard } from './enterprise-admin-access.guard';
import { EnterpriseAdminAuditService } from '../enterprise-admin/enterprise-admin-audit.service';
import { EnterpriseAdminUploadService } from '../enterprise-admin/enterprise-admin-upload.service';
import { ObjectStoreFactory } from '../enterprise-verify/object-store/object-store.factory';

const url = process.env.USER_DB_TEST_URL;
if (!url && process.env.CI) throw new Error('USER_DB_TEST_URL required for real HTTP database evidence');
const db = url ? describe : describe.skip;
jest.setTimeout(20000);
db('EAC06 actual signed internal HTTP and PostgreSQL', () => {
  const prefix = `eac-http-${randomUUID().slice(0, 8)}`, path = '/api/internal/user/admin/enterprise-admin-creations';
  let app: NestFastifyApplication, base: string, config: ConfigService, prisma: PrismaService, raw: PrismaClient;
  let phones: PhoneLookupService, owners: EnterpriseOwnerEligibilityService, crypto: CryptoService;
  let nextPhone = 0;
  const billing = { checkEnterpriseSubject: jest.fn() };
  const enterpriseVerify = { ready: true, verifyEnterprise: jest.fn() };
  beforeAll(async () => {
    if (!/test/i.test(new URL(url!).pathname)) throw new Error('scratch test database required');
    config = new ConfigService({ DATABASE_URL: url, EMAIL_PHONE_ENCRYPTION_KEY: '11'.repeat(32),
      PHONE_LOOKUP_HMAC_KEY: '22'.repeat(32), ENTERPRISE_USCC_HMAC_KEY: '33'.repeat(32),
      ENTERPRISE_SUBJECT_CLAIMS_ENABLED: 'true', ENTERPRISE_SUBJECT_CLAIMS_READY: 'true',
      ENTERPRISE_ADMIN_CREATION_ENABLED: 'true', PLATFORM_REGION: 'domestic', AUTH_PROVIDER: 'authing',
      ADMIN_TO_USER_TOKEN: 'eac-test-token', ADMIN_TO_USER_CONTEXT_SECRET: 'eac-test-context-secret',
      BILLING_TO_USER_TOKEN: 'eac-test-billing-token' });
    crypto = new CryptoService(config); prisma = new PrismaService(config, crypto);
    raw = new PrismaClient({ datasources: { db: { url } } });
    const module = await Test.createTestingModule({ controllers: [EnterpriseAdminCreationInternalController], providers: [
      { provide: ConfigService, useValue: config }, { provide: PrismaService, useValue: prisma },
      { provide: CryptoService, useValue: crypto }, { provide: BillingEnterpriseAccountClient, useValue: billing },
      { provide: ENTERPRISE_VERIFY_PROVIDER, useValue: enterpriseVerify },
      PhoneLookupService, EnterpriseSubjectKeyService, EnterpriseSubjectClaimService, EnterpriseOwnerEligibilityService,
      RuntimeConfigService, EnterpriseAdminCreationInternalService, InternalTokenGuard, ForwardedAdminPermissionGuard,
      EnterpriseAdminAccessGuard, EnterpriseAdminAuditService, EnterpriseAdminUploadService, ObjectStoreFactory,
    ] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api'); app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0, '127.0.0.1'); base = await app.getUrl();
    phones = module.get(PhoneLookupService); owners = module.get(EnterpriseOwnerEligibilityService);
    console.info('EAC real HTTP fixture', { base, database: new URL(url!).pathname, signedGuards: true });
  });
  beforeEach(() => { billing.checkEnterpriseSubject.mockImplementation(async (uscc: string) => ({ uscc, occupied: false, truncated: false, accounts: [] }));
    enterpriseVerify.verifyEnterprise.mockResolvedValue({ outcome: 'consistent' }); });
  afterAll(async () => {
    if (!app) return;
    await raw.enterpriseAccountProvisioning.deleteMany({ where: { userId: { startsWith: prefix } } });
    await raw.enterpriseOnboardingApplication.deleteMany({ where: { userId: { startsWith: prefix } } });
    await raw.tenant.deleteMany({ where: { id: { startsWith: prefix } } });
    await raw.user.deleteMany({ where: { id: { startsWith: prefix } } });
    await app.close(); await raw.$disconnect();
  });
  function headers(permissions: string[] = [ENTERPRISE_ADMIN_PERMISSION]) {
    const context = Buffer.from(JSON.stringify({ version: 1, adminId: 'test-review-operator', presetRole: 'operator',
      permissions, requestId: randomUUID(), issuedAt: new Date().toISOString() })).toString('base64url');
    return { 'content-type': 'application/json', connection: 'close', 'x-internal-caller': 'admin-api', 'x-internal-token': 'eac-test-token',
      'x-billing-api-version': '2026-05-16', 'x-admin-context': context,
      'x-admin-context-signature': createHmac('sha256', 'eac-test-context-secret').update(context).digest('hex') };
  }
  async function request(route: string, body?: unknown, auth = headers()) {
    const response = await fetch(`${base}${path}/${route}`, { method: body === undefined ? 'GET' : 'POST', headers: auth,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as any };
  }
  async function user(options: { legacy?: 'plain' | 'encrypted'; active?: boolean; deleted?: boolean; phone?: string } = {}) {
    const phone = options.phone ?? `138${String(++nextPhone).padStart(8, '0')}`;
    const data = { id: `${prefix}-${randomUUID()}`, password: 'unused', nickname: '手机号选人', isActive: options.active ?? true,
      deletedAt: options.deleted ? new Date() : null };
    const u = options.legacy
      ? await raw.user.create({ data: { ...data, phone: options.legacy === 'plain' ? `+86 ${phone.slice(0, 3)}-${phone.slice(3, 7)}-${phone.slice(7)}` : crypto.encrypt(`86 ${phone.slice(0, 3)} ${phone.slice(3, 7)} ${phone.slice(7)}`) } })
      : await prisma.user.create({ data: { ...data, ...phones.writeData(phone) } });
    return { ...u, canonicalPhone: phone };
  }
  it('review-only operator finds normal user without personal realname and receives only masked fields', async () => {
    const u = await user();
    const response = await request('owner-lookup', { phone: `+86 ${u.canonicalPhone.slice(0, 3)}-${u.canonicalPhone.slice(3, 7)}-${u.canonicalPhone.slice(7)}` });
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ code: 0, message: 'ok', data: { found: true, eligible: true, reasonCode: null,
      owner: { userId: u.id, nickname: u.nickname, phoneMasked: `138****${u.canonicalPhone.slice(-4)}` } } });
    expect(await prisma.userVerification.count({ where: { userId: u.id, type: 'PERSONAL' } })).toBe(0);
    expect(JSON.stringify(response.body)).not.toContain(u.canonicalPhone);
  });
  it.each(['plain', 'encrypted'] as const)('legacy %s format resolves exactly', async legacy => {
    const u = await user({ legacy });
    expect((await request('owner-lookup', { phone: u.canonicalPhone })).body.data).toMatchObject({ eligible: true, owner: { userId: u.id } });
  });
  it('unregistered and ambiguous historical mapping are rejected without creating users', async () => {
    const count = await raw.user.count();
    expect((await request('owner-lookup', { phone: '13999999999' })).body.data).toEqual({ found: false, owner: null, eligible: false, reasonCode: E.USER_NOT_FOUND });
    expect(await raw.user.count()).toBe(count);
    const a = await user(), b = await user({ legacy: 'plain', phone: a.canonicalPhone });
    const response = await request('owner-lookup', { phone: a.canonicalPhone });
    expect(response.status).toBe(409); expect(response.body.code).toBe(E.PHONE_AMBIGUOUS);
    expect(response.body.data).toBeNull(); expect(b.id).not.toBe(a.id);
  });
  it('submission recheck pins a legacy phone blind index, but read-only check does not write it', async () => {
    const u = await user({ legacy: 'plain' });
    const body = { enterpriseName: '测试企业', uscc: '91310000AA77777777', ownerUserId: u.id, ownerPhone: u.canonicalPhone };
    expect((await request('check', body)).body.data.available).toBe(true);
    expect((await raw.user.findUniqueOrThrow({ where: { id: u.id } })).phoneLookupKey).toBeNull();
    await prisma.$transaction(tx => owners.recheckSelectedOwner(tx, u.id, u.canonicalPhone));
    expect((await raw.user.findUniqueOrThrow({ where: { id: u.id } })).phoneLookupKey).toBe(phones.requireKey(u.canonicalPhone));
    const other = await user();
    await expect(raw.user.update({ where: { id: other.id }, data: phones.writeData(u.canonicalPhone) })).rejects.toMatchObject({ code: 'P2002' });
  });
  it('checks the enterprise name and USCC through the existing provider and returns only an opaque proof', async () => {
    const u = await user();
    const input = { enterpriseName: '企业二要素测试有限公司', uscc: '91310000AA67676767', ownerUserId: u.id,
      ownerPhone: u.canonicalPhone, idempotencyKey: randomUUID() };
    const response = await request('check', input);
    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ available: true, enterpriseVerified: true,
      verificationProof: expect.stringMatching(/^[A-Za-z0-9_-]+\.[0-9a-f]{64}$/) });
    expect(enterpriseVerify.verifyEnterprise).toHaveBeenCalledWith(expect.objectContaining({
      enterpriseName: input.enterpriseName, uscc: input.uscc,
      merchantBizId: expect.stringMatching(/^[A-Za-z0-9]{1,32}$/), merchantUserId: expect.stringMatching(/^[A-Za-z0-9]{1,32}$/),
    }));
    expect(JSON.stringify(response.body.data)).not.toContain(input.enterpriseName);

    enterpriseVerify.verifyEnterprise.mockResolvedValueOnce({ outcome: 'inconsistent', bizCode: '2' });
    const rejected = await request('check', { ...input, idempotencyKey: randomUUID() });
    expect(rejected.status).toBe(422); expect(rejected.body.code).toBe(E.ENTERPRISE_MISMATCH);
  });
  it.each([{ active: false }, { deleted: true }, { active: false, deleted: true }])('inactive/deleted/logout tombstone %j is ineligible', async state => {
    const u = await user(state);
    expect((await request('owner-lookup', { phone: u.canonicalPhone })).body.data).toMatchObject({ eligible: false, reasonCode: E.USER_INACTIVE });
  });
  it('actual enterprise Owner rejected; ordinary active enterprise member allowed, independent of UserRole', async () => {
    const owner = await user(), member = await user();
    await prisma.user.update({ where: { id: member.id }, data: { role: 'ADMIN' } });
    const tenant = await prisma.tenant.create({ data: { id: `${prefix}-tenant-${randomUUID()}`, name: '企业', type: 'enterprise', ownerUserId: owner.id, billingAccountId: 'test-account' } });
    await prisma.tenantMember.createMany({ data: [{ tenantId: tenant.id, userId: owner.id, role: 'owner' }, { tenantId: tenant.id, userId: member.id }] });
    expect((await request('owner-lookup', { phone: owner.canonicalPhone })).body.data).toMatchObject({ eligible: false, reasonCode: E.OWNER_CONFLICT });
    expect((await request('owner-lookup', { phone: member.canonicalPhone })).body.data).toMatchObject({ eligible: true });
  });
  it.each(['live', 'application', 'provisioning'])('%s enterprise subject prevents new selection', async kind => {
    const u = await user();
    const verificationId = randomUUID();
    const v = await prisma.userVerification.create({ data: { id: verificationId, userId: u.id, type: 'ENTERPRISE', status: 'VERIFIED',
      ...(kind === 'live' ? {} : { releaseSlot: verificationId, releasedAt: new Date(), releaseReason: 'test-history' }) } });
    if (kind === 'application') await prisma.enterpriseOnboardingApplication.create({ data: { userId: u.id, verificationId: v.id, applicationNo: `EVR-${randomUUID()}`, reviewStatus: 'PENDING_REVIEW' } });
    if (kind === 'provisioning') await prisma.enterpriseAccountProvisioning.create({ data: { userId: u.id, verificationId: v.id, status: 'FAILED_RETRYABLE' } });
    expect((await request('owner-lookup', { phone: u.canonicalPhone })).body.data).toMatchObject({ eligible: false, reasonCode: E.APPLICATION_CONFLICT });
  });
  it.each(['phone', 'inactive', 'owner'])('locked submission recheck rejects stale %s after an overlapping writer', async kind => {
    const u = await user();
    expect((await request('owner-lookup', { phone: u.canonicalPhone })).body.data.eligible).toBe(true);
    let release!: () => void, held!: () => void;
    const hold = new Promise<void>(r => { held = r; }), gate = new Promise<void>(r => { release = r; });
    const writer = raw.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${u.id} FOR UPDATE`;
      if (kind === 'phone') await tx.user.update({ where: { id: u.id }, data: phones.writeData(`137${String(++nextPhone).padStart(8, '0')}`) });
      if (kind === 'inactive') await tx.user.update({ where: { id: u.id }, data: { isActive: false } });
      if (kind === 'owner') await tx.tenant.create({ data: { id: `${prefix}-tenant-${randomUUID()}`, name: '转入企业', type: 'enterprise', ownerUserId: u.id } });
      held(); await gate;
    }, { timeout: 10000 });
    await hold;
    let pid = 0;
    const selected = prisma.$transaction(async tx => {
      pid = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid;
      await owners.recheckSelectedOwner(tx, u.id, u.canonicalPhone);
    }, { timeout: 10000 });
    const outcomes = Promise.allSettled([writer, selected]);
    try {
      const deadline = Date.now() + 4000; let blocked = false;
      while (Date.now() < deadline) {
        const rows = await raw.$queryRaw<Array<{ wait_event_type: string | null }>>`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${pid}`;
        if (rows[0]?.wait_event_type === 'Lock') { blocked = true; break; }
        await new Promise(r => setTimeout(r, 15));
      }
      expect(blocked).toBe(true);
    } finally { release(); }
    const results = await outcomes;
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
    const error = (results[1] as PromiseRejectedResult).reason;
    expect(error.response.code).toBe(kind === 'phone' ? E.PHONE_CHANGED : kind === 'inactive' ? E.USER_INACTIVE : E.OWNER_CONFLICT);
  });
  it('wrong permission, caller/token, version, missing or forged trusted context cannot query', async () => {
    for (const auth of [headers([]), headers(['admin.users.manage']), { ...headers(), 'x-internal-caller': 'billing-api', 'x-internal-token': 'eac-test-billing-token' },
      { ...headers(), 'x-internal-token': 'wrong' }, { ...headers(), 'x-billing-api-version': 'wrong' },
      { ...headers(), 'x-admin-context': '' }, { ...headers(), 'x-admin-context-signature': '0'.repeat(64) }]) {
      const response = await request('owner-lookup', { phone: '13999999999' }, auth);
      expect([401, 403, 400]).toContain(response.status); expect(response.body.data).toBeNull();
    }
  });
  it('strict fields reject forged body operatorId; check uses selected phone and preserves dependency errors', async () => {
    const u = await user();
    expect((await request('owner-lookup', { phone: u.canonicalPhone, operatorId: 'forged' })).body.code).toBe(E.INVALID_INPUT);
    const body = { enterpriseName: '测试企业', uscc: '91310000AA88888888', ownerUserId: u.id, ownerPhone: u.canonicalPhone };
    expect(await request('check', body)).toMatchObject({ status: 201, body: { code: 0, data: { available: true, enterpriseVerified: true } } });
    expect((await request('check', { ...body, ownerPhone: '13999999999' })).body.code).toBe(E.PHONE_CHANGED);
    billing.checkEnterpriseSubject.mockRejectedValue(new Error('dependency down'));
    const failed = await request('check', body); expect(failed.status).toBe(503); expect(failed.body.code).toBe(E.BILLING_UNAVAILABLE);
  });
  it('default/plane/readiness/phone-security gates disable lookup and capabilities truthfully', async () => {
    for (const [key, value] of [['ENTERPRISE_ADMIN_CREATION_ENABLED', 'false'], ['PLATFORM_REGION', 'global'],
      ['ENTERPRISE_SUBJECT_CLAIMS_READY', 'false']]) {
      const previous = config.get(key); config.set(key, value);
      try { expect((await request('capabilities')).body.data.enabled).toBe(false);
        expect((await request('owner-lookup', { phone: '13999999999' })).body.code).toBe(E.DISABLED); }
      finally { config.set(key, previous); }
    }
    // Runtime region determines the provider; an obsolete environment hint is not authoritative.
    config.set('AUTH_PROVIDER', 'auth0');
    try { expect((await request('capabilities')).body.data.enabled).toBe(true); }
    finally { config.set('AUTH_PROVIDER', 'authing'); }
    enterpriseVerify.ready = false;
    try { expect((await request('capabilities')).body.data.enabled).toBe(false); }
    finally { enterpriseVerify.ready = true; }
  });
});
