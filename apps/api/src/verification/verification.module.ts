import { Module } from '@nestjs/common';
import { VerificationController } from './verification.controller';
import { VerificationService } from './verification.service';
import { AliyunVerifyService } from './aliyun-verify.service';
import { AliyunEnterpriseVerifyProvider } from './aliyun-enterprise-verify.provider';
import { EnterpriseProvisioningService } from './enterprise-provisioning.service';
import { EnterpriseProvisioningOutboxService } from './enterprise-provisioning-outbox.service';
import { ENTERPRISE_VERIFY_PROVIDER } from './enterprise-verify.provider';
import { RuntimeConfigModule } from '../runtime-config/runtime-config.module';
import { EnterpriseVerifyModule } from '../enterprise-verify/enterprise-verify.module';
import { BillingClientModule } from '../billing/billing-client.module';
import { EnterpriseSubjectModule } from '../enterprise-subject/enterprise-subject.module';
import { EnterpriseAdminResourcesModule } from '../enterprise-admin/enterprise-admin-resources.module';

@Module({
  imports: [
    RuntimeConfigModule, // assertCanPurchase 按 provider 区分实名，需读 getAuthProvider
    EnterpriseVerifyModule, // 营业执照对象存储 + 文件服务
    BillingClientModule, // 企业账户 provisioning 调 billing internal
    EnterpriseSubjectModule,
    EnterpriseAdminResourcesModule,
  ],
  controllers: [VerificationController],
  providers: [
    VerificationService,
    AliyunVerifyService,
    AliyunEnterpriseVerifyProvider,
    EnterpriseProvisioningService,
    EnterpriseProvisioningOutboxService,
    // provider 接口注入令牌（真实=阿里云 EntElementVerifyV2，支持 mock）。
    { provide: ENTERPRISE_VERIFY_PROVIDER, useExisting: AliyunEnterpriseVerifyProvider },
    // 供 outbox worker 惰性解析（避免与 outbox 构造期循环依赖）。
    { provide: 'ENTERPRISE_PROVISIONING_SERVICE', useExisting: EnterpriseProvisioningService },
  ],
  exports: [VerificationService, EnterpriseSubjectModule, EnterpriseProvisioningOutboxService,
    AliyunEnterpriseVerifyProvider, ENTERPRISE_VERIFY_PROVIDER],
})
export class VerificationModule {}
