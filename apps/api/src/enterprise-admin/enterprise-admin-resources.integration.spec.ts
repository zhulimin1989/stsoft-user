import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EnterpriseAdminError as E } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/security/crypto.service';
import { ObjectStoreFactory } from '../enterprise-verify/object-store/object-store.factory';
import { ObjectStoreClient, PutObjectInput } from '../enterprise-verify/object-store/object-store.types';
import { EnterpriseAdminAuditService, EnterpriseAuditContext } from './enterprise-admin-audit.service';
import { EnterpriseAdminUploadService } from './enterprise-admin-upload.service';
import { EnterpriseProvisioningOutboxService } from '../verification/enterprise-provisioning-outbox.service';
import { EnterpriseAdminCleanupWorker } from './enterprise-admin-cleanup.worker';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';

const url = process.env.USER_DB_TEST_URL;
if (!url && process.env.CI) throw new Error('USER_DB_TEST_URL required');
const db = url ? describe : describe.skip;
jest.setTimeout(25000);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }

db('EAC07/EAC08 real PostgreSQL + owned local objects', () => {
  const prefix = `eac4-${randomUUID().slice(0, 8)}`, actor = `${prefix}-operator`;
  let left: PrismaService, right: PrismaService, raw: PrismaClient, config: ConfigService, root: string;
  let audit: EnterpriseAdminAuditService, uploads: EnterpriseAdminUploadService, actualStore: ObjectStoreClient;
  const sessions: string[] = [], userIds: string[] = [], contexts: EnterpriseAuditContext[] = [];
  const store: ObjectStoreClient = { provider: 'local', putObject: input => actualStore.putObject(input),
    readObject: key => actualStore.readObject(key), deleteObject: key => actualStore.deleteObject(key), getDownloadUrl: (key, ttl) => actualStore.getDownloadUrl(key, ttl) };
  function ctx(): EnterpriseAuditContext { const id = randomUUID(); const value = { attemptId: id, correlationId: id, operatorType: 'ADMIN' as const, operatorId: actor }; contexts.push(value); return value; }
  beforeAll(async () => {
    if (!/test/i.test(new URL(url!).pathname)) throw new Error('dedicated test database required');
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'eac-batch04-objects-'));
    config = new ConfigService({ DATABASE_URL: `${url}?connection_limit=1`, EMAIL_PHONE_ENCRYPTION_KEY: '11'.repeat(32),
      ENTERPRISE_USCC_HMAC_KEY: '33'.repeat(32),
      ENTERPRISE_VERIFY_STORAGE_PROVIDER: 'local', ENTERPRISE_VERIFY_STORAGE_LOCAL_ROOT: root,
      ENTERPRISE_ADMIN_UPLOAD_TTL_SECONDS: '300', ENTERPRISE_ADMIN_CLEANUP_RETRY_MS: '1000', ENTERPRISE_ADMIN_CLEANUP_RECHECK_MS: '1000' });
    const crypto = new CryptoService(config);
    left = new PrismaService(config, crypto); right = new PrismaService(config, crypto);
    raw = new PrismaClient({ datasources: { db: { url } } }); await Promise.all([left.$connect(), right.$connect(), raw.$connect()]);
    actualStore = new ObjectStoreFactory(config).create(); audit = new EnterpriseAdminAuditService(left, new EnterpriseSubjectKeyService(config));
    uploads = new EnterpriseAdminUploadService(left, config, { create: () => store } as never, audit);
    console.info('EAC04 owned object store', { root, database: new URL(url!).pathname });
  });
  beforeEach(() => {
    store.putObject = input => actualStore.putObject(input); store.deleteObject = key => actualStore.deleteObject(key);
    store.readObject = key => actualStore.readObject(key);
  });
  afterAll(async () => {
    if (!raw) return;
    await raw.enterpriseAdminCreationEvent.deleteMany({ where: { OR: [{ operatorId: actor }, { detail: { path: ['sessionId'], array_contains: sessions } },
      { request: { ownerUserId: { in: userIds } } }] } });
    // SYSTEM cleanup events refer to owned upload IDs. JSON path equality is explicit per owned session.
    for (const sessionId of sessions) await raw.enterpriseAdminCreationEvent.deleteMany({ where: { detail: { path: ['sessionId'], equals: sessionId } } });
    await raw.enterpriseAdminCreationRequest.deleteMany({ where: { ownerUserId: { in: userIds } } });
    await raw.enterpriseSubjectClaim.deleteMany({ where: { userId: { in: userIds } } });
    await raw.enterpriseAdminLicenseUpload.deleteMany({ where: { sessionId: { in: sessions } } });
    await raw.enterpriseAdminUploadSession.deleteMany({ where: { id: { in: sessions } } });
    await raw.enterpriseVerificationFile.deleteMany({ where: { userId: { in: userIds } } });
    await raw.enterpriseOnboardingApplication.deleteMany({ where: { userId: { in: userIds } } });
    await raw.enterpriseAccountProvisioning.deleteMany({ where: { userId: { in: userIds } } });
    await raw.onboardingProvisioningOutbox.deleteMany({ where: { userId: { in: userIds } } });
    await raw.user.deleteMany({ where: { id: { in: userIds } } });
    await Promise.all([left.$disconnect(), right.$disconnect(), raw.$disconnect()]);
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(root).startsWith('eac-batch04-objects-')) throw new Error('invalid cleanup root');
    await fs.rm(root, { recursive: true });
  });
  async function ready() {
    const context = ctx(), session = await uploads.createSession(context); sessions.push(session.id);
    const upload = await uploads.upload(context, session.id, { filename: '执照.png', contentType: 'image/png', body: png });
    const row = await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: upload.id } });
    return { context, session, upload, row };
  }
  async function expire(sessionId: string) {
    // Keep the persisted expiry CHECK valid while moving the controlled fixture into history.
    await raw.$executeRaw`UPDATE enterprise_admin_upload_sessions SET created_at = clock_timestamp() - interval '2 days', expires_at = clock_timestamp() - interval '1 day' WHERE id = ${sessionId}`;
  }
  async function fixtureRequest(tx: Prisma.TransactionClient, f: Awaited<ReturnType<typeof ready>>) {
    const userId = `${prefix}-${randomUUID()}`; userIds.push(userId);
    await tx.user.create({ data: { id: userId, password: 'unused' } });
    const verification = await tx.userVerification.create({ data: { userId, type: 'ENTERPRISE', status: 'VERIFIED', uscc: '91310000AA12345678' } });
    const application = await tx.enterpriseOnboardingApplication.create({ data: { userId, verificationId: verification.id,
      applicationNo: `EVR-${randomUUID()}`, reviewStatus: 'APPROVED', creationSource: 'ADMIN_ASSISTED', paymentMode: 'ADMIN_WAIVED', verifyOutcome: 'admin_offline' } });
    const request = await tx.enterpriseAdminCreationRequest.create({ data: { createdByAdminId: actor, idempotencyKey: randomUUID(), fingerprint: 'a'.repeat(64),
      ownerUserId: userId, ownerPhoneLookupKey: 'b'.repeat(64), ownerPhoneMasked: '138****0000', verificationId: verification.id, applicationId: application.id,
      uploadSessionId: f.session.id, licenseUploadId: f.upload.id } });
    return { request, verification, application, userId };
  }
  async function waitLock(pid: number) {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      const [row] = await raw.$queryRaw<Array<{ wait_event_type: string | null; wait_event: string | null }>>`SELECT wait_event_type, wait_event FROM pg_stat_activity WHERE pid = ${pid}`;
      if (row?.wait_event_type === 'Lock') { console.info('EAC04 overlap proof', { pid, ...row }); return; }
      await new Promise(r => setTimeout(r, 15));
    }
    throw new Error('no real overlapping lock');
  }
  function instrument(client: PrismaService, start: (pid: number) => void, complete?: () => Promise<void>) {
    return new Proxy(client, { get(target, property) {
      if (property === '$transaction') return (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) => client.$transaction(async tx => {
        start((await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid);
        const result = await fn(tx); if (complete) await complete(); return result;
      }, { timeout: 12000 });
      const value = Reflect.get(target, property, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
  }
  async function failAudit(action: string, work: () => Promise<void>) {
    await raw.$executeRawUnsafe(`CREATE FUNCTION eac4_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = '${action}' THEN RAISE EXCEPTION 'eac4 audit rejected'; END IF; RETURN NEW; END $$`);
    await raw.$executeRawUnsafe('CREATE TRIGGER eac4_reject_audit_trigger BEFORE INSERT ON enterprise_admin_creation_events FOR EACH ROW EXECUTE FUNCTION eac4_reject_audit()');
    try { await work(); } finally { await raw.$executeRawUnsafe('DROP TRIGGER eac4_reject_audit_trigger ON enterprise_admin_creation_events'); await raw.$executeRawUnsafe('DROP FUNCTION eac4_reject_audit()'); }
  }
  it('uploads before any User exists and returns no objectKey, allows multiple independently selectable files', async () => {
    const f = await ready(); expect(await actualStore.readObject(f.row.objectKey)).toEqual(png);
    expect(JSON.stringify(f.upload)).not.toContain('objectKey');
    expect(await left.enterpriseVerificationFile.count({ where: { id: f.upload.id } })).toBe(0);
    const another = await uploads.upload(f.context, f.session.id, { filename: 'new.pdf', contentType: 'application/pdf', body: Buffer.from('%PDF-1.4') });
    expect(another.id).not.toBe(f.upload.id);
    expect((await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: f.upload.id } })).status).toBe('READY');
  });
  it('new migration keeps old audit rows nullable and enforces complete lease/dedup pairs', async () => {
    const context = ctx();
    const legacy = await left.enterpriseAdminCreationEvent.create({ data: { operatorType: 'ADMIN', operatorId: actor,
      correlationId: context.correlationId, action: 'LEGACY_FIXTURE' } });
    expect(legacy).toMatchObject({ dedupKey: null, fingerprint: null });
    await expect(left.enterpriseAdminCreationEvent.create({ data: { operatorType: 'ADMIN', operatorId: actor,
      correlationId: context.correlationId, action: 'BAD_FIXTURE', dedupKey: 'a'.repeat(64) } })).rejects.toThrow('enterprise_admin_event_dedup_pair_ck');
    const f = await ready();
    await expect(left.enterpriseAdminLicenseUpload.update({ where: { id: f.upload.id }, data: { writeOwner: randomUUID(), writeLeaseUntil: null } })).rejects.toThrow('enterprise_admin_upload_lease_pair_ck');
    expect((await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: f.upload.id } })).status).toBe('READY');
  });
  it('expired unused files delete physically; durable tombstones repeat deletion for late objects', async () => {
    const f = await ready(); await expire(f.session.id); expect(await uploads.cleanupOne(f.upload.id)).toBe(true);
    await expect(actualStore.readObject(f.row.objectKey)).rejects.toThrow();
    expect((await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: f.upload.id } })).status).toBe('DELETED');
    await actualStore.putObject({ key: f.row.objectKey, body: png, contentType: 'image/png' }); // In-flight remote put finishes after process loss.
    await left.enterpriseAdminLicenseUpload.update({ where: { id: f.upload.id }, data: { cleanupDueAt: new Date(0) } });
    expect(await uploads.cleanupOne(f.upload.id)).toBe(true); await expect(actualStore.readObject(f.row.objectKey)).rejects.toThrow();
  });
  it('cleanup never crosses the private namespace or deletes an object already referenced by a legacy license', async () => {
    const f = await ready(); await expire(f.session.id);
    const userId = `${prefix}-${randomUUID()}`; userIds.push(userId); await left.user.create({ data: { id: userId, password: 'unused' } });
    await left.enterpriseVerificationFile.create({ data: { userId, objectKey: f.row.objectKey, sha256: f.row.sha256,
      size: f.row.size, contentType: f.row.contentType, originalFilename: f.row.originalFilename } });
    expect(await uploads.cleanupOne(f.upload.id)).toBe(false); expect(await actualStore.readObject(f.row.objectKey)).toEqual(png);
    const another = await ready(); await expire(another.session.id);
    await left.enterpriseAdminLicenseUpload.update({ where: { id: another.upload.id }, data: { objectKey: 'enterprise-verifications/customer/pending/license.png' } });
    expect(await uploads.cleanupOne(another.upload.id)).toBe(false); expect(await actualStore.readObject(another.row.objectKey)).toEqual(png);
  });
  it('consumption creates User-owned legacy file, immutable request linkage and audit in one transaction; expiry never deletes it', async () => {
    const f = await ready();
    const created = await left.$transaction(async tx => {
      const value = await fixtureRequest(tx, f); await uploads.consumeWithTx(tx, f.context, value.request.id);
      await audit.acceptedWithTx(tx, f.context, value.request.id); return value;
    });
    const file = await left.enterpriseVerificationFile.findUniqueOrThrow({ where: { id: f.upload.id } });
    expect(file).toMatchObject({ userId: created.userId, verificationId: created.verification.id, kind: 'license' });
    const v = await left.userVerification.findUniqueOrThrow({ where: { id: created.verification.id } }); expect(v.licenseFileId).toBe(file.id);
    await expire(f.session.id); expect(await uploads.cleanupOne(f.upload.id)).toBe(false);
    expect((await uploads.read(f.context, f.session.id, f.upload.id)).body).toEqual(png);
    expect(await actualStore.readObject(f.row.objectKey)).toEqual(png);
    await expect(left.$transaction(tx => uploads.consumeWithTx(tx, f.context, created.request.id))).rejects.toThrow();
  });
  it('critical DB audit rejection rolls back consumption, request, application, verification and outbox', async () => {
    const f = await ready();
    await failAudit('ACCEPTED', async () => {
      await expect(left.$transaction(async tx => {
        const value = await fixtureRequest(tx, f); await uploads.consumeWithTx(tx, f.context, value.request.id);
        await new EnterpriseProvisioningOutboxService(left, {} as never).enqueueWithTx(tx, {
          userId: value.userId, verificationId: value.verification.id, enterpriseName: '测试企业', uscc: '91310000AA12345678', verifiedAt: new Date().toISOString() });
        await audit.acceptedWithTx(tx, f.context, value.request.id);
      })).rejects.toMatchObject({ response: { code: E.AUDIT_UNAVAILABLE } });
    });
    expect((await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: f.upload.id } })).status).toBe('READY');
    expect(await left.enterpriseAdminCreationRequest.count({ where: { licenseUploadId: f.upload.id } })).toBe(0);
    expect(await left.enterpriseVerificationFile.count({ where: { id: f.upload.id } })).toBe(0);
    expect(await left.onboardingProvisioningOutbox.count({ where: { userId: { in: userIds } } })).toBe(0);
    expect(await actualStore.readObject(f.row.objectKey)).toEqual(png);
  });
  it('critical session/reservation audit failure creates no successful session or physical object', async () => {
    const context = ctx();
    const beforeSessions = await left.enterpriseAdminUploadSession.count({ where: { uploaderAdminId: actor } });
    await failAudit('UPLOAD_SESSION_CREATED', async () => { await expect(uploads.createSession(context)).rejects.toMatchObject({ response: { code: E.AUDIT_UNAVAILABLE } }); });
    expect(await left.enterpriseAdminUploadSession.count({ where: { uploaderAdminId: actor } })).toBe(beforeSessions);
    const f = await ready();
    const before = await left.enterpriseAdminLicenseUpload.count({ where: { sessionId: f.session.id } });
    await failAudit('UPLOAD_RESERVED', async () => { await expect(uploads.upload(f.context, f.session.id, { filename: 'a.png', contentType: 'image/png', body: png })).rejects.toThrow(); });
    expect(await left.enterpriseAdminLicenseUpload.count({ where: { sessionId: f.session.id } })).toBe(before);
  });
  it('actual database metadata insert rejection writes no object and leaves no reserved row', async () => {
    const context = ctx(), session = await uploads.createSession(context); sessions.push(session.id); let puts = 0;
    store.putObject = async input => { puts++; await actualStore.putObject(input); };
    await raw.$executeRawUnsafe("CREATE FUNCTION eac4_metadata_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'eac4 metadata failed'; END $$");
    await raw.$executeRawUnsafe('CREATE TRIGGER eac4_metadata_fail_trigger BEFORE INSERT ON enterprise_admin_license_uploads FOR EACH ROW EXECUTE FUNCTION eac4_metadata_fail()');
    try { await expect(uploads.upload(context, session.id, { filename: 'a.png', contentType: 'image/png', body: png })).rejects.toThrow('eac4 metadata failed'); }
    finally { await raw.$executeRawUnsafe('DROP TRIGGER eac4_metadata_fail_trigger ON enterprise_admin_license_uploads'); await raw.$executeRawUnsafe('DROP FUNCTION eac4_metadata_fail()'); }
    expect(puts).toBe(0); expect(await left.enterpriseAdminLicenseUpload.count({ where: { sessionId: session.id } })).toBe(0);
  });
  it('cleanup batching skips live leases so they cannot starve expired READY objects', async () => {
    const active = await ready(), candidate = await ready(); await expire(active.session.id); await expire(candidate.session.id);
    await left.enterpriseAdminLicenseUpload.update({ where: { id: active.upload.id }, data: { status: 'UPLOADING', writeOwner: randomUUID(), writeLeaseUntil: new Date(Date.now() + 120000) } });
    expect(await uploads.cleanupBatch(100)).toBeGreaterThan(0);
    expect((await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: active.upload.id } })).status).toBe('UPLOADING');
    expect((await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: candidate.upload.id } })).status).toBe('DELETED');
  });
  it('put failure, READY metadata/audit failure, deletion failure are recoverable with sanitized errors', async () => {
    const context = ctx(), session = await uploads.createSession(context); sessions.push(session.id);
    store.putObject = async () => { throw new Error('secret objectKey=private token=secret'); };
    await expect(uploads.upload(context, session.id, { filename: 'a.png', contentType: 'image/png', body: png })).rejects.toMatchObject({ response: { code: E.UPLOAD_UNAVAILABLE } });
    store.putObject = input => actualStore.putObject(input);
    await failAudit('UPLOAD_READY', async () => { await expect(uploads.upload(context, session.id, { filename: 'a.png', contentType: 'image/png', body: png })).rejects.toMatchObject({ response: { code: E.AUDIT_UNAVAILABLE } }); });
    const rows = await left.enterpriseAdminLicenseUpload.findMany({ where: { sessionId: session.id } });
    expect(rows.every(row => row.status !== 'READY')).toBe(true);
    for (const row of rows) await expect(actualStore.readObject(row.objectKey)).rejects.toThrow();
    const f = await ready(); await expire(f.session.id); store.deleteObject = async () => { throw new Error('access key credential private'); };
    await uploads.cleanupOne(f.upload.id);
    const failed = await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: f.upload.id } });
    expect(failed).toMatchObject({ status: 'CLEANUP_PENDING', cleanupError: 'OBJECT_DELETE_FAILED', cleanupOwner: null });
    store.deleteObject = key => actualStore.deleteObject(key);
    await left.enterpriseAdminLicenseUpload.update({ where: { id: f.upload.id }, data: { cleanupDueAt: new Date(0) } });
    await uploads.cleanupOne(f.upload.id); await expect(actualStore.readObject(f.row.objectKey)).rejects.toThrow();
  });
  it('a cleaner crash/final audit failure leaves a leased pending row recoverable after lease expiry', async () => {
    const f = await ready(); await expire(f.session.id);
    await failAudit('CLEANUP_DELETED', async () => { await expect(uploads.cleanupOne(f.upload.id)).rejects.toMatchObject({ response: { code: E.AUDIT_UNAVAILABLE } }); });
    const pending = await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: f.upload.id } });
    expect(pending).toMatchObject({ status: 'CLEANUP_PENDING', cleanupOwner: expect.any(String) });
    await left.enterpriseAdminLicenseUpload.update({ where: { id: f.upload.id }, data: { cleanupLeaseUntil: new Date(0) } });
    await uploads.cleanupOne(f.upload.id); expect((await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: f.upload.id } })).status).toBe('DELETED');
  });
  it('late put overlapping expiry cleanup cannot resurrect READY and compensation deletes the late object', async () => {
    const entered = deferred(), release = deferred(), context = ctx(), session = await uploads.createSession(context); sessions.push(session.id);
    store.putObject = async input => { entered.resolve(); await release.promise; await actualStore.putObject(input); };
    const result = Promise.allSettled([uploads.upload(context, session.id, { filename: 'a.png', contentType: 'image/png', body: png })]);
    await entered.promise;
    const row = await left.enterpriseAdminLicenseUpload.findFirstOrThrow({ where: { sessionId: session.id } });
    await expire(session.id); await raw.enterpriseAdminLicenseUpload.update({ where: { id: row.id }, data: { writeLeaseUntil: new Date(0) } });
    await uploads.cleanupOne(row.id); release.resolve();
    expect((await result)[0]).toMatchObject({ status: 'rejected', reason: { response: { code: E.UPLOAD_EXPIRED } } });
    expect((await left.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('DELETED');
    await expect(actualStore.readObject(row.objectKey)).rejects.toThrow();
  });
  it('active upload lease survives expiry cleanup until the writer finishes; then expired upload is rejected', async () => {
    const entered = deferred(), release = deferred(), context = ctx(), session = await uploads.createSession(context); sessions.push(session.id);
    store.putObject = async input => { entered.resolve(); await release.promise; await actualStore.putObject(input); };
    const result = Promise.allSettled([uploads.upload(context, session.id, { filename: 'a.png', contentType: 'image/png', body: png })]);
    await entered.promise; await expire(session.id);
    const row = await left.enterpriseAdminLicenseUpload.findFirstOrThrow({ where: { sessionId: session.id } });
    expect(await uploads.cleanupOne(row.id)).toBe(false); release.resolve(); expect((await result)[0].status).toBe('rejected');
    await expect(actualStore.readObject(row.objectKey)).rejects.toThrow();
  });
  it('two actual workers overlap on separate connections; only the lease holder deletes', async () => {
    const f = await ready(); await expire(f.session.id); const entered = deferred(), release = deferred(), blocked = deferred(); let pid = 0;
    const firstService = new EnterpriseAdminUploadService(instrument(left, () => {}, async () => { entered.resolve(); await release.promise; }), config, { create: () => store } as never, audit);
    const secondService = new EnterpriseAdminUploadService(instrument(right, n => { pid = n; blocked.resolve(); }), config, { create: () => store } as never, audit);
    let deletes = 0; store.deleteObject = async key => { deletes++; await actualStore.deleteObject(key); };
    const first = firstService.cleanupOne(f.upload.id); await entered.promise;
    const second = secondService.cleanupOne(f.upload.id); const results = Promise.allSettled([first, second]);
    try { await blocked.promise; await waitLock(pid); } finally { release.resolve(); }
    expect((await results).map(r => r.status)).toEqual(['fulfilled', 'fulfilled']); expect(deletes).toBe(1);
  });
  it('consumer holding the same transaction beats a waiting cleaner, retaining the linked object', async () => {
    const f = await ready(), held = deferred(), release = deferred(), started = deferred(); let pid = 0;
    const consume = left.$transaction(async tx => {
      const value = await fixtureRequest(tx, f); await uploads.consumeWithTx(tx, f.context, value.request.id); held.resolve(); await release.promise;
    }, { timeout: 12000 });
    await held.promise;
    const other = new EnterpriseAdminUploadService(instrument(right, n => { pid = n; started.resolve(); }), config, { create: () => store } as never, audit);
    const cleanup = other.cleanupOne(f.upload.id); const results = Promise.allSettled([consume, cleanup]);
    try { await started.promise; await waitLock(pid); } finally { release.resolve(); }
    expect((await results)[1]).toMatchObject({ status: 'fulfilled', value: false }); expect(await actualStore.readObject(f.row.objectKey)).toEqual(png);
  });
  it('cleaner holding expired upload beats a waiting consumer without creating business records', async () => {
    const f = await ready(); await expire(f.session.id); const held = deferred(), release = deferred(), started = deferred(); let pid = 0;
    const cleaner = new EnterpriseAdminUploadService(instrument(left, () => {}, async () => { held.resolve(); await release.promise; }), config, { create: () => store } as never, audit);
    const cleanup = cleaner.cleanupOne(f.upload.id); await held.promise;
    const consume = right.$transaction(async tx => {
      pid = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid; started.resolve();
      const value = await fixtureRequest(tx, f); await uploads.consumeWithTx(tx, f.context, value.request.id);
    }, { timeout: 12000 });
    const results = Promise.allSettled([cleanup, consume]);
    try { await started.promise; await waitLock(pid); } finally { release.resolve(); }
    expect((await results)[1].status).toBe('rejected');
    expect(await left.enterpriseAdminCreationRequest.count({ where: { licenseUploadId: f.upload.id } })).toBe(0);
    await expect(actualStore.readObject(f.row.objectKey)).rejects.toThrow();
  });
  it('two consumers on independent connections cannot link a file twice', async () => {
    const f = await ready(), held = deferred(), release = deferred(), started = deferred(); let pid = 0;
    const first = left.$transaction(async tx => { const value = await fixtureRequest(tx, f); await uploads.consumeWithTx(tx, f.context, value.request.id); held.resolve(); await release.promise; }, { timeout: 12000 });
    await held.promise;
    const second = right.$transaction(async tx => { pid = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid; started.resolve(); const value = await fixtureRequest(tx, f); await uploads.consumeWithTx(tx, f.context, value.request.id); }, { timeout: 12000 });
    const results = Promise.allSettled([first, second]); try { await started.promise; await waitLock(pid); } finally { release.resolve(); }
    expect((await results).map(r => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(await left.enterpriseAdminCreationRequest.count({ where: { licenseUploadId: f.upload.id } })).toBe(1);
    expect(await left.enterpriseVerificationFile.count({ where: { id: f.upload.id } })).toBe(1);
  });
  it('DB clock after locks rejects a session that expires while an upload reservation waits', async () => {
    const f = await ready(), held = deferred(), release = deferred();
    const locker = left.$transaction(async tx => { await tx.$queryRaw`SELECT id FROM enterprise_admin_upload_sessions WHERE id = ${f.session.id} FOR UPDATE`;
      await tx.$executeRaw`UPDATE enterprise_admin_upload_sessions SET created_at=clock_timestamp()-interval '2 days', expires_at=clock_timestamp()-interval '1 day' WHERE id=${f.session.id}`;
      held.resolve(); await release.promise;
    }, { timeout: 12000 }); await held.promise;
    const started = deferred(); let pid = 0;
    const other = new EnterpriseAdminUploadService(instrument(right, n => { pid = n; started.resolve(); }), config, { create: () => store } as never, audit);
    const upload = other.upload(f.context, f.session.id, { filename: 'a.png', contentType: 'image/png', body: png }); const results = Promise.allSettled([locker, upload]);
    try { await started.promise; await waitLock(pid); } finally { release.resolve(); }
    expect((await results)[1]).toMatchObject({ status: 'rejected', reason: { response: { code: E.UPLOAD_EXPIRED } } });
  });
  it('audit delivery deduplicates same event, rejects changed content, and drops unapproved sensitive keys', async () => {
    const context = ctx(), key = randomUUID(), detail = { phase: 'test', phone: '13800138000', objectKey: 'private', token: 'secret', licenseContent: png.toString('hex') };
    const first = await left.$transaction(tx => audit.appendWithTx(tx, context, 'CHECK_REJECTED', key, detail, null, E.USCC_CONFLICT));
    const again = await right.$transaction(tx => audit.appendWithTx(tx, context, 'CHECK_REJECTED', key, detail, null, E.USCC_CONFLICT));
    expect(again.id).toBe(first.id); expect(first.detail).toEqual({ phase: 'test' });
    await expect(left.$transaction(tx => audit.appendWithTx(tx, context, 'CHECK_REJECTED', key, { phase: 'changed' }, null, E.USCC_CONFLICT))).rejects.toMatchObject({ response: { code: E.STATE_CONFLICT } });
    const next = ctx(); await audit.rejected(next, 'CHECK_REJECTED', E.USCC_CONFLICT);
    expect(await left.enterpriseAdminCreationEvent.count({ where: { correlationId: next.correlationId } })).toBe(1);
  });
  it('concurrent actual audit delivery uses the unique event key, with both connections returning the same event', async () => {
    const context = ctx(), key = randomUUID(), held = deferred(), release = deferred(), started = deferred(); let pid = 0;
    const first = left.$transaction(async tx => { const event = await audit.appendWithTx(tx, context, 'CHECK_REJECTED', key, {}, null, E.USCC_CONFLICT); held.resolve(); await release.promise; return event; }, { timeout: 12000 });
    await held.promise;
    const second = right.$transaction(async tx => { pid = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid; started.resolve(); return audit.appendWithTx(tx, context, 'CHECK_REJECTED', key, {}, null, E.USCC_CONFLICT); }, { timeout: 12000 });
    const results = Promise.allSettled([first, second]); try { await started.promise; await waitLock(pid); } finally { release.resolve(); }
    const events = await results; expect(events.map(e => e.status)).toEqual(['fulfilled', 'fulfilled']);
    expect((events[0] as PromiseFulfilledResult<{ id: string }>).value.id).toBe((events[1] as PromiseFulfilledResult<{ id: string }>).value.id);
  });
  it('accepted redelivery stays one event with truthful source and safe subject digest', async () => {
    const f = await ready(); const value = await left.$transaction(async tx => { const request = await fixtureRequest(tx, f);
      await uploads.consumeWithTx(tx, f.context, request.request.id); return request; });
    const first = await left.$transaction(tx => audit.acceptedWithTx(tx, f.context, value.request.id));
    const anotherAttempt = ctx(); const replay = await right.$transaction(tx => audit.acceptedWithTx(tx, anotherAttempt, value.request.id));
    expect(replay.id).toBe(first.id); expect(first.detail).toMatchObject({ source: 'ADMIN_ASSISTED', verificationMethod: 'ADMIN_OFFLINE', paymentMode: 'ADMIN_WAIVED', usccKey: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(JSON.stringify(first)).not.toMatch(/91310000AA12345678|13800138000|objectKey|consistent/);
  });
  it('prepared state audit uses authoritative status and rolls it back on critical DB failure', async () => {
    const f = await ready(); const value = await left.$transaction(async tx => { const request = await fixtureRequest(tx, f);
      await uploads.consumeWithTx(tx, f.context, request.request.id); await tx.enterpriseAccountProvisioning.create({ data: { userId: request.userId, verificationId: request.verification.id, status: 'PENDING' } }); return request; });
    await failAudit('PROVISION_STATE_CHANGED', async () => {
      await expect(left.$transaction(async tx => { await tx.enterpriseAccountProvisioning.update({ where: { verificationId: value.verification.id }, data: { status: 'FAILED_RETRYABLE' } });
        await audit.provisioningStateWithTx(tx, value.verification.id, randomUUID(), E.BILLING_UNAVAILABLE); })).rejects.toMatchObject({ response: { code: E.AUDIT_UNAVAILABLE } });
    });
    expect((await left.enterpriseAccountProvisioning.findUniqueOrThrow({ where: { verificationId: value.verification.id } })).status).toBe('PENDING');
    const transitionId = randomUUID();
    const event = await left.$transaction(tx => audit.provisioningStateWithTx(tx, value.verification.id, transitionId));
    const replay = await right.$transaction(tx => audit.provisioningStateWithTx(tx, value.verification.id, transitionId));
    expect(replay?.id).toBe(event?.id); expect(event).toMatchObject({ operatorType: 'SYSTEM', operatorId: null, detail: { provisioningStatus: 'PENDING' } });
  });
  it('worker switch is independent and default off; shutdown waits for its owned run', async () => {
    const run = deferred(); let called = 0;
    const worker = new EnterpriseAdminCleanupWorker({ interval: () => 60000, cleanupBatch: async () => { called++; await run.promise; } } as never, config);
    worker.onModuleInit(); expect(called).toBe(0);
    config.set('ENTERPRISE_ADMIN_CLEANUP_ENABLED', 'true'); worker.onModuleInit(); expect(called).toBe(1);
    let finished = false; const stop = worker.onModuleDestroy().then(() => { finished = true; });
    await Promise.resolve(); expect(finished).toBe(false); run.resolve(); await stop; config.set('ENTERPRISE_ADMIN_CLEANUP_ENABLED', 'false');
  });
});
