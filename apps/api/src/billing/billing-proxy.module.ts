import { Module } from '@nestjs/common';
import { BillingClientModule } from './billing-client.module';
import { BillingProxyController } from './billing-proxy.controller';
import { InvoiceProxyController } from './invoice-proxy.controller';

@Module({
  imports: [BillingClientModule],
  controllers: [BillingProxyController, InvoiceProxyController],
})
export class BillingProxyModule {}
