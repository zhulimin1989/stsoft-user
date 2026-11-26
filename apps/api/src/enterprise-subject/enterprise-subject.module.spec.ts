import { Test } from '@nestjs/testing';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EnterpriseSubjectModule } from './enterprise-subject.module';
import { EnterpriseSubjectClaimService } from './enterprise-subject-claim.service';
import { VerificationModule } from '../verification/verification.module';
import { VerificationService } from '../verification/verification.service';
import { TenantModule } from '../tenant/tenant.module';
import { TenantRepository } from '../tenant/tenant.repository';
import { RateLimitModule } from '../common/rate-limit/rate-limit.module';
import { RedisModule } from '../redis/redis.module';
import { RedisService } from '../redis/redis.service';

it('production modules inject one shared subject provider into verification and transfer without a cycle', async () => {
  const module = await Test.createTestingModule({ imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, ignoreEnvVars: true }),
    RedisModule, RateLimitModule, EnterpriseSubjectModule, VerificationModule, TenantModule] })
    .overrideProvider(RedisService).useValue({})
    .overrideProvider(ConfigService).useValue(new ConfigService({ DATABASE_URL: process.env.USER_DB_TEST_URL,
      EMAIL_PHONE_ENCRYPTION_KEY: '11'.repeat(32), PHONE_LOOKUP_HMAC_KEY: '22'.repeat(32),
      ENTERPRISE_USCC_HMAC_KEY: '33'.repeat(32), ENTERPRISE_SUBJECT_CLAIMS_ENABLED: 'false',
      ENTERPRISE_PROVISIONING_WORKER_ENABLED: 'false' })).compile();
  try {
    const subject = module.get(EnterpriseSubjectClaimService);
    expect((module.get(VerificationService) as any).subjects).toBe(subject);
    expect((module.get(TenantRepository) as any).subjects).toBe(subject);
  } finally { await module.close(); }
});
