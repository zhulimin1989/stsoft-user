import { Module } from '@nestjs/common';
import { BillingClientModule } from '../billing/billing-client.module';
import { TicketsService } from './tickets.service';
import { TicketsUserController } from './tickets-user.controller';

@Module({
  imports: [
    BillingClientModule,
  ],
  controllers: [TicketsUserController],
  providers: [TicketsService],
  exports: [TicketsService],
})
export class TicketsModule {}
