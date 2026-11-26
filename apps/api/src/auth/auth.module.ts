import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { Auth0AccountLinkPolicyService } from './auth0-account-link-policy.service';
import { Auth0ManagementService } from './auth0-management.service';
import { Auth0VerifierService } from './auth0-verifier.service';
import { LogtoService } from './logto.service';
import { CaptchaService } from './aliyun-captcha.service';
import { JwtStrategy } from './jwt.strategy';
import { OnboardingProvisioningOutboxService } from './onboarding-provisioning-outbox.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { BillingClientModule } from '../billing/billing-client.module';
import { BillingProvisioningClient } from '../billing/billing-provisioning.client';
import { RuntimeConfigModule } from '../runtime-config/runtime-config.module';
import { TenantModule } from '../tenant/tenant.module';
import { ACCESS_TOKEN_EXPIRY } from '@ruidong/shared';
import { SsoBrokerController } from './sso-broker.controller';
import { SsoBrokerService } from './sso-broker.service';

@Module({
  imports: [
    PassportModule,
    BillingClientModule,
    RuntimeConfigModule,
    TenantModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        signOptions: { expiresIn: ACCESS_TOKEN_EXPIRY },
      }),
    }),
  ],
  controllers: [AuthController, SsoBrokerController],
  providers: [
    AuthService,
    SsoBrokerService,
    Auth0AccountLinkPolicyService,
    Auth0ManagementService,
    Auth0VerifierService,
    LogtoService,
    CaptchaService,
    JwtStrategy,
    OnboardingProvisioningOutboxService,
    { provide: 'REFERRALS_SERVICE', useExisting: BillingProvisioningClient },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [
    AuthService,
    SsoBrokerService,
    Auth0ManagementService,
    Auth0VerifierService,
    LogtoService,
    OnboardingProvisioningOutboxService,
  ],
})
export class AuthModule {}
