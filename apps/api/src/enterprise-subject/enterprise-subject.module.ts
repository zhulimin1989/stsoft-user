import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { BillingClientModule } from '../billing/billing-client.module';
import { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';
import { EnterpriseSubjectClaimService } from './enterprise-subject-claim.service';
import { EnterpriseOwnerEligibilityService } from './enterprise-owner-eligibility.service';

@Module({ imports: [PrismaModule, BillingClientModule],
  providers: [EnterpriseSubjectKeyService, EnterpriseSubjectClaimService, EnterpriseOwnerEligibilityService],
  exports: [EnterpriseSubjectKeyService, EnterpriseSubjectClaimService, EnterpriseOwnerEligibilityService] })
export class EnterpriseSubjectModule {}
