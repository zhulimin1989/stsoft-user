import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { NestFastifyApplication, FastifyAdapter } from '@nestjs/platform-fastify';
import { PrismaClient, Prisma } from '@prisma/client';
import { createHash, createHmac, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { EnterpriseAdminError as E, ENTERPRISE_ADMIN_PERMISSION, EnterpriseAdminCreationInput, REALNAME_CONSENT_VERSION } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/security/crypto.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';
import { ENTERPRISE_VERIFY_PROVIDER } from '../verification/enterprise-verify.provider';
import { EnterpriseSubjectClaimService } from '../enterprise-subject/enterprise-subject-claim.service';
import { EnterpriseOwnerEligibilityService } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { BillingInternalClient } from '../billing/billing-internal.client';
import { BillingEnterpriseAccountClient, BillingProvisioningClient } from '../billing/billing-provisioning.client';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { ObjectStoreFactory } from '../enterprise-verify/object-store/object-store.factory';
import { registerEnterpriseMultipart } from '../enterprise-verify/strict-license-multipart';
import { EnterpriseAdminUploadService } from '../enterprise-admin/enterprise-admin-upload.service';
import { EnterpriseAdminAuditService } from '../enterprise-admin/enterprise-admin-audit.service';
import { EnterpriseAdminCompletionService } from '../enterprise-admin/enterprise-admin-completion.service';
import { EnterpriseAdminRecoveryPolicyService } from '../enterprise-admin/enterprise-admin-recovery-policy.service';
import { EnterpriseAdminRecoveryService } from './enterprise-admin-recovery.service';
import { EnterpriseProvisioningService } from '../verification/enterprise-provisioning.service';
import { EnterpriseProvisioningOutboxService } from '../verification/enterprise-provisioning-outbox.service';
import { EnterpriseAdminCreationInternalController } from './enterprise-admin-creation-internal.controller';
import { EnterpriseAdminCreationInternalService } from './enterprise-admin-creation-internal.service';
import { EnterpriseAdminAdmissionService } from './enterprise-admin-admission.service';
import { EnterpriseAdminAccessGuard } from './enterprise-admin-access.guard';
import { InternalTokenGuard } from './internal-token.guard';
import { ForwardedAdminPermissionGuard } from './forwarded-admin-permission.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { VerificationService } from '../verification/verification.service';
import { EnterpriseVerificationFileService } from '../enterprise-verify/enterprise-verification-file.service';
import { TenantRepository } from '../tenant/tenant.repository';
import { fork, ChildProcess } from 'child_process';

const url = process.env.USER_DB_TEST_URL, billingUrl = process.env.EAC_BILLING_HTTP_URL;
if (process.env.CI && (!url || !billingUrl)) throw new Error('Explicit owned User DB and Billing HTTP fixture required');
const db = url && billingUrl ? describe : describe.skip;
jest.setTimeout(25000);
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
db('EAC09/EAC10 real User HTTP -> real Billing HTTP, isolated PostgreSQL', () => {
  const prefix = `eac5-${randomUUID().slice(0, 8)}`, actor = `${prefix}-operator`, route = '/api/internal/user/admin/enterprise-admin-creations';
  const codePrefix = `91310000${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  let raw: PrismaClient, prisma: PrismaService, second: PrismaService, app: NestFastifyApplication, base: string, config: ConfigService, root: string;
  let outbox: EnterpriseProvisioningOutboxService, phones: PhoneLookupService, completion: EnterpriseAdminCompletionService, admission: EnterpriseAdminAdmissionService;
  let audit: EnterpriseAdminAuditService, provision: EnterpriseProvisioningService, bill: BillingEnterpriseAccountClient, mirror: BillingProvisioningClient;
  const userIds: string[] = [], sessionIds: string[] = [];
  let seq = 0;
  let barrier: { mode: 'one' | 'two'; held: ReturnType<typeof deferred>; release: ReturnType<typeof deferred>; starts: number[]; done: number; started: ReturnType<typeof deferred> } | null = null;
  beforeAll(async () => {
    if (!/test/i.test(new URL(url!).pathname) || new URL(billingUrl!).hostname !== '127.0.0.1') throw new Error('owned fixtures only');
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'eac-batch05-'));
    config = new ConfigService({ DATABASE_URL: `${url}?connection_limit=5`, EMAIL_PHONE_ENCRYPTION_KEY: '11'.repeat(32), PHONE_LOOKUP_HMAC_KEY: '22'.repeat(32),
      ENTERPRISE_USCC_HMAC_KEY: '33'.repeat(32), ENTERPRISE_SUBJECT_CLAIMS_ENABLED: 'true', ENTERPRISE_SUBJECT_CLAIMS_READY: 'true',
      ENTERPRISE_ADMIN_CREATION_ENABLED: 'true', ENTERPRISE_PROVISIONING_WORKER_ENABLED: 'false', REALNAME_FAKE_PASS: 'false',
      PLATFORM_REGION: 'domestic', AUTH_PROVIDER: 'authing', ENTERPRISE_VERIFY_STORAGE_PROVIDER: 'local', ENTERPRISE_VERIFY_STORAGE_LOCAL_ROOT: root,
      ADMIN_TO_USER_TOKEN: 'eac5-admin-token', ADMIN_TO_USER_CONTEXT_SECRET: 'eac5-context', BILLING_SERVICE_URL: `${billingUrl}/api/internal/billing/admin`, USER_TO_BILLING_TOKEN: 'eac5-billing-token' });
    const crypto = new CryptoService(config); prisma = new PrismaService(config, crypto); second = new PrismaService(config, crypto);
    raw = new PrismaClient({ datasources: { db: { url } } }); await Promise.all([prisma.$connect(), second.$connect(), raw.$connect()]);
    const instrumented = new Proxy(prisma, { get(target, property) {
      if (property === '$transaction') return (fn: unknown, options: unknown) => {
        if (typeof fn !== 'function' || !barrier) return (prisma.$transaction as Function)(fn, options);
        const active = barrier;
        return prisma.$transaction(async tx => {
          const pid = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid;
          active.starts.push(pid); if (active.starts.length === 2) active.started.resolve();
          const result = await fn(tx);
          active.done++; if (active.mode === 'one' || active.done === 2) active.held.resolve();
          await active.release.promise; return result;
        }, { timeout: 15000 });
      }
      const value = Reflect.get(target, property, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const module = await Test.createTestingModule({ controllers: [EnterpriseAdminCreationInternalController], providers: [
      { provide: ConfigService, useValue: config }, { provide: PrismaService, useValue: instrumented }, { provide: CryptoService, useValue: crypto },
      { provide: ENTERPRISE_VERIFY_PROVIDER, useValue: { ready: true, verifyEnterprise: jest.fn().mockResolvedValue({ outcome: 'consistent' }) } },
      PhoneLookupService, EnterpriseSubjectKeyService, EnterpriseSubjectClaimService, EnterpriseOwnerEligibilityService,
      BillingInternalClient, BillingEnterpriseAccountClient, BillingProvisioningClient, RuntimeConfigService, ObjectStoreFactory,
      EnterpriseAdminUploadService, EnterpriseAdminAuditService, EnterpriseAdminCompletionService, EnterpriseAdminAdmissionService,
      EnterpriseAdminRecoveryPolicyService, EnterpriseAdminRecoveryService,
      EnterpriseProvisioningOutboxService, EnterpriseProvisioningService, EnterpriseAdminCreationInternalService,
      InternalTokenGuard, ForwardedAdminPermissionGuard, EnterpriseAdminAccessGuard,
      { provide: 'ENTERPRISE_PROVISIONING_SERVICE', useExisting: EnterpriseProvisioningService },
    ] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter({ forceCloseConnections: true }), { logger: false });
    app.setGlobalPrefix('api'); app.useGlobalFilters(new HttpExceptionFilter(module.get(EnterpriseAdminAuditService))); registerEnterpriseMultipart(app.getHttpAdapter().getInstance(), config);
    await app.listen(0, '127.0.0.1'); base = await app.getUrl();
    outbox = module.get(EnterpriseProvisioningOutboxService); phones = module.get(PhoneLookupService); completion = module.get(EnterpriseAdminCompletionService);
    admission = module.get(EnterpriseAdminAdmissionService); audit = module.get(EnterpriseAdminAuditService); provision = module.get(EnterpriseProvisioningService);
    bill = module.get(BillingEnterpriseAccountClient); mirror = module.get(BillingProvisioningClient);
    console.info('EAC05 actual joint HTTP', { user: base, billing: billingUrl, root, database: new URL(url!).pathname });
  });
  beforeEach(async () => { await fixture({ mode: null, hold: null }); config.set('ENTERPRISE_ADMIN_CREATION_ENABLED', 'true'); });
  afterEach(async () => { await resume(); if (barrier) { barrier.release.resolve(); barrier = null; } });
  afterAll(async () => {
    if (!raw) return; if (barrier) { barrier.release.resolve(); barrier = null; }
    await fixture({ mode: null, hold: null }); await resume();
    await raw.enterpriseAdminCreationEvent.deleteMany({ where: { OR: [{ operatorId: actor }, { request: { ownerUserId: { in: userIds } } }] } });
    for (const id of sessionIds) await raw.enterpriseAdminCreationEvent.deleteMany({ where: { detail: { path: ['sessionId'], equals: id } } });
    await raw.enterpriseAdminCreationRequest.deleteMany({ where: { ownerUserId: { in: userIds } } });
    await raw.enterpriseSubjectClaim.deleteMany({ where: { userId: { in: userIds } } });
    await raw.enterpriseAdminLicenseUpload.deleteMany({ where: { sessionId: { in: sessionIds } } });
    await raw.enterpriseAdminUploadSession.deleteMany({ where: { id: { in: sessionIds } } });
    await raw.enterpriseVerificationFile.deleteMany({ where: { userId: { in: userIds } } });
    await raw.enterpriseOnboardingApplication.deleteMany({ where: { userId: { in: userIds } } });
    await raw.enterpriseAccountProvisioning.deleteMany({ where: { userId: { in: userIds } } });
    await raw.onboardingProvisioningOutbox.deleteMany({ where: { userId: { in: userIds } } });
    await raw.workspaceMirrorOutbox.deleteMany({ where: { userId: { in: userIds } } });
    await raw.tenant.deleteMany({ where: { ownerUserId: { in: userIds } } });
    await raw.userVerificationEvent.deleteMany({ where: { userId: { in: userIds } } }); await raw.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close(); await Promise.all([raw.$disconnect(), second.$disconnect()]);
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(root).startsWith('eac-batch05-')) throw new Error('bad cleanup root');
    await fs.rm(root, { recursive: true });
  });
  function headers(adminId = actor, permission = [ENTERPRISE_ADMIN_PERMISSION]) {
    const encoded = Buffer.from(JSON.stringify({ version: 1, adminId, permissions: permission, requestId: randomUUID(), issuedAt: new Date().toISOString() })).toString('base64url');
    return { connection: 'close', 'content-type': 'application/json', 'x-internal-caller': 'admin-api', 'x-internal-token': 'eac5-admin-token',
      'x-billing-api-version': '2026-05-16', 'x-admin-context': encoded, 'x-admin-context-signature': createHmac('sha256', 'eac5-context').update(encoded).digest('hex') };
  }
  async function request(pathname: string, body?: unknown, auth = headers()) {
    const response = await fetch(`${base}${route}${pathname}`, { method: body === undefined ? 'GET' : 'POST', headers: auth, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as any };
  }
  async function fixture(value: { mode?: string | null; hold?: string | null }) { await fetch(`${billingUrl}/_fixture/config`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fixture-token': 'eac5-fixture-control' }, body: JSON.stringify(value) }); }
  async function resume() { await fetch(`${billingUrl}/_fixture/resume`, { method: 'POST', headers: { 'x-fixture-token': 'eac5-fixture-control' } }); }
  async function entered() {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) { const result = await fetch(`${billingUrl}/_fixture/barrier`, { headers: { 'x-fixture-token': 'eac5-fixture-control' } }); if ((await result.json() as any).entered) return;
      await new Promise(r => setTimeout(r, 15)); }
    throw new Error('Billing barrier not entered');
  }
  async function prepare() {
    const phone = `138${String(++seq + 500000).padStart(8, '0')}`, userId = `${prefix}-${randomUUID()}`; userIds.push(userId);
    await prisma.user.create({ data: { id: userId, password: 'unused', nickname: '正常未个人实名', ...phones.writeData(phone) } });
    const personal = await prisma.tenant.create({ data: { name: '个人原主区', type: 'personal', ownerUserId: userId, slug: `personal-${userId}` } });
    await prisma.tenantMember.create({ data: { tenantId: personal.id, userId, role: 'owner' } }); await prisma.user.update({ where: { id: userId }, data: { currentTenantId: personal.id } });
    const sessionResponse = await request('/upload-sessions', {}); expect(sessionResponse.status).toBe(201); const sessionId = sessionResponse.body.data.id; sessionIds.push(sessionId);
    const form = Buffer.concat([Buffer.from('--file\r\nContent-Disposition: form-data; name="file"; filename="license.png"\r\nContent-Type: image/png\r\n\r\n'), png, Buffer.from('\r\n--file--\r\n')]);
    const response = await fetch(`${base}${route}/upload-sessions/${sessionId}/license`, { method: 'POST', headers: { ...headers(), 'content-type': 'multipart/form-data; boundary=file' }, body: new Uint8Array(form) });
    const upload = (await response.json() as any).data; expect(response.status).toBe(201);
    const input: EnterpriseAdminCreationInput = { enterpriseName: '线下核实测试企业', uscc: `${codePrefix}${String(seq).padStart(4, '0')}`, ownerUserId: userId, ownerPhone: phone,
      uploadSessionId: sessionId, licenseUploadId: upload.id, idempotencyKey: randomUUID() };
    return { input, userId, phone, personal };
  }
  async function accepted(f: Awaited<ReturnType<typeof prepare>>) {
    const response = await request('', f.input); expect(response.status).toBe(202); expect(response.body.code).toBe(0); return response.body.data;
  }
  it('EAC18 history is bounded, includes only the original trusted key attempts, and omits raw detail',async()=>{
    const f=await prepare(),record=await accepted(f),keyHash=createHash('sha256').update(f.input.idempotencyKey).digest('hex'),operationId=randomUUID();
    const refusal=await raw.enterpriseAdminCreationEvent.create({data:{operatorId:actor,operatorType:'ADMIN',correlationId:operationId,idempotencyKey:keyHash,action:'ADMISSION_REJECTED',errorCode:E.USCC_CONFLICT,
      detail:{phone:'history_private_phone',objectKey:'history_private_object',claimToken:'history_private_lease',attempts:3,jobStatus:'FAILED'}}});
    const unrelated=await raw.enterpriseAdminCreationEvent.create({data:{operatorId:actor+'-other',operatorType:'ADMIN',correlationId:randomUUID(),idempotencyKey:keyHash,action:'ADMISSION_REJECTED',errorCode:E.USCC_CONFLICT}});
    try{
      const first=await request(`/${record.requestId}/history?limit=1`,undefined,headers(actor+'-reviewer'));
      expect(first.status).toBe(200);expect(first.body.data).toMatchObject({hasMore:true,scope:'REQUEST_AND_ORIGINAL_KEY'});expect(first.body.data.items).toHaveLength(1);
      const cursor=first.body.data.nextCursor;const older=await request(`/${record.requestId}/history?limit=100&beforeId=${cursor.id}&beforeAt=${encodeURIComponent(cursor.createdAt)}`);
      expect(older.status).toBe(200);expect(older.body.data.hasMore).toBe(false);expect(older.body.data.items.every((r:any)=>r.id!==first.body.data.items[0].id)).toBe(true);
      const exact=await request(`/${record.requestId}/history?operationId=${operationId}`);expect(exact.status).toBe(200);expect(exact.body.data.items).toHaveLength(1);expect(exact.body.data.items[0]).toMatchObject({id:refusal.id,action:'ADMISSION_REJECTED',errorCode:E.USCC_CONFLICT,attempts:3});
      const all=await request(`/${record.requestId}/history?limit=100`);expect(all.body.data.items.some((r:any)=>r.id===unrelated.id)).toBe(false);
      expect(JSON.stringify(all.body)).not.toMatch(/history_private_|objectKey|claimToken|idempotencyKey|fingerprint|usccKey|"detail"/);
    }finally{await raw.enterpriseAdminCreationEvent.deleteMany({where:{id:{in:[refusal.id,unrelated.id]}}});}
  });
  it('EAC18 production history reader succeeds with a SELECT-only PostgreSQL role; write attempts fail',async()=>{
    const f=await prepare(),record=await accepted(f),role='eac9_reader_'+randomUUID().replace(/-/g,'').slice(0,8);
    await raw.$executeRawUnsafe(`CREATE ROLE "${role}" LOGIN PASSWORD 'owned_reader_only'`);
    await raw.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    await raw.$executeRawUnsafe(`GRANT SELECT ON enterprise_admin_creation_requests,enterprise_admin_creation_events TO "${role}"`);
    const readerUrl=new URL(url!);readerUrl.username=role;readerUrl.password='owned_reader_only';const reader=new PrismaClient({datasources:{db:{url:readerUrl.toString()}}});
    try{const service=new EnterpriseAdminCompletionService(reader as never,bill,phones,app.get(EnterpriseSubjectKeyService));
      const data=await service.history(record.requestId,{limit:20});expect(data.items.some(e=>e.action==='ACCEPTED')).toBe(true);
      await expect(reader.enterpriseAdminCreationEvent.create({data:{requestId:record.requestId,action:'ACCESS_REJECTED',correlationId:randomUUID()}})).rejects.toThrow();
    }finally{await reader.$disconnect();await raw.$executeRawUnsafe(`DROP OWNED BY "${role}"`);await raw.$executeRawUnsafe(`DROP ROLE "${role}"`);}
  });
  it('EAC18 history remains readable with creation disabled and Billing down, without changing original resources',async()=>{
    const f=await prepare(),record=await accepted(f);await run(record);
    const before=await Promise.all([raw.enterpriseAdminCreationRequest.findUnique({where:{id:record.requestId}}),raw.enterpriseAccountProvisioning.findUnique({where:{verificationId:record.verificationId}}),raw.onboardingProvisioningOutbox.findUnique({where:{idempotencyKey:'ent-prov:'+record.verificationId}}),raw.enterpriseAdminCreationEvent.count({where:{requestId:record.requestId}})]);
    config.set('ENTERPRISE_ADMIN_CREATION_ENABLED','false');await fixture({mode:'proof_down'});
    try{const data=await request(`/${record.requestId}/history`);expect(data.status).toBe(200);expect(data.body.data.items.some((r:any)=>r.action==='PROVISION_STATE_CHANGED')).toBe(true);
      expect(await Promise.all([raw.enterpriseAdminCreationRequest.findUnique({where:{id:record.requestId}}),raw.enterpriseAccountProvisioning.findUnique({where:{verificationId:record.verificationId}}),raw.onboardingProvisioningOutbox.findUnique({where:{idempotencyKey:'ent-prov:'+record.verificationId}}),raw.enterpriseAdminCreationEvent.count({where:{requestId:record.requestId}})])).toEqual(before);
      const verification=new VerificationService(prisma,config,{} as never,app.get(RuntimeConfigService),{} as never,
        new EnterpriseVerificationFileService(prisma,config,new ObjectStoreFactory(config)),provision,bill,app.get(EnterpriseSubjectClaimService));
      const snapshot=await verification.getLocalStatusForAdmin(f.userId);expect(snapshot.find(r=>r.id===record.verificationId)).toMatchObject({creationSource:'ADMIN_ASSISTED',verificationMethod:'ADMIN_OFFLINE',paymentMode:'ADMIN_WAIVED'});
    }finally{config.set('ENTERPRISE_ADMIN_CREATION_ENABLED','true');await fixture({mode:null});}
  });
  it('EAC18 history enforces signed review, strict cursor, bounded limit and original request existence',async()=>{
    const f=await prepare(),record=await accepted(f);
    expect((await request(`/${record.requestId}/history`,undefined,headers(actor,['admin.page.enterprise_accounts.manage']))).status).toBe(403);
    expect((await request(`/${record.requestId}/history`,undefined,{...headers(),'x-admin-context-signature':'forged'})).status).toBe(401);
    expect((await request(`/${record.requestId}/history?limit=101`)).status).toBe(400);
    expect((await request(`/${record.requestId}/history?beforeId=${randomUUID()}`)).status).toBe(400);
    expect((await request(`/${record.requestId}/history?operatorId=forged`)).status).toBe(400);
    expect((await request(`/${randomUUID()}/history`)).status).toBe(404);
  });
  async function run(record: { verificationId: string }) {
    const job = await prisma.onboardingProvisioningOutbox.findUniqueOrThrow({ where: { idempotencyKey: `ent-prov:${record.verificationId}` } });
    return outbox.processOne(job.id);
  }
  async function stats(verificationId: string) {
    const result = await fetch(`${billingUrl}/_fixture/stats`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fixture-token': 'eac5-fixture-control' }, body: JSON.stringify({ verificationId }) }); return result.json() as Promise<any>;
  }
  it('atomic 202 admission with worker off, followed by real resource-complete provisioning without personal realname or asset side effects', async () => {
    const f = await prepare(), record = await accepted(f);
    expect(record).toMatchObject({ publicStatus: 'SUBMITTED', provisioningStatus: 'PENDING', ownerUserId: f.userId, source: 'ADMIN_ASSISTED', verificationMethod: 'ADMIN_OFFLINE', paymentMode: 'ADMIN_WAIVED' });
    expect(record.ownerPhone).toBe(f.phone); expect(JSON.stringify(record)).not.toContain('objectKey');
    const rawRequest = await raw.enterpriseAdminCreationRequest.findUniqueOrThrow({ where: { id: record.requestId } });
    expect(rawRequest.ownerPhoneCiphertext).not.toBe(f.phone);
    const v = await prisma.userVerification.findUniqueOrThrow({ where: { id: record.verificationId } });
    const application = await prisma.enterpriseOnboardingApplication.findUniqueOrThrow({ where: { verificationId: v.id } });
    expect(application).toMatchObject({ reviewStatus: 'APPROVED', verifyOutcome: 'admin_offline', reviewedBy: actor, paymentAmount: null, paymentProofFileId: null, paymentSubmittedAt: null });
    expect((await raw.userVerification.findUniqueOrThrow({ where: { id: v.id } })).uscc).not.toBe(f.input.uscc);
    expect(await prisma.userAgreementConsent.count({ where: { userId: f.userId } })).toBe(0);
    expect((await stats(v.id)).accounts).toHaveLength(0);
    expect((await run(record))?.status).toBe('SUCCEEDED');
    const found = await request(`/${record.requestId}`); expect(found.body.data.publicStatus).toBe('SUCCEEDED');
    const prov = await prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: v.id } });
    expect(prov.completionVerifiedAt).toBeInstanceOf(Date); expect(prov.completionProof).toMatchObject({ version: 1, accountId: prov.billingAccountId, tenantId: prov.tenantId });
    const resources = (await stats(v.id)).accounts; expect(resources).toHaveLength(1); expect(resources[0]).toMatchObject({ type: 'enterprise', ownerUserId: f.userId, wallet: { balanceUsd: '0' } });
    expect(resources[0].members).toContainEqual({ userId: f.userId, role: 'owner', status: 'active' }); expect(resources[0].tenants[0].id).toBe(prov.tenantId);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: f.userId } })).currentTenantId).toBe(f.personal.id);
    expect(await prisma.userVerification.count({ where: { userId: f.userId, type: 'PERSONAL' } })).toBe(0);
    const purchase = new VerificationService(prisma, config, {} as never, new RuntimeConfigService(prisma, config), {} as never,
      new EnterpriseVerificationFileService(prisma, config, new ObjectStoreFactory(config)), provision, bill, new EnterpriseSubjectClaimService(prisma, config, new EnterpriseSubjectKeyService(config), bill, new EnterpriseOwnerEligibilityService(prisma, phones)));
    await expect(purchase.assertCanPurchase(f.userId, { tenantId: prov.tenantId! })).resolves.toBeUndefined();
    await expect(purchase.assertCanPurchase(f.userId, { tenantId: f.personal.id })).rejects.toThrow();
  });
  it('replay bypasses closed creation, expired file, stale phone and Billing preflight; changed content is a stable conflict', async () => {
    const f = await prepare(), record = await accepted(f), job = await prisma.onboardingProvisioningOutbox.findUniqueOrThrow({ where: { idempotencyKey: `ent-prov:${record.verificationId}` } });
    await prisma.user.update({ where: { id: f.userId }, data: { isActive: false, ...phones.writeData('13999999999') } });
    await raw.$executeRaw`UPDATE enterprise_admin_upload_sessions SET created_at=clock_timestamp()-interval '2 days',expires_at=clock_timestamp()-interval '1 day' WHERE id=${f.input.uploadSessionId}`;
    config.set('ENTERPRISE_ADMIN_CREATION_ENABLED', 'false'); await fixture({ mode: 'proof_down' });
    for (const status of ['PROCESSING', 'SUCCEEDED', 'EXHAUSTED']) {
      await prisma.onboardingProvisioningOutbox.update({ where: { id: job.id }, data: { status, attempts: 9, claimedBy: 'original', lockedAt: new Date() } });
      const before = await prisma.onboardingProvisioningOutbox.findUniqueOrThrow({ where: { id: job.id } });
      expect((await request('', f.input)).body.data.requestId).toBe(record.requestId);
      expect(await prisma.onboardingProvisioningOutbox.findUnique({ where: { id: job.id } })).toEqual(before);
    }
    expect((await request('', { ...f.input, enterpriseName: '不同内容' })).body.code).toBe(E.IDEMPOTENCY_CONFLICT);
    expect((await request('/resolve', { idempotencyKey: f.input.idempotencyKey })).body.data.found).toBe(true);
    expect((await request('/resolve', { idempotencyKey: f.input.idempotencyKey }, headers(`${actor}-other`))).body.data.found).toBe(false);
  });
  async function waitLock(pid: number) {
    const until = Date.now() + 6000;
    while (Date.now() < until) { const [row] = await raw.$queryRaw<Array<{ wait_event_type: string | null; wait_event: string | null }>>`SELECT wait_event_type,wait_event FROM pg_stat_activity WHERE pid=${pid}`;
      if (row?.wait_event_type === 'Lock') { console.info('EAC05 overlap', { pid, ...row }); return; } await new Promise(r => setTimeout(r, 15)); }
    throw new Error('independent connection did not overlap');
  }
  async function overlap(a: EnterpriseAdminCreationInput, b: EnterpriseAdminCreationInput) {
    const active = barrier = { mode: 'one', held: deferred(), release: deferred(), starts: [], done: 0, started: deferred() };
    const first = request('', a); await active.held.promise; const second = request('', b);
    try { await active.started.promise; expect(active.starts[0]).not.toBe(active.starts[1]); await waitLock(active.starts[1]); }
    finally { barrier = null; active.release.resolve(); }
    return Promise.all([first, second]);
  }
  it('real overlapping HTTP same key/same content returns one request and one initial job', async () => {
    const f = await prepare(), responses = await overlap(f.input, f.input);
    expect(responses.map(r => r.status)).toEqual([202, 202]); expect(responses[0].body.data.requestId).toBe(responses[1].body.data.requestId);
    expect(await prisma.enterpriseAdminCreationRequest.count({ where: { ownerUserId: f.userId } })).toBe(1);
    expect(await prisma.onboardingProvisioningOutbox.count({ where: { userId: f.userId } })).toBe(1);
    expect(await prisma.enterpriseOnboardingApplication.count({ where: { userId: f.userId } })).toBe(1);
    expect(await prisma.enterpriseSubjectClaim.count({ where: { userId: f.userId } })).toBe(1);
    expect(await prisma.enterpriseAdminCreationEvent.count({ where: { requestId: responses[0].body.data.requestId, action: 'ACCEPTED' } })).toBe(1);
  });
  it('same key/different contents waits for the key latch and rejects the loser', async () => {
    const f = await prepare(), responses = await overlap(f.input, { ...f.input, enterpriseName: '另一内容' });
    expect(responses[0].status).toBe(202); expect(responses[1].status).toBe(409); expect(responses[1].body.code).toBe(E.IDEMPOTENCY_CONFLICT);
    expect(await prisma.enterpriseAdminCreationRequest.count({ where: { ownerUserId: f.userId } })).toBe(1);
  });
  it('same USCC/different users compete on the actual common latch and cannot leave a losing application', async () => {
    const a = await prepare(), b = await prepare(), responses = await overlap(a.input, { ...b.input, uscc: a.input.uscc });
    expect(responses[0].status).toBe(202); expect(responses[1].status).toBe(409); expect(responses[1].body.code).toBe(E.USCC_CONFLICT);
    expect(await prisma.userVerification.count({ where: { userId: b.userId, type: 'ENTERPRISE' } })).toBe(0);
  });
  it('actual self-service submit and HTTP admin admission share the USCC latch and cannot both acquire the subject', async () => {
    const a = await prepare(), b = await prepare();
    const file = await prisma.enterpriseVerificationFile.create({ data: { userId: b.userId, objectKey: `eac5-self/${randomUUID()}`, sha256: 'a'.repeat(64), contentType: 'image/png', size: 8, originalFilename: 'fixture.png' } });
    const active = barrier = { mode: 'one', held: deferred(), release: deferred(), starts: [], done: 0, started: deferred() };
    const winner = request('', a.input); await active.held.promise;
    let pid = 0;
    const selfClient = new Proxy(second, { get(target, key) {
      if (key === '$transaction') return (fn: Function, options: unknown) => second.$transaction(async tx => { pid = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid; active.started.resolve(); return fn(tx); }, options as any);
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const verify = jest.fn().mockResolvedValue({ outcome: 'consistent' });
    const self = new VerificationService(selfClient, config, {} as never, new RuntimeConfigService(selfClient, config), { verifyEnterprise: verify } as never,
      new EnterpriseVerificationFileService(selfClient, config, new ObjectStoreFactory(config)), provision, bill,
      new EnterpriseSubjectClaimService(selfClient, config, new EnterpriseSubjectKeyService(config), bill, new EnterpriseOwnerEligibilityService(selfClient, phones)));
    const loser = self.submitVerification(b.userId, 'ENTERPRISE', { enterpriseName: '自助测试', uscc: a.input.uscc, licenseFileId: file.id, consentVersion: REALNAME_CONSENT_VERSION });
    const result = Promise.allSettled([loser]);
    try { await active.started.promise; expect(pid).not.toBe(active.starts[0]); await waitLock(pid); } finally { barrier = null; active.release.resolve(); }
    expect((await winner).status).toBe(202); expect((await result)[0].status).toBe('rejected'); expect(verify).toHaveBeenCalledTimes(1);
    expect(await prisma.userVerification.count({ where: { userId: b.userId, type: 'ENTERPRISE' } })).toBe(0);
  });
  function selfSubmit(client: PrismaService, verify = jest.fn().mockResolvedValue({ outcome: 'consistent' })) {
    return { verify, service: new VerificationService(client, config, {} as never, new RuntimeConfigService(client, config), { verifyEnterprise: verify } as never,
      new EnterpriseVerificationFileService(client, config, new ObjectStoreFactory(config)), provision, bill,
      new EnterpriseSubjectClaimService(client, config, new EnterpriseSubjectKeyService(config), bill, new EnterpriseOwnerEligibilityService(client, phones))) };
  }
  it('same-record self resubmission overlaps real admin admission on two connections without losing the original payment application', async () => {
    const a = await prepare(), b = await prepare();
    const file = await prisma.enterpriseVerificationFile.create({ data: { userId: a.userId, objectKey: `eac19-self/${randomUUID()}`, sha256: 'a'.repeat(64), contentType: 'image/png', size: 8, originalFilename: 'fixture.png' } });
    const payload = { enterpriseName: '原自助企业', uscc: a.input.uscc, licenseFileId: file.id, consentVersion: REALNAME_CONSENT_VERSION };
    await selfSubmit(second).service.submitVerification(a.userId, 'ENTERPRISE', payload);
    const original = await prisma.userVerification.findFirstOrThrow({ where: { userId: a.userId, type: 'ENTERPRISE' } });
    const active = barrier = { mode: 'one' as const, held: deferred(), release: deferred(), starts: [] as number[], done: 0, started: deferred() };
    const heldSelf = new Proxy(second, { get(target, key) {
      if (key === '$transaction') return (fn: Function, options: unknown) => second.$transaction(async tx => {
        active.starts.push((await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid);
        const result = await fn(tx); active.held.resolve(); await active.release.promise; return result;
      }, options as any);
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const reentry = selfSubmit(heldSelf).service.submitVerification(a.userId, 'ENTERPRISE', payload);
    await active.held.promise;
    const contender = request('', { ...b.input, uscc: a.input.uscc });
    try { await active.started.promise; expect(active.starts).toHaveLength(2); expect(active.starts[0]).not.toBe(active.starts[1]); await waitLock(active.starts[1]); }
    finally { barrier = null; active.release.resolve(); }
    await expect(reentry).resolves.toMatchObject({ verified: true });
    expect((await contender).body.code).toBe(E.USCC_CONFLICT);
    expect(await prisma.userVerification.count({ where: { userId: a.userId, type: 'ENTERPRISE' } })).toBe(1);
    expect(await prisma.enterpriseSubjectClaim.count({ where: { verificationId: original.id } })).toBe(1);
    expect(await prisma.enterpriseSubjectClaim.findFirstOrThrow({ where: { verificationId: original.id } })).toMatchObject({ userId: a.userId, releasedAt: null });
    expect(await prisma.enterpriseOnboardingApplication.findUniqueOrThrow({ where: { verificationId: original.id } })).toMatchObject({ reviewStatus: 'AWAITING_PAYMENT', creationSource: 'SELF_SERVICE', paymentMode: 'CUSTOMER_TRANSFER', paymentSubmittedAt: null });
    expect(await prisma.enterpriseAdminCreationRequest.count({ where: { ownerUserId: b.userId } })).toBe(0);
    expect(await prisma.onboardingProvisioningOutbox.count({ where: { userId: { in: [a.userId, b.userId] } } })).toBe(0);
  });
  it('self code change is rejected during an overlapping admin transaction without calling the provider or rewriting the old subject', async () => {
    const a = await prepare(), b = await prepare();
    const file = await prisma.enterpriseVerificationFile.create({ data: { userId: a.userId, objectKey: `eac19-change/${randomUUID()}`, sha256: 'a'.repeat(64), contentType: 'image/png', size: 8, originalFilename: 'fixture.png' } });
    const payload = { enterpriseName: '原自助企业', uscc: a.input.uscc, licenseFileId: file.id, consentVersion: REALNAME_CONSENT_VERSION };
    await selfSubmit(second).service.submitVerification(a.userId, 'ENTERPRISE', payload);
    const original = await prisma.userVerification.findFirstOrThrow({ where: { userId: a.userId, type: 'ENTERPRISE' } });
    const claim = await prisma.enterpriseSubjectClaim.findFirstOrThrow({ where: { verificationId: original.id } });
    const application = await prisma.enterpriseOnboardingApplication.findUniqueOrThrow({ where: { verificationId: original.id } });
    const active = barrier = { mode: 'one' as const, held: deferred(), release: deferred(), starts: [] as number[], done: 0, started: deferred() };
    const acceptedAdmin = request('', b.input); await active.held.promise;
    const self = selfSubmit(second);
    try { await expect(self.service.submitVerification(a.userId, 'ENTERPRISE', { ...payload, uscc: b.input.uscc })).rejects.toMatchObject({ response: { code: E.STATE_CONFLICT } }); expect(self.verify).not.toHaveBeenCalled(); }
    finally { barrier = null; active.release.resolve(); }
    expect((await acceptedAdmin).status).toBe(202);
    expect(await prisma.userVerification.findUniqueOrThrow({ where: { id: original.id } })).toEqual(original);
    expect(await prisma.enterpriseSubjectClaim.count({ where: { verificationId: original.id } })).toBe(1);
    expect(await prisma.enterpriseSubjectClaim.findFirstOrThrow({ where: { verificationId: original.id } })).toEqual(claim);
    expect(await prisma.enterpriseOnboardingApplication.findUniqueOrThrow({ where: { verificationId: original.id } })).toEqual(application);
    expect(await prisma.enterpriseAdminCreationRequest.count({ where: { ownerUserId: a.userId } })).toBe(0);
  });
  it('same user/different USCC cannot replace the first in-flight verification', async () => {
    const f = await prepare(), responses = await overlap(f.input, { ...f.input, uscc: `${codePrefix}${String(++seq).padStart(4, '0')}`, idempotencyKey: randomUUID() });
    expect(responses[0].status).toBe(202); expect(responses[1].body.code).toBe(E.APPLICATION_CONFLICT);
    expect(await prisma.userVerification.count({ where: { userId: f.userId, type: 'ENTERPRISE' } })).toBe(1);
  });
  it('different subjects can both finish writes before either transaction commits', async () => {
    const a = await prepare(), b = await prepare(); const active = barrier = { mode: 'two', held: deferred(), release: deferred(), starts: [], done: 0, started: deferred() };
    const results = Promise.all([request('', a.input), request('', b.input)]);
    try { await active.held.promise; expect(active.starts[0]).not.toBe(active.starts[1]); }
    finally { barrier = null; active.release.resolve(); }
    expect((await results).map(r => r.status)).toEqual([202, 202]);
  });
  it.each(['request', 'claim', 'file', 'audit', 'outbox'])('real DB rejection at %s rolls back the entire admission', async target => {
    const f = await prepare();
    const table = ({ request: 'enterprise_admin_creation_requests', claim: 'enterprise_subject_claims', file: 'enterprise_verification_files', audit: 'enterprise_admin_creation_events', outbox: 'onboarding_provisioning_outbox' } as Record<string, string>)[target];
    const when = target === 'audit' ? "IF NEW.action <> 'ACCEPTED' THEN RETURN NEW; END IF;" : '';
    await raw.$executeRawUnsafe(`CREATE FUNCTION eac5_reject_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${when} RAISE EXCEPTION 'eac5 write rejected'; END $$`);
    await raw.$executeRawUnsafe(`CREATE TRIGGER eac5_reject_trigger BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION eac5_reject_write()`);
    let response;
    try { response = await request('', f.input); } finally { await raw.$executeRawUnsafe(`DROP TRIGGER eac5_reject_trigger ON ${table}`); await raw.$executeRawUnsafe('DROP FUNCTION eac5_reject_write()'); }
    expect(response.status).toBe(503); expect(await prisma.userVerification.count({ where: { userId: f.userId, type: 'ENTERPRISE' } })).toBe(0);
    expect(await prisma.enterpriseSubjectClaim.count({ where: { userId: f.userId } })).toBe(0); expect(await prisma.enterpriseOnboardingApplication.count({ where: { userId: f.userId } })).toBe(0);
    expect(await prisma.enterpriseAdminCreationRequest.count({ where: { ownerUserId: f.userId } })).toBe(0); expect(await prisma.onboardingProvisioningOutbox.count({ where: { userId: f.userId } })).toBe(0);
    expect((await prisma.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: f.input.licenseUploadId } })).status).toBe('READY');
    const rejected = await prisma.enterpriseAdminCreationEvent.findFirstOrThrow({ where: { action: 'ADMISSION_REJECTED', operatorId: actor, idempotencyKey: createHash('sha256').update(f.input.idempotencyKey).digest('hex') } });
    expect(rejected.requestId).toBeNull(); expect(rejected.detail).toMatchObject({ ownerUserId: f.userId });
    expect(JSON.stringify(rejected)).not.toContain(f.phone); expect(JSON.stringify(rejected)).not.toContain(f.input.idempotencyKey);
  });
  it.each(['mirror_down', 'create_down', 'owner_down', 'attach_down', 'proof_down'])('%s never becomes successful and remains on the original record', async mode => {
    const f = await prepare(), record = await accepted(f); await fixture({ mode });
    const job = await run(record); expect(job?.status).toBe('PENDING');
    const found = await request(`/${record.requestId}`); expect(found.body.data.publicStatus).toBe('FAILED_RETRYABLE');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: f.userId } })).currentTenantId).toBe(f.personal.id);
  });
  it.each(['wallet_missing', 'owner_missing', 'tenant_unbound', 'tenant_inactive', 'account_suspended', 'account_deleted', 'quarantine'])('actual Billing %s proof refuses ACTIVE and preserves its claim', async mode => {
    const f = await prepare(), record = await accepted(f); await fixture({ mode });
    expect((await run(record))?.status).toBe('EXHAUSTED'); expect((await request(`/${record.requestId}`)).body.data.publicStatus).toBe('FAILED_MANUAL');
    expect((await prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: record.verificationId } })).completionVerifiedAt).toBeNull();
    expect(await prisma.enterpriseSubjectClaim.count({ where: { userId: f.userId, releasedAt: null } })).toBe(1);
  });
  it.each(['create_tombstoned', 'create_owner_changed'])('actual Billing %s RPC conflict is terminal rather than burning retries', async mode => {
    const f = await prepare(), record = await accepted(f); await fixture({ mode });
    const job = await run(record); expect(job?.status).toBe('EXHAUSTED'); expect(job?.attempts).toBe(1);
    expect((await request(`/${record.requestId}`)).body.data).toMatchObject({ publicStatus: 'FAILED_MANUAL', errorCode: E.RESOURCE_INCOMPLETE, canRetry: false });
    expect(await prisma.enterpriseSubjectClaim.count({ where: { userId: f.userId, releasedAt: null } })).toBe(1);
  });
  it.each(['phone', 'inactive'])('locks recheck %s after external preflight and reject stale Owner selection', async kind => {
    const f = await prepare(); expect((await request('/owner-lookup', { phone: f.phone })).body.data.eligible).toBe(true);
    await fixture({ hold: 'check' }); const pending = request('', f.input); await entered();
    await second.user.update({ where: { id: f.userId }, data: kind === 'phone' ? phones.writeData(`139${String(++seq + 500000).padStart(8, '0')}`) : { isActive: false } });
    await resume(); const response = await pending; expect(response.body.code).toBe(kind === 'phone' ? E.PHONE_CHANGED : E.USER_INACTIVE);
    expect(await prisma.enterpriseAdminCreationRequest.count({ where: { ownerUserId: f.userId } })).toBe(0);
  });
  it.each(['phone', 'inactive'])('ACTIVE locks recheck %s after a real Billing proof response was prepared', async kind => {
    const f = await prepare(), record = await accepted(f); await fixture({ hold: 'proof' }); const running = run(record); await entered();
    await second.user.update({ where: { id: f.userId }, data: kind === 'phone' ? phones.writeData(`139${String(++seq + 500000).padStart(8, '0')}`) : { isActive: false } });
    await resume(); expect((await running)?.status).toBe('EXHAUSTED');
    expect((await prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: record.verificationId } })).status).toBe('FAILED_FINAL');
    expect(await prisma.userIdentityState.findUnique({ where: { userId: f.userId } })).toBeNull();
  });
  it('a real Owner transfer after lookup prevents admission using the stale ordinary-member selection', async () => {
    const source = await prepare(), record = await accepted(source); await run(record);
    const target = await prepare(), p = await prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: record.verificationId } });
    const member = await prisma.tenantMember.create({ data: { tenantId: p.tenantId!, userId: target.userId, role: 'member' } });
    expect((await request('/owner-lookup', { phone: target.phone })).body.data.eligible).toBe(true);
    await fixture({ hold: 'check' }); const pending = request('', target.input); await entered();
    const subjects = new EnterpriseSubjectClaimService(second, config, new EnterpriseSubjectKeyService(config), bill, new EnterpriseOwnerEligibilityService(second, phones));
    const result = await new TenantRepository(second, phones, subjects).transferEnterpriseOwner({ tenantId: p.tenantId!, previousOwnerUserId: source.userId, targetMemberId: member.id,
      buildOutbox: () => ({ tenantId: p.tenantId!, userId: target.userId, eventType: 'workspace.owner.transferred', idempotencyKey: `eac5-transfer-${randomUUID()}`, payload: {}, maxAttempts: 24 }) });
    expect(result.ok).toBe(true); await resume(); expect((await pending).body.code).toBe(E.OWNER_CONFLICT);
    const replay = await request('', source.input); expect(replay.body.data.requestId).toBe(record.requestId); expect(replay.body.data.ownerUserId).toBe(source.userId);
    expect((await prisma.userVerification.findUniqueOrThrow({ where: { id: record.verificationId } })).userId).toBe(target.userId);
    expect(await prisma.enterpriseAdminCreationRequest.count({ where: { ownerUserId: target.userId } })).toBe(0);
  });
  it('ACTIVE refuses a newly inconsistent enterprise identity instead of overwriting another subject', async () => {
    const f = await prepare(), record = await accepted(f); await fixture({ hold: 'proof' }); const running = run(record); await entered();
    await second.userIdentityState.create({ data: { userId: f.userId, currentType: 'ENTERPRISE', currentVerificationId: 'eac5-other-subject' } });
    await resume(); expect((await running)?.status).toBe('EXHAUSTED');
    expect((await prisma.userIdentityState.findUniqueOrThrow({ where: { userId: f.userId } })).currentVerificationId).toBe('eac5-other-subject');
    expect((await prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: record.verificationId } })).completionVerifiedAt).toBeNull();
  });
  it.each(['VOIDING', 'VOIDED', 'released'])('a late worker cannot reactivate %s during the external proof gap', async state => {
    const f = await prepare(), record = await accepted(f); await fixture({ hold: 'proof' }); const running = run(record); await entered();
    await second.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${f.userId} FOR UPDATE`;
      if (state === 'released') await tx.userVerification.update({ where: { id: record.verificationId }, data: { releasedAt: new Date(), releaseSlot: record.verificationId } });
      else await tx.enterpriseAccountProvisioning.update({ where: { verificationId: record.verificationId }, data: { status: state } });
    });
    await resume(); expect((await running)?.status).toBe('EXHAUSTED');
    expect((await prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: record.verificationId } })).status).toBe(state === 'released' ? 'FAILED_FINAL' : state);
    expect(await prisma.userIdentityState.findUnique({ where: { userId: f.userId } })).toBeNull();
  });
  it('database rejection of ACTIVE critical audit rolls back identity, receipt and User account binding, then reuses all downstream resources', async () => {
    const f = await prepare(), record = await accepted(f);
    await raw.$executeRawUnsafe(`CREATE FUNCTION eac5_reject_active() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='PROVISION_STATE_CHANGED' AND NEW.detail->>'provisioningStatus'='ACTIVE' THEN RAISE EXCEPTION 'active audit rejected'; END IF; RETURN NEW; END $$`);
    await raw.$executeRawUnsafe('CREATE TRIGGER eac5_reject_active_trigger BEFORE INSERT ON enterprise_admin_creation_events FOR EACH ROW EXECUTE FUNCTION eac5_reject_active()');
    let failed;
    try { failed = await run(record); } finally { await raw.$executeRawUnsafe('DROP TRIGGER eac5_reject_active_trigger ON enterprise_admin_creation_events'); await raw.$executeRawUnsafe('DROP FUNCTION eac5_reject_active()'); }
    expect(failed?.status).toBe('PENDING');
    const p = await prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: record.verificationId } });
    expect(p.status).toBe('FAILED_RETRYABLE'); expect(p.completionVerifiedAt).toBeNull(); expect(p.completionProof).toBeNull();
    expect(p.lastError).toBe(E.AUDIT_UNAVAILABLE);
    expect(await prisma.userIdentityState.findUnique({ where: { userId: f.userId } })).toBeNull();
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: p.tenantId! } })).billingAccountId).toBeNull();
    const before = await stats(record.verificationId); expect(before.accounts).toHaveLength(1);
    await prisma.onboardingProvisioningOutbox.update({ where: { id: failed!.id }, data: { nextRunAt: new Date(0) } });
    expect((await run(record))?.status).toBe('SUCCEEDED'); expect((await stats(record.verificationId)).accounts[0].id).toBe(before.accounts[0].id);
    expect((await prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: record.verificationId } })).tenantId).toBe(p.tenantId);
  });
  it('live status fails closed on resource drift/dependency failure without rewriting historical ACTIVE or re-running POST', async () => {
    // A CLEAN V2 wallet is deliberately protected from deletion. Model an
    // imported partial resource through the real historical replay service.
    await fixture({ mode: 'legacy_account' });
    const f = await prepare(), record = await accepted(f); await run(record);
    await fixture({ mode: 'proof_down' }); expect((await request(`/${record.requestId}`)).status).toBe(503);
    expect((await request('', f.input)).body.data.publicStatus).toBe('SUCCEEDED');
    await fixture({ mode: 'wallet_missing' }); expect((await request(`/${record.requestId}`)).body.data).toMatchObject({ publicStatus: 'FAILED_MANUAL', errorCode: E.RESOURCE_INCOMPLETE });
    expect((await prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: record.verificationId } })).status).toBe('ACTIVE');
  });
  it.each(['precommit', 'postcommit'])('owned HTTP process interruption at %s has the correct durable recovery result', async mode => {
    const f = await prepare(), values: Record<string, unknown> = {};
    for (const key of ['DATABASE_URL', 'EMAIL_PHONE_ENCRYPTION_KEY', 'PHONE_LOOKUP_HMAC_KEY', 'ENTERPRISE_USCC_HMAC_KEY', 'ENTERPRISE_SUBJECT_CLAIMS_ENABLED', 'ENTERPRISE_SUBJECT_CLAIMS_READY', 'ENTERPRISE_ADMIN_CREATION_ENABLED', 'ENTERPRISE_PROVISIONING_WORKER_ENABLED', 'REALNAME_FAKE_PASS', 'PLATFORM_REGION', 'AUTH_PROVIDER', 'ENTERPRISE_VERIFY_STORAGE_PROVIDER', 'ENTERPRISE_VERIFY_STORAGE_LOCAL_ROOT', 'ADMIN_TO_USER_TOKEN', 'ADMIN_TO_USER_CONTEXT_SECRET', 'BILLING_SERVICE_URL', 'USER_TO_BILLING_TOKEN']) values[key] = config.get(key);
    const child: ChildProcess = fork(path.join(__dirname, 'fixtures/enterprise-admin-http.fixture.cjs'), [mode], { env: { ...process.env, EAC_OWNED_FIXTURE_CONFIG: JSON.stringify(values) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const messages: any[] = []; child.on('message', value => messages.push(value));
    let childOutput = ''; child.stdout!.on('data', data => { childOutput += data; }); child.stderr!.on('data', data => { childOutput += data; });
    const stage = async (name: string) => {
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) { const error = messages.find(m => m.stage === 'error'); if (error) throw new Error(error.message);
        const m = messages.find(m => m.stage === name); if (m) return m; if (child.exitCode !== null) throw new Error(childOutput); await new Promise(r => setTimeout(r, 15)); }
      throw new Error(`owned child did not reach ${name}: ${childOutput}`);
    };
    let response: Promise<unknown> | undefined;
    try {
      const ready = await stage('ready'); expect(ready.pid).toBe(child.pid);
      response = fetch(`${ready.url}${route}`, { method: 'POST', headers: headers(), body: JSON.stringify(f.input) }).then(r => r.json()).catch(() => null);
      await stage(mode);
      console.info('EAC05 owned process interruption', { pid: child.pid, stage: mode });
    } finally { const ended = new Promise<void>(resolve => child.once('exit', () => resolve())); child.kill(); await ended; await response; }
    const count = await prisma.enterpriseAdminCreationRequest.count({ where: { ownerUserId: f.userId } }); expect(count).toBe(mode === 'precommit' ? 0 : 1);
    expect(await prisma.onboardingProvisioningOutbox.count({ where: { userId: f.userId } })).toBe(count);
    expect(await prisma.enterpriseSubjectClaim.count({ where: { userId: f.userId } })).toBe(count);
    expect((await prisma.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: f.input.licenseUploadId } })).status).toBe(mode === 'precommit' ? 'READY' : 'CONSUMED');
    const recovered = await accepted(f); expect(recovered.publicStatus).toBe('SUBMITTED'); expect(await prisma.enterpriseAdminCreationRequest.count({ where: { ownerUserId: f.userId } })).toBe(1);
  });
  it('older worker failing after a newer worker succeeds cannot overwrite ACTIVE or SUCCEEDED', async () => {
    const f = await prepare(), record = await accepted(f); await fixture({ hold: 'proof' }); const older = run(record); await entered();
    const job = await prisma.onboardingProvisioningOutbox.findUniqueOrThrow({ where: { idempotencyKey: `ent-prov:${record.verificationId}` } });
    await second.onboardingProvisioningOutbox.update({ where: { id: job.id }, data: { lockedAt: new Date(0) } });
    const anotherPolicy = new EnterpriseAdminRecoveryPolicyService(second, bill, phones, new EnterpriseSubjectKeyService(config), config);
    const anotherCompletion = new EnterpriseAdminCompletionService(second, bill, phones, new EnterpriseSubjectKeyService(config), anotherPolicy);
    let newerProvision!: EnterpriseProvisioningService;
    const newerOutbox = new EnterpriseProvisioningOutboxService(second, { get: () => newerProvision } as never, config, audit, anotherPolicy);
    newerProvision = new EnterpriseProvisioningService(second, mirror, bill, newerOutbox, new EnterpriseSubjectClaimService(second, config, new EnterpriseSubjectKeyService(config), bill, new EnterpriseOwnerEligibilityService(second, phones)), anotherCompletion, audit, anotherPolicy);
    expect((await newerOutbox.processOne(job.id))?.status).toBe('SUCCEEDED'); await resume();
    expect((await older)?.status).toBe('SUCCEEDED'); expect((await prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: record.verificationId } })).status).toBe('ACTIVE');
    expect((await request(`/${record.requestId}`)).body.data.publicStatus).toBe('SUCCEEDED'); expect((await stats(record.verificationId)).accounts).toHaveLength(1);
  });
  it('query/resolve survive creation closure, paginate/filter accurately and deny untrusted callers', async () => {
    const f = await prepare(), record = await accepted(f); await run(record); config.set('ENTERPRISE_ADMIN_CREATION_ENABLED', 'false');
    expect((await request('/resolve', { idempotencyKey: f.input.idempotencyKey })).body.data.record.requestId).toBe(record.requestId);
    expect((await request(`?ownerUserId=${f.userId}&status=SUCCEEDED&pageSize=1`)).body.data).toMatchObject({ total: 1, items: [{ requestId: record.requestId }] });
    expect((await request(`?uscc=${f.input.uscc}`)).body.data.total).toBe(1);
    expect((await request(`/${record.requestId}`, undefined, headers(actor, []))).status).toBe(403);
    expect((await request('', f.input, { ...headers(), 'x-admin-context-signature': '0'.repeat(64) })).status).toBe(401);
    expect((await request('', { ...f.input, operatorId: 'forged' })).status).toBe(400);
  });
});
