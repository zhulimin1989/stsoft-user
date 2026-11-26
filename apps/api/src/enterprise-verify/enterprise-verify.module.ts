import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EnterpriseVerificationFileService } from './enterprise-verification-file.service';
import { ObjectStoreFactory } from './object-store/object-store.factory';

/**
 * 企业实名对象存储 + 营业执照文件子系统（独立 ENTERPRISE_VERIFY_* 配置，不复用发票/gateway 桶）。
 */
@Module({
  imports: [ConfigModule],
  providers: [ObjectStoreFactory, EnterpriseVerificationFileService],
  exports: [ObjectStoreFactory, EnterpriseVerificationFileService],
})
export class EnterpriseVerifyModule {}
