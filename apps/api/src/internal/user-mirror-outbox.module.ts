import { Module } from '@nestjs/common';
import { BillingClientModule } from '../billing/billing-client.module';
import { UserMirrorOutboxService } from './user-mirror-outbox.service';

@Module({
  imports: [BillingClientModule],
  providers: [UserMirrorOutboxService],
  exports: [UserMirrorOutboxService],
})
export class UserMirrorOutboxModule {}
