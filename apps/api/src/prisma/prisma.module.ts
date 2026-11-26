import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { CryptoService } from '../common/security/crypto.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';

@Global()
@Module({
  providers: [PrismaService, CryptoService, PhoneLookupService],
  exports: [PrismaService, CryptoService, PhoneLookupService],
})
export class PrismaModule {}
