import { Module } from '@nestjs/common';
import { BillingClientModule } from '../billing/billing-client.module';
import { AnnouncementAudienceService } from './announcement-audience.service';
import { AnnouncementEvents } from './announcement-events.service';
import { AnnouncementController } from './announcement.controller';
import { AnnouncementService } from './announcement.service';

@Module({
  imports: [BillingClientModule],
  controllers: [AnnouncementController],
  providers: [
    AnnouncementService,
    AnnouncementAudienceService,
    AnnouncementEvents,
  ],
  exports: [AnnouncementService],
})
export class AnnouncementModule {}
