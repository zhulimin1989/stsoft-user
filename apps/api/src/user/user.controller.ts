import {
  Controller,
  Get,
  Patch,
  Post,
  Body,
  Query,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { UserService } from './user.service';
import { RedisService } from '../redis/redis.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CurrentTenantId } from '../common/decorators/current-tenant.decorator';
import {
  ApiResponse,
  User,
  updateProfileSchema,
  changePasswordSchema,
  usageQuerySchema,
  securitySendSmsSchema,
  resetPasswordBySmsSchema,
  changePhoneSchema,
  deleteAccountSchema,
  sendEmailCodeSchema,
  bindEmailSchema,
  changeEmailSchema,
  unbindEmailSchema,
} from '@ruidong/shared';

// Redis Lua 限流脚本：原子递增 + 首次设置过期（与 auth.controller 同款）
const RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return current`;

@ApiTags('User')
@Controller('user')
export class UserController {
  constructor(
    private readonly userService: UserService,
    private readonly redis: RedisService,
  ) {}

  /** 简单滑窗限流：key 前缀 + 标识(IP/userId/phone)，超限抛 429。 */
  private async checkRateLimit(
    key: string,
    identifier: string,
    limit: number,
    windowSeconds: number,
  ): Promise<void> {
    const redisKey = `rl:${key}:${identifier}`;
    const current = (await this.redis['eval'](RATE_LIMIT_LUA, 1, redisKey, windowSeconds)) as number;
    if (current > limit) {
      throw new BadRequestException('操作过于频繁，请稍后再试');
    }
  }

  @Get('profile')
  async getProfile(
    @CurrentUser('id') userId: string,
  ): Promise<ApiResponse<User>> {
    const user = await this.userService.getProfile(userId);
    return { code: 0, message: 'ok', data: user };
  }

  @Patch('profile')
  async updateProfile(
    @CurrentUser('id') userId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<User>> {
    const parsed = updateProfileSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }

    const user = await this.userService.updateProfile(userId, parsed.data);
    return { code: 0, message: '更新成功', data: user };
  }

  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  async changePassword(
    @CurrentUser('id') userId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<null>> {
    const parsed = changePasswordSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }

    await this.userService.changePassword(userId, parsed.data);
    return { code: 0, message: '密码修改成功', data: null };
  }

  // ============================
  // 账号安全：手机验证码改密 / 换手机 / 注销（国内版）
  // ============================

  @Post('security/send-sms')
  @HttpCode(HttpStatus.OK)
  async securitySendSms(
    @CurrentUser('id') userId: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<null>> {
    const parsed = securitySendSmsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    await this.checkRateLimit('user:sec:sms:ip', req.ip, 5, 60);
    await this.checkRateLimit('user:sec:sms:user', userId, 5, 60);
    if (parsed.data.scene === 'change-phone-new' && parsed.data.newPhone) {
      await this.checkRateLimit('user:sec:sms:phone', parsed.data.newPhone, 3, 300);
    }
    await this.userService.sendSecuritySms(userId, parsed.data);
    return { code: 0, message: '验证码已发送', data: null };
  }

  @Post('security/password')
  @HttpCode(HttpStatus.OK)
  async resetPasswordBySms(
    @CurrentUser('id') userId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<null>> {
    const parsed = resetPasswordBySmsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    await this.checkRateLimit('user:sec:pwd:user', userId, 5, 60);
    await this.userService.resetLoginPasswordBySms(userId, parsed.data);
    return { code: 0, message: '密码修改成功', data: null };
  }

  @Post('security/phone')
  @HttpCode(HttpStatus.OK)
  async changePhone(
    @CurrentUser('id') userId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<User>> {
    const parsed = changePhoneSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    await this.checkRateLimit('user:sec:phone:user', userId, 5, 60);
    const user = await this.userService.changePhone(userId, parsed.data);
    return { code: 0, message: '手机号修改成功', data: user };
  }

  @Post('security/delete-account')
  @HttpCode(HttpStatus.OK)
  async deleteAccount(
    @CurrentUser('id') userId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<null>> {
    const parsed = deleteAccountSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    await this.checkRateLimit('user:sec:delete:user', userId, 3, 300);
    await this.userService.deleteAccount(userId, parsed.data);
    // 软删后账号 isActive=false，jwt.strategy 即拒绝；同时清 cookie 强制前端登出。
    res.clearCookie('access_token', { path: '/' });
    res.clearCookie('refresh_token', { path: '/api/auth' });
    return { code: 0, message: '账号已注销', data: null };
  }

  // ============================
  // 账号安全：邮箱验证码绑定 / 换绑（国内版）
  // ============================

  @Post('security/send-email-code')
  @HttpCode(HttpStatus.OK)
  async securitySendEmailCode(
    @CurrentUser('id') userId: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<null>> {
    const parsed = sendEmailCodeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    await this.checkRateLimit('user:sec:email:ip', req.ip, 5, 60);
    await this.checkRateLimit('user:sec:email:user', userId, 5, 60);
    if (
      (parsed.data.scene === 'change-email-new' || parsed.data.scene === 'bind-email') &&
      parsed.data.newEmail
    ) {
      await this.checkRateLimit('user:sec:email:addr', parsed.data.newEmail, 3, 300);
    }
    await this.userService.sendSecurityEmailCode(userId, parsed.data);
    return { code: 0, message: '验证码已发送', data: null };
  }

  @Post('security/email')
  @HttpCode(HttpStatus.OK)
  async securityEmail(
    @CurrentUser('id') userId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<User>> {
    // 按 body shape 区分 change（换绑）/ bind（首次绑定）/ unbind（解绑）
    const changeParsed = changeEmailSchema.safeParse(body);
    if (changeParsed.success) {
      await this.checkRateLimit('user:sec:email:user', userId, 5, 60);
      const user = await this.userService.changeEmail(userId, changeParsed.data);
      return { code: 0, message: '邮箱修改成功', data: user };
    }

    const bindParsed = bindEmailSchema.safeParse(body);
    if (bindParsed.success) {
      await this.checkRateLimit('user:sec:email:user', userId, 5, 60);
      const user = await this.userService.bindEmail(userId, bindParsed.data);
      return { code: 0, message: '邮箱绑定成功', data: user };
    }

    const unbindParsed = unbindEmailSchema.safeParse(body);
    if (unbindParsed.success) {
      await this.checkRateLimit('user:sec:email:user', userId, 3, 300);
      const user = await this.userService.unbindEmail(userId, unbindParsed.data);
      return { code: 0, message: '邮箱已解绑', data: user };
    }

    throw new BadRequestException(bindParsed.error.issues[0]?.message ?? '请求参数格式不正确');
  }

  @Get('usage-stats')
  async getUsageStats(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Query() query: unknown,
  ): Promise<ApiResponse<unknown>> {
    const parsed = usageQuerySchema.safeParse(query);
    const days = parsed.success ? parsed.data.days : 7;
    const data = await this.userService.getUsageStats(userId, days, tenantId);
    return { code: 0, message: 'ok', data };
  }

  // ============================
  // Token 用量明细（Task 3）
  // ============================

  @Get('token-usage')
  async getTokenUsage(
    @CurrentUser('id') userId: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('apiKeyId') apiKeyId?: string,
    @Query('productId') productId?: string,
    @Query('model') model?: string,
    @Query('source') source?: string,
    @CurrentTenantId() tenantId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<ApiResponse<unknown>> {
    const pageNum = Math.max(1, parseInt(page || '1', 10) || 1);
    const size = Math.min(100, Math.max(1, parseInt(pageSize || '20', 10) || 20));

    const data = await this.userService.getTokenUsage(userId, {
      startDate,
      endDate,
      apiKeyId,
      productId: productId?.trim() || undefined,
      model,
      tenantId,
      source: source === 'api_key' || source === 'saas' || source === 'all' ? source : undefined,
      page: pageNum,
      pageSize: size,
    });

    return { code: 0, message: 'ok', data };
  }

  @Get('token-usage-summary')
  async getTokenUsageSummary(
    @CurrentUser('id') userId: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('apiKeyId') apiKeyId?: string,
    @Query('productId') productId?: string,
    @Query('model') model?: string,
    @CurrentTenantId() tenantId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<ApiResponse<unknown>> {
    const pageNum = Math.max(1, parseInt(page || '1', 10) || 1);
    const size = Math.min(100, Math.max(1, parseInt(pageSize || '20', 10) || 20));

    const data = await this.userService.getTokenUsageSummary(userId, {
      startDate,
      endDate,
      apiKeyId,
      productId: productId?.trim() || undefined,
      model,
      tenantId,
      page: pageNum,
      pageSize: size,
    });

    return { code: 0, message: 'ok', data };
  }
}
