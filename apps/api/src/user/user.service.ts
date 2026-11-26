import {
  Injectable,
  NotFoundException,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
  BadGatewayException,
  Optional,
  Logger,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AuthService } from '../auth/auth.service';
import { LogtoService } from '../auth/logto.service';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { BillingUsageClient, type BillingTokenUsageQuery } from '../billing/billing-usage.client';
import { UserRepository } from './user.repository';
import {
  BCRYPT_SALT_ROUNDS,
  User,
  UpdateProfileInput,
  ChangePasswordInput,
  SecuritySendSmsInput,
  ResetPasswordBySmsInput,
  ChangePhoneInput,
  DeleteAccountInput,
  SendEmailCodeInput,
  BindEmailInput,
  ChangeEmailInput,
  UnbindEmailInput,
} from '@ruidong/shared';
import {
  buildTokenTypeBreakdown,
  getRegularInputTokens,
} from '../billing/token-breakdown';
import { TenantService } from '../tenant/tenant.service';
import { PrismaService } from '../prisma/prisma.service';
import { UserMirrorOutboxService } from '../internal/user-mirror-outbox.service';

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);

  constructor(
    private readonly userRepository: UserRepository,
    private readonly authService: AuthService,
    private readonly logtoService: LogtoService,
    private readonly runtimeConfig: RuntimeConfigService,
    private readonly prisma: PrismaService,
    private readonly userMirrorOutbox: UserMirrorOutboxService,
    @Optional() private readonly billingClient?: BillingUsageClient,
    @Optional() private readonly tenantService?: TenantService,
  ) {}

  // ============================
  // 账号安全（国内版手机验证码式：改密 / 换手机 / 注销）
  // 登录密码/手机真值在 Logto：改密走忘记密码流程，换手机走 updatePhone。本地 user.phone 同步更新。
  // ============================

  /** 发送账号安全短信验证码（改密 / 换手机当前号 / 换手机新号）。 */
  async sendSecuritySms(userId: string, dto: SecuritySendSmsInput): Promise<void> {
    const user = await this.userRepository.findById(userId);
    if (!user) throw new NotFoundException('用户不存在');

    if (dto.scene === 'change-phone-new') {
      const newPhone = dto.newPhone!;
      if (newPhone === user.phone) {
        throw new BadRequestException('新手机号与当前手机号相同');
      }
      const occupied = await this.userRepository.findByPhone(newPhone);
      if (occupied && occupied.id !== userId) {
        throw new BadRequestException('该手机号已被其他账号使用');
      }
      // 新手机号：CHANNEL_BIND_PHONE（绑定新号），带用户 token
      const accessToken = await this.logtoService.getUserAccessToken(userId);
      if (!accessToken) throw new BadRequestException('登录态已过期，请重新登录后再操作');
      await this.logtoService.sendBindPhoneSms(accessToken, newPhone);
      return;
    }

    // reset-password / change-phone-current / delete-account 都发往当前手机号
    if (!user.phone) throw new BadRequestException('当前账号未绑定手机号');
    if (dto.scene === 'reset-password') {
      const token = await this.requireLogtoSession(userId);
      await this.logtoService.sendResetPasswordSms(user.phone, undefined, token);
    } else if (dto.scene === 'delete-account') {
      // 注销是认证后用户自助操作，发码亦须带登录态 token
      const accessToken = await this.logtoService.getUserAccessToken(userId);
      if (!accessToken) throw new BadRequestException('登录态已过期，请重新登录后再注销');
      await this.logtoService.sendDeleteAccountSms(accessToken, user.phone);
    } else if (dto.scene === 'transfer-enterprise-owner') {
      // 所有权转让使用独立用途、绑定操作人的验证码做 step-up，不改变当前手机号或 Logto 资料。
      await this.logtoService.sendOwnerTransferSms(userId, user.phone);
    } else {
      // change-phone-current：旧号解绑，走 CHANNEL_UNBIND_PHONE，带用户 token
      const accessToken = await this.logtoService.getUserAccessToken(userId);
      if (!accessToken) throw new BadRequestException('登录态已过期，请重新登录后再操作');
      await this.logtoService.sendUnbindPhoneSms(accessToken, user.phone);
    }
  }

  /** 手机验证码重置登录密码（无需旧密码；设置 Logto 密码，与手机号+密码登录闭环）。 */
  async resetLoginPasswordBySms(userId: string, dto: ResetPasswordBySmsInput): Promise<void> {
    const user = await this.userRepository.findById(userId);
    if (!user) throw new NotFoundException('用户不存在');
    const token = await this.requireLogtoSession(userId);
    if (dto.channel === 'email') {
      if (!user.email) throw new BadRequestException('当前账号未绑定邮箱');
      await this.logtoService.resetPasswordByEmail(user.email, dto.code, dto.newPassword, token);
    } else {
      if (!user.phone) throw new BadRequestException('当前账号未绑定手机号');
      await this.logtoService.resetPasswordBySms(user.phone, dto.code, dto.newPassword, undefined, token);
    }
  }

  /** 换绑手机号：用登录态 token 调 verifyUpdatePhoneRequest 同时验新旧码，更新 Logto 后同步本地 user.phone。 */
  async changePhone(userId: string, dto: ChangePhoneInput): Promise<User> {
    const user = await this.userRepository.findById(userId);
    if (!user) throw new NotFoundException('用户不存在');
    if (!user.phone && !user.email) throw new BadRequestException('请先绑定邮箱，再绑定手机号');
    if (dto.newPhone === user.phone) throw new BadRequestException('新手机号与当前手机号相同');

    const occupied = await this.userRepository.findByPhone(dto.newPhone);
    if (occupied && occupied.id !== userId) {
      throw new BadRequestException('该手机号已被其他账号使用');
    }

    // 换手机是认证后用户自助操作，需要登录时缓存的 Logto access_token
    const accessToken = await this.logtoService.getUserAccessToken(userId);
    if (!accessToken) throw new BadRequestException('登录态已过期，请重新登录后再操作');
    if (user.phone) {
      await this.logtoService.updatePhoneByCurrentVerify(
        accessToken, user.phone, dto.currentCode, dto.newPhone, dto.newCode,
      );
    } else {
      await this.logtoService.bindPhoneByEmailVerify(
        accessToken, user.email!, dto.currentCode, dto.newPhone, dto.newCode,
      );
    }

    try {
      const updated = await this.userRepository.updatePhone(userId, dto.newPhone);
      await this.acceptPendingTenantInvites(updated, { phone: dto.newPhone });
      return this.authService.sanitizeUser(updated);
    } catch {
      // 本地唯一约束并发冲突等：Logto 已改但本地未同步，提示用户
      throw new BadRequestException('该手机号已被占用，请重试');
    }
  }

  /** 注销账号（高危不可逆）：业务校验 → 注销 Logto → 吊销 API Key → 本地软删。 */
  async deleteAccount(userId: string, dto: DeleteAccountInput): Promise<void> {
    const user = await this.userRepository.findById(userId);
    if (!user) throw new NotFoundException('用户不存在');
    if (dto.channel === 'email' ? !user.email : !user.phone) {
      throw new BadRequestException(dto.channel === 'email' ? '当前账号未绑定邮箱' : '当前账号未绑定手机号');
    }

    // ── 业务校验：注销前必须满足的条件 ──────────────────────────────────────
    await this.assertCanDeleteAccount(userId);

    // 注销靠登录态 access_token 在 Logto 侧定位本人；缺失/过期则要求重新登录
    const accessToken = await this.logtoService.getUserAccessToken(userId);
    if (!accessToken) throw new BadRequestException('登录态已过期，请重新登录后再注销');
    if (dto.channel === 'email') {
      await this.logtoService.deleteAccountByEmailCode(accessToken, user.email!, dto.code);
    } else {
      await this.logtoService.deleteAccountByPhoneCode(accessToken, user.phone!, dto.code);
    }

    // 吊销该用户在所有工作区下的 API Key
    await this.userRepository.revokeAllApiKeys(userId);

    await this.prisma.$transaction(async (tx) => {
      const deleted = await this.userRepository.softDeleteUser(userId, tx);
      await this.userMirrorOutbox.enqueueWithTx(tx, deleted, 'user.deleted');
    });
    await this.logtoService.clearUserAccessToken(userId);
  }

  /**
   * 注销前业务校验：
   * 1. 非个人工作区的唯一 owner 必须先转让所有权或解散团队
   * 2. （后续可扩展：未付订单、余额、订阅等）
   */
  private async assertCanDeleteAccount(userId: string): Promise<void> {
    // 检查是否是非个人工作区的唯一 owner
    const soleOwnedTeams =
      await this.userRepository.findSoleOwnedNonPersonalTenants(userId);
    if (soleOwnedTeams.length > 0) {
      const names = soleOwnedTeams.map((t) => t.name).join('、');
      throw new BadRequestException(
        `您仍是以下团队的唯一拥有者：${names}。请先转让所有权或解散团队后再注销。`,
      );
    }
  }

  // ============================
  // 账号安全：邮箱验证码绑定 / 换绑（国内版）
  // ============================

  /** 发送邮箱验证码（绑定 / 换绑旧邮箱 / 换绑新邮箱）。 */
  async sendSecurityEmailCode(userId: string, dto: SendEmailCodeInput): Promise<void> {
    const user = await this.userRepository.findById(userId);
    if (!user) throw new NotFoundException('用户不存在');

    const accessToken = await this.logtoService.getUserAccessToken(userId);
    if (!accessToken) throw new BadRequestException('登录态已过期，请重新登录后再操作');

    if (dto.scene === 'reset-password' || dto.scene === 'delete-account' || dto.scene === 'bind-phone-current') {
      if (!user.email) throw new BadRequestException('当前账号未绑定邮箱');
      if (dto.scene === 'reset-password') await this.logtoService.sendResetPasswordEmail(user.email, accessToken);
      else if (dto.scene === 'delete-account') await this.logtoService.sendDeleteAccountEmail(accessToken, user.email);
      else {
        if (user.phone) throw new BadRequestException('当前账号已有手机号，请使用手机验证码换绑');
        await this.logtoService.sendPhoneBindingEmail(accessToken, user.email);
      }
    } else if (dto.scene === 'bind-email') {
      // 首次绑定：检查新邮箱未被占用
      const newEmail = dto.newEmail!;
      if (user.email) throw new BadRequestException('当前账号已绑定邮箱，请使用修改邮箱功能');
      const occupied = await this.userRepository.findByEmail(newEmail);
      if (occupied && occupied.id !== userId) {
        throw new BadRequestException('该邮箱已被其他账号使用');
      }
      await this.logtoService.sendBindEmailCode(accessToken, newEmail);
    } else if (dto.scene === 'unbind-email') {
      // 解绑：需已绑定邮箱
      if (!user.email) throw new BadRequestException('当前账号未绑定邮箱');
      await this.logtoService.sendUnbindEmailCode(accessToken, user.email);
    } else if (dto.scene === 'change-email-current') {
      // 换绑旧邮箱与解绑邮箱使用不同用途，不允许互用验证码。
      if (!user.email) throw new BadRequestException('当前账号未绑定邮箱');
      await this.logtoService.sendCurrentEmailChangeCode(accessToken, user.email);
    } else {
      // change-email-new：验证新邮箱
      const newEmail = dto.newEmail!;
      const occupied = await this.userRepository.findByEmail(newEmail);
      if (occupied && occupied.id !== userId) {
        throw new BadRequestException('该邮箱已被其他账号使用');
      }
      if (newEmail === user.email) throw new BadRequestException('新邮箱与当前邮箱相同');
      await this.logtoService.sendChangeEmailCode(accessToken, newEmail);
    }
  }

  /** 首次绑定邮箱：Logto 侧 bindEmail + 同步本地 user.email。 */
  async bindEmail(userId: string, dto: BindEmailInput): Promise<User> {
    const user = await this.userRepository.findById(userId);
    if (!user) throw new NotFoundException('用户不存在');
    if (user.email) throw new BadRequestException('当前账号已绑定邮箱，请使用修改邮箱功能');

    const occupied = await this.userRepository.findByEmail(dto.email);
    if (occupied && occupied.id !== userId) {
      throw new BadRequestException('该邮箱已被其他账号使用');
    }

    const accessToken = await this.logtoService.getUserAccessToken(userId);
    if (!accessToken) throw new BadRequestException('登录态已过期，请重新登录后再操作');
    await this.logtoService.bindEmail(accessToken, dto.email, dto.code);

    try {
      const updated = await this.userRepository.updateEmail(userId, dto.email);
      await this.acceptPendingTenantInvites(updated, { email: dto.email });
      return this.authService.sanitizeUser(updated);
    } catch {
      throw new BadRequestException('该邮箱已被占用，请重试');
    }
  }

  /** 换绑邮箱：旧邮箱验证码（授权）+ 新邮箱 + 新邮箱验证码。 */
  async changeEmail(userId: string, dto: ChangeEmailInput): Promise<User> {
    const user = await this.userRepository.findById(userId);
    if (!user) throw new NotFoundException('用户不存在');
    if (!user.email) throw new BadRequestException('当前账号未绑定邮箱，请使用绑定邮箱功能');
    if (dto.newEmail === user.email) throw new BadRequestException('新邮箱与当前邮箱相同');

    const occupied = await this.userRepository.findByEmail(dto.newEmail);
    if (occupied && occupied.id !== userId) {
      throw new BadRequestException('该邮箱已被其他账号使用');
    }

    const accessToken = await this.logtoService.getUserAccessToken(userId);
    if (!accessToken) throw new BadRequestException('登录态已过期，请重新登录后再操作');
    await this.logtoService.changeEmail(
      accessToken,
      user.email,
      dto.currentCode,
      dto.newEmail,
      dto.newCode,
    );

    try {
      const updated = await this.userRepository.updateEmail(userId, dto.newEmail);
      await this.acceptPendingTenantInvites(updated, { email: dto.newEmail });
      return this.authService.sanitizeUser(updated);
    } catch {
      throw new BadRequestException('该邮箱已被占用，请重试');
    }
  }

  /** 解绑邮箱（高危不可逆）：验证码授权 → Logto unbindEmail → 本地清空 email。 */
  async unbindEmail(userId: string, dto: UnbindEmailInput): Promise<User> {
    const user = await this.userRepository.findById(userId);
    if (!user) throw new NotFoundException('用户不存在');
    if (!user.email) throw new BadRequestException('当前账号未绑定邮箱');

    const accessToken = await this.logtoService.getUserAccessToken(userId);
    if (!accessToken) throw new BadRequestException('登录态已过期，请重新登录后再操作');
    await this.logtoService.unbindEmail(accessToken, dto.code);

    // 清空本地 email（null 允许多行共存，不触唯一约束）
    const updated = await this.userRepository.updateEmail(userId, null);
    return this.authService.sanitizeUser(updated);
  }

  private async requireLogtoSession(userId: string): Promise<string> {
    const token = await this.logtoService.getUserAccessToken(userId);
    if (!token) throw new BadRequestException('登录态已过期，请重新登录后再操作');
    return token;
  }

  private async acceptPendingTenantInvites(
    user: {
      id: string;
      email?: string | null;
      phone?: string | null;
      nickname?: string | null;
      isActive?: boolean | null;
      updatedAt?: Date | string | null;
    },
    verifiedContacts: { email?: string | null; phone?: string | null },
  ): Promise<void> {
    if (!this.tenantService) return;
    try {
      await this.tenantService.acceptPendingInvitesForUser(user, verifiedContacts);
    } catch (error) {
      this.logger.warn(
        `tenant invite acceptance after contact verification failed user=${user.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async getProfile(userId: string): Promise<User> {
    const user = await this.userRepository.findById(userId);

    if (!user) {
      throw new NotFoundException('用户不存在');
    }

    return this.authService.sanitizeUser(user);
  }

  async updateProfile(userId: string, dto: UpdateProfileInput): Promise<User> {
    const updated = await this.userRepository.updateProfile(userId, {
      ...(dto.nickname !== undefined && { nickname: dto.nickname }),
      ...(dto.avatar !== undefined && { avatar: dto.avatar }),
      ...(dto.preferredLanguage !== undefined && { preferredLanguage: dto.preferredLanguage }),
    });

    return this.authService.sanitizeUser(updated);
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordInput,
  ): Promise<void> {
    const user = await this.userRepository.findById(userId);

    if (!user) {
      throw new NotFoundException('用户不存在');
    }

    // Logto 用户的密码存在 Logto 侧，登录走 signInByAccountPassword。
    // 仅改本地 bcrypt 无效（旧密码仍能登录），必须调 Logto updatePassword。
    const hasLogtoIdentity = await this.runtimeConfig.isDomestic()
      || await this.userRepository.hasIdentityProvider(userId, 'logto');
    if (hasLogtoIdentity) {
      const accessToken = await this.logtoService.getUserAccessToken(userId);
      if (!accessToken) throw new BadRequestException('登录态已过期，请重新登录后再修改密码');
      await this.logtoService.updatePassword(accessToken, dto.oldPassword, dto.newPassword);
      return;
    }

    // 本地用户（auth0 / 邮箱密码）：bcrypt 校验 + 更新
    const valid = await bcrypt.compare(dto.oldPassword, user.password);
    if (!valid) {
      throw new UnauthorizedException('旧密码错误');
    }

    const hashed = await bcrypt.hash(dto.newPassword, BCRYPT_SALT_ROUNDS);
    await this.userRepository.updatePassword(userId, hashed);
  }

  async getUsageStats(
    userId: string,
    days: number,
    tenantId?: string | null,
  ): Promise<{
    totalTokens: number;
    totalCostUsd: number;
    totalCostCents: number;
    totalRequests: number;
    dailyUsage: Array<{ date: string; tokens: number; cost: number }>;
    modelUsage: Array<{ model: string; tokens: number }>;
  }> {
    const clampedDays = Math.max(1, Math.floor(days || 1));
    const resolvedTenantId = this.requireTenantId(tenantId);
    const apiKeyIds = await this.userRepository.listApiKeyIdsOfUser(userId, resolvedTenantId);
    if (apiKeyIds.length === 0) {
      return {
        totalTokens: 0,
        totalCostUsd: 0,
        totalCostCents: 0,
        totalRequests: 0,
        dailyUsage: [],
        modelUsage: [],
      };
    }
    // Compute cutoff once so aggregate / groupBy / daily queries see the
    // exact same boundary; prevents millisecond drift at query start.
    const cutoff = new Date(Date.now() - clampedDays * 86_400_000);
    const stats = await this.getRequiredBillingClient().getApiKeyUsageStats({
      apiKeyIds,
      tenantId: resolvedTenantId,
      cutoff,
    });
    return this.normalizeUsageStats(stats);
  }

  private async resolveUsageApiKeyIds(
    userId: string,
    apiKeyId?: string,
    tenantId?: string | null,
  ): Promise<string[]> {
    const resolvedTenantId = this.requireTenantId(tenantId);
    let apiKeyIds = await this.userRepository.listApiKeyIdsOfUser(userId, resolvedTenantId);

    if (apiKeyId) {
      const key = await this.userRepository.findApiKeyByIdAndUser(apiKeyId, userId, resolvedTenantId);
      if (!key) throw new ForbiddenException('API Key 不属于当前用户');
      if (key.tenantId !== resolvedTenantId) {
        throw new ForbiddenException('API Key 不属于当前 Workspace');
      }
      apiKeyIds = [apiKeyId];
    }

    return apiKeyIds;
  }

  private requireTenantId(tenantId?: string | null): string {
    const normalized = tenantId?.trim();
    if (!normalized) {
      throw new BadRequestException('用量查询必须绑定账号 tenantId');
    }
    return normalized;
  }

  private buildUsageDateFilter(
    startDate?: string,
    endDate?: string,
  ): { gte?: Date; lt?: Date } {
    const DEFAULT_WINDOW_DAYS = 90;
    const MAX_WINDOW_DAYS = 365;
    const dateFilter: { gte?: Date; lt?: Date } = {};

    if (startDate) {
      dateFilter.gte = new Date(startDate);
    } else {
      dateFilter.gte = new Date(Date.now() - DEFAULT_WINDOW_DAYS * 86_400_000);
    }
    if (endDate) {
      const end = new Date(endDate);
      end.setDate(end.getDate() + 1);
      dateFilter.lt = end;
    }

    if (dateFilter.gte && dateFilter.lt) {
      const spanMs = dateFilter.lt.getTime() - dateFilter.gte.getTime();
      if (spanMs > MAX_WINDOW_DAYS * 86_400_000) {
        dateFilter.gte = new Date(
          dateFilter.lt.getTime() - MAX_WINDOW_DAYS * 86_400_000,
        );
      }
    } else if (dateFilter.gte && !dateFilter.lt) {
      const cutoffMax = new Date(Date.now() - MAX_WINDOW_DAYS * 86_400_000);
      if (dateFilter.gte < cutoffMax) {
        dateFilter.gte = cutoffMax;
      }
    }

    return dateFilter;
  }

  async getTokenUsageSummary(
    userId: string,
    options: {
      startDate?: string;
      endDate?: string;
      apiKeyId?: string;
      productId?: string;
      model?: string;
      tenantId?: string | null;
      page: number;
      pageSize: number;
    },
  ): Promise<{
    items: Array<{
      date: string;
      apiKeyId: string;
      apiKeyName: string;
      apiKeyPrefix: string;
      model: string;
      calls: number;
      totalTokens: number;
      promptTokens?: number;
      cachedInputTokens?: number;
      cacheWriteInputTokens?: number;
      completionTokens?: number;
      costUsd: number;
    }>;
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  }> {
    const pageSize = Math.min(Math.max(options.pageSize, 1), 100);
    const page = Math.max(options.page, 1);
    const apiKeyIds = await this.resolveUsageApiKeyIds(
      userId,
      options.apiKeyId,
      options.tenantId,
    );
    const tenantId = this.requireTenantId(options.tenantId);
    const dateFilter = this.buildUsageDateFilter(options.startDate, options.endDate);

    const query: BillingTokenUsageQuery = {
      apiKeyIds,
      tenantId,
      ...(options.productId ? { productId: options.productId } : {}),
      ...(options.model ? { model: options.model } : {}),
      createdAt: dateFilter,
      page,
      pageSize,
    };

    const result = this.normalizeTokenUsageSummary(
      await this.getRequiredBillingClient().getTokenUsageSummary(query),
    );

    return {
      ...result,
      page,
      pageSize,
      totalPages: Math.ceil(result.total / pageSize),
    };
  }

  async getTokenUsage(
    userId: string,
    options: {
      startDate?: string;
      endDate?: string;
      apiKeyId?: string;
      productId?: string;
      model?: string;
      tenantId?: string | null;
      source?: 'api_key' | 'saas' | 'all';
      page: number;
      pageSize: number;
    },
  ): Promise<{
    items: Array<{
      id: string;
      source: 'api_key' | 'saas';
      apiKeyId: string | null;
      model: string | null;
      promptTokens: number | null;
      cachedInputTokens?: number | null;
      cacheWriteInputTokens?: number | null;
      regularInputTokens?: number | null;
      completionTokens: number | null;
      totalTokens: number | null;
      tokenTypeBreakdown?: string | null;
      costCents: number | null;
      costUsd?: number | null;
      creditsAmount: number | null;
      createdAt: string;
      productId?: string | null;
    }>;
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  }> {
    const { startDate, endDate, apiKeyId, productId, model } = options;
    const tenantId = this.requireTenantId(options.tenantId);
    const source = options.source ?? 'all';
    // Bound pageSize (prevent huge slice allocations via adversarial input)
    const pageSize = Math.min(Math.max(options.pageSize, 1), 100);
    const page = Math.max(options.page, 1);

    const apiKeyIds = await this.resolveUsageApiKeyIds(userId, apiKeyId, tenantId);

    // Build date filter. If caller passes no dates, apply a rolling
    // DEFAULT_WINDOW_DAYS cutoff so the merge/sort never degenerates into
    // a full-history scan (defense-in-depth against adversarial paging).
    const dateFilter = this.buildUsageDateFilter(startDate, endDate);
    const dateWhere = { createdAt: dateFilter };

    // 1. Query TokenUsage (API Key calls)
    const query: BillingTokenUsageQuery = {
      apiKeyIds,
      tenantId,
      ...(productId ? { productId } : {}),
      ...(model ? { model } : {}),
      createdAt: dateWhere.createdAt,
      page,
      pageSize,
    };

    const tokenUsageResult = source !== 'saas' && apiKeyIds.length > 0
      ? this.normalizeTokenUsageList(await this.getRequiredBillingClient().listTokenUsage(query))
      : { items: [], total: 0 };

    const merged = [
      ...tokenUsageResult.items.map((t) => {
        const tokenBreakdown = {
          inputTokens: t.promptTokens,
          cachedInputTokens: t.cachedInputTokens,
          cacheWriteInputTokens: t.cacheWriteInputTokens,
          outputTokens: t.completionTokens,
        };
        return {
          id: t.id,
          source: 'api_key' as const,
          apiKeyId: t.apiKeyId,
          productId: t.productId,
          model: t.model,
          promptTokens: t.promptTokens,
          cachedInputTokens: t.cachedInputTokens,
          cacheWriteInputTokens: t.cacheWriteInputTokens,
          regularInputTokens: getRegularInputTokens(tokenBreakdown),
          completionTokens: t.completionTokens,
          totalTokens: t.totalTokens,
          tokenTypeBreakdown: buildTokenTypeBreakdown(tokenBreakdown),
          costCents: null as number | null,
          costUsd: this.toFiniteNumber(t.costUsd),
          creditsAmount: null as number | null,
          createdAt: t.createdAt,
        };
      }),
    ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const total = tokenUsageResult.total;

    return {
      items: merged,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  private getRequiredBillingClient(): BillingUsageClient {
    if (!this.billingClient) {
      throw new BadGatewayException('billing service client is not configured');
    }
    return this.billingClient;
  }

  private normalizeUsageStats(raw: any): {
    totalTokens: number;
    totalCostUsd: number;
    totalCostCents: number;
    totalRequests: number;
    dailyUsage: Array<{ date: string; tokens: number; cost: number }>;
    modelUsage: Array<{ model: string; tokens: number }>;
  } {
    const data = raw && typeof raw === 'object' ? raw : {};
    return {
      totalTokens: this.toFiniteNumber(data.totalTokens),
      totalCostUsd: this.toFiniteNumber(data.totalCostUsd),
      totalCostCents: this.toFiniteNumber(data.totalCostCents),
      totalRequests: this.toFiniteNumber(data.totalRequests),
      dailyUsage: Array.isArray(data.dailyUsage)
        ? data.dailyUsage.map((row: any) => ({
            date: String(row.date),
            tokens: this.toFiniteNumber(row.tokens),
            cost: this.toFiniteNumber(row.cost),
          }))
        : [],
      modelUsage: Array.isArray(data.modelUsage)
        ? data.modelUsage.map((row: any) => ({
            model: String(row.model),
            tokens: this.toFiniteNumber(row.tokens),
          }))
        : [],
    };
  }

  private normalizeTokenUsageSummary(raw: any): {
    items: Array<{
      date: string;
      apiKeyId: string;
      apiKeyName: string;
      apiKeyPrefix: string;
      model: string;
      calls: number;
      totalTokens: number;
      promptTokens: number;
      cachedInputTokens: number;
      cacheWriteInputTokens: number;
      completionTokens: number;
      costUsd: number;
    }>;
    total: number;
  } {
    const data = raw && typeof raw === 'object' ? raw : {};
    return {
      items: Array.isArray(data.items)
        ? data.items.map((row: any) => ({
            date: String(row.date),
            apiKeyId: String(row.apiKeyId),
            apiKeyName: String(row.apiKeyName ?? ''),
            apiKeyPrefix: String(row.apiKeyPrefix ?? ''),
            model: String(row.model),
            calls: this.toFiniteNumber(row.calls),
            totalTokens: this.toFiniteNumber(row.totalTokens),
            promptTokens: this.toFiniteNumber(row.promptTokens),
            cachedInputTokens: this.toFiniteNumber(row.cachedInputTokens),
            cacheWriteInputTokens: this.toFiniteNumber(row.cacheWriteInputTokens),
            completionTokens: this.toFiniteNumber(row.completionTokens),
            costUsd: this.toFiniteNumber(row.costUsd),
          }))
        : [],
      total: this.toFiniteNumber(data.total),
    };
  }

  private normalizeTokenUsageList(raw: any): {
    items: Array<{
      id: string;
      apiKeyId: string | null;
      productId: string | null;
      model: string | null;
      promptTokens: number | null;
      cachedInputTokens: number | null;
      cacheWriteInputTokens: number | null;
      completionTokens: number | null;
      totalTokens: number | null;
      costUsd: number;
      createdAt: string;
    }>;
    total: number;
  } {
    const data = raw && typeof raw === 'object' ? raw : {};
    return {
      items: Array.isArray(data.items)
        ? data.items.map((row: any) => ({
            id: String(row.id),
            apiKeyId: row.apiKeyId == null ? null : String(row.apiKeyId),
            productId: row.productId == null ? null : String(row.productId),
            model: row.model == null ? null : String(row.model),
            promptTokens: this.toNullableNumber(row.promptTokens),
            cachedInputTokens: this.toNullableNumber(row.cachedInputTokens),
            cacheWriteInputTokens: this.toNullableNumber(row.cacheWriteInputTokens),
            completionTokens: this.toNullableNumber(row.completionTokens),
            totalTokens: this.toNullableNumber(row.totalTokens),
            costUsd: this.toFiniteNumber(row.costUsd),
            createdAt: this.toIsoString(row.createdAt),
          }))
        : [],
      total: this.toFiniteNumber(data.total),
    };
  }

  private toFiniteNumber(value: unknown): number {
    const numberValue = Number(value ?? 0);
    return Number.isFinite(numberValue) ? numberValue : 0;
  }

  private toNullableNumber(value: unknown): number | null {
    if (value == null) return null;
    const numberValue = Number(value);
    return Number.isFinite(numberValue) ? numberValue : null;
  }

  private toIsoString(value: unknown): string {
    if (typeof value === 'string') return value;
    if (value instanceof Date) return value.toISOString();
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime())) {
      throw new BadGatewayException('billing token usage response malformed');
    }
    return date.toISOString();
  }
}
