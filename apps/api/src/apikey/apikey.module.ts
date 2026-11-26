import { Module } from '@nestjs/common';
import { ApiKeyController, ApiPlatformApiKeyController, TokenPlanApiKeyController } from './apikey.controller';
import { ApiKeyService } from './apikey.service';
import { ApiKeyRepository } from './apikey.repository';
import { ApiKeyProvisioningOutboxService } from './apikey-provisioning-outbox.service';
import { BillingClientModule } from '../billing/billing-client.module';
import { TenantModule } from '../tenant/tenant.module';
import { VerificationModule } from '../verification/verification.module';

@Module({
  imports: [BillingClientModule, TenantModule, VerificationModule],
  controllers: [ApiKeyController, ApiPlatformApiKeyController, TokenPlanApiKeyController],
  providers: [ApiKeyService, ApiKeyRepository, ApiKeyProvisioningOutboxService],
  exports: [ApiKeyService, ApiKeyRepository, ApiKeyProvisioningOutboxService],
})
export class ApiKeyModule {}
