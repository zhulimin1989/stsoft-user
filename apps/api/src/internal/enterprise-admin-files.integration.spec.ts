import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { createHmac, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { request as httpRequest } from 'http';
import { EnterpriseAdminError as E, ENTERPRISE_ADMIN_PERMISSION } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/security/crypto.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';
import { ENTERPRISE_VERIFY_PROVIDER } from '../verification/enterprise-verify.provider';
import { EnterpriseSubjectClaimService } from '../enterprise-subject/enterprise-subject-claim.service';
import { EnterpriseOwnerEligibilityService } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { BillingEnterpriseAccountClient } from '../billing/billing-provisioning.client';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { ObjectStoreFactory } from '../enterprise-verify/object-store/object-store.factory';
import { registerEnterpriseMultipart } from '../enterprise-verify/strict-license-multipart';
import { EnterpriseAdminAuditService } from '../enterprise-admin/enterprise-admin-audit.service';
import { EnterpriseAdminUploadService } from '../enterprise-admin/enterprise-admin-upload.service';
import { EnterpriseAdminAccessGuard } from './enterprise-admin-access.guard';
import { EnterpriseAdminCreationInternalController } from './enterprise-admin-creation-internal.controller';
import { EnterpriseAdminCreationInternalService } from './enterprise-admin-creation-internal.service';
import { InternalTokenGuard } from './internal-token.guard';
import { ForwardedAdminPermissionGuard } from './forwarded-admin-permission.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';

const url = process.env.USER_DB_TEST_URL;
if (!url && process.env.CI) throw new Error('USER_DB_TEST_URL required');
const db = url ? describe : describe.skip;
jest.setTimeout(20000);
db('EAC07/EAC08 actual signed HTTP files + PostgreSQL + local storage', () => {
  const actor = `eac4-http-${randomUUID().slice(0, 8)}`, prefix = '/api/internal/user/admin/enterprise-admin-creations';
  let app: NestFastifyApplication, base: string, prisma: PrismaService, raw: PrismaClient, config: ConfigService, root: string;
  const sessions: string[] = [], correlations: string[] = [];
  beforeAll(async () => {
    if (!/test/i.test(new URL(url!).pathname)) throw new Error('dedicated test database required');
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'eac-batch04-http-'));
    config = new ConfigService({ DATABASE_URL: url, EMAIL_PHONE_ENCRYPTION_KEY: '11'.repeat(32), PHONE_LOOKUP_HMAC_KEY: '22'.repeat(32),
      ENTERPRISE_USCC_HMAC_KEY: '33'.repeat(32), ENTERPRISE_SUBJECT_CLAIMS_ENABLED: 'true', ENTERPRISE_SUBJECT_CLAIMS_READY: 'true',
      ENTERPRISE_ADMIN_CREATION_ENABLED: 'true', PLATFORM_REGION: 'domestic', AUTH_PROVIDER: 'authing',
      ENTERPRISE_VERIFY_STORAGE_PROVIDER: 'local', ENTERPRISE_VERIFY_STORAGE_LOCAL_ROOT: root, ENTERPRISE_VERIFY_MAX_FILE_BYTES: '64',
      ENTERPRISE_ADMIN_UPLOAD_TTL_SECONDS: '300', ADMIN_TO_USER_TOKEN: 'eac4-token', ADMIN_TO_USER_CONTEXT_SECRET: 'eac4-context', BILLING_TO_USER_TOKEN: 'eac4-billing-token' });
    prisma = new PrismaService(config, new CryptoService(config)); raw = new PrismaClient({ datasources: { db: { url } } });
    const module = await Test.createTestingModule({ controllers: [EnterpriseAdminCreationInternalController], providers: [
      { provide: ConfigService, useValue: config }, { provide: PrismaService, useValue: prisma },
      { provide: ENTERPRISE_VERIFY_PROVIDER, useValue: { ready: true, verifyEnterprise: jest.fn().mockResolvedValue({ outcome: 'consistent' }) } },
      { provide: CryptoService, useValue: new CryptoService(config) }, { provide: BillingEnterpriseAccountClient, useValue: {} },
      ObjectStoreFactory, PhoneLookupService, EnterpriseSubjectKeyService, EnterpriseSubjectClaimService, EnterpriseOwnerEligibilityService,
      RuntimeConfigService, EnterpriseAdminCreationInternalService, InternalTokenGuard, ForwardedAdminPermissionGuard,
      EnterpriseAdminAccessGuard, EnterpriseAdminAuditService, EnterpriseAdminUploadService,
    ] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter({ bodyLimit: 4096 }), { logger: false });
    app.setGlobalPrefix('api'); app.useGlobalFilters(new HttpExceptionFilter(module.get(EnterpriseAdminAuditService)));
    registerEnterpriseMultipart(app.getHttpAdapter().getInstance(), config);
    await app.listen(0, '127.0.0.1'); base = await app.getUrl();
    console.info('EAC04 real file HTTP', { base, root, database: new URL(url!).pathname, maxBytes: 64 });
  });
  afterAll(async () => {
    if (!app) return;
    await raw.enterpriseAdminCreationEvent.deleteMany({ where: { OR: [{ operatorId: actor }, { correlationId: { in: correlations } }] } });
    for (const sessionId of sessions) await raw.enterpriseAdminCreationEvent.deleteMany({ where: { detail: { path: ['sessionId'], equals: sessionId } } });
    await raw.enterpriseAdminLicenseUpload.deleteMany({ where: { sessionId: { in: sessions } } });
    await raw.enterpriseAdminUploadSession.deleteMany({ where: { uploaderAdminId: actor } });
    await app.close(); await raw.$disconnect();
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(root).startsWith('eac-batch04-http-')) throw new Error('bad cleanup root');
    await fs.rm(root, { recursive: true });
  });
  function headers(adminId = actor, permissions = [ENTERPRISE_ADMIN_PERMISSION], issuedAt = new Date().toISOString()) {
    const requestId = randomUUID(); correlations.push(requestId);
    const context = Buffer.from(JSON.stringify({ version: 1, adminId, presetRole: 'operator', permissions, requestId, issuedAt })).toString('base64url');
    return { 'content-type': 'application/json', connection: 'close', 'x-internal-caller': 'admin-api', 'x-internal-token': 'eac4-token',
      'x-billing-api-version': '2026-05-16', 'x-admin-context': context, 'x-admin-context-signature': createHmac('sha256', 'eac4-context').update(context).digest('hex') };
  }
  async function req(route: string, body?: Buffer | Record<string, unknown>, auth = headers()) {
    const response = await fetch(`${base}${prefix}/${route}`, { method: body === undefined ? 'GET' : 'POST', headers: auth,
      ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) }) });
    const correlation = response.headers.get('x-request-id'); if (correlation) correlations.push(correlation);
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, bytes, json: response.headers.get('content-type')?.includes('application/json') ? JSON.parse(bytes.toString()) : null, correlation };
  }
  async function session() {
    const response = await req('upload-sessions', {}); expect(response.status).toBe(201);
    sessions.push(response.json.data.id); return response.json.data.id as string;
  }
  function multipart(body: Buffer, filename: string, mime: string, name = 'file', suffix = '') {
    const boundary = 'eac4-boundary';
    const bytes = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`), body,
      Buffer.from(suffix || `\r\n--${boundary}--\r\n`)]);
    return { bytes, auth: { ...headers(), 'content-type': `multipart/form-data; boundary=${boundary}` } };
  }
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  it('review-only operator creates session without customer, trusted actor ownership and configured TTL/capabilities', async () => {
    const id = await session(); const row = await raw.enterpriseAdminUploadSession.findUniqueOrThrow({ where: { id } });
    expect(row.uploaderAdminId).toBe(actor); expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(300000);
    expect((await req('capabilities')).json.data).toMatchObject({ enabled: true, licenseMaxBytes: 64, uploadTtlSeconds: 300 });
    expect((await req('upload-sessions', { uploaderAdminId: 'forged' })).json.code).toBe(E.INVALID_INPUT);
  });
  it.each([
    ['a.jpg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 1])], ['a.jpeg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 1])],
    ['执照.png', 'image/png', png], ['a.pdf', 'application/pdf', Buffer.from('%PDF-1.4')],
  ])('actual upload/read %s has no storage reference leak and private response headers', async (filename, mime, bytes) => {
    const id = await session(), form = multipart(bytes as Buffer, filename as string, mime as string);
    const uploaded = await req(`upload-sessions/${id}/license`, form.bytes, form.auth);
    expect(uploaded.status).toBe(201); expect(uploaded.json.data).toMatchObject({ sessionId: id, size: bytes.length, contentType: mime });
    expect(uploaded.bytes.toString()).not.toMatch(/objectKey|admin-pending|local:\/\/|token/);
    const read = await req(`upload-sessions/${id}/license/${uploaded.json.data.id}/file`);
    expect(read.status).toBe(200); expect(read.bytes).toEqual(bytes);
    expect(read.headers.get('cache-control')).toBe('no-store'); expect(read.headers.get('x-content-type-options')).toBe('nosniff');
    expect(read.headers.get('content-type')).toContain(mime); expect(read.headers.get('content-disposition')).toContain('inline;');
  });
  it.each([
    ['fake.pdf', 'application/pdf', png], ['a.png', 'application/pdf', png], ['a.exe', 'image/png', png],
    ['a.png', 'image/png', Buffer.from('garbage')], ['a.png', 'image/png', Buffer.alloc(0)],
  ])('rejects mismatched/empty file %s and never reserves READY', async (filename, mime, bytes) => {
    const id = await session(), form = multipart(bytes as Buffer, filename as string, mime as string);
    const response = await req(`upload-sessions/${id}/license`, form.bytes, form.auth);
    expect([400, 415]).toContain(response.status); expect(response.json.code).toBe(E.UPLOAD_INVALID);
    expect(await raw.enterpriseAdminLicenseUpload.count({ where: { sessionId: id } })).toBe(0);
  });
  it('exact file limit succeeds, one-byte overflow and parser overflow have stable errors', async () => {
    const id = await session(); const exact = Buffer.concat([png, Buffer.alloc(56)]), okay = multipart(exact, 'a.png', 'image/png');
    expect((await req(`upload-sessions/${id}/license`, okay.bytes, okay.auth)).status).toBe(201);
    for (const bytes of [Buffer.concat([exact, Buffer.alloc(1)])]) {
      const form = multipart(bytes, 'a.png', 'image/png'); const response = await req(`upload-sessions/${id}/license`, form.bytes, form.auth);
      expect(response.status).toBe(413); expect(response.json.code).toBe(E.UPLOAD_INVALID);
    }
    // Fastify rejects oversized Content-Length before reading the body and closes
    // the socket. Flush headers first to observe the actual early HTTP response,
    // avoiding a client reset from blindly writing after the server rejected it.
    const huge = multipart(Buffer.concat([png, Buffer.alloc(1024 * 1024 + 64)]), 'a.png', 'image/png');
    const early = await new Promise<{ status: number; json: any; correlation?: string }>((resolve, reject) => {
      const client = httpRequest(`${base}${prefix}/upload-sessions/${id}/license`, { method: 'POST',
        headers: { ...huge.auth, 'content-length': String(huge.bytes.length) } }, response => {
        const chunks: Buffer[] = []; response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => { client.setTimeout(0); client.destroy(); resolve({ status: response.statusCode!, json: JSON.parse(Buffer.concat(chunks).toString()),
          correlation: response.headers['x-request-id'] as string }); });
      }); client.on('error', reject); client.setTimeout(5000, () => client.destroy(new Error('early rejection timeout'))); client.flushHeaders();
    });
    if (early.correlation) correlations.push(early.correlation);
    expect(early.status).toBe(413); expect(early.json.code).toBe(E.UPLOAD_INVALID);
  });
  it('higher configured limit and embedded non-delimiter boundary bytes use the shared actual parser', async () => {
    config.set('ENTERPRISE_VERIFY_MAX_FILE_BYTES', '128');
    try {
      const id = await session(), bytes = Buffer.concat([png, Buffer.from('--eac4-boundary'), Buffer.alloc(55)]), form = multipart(bytes, 'a.png', 'image/png');
      const upload = await req(`upload-sessions/${id}/license`, form.bytes, form.auth);
      expect(upload.status).toBe(201); expect((await req(`upload-sessions/${id}/license/${upload.json.data.id}/file`)).bytes).toEqual(bytes);
      expect((await req('capabilities')).json.data.licenseMaxBytes).toBe(128);
    } finally { config.set('ENTERPRISE_VERIFY_MAX_FILE_BYTES', '64'); }
  });
  it('strict multipart rejects extra fields, forged actor, duplicate files and wrong field name', async () => {
    const id = await session();
    const extra = '\r\n--eac4-boundary\r\nContent-Disposition: form-data; name="operatorId"\r\n\r\nforged\r\n--eac4-boundary--\r\n';
    const duplicate = '\r\n--eac4-boundary\r\nContent-Disposition: form-data; name="file"; filename="b.png"\r\nContent-Type: image/png\r\n\r\n123\r\n--eac4-boundary--\r\n';
    for (const form of [multipart(png, 'a.png', 'image/png', 'other'), multipart(png, 'a.png', 'image/png', 'file', extra), multipart(png, 'a.png', 'image/png', 'file', duplicate)]) {
      const response = await req(`upload-sessions/${id}/license`, form.bytes, form.auth); expect(response.json.code).toBe(E.UPLOAD_INVALID);
    }
  });
  it('cross-operator and cross-session references fail; missing/tampered object has no key in error', async () => {
    const id = await session(), another = await session(), form = multipart(png, 'a.png', 'image/png');
    const uploaded = await req(`upload-sessions/${id}/license`, form.bytes, form.auth), uploadId = uploaded.json.data.id;
    const otherAuth = headers(`${actor}-other`);
    expect((await req(`upload-sessions/${id}/license/${uploadId}/file`, undefined, otherAuth)).json.code).toBe(E.UPLOAD_INVALID);
    expect((await req(`upload-sessions/${another}/license/${uploadId}/file`)).json.code).toBe(E.UPLOAD_INVALID);
    expect((await req(`upload-sessions/${id}/license`, form.bytes, { ...otherAuth, 'content-type': form.auth['content-type'] })).json.code).toBe(E.UPLOAD_INVALID);
    const row = await raw.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: uploadId } });
    await new ObjectStoreFactory(config).create().putObject({ key: row.objectKey, body: Buffer.concat([png, Buffer.from('tampered')]), contentType: 'image/png' });
    const failed = await req(`upload-sessions/${id}/license/${uploadId}/file`); expect(failed.json.code).toBe(E.UPLOAD_UNAVAILABLE);
    expect(failed.bytes.toString()).not.toContain(row.objectKey);
  });
  it('closure stops new session/upload but keeps owned unexpired file read available', async () => {
    const id = await session(), form = multipart(png, 'a.png', 'image/png'), uploaded = await req(`upload-sessions/${id}/license`, form.bytes, form.auth);
    config.set('ENTERPRISE_ADMIN_CREATION_ENABLED', 'false');
    try {
      expect((await req('upload-sessions', {})).json.code).toBe(E.DISABLED);
      expect((await req(`upload-sessions/${id}/license`, form.bytes, form.auth)).json.code).toBe(E.DISABLED);
      expect((await req(`upload-sessions/${id}/license/${uploaded.json.data.id}/file`)).status).toBe(200);
    } finally { config.set('ENTERPRISE_ADMIN_CREATION_ENABLED', 'true'); }
  });
  it('unregistered lookup creates a minimal rejection event, with stable trusted correlation and no phone', async () => {
    const auth = headers(); const response = await req('owner-lookup', { phone: '13800138000' }, auth);
    expect(response.status).toBe(201); expect(response.json.data.reasonCode).toBe(E.USER_NOT_FOUND);
    const event = await raw.enterpriseAdminCreationEvent.findFirstOrThrow({ where: { correlationId: response.correlation!, action: 'LOOKUP_REJECTED' } });
    expect(event).toMatchObject({ operatorType: 'ADMIN', operatorId: actor, requestId: null, errorCode: E.USER_NOT_FOUND });
    expect(JSON.stringify(event)).not.toContain('13800138000');
  });
  it('permission/caller/token/expired or forged signature rejection is persistent and never trusts forged actor', async () => {
    const bad = [headers(actor, []), { ...headers(), 'x-internal-caller': 'billing-api', 'x-internal-token': 'eac4-billing-token' },
      { ...headers(), 'x-internal-token': 'bad' }, { ...headers('forged-operator'), 'x-admin-context-signature': '0'.repeat(64) }, headers('forged-operator', [ENTERPRISE_ADMIN_PERMISSION], '2000-01-01T00:00:00Z')];
    for (const [index, auth] of bad.entries()) {
      const response = await req('upload-sessions', {}, auth); expect([401, 403]).toContain(response.status);
      const event = await raw.enterpriseAdminCreationEvent.findFirstOrThrow({ where: { correlationId: response.correlation!, action: 'ACCESS_REJECTED' } });
      expect(event.operatorType).toBe(index === 0 ? 'ADMIN' : 'SYSTEM'); expect(event.operatorId).toBe(index === 0 ? actor : null);
      expect(JSON.stringify(event)).not.toContain('forged-operator');
    }
  });
  it('database inability to persist attempt audit returns unavailable without pretending the rejection was recorded', async () => {
    await raw.$executeRawUnsafe("CREATE FUNCTION eac4_http_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'eac4 unavailable'; END $$");
    await raw.$executeRawUnsafe('CREATE TRIGGER eac4_http_audit_fail_trigger BEFORE INSERT ON enterprise_admin_creation_events FOR EACH ROW EXECUTE FUNCTION eac4_http_audit_fail()');
    try {
      const response = await req('owner-lookup', { phone: '13800138000' }); expect(response.status).toBe(503); expect(response.json.code).toBe(E.AUDIT_UNAVAILABLE);
    } finally { await raw.$executeRawUnsafe('DROP TRIGGER eac4_http_audit_fail_trigger ON enterprise_admin_creation_events'); await raw.$executeRawUnsafe('DROP FUNCTION eac4_http_audit_fail()'); }
  });
});
