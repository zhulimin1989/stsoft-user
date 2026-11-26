import { Global, Module } from '@nestjs/common';
import { RateLimitService } from './rate-limit.service';

// 全局：RedisModule 已是 @Global，RateLimitService 可被任意模块注入（Auth / Verification 等）。
@Global()
@Module({
  providers: [RateLimitService],
  exports: [RateLimitService],
})
export class RateLimitModule {}
