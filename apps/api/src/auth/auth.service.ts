import {
  Injectable,
  ConflictException,
  Inject,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import type { BillingUserSnapshot } from '../billing/billing-provisioning.client';
import { TenantService } from '../tenant/tenant.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { RegisterInput, LoginInput } from './auth.dto';
import {
  Auth0AccountLinkPolicyService,
  Auth0LoginProfile,
} from './auth0-account-link-policy.service';
import { OnboardingProvisioningOutboxService } from './onboarding-provisioning-outbox.service';
import {
  BCRYPT_SALT_ROUNDS,
  ACCESS_TOKEN_EXPIRY,
  normalizeMainlandPhone,
  REFRESH_TOKEN_EXPIRY,
  User,
} from '@ruidong/shared';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

type ReferralsAttributor = {
  attribute(input: {
    inviteeUserId: string;
    referralCode?: string | null;
    inviteeIp?: string | null;
    deviceId?: string | null;
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
    utmTerm?: string | null;
    landingUrl?: string | null;
    capturedAt?: string | Date | null;
    referrer?: string | null;
    analyticsConsent?: boolean | null;
    analyticsClientId?: string | null;
    user?: BillingUserSnapshot;
  }): Promise<unknown>;
  recordReferralClick(input: {
    referralCode?: string | null;
    visitorKey?: string | null;
    inviteeIp?: string | null;
    referrer?: string | null;
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
  }): Promise<unknown>;
};

export type ReferralAttributionContext = {
  referralCode?: string | null;
  deviceId?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  utmTerm?: string | null;
  landingUrl?: string | null;
  capturedAt?: string | Date | null;
  referrer?: string | null;
  analyticsConsent?: boolean | null;
  analyticsClientId?: string | null;
};

export type AuthRequestContext = { ip?: string | null } & ReferralAttributionContext;

const PENDING_AUTH0_ATTRIBUTION_TTL_SECONDS = 30 * 24 * 3600;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly refreshSecret: string;
  private readonly refreshExpiresSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
    private readonly auth0AccountLinkPolicy: Auth0AccountLinkPolicyService,
    private readonly onboardingProvisioning: OnboardingProvisioningOutboxService,
    private readonly phoneLookup: PhoneLookupService,
    // P2-D: 邀请裂变归因 hook。@Optional 让既有 unit test 通过 Test.createTestingModule
    // 直接构造 AuthService(不 wire ReferralsModule)继续过。register 调
    // referrals.attribute 是 fire-and-forget,绝不阻塞主链路。
    @Optional() @Inject('REFERRALS_SERVICE') private readonly referrals?: ReferralsAttributor,
    @Optional() private readonly tenantService?: TenantService,
  ) {
    this.refreshSecret =
      config.getOrThrow<string>('JWT_SECRET') + '_refresh';
    // Parse "7d" → seconds
    const match = REFRESH_TOKEN_EXPIRY.match(/^(\d+)([smhd])$/);
    const num = match ? parseInt(match[1]) : 7;
    const unit = match ? match[2] : 'd';
    const multipliers: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
    this.refreshExpiresSeconds = num * (multipliers[unit] || 86400);
  }

  async register(
    dto: RegisterInput,
    context: AuthRequestContext = {},
  ): Promise<{ user: User; tokens: AuthTokens }> {
    const [emailOwner, phoneOwner] = await Promise.all([
      dto.email
        ? this.prisma.user.findUnique({ where: { email: dto.email } })
        : null,
      dto.phone ? this.phoneLookup.findUser(dto.phone) : null,
    ]);
    const existing = emailOwner ?? phoneOwner;

    if (existing) {
      const field = existing.email === dto.email ? '邮箱' : '手机号';
      throw new ConflictException(`该${field}已被注册`);
    }

    const hashedPassword = await bcrypt.hash(dto.password, BCRYPT_SALT_ROUNDS);

    const created = await this.prisma.user.create({
      data: {
        email: dto.email ?? null,
        ...this.phoneLookup.writeData(dto.phone ?? null),
        password: hashedPassword,
        nickname: dto.nickname ?? '',
      },
    });

    await this.ensurePersonalTenant(created);
    // Local registration does not prove ownership of the supplied contact. Pending
    // workspace invites are only claimed after an IdP/OTP verified login or bind.
    await this.ensureDefaultFreePlan(created);

    await this.attributeNewUser(created, {
      ...context,
      referralCode: dto.referralCode ?? context.referralCode ?? null,
      deviceId: dto.deviceId ?? context.deviceId ?? null,
      utmSource: dto.utmSource ?? context.utmSource ?? null,
      utmMedium: dto.utmMedium ?? context.utmMedium ?? null,
      utmCampaign: dto.utmCampaign ?? context.utmCampaign ?? null,
      utmContent: dto.utmContent ?? context.utmContent ?? null,
      utmTerm: context.utmTerm ?? null,
      landingUrl: dto.landingUrl ?? context.landingUrl ?? null,
      capturedAt: dto.capturedAt ?? context.capturedAt ?? null,
    });

    const user = this.sanitizeUser(created);
    const tokens = await this.generateTokens(created);

    return { user, tokens };
  }

  private async attributeNewUser(
    user: BillingUserSnapshot & { id: string },
    context: AuthRequestContext = {},
  ): Promise<void> {
    const input: Parameters<ReferralsAttributor['attribute']>[0] = {
      inviteeUserId: user.id,
      referralCode: context.referralCode ?? null,
      user: this.toBillingUserSnapshot(user),
    };
    if (context.ip) input.inviteeIp = context.ip;
    if (context.deviceId) input.deviceId = context.deviceId;
    if (context.utmSource) input.utmSource = context.utmSource;
    if (context.utmMedium) input.utmMedium = context.utmMedium;
    if (context.utmCampaign) input.utmCampaign = context.utmCampaign;
    if (context.utmContent) input.utmContent = context.utmContent;
    if (context.utmTerm) input.utmTerm = context.utmTerm;
    if (context.landingUrl) input.landingUrl = context.landingUrl;
    if (context.capturedAt) input.capturedAt = context.capturedAt;
    if (context.referrer) input.referrer = context.referrer;
    if (context.analyticsConsent !== undefined && context.analyticsConsent !== null) {
      input.analyticsConsent = context.analyticsConsent;
    }
    if (context.analyticsClientId) input.analyticsClientId = context.analyticsClientId;

    if (!this.referrals) {
      try {
        await this.onboardingProvisioning.enqueueGrowthAttribution(input);
      } catch (err) {
        await this.recordOnboardingProvisioningFailure(user.id, 'growth_attribution', err);
      }
      return;
    }

    try {
      await this.referrals.attribute(input);
    } catch (err) {
      try {
        await this.onboardingProvisioning.enqueueGrowthAttribution(input);
      } catch (outboxErr) {
        await this.recordOnboardingProvisioningFailure(
          user.id,
          'growth_attribution',
          outboxErr instanceof Error ? outboxErr : err,
        );
      }
    }
  }

  /**
   * 记录邀请链接点击(访客落地即调,无需登录)。fire-and-forget,绝不阻塞。
   * ip 由 controller 从 req.ip(trustProxy 已解析真实访客 IP)传入。
   */
  recordReferralClick(
    input: {
      referralCode?: string | null;
      visitorKey?: string | null;
      referrer?: string | null;
      utmSource?: string | null;
      utmMedium?: string | null;
      utmCampaign?: string | null;
      utmContent?: string | null;
    },
    ip?: string | null,
  ): void {
    if (!this.referrals || !input.referralCode) return;
    void this.referrals
      .recordReferralClick({ ...input, inviteeIp: ip ?? null })
      .catch(() => {});
  }

  async rememberPendingReferralAttribution(
    email: string,
    context: AuthRequestContext = {},
  ): Promise<void> {
    const payload = this.compactAttributionContext(context);
    if (Object.keys(payload).every((key) => key === 'ip')) return;

    const key = this.pendingAuth0AttributionKey(email);
    if (!key) return;

    try {
      await this.redis.set(
        key,
        JSON.stringify(payload),
        'EX',
        PENDING_AUTH0_ATTRIBUTION_TTL_SECONDS,
      );
    } catch (err) {
      this.logger.warn(
        `failed to remember pending auth0 referral attribution email=${email}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async consumePendingReferralAttribution(
    email?: string | null,
  ): Promise<AuthRequestContext> {
    const key = this.pendingAuth0AttributionKey(email);
    if (!key) return {};

    let raw: string | null = null;
    try {
      raw = await this.redis.get(key);
    } catch (err) {
      this.logger.warn(
        `failed to read pending auth0 referral attribution: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {};
    }

    if (!raw) return {};

    try {
      await this.redis.del(key);
    } catch (err) {
      this.logger.warn(
        `failed to clear pending auth0 referral attribution: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    try {
      return this.compactAttributionContext(JSON.parse(raw) as AuthRequestContext);
    } catch {
      return {};
    }
  }

  private pendingAuth0AttributionKey(email?: string | null): string | null {
    const normalized = email?.trim().toLowerCase();
    if (!normalized) return null;
    const digest = crypto.createHash('sha256').update(normalized).digest('hex');
    return `auth0:pending_referral:${digest}`;
  }

  private compactAttributionContext(context: AuthRequestContext): AuthRequestContext {
    const payload: AuthRequestContext = {};
    if (context.ip) payload.ip = context.ip;
    if (context.referralCode) payload.referralCode = context.referralCode;
    if (context.deviceId) payload.deviceId = context.deviceId;
    if (context.utmSource) payload.utmSource = context.utmSource;
    if (context.utmMedium) payload.utmMedium = context.utmMedium;
    if (context.utmCampaign) payload.utmCampaign = context.utmCampaign;
    if (context.utmContent) payload.utmContent = context.utmContent;
    if (context.utmTerm) payload.utmTerm = context.utmTerm;
    if (context.landingUrl) payload.landingUrl = context.landingUrl;
    if (context.capturedAt) payload.capturedAt = context.capturedAt;
    if (context.referrer) payload.referrer = context.referrer;
    if (context.analyticsConsent !== undefined && context.analyticsConsent !== null) {
      payload.analyticsConsent = context.analyticsConsent;
    }
    if (context.analyticsClientId) payload.analyticsClientId = context.analyticsClientId;
    return payload;
  }

  async login(
    dto: LoginInput,
    _context: { ip?: string | null } = {},
  ): Promise<{ user: User; tokens: AuthTokens }> {
    const found = dto.email
      ? await this.prisma.user.findUnique({ where: { email: dto.email } })
      : await this.findCanonicalPhoneOwner(dto.phone!);

    if (!found) {
      throw new UnauthorizedException('账号或密码错误');
    }

    if (!found.isActive) {
      throw new UnauthorizedException('账号已被禁用');
    }

    const passwordValid = await bcrypt.compare(dto.password, found.password);
    if (!passwordValid) {
      throw new UnauthorizedException('账号或密码错误');
    }

    await this.prisma.user.update({
      where: { id: found.id },
      data: { lastLoginAt: new Date() },
    });

    await this.ensurePersonalTenant(found);
    // Password login proves control of this local account, not ownership of an
    // unverified email/phone originally supplied to the legacy register endpoint.
    const user = this.sanitizeUser(found);
    const tokens = await this.generateTokens(found);

    return { user, tokens };
  }

  async refresh(refreshToken: string, validateAccess?: (userId: string) => Promise<void>): Promise<{ user: User; tokens: AuthTokens }> {
    let payload: { sub: string; jti: string };
    try {
      payload = this.jwtService.verify(refreshToken, {
        secret: this.refreshSecret,
      });
    } catch {
      throw new UnauthorizedException('Refresh token 无效或已过期');
    }

    // Check blacklist
    const isBlacklisted = await this.redis.get(`bl:${payload.jti}`);
    if (isBlacklisted) {
      throw new UnauthorizedException('Refresh token 已失效');
    }

    const found = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });

    if (!found || !found.isActive) {
      throw new UnauthorizedException('用户不存在或已禁用');
    }

    // 授权失败或 Logto 不可用时不签发新令牌，也不提前消耗原 refresh token。
    await validateAccess?.(found.id);
    await this.redis.set(`bl:${payload.jti}`, '1', 'EX', this.refreshExpiresSeconds);

    const user = this.sanitizeUser(found);
    const tokens = await this.generateTokens(found);

    return { user, tokens };
  }

  /** 登出：拉黑 refresh token。返回其所属 userId（供清理 Logto token 缓存等），无法解析时 null。 */
  async logout(refreshToken: string): Promise<string | null> {
    try {
      const payload = this.jwtService.verify(refreshToken, {
        secret: this.refreshSecret,
      });
      // Blacklist the refresh token
      await this.redis.set(
        `bl:${payload.jti}`,
        '1',
        'EX',
        this.refreshExpiresSeconds,
      );
      return typeof payload.sub === 'string' ? payload.sub : null;
    } catch {
      // Token already invalid — that's fine
      return null;
    }
  }

  private async generateTokens(user: { id: string; role: string }): Promise<AuthTokens> {
    const jti = crypto.randomUUID();

    // Explicitly pass expiresIn so token lifetimes don't silently depend on
    // JwtModule defaults — prevents a future JwtModule config change from
    // producing forever-tokens.
    const accessToken = this.jwtService.sign(
      {
        sub: user.id,
        role: user.role,
      },
      {
        expiresIn: ACCESS_TOKEN_EXPIRY,
      },
    );

    const refreshToken = this.jwtService.sign(
      { sub: user.id, jti },
      {
        secret: this.refreshSecret,
        expiresIn: REFRESH_TOKEN_EXPIRY,
      },
    );

    return { accessToken, refreshToken };
  }

  /**
   * 海外登录落库（Auth0，或切到 Logto 后的海外 Logto）。
   * provider=logto 时 Logto 用户 id 保留了 Auth0 的 user_id（导入时指定），先查 logto 身份，
   * 查不到再按同一 subject 回退到迁移前的 auth0 身份，因此迁移不用改 user_identities。
   */
  async loginWithAuth0(
    auth0Sub: string,
    profile: Auth0LoginProfile = {},
    context: AuthRequestContext = {},
    provider: 'auth0' | 'logto' = 'auth0',
  ): Promise<{ user: User; tokens: AuthTokens }> {
    const verifiedEmail = profile.email?.trim().toLowerCase() || undefined;
    if (verifiedEmail && profile.emailVerified !== true) {
      throw new UnauthorizedException('Email is not verified');
    }

    // 1. Look up by identity (provider, subject); logto falls back to the pre-migration auth0 row.
    const identity =
      (await this.prisma.userIdentity.findUnique({
        where: { provider_subject: { provider, subject: auth0Sub } },
        include: { user: true },
      })) ??
      (provider === 'logto'
        ? await this.prisma.userIdentity.findUnique({
            where: { provider_subject: { provider: 'auth0', subject: auth0Sub } },
            include: { user: true },
          })
        : null);

    if (identity?.user) {
      if (!identity.user.isActive) {
        throw new UnauthorizedException('Your account has been disabled');
      }
      await this.ensureDefaultFreePlan(identity.user);
      await this.ensurePersonalTenant(identity.user);
      await this.acceptPendingTenantInvites(identity.user, {
        email: profile.emailVerified === true ? verifiedEmail : null,
      });
      const updated = await this.prisma.$transaction(async (tx) => {
        await tx.userIdentity.update({
          where: { id: identity.id },
          data: {
            email: verifiedEmail ?? identity.email,
            emailVerified: identity.emailVerified || profile.emailVerified === true,
            raw: this.auth0IdentityRaw(profile),
          },
        });
        return tx.user.update({
          where: { id: identity.user.id },
          data: { lastLoginAt: new Date() },
        });
      });
      const user = this.sanitizeUser(updated);
      const tokens = await this.generateTokens(updated);
      return { user, tokens };
    }

    // 2. Existing local account email matches must pass an explicit link policy.
    if (verifiedEmail) {
      const existing = await this.prisma.user.findUnique({ where: { email: verifiedEmail } });
      if (existing) {
        if (!existing.isActive) {
          throw new UnauthorizedException('Your account has been disabled');
        }

        const decision = await this.auth0AccountLinkPolicy.canAutoLinkExistingUser({
          user: existing,
          profile: {
            ...profile,
            email: verifiedEmail,
            emailVerified: profile.emailVerified,
          },
        });
        if (!decision.allowed) {
          this.logger.warn(
            `${provider} email auto-link denied user=${existing.id} subject=${auth0Sub} ` +
              `reason=${decision.reason ?? 'unknown'} connection=${profile.connection ?? 'unknown'}`,
          );
          throw new ConflictException('This email already exists. Please sign in with your original method first.');
        }

        const updated = await this.prisma.$transaction(async (tx) => {
          await tx.userIdentity.create({
            data: {
              userId: existing.id,
              provider,
              subject: auth0Sub,
              email: verifiedEmail,
              emailVerified: profile.emailVerified ?? false,
              raw: this.auth0IdentityRaw(profile),
            },
          });
          return tx.user.update({
            where: { id: existing.id },
            data: { externalId: auth0Sub, lastLoginAt: new Date() },
          });
        });
        await this.ensureDefaultFreePlan(updated);
        await this.ensurePersonalTenant(updated);
        await this.acceptPendingTenantInvites(updated, { email: verifiedEmail });
        const user = this.sanitizeUser(updated);
        const tokens = await this.generateTokens(updated);
        return { user, tokens };
      }
    }

    // 3. Create new user + identity.
    const created = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: verifiedEmail ?? null,
          phone: null,
          password: '',
          nickname: verifiedEmail?.split('@')[0] || '',
          externalId: auth0Sub,
        },
      });
      await tx.userIdentity.create({
        data: {
          userId: user.id,
          provider,
          subject: auth0Sub,
          email: verifiedEmail,
          emailVerified: profile.emailVerified ?? false,
          raw: this.auth0IdentityRaw(profile),
        },
      });
      return user;
    });

    await this.ensurePersonalTenant(created);
    await this.acceptPendingTenantInvites(created, { email: verifiedEmail });
    await this.ensureDefaultFreePlan(created);
    const pendingAttribution = await this.consumePendingReferralAttribution(verifiedEmail);
    await this.attributeNewUser(created, { ...pendingAttribution, ...context });

    const user = this.sanitizeUser(created);
    const tokens = await this.generateTokens(created);
    return { user, tokens };
  }

  private auth0IdentityRaw(profile: Auth0LoginProfile): string {
    return JSON.stringify({
      connection: profile.connection ?? null,
      identityProvider: profile.identityProvider ?? null,
      organizationId: profile.organizationId ?? null,
    });
  }

  /**
   * Logto 登录（微信扫码 / 手机号 / 社会化）。与 loginWithAuth0 并行的独立通道，
   * 按 logto_sub → phone → email 三级匹配查找/绑定用户，均未命中则新建。
   * 微信用户常无 email，新建时 email 可空（下游依赖 email 的逻辑由首登补绑兜底）。
   *
   * 防账号接管：phone/email 命中已有用户时，仅当对应 verified 标记为 true
   * （OIDC verified claim 或本次请求刚过短信验证码）才允许把新 Logto 身份绑定上去 ——
   * Logto 侧 profile 可携带攻击者自填的未验证邮箱/手机号，直接绑定等于交出该用户的 JWT。
   * 已验证的 phone 与 email 分别命中不同用户时拒绝（归属冲突，留人工处理）。
   * 新建用户只持久化已验证的 email/phone，未验证的一律置空（防占用他人联系方式）。
   */

  async hasLocalAccount(account: string): Promise<boolean> {
    const value = account.trim();
    if (!value) return false;
    if (value.includes('@')) {
      const user = await this.prisma.user.findUnique({
        where: { email: value.toLowerCase() },
        select: { isActive: true },
      });
      return user?.isActive === true;
    }
    const phone = normalizeMainlandPhone(value);
    if (!phone) return false;
    const owner = await this.findCanonicalPhoneOwner(phone);
    return owner?.isActive === true;
  }

  async loginWithLogto(
    logtoSub: string,
    profile: {
      email?: string;
      emailVerified?: boolean;
      phone?: string;
      phoneVerified?: boolean;
    } = {},
    context: AuthRequestContext = {},
    provider: 'logto' = 'logto',
  ): Promise<{ user: User; tokens: AuthTokens }> {
    const email = profile.email?.trim().toLowerCase() || undefined;
    const phone = normalizeMainlandPhone(profile.phone);
    if (profile.phoneVerified === true && profile.phone && !phone) {
      throw new UnauthorizedException('Logto phone is invalid');
    }
    const emailVerified = profile.emailVerified === true && !!email;
    const phoneVerified = profile.phoneVerified === true && !!phone;

    // 1. 按 identity (provider=logto|logto, subject=idp sub)
    const identity = await this.prisma.userIdentity.findUnique({
      where: { provider_subject: { provider, subject: logtoSub } },
      include: { user: true },
    });
    if (identity?.user) {
      if (!identity.user.isActive) {
        throw new UnauthorizedException('账号已被禁用');
      }
      const [missingPhoneOwner, missingEmailOwner] = await Promise.all([
        phoneVerified && phone && !identity.user.phone
          ? this.findCanonicalPhoneOwner(phone)
          : null,
        emailVerified && email && !identity.user.email
          ? this.prisma.user.findUnique({ where: { email } })
          : null,
      ]);
      if (
        (missingPhoneOwner && missingPhoneOwner.id !== identity.user.id)
        || (missingEmailOwner && missingEmailOwner.id !== identity.user.id)
      ) {
        throw new ConflictException('已验证联系方式属于其他平台账号，请联系管理员处理');
      }
      let updated;
      try {
        const phoneData = phoneVerified && phone && !identity.user.phone
          ? this.phoneLookup.writeData(phone)
          : {};
        updated = await this.prisma.$transaction(async (tx) => {
          await tx.userIdentity.update({
            where: { id: identity.id },
            data: {
              email: emailVerified ? email : identity.email,
              emailVerified: identity.emailVerified || emailVerified,
              raw: this.logtoIdentityRaw(identity.raw, phone, phoneVerified),
            },
          });
          return tx.user.update({
            where: { id: identity.user.id },
            data: {
              lastLoginAt: new Date(),
              ...phoneData,
              ...(emailVerified && email && !identity.user.email ? { email } : {}),
            },
          });
        });
      } catch (error) {
        if ((error as { code?: string } | null)?.code === 'P2002') {
          throw new ConflictException('已验证联系方式刚被其他账号绑定，请重试或联系管理员');
        }
        throw error;
      }
      await this.ensureDefaultFreePlan(updated);
      await this.ensurePersonalTenant(updated);
      await this.acceptPendingTenantInvites(updated, {
        email: emailVerified === true ? email : null,
        phone: phoneVerified === true ? phone : null,
      });
      const user = this.sanitizeUser(updated);
      const tokens = await this.generateTokens(updated);
      return { user, tokens };
    }

    // 2. 按 phone / email 匹配已有用户，归属已验证才允许绑定 Logto 身份
    const phoneOwner = phoneVerified && phone
      ? await this.findCanonicalPhoneOwner(phone)
      : null;
    const emailOwner = emailVerified && email
      ? await this.prisma.user.findUnique({ where: { email } })
      : null;
    const verifiedPhoneOwner = phoneVerified === true ? phoneOwner : null;
    const verifiedEmailOwner = emailVerified === true ? emailOwner : null;
    // 已验证的 phone 和 email 分别命中两个不同本地用户：归属冲突，静默二选一会把
    // 身份绑错号，拒绝并留给人工处理
    if (
      verifiedPhoneOwner &&
      verifiedEmailOwner &&
      verifiedPhoneOwner.id !== verifiedEmailOwner.id
    ) {
      throw new ConflictException('该手机号与邮箱分属不同账号，请联系管理员处理');
    }
    const existing = verifiedPhoneOwner ?? verifiedEmailOwner;
    if (existing) {
      if (!existing.isActive) {
        throw new UnauthorizedException('账号已被禁用');
      }
      // 事务：身份绑定与用户更新要么都成要么都不成，防并发请求留下半绑状态
      let updated;
      try {
        const phoneData = phoneVerified && phone && !existing.phone && !phoneOwner
          ? this.phoneLookup.writeData(phone)
          : {};
        updated = await this.prisma.$transaction(async (tx) => {
          await tx.userIdentity.create({
            data: {
              userId: existing.id,
              provider,
              subject: logtoSub,
              email,
              emailVerified: emailVerified ?? false,
              raw: this.logtoIdentityRaw(undefined, phone, phoneVerified),
            },
          });
          return tx.user.update({
            where: { id: existing.id },
            data: {
              externalId: logtoSub,
              lastLoginAt: new Date(),
              ...phoneData,
              ...(emailVerified && email && !existing.email && !emailOwner ? { email } : {}),
            },
          });
        });
      } catch (error) {
        if ((error as { code?: string } | null)?.code === 'P2002') {
          throw new ConflictException('已验证联系方式刚被其他账号绑定，请重试或联系管理员');
        }
        throw error;
      }
      await this.ensureDefaultFreePlan(updated);
      await this.ensurePersonalTenant(updated);
      await this.acceptPendingTenantInvites(updated, {
        email: emailVerified === true ? email : null,
        phone: phoneVerified === true ? phone : null,
      });
      const user = this.sanitizeUser(updated);
      const tokens = await this.generateTokens(updated);
      return { user, tokens };
    }

    // 3. 新建用户 + 身份（事务：防并发下产生无身份的孤儿用户）。
    // 只持久化归属已验证的 email/phone：未验证的值可能是攻击者自填的他人联系方式，
    // 落库即占用（他人后续注册撞唯一约束），一律置空。
    const created = await this.prisma.$transaction(async (tx) => {
      const persistedPhone = phoneVerified === true && !phoneOwner ? phone : null;
      const user = await tx.user.create({
        data: {
          email: emailVerified === true && !emailOwner ? email : null,
          ...this.phoneLookup.writeData(persistedPhone),
          password: '',
          nickname: email?.split('@')[0] || phone || '',
          externalId: logtoSub,
        },
      });
      await tx.userIdentity.create({
        data: {
          userId: user.id,
          provider,
          subject: logtoSub,
          email,
          emailVerified: emailVerified ?? false,
          raw: this.logtoIdentityRaw(undefined, phone, phoneVerified),
        },
      });
      return user;
    });

    await this.ensurePersonalTenant(created);
    await this.acceptPendingTenantInvites(created, {
      email: emailVerified === true ? email : null,
      phone: phoneVerified === true ? phone : null,
    });
    await this.ensureDefaultFreePlan(created);
    await this.attributeNewUser(created, context);

    const user = this.sanitizeUser(created);
    const tokens = await this.generateTokens(created);
    return { user, tokens };
  }

  private logtoIdentityRaw(
    currentRaw: string | undefined,
    phone: string | undefined,
    phoneVerified: boolean,
  ): string {
    let verifiedPhone: string | null = null;
    try {
      const current = JSON.parse(currentRaw || '{}') as Record<string, unknown>;
      verifiedPhone = typeof current.verifiedPhone === 'string'
        ? current.verifiedPhone
        : null;
    } catch {
      // 历史 raw 不可信时只使用本次登录产生的验证证据。
    }
    if (phoneVerified && phone) verifiedPhone = phone;
    return JSON.stringify({ verifiedPhone });
  }

  async ensureDefaultFreePlan(userOrId: string | BillingUserSnapshot): Promise<void> {
    const userId = typeof userOrId === 'string' ? userOrId : userOrId.id;
    if (!userId) return;
    const user = typeof userOrId === 'string'
      ? undefined
      : this.toBillingUserSnapshot(userOrId);

    try {
      await this.onboardingProvisioning.enqueueDefaultFreePlan(user ?? userId, 'register_free');
    } catch (err) {
      await this.recordOnboardingProvisioningFailure(userId, 'default_free_plan', err);
    }
  }

  /**
   * Fail closed if historical +86/86/canonical rows resolve to more than one
   * account. Choosing an arbitrary row here would bind or authenticate the
   * verified phone against the wrong platform identity.
   */
  private async findCanonicalPhoneOwner(phone: string) {
    return this.phoneLookup.findUser(phone);
  }

  private async ensurePersonalTenant(user: {
    id: string;
    email?: string | null;
    nickname?: string | null;
  }): Promise<void> {
    if (!this.tenantService) return;
    try {
      await this.tenantService.ensurePersonalTenantForUser(user);
    } catch (err) {
      await this.recordOnboardingProvisioningFailure(user.id, 'personal_tenant', err);
    }
  }

  private async acceptPendingTenantInvites(user: {
    id: string;
    email?: string | null;
    phone?: string | null;
    nickname?: string | null;
    isActive?: boolean | null;
  }, verifiedContacts: {
    email?: string | null;
    phone?: string | null;
  }): Promise<void> {
    if (!this.tenantService) return;
    try {
      await this.tenantService.acceptPendingInvitesForUser(user, verifiedContacts);
    } catch (err) {
      this.logger.warn(
        `tenant invite acceptance failed user=${user.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async recordOnboardingProvisioningFailure(
    userId: string,
    step: 'default_free_plan' | 'personal_tenant' | 'growth_attribution',
    err: unknown,
  ): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    this.logger.error(`onboarding provisioning failed step=${step} user=${userId}: ${message}`);
    try {
      await this.redis.set(
        `onboarding:provisioning_failed:${userId}:${step}`,
        JSON.stringify({ userId, step, message, failedAt: new Date().toISOString() }),
        'EX',
        7 * 24 * 3600,
      );
    } catch (redisErr) {
      this.logger.error(
        `failed to record onboarding provisioning failure user=${userId} step=${step}: ${
          redisErr instanceof Error ? redisErr.message : String(redisErr)
        }`,
      );
    }
  }

  private toBillingUserSnapshot(user: BillingUserSnapshot): BillingUserSnapshot {
    const updatedAt = (user as BillingUserSnapshot & { updatedAt?: Date | string | null }).updatedAt;
    const sourceUpdatedAt = updatedAt
      ? (updatedAt instanceof Date ? updatedAt : new Date(updatedAt))
      : null;
    return {
      id: user.id,
      email: user.email ?? null,
      phone: user.phone ?? null,
      nickname: user.nickname ?? null,
      isActive: user.isActive ?? true,
      sourceUpdatedAt: sourceUpdatedAt && !Number.isNaN(sourceUpdatedAt.getTime())
        ? sourceUpdatedAt.toISOString()
        : null,
    };
  }

  sanitizeUser(user: {
    id: string;
    email: string | null;
    phone: string | null;
    nickname: string;
    avatar: string | null;
    preferredLanguage?: string | null;
    role: string;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
  }): User {
    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      nickname: user.nickname,
      avatar: user.avatar,
      preferredLanguage:
        user.preferredLanguage === 'zh' || user.preferredLanguage === 'en'
          ? user.preferredLanguage
          : null,
      role: user.role as User['role'],
      isActive: user.isActive,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }
}
