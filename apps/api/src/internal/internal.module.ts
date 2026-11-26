import { Module } from '@nestjs/common';
import { EnterpriseAdminResourcesModule } from '../enterprise-admin/enterprise-admin-resources.module';
import { EnterpriseAdminAccessGuard } from './enterprise-admin-access.guard';
import { EnterpriseAdminAdmissionService } from './enterprise-admin-admission.service';
import { EnterpriseAdminRecoveryService } from './enterprise-admin-recovery.service';
import { EnterpriseSubjectModule } from '../enterprise-subject/enterprise-subject.module';
import { EnterpriseAdminCreationInternalController } from './enterprise-admin-creation-internal.controller';
import { EnterpriseAdminCreationInternalService } from './enterprise-admin-creation-internal.service';
import { ApiKeyModule } from '../apikey/apikey.module';
import { BillingClientModule } from '../billing/billing-client.module';
import { RuntimeConfigModule } from '../runtime-config/runtime-config.module';
import { VerificationModule } from '../verification/verification.module';
import { ForwardedAdminPermissionGuard } from './forwarded-admin-permission.guard';
import { InternalTokenGuard } from './internal-token.guard';
import { UserAdminInternalController } from './user-admin-internal.controller';
import { UserAdminInternalService } from './user-admin-internal.service';
import { UserMirrorOutboxModule } from './user-mirror-outbox.module';
import { AnnouncementModule } from '../announcements/announcement.module';

@Module({
  imports: [
    RuntimeConfigModule,
    VerificationModule,
    ApiKeyModule,
    BillingClientModule,
    EnterpriseSubjectModule,
    EnterpriseAdminResourcesModule,
    UserMirrorOutboxModule,
    AnnouncementModule,
  ],
  controllers: [UserAdminInternalController, EnterpriseAdminCreationInternalController],
  providers: [
    InternalTokenGuard,
    EnterpriseAdminAccessGuard,
    EnterpriseAdminAdmissionService,
    EnterpriseAdminRecoveryService,
    EnterpriseAdminCreationInternalService,
    ForwardedAdminPermissionGuard,
    UserAdminInternalService,
  ],
})
export class InternalModule {}
