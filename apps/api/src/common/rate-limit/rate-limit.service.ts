import { HttpException, Injectable } from '@nestjs/common';
import { ErrorCode } from '@ruidong/shared';
import { RedisService } from '../../redis/redis.service';

// Redis Lua：原子递增 + 首次设置过期。固定窗口计数限流。
const RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return current
`;

/**
 * 通用固定窗口限流（Redis 计数）。原为 AuthController 私有方法，抽出供 Auth / Verification 等共享：
 * 既消除多处重复的 Lua，又便于在 IP 维度之外叠加账号 / 用户 / 目标等维度（防换 IP 绕过单一维度）。
 */
@Injectable()
export class RateLimitService {
  constructor(private readonly redis: RedisService) {}

  /**
   * 命中一次并校验窗口内是否超限，超限抛 429。
   * @param key 业务前缀（如 'auth:login'）
   * @param dimension 维度值（IP / 规范化账号 / userId / 目标手机号等）
   * @param limit 窗口内最大次数
   * @param windowSeconds 窗口时长（秒）
   * @param retryAfter 返回给客户端的建议重试秒数（默认 60）
   */
  async hit(
    key: string,
    dimension: string,
    limit: number,
    windowSeconds: number,
    retryAfter = 60,
  ): Promise<void> {
    const redisKey = `rl:${key}:${dimension}`;
    const current = (await this.redis.eval(
      RATE_LIMIT_LUA,
      1,
      redisKey,
      String(windowSeconds),
    )) as number;
    if (current > limit) {
      throw new HttpException(
        { code: ErrorCode.RATE_LIMIT_EXCEEDED, message: '请求过于频繁，请稍后再试', data: null, retryAfter },
        429,
      );
    }
  }
}
