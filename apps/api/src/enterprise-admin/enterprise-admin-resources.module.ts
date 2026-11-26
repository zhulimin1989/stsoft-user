import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { EnterpriseVerifyModule } from '../enterprise-verify/enterprise-verify.module';
import { EnterpriseSubjectModule } from '../enterprise-subject/enterprise-subject.module';
import { BillingClientModule } from '../billing/billing-client.module';
import { EnterpriseAdminCompletionService } from './enterprise-admin-completion.service';
import { EnterpriseAdminRecoveryPolicyService } from './enterprise-admin-recovery-policy.service';
import { EnterpriseAdminAuditService } from './enterprise-admin-audit.service';
import { EnterpriseAdminUploadService } from './enterprise-admin-upload.service';
import { EnterpriseAdminCleanupWorker } from './enterprise-admin-cleanup.worker';

@Module({ imports: [ConfigModule, PrismaModule, EnterpriseVerifyModule, EnterpriseSubjectModule, BillingClientModule],
  providers: [EnterpriseAdminAuditService, EnterpriseAdminUploadService, EnterpriseAdminCleanupWorker, EnterpriseAdminRecoveryPolicyService, EnterpriseAdminCompletionService],
  exports: [EnterpriseAdminAuditService, EnterpriseAdminUploadService, EnterpriseAdminCompletionService, EnterpriseAdminRecoveryPolicyService] })
export class EnterpriseAdminResourcesModule {}
