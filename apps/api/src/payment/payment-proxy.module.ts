import { Module } from '@nestjs/common';
import { BillingClientModule } from '../billing/billing-client.module';
import { VerificationModule } from '../verification/verification.module';
import { PaymentProxyController } from './payment-proxy.controller';

@Module({
  imports: [BillingClientModule, VerificationModule],
  controllers: [PaymentProxyController],
})
export class PaymentProxyModule {}
