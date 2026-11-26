import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { SentryModule, SentryGlobalFilter } from '@sentry/nestjs/setup';
import { HealthController } from './health.controller';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { RateLimitModule } from './common/rate-limit/rate-limit.module';
import { AuthModule } from './auth/auth.module';
import { UserModule } from './user/user.module';
import { BillingProxyModule } from './billing/billing-proxy.module';
import { VerificationModule } from './verification/verification.module';
import { InternalModule } from './internal/internal.module';
import { PaymentProxyModule } from './payment/payment-proxy.module';
import { ApiKeyModule } from './apikey/apikey.module';
import { MemberModule } from './member/member.module';
import { TenantModule } from './tenant/tenant.module';
import { IntegrationModule } from './integration/integration.module';
import { MetricsModule } from './metrics/metrics.module';
import { ModelCatalogModule } from './model-catalog/model-catalog.module';
import { TicketsModule } from './tickets/tickets.module';
import { TokenPlanModule } from './token-plan/token-plan.module';
import { AnnouncementModule } from './announcements/announcement.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { EnterpriseAdminResourcesModule } from './enterprise-admin/enterprise-admin-resources.module';
import { createLoggerConfig } from './common/logger/logger.config';

@Module({
  imports: [
    // Sentry integration. The actual init() call lives in instrument.ts
    // and runs before any Nest module is imported. SentryModule just
    // registers the DI plumbing so we can @InjectSentry etc. if needed.
    SentryModule.forRoot(),
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../../../.env', '/app/.env'],
    }),
    LoggerModule.forRoot(createLoggerConfig()),
    EventEmitterModule.forRoot(),
    PrismaModule,
    RedisModule,
    RateLimitModule,
    AuthModule,
    UserModule,
    BillingProxyModule,
    PaymentProxyModule,
    VerificationModule,
    InternalModule,
    EnterpriseAdminResourcesModule,
    ApiKeyModule,
    MemberModule,
    TenantModule,
    IntegrationModule,
    MetricsModule,
    ModelCatalogModule,
    TicketsModule,
    TokenPlanModule,
    AnnouncementModule,
  ],
  controllers: [HealthController],
  providers: [
    // Sentry filter MUST come before HttpExceptionFilter — it needs to
    // observe uncaught exceptions before the app's own filter rewrites
    // them into ApiResponse envelopes. Nest evaluates APP_FILTER providers
    // in registration order (last registered = innermost = runs first).
    {
      provide: APP_FILTER,
      useClass: SentryGlobalFilter,
    },
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
  ],
})
export class AppModule {}
