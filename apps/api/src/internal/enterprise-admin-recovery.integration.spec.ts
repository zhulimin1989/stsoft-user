import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHmac, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { fork, ChildProcess } from 'child_process';
import { EnterpriseAdminError as E, ENTERPRISE_ADMIN_PERMISSION } from '@ruidong/shared';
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
import { EnterpriseProvisioningService } from '../verification/enterprise-provisioning.service';
import { EnterpriseProvisioningOutboxService } from '../verification/enterprise-provisioning-outbox.service';
import { EnterpriseAdminCreationInternalController } from './enterprise-admin-creation-internal.controller';
import { EnterpriseAdminCreationInternalService } from './enterprise-admin-creation-internal.service';
import { EnterpriseAdminAdmissionService } from './enterprise-admin-admission.service';
import { EnterpriseAdminRecoveryService } from './enterprise-admin-recovery.service';
import { EnterpriseAdminAccessGuard } from './enterprise-admin-access.guard';
import { InternalTokenGuard } from './internal-token.guard';
import { ForwardedAdminPermissionGuard } from './forwarded-admin-permission.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { TenantRepository } from '../tenant/tenant.repository';
import { VerificationService } from '../verification/verification.service';
import { EnterpriseVerificationFileService } from '../enterprise-verify/enterprise-verification-file.service';

const dbUrl = process.env.USER_DB_TEST_URL, billingUrl = process.env.EAC_BILLING_HTTP_URL;
if (process.env.CI && (!dbUrl || !billingUrl)) throw new Error('Owned DB and Billing HTTP required');
const db = dbUrl && billingUrl ? describe : describe.skip;
jest.setTimeout(25000);
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
db('EAC11/12 real HTTP, PostgreSQL, object storage and owned process recovery', () => {
  const prefix = `eac6-${randomUUID().slice(0, 8)}`, actor = `${prefix}-operator`, otherActor = `${prefix}-reviewer`;
  const route = '/api/internal/user/admin/enterprise-admin-creations', codePrefix = `91310000${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  let app: NestFastifyApplication, base: string, prisma: PrismaService, second: PrismaService, raw: PrismaClient, config: ConfigService, root: string;
  let phones: PhoneLookupService, outbox: EnterpriseProvisioningOutboxService, subjects: EnterpriseSubjectClaimService, provisioner: EnterpriseProvisioningService, bill: BillingEnterpriseAccountClient, mirrors: BillingProvisioningClient;
  const users: string[] = [], sessions: string[] = [], children = new Set<ChildProcess>(); let seq = 0;
  let barrier: { mode: 'one' | 'two'; kind: 'action' | 'claim'; ids: number[]; ready: ReturnType<typeof deferred>; started: ReturnType<typeof deferred>; release: ReturnType<typeof deferred>; done: number } | null = null;
  beforeAll(async () => {
    if (!/test/.test(new URL(dbUrl!).pathname) || new URL(billingUrl!).hostname !== '127.0.0.1') throw new Error('owned fixtures only');
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'eac-batch06-'));
    config = new ConfigService({ DATABASE_URL: `${dbUrl}?connection_limit=5`, EMAIL_PHONE_ENCRYPTION_KEY: '11'.repeat(32), PHONE_LOOKUP_HMAC_KEY: '22'.repeat(32),
      ENTERPRISE_USCC_HMAC_KEY: '33'.repeat(32), ENTERPRISE_SUBJECT_CLAIMS_ENABLED: 'true', ENTERPRISE_SUBJECT_CLAIMS_READY: 'true',
      ENTERPRISE_ADMIN_CREATION_ENABLED: 'true', ENTERPRISE_PROVISIONING_WORKER_ENABLED: 'false', REALNAME_FAKE_PASS: 'false',
      PLATFORM_REGION: 'domestic', AUTH_PROVIDER: 'authing', ENTERPRISE_VERIFY_STORAGE_PROVIDER: 'local', ENTERPRISE_VERIFY_STORAGE_LOCAL_ROOT: root,
      ADMIN_TO_USER_TOKEN: 'eac5-admin-token', ADMIN_TO_USER_CONTEXT_SECRET: 'eac5-context', BILLING_SERVICE_URL: `${billingUrl}/api/internal/billing/admin`, USER_TO_BILLING_TOKEN: 'eac5-billing-token' });
    const crypto = new CryptoService(config); prisma = new PrismaService(config, crypto); second = new PrismaService(config, crypto); raw = new PrismaClient({ datasources: { db: { url: dbUrl } } });
    await Promise.all([prisma.$connect(), second.$connect(), raw.$connect()]);
    const instrumented = new Proxy(prisma, { get(target, key) {
      if (key === '$transaction') return (fn: unknown, options: unknown) => {
        if (typeof fn !== 'function' || !barrier) return (prisma.$transaction as Function)(fn, options);
        const active = barrier;
        return prisma.$transaction(async tx => {
          let writer = false;
          const wrapped = new Proxy(tx, { get(client, property) {
            if (property === '$queryRaw') return async (...args: any[]) => {
              const sql = args[0]?.sql ?? (Array.isArray(args[0]) ? args[0].join('') : '');
              if (!writer && sql.includes('FROM users') && sql.includes('FOR UPDATE')) {
                writer = true; active.ids.push((await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid);
                if (active.ids.length === 2) active.started.resolve();
              }
              return (tx.$queryRaw as Function)(...args);
            };
            const value = Reflect.get(client, property, client); return typeof value === 'function' ? value.bind(client) : value;
          } });
          const result = await fn(wrapped);
          const matching = active.kind === 'action' ? typeof result === 'string' : result?.status === 'PROCESSING';
          if (writer && matching) { active.done++; if (active.mode === 'one' || active.done === 2) active.ready.resolve(); await active.release.promise; }
          return result;
        }, { ...(options as object), timeout: 15000 });
      };
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const module = await Test.createTestingModule({ controllers: [EnterpriseAdminCreationInternalController], providers: [
      { provide: ConfigService, useValue: config }, { provide: PrismaService, useValue: instrumented }, { provide: CryptoService, useValue: crypto },
      { provide: ENTERPRISE_VERIFY_PROVIDER, useValue: { ready: true, verifyEnterprise: jest.fn().mockResolvedValue({ outcome: 'consistent' }) } },
      PhoneLookupService, EnterpriseSubjectKeyService, EnterpriseSubjectClaimService, EnterpriseOwnerEligibilityService,
      BillingInternalClient, BillingEnterpriseAccountClient, BillingProvisioningClient, RuntimeConfigService, ObjectStoreFactory,
      EnterpriseAdminUploadService, EnterpriseAdminAuditService, EnterpriseAdminCompletionService, EnterpriseAdminRecoveryPolicyService,
      EnterpriseAdminAdmissionService, EnterpriseAdminRecoveryService, EnterpriseAdminCreationInternalService,
      EnterpriseProvisioningOutboxService, EnterpriseProvisioningService, InternalTokenGuard, ForwardedAdminPermissionGuard, EnterpriseAdminAccessGuard,
      { provide: 'ENTERPRISE_PROVISIONING_SERVICE', useExisting: EnterpriseProvisioningService },
    ] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter({ forceCloseConnections: true }), { logger: false });
    app.setGlobalPrefix('api'); app.useGlobalFilters(new HttpExceptionFilter(module.get(EnterpriseAdminAuditService))); registerEnterpriseMultipart(app.getHttpAdapter().getInstance(), config);
    await app.listen(0, '127.0.0.1'); base = await app.getUrl(); phones = module.get(PhoneLookupService); outbox = module.get(EnterpriseProvisioningOutboxService); subjects = module.get(EnterpriseSubjectClaimService);
    provisioner = module.get(EnterpriseProvisioningService); bill = module.get(BillingEnterpriseAccountClient); mirrors = module.get(BillingProvisioningClient);
    console.info('EAC06 owned fixtures', { user: base, billing: billingUrl, database: new URL(dbUrl!).pathname, root });
  });
  beforeEach(async () => { await fixture({ mode: null, hold: null }); config.set('ENTERPRISE_ADMIN_CREATION_ENABLED', 'true'); });
  afterEach(async () => { if (barrier) { barrier.release.resolve(); barrier = null; } await resume(); for (const c of [...children]) await stop(c); });
  afterAll(async () => {
    if (!raw) return;
    await raw.enterpriseAdminCreationEvent.deleteMany({ where: { OR: [{ operatorId: { in: [actor, otherActor] } }, { request: { ownerUserId: { in: users } } }] } });
    for (const id of sessions) await raw.enterpriseAdminCreationEvent.deleteMany({ where: { detail: { path: ['sessionId'], equals: id } } });
    await raw.enterpriseAdminCreationRequest.deleteMany({ where: { ownerUserId: { in: users } } }); await raw.enterpriseSubjectClaim.deleteMany({ where: { userId: { in: users } } });
    await raw.enterpriseAdminLicenseUpload.deleteMany({ where: { sessionId: { in: sessions } } }); await raw.enterpriseAdminUploadSession.deleteMany({ where: { id: { in: sessions } } });
    await raw.enterpriseVerificationFile.deleteMany({ where: { userId: { in: users } } }); await raw.enterpriseOnboardingApplication.deleteMany({ where: { userId: { in: users } } });
    await raw.enterpriseAccountProvisioning.deleteMany({ where: { userId: { in: users } } }); await raw.onboardingProvisioningOutbox.deleteMany({ where: { userId: { in: users } } });
    await raw.workspaceMirrorOutbox.deleteMany({ where: { userId: { in: users } } }); await raw.tenant.deleteMany({ where: { ownerUserId: { in: users } } });
    await raw.userVerificationEvent.deleteMany({ where: { userId: { in: users } } }); await raw.user.deleteMany({ where: { id: { in: users } } });
    await app.close(); await Promise.all([raw.$disconnect(), second.$disconnect()]);
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('eac-batch06-')) throw new Error('unexpected cleanup root');
    await fs.rm(root, { recursive: true });
  });
  function headers(operator = actor, permissions = [ENTERPRISE_ADMIN_PERMISSION], operationId = randomUUID()) {
    const context = Buffer.from(JSON.stringify({ version: 1, adminId: operator, permissions, requestId: operationId, issuedAt: new Date().toISOString() })).toString('base64url');
    return { connection: 'close', 'content-type': 'application/json', 'x-internal-caller': 'admin-api', 'x-internal-token': 'eac5-admin-token', 'x-billing-api-version': '2026-05-16',
      'x-admin-context': context, 'x-admin-context-signature': createHmac('sha256', 'eac5-context').update(context).digest('hex') };
  }
  async function http(suffix: string, body?: unknown, auth = headers(), host = base) {
    const response = await fetch(`${host}${route}${suffix}`, { method: body === undefined ? 'GET' : 'POST', headers: auth, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as any };
  }
  async function fixture(input: { mode?: string | null; hold?: string | null }) { const r = await fetch(`${billingUrl}/_fixture/config`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fixture-token': 'eac5-fixture-control' }, body: JSON.stringify(input) }); expect(r.ok).toBe(true); }
  async function resume() { await fetch(`${billingUrl}/_fixture/resume`, { method: 'POST', headers: { 'x-fixture-token': 'eac5-fixture-control' } }); }
  async function entered(stage?: string) {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) { const r = await fetch(`${billingUrl}/_fixture/barrier`, { headers: { 'x-fixture-token': 'eac5-fixture-control' } }); const event = (await r.json() as any).entered;
      if (event && (!stage || event.stage === stage)) return event; await new Promise(r => setTimeout(r, 15)); }
    throw new Error('Billing overlap barrier not reached');
  }
  async function create() {
    const phone = `138${String(++seq + 610000).padStart(8, '0')}`, userId = `${prefix}-${randomUUID()}`; users.push(userId);
    await prisma.user.create({ data: { id: userId, password: 'unused', nickname: '已注册未个人实名', ...phones.writeData(phone) } });
    const personal = await prisma.tenant.create({ data: { ownerUserId: userId, name: '原个人主区', type: 'personal', slug: `personal-${userId}` } });
    await prisma.tenantMember.create({ data: { tenantId: personal.id, userId, role: 'owner' } }); await prisma.user.update({ where: { id: userId }, data: { currentTenantId: personal.id } });
    const session = (await http('/upload-sessions', {})).body.data; sessions.push(session.id);
    const multipart = Buffer.concat([Buffer.from('--file\r\nContent-Disposition: form-data; name="file"; filename="license.png"\r\nContent-Type: image/png\r\n\r\n'), png, Buffer.from('\r\n--file--\r\n')]);
    const uploadResponse = await fetch(`${base}${route}/upload-sessions/${session.id}/license`, { method: 'POST', headers: { ...headers(), 'content-type': 'multipart/form-data; boundary=file' }, body: new Uint8Array(multipart) });
    expect(uploadResponse.status).toBe(201); const upload = (await uploadResponse.json() as any).data;
    const input = { enterpriseName: '原记录恢复测试企业', uscc: `${codePrefix}${String(seq).padStart(4, '0')}`, ownerUserId: userId, ownerPhone: phone,
      uploadSessionId: session.id, licenseUploadId: upload.id, idempotencyKey: randomUUID() };
    const accepted = await http('', input); expect(accepted.status).toBe(202);
    const record = accepted.body.data, job = await prisma.onboardingProvisioningOutbox.findUniqueOrThrow({ where: { idempotencyKey: `ent-prov:${record.verificationId}` } });
    return { userId, phone, personal, input, record, job };
  }
  type Fixture = Awaited<ReturnType<typeof create>>;
  async function failed(mode = 'mirror_down') { const f = await create(); await fixture({ mode }); expect((await outbox.processOne(f.job.id))?.status).toBe('PENDING'); await fixture({ mode: null }); return f; }
  async function job(f: Fixture) { return prisma.onboardingProvisioningOutbox.findUniqueOrThrow({ where: { id: f.job.id } }); }
  async function prov(f: Fixture) { return prisma.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: f.record.verificationId } }); }
  async function billingStats(f: Fixture) { const r = await fetch(`${billingUrl}/_fixture/stats`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fixture-token': 'eac5-fixture-control' }, body: JSON.stringify({ verificationId: f.record.verificationId }) }); return r.json() as Promise<any>; }
  async function makeDue(f: Fixture) { await prisma.onboardingProvisioningOutbox.update({ where: { id: f.job.id }, data: { nextRunAt: new Date(0) } }); }
  function arm(mode: 'one' | 'two' = 'one', kind: 'action' | 'claim' = 'action') { return barrier = { mode, kind, ids: [], ready: deferred(), started: deferred(), release: deferred(), done: 0 }; }
  async function waitLock(pid: number) {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) { const [s] = await raw.$queryRaw<Array<{ wait_event_type: string | null; wait_event: string | null }>>`SELECT wait_event_type,wait_event FROM pg_stat_activity WHERE pid=${pid}`;
      if (s?.wait_event_type === 'Lock') { console.info('EAC06 actual overlapping connection', { pid, ...s }); return; } await new Promise(r => setTimeout(r, 15)); }
    throw new Error('independent connection did not wait on the real lock');
  }
  it('review retry preserves IDs, source, payload, budget and files; same signed operation is replayable after completion and dependency loss', async () => {
    const f = await failed(), before = await job(f); expect(before.attempts).toBe(1);
    expect((await http(`/${f.record.requestId}`)).body.data).toMatchObject({ canRetry: true, recovery: { kind: 'RETRY' } });
    config.set('ENTERPRISE_ADMIN_CREATION_ENABLED', 'false'); const auth = headers(otherActor);
    const queued = await http(`/${f.record.requestId}/retry`, {}, auth); expect(queued.status).toBe(202); expect(queued.body.data.requestId).toBe(f.record.requestId);
    expect(await job(f)).toMatchObject({ id: before.id, payload: before.payload, attempts: 1, source: before.source, status: 'PENDING', claimedBy: null });
    const event = await prisma.enterpriseAdminCreationEvent.findFirstOrThrow({ where: { requestId: f.record.requestId, action: 'RETRY_QUEUED' } }); expect(event.operatorId).toBe(otherActor);
    expect(JSON.stringify(event)).not.toContain(f.phone); expect((await outbox.processOne(f.job.id))?.status).toBe('SUCCEEDED');
    const settled = await job(f); expect(settled.attempts).toBe(2); await fixture({ mode: 'proof_down' });
    expect((await http(`/${f.record.requestId}/retry`, {}, auth)).status).toBe(202); expect(await job(f)).toEqual(settled);
    expect(await prisma.enterpriseAdminCreationEvent.count({ where: { requestId: f.record.requestId, action: 'RETRY_QUEUED' } })).toBe(1);
    expect(await prisma.enterpriseAdminCreationRequest.count({ where: { ownerUserId: f.userId } })).toBe(1);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: f.userId } })).currentTenantId).toBe(f.personal.id);
  });
  it('two reviewers contend on distinct DB connections and queue at most once', async () => {
    const f = await failed(), active = arm(), first = http(`/${f.record.requestId}/retry`, {}, headers(actor)); await active.ready.promise;
    const secondRequest = http(`/${f.record.requestId}/retry`, {}, headers(otherActor));
    try { await active.started.promise; expect(active.ids[0]).not.toBe(active.ids[1]); await waitLock(active.ids[1]); } finally { barrier = null; active.release.resolve(); }
    const results = await Promise.all([first, secondRequest]); expect(results.map(r => r.status)).toEqual([202, 409]);
    expect((await job(f)).attempts).toBe(1); expect(await prisma.enterpriseAdminCreationEvent.count({ where: { requestId: f.record.requestId, action: 'RETRY_QUEUED' } })).toBe(1);
  });
  it('different subjects may both finish retry writes before either commits', async () => {
    const a = await failed(), b = await failed(), active = arm('two'); const running = Promise.all([http(`/${a.record.requestId}/retry`, {}), http(`/${b.record.requestId}/retry`, {})]);
    try { await active.ready.promise; expect(active.ids[0]).not.toBe(active.ids[1]); } finally { barrier = null; active.release.resolve(); }
    expect((await running).map(r => r.status)).toEqual([202, 202]); expect((await job(a)).attempts).toBe(1); expect((await job(b)).attempts).toBe(1);
  });
  it.each(['retry_first', 'worker_first'])('retry and Worker claim have a deterministic locked order: %s', async order => {
    const f = await failed(); if (order === 'worker_first') await makeDue(f);
    const active = arm('one', order === 'worker_first' ? 'claim' : 'action');
    const first = order === 'worker_first' ? outbox.processOne(f.job.id) : http(`/${f.record.requestId}/retry`, {}); await active.ready.promise;
    const later = order === 'worker_first' ? http(`/${f.record.requestId}/retry`, {}) : outbox.processOne(f.job.id);
    try { await active.started.promise; expect(active.ids[0]).not.toBe(active.ids[1]); await waitLock(active.ids[1]); } finally { barrier = null; active.release.resolve(); }
    const results = await Promise.all([first, later]);
    expect((await job(f)).status).toBe('SUCCEEDED'); expect((await job(f)).attempts).toBe(2);
    expect((results[order === 'worker_first' ? 1 : 0] as any).status).toBe(order === 'worker_first' ? 409 : 202);
  });
  it.each(['audit', 'job', 'state'])('real DB rejection at retry %s rolls back queue, state, IDs and counters', async target => {
    const f = await failed(), before = await job(f), stateBefore = await prov(f), auth = headers(otherActor);
    const table = ({ audit: 'enterprise_admin_creation_events', job: 'onboarding_provisioning_outbox', state: 'enterprise_account_provisionings' } as const)[target as 'audit' | 'job' | 'state'];
    const predicate = target === 'audit' ? "NEW.action='RETRY_QUEUED'" : `NEW.user_id='${f.userId}'`;
    await raw.$executeRawUnsafe(`CREATE FUNCTION eac6_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF ${predicate} THEN RAISE EXCEPTION 'eac6 retry write refused'; END IF; RETURN NEW; END $$`);
    await raw.$executeRawUnsafe(`CREATE TRIGGER eac6_reject_trigger BEFORE ${target === 'audit' ? 'INSERT' : 'UPDATE'} ON ${table} FOR EACH ROW EXECUTE FUNCTION eac6_reject()`);
    let response;
    try { response = await http(`/${f.record.requestId}/retry`, {}, auth); } finally { await raw.$executeRawUnsafe(`DROP TRIGGER eac6_reject_trigger ON ${table}`); await raw.$executeRawUnsafe('DROP FUNCTION eac6_reject()'); }
    expect(response.status).toBe(503); expect(await job(f)).toEqual(before); expect(await prov(f)).toEqual(stateBefore);
    expect(await prisma.enterpriseAdminCreationEvent.count({ where: { requestId: f.record.requestId, action: 'RETRY_QUEUED' } })).toBe(0);
    const rejected = await prisma.enterpriseAdminCreationEvent.findFirstOrThrow({ where: { requestId: f.record.requestId, action: 'RETRY_REJECTED' } }); expect(rejected.operatorId).toBe(otherActor);
    expect((await http(`/${f.record.requestId}/retry`, {}, auth)).status).toBe(202);
  });
  it.each(['phone', 'inactive', 'deleted', 'claim', 'application', 'payload', 'exhausted', 'void'])('stale or invalid %s cannot be retried', async kind => {
    const f = await failed();
    if (kind === 'phone') await second.user.update({ where: { id: f.userId }, data: phones.writeData(`139${String(++seq + 610000).padStart(8, '0')}`) });
    if (kind === 'inactive') await second.user.update({ where: { id: f.userId }, data: { isActive: false } });
    if (kind === 'deleted') await second.user.update({ where: { id: f.userId }, data: { deletedAt: new Date() } });
    if (kind === 'claim') await second.enterpriseSubjectClaim.deleteMany({ where: { verificationId: f.record.verificationId } });
    if (kind === 'application') await second.enterpriseOnboardingApplication.update({ where: { id: f.record.applicationId }, data: { reviewStatus: 'REJECTED' } });
    if (kind === 'payload') await second.onboardingProvisioningOutbox.update({ where: { id: f.job.id }, data: { payload: { ...f.job.payload as object, userId: 'someone-else' } } });
    if (kind === 'exhausted') await second.onboardingProvisioningOutbox.update({ where: { id: f.job.id }, data: { attempts: 12, status: 'EXHAUSTED' } });
    if (kind === 'void') await second.enterpriseAccountProvisioning.update({ where: { verificationId: f.record.verificationId }, data: { status: 'VOIDED' } });
    const before = await job(f); expect((await http(`/${f.record.requestId}/retry`, {})).status).toBe(409); expect(await job(f)).toEqual(before);
    expect((await http(`/${f.record.requestId}`)).body.data.canRetry).toBe(false);
  });
  it.each(['phone', 'inactive', 'application', 'claim'])('locks reject %s changing after the real external retry preflight began', async kind => {
    const f = await failed(); await fixture({ hold: 'check' }); const waiting = http(`/${f.record.requestId}/retry`, {}); await entered('check');
    if (kind === 'phone') await second.user.update({ where: { id: f.userId }, data: phones.writeData(`139${String(++seq + 610000).padStart(8, '0')}`) });
    if (kind === 'inactive') await second.user.update({ where: { id: f.userId }, data: { isActive: false } });
    if (kind === 'application') await second.enterpriseOnboardingApplication.update({ where: { id: f.record.applicationId }, data: { reviewStatus: 'REJECTED' } });
    if (kind === 'claim') await second.enterpriseSubjectClaim.deleteMany({ where: { verificationId: f.record.verificationId } });
    await resume(); expect((await waiting).status).toBe(409); expect((await job(f)).attempts).toBe(1);
  });
  it.each(['check_down', 'reconcile_down', 'reconcile_bad', 'subject_truncated', 'proof_bad', 'proof_contradiction', 'proof_404'])('dependency %s is unknown, not a recovery authorization', async mode => {
    const f = await failed('attach_down'), before = await job(f); await fixture({ mode });
    expect((await http(`/${f.record.requestId}/recovery`)).body.data.decision.kind).toBe('UNKNOWN');
    expect((await http(`/${f.record.requestId}/retry`, {})).status).toBe(503); expect(await job(f)).toEqual(before);
    expect((await http(`/${f.record.requestId}`)).body.data).toMatchObject({ canRetry: false, recovery: { kind: 'UNKNOWN' } });
  });
  it.each(['wallet_missing', 'owner_inactive', 'tenant_inactive', 'account_deleted', 'quarantine'])('actual partial %s is manual and does not rebuild funds or overwrite resources', async mode => {
    // Only the destructive missing-wallet case imports a historical cohort;
    // clean V2 wallets stay protected by the actual financial triggers.
    const f = await failed(mode === 'wallet_missing' ? 'legacy_attach_down' : 'attach_down'); await fixture({ mode });
    const report = await http(`/${f.record.requestId}/recovery`); expect(report.body.data.decision.kind).toBe('MANUAL');
    expect((await http(`/${f.record.requestId}/retry`, {})).status).toBe(409); expect((await job(f)).attempts).toBe(1);
    expect((await billingStats(f)).accounts).toHaveLength(1);
    if (mode === 'wallet_missing') expect((await billingStats(f)).accounts[0].wallet).toBeNull();
  });
  it('only a virgin accepted missing job can be repaired; previous execution cannot be reset by deleting its job', async () => {
    const virgin = await create(); await prisma.onboardingProvisioningOutbox.delete({ where: { id: virgin.job.id } });
    expect((await http(`/${virgin.record.requestId}/recovery`)).body.data.decision.kind).toBe('REPAIR_MISSING_JOB');
    expect((await http(`/${virgin.record.requestId}/retry`, {})).status).toBe(409);
    const auth = headers(otherActor); expect((await http(`/${virgin.record.requestId}/recover`, {}, auth)).status).toBe(202);
    const restored = await prisma.onboardingProvisioningOutbox.findUniqueOrThrow({ where: { idempotencyKey: virgin.job.idempotencyKey } }); expect(restored.attempts).toBe(0); expect(restored.payload).toEqual(virgin.job.payload);
    expect((await http(`/${virgin.record.requestId}/recover`, {}, auth)).status).toBe(202); expect(await prisma.onboardingProvisioningOutbox.findUnique({ where: { id: restored.id } })).toEqual(restored);
    const progressed = await failed(); await prisma.onboardingProvisioningOutbox.delete({ where: { id: progressed.job.id } });
    expect((await http(`/${progressed.record.requestId}/recovery`)).body.data.decision).toMatchObject({ kind: 'MANUAL', reason: 'MISSING_JOB_AFTER_EXECUTION' });
    expect((await http(`/${progressed.record.requestId}/recover`, {})).status).toBe(409);
  });
  it('missing-job critical audit rejection rolls back the restored initial job', async () => {
    const f = await create(); await prisma.onboardingProvisioningOutbox.delete({ where: { id: f.job.id } });
    await raw.$executeRawUnsafe("CREATE FUNCTION eac6_repair_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='RECOVERY_JOB_REPAIRED' THEN RAISE EXCEPTION 'repair audit rejected'; END IF; RETURN NEW; END $$");
    await raw.$executeRawUnsafe('CREATE TRIGGER eac6_repair_fail_trigger BEFORE INSERT ON enterprise_admin_creation_events FOR EACH ROW EXECUTE FUNCTION eac6_repair_fail()');
    try { expect((await http(`/${f.record.requestId}/recover`, {})).status).toBe(503); } finally { await raw.$executeRawUnsafe('DROP TRIGGER eac6_repair_fail_trigger ON enterprise_admin_creation_events'); await raw.$executeRawUnsafe('DROP FUNCTION eac6_repair_fail()'); }
    expect(await prisma.onboardingProvisioningOutbox.findUnique({ where: { idempotencyKey: f.job.idempotencyKey } })).toBeNull(); expect((await prov(f)).status).toBe('PENDING');
  });
  it('two reviewers repairing a virgin missing job serialize without overwriting an existing task', async () => {
    const f = await create(); await prisma.onboardingProvisioningOutbox.delete({ where: { id: f.job.id } }); const active = arm();
    const first = http(`/${f.record.requestId}/recover`, {}, headers(actor)); await active.ready.promise;
    const later = http(`/${f.record.requestId}/recover`, {}, headers(otherActor));
    try { await active.started.promise; expect(active.ids[0]).not.toBe(active.ids[1]); await waitLock(active.ids[1]); } finally { barrier = null; active.release.resolve(); }
    expect((await Promise.all([first, later])).map(r => r.status)).toEqual([202, 409]);
    expect(await prisma.onboardingProvisioningOutbox.count({ where: { idempotencyKey: f.job.idempotencyKey } })).toBe(1);
    expect(await prisma.enterpriseAdminCreationEvent.count({ where: { requestId: f.record.requestId, action: 'RECOVERY_JOB_REPAIRED' } })).toBe(1);
  });
  it('a malformed PROCESSING lease is reported as manual instead of a live or safely reclaimable lease', async () => {
    const f = await failed(); await prisma.onboardingProvisioningOutbox.update({ where: { id: f.job.id }, data: { status: 'PROCESSING', lockedAt: null, claimedBy: null } });
    expect((await http(`/${f.record.requestId}/recovery`)).body.data.decision).toMatchObject({ kind: 'MANUAL', reason: 'JOB_LEASE_INVALID' });
    const original = await job(f); expect((await http(`/${f.record.requestId}/retry`, {})).status).toBe(409); expect((await http(`/${f.record.requestId}/recover`, {})).status).toBe(409); expect(await job(f)).toEqual(original);
  });
  it('inspection is bounded, read-only, explicitly incomplete with more rows and never exposes phone/file/payload/SDK values', async () => {
    const f = await failed(), before = await job(f), state = await prov(f), auditCount = await prisma.enterpriseAdminCreationEvent.count();
    const report = await http('/recovery-inspection?limit=1'); expect(report.status).toBe(200); expect(report.body.data).toMatchObject({ scanned: 1, hasMore: true, complete: false }); expect(report.body.data.nextCursor).toBeTruthy();
    expect(JSON.stringify(report.body)).not.toMatch(/objectKey|ownerPhone|claimedBy|payload|eac5-context/);
    expect(await job(f)).toEqual(before); expect(await prov(f)).toEqual(state); expect(await prisma.enterpriseAdminCreationEvent.count()).toBe(auditCount);
    expect((await http('/recovery-inspection?limit=101')).status).toBe(400);
    for (const [auth, status] of [[headers(actor, []), 403], [{ ...headers(), 'x-internal-caller': 'user-api' }, 401], [{ ...headers(), 'x-internal-token': 'bad' }, 401], [{ ...headers(), 'x-admin-context-signature': '0'.repeat(64) }, 401]] as const) expect((await http(`/${f.record.requestId}/retry`, {}, auth)).status).toBe(status);
    for (const body of [{ operatorId: 'forged' }, { userId: f.userId }, { verificationId: f.record.verificationId }]) expect((await http(`/${f.record.requestId}/retry`, body)).status).toBe(400);
  });
  function spawn(mode: string, f?: Fixture) {
    const keys = ['DATABASE_URL', 'EMAIL_PHONE_ENCRYPTION_KEY', 'PHONE_LOOKUP_HMAC_KEY', 'ENTERPRISE_USCC_HMAC_KEY', 'ENTERPRISE_SUBJECT_CLAIMS_ENABLED', 'ENTERPRISE_SUBJECT_CLAIMS_READY', 'ENTERPRISE_ADMIN_CREATION_ENABLED', 'ENTERPRISE_PROVISIONING_WORKER_ENABLED', 'REALNAME_FAKE_PASS', 'PLATFORM_REGION', 'AUTH_PROVIDER', 'ENTERPRISE_VERIFY_STORAGE_PROVIDER', 'ENTERPRISE_VERIFY_STORAGE_LOCAL_ROOT', 'ADMIN_TO_USER_TOKEN', 'ADMIN_TO_USER_CONTEXT_SECRET', 'BILLING_SERVICE_URL', 'USER_TO_BILLING_TOKEN'];
    const values = Object.fromEntries(keys.map(k => [k, config.get(k)]));
    const child = fork(path.join(__dirname, 'fixtures/enterprise-admin-http.fixture.cjs'), [mode], { env: { ...process.env, EAC_OWNED_FIXTURE_CONFIG: JSON.stringify(values),
      ...(f ? { EAC_OWNED_WORKER_JOB_ID: f.job.id, EAC_OWNED_WORKER_VERIFICATION_ID: f.record.verificationId } : {}) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    children.add(child); const messages: any[] = []; child.on('message', m => messages.push(m)); let output = ''; child.stdout!.on('data', b => { output += b; }); child.stderr!.on('data', b => { output += b; });
    return { child, async stage(name: string) { const deadline = Date.now() + 10000;
      while (Date.now() < deadline) { const error = messages.find(m => m.stage === 'error'); if (error) throw new Error(error.message); const found = messages.find(m => m.stage === name); if (found) return found;
        if (child.exitCode !== null) throw new Error(output || `child exited ${child.exitCode}`); await new Promise(r => setTimeout(r, 15)); }
      throw new Error(`child did not reach ${name}: ${output}`); } };
  }
  async function stop(c: ChildProcess) { if (c.exitCode !== null) { children.delete(c); return; } const ended = new Promise<void>(resolve => c.once('exit', () => resolve())); c.kill(); await ended; children.delete(c); }
  it.each(['precommit', 'postcommit'])('actual retry HTTP child interruption at %s has durable original-operation recovery', async mode => {
    const f = await failed(), auth = headers(otherActor), c = spawn(mode), ready = await c.stage('ready');
    const pending = http(`/${f.record.requestId}/retry`, {}, auth, ready.url).catch(() => null); await c.stage(mode); console.info('EAC06 retry child interruption', { pid: c.child.pid, mode }); await stop(c.child); await pending;
    expect((await prov(f)).status).toBe(mode === 'precommit' ? 'FAILED_RETRYABLE' : 'PENDING'); expect((await job(f)).attempts).toBe(1);
    expect((await http(`/${f.record.requestId}/retry`, {}, auth)).status).toBe(202);
    expect(await prisma.enterpriseAdminCreationEvent.count({ where: { requestId: f.record.requestId, action: 'RETRY_QUEUED' } })).toBe(1);
  });
  it.each(['after_tenant', 'mirror', 'create', 'after_account_ref', 'owner', 'attach', 'proof', 'after_active', 'before_job_success'])('owned Worker process loss at %s recovers the original resources and durable execution budget', async stage => {
    const f = await create(); const rpc = ['mirror', 'create', 'owner', 'attach', 'proof'].includes(stage); if (rpc) await fixture({ hold: stage });
    const c = spawn(rpc ? 'worker' : stage, f); await c.stage('worker_started'); if (rpc) await entered(stage); else await c.stage(stage);
    const before = await prov(f), originalJob = await job(f), remoteBefore = await billingStats(f);
    expect(originalJob.status).toBe('PROCESSING'); expect(originalJob.attempts).toBe(1); expect(originalJob.claimedBy).toBeTruthy();
    console.info('EAC06 Worker loss', { pid: c.child.pid, stage, userState: before.status, attempts: originalJob.attempts, tenantId: before.tenantId, accountId: before.billingAccountId });
    await stop(c.child); await resume(); await fixture({ mode: null, hold: null }); await second.onboardingProvisioningOutbox.update({ where: { id: f.job.id }, data: { lockedAt: new Date(0) } });
    expect((await outbox.processOne(f.job.id))?.status).toBe('SUCCEEDED'); const after = await prov(f), completed = await job(f), resources = await billingStats(f);
    expect(completed.id).toBe(originalJob.id); expect(completed.payload).toEqual(originalJob.payload); expect(completed.attempts).toBe(before.status === 'ACTIVE' ? 1 : 2);
    expect(after.status).toBe('ACTIVE'); expect(resources.accounts).toHaveLength(1); if (remoteBefore.accounts.length) expect(resources.accounts[0].id).toBe(remoteBefore.accounts[0].id);
    if (before.tenantId) expect(after.tenantId).toBe(before.tenantId); if (before.billingAccountId) expect(after.billingAccountId).toBe(before.billingAccountId);
    expect((await http(`/${f.record.requestId}`)).body.data.publicStatus).toBe('SUCCEEDED'); expect((await prisma.user.findUniqueOrThrow({ where: { id: f.userId } })).currentTenantId).toBe(f.personal.id);
  });
  it('killed final-budget execution becomes manual without performing another create or clearing its claim', async () => {
    const f = await create(); await prisma.onboardingProvisioningOutbox.update({ where: { id: f.job.id }, data: { maxAttempts: 1 } });
    await fixture({ hold: 'create' }); const c = spawn('worker', f); await entered('create'); await stop(c.child); await resume();
    await second.onboardingProvisioningOutbox.update({ where: { id: f.job.id }, data: { lockedAt: new Date(0) } });
    const resources = await billingStats(f); expect((await outbox.processOne(f.job.id))?.status).toBe('EXHAUSTED'); expect((await job(f)).attempts).toBe(1); expect((await prov(f)).status).toBe('FAILED_FINAL');
    expect(await billingStats(f)).toEqual(resources); expect(await prisma.enterpriseSubjectClaim.count({ where: { verificationId: f.record.verificationId } })).toBe(1);
  });
  it('ACTIVE settlement survives phone change, audits atomically, and never performs a second provisioning execution', async () => {
    const f = await create(), c = spawn('after_active', f); await c.stage('after_active'); await stop(c.child);
    await second.user.update({ where: { id: f.userId }, data: phones.writeData(`139${String(++seq + 610000).padStart(8, '0')}`) });
    await second.onboardingProvisioningOutbox.update({ where: { id: f.job.id }, data: { lockedAt: new Date(0) } });
    const p = await prov(f), resources = await billingStats(f); expect((await http(`/${f.record.requestId}/recovery`)).body.data.decision.kind).toBe('SETTLE_ACTIVE');
    await raw.$executeRawUnsafe("CREATE FUNCTION eac6_settle_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='RECOVERY_JOB_SETTLED' THEN RAISE EXCEPTION 'settle audit rejected'; END IF; RETURN NEW; END $$");
    await raw.$executeRawUnsafe('CREATE TRIGGER eac6_settle_fail_trigger BEFORE INSERT ON enterprise_admin_creation_events FOR EACH ROW EXECUTE FUNCTION eac6_settle_fail()');
    try { expect((await http(`/${f.record.requestId}/recover`, {})).status).toBe(503); } finally { await raw.$executeRawUnsafe('DROP TRIGGER eac6_settle_fail_trigger ON enterprise_admin_creation_events'); await raw.$executeRawUnsafe('DROP FUNCTION eac6_settle_fail()'); }
    expect((await job(f)).status).toBe('PROCESSING'); expect(await prov(f)).toEqual(p);
    const auth = headers(otherActor); expect((await http(`/${f.record.requestId}/recover`, {}, auth)).status).toBe(202); expect((await job(f)).attempts).toBe(1);
    const settled = await job(f); await fixture({ mode: 'proof_down' }); expect((await http(`/${f.record.requestId}/recover`, {}, auth)).status).toBe(202); expect(await job(f)).toEqual(settled); expect(await billingStats(f)).toEqual(resources);
  });
  it('claim audit failure rolls back the durable attempt and prevents every downstream write', async () => {
    const f = await create(), before = await job(f);
    await raw.$executeRawUnsafe("CREATE FUNCTION eac6_claim_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='OUTBOX_CLAIMED' THEN RAISE EXCEPTION 'claim audit refused'; END IF; RETURN NEW; END $$");
    await raw.$executeRawUnsafe('CREATE TRIGGER eac6_claim_fail_trigger BEFORE INSERT ON enterprise_admin_creation_events FOR EACH ROW EXECUTE FUNCTION eac6_claim_fail()');
    try { await expect(outbox.processOne(f.job.id)).rejects.toThrow('关键审计暂不可用'); } finally { await raw.$executeRawUnsafe('DROP TRIGGER eac6_claim_fail_trigger ON enterprise_admin_creation_events'); await raw.$executeRawUnsafe('DROP FUNCTION eac6_claim_fail()'); }
    expect(await job(f)).toEqual(before); expect((await prov(f)).status).toBe('PENDING'); expect((await billingStats(f)).accounts).toHaveLength(0);
    expect((await outbox.processOne(f.job.id))?.status).toBe('SUCCEEDED'); expect((await job(f)).attempts).toBe(1);
  });
  it('legacy enqueue/redrive/reentry and old retry cannot clear an assisted budget or emit an accepted retry', async () => {
    const f = await failed(), before = await job(f), payload = before.payload as any;
    for (const call of [() => outbox.enqueue(payload), () => outbox.forceRedrive(payload), () => provisioner.startProvisioning(payload), () => provisioner.resetProvisioningForReentry(payload)]) await expect(call()).rejects.toMatchObject({ response: { code: E.NOT_RETRYABLE } });
    const service = verificationService(); const retries = await prisma.userVerificationEvent.count({ where: { userId: f.userId, action: 'RETRY' } });
    await expect(service.retryEnterpriseProvisioningByVerificationId(f.record.verificationId, { operatorId: actor })).rejects.toThrow('请通过原代办记录');
    expect(await job(f)).toEqual(before); expect(await prisma.userVerificationEvent.count({ where: { userId: f.userId, action: 'RETRY' } })).toBe(retries);
  });
  it('a corrupt cross-verification payload cannot write the other user or provision their subject', async () => {
    const a = await failed(), b = await create(), otherState = await prov(b);
    await prisma.onboardingProvisioningOutbox.update({ where: { id: a.job.id }, data: { payload: { ...a.job.payload as object, verificationId: b.record.verificationId }, nextRunAt: new Date(0) } });
    expect((await outbox.processOne(a.job.id))?.status).toBe('EXHAUSTED'); expect(await prov(b)).toEqual(otherState);
    expect((await billingStats(b)).accounts).toHaveLength(0); expect((await job(a)).attempts).toBe(1);
  });
  it('execution fencing binds the token to this request job, not any PROCESSING job', async () => {
    const a = await create(), b = await create(), token = randomUUID();
    await prisma.onboardingProvisioningOutbox.update({ where: { id: b.job.id }, data: { status: 'PROCESSING', claimedBy: token, lockedAt: new Date() } });
    const original = await prov(a); await expect(provisioner.runProvision(a.job.payload as any, { jobId: b.job.id, claimToken: token })).rejects.toThrow('enterprise_provision_job_scope_invalid');
    expect(await prov(a)).toEqual(original); expect((await billingStats(a)).accounts).toHaveLength(0);
  });
  it('missing wallet during automatic takeover is terminal and never recreates a zero wallet', async () => {
    const f = await failed('legacy_attach_down'); await fixture({ mode: 'wallet_missing' }); expect((await http(`/${f.record.requestId}/recovery`)).body.data.decision.reason).toBe('WALLET_MISSING_CHECK_LEDGER');
    await makeDue(f); expect((await outbox.processOne(f.job.id))?.status).toBe('EXHAUSTED'); expect((await prov(f)).status).toBe('FAILED_FINAL');
    expect((await billingStats(f)).accounts[0].wallet).toBeNull(); expect((await billingStats(f)).accounts).toHaveLength(1);
  });
  it('missing Owner members are restored through original service idempotency without changing the account or wallet', async () => {
    const f = await failed('attach_down'), original = await billingStats(f); await fixture({ mode: 'owner_missing' });
    expect((await http(`/${f.record.requestId}/recovery`)).body.data.decision.kind).toBe('RETRY'); await fixture({ mode: null });
    expect((await http(`/${f.record.requestId}/retry`, {})).status).toBe(202); expect((await outbox.processOne(f.job.id))?.status).toBe('SUCCEEDED');
    const after = await billingStats(f); expect(after.accounts[0].id).toBe(original.accounts[0].id); expect(after.accounts[0].wallet).toEqual(original.accounts[0].wallet);
    expect(after.accounts[0].members).toContainEqual({ userId: f.userId, role: 'owner', status: 'active' });
  });
  it('completed state with a missing receipt is manual; ACTIVE cannot be fabricated from approval', async () => {
    const f = await create(); await outbox.processOne(f.job.id);
    await prisma.enterpriseAccountProvisioning.update({ where: { verificationId: f.record.verificationId }, data: { completionProof: Prisma.DbNull, completionVerifiedAt: null } });
    const p = await prov(f), j = await job(f); expect((await http(`/${f.record.requestId}/recovery`)).body.data.decision.reason).toBe('ACTIVE_EVIDENCE_INVALID');
    expect((await http(`/${f.record.requestId}/recover`, {})).status).toBe(409); expect(await prov(f)).toEqual(p); expect(await job(f)).toEqual(j);
  });
  it('new worker completes while old HTTP Worker is still alive, then the late result cannot change the receipt or counter', async () => {
    const f = await create(); await fixture({ hold: 'proof' }); const c = spawn('worker', f); await entered('proof');
    const old = await job(f); await second.onboardingProvisioningOutbox.update({ where: { id: f.job.id }, data: { lockedAt: new Date(0) } });
    expect((await outbox.processOne(f.job.id))?.status).toBe('SUCCEEDED'); const p = await prov(f), j = await job(f); expect(j.attempts).toBe(2);
    expect(await prisma.enterpriseAdminCreationEvent.count({ where: { requestId: f.record.requestId, action: 'OUTBOX_CLAIMED' } })).toBe(2);
    expect(j.claimedBy).toBeNull(); expect(old.claimedBy).toBeTruthy(); await resume(); expect((await c.stage('worker_done')).status).toBe('SUCCEEDED');
    expect(await prov(f)).toEqual(p); expect(await job(f)).toEqual(j); expect((await billingStats(f)).accounts).toHaveLength(1);
  });
  function verificationService() { return new VerificationService(prisma, config, {} as never, new RuntimeConfigService(prisma, config), {} as never,
    new EnterpriseVerificationFileService(prisma, config, new ObjectStoreFactory(config)), provisioner, bill, subjects); }
  it('an actual manage void and Billing tombstone win over a live old proof response', async () => {
    const f = await create(); await fixture({ hold: 'proof' }); const c = spawn('worker', f); await entered('proof');
    // A terminal failure is the precondition of the existing manage void protocol.
    // Controlled scratch state supplies that precondition while the old process still holds its stale proof.
    await second.enterpriseAccountProvisioning.update({ where: { verificationId: f.record.verificationId }, data: { status: 'FAILED_FINAL' } });
    await verificationService().reviewEnterpriseVerification(f.record.verificationId, { action: 'void', operatorId: actor });
    expect((await prov(f)).status).toBe('VOIDED'); const resources = await billingStats(f); expect(resources.accounts[0].status).toBe('suspended');
    await resume(); expect((await c.stage('worker_done')).status).toBe('EXHAUSTED'); expect((await prov(f)).status).toBe('VOIDED'); expect(await billingStats(f)).toEqual(resources);
    expect((await http(`/${f.record.requestId}/retry`, {})).status).toBe(409); expect(await prisma.enterpriseSubjectClaim.count({ where: { verificationId: f.record.verificationId } })).toBe(1);
  });
  it('ACTIVE job settlement after real User and Billing Owner transfer keeps the new Owner and original admission snapshot', async () => {
    const f = await create(), c = spawn('after_active', f); await c.stage('after_active'); await stop(c.child); const p = await prov(f);
    const targetId = `${prefix}-${randomUUID()}`, targetPhone = `139${String(++seq + 610000).padStart(8, '0')}`; users.push(targetId);
    await prisma.user.create({ data: { id: targetId, password: 'unused', ...phones.writeData(targetPhone) } });
    const member = await prisma.tenantMember.create({ data: { tenantId: p.tenantId!, userId: targetId, role: 'member' } });
    const result = await new TenantRepository(prisma, phones, subjects).transferEnterpriseOwner({ tenantId: p.tenantId!, previousOwnerUserId: f.userId, targetMemberId: member.id,
      buildOutbox: () => ({ tenantId: p.tenantId!, userId: targetId, eventType: 'workspace.owner.transferred', idempotencyKey: `eac6-transfer-${randomUUID()}`, payload: {}, maxAttempts: 24 }) }); expect(result.ok).toBe(true);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: targetId } });
    await mirrors.transferEnterpriseOwner(p.billingAccountId!, { tenantId: p.tenantId!, previousOwnerUserId: f.userId, newOwner: { id: u.id, phone: u.phone, email: u.email, nickname: u.nickname, isActive: u.isActive, sourceUpdatedAt: u.updatedAt.toISOString() } });
    await second.onboardingProvisioningOutbox.update({ where: { id: f.job.id }, data: { lockedAt: new Date(0) } });
    expect((await http(`/${f.record.requestId}/recovery`)).body.data).toMatchObject({ ownerUserId: f.userId, currentOwnerUserId: targetId, decision: { kind: 'SETTLE_ACTIVE' } });
    expect((await outbox.processOne(f.job.id))?.status).toBe('SUCCEEDED'); expect((await job(f)).attempts).toBe(1);
    expect((await prisma.userVerification.findUniqueOrThrow({ where: { id: f.record.verificationId } })).userId).toBe(targetId);
    expect((await billingStats(f)).accounts[0].ownerUserId).toBe(targetId); expect((await http('', f.input)).body.data.ownerUserId).toBe(f.userId);
  });
});
