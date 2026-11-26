import { Module } from '@nestjs/common';
import { TenantModule } from '../tenant/tenant.module';
import { TokenPlanController } from './token-plan.controller';

@Module({
  imports: [TenantModule],
  controllers: [TokenPlanController],
})
export class TokenPlanModule {}
