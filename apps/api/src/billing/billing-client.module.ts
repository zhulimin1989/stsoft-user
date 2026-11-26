import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BillingInternalClient } from './billing-internal.client';
import { BillingPortalClient } from './billing-portal.client';
import {
  BillingEnterpriseAccountClient,
  BillingProvisioningClient,
} from './billing-provisioning.client';
import { BillingUsageClient } from './billing-usage.client';
import { BillingAccountClient } from './billing-account.client';

@Module({
  imports: [ConfigModule],
  providers: [
    BillingInternalClient,
    BillingPortalClient,
    BillingProvisioningClient,
    BillingEnterpriseAccountClient,
    BillingUsageClient,
    BillingAccountClient,
  ],
  exports: [
    BillingInternalClient,
    BillingPortalClient,
    BillingProvisioningClient,
    BillingEnterpriseAccountClient,
    BillingUsageClient,
    BillingAccountClient,
  ],
})
export class BillingClientModule {}
