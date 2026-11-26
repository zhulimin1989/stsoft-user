import { Test } from '@nestjs/testing';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PinoLogger } from 'nestjs-pino';
import { RedisModule } from '../redis/redis.module';
import { RedisService } from '../redis/redis.service';
import { RateLimitModule } from '../common/rate-limit/rate-limit.module';
import { InternalModule } from '../internal/internal.module';
import { EnterpriseAdminResourcesModule } from './enterprise-admin-resources.module';
import { EnterpriseAdminUploadService } from './enterprise-admin-upload.service';
import { EnterpriseAdminAuditService } from './enterprise-admin-audit.service';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { EnterpriseAdminAccessGuard } from '../internal/enterprise-admin-access.guard';
import { createLoggerConfig } from '../common/logger/logger.config';
import { buildSentryOptions } from '../instrument';
import { EnterpriseAdminCompletionService } from './enterprise-admin-completion.service';
import { EnterpriseAdminAdmissionService } from '../internal/enterprise-admin-admission.service';
import { EnterpriseAdminCreationInternalController } from '../internal/enterprise-admin-creation-internal.controller';
import { EnterpriseProvisioningService } from '../verification/enterprise-provisioning.service';
import { EnterpriseAdminRecoveryPolicyService } from './enterprise-admin-recovery-policy.service';
import { EnterpriseAdminRecoveryService } from '../internal/enterprise-admin-recovery.service';

it('production module graph injects the same audit provider into the HTTP guard, filter and file service', async () => {
  const module = await Test.createTestingModule({ imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, ignoreEnvVars: true }),
    RedisModule, RateLimitModule, InternalModule, EnterpriseAdminResourcesModule], providers: [HttpExceptionFilter] })
    .overrideProvider(RedisService).useValue({}).overrideProvider(ConfigService).useValue(new ConfigService({ DATABASE_URL: process.env.USER_DB_TEST_URL,
      EMAIL_PHONE_ENCRYPTION_KEY: '11'.repeat(32), PHONE_LOOKUP_HMAC_KEY: '22'.repeat(32), ENTERPRISE_USCC_HMAC_KEY: '33'.repeat(32),
      ENTERPRISE_ADMIN_CLEANUP_ENABLED: 'false', ENTERPRISE_PROVISIONING_WORKER_ENABLED: 'false' })).compile();
  try {
    const audit = module.get(EnterpriseAdminAuditService);
    expect((module.get(HttpExceptionFilter) as any).audit).toBe(audit);
    expect((module.get(EnterpriseAdminAccessGuard) as any).audit).toBe(audit);
    expect((module.get(EnterpriseAdminUploadService) as any).audit).toBe(audit);
    const completion = module.get(EnterpriseAdminCompletionService);
    expect((module.get(EnterpriseProvisioningService) as any).completion).toBe(completion);
    expect((module.get(EnterpriseProvisioningService) as any).adminAudit).toBe(audit);
    expect((module.get(EnterpriseAdminAdmissionService) as any).completion).toBe(completion);
    expect((module.get(EnterpriseAdminCreationInternalController) as any).admission).toBe(module.get(EnterpriseAdminAdmissionService));
    expect((module.get(EnterpriseAdminCreationInternalController) as any).completion).toBe(completion);
    const policy = module.get(EnterpriseAdminRecoveryPolicyService);
    expect((completion as any).recoveryPolicy).toBe(policy);
    expect((module.get(EnterpriseProvisioningService) as any).recoveryPolicy).toBe(policy);
    expect((module.get(EnterpriseAdminRecoveryService) as any).policy).toBe(policy);
    expect((module.get(EnterpriseAdminCreationInternalController) as any).recovery).toBe(module.get(EnterpriseAdminRecoveryService));
    expect((module.get(EnterpriseAdminCreationInternalController) as any).verification).toBeDefined();
  } finally { await module.close(); }
});
it('actual Pino redaction removes token, signed context and phones, and prevents raw phone request IDs in this namespace', () => {
  const options = createLoggerConfig().pinoHttp as any;
  const id = options.genReqId({ url: '/api/internal/user/admin/enterprise-admin-creations/check', headers: { 'x-request-id': '13800138000' } });
  expect(id).toMatch(/^[0-9a-f-]{36}$/); expect(id).not.toContain('13800138000');
  expect(options.serializers.req({ id, method: 'POST', url: '/api/internal/user/admin/enterprise-admin-creations/check?phone=13800138000' }).url).not.toContain('13800138000');
  expect(options.serializers.req({ id, method: 'GET', url: '/api/internal/user/admin/enterprise-admin-creations/upload-sessions/13800138000/license/13900139000/file' }).url).not.toMatch(/13800138000|13900139000/);
  let output = '';
  const logger = new PinoLogger({ pinoHttp: [{ redact: options.redact }, { write: (chunk: string) => { output += chunk; } }] });
  logger.info({ req: { headers: { 'x-internal-token': 'fixture-secret-token', 'x-admin-context': 'signed-sensitive-context', 'x-admin-context-signature': 'private-signature' },
    body: { phone: '13800138000', ownerPhone: '13900139000', enterpriseVerificationProof: 'private-enterprise-proof', password: 'private-password' } } });
  expect(output).not.toMatch(/13800138000|13900139000|fixture-secret-token|signed-sensitive-context|private-signature|private-enterprise-proof|private-password/);
});
it('Sentry hooks retain errors/trace IDs while stripping private request, breadcrumbs, span data and locals for this namespace', () => {
  const options = buildSentryOptions({ SENTRY_DSN: 'https://fixture@fixture.invalid/1' })!;
  const event = { request: { url: 'https://fixture.invalid/api/internal/user/admin/enterprise-admin-creations/check?phone=13800138000', method: 'POST',
    data: 'private-license-bytes', headers: { 'x-internal-token': 'private-token' } }, breadcrumbs: [{ data: { objectKey: 'private-object-key' } }],
    extra: { body: 'private-extra' }, contexts: { trace: { trace_id: 'a'.repeat(32) } },
    exception: { values: [{ value: 'private-exception-13800138000', stacktrace: { frames: [{ vars: { key: 'private-local' } }] } }] } };
  const result = (options.beforeSend as Function)(event, {});
  expect(JSON.stringify(result)).not.toMatch(/13800138000|private-license|private-token|private-object|private-extra|private-local|private-exception/);
  expect(result.contexts.trace.trace_id).toBe('a'.repeat(32));
  const transaction = (options.beforeSendTransaction as Function)({ ...event, spans: [{ data: { body: 'private-span' } }] }, {});
  expect(JSON.stringify(transaction)).not.toContain('private-span');
});
