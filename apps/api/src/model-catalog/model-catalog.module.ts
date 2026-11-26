import { Module } from '@nestjs/common';
import { BillingClientModule } from '../billing/billing-client.module';
import { ModelCatalogController } from './model-catalog.controller';
import { ModelCatalogService } from './model-catalog.service';

@Module({
  imports: [BillingClientModule],
  controllers: [ModelCatalogController],
  providers: [ModelCatalogService],
  exports: [ModelCatalogService],
})
export class ModelCatalogModule {}
