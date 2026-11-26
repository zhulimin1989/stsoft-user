import { Module } from '@nestjs/common';
import { EnterpriseSubjectModule } from '../enterprise-subject/enterprise-subject.module';
import { BillingClientModule } from '../billing/billing-client.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RuntimeConfigModule } from '../runtime-config/runtime-config.module';
import { TenantController } from './tenant.controller';
import { TenantRepository } from './tenant.repository';
import { TenantService } from './tenant.service';
import { WorkspaceMirrorOutboxService } from './workspace-mirror-outbox.service';

@Module({
  imports: [PrismaModule, BillingClientModule, RuntimeConfigModule, EnterpriseSubjectModule],
  controllers: [TenantController],
  providers: [TenantService, TenantRepository, WorkspaceMirrorOutboxService],
  exports: [TenantService, TenantRepository],
})
export class TenantModule {}
