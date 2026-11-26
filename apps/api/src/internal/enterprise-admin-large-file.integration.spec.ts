import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@prisma/client';
import { randomUUID, createHmac } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { ENTERPRISE_ADMIN_PERMISSION } from '@ruidong/shared';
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
db('EAC07 independently booted large file HTTP', () => {
  it('5 MiB configuration accepts an actual file above the original 4 MiB global limit', async () => {
    if (!/test/i.test(new URL(url!).pathname)) throw new Error('dedicated test database required');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'eac-batch04-large-')), actor = `eac4-large-${randomUUID().slice(0, 8)}`;
    const config = new ConfigService({ DATABASE_URL: url, EMAIL_PHONE_ENCRYPTION_KEY: '11'.repeat(32), PHONE_LOOKUP_HMAC_KEY: '22'.repeat(32),
      ENTERPRISE_USCC_HMAC_KEY: '33'.repeat(32), ENTERPRISE_SUBJECT_CLAIMS_ENABLED: 'true', ENTERPRISE_SUBJECT_CLAIMS_READY: 'true',
      ENTERPRISE_ADMIN_CREATION_ENABLED: 'true', PLATFORM_REGION: 'domestic', AUTH_PROVIDER: 'authing',
      ENTERPRISE_VERIFY_STORAGE_PROVIDER: 'local', ENTERPRISE_VERIFY_STORAGE_LOCAL_ROOT: root, ENTERPRISE_VERIFY_MAX_FILE_BYTES: String(5 * 1024 * 1024),
      ADMIN_TO_USER_TOKEN: 'eac4-token', ADMIN_TO_USER_CONTEXT_SECRET: 'eac4-context' });
    const prisma = new PrismaService(config, new CryptoService(config)), raw = new PrismaClient({ datasources: { db: { url } } });
    const module = await Test.createTestingModule({ controllers: [EnterpriseAdminCreationInternalController], providers: [
      { provide: ConfigService, useValue: config }, { provide: PrismaService, useValue: prisma }, { provide: CryptoService, useValue: new CryptoService(config) },
      { provide: ENTERPRISE_VERIFY_PROVIDER, useValue: { ready: true, verifyEnterprise: jest.fn().mockResolvedValue({ outcome: 'consistent' }) } },
      { provide: BillingEnterpriseAccountClient, useValue: {} }, ObjectStoreFactory, PhoneLookupService, EnterpriseSubjectKeyService,
      EnterpriseSubjectClaimService, EnterpriseOwnerEligibilityService, RuntimeConfigService, EnterpriseAdminCreationInternalService,
      InternalTokenGuard, ForwardedAdminPermissionGuard, EnterpriseAdminAccessGuard, EnterpriseAdminAuditService, EnterpriseAdminUploadService,
    ] }).compile();
    const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter({ bodyLimit: 4 * 1024 * 1024, forceCloseConnections: true }), { logger: false });
    app.setGlobalPrefix('api'); app.useGlobalFilters(new HttpExceptionFilter(module.get(EnterpriseAdminAuditService)));
    registerEnterpriseMultipart(app.getHttpAdapter().getInstance(), config);
    const encoded = Buffer.from(JSON.stringify({ version: 1, adminId: actor, permissions: [ENTERPRISE_ADMIN_PERMISSION], requestId: randomUUID(), issuedAt: new Date().toISOString() })).toString('base64url');
    const headers = { connection: 'close', 'content-type': 'application/json', 'x-internal-caller': 'admin-api', 'x-internal-token': 'eac4-token',
      'x-billing-api-version': '2026-05-16', 'x-admin-context': encoded, 'x-admin-context-signature': createHmac('sha256', 'eac4-context').update(encoded).digest('hex') };
    try {
      await app.listen(0, '127.0.0.1'); const base = `${await app.getUrl()}/api/internal/user/admin/enterprise-admin-creations`;
      const sessionResponse = await fetch(`${base}/upload-sessions`, { method: 'POST', headers, body: '{}' }); expect(sessionResponse.status).toBe(201);
      const session = (await sessionResponse.json() as any).data;
      const body = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(4 * 1024 * 1024)]);
      const form = Buffer.concat([Buffer.from('--large\r\nContent-Disposition: form-data; name="file"; filename="large.png"\r\nContent-Type: image/png\r\n\r\n'), body, Buffer.from('\r\n--large--\r\n')]);
      const response = await fetch(`${base}/upload-sessions/${session.id}/license`, { method: 'POST', headers: { ...headers, 'content-type': 'multipart/form-data; boundary=large' }, body: new Uint8Array(form) });
      expect(response.status).toBe(201); const data = (await response.json() as any).data; expect(data.size).toBe(body.length);
      const record = await raw.enterpriseAdminLicenseUpload.findUniqueOrThrow({ where: { id: data.id } });
      const stored = await new ObjectStoreFactory(config).create().readObject(record.objectKey);
      expect(stored.length).toBe(body.length); expect(stored.equals(body)).toBe(true);
      console.info('EAC04 large actual file proof', { bytes: body.length, maxBytes: 5 * 1024 * 1024, status: response.status });
    } finally {
      await raw.enterpriseAdminCreationEvent.deleteMany({ where: { operatorId: actor } });
      await raw.enterpriseAdminLicenseUpload.deleteMany({ where: { session: { uploaderAdminId: actor } } });
      await raw.enterpriseAdminUploadSession.deleteMany({ where: { uploaderAdminId: actor } });
      await app.close(); await raw.$disconnect();
      if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(root).startsWith('eac-batch04-large-')) throw new Error('invalid cleanup root');
      await fs.rm(root, { recursive: true });
    }
  }, 20000);
});
