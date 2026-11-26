import { Module } from '@nestjs/common';
import { UserController } from './user.controller';
import { UserService } from './user.service';
import { UserRepository } from './user.repository';
import { AuthModule } from '../auth/auth.module';
import { RuntimeConfigModule } from '../runtime-config/runtime-config.module';
import { BillingClientModule } from '../billing/billing-client.module';
import { TenantModule } from '../tenant/tenant.module';
import { UserMirrorOutboxModule } from '../internal/user-mirror-outbox.module';

@Module({
  imports: [
    AuthModule,
    RuntimeConfigModule,
    BillingClientModule,
    TenantModule,
    UserMirrorOutboxModule,
  ],
  controllers: [UserController],
  providers: [UserService, UserRepository],
})
export class UserModule {}
