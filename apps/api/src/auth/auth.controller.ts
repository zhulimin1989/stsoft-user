import {
  Controller,
  Post,
  Get,
  Body,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  HttpException,
  BadRequestException,
  ConflictException,
  UnauthorizedException,
  ForbiddenException,
  Header,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FastifyRequest, FastifyReply } from 'fastify';
import { AuthService, AuthTokens, type ReferralAttributionContext } from './auth.service';
import { clearSessionCookies, sessionCookieOptions } from './session-cookies';
import { Auth0VerifiedProfile, Auth0VerifierService } from './auth0-verifier.service';
import { LogtoService, LOGTO_PASSWORD_CONNECTION, normalizeMainlandCountryCode } from './logto.service';
import { LogtoAccountNotFoundError } from './logto.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { CaptchaService } from './aliyun-captcha.service';
import { OAUTH_PUBLIC_KEYS } from './oauth-public-keys';
import { RuntimeConfigService, AuthProvider } from '../runtime-config/runtime-config.service';
import { resolveRealnameMode, isProductionEnv } from '../verification/verification.service';
import { RateLimitService } from '../common/rate-limit/rate-limit.service';
import {
  auth0LoginSchema,
  auth0RegisterSchema,
  logtoEmailRegisterSchema,
  logtoEmailSendSchema,
  logtoForgotEmailSendSchema,
  logtoForgotEmailResetSchema,
  logtoEmailCodeSendSchema,
  overseasLogtoEmailRegisterSchema,
  logtoPasswordResetSchema,
  registerSchema,
  loginSchema,
} from './auth.dto';
import {
  forgotPasswordSendSchema,
  forgotPasswordResetSchema,
  phoneField,
} from '@ruidong/shared';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { ApiResponse, ErrorCode, User, REFRESH_TOKEN_EXPIRY } from '@ruidong/shared';

type Auth0Payload = Auth0VerifiedProfile;

const DEFAULT_DEV_AUTH_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
] as const;

function splitEnvList(value?: string | null): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function firstHeader(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0]?.trim() || null;
  return value?.trim() || null;
}



function parseDuration(d: string): number {
  const match = d.match(/^(\d+)([smhd])$/);
  if (!match) return 604800;
  const num = parseInt(match[1]);
  const multipliers: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
  return num * (multipliers[match[2]] || 86400) * 1000; // ms
}

/** 规范化账号维度限流键值：邮箱 trim+lowercase、手机号 trim，空则回退 'unknown'。 */
function normalizeAccountKey(account?: string | null): string {
  return (account ?? '').trim().toLowerCase() || 'unknown';
}

function optionalBodyString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function optionalBodyBoolean(record: Record<string, unknown>, key: string): boolean | null {
  return typeof record[key] === 'boolean' ? record[key] : null;
}

function referralAttributionFromBody(body: unknown): ReferralAttributionContext {
  if (!body || typeof body !== 'object') return {};
  const record = body as Record<string, unknown>;
  const attribution: ReferralAttributionContext = {};
  const referralCode =
    optionalBodyString(record, 'referralCode') ??
    optionalBodyString(record, 'ref');
  const deviceId = optionalBodyString(record, 'deviceId');
  const utmSource = optionalBodyString(record, 'utmSource');
  const utmMedium = optionalBodyString(record, 'utmMedium');
  const utmCampaign = optionalBodyString(record, 'utmCampaign');
  const utmContent = optionalBodyString(record, 'utmContent');
  const utmTerm = optionalBodyString(record, 'utmTerm');
  const landingUrl = optionalBodyString(record, 'landingUrl');
  const capturedAt = optionalBodyString(record, 'capturedAt');
  const referrer = optionalBodyString(record, 'referrer');
  const analyticsConsent = optionalBodyBoolean(record, 'analyticsConsent');
  const analyticsClientId = optionalBodyString(record, 'analyticsClientId');

  if (referralCode) attribution.referralCode = referralCode;
  if (deviceId) attribution.deviceId = deviceId;
  if (utmSource) attribution.utmSource = utmSource;
  if (utmMedium) attribution.utmMedium = utmMedium;
  if (utmCampaign) attribution.utmCampaign = utmCampaign;
  if (utmContent) attribution.utmContent = utmContent;
  if (utmTerm) attribution.utmTerm = utmTerm;
  if (landingUrl) attribution.landingUrl = landingUrl;
  if (capturedAt) attribution.capturedAt = capturedAt;
  if (referrer) attribution.referrer = referrer;
  if (analyticsConsent !== null) attribution.analyticsConsent = analyticsConsent;
  if (analyticsClientId) attribution.analyticsClientId = analyticsClientId;

  return attribution;
}

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly auth0Verifier: Auth0VerifierService,
    private readonly logtoService: LogtoService,
    private readonly runtimeConfig: RuntimeConfigService,
    private readonly rateLimit: RateLimitService,
    private readonly configService: ConfigService,
    private readonly captchaService: CaptchaService,
    private readonly phoneLookup: PhoneLookupService,
  ) {}

  /**
   * 限流检查（委托共享 RateLimitService）。维度可为 IP / 规范化账号 / 目标手机号等，
   * 同一接口可叠加多道维度（防换 IP 绕过单一维度）。超限抛 429。
   */
  private async checkRateLimit(key: string, dimension: string, limit: number, windowSeconds: number): Promise<void> {
    await this.rateLimit.hit(key, dimension, limit, windowSeconds);
  }

  /** 解析当前生效的登录身份源。国内固定使用 Logto；登录通道门禁以部署区域为准。 */
  private resolveProvider(): Promise<AuthProvider> {
    return this.runtimeConfig.getAuthProvider();
  }

  private isDomestic(): Promise<boolean> {
    return this.runtimeConfig.isDomestic();
  }

  /**
   * 登录通道按 region 隔离：国内端点只在 domestic 开放，海外端点只在 overseas 开放。
   * 国内认证直接使用 Logto，不允许回退 Authing。海外 Auth0 迁移另行实施。
   */
  private async assertProviderAllowsIdp(idp: 'auth0' | 'logto'): Promise<void> {
    const region = await this.runtimeConfig.getRegion();
    if (idp === 'logto' && region !== 'domestic') {
      throw new ForbiddenException(`当前部署区域为「${region}」，已禁用国内登录通道`);
    }
    if (idp === 'auth0' && region !== 'overseas') {
      throw new ForbiddenException(`当前部署区域为「${region}」，已禁用海外登录通道`);
    }
  }

  private usesLogto(): boolean {
    return this.configService.get<string>('AUTH_IDP')?.trim().toLowerCase() === 'logto';
  }

  /** 海外 Logto 专属端点：要求 region=overseas 且 AUTH_IDP=logto，否则视为端点未开放。 */
  private async requireOverseasLogto(): Promise<LogtoService> {
    await this.assertProviderAllowsIdp('auth0');
    if (!this.usesLogto() || !this.logtoService) {
      throw new ForbiddenException('This sign-in method is not enabled.');
    }
    return this.logtoService;
  }

  private async loginWithDomesticIdp(
    identity: { sub: string; email?: string; emailVerified?: boolean; phone?: string; phoneVerified?: boolean },
    context: ReferralAttributionContext & { ip?: string },
  ) {
    await this.logtoService.assertApplicationAccess(identity.sub);
    return this.authService.loginWithLogto(
      identity.sub,
      {
        email: identity.email,
        emailVerified: identity.emailVerified,
        phone: identity.phone,
        phoneVerified: identity.phoneVerified,
      },
      context,
      this.logtoService.identityProvider(),
    );
  }

  /**
   * 公开下发完整部署快照。region 是唯一真相源，provider 由 region 派生；
   * 生产环境没有快照或 PLATFORM_REGION 时 fail-closed，绝不默认 Auth0。
   * - oauth：仅公开参数（白名单），逐字段回退后端 env。绝不返回任何 Secret。
   */
  @Public()
  @Get('config')
  @Header('Cache-Control', 'no-store, max-age=0')
  async getRuntimeConfig(): Promise<
    ApiResponse<{
      version: string;
      provider: AuthProvider;
      oauth: Record<string, string>;
      branding?: {
        siteName?: string;
        logoUrl?: string;
        themeColor?: string;
        faviconUrl?: string;
        homeUrl?: string;
      };
      realnameMode: 'fake' | 'aliyun';
      platform: Awaited<ReturnType<RuntimeConfigService['getPlatformConfig']>>;
      features: {
        phoneMemberInvites: boolean;
        logtoSmsEnabled: boolean;
      };
      // 公网网关地址（展示给用户调用 API 用），按环境由 configmap 注入；
      // 缺省时由前端构建配置或公开网关默认值兜底。
      publicGatewayBaseUrl?: string;
    }>
  > {
    const deployment = await this.runtimeConfig.getDeploymentConfig();
    const provider = this.runtimeConfig.effectiveProvider(deployment.provider);
    const platform = {
      region: deployment.region,
      currency: deployment.currency,
      ...(deployment.defaultLanguage ? { defaultLanguage: deployment.defaultLanguage } : {}),
    };

    // 实名模式（与后端提交校验同源，见 resolveRealnameMode）：生产环境一律 'aliyun'（真实，
    // fail-closed）；非生产 REALNAME_FAKE_PASS=false → 'aliyun'，缺省/其它 → 'fake'（过渡，提交直接通过）。
    // 前端两种模式都用同一张表单；'aliyun' 时展示并强制《个人信息处理授权》勾选 + 上送 consentVersion。
    const realnameMode: 'fake' | 'aliyun' = resolveRealnameMode(
      this.configService.get<string>('REALNAME_FAKE_PASS'),
      isProductionEnv((k) => this.configService.get<string>(k)),
    );

    // OAuth 公开参数：白名单字段 = 下发值 ?? 后端 env 兜底。仅公开参数，无 Secret。
    const oauthStored = deployment.oauth as Record<string, unknown>;
    const envFallback: Record<string, string | undefined> = {
      auth0Domain: this.configService.get<string>('AUTH0_DOMAIN'),
      auth0ClientId: this.configService.get<string>('AUTH0_CLIENT_ID'),
      auth0DbConnection: this.configService.get<string>('AUTH0_DB_CONNECTION'),
      logtoAppHost: this.configService.get<string>('LOGTO_DOMESTIC_ENDPOINT')
        ?? this.configService.get<string>('LOGTO_ENDPOINT'),
      logtoAppId: this.configService.get<string>('LOGTO_DOMESTIC_APP_ID')
        ?? this.configService.get<string>('LOGTO_APP_ID'),
      logtoWechatConnectorId: this.configService.get<string>('LOGTO_WECHAT_CONNECTOR_ID'),
    };
    const oauth: Record<string, string> = {};
    for (const key of OAUTH_PUBLIC_KEYS) {
      const raw = oauthStored?.[key];
      const value = (typeof raw === 'string' && raw.trim() ? raw.trim() : undefined) ?? envFallback[key];
      if (typeof value === 'string' && value) oauth[key] = value;
    }

    // 公网网关地址：读 PUBLIC_GATEWAY_BASE_URL（裸 host），去尾斜杠；无配置则省略该字段。
    const rawGateway = this.configService.get<string>('PUBLIC_GATEWAY_BASE_URL')?.trim();
    const publicGatewayBaseUrl = rawGateway ? rawGateway.replace(/\/+$/, '') : undefined;

    return {
      code: 0,
      message: 'ok',
      data: {
        version: deployment.version,
        provider,
        oauth,
        ...(deployment.branding ? { branding: deployment.branding } : {}),
        realnameMode,
        platform,
        features: {
          phoneMemberInvites: this.runtimeConfig.phoneMemberInvitesEnabled(),
        logtoSmsEnabled: this.configService.get<string>('LOGTO_SMS_ENABLED') === 'true',
        },
        ...(publicGatewayBaseUrl ? { publicGatewayBaseUrl } : {}),
      },
    };
  }

  @Public()
  @Post('register')
  async register(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<{ user: User }>> {
    // 限流: 3 次/分钟/IP
    await this.checkRateLimit('auth:register', req.ip, 3, 60);
    // 国内版（logto）禁止本地账号注册（对称于下方 /auth/login 的拦截）：本地注册会绕过
    // Logto 邮箱/手机验证、占用未验证的 phone/email 并直接签发 JWT，更可被用于账号预劫持
    // ——攻击者预注册受害者手机号，受害者日后走 Logto 短信登录时身份会被绑到攻击者那行
    // user 上（见 loginWithLogto 的 phone 归属匹配）。国内版注册统一走 Logto 验证链路
    // （/auth/logto/email-register；手机号经登录验证码 autoRegister 自动建号）。
    if (await this.isDomestic()) {
      throw new ForbiddenException('当前为国内版登录身份源，请使用手机号验证码或邮箱验证码注册');
    }

    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }

    const { user, tokens } = await this.authService.register(parsed.data, {
      ip: req.ip,
      ...referralAttributionFromBody(body),
    });
    this.setTokenCookies(res, tokens);

    return { code: 0, message: '注册成功', data: { user } };
  }

  // 邀请链接点击埋点(访客落地即上报,无需登录)。fire-and-forget,总是 200。
  @Public()
  @Post('referral-click')
  @HttpCode(HttpStatus.OK)
  async referralClick(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<null>> {
    // 限流: 60 次/分钟/IP,防刷点击
    await this.checkRateLimit('auth:referral-click', req.ip, 60, 60);
    const attribution = referralAttributionFromBody(body);
    if (attribution.referralCode) {
      this.authService.recordReferralClick(
        {
          referralCode: attribution.referralCode,
          visitorKey: attribution.deviceId,
          referrer: attribution.referrer,
          utmSource: attribution.utmSource,
          utmMedium: attribution.utmMedium,
          utmCampaign: attribution.utmCampaign,
          utmContent: attribution.utmContent,
        },
        req.ip,
      );
    }
    return { code: 0, message: 'ok', data: null };
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<{ user: User }>> {
    // 限流: 10 次/分钟/IP
    await this.checkRateLimit('auth:login', req.ip, 10, 60);
    // logto（国内版）模式下密码/手机真值在 Logto：本地 /auth/login 会绕过 Logto、
    // 直接校验本地 users.password（历史本地密码仍可登录），与「改密只改 Logto 密码」冲突，故禁用。
    // 国内版登录请走 Logto 通道（手机验证码 / 手机号+密码，经 /auth/logto/*）。
    if (await this.isDomestic()) {
      throw new ForbiddenException('当前为国内版登录身份源，请使用手机号验证码或手机号+密码登录');
    }

    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }

    // 账号维度限流（IP 维度之外再加一道）：分布式撞库会换 IP 绕过单 IP 10/min，
    // 按规范化账号(email/phone)限流可挡住针对单一账号的爆破。
    await this.checkRateLimit(
      'auth:login:acct',
      normalizeAccountKey(parsed.data.email ?? parsed.data.phone),
      10,
      300,
    );

    const { user, tokens } = await this.authService.login(parsed.data, {
      ip: req.ip,
    });
    this.setTokenCookies(res, tokens);

    return { code: 0, message: '登录成功', data: { user } };
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<{ user: User }>> {
    const refreshToken = (req.cookies as Record<string, string>)?.refresh_token;
    if (!refreshToken) {
      throw new BadRequestException('缺少 refresh token');
    }

    const validateAccess = await this.isDomestic()
      ? (userId: string) => this.logtoService.assertSessionApplicationAccess(userId)
      : undefined;
    const { user, tokens } = await this.authService.refresh(refreshToken, validateAccess);
    this.setTokenCookies(res, tokens);

    return { code: 0, message: '刷新成功', data: { user } };
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<null>> {
    const refreshToken = (req.cookies as Record<string, string>)?.refresh_token;
    if (refreshToken) {
      const userId = await this.authService.logout(refreshToken);
      // 同时清除缓存的 Logto access_token：登出后再注销须重新登录
      if (userId) await this.logtoService.clearUserAccessToken(userId);
    }

    clearSessionCookies(res);

    return { code: 0, message: '已登出', data: null };
  }

  @Public()
  @Post('auth0-login')
  @HttpCode(HttpStatus.OK)
  async auth0Login(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<{ user: User }>> {
    await this.checkRateLimit('auth:auth0-login', req.ip, 10, 60);
    await this.assertProviderAllowsIdp('auth0');

    const parsed = auth0LoginSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }

    if (this.usesLogto()) {
      const logto = await this.requireOverseasLogto();
      await this.checkRateLimit('auth:auth0-login:acct', normalizeAccountKey(parsed.data.email), 10, 300);
      const { identity, accessToken, expiresIn } = await logto.loginByAccountPassword(
        parsed.data.email,
        parsed.data.password,
      );
      const { user, tokens } = await this.authService.loginWithAuth0(
        identity.sub,
        {
          email: identity.email,
          emailVerified: identity.emailVerified,
          connection: LOGTO_PASSWORD_CONNECTION,
        },
        { ip: req.ip, ...referralAttributionFromBody(body) },
        'logto',
      );
      await this.logtoService.cacheUserAccessToken(user.id, accessToken, expiresIn);
      this.setTokenCookies(res, tokens);
      return { code: 0, message: 'Signed in successfully', data: { user } };
    }

    const connection = this.auth0DatabaseConnection();
    const tokenData = await this.exchangeAuth0Password(parsed.data.email, parsed.data.password);
    let auth0Payload: Auth0Payload | null = null;
    if (tokenData.id_token) {
      auth0Payload = await this.auth0Verifier.verify(tokenData.id_token);
    }
    if (!auth0Payload && tokenData.access_token) {
      auth0Payload = await this.auth0Verifier.verify(tokenData.access_token);
    }
    if (!auth0Payload) {
      throw new UnauthorizedException('Auth0 authentication failed');
    }
    this.assertVerifiedAuth0Email(auth0Payload);

    const { user, tokens } = await this.authService.loginWithAuth0(
      auth0Payload.sub,
      {
        ...auth0Payload,
        connection: auth0Payload.connection ?? connection,
      },
      { ip: req.ip, ...referralAttributionFromBody(body) },
    );
    this.setTokenCookies(res, tokens);

    return { code: 0, message: 'Signed in successfully', data: { user } };
  }

  @Public()
  @Post('auth0-register')
  @HttpCode(HttpStatus.OK)
  async auth0Register(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<{ email: string }>> {
    await this.checkRateLimit('auth:auth0-register', req.ip, 3, 60);
    await this.assertProviderAllowsIdp('auth0');

    if (this.usesLogto()) {
      throw new BadRequestException('Please sign up with an email verification code.');
    }

    const parsed = auth0RegisterSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }

    const domain = this.configService.get<string>('AUTH0_DOMAIN');
    const clientId = this.configService.get<string>('AUTH0_CLIENT_ID');
    const connection = this.auth0DatabaseConnection();
    if (!domain || !clientId || !connection) {
      throw new BadRequestException('Auth0 is not configured');
    }

    const payload = {
      client_id: clientId,
      connection,
      email: parsed.data.email,
      password: parsed.data.password,
      ...(parsed.data.nickname
        ? {
            name: parsed.data.nickname,
            nickname: parsed.data.nickname,
            user_metadata: { nickname: parsed.data.nickname },
          }
        : {}),
    };

    const signupRes = await fetch(`https://${domain}/dbconnections/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const signupPayload = await this.readAuth0Response(signupRes);
    if (!signupRes.ok) {
      this.throwAuth0SignupError(signupPayload);
    }

    const attribution = referralAttributionFromBody(body);
    if (Object.keys(attribution).length > 0) {
      await this.authService.rememberPendingReferralAttribution(parsed.data.email, {
        ip: req.ip,
        ...attribution,
      });
    }

    return {
      code: 0,
      message: 'Registration successful. Please verify your email before signing in.',
      data: { email: parsed.data.email },
    };
  }

  @Public()
  @Post('auth0-callback')
  @HttpCode(HttpStatus.OK)
  async auth0Callback(
    @Body() body: { token?: string; code?: string; redirectUri?: string },
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<{ user: User }>> {
    await this.checkRateLimit('auth:auth0', req.ip, 10, 60);
    await this.assertProviderAllowsIdp('auth0');

    if (this.usesLogto()) {
      const logto = await this.requireOverseasLogto();
      if (!body.code) throw new BadRequestException('Missing authorization code');
      const identity = await logto.exchangeOverseasCode(
        body.code,
        this.resolveAuth0CallbackRedirectUri(body.redirectUri, req),
      );
      if (!identity.email) {
        throw new UnauthorizedException('No email was returned; cannot complete sign in.');
      }
      if (!identity.emailVerified) {
        throw new UnauthorizedException('Please verify your email before signing in.');
      }
      const { user, tokens } = await this.authService.loginWithAuth0(
        identity.sub,
        { email: identity.email, emailVerified: true, connection: identity.connection },
        { ip: req.ip, ...referralAttributionFromBody(body) },
        'logto',
      );
      this.setTokenCookies(res, tokens);
      return { code: 0, message: 'Signed in successfully', data: { user } };
    }

    let auth0Payload: Auth0Payload | null = null;

    if (body.token) {
      auth0Payload = await this.auth0Verifier.verify(body.token);
    } else if (body.code) {
      // 用授权码换 token
      const domain = this.configService.get<string>('AUTH0_DOMAIN');
      const clientId = this.configService.get<string>('AUTH0_CLIENT_ID');
      const clientSecret = this.configService.get<string>('AUTH0_CLIENT_SECRET');
      if (!domain || !clientId || !clientSecret) {
        throw new BadRequestException('Auth0 is not configured');
      }

      const tokenRes = await fetch(`https://${domain}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: clientId,
          client_secret: clientSecret,
          code: body.code,
          redirect_uri: this.resolveAuth0CallbackRedirectUri(body.redirectUri, req),
        }),
      });

      if (!tokenRes.ok) {
        const err = await tokenRes.text();
        throw new UnauthorizedException(`Auth0 authorization code exchange failed: ${err}`);
      }

      const tokenData = await tokenRes.json();
      if (tokenData.id_token) {
        auth0Payload = await this.auth0Verifier.verify(tokenData.id_token);
      }
      if (!auth0Payload && tokenData.access_token) {
        auth0Payload = await this.auth0Verifier.verify(tokenData.access_token);
      }
    } else {
      throw new BadRequestException('Missing Auth0 token or code');
    }

    if (!auth0Payload) {
      throw new UnauthorizedException('Auth0 authentication failed');
    }
    this.assertVerifiedAuth0Email(auth0Payload);

    const { user, tokens } = await this.authService.loginWithAuth0(
      auth0Payload.sub,
      auth0Payload,
      { ip: req.ip, ...referralAttributionFromBody(body) },
    );
    this.setTokenCookies(res, tokens);

    return { code: 0, message: 'Signed in successfully', data: { user } };
  }

  /** 海外 Logto：发邮箱验证码（注册 / 找回密码）。找回密码对未注册邮箱静默成功，不暴露账号是否存在。 */
  @Public()
  @Post('logto/email/send-code')
  @HttpCode(HttpStatus.OK)
  async logtoSendEmailCode(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<null>> {
    await this.checkRateLimit('auth:logto-email-code', req.ip, 5, 60);
    const logto = await this.requireOverseasLogto();
    const parsed = logtoEmailCodeSendSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    // 目标邮箱维度再限一道，防换 IP 对同一邮箱轰炸。
    await this.checkRateLimit('auth:logto-email-code:target', parsed.data.email, 5, 600);
    if (parsed.data.scene === 'reset') {
      await logto.sendResetPasswordEmail(parsed.data.email);
    } else {
      await logto.sendRegisterEmail(parsed.data.email);
    }
    return { code: 0, message: 'Verification code sent', data: null };
  }

  /** 海外 Logto：邮箱验证码 + 密码注册，成功后直接登录。 */
  @Public()
  @Post('logto/register')
  @HttpCode(HttpStatus.OK)
  async logtoRegister(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<{ user: User }>> {
    await this.checkRateLimit('auth:logto-register', req.ip, 5, 60);
    const logto = await this.requireOverseasLogto();
    const parsed = overseasLogtoEmailRegisterSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    const { identity, accessToken, expiresIn } = await logto.registerOverseasByEmailCode(
      parsed.data.email,
      parsed.data.code,
      parsed.data.password,
      parsed.data.nickname || undefined,
    );
    const { user, tokens } = await this.authService.loginWithAuth0(
      identity.sub,
      { email: identity.email, emailVerified: true, connection: LOGTO_PASSWORD_CONNECTION },
      { ip: req.ip, ...referralAttributionFromBody(body) },
      'logto',
    );
    await this.logtoService.cacheUserAccessToken(user.id, accessToken, expiresIn);
    this.setTokenCookies(res, tokens);
    return { code: 0, message: 'Registration successful', data: { user } };
  }

  /** 海外 Logto：邮箱验证码重置密码（未登录）。 */
  async logtoResetPassword(
    body: unknown,
    req: FastifyRequest,
  ): Promise<ApiResponse<null>> {
    await this.checkRateLimit('auth:logto-reset', req.ip, 5, 60);
    const logto = await this.requireOverseasLogto();
    const parsed = logtoPasswordResetSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    await this.checkRateLimit('auth:logto-reset:target', parsed.data.email, 5, 600);
    await logto.resetPasswordByEmail(parsed.data.email, parsed.data.code, parsed.data.newPassword);
    return { code: 0, message: 'Password reset. Please sign in with your new password.', data: null };
  }

  private assertVerifiedAuth0Email(auth0Payload: Auth0Payload): void {
    if (!auth0Payload.email) {
      throw new UnauthorizedException('Auth0 did not return an email; cannot complete sign in.');
    }
    if (auth0Payload.emailVerified !== true) {
      throw new UnauthorizedException('Please verify your email before signing in.');
    }
  }

  private resolveAuth0CallbackRedirectUri(
    requestedRedirectUri: string | undefined,
    req: FastifyRequest,
  ): string {
    const candidate = requestedRedirectUri?.trim() || this.defaultAuth0CallbackRedirectUri(req);
    if (!candidate) {
      throw new BadRequestException('Missing Auth0 callback redirectUri');
    }
    const normalized = normalizeHttpUrl(candidate);
    if (!normalized) {
      throw new BadRequestException('Invalid Auth0 callback redirectUri format');
    }
    const allowed = this.allowedAuth0CallbackRedirectUris();
    if (!allowed.has(normalized)) {
      throw new BadRequestException('Auth0 callback redirectUri is not allowed');
    }
    return normalized;
  }

  private defaultAuth0CallbackRedirectUri(req: FastifyRequest): string | null {
    const origin = firstHeader(req.headers.origin);
    if (!origin) return null;
    const normalizedOrigin = normalizeHttpUrl(origin);
    if (!normalizedOrigin) return null;
    return new URL('/auth-callback', normalizedOrigin).toString();
  }

  private allowedAuth0CallbackRedirectUris(): Set<string> {
    const configuredRedirects = splitEnvList(
      this.configService.get<string>('AUTH0_CALLBACK_REDIRECT_URIS'),
    );
    const configuredOrigins = [
      ...splitEnvList(this.configService.get<string>('USER_CORS_ORIGINS')),
      ...splitEnvList(this.configService.get<string>('CORS_ORIGINS')),
      ...(this.includeDefaultDevAuthOrigins() ? DEFAULT_DEV_AUTH_ORIGINS : []),
    ];
    const values = [
      ...configuredRedirects,
      ...configuredOrigins.map((origin) => {
        const normalizedOrigin = normalizeHttpUrl(origin);
        return normalizedOrigin ? new URL('/auth-callback', normalizedOrigin).toString() : '';
      }),
    ];
    return new Set(
      values
        .map((value) => normalizeHttpUrl(value))
        .filter((value): value is string => Boolean(value)),
    );
  }

  private includeDefaultDevAuthOrigins(): boolean {
    const nodeEnv = this.configService.get<string>('NODE_ENV') ?? process.env.NODE_ENV;
    const appEnv = this.configService.get<string>('APP_ENV') ?? process.env.APP_ENV;
    return nodeEnv !== 'production' && appEnv !== 'production';
  }

  private async exchangeAuth0Password(email: string, password: string): Promise<{
    access_token?: string;
    id_token?: string;
  }> {
    const domain = this.configService.get<string>('AUTH0_DOMAIN');
    const clientId = this.configService.get<string>('AUTH0_CLIENT_ID');
    const clientSecret = this.configService.get<string>('AUTH0_CLIENT_SECRET');
    const realm = this.auth0DatabaseConnection();
    if (!domain || !clientId || !realm) {
      throw new BadRequestException('Auth0 is not configured');
    }

    const tokenRes = await fetch(`https://${domain}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'http://auth0.com/oauth/grant-type/password-realm',
        client_id: clientId,
        ...(clientSecret ? { client_secret: clientSecret } : {}),
        username: email,
        password,
        realm,
        scope: 'openid profile email',
      }),
    });

    const tokenPayload = await this.readAuth0Response(tokenRes);
    if (!tokenRes.ok) {
      this.throwAuth0LoginError(tokenPayload);
    }

    if (!tokenPayload || typeof tokenPayload !== 'object') {
      throw new UnauthorizedException('Auth0 authentication failed');
    }
    return tokenPayload as { access_token?: string; id_token?: string };
  }

  private auth0DatabaseConnection(): string {
    return (
      this.configService.get<string>('AUTH0_DB_CONNECTION')?.trim() ||
      'Username-Password-Authentication'
    );
  }

  private async readAuth0Response(response: Response): Promise<unknown> {
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return response.json().catch(() => null);
    }
    return response.text().catch(() => '');
  }

  private throwAuth0SignupError(payload: unknown): never {
    const code = this.auth0ErrorCode(payload);
    const rawMessage = this.auth0ErrorMessage(payload);
    const normalized = (rawMessage ?? '').toLowerCase();

    // Weak password (Auth0: PasswordStrengthError / invalid_password).
    if (
      code === 'invalid_password' ||
      code === 'passwordstrengtherror' ||
      normalized.includes('password is too weak') ||
      normalized.includes('passwordstrength')
    ) {
      throw new BadRequestException(
        'Password is too weak: use at least 8 characters and include at least 3 of ' +
          'uppercase, lowercase, number, and special character.',
      );
    }

    // Email already registered (Auth0 explicitly reports user_exists).
    if (
      code === 'user_exists' ||
      normalized.includes('already exists') ||
      normalized.includes('user exists')
    ) {
      throw new ConflictException(
        'This email is already registered. Please sign in or reset your password instead.',
      );
    }

    // Auth0 returns a generic "invalid_signup" for anti-enumeration: most often the email
    // already exists, occasionally the password fails policy. Guide the user to both.
    if (
      code === 'invalid_signup' ||
      normalized.includes('invalid sign up') ||
      normalized.includes('invalid signup')
    ) {
      throw new BadRequestException(
        'Sign up failed. This email may already be registered — please sign in or reset your ' +
          'password. If this is a new email, make sure your password has at least 8 characters ' +
          'and includes at least 3 of uppercase, lowercase, number, and special character.',
      );
    }

    throw new BadRequestException(rawMessage || 'Sign up failed. Please try again.');
  }

  private throwAuth0LoginError(payload: unknown): never {
    const message = this.auth0ErrorMessage(payload) || 'Auth0 sign in failed';
    const normalized = message.toLowerCase();
    if (
      normalized.includes('grant type') ||
      normalized.includes('password-realm') ||
      normalized.includes('password grant') ||
      normalized.includes('unauthorized_client')
    ) {
      throw new BadRequestException('Email/password sign in is not enabled. Please contact support.');
    }
    throw new UnauthorizedException('Incorrect email or password.');
  }

  private auth0ErrorMessage(payload: unknown): string | null {
    if (payload && typeof payload === 'object') {
      const record = payload as Record<string, unknown>;
      for (const key of ['error_description', 'description', 'message', 'error']) {
        const value = record[key];
        if (typeof value === 'string' && value.trim()) {
          return value.trim();
        }
      }
    }
    if (typeof payload === 'string' && payload.trim()) {
      return payload.trim();
    }
    return null;
  }

  private auth0ErrorCode(payload: unknown): string | null {
    if (payload && typeof payload === 'object') {
      const record = payload as Record<string, unknown>;
      for (const key of ['code', 'error', 'name', 'errorCode']) {
        const value = record[key];
        if (typeof value === 'string' && value.trim()) {
          return value.trim().toLowerCase();
        }
      }
    }
    return null;
  }

  /**
   * Logto 登录回调（微信扫码 / 社会化登录）。前端拿到 OIDC 授权码后 POST code，
   * 后端换取 Logto 身份并按 sub→phone→email 三级匹配，换发自有 JWT。
   */
  @Public()
  @Post('logto-callback')
  @HttpCode(HttpStatus.OK)
  async logtoCallback(
    @Body() body: { code?: string },
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<{ user: User }>> {
    await this.checkRateLimit('auth:logto', req.ip, 10, 60);
    await this.assertProviderAllowsIdp('logto');

    if (!body.code) {
      throw new BadRequestException('缺少 Logto 授权码');
    }

    const { identity, accessToken, expiresIn } = await this.logtoService.exchangeCode(body.code);
    const { user, tokens } = await this.loginWithDomesticIdp(identity, {
      ip: req.ip,
      ...referralAttributionFromBody(body),
    });
    // 缓存 Logto access_token 供注销等认证后用户自助操作复用
    await this.logtoService.cacheUserAccessToken(user.id, accessToken, expiresIn);
    this.setTokenCookies(res, tokens);

    return { code: 0, message: '登录成功', data: { user } };
  }

  /** Logto 邮箱密码登录，换发自有 JWT。 */
  @Public()
  @Post('logto/email-login')
  @HttpCode(HttpStatus.OK)
  async logtoEmailLogin(
    @Body() body: { account?: string; email?: string; password?: string },
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<{ user: User }>> {
    await this.checkRateLimit('auth:logto:email', req.ip, 10, 60);
    await this.assertProviderAllowsIdp('logto');

    // 账号 = 手机号 / 邮箱(兼容旧字段名 email)
    const account = (body.account ?? body.email ?? '').trim();
    if (!account || !body.password) {
      throw new BadRequestException('缺少账号或密码');
    }

    // 账号维度限流（IP 维度之外再加一道，防分布式撞库换 IP 绕过单 IP）
    await this.checkRateLimit('auth:logto:email:acct', normalizeAccountKey(account), 10, 300);

    let identity;
    let accessToken: string;
    let expiresIn: number | undefined;
    try {
      ({ identity, accessToken, expiresIn } = await this.logtoService.loginByAccountPassword(
        account,
        body.password,
      ));
    } catch (error) {
      // 只在 Logto 还没有这个账号时引导重设。输错已设置的密码仍返回账号或密码错误。
      if (
        this.logtoService.identityProvider() === 'logto'
        && error instanceof LogtoAccountNotFoundError
        && await this.authService.hasLocalAccount(account)
      ) {
        throw new HttpException(
          {
            code: ErrorCode.PASSWORD_MIGRATION_REQUIRED,
            message: '登录服务已升级，请用手机或邮箱验证码重新设置密码后再登录',
          },
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
    const { user, tokens } = await this.loginWithDomesticIdp(identity, {
      ip: req.ip,
      ...referralAttributionFromBody(body),
    });
    await this.logtoService.cacheUserAccessToken(user.id, accessToken, expiresIn);
    this.setTokenCookies(res, tokens);

    return { code: 0, message: '登录成功', data: { user } };
  }

  /**
   * 发送 Logto 注册邮箱验证码（CHANNEL_REGISTER）。
   * 国内版已关闭邮箱注册，发码同样拒绝，防止直接 API 调用触发无用邮件。
   */
  @Public()
  @Post('logto/email/register-send')
  @HttpCode(HttpStatus.OK)
  async logtoEmailRegisterSend(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<null>> {
    // 限流: 3 次/分钟/IP，防邮件轰炸
    await this.checkRateLimit('auth:logto:register-email', req.ip, 3, 60);

    // 国内版已关闭邮箱注册，发码同步拒绝
    if (await this.isDomestic()) {
      throw new ForbiddenException('国内版不支持邮箱注册，请使用手机号验证码登录');
    }
    await this.assertProviderAllowsIdp('logto');

    const parsed = logtoEmailSendSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    // 同一邮箱 3 次/5 分钟：IP 限流可被换 IP 绕过，按规范化目标再限一道
    await this.checkRateLimit('auth:logto:register-email:target', parsed.data.email, 3, 300);

    await this.logtoService.sendRegisterEmail(parsed.data.email);

    return { code: 0, message: '验证码已发送', data: null };
  }

  /** Logto 邮箱验证码 + 密码注册（写入用户池，注册即登录）。 */
  /**
   * 邮箱验证码注册（Logto）。国内版已关闭邮箱注册入口（注册页面重定向到登录页），
   * 仅保留端点用于国际版（auth0）或将来可能的重开；当前 provider=logto 时固定拒绝，
   * 防止直接 API 调用绕过前端限制。
   */
  @Public()
  @Post('logto/email-register')
  @HttpCode(HttpStatus.OK)
  async logtoEmailRegister(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<{ user: User }>> {
    await this.checkRateLimit('auth:logto:register', req.ip, 3, 60);

    // 国内版已关闭邮箱注册，防止直接 API 调用绕过前端限制
    if (await this.isDomestic()) {
      throw new ForbiddenException('国内版不支持邮箱注册，请使用手机号验证码登录自动注册');
    }
    await this.assertProviderAllowsIdp('logto');

    const parsed = logtoEmailRegisterSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }

    const { identity, accessToken, expiresIn } = await this.logtoService.registerByEmailCode(
      parsed.data.email,
      parsed.data.code,
      parsed.data.password,
      parsed.data.nickname,
    );
    const { user, tokens } = await this.loginWithDomesticIdp(identity, {
      ip: req.ip,
      ...referralAttributionFromBody(body),
    });
    await this.logtoService.cacheUserAccessToken(user.id, accessToken, expiresIn);
    this.setTokenCookies(res, tokens);

    return { code: 0, message: '注册成功', data: { user } };
  }

  // 旧的邮箱版重置密码端点（logto/reset-password → sendResetPasswordEmail）已移除：
  // 忘记密码统一走短信验证码链路（logto/forgot-password/send + /reset，含人机验证 + 目标维度限流），
  // 前端无任何入口调用邮箱版，且其入参校验/限流/返回检查都弱于短信链路。

  /** 发送 Logto 登录短信验证码。 */
  @Public()
  @Post('logto/sms/send')
  @HttpCode(HttpStatus.OK)
  async logtoSmsSend(
    @Body() body: { phone?: string; phoneCountryCode?: string; captchaVerifyParam?: string },
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<{ captchaVerifyResult: boolean; bizResult: boolean }>> {
    // 限流: 3 次/分钟/IP，防短信轰炸
    await this.checkRateLimit('auth:logto:sms', req.ip, 3, 60);
    await this.assertProviderAllowsIdp('logto');

    if (!body.phone) {
      throw new BadRequestException('缺少手机号');
    }

    // 手机号格式预校验：避免无效号码透传到 Logto API 导致长时间超时
    const phoneParsed = phoneField.safeParse(body.phone);
    if (!phoneParsed.success) {
      throw new BadRequestException(phoneParsed.error.issues[0].message);
    }
    const phoneCountryCode = normalizeMainlandCountryCode(body.phoneCountryCode);

    // 发短信前人机验证（阿里云验证码 2.0 服务端校验）：未通过则不发短信。
    // captchaVerifyResult 回传前端阿里云控件（captchaVerifyCallback 的 captchaResult）。
    const captchaVerifyResult = await this.captchaService.verify(body.captchaVerifyParam);
    if (!captchaVerifyResult) {
      return { code: 0, message: '人机验证未通过', data: { captchaVerifyResult: false, bizResult: false } };
    }

    // 同一手机号 3 次/5 分钟：IP 限流可被换 IP 绕过，按目标再限一道
    await this.checkRateLimit('auth:logto:sms:target', body.phone.trim(), 3, 300);

    await this.logtoService.sendLoginSms(phoneParsed.data, phoneCountryCode);

    return { code: 0, message: '验证码已发送', data: { captchaVerifyResult: true, bizResult: true } };
  }

  /** 忘记密码-前置校验手机号是否已注册（公开，人机验证前调用，避免未注册用户白过拼图）。 */
  @Public()
  @Post('logto/forgot-password/check-phone')
  @HttpCode(HttpStatus.OK)
  async logtoForgotPasswordCheckPhone(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<null>> {
    await this.checkRateLimit('auth:logto:forgot:check', req.ip, 10, 60);
    await this.assertProviderAllowsIdp('logto');

    const phone = phoneField.safeParse((body as any)?.phone);
    if (!phone.success) {
      throw new BadRequestException('手机号格式不正确');
    }

    const existing = await this.phoneLookup.findUser(phone.data);
    if (!existing) {
      throw new BadRequestException('该手机号未注册');
    }

    return { code: 0, message: 'ok', data: null };
  }

  /** 忘记密码-发送短信验证码（公开，CHANNEL_RESET_PASSWORD，含阿里云人机验证，防未登录态短信轰炸）。 */
  @Public()
  @Post('logto/forgot-password/send')
  @HttpCode(HttpStatus.OK)
  async logtoForgotPasswordSend(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<{ captchaVerifyResult: boolean; bizResult: boolean }>> {
    await this.checkRateLimit('auth:logto:forgot:send', req.ip, 3, 60);
    await this.assertProviderAllowsIdp('logto');

    const parsed = forgotPasswordSendSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }

    const captchaVerifyResult = await this.captchaService.verify(parsed.data.captchaVerifyParam);
    if (!captchaVerifyResult) {
      return { code: 0, message: '人机验证未通过', data: { captchaVerifyResult: false, bizResult: false } };
    }

    await this.checkRateLimit('auth:logto:forgot:target', parsed.data.phone, 3, 300);

    const existing = await this.phoneLookup.findUser(parsed.data.phone);
    if (!existing) {
      throw new BadRequestException('该手机号未注册');
    }

    await this.logtoService.sendResetPasswordSms(parsed.data.phone);

    return { code: 0, message: '验证码已发送', data: { captchaVerifyResult: true, bizResult: true } };
  }

  /** 忘记密码-手机验证码重置（公开）。走 Logto 忘记密码流程，设置 Logto 密码，与手机号+密码登录闭环。 */
  @Public()
  @Post('logto/forgot-password/reset')
  @HttpCode(HttpStatus.OK)
  async logtoForgotPasswordReset(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<null>> {
    if (await this.runtimeConfig.getRegion() === 'overseas') {
      return this.logtoResetPassword(body, req);
    }
    await this.checkRateLimit('auth:logto:forgot:reset', req.ip, 10, 60);
    await this.assertProviderAllowsIdp('logto');

    const parsed = forgotPasswordResetSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }

    await this.logtoService.resetPasswordBySms(
      parsed.data.phone,
      parsed.data.code,
      parsed.data.newPassword,
    );

    return { code: 0, message: '密码重置成功', data: null };
  }

  @Public()
  @Post('logto/forgot-password/email/check')
  @HttpCode(HttpStatus.OK)
  async logtoForgotEmailCheck(@Body() body: unknown, @Req() req: FastifyRequest): Promise<ApiResponse<null>> {
    await this.assertProviderAllowsIdp('logto');
    await this.checkRateLimit('auth:logto:forgot-email:check', req.ip, 10, 60);
    const parsed = logtoForgotEmailSendSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('邮箱格式不正确');
    if (!await this.authService.hasLocalAccount(parsed.data.email)) throw new BadRequestException('该邮箱未注册');
    return { code: 0, message: 'ok', data: null };
  }

  @Public()
  @Post('logto/forgot-password/email/send')
  @HttpCode(HttpStatus.OK)
  async logtoForgotEmailSend(@Body() body: unknown, @Req() req: FastifyRequest) {
    await this.assertProviderAllowsIdp('logto');
    await this.checkRateLimit('auth:logto:forgot-email:send', req.ip, 3, 60);
    const parsed = logtoForgotEmailSendSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('邮箱格式不正确');
    const captchaVerifyResult = await this.captchaService.verify(parsed.data.captchaVerifyParam);
    if (!captchaVerifyResult) return { code: 0, message: '人机验证未通过', data: { captchaVerifyResult: false, bizResult: false } };
    await this.checkRateLimit('auth:logto:forgot-email:target', parsed.data.email, 3, 300);
    if (!await this.authService.hasLocalAccount(parsed.data.email)) throw new BadRequestException('该邮箱未注册');
    await this.logtoService.sendResetPasswordEmail(parsed.data.email);
    return { code: 0, message: '验证码已发送', data: { captchaVerifyResult: true, bizResult: true } };
  }

  @Public()
  @Post('logto/forgot-password/email/reset')
  @HttpCode(HttpStatus.OK)
  async logtoForgotEmailReset(@Body() body: unknown, @Req() req: FastifyRequest): Promise<ApiResponse<null>> {
    await this.assertProviderAllowsIdp('logto');
    await this.checkRateLimit('auth:logto:forgot-email:reset', req.ip, 10, 60);
    const parsed = logtoForgotEmailResetSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0].message);
    await this.checkRateLimit('auth:logto:forgot-email:reset-target', parsed.data.email, 10, 300);
    if (!await this.authService.hasLocalAccount(parsed.data.email)) throw new BadRequestException('该邮箱未注册');
    await this.logtoService.resetPasswordByEmail(parsed.data.email, parsed.data.code, parsed.data.newPassword);
    return { code: 0, message: '密码重置成功', data: null };
  }

  /** 手机号验证码登录，换发自有 JWT（复用 loginWithLogto 三级匹配）；未注册手机号自动注册。 */
  @Public()
  @Post('logto/sms/login')
  @HttpCode(HttpStatus.OK)
  async logtoSmsLogin(
    @Body() body: { phone?: string; code?: string; phoneCountryCode?: string },
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<ApiResponse<{ user: User }>> {
    await this.checkRateLimit('auth:logto:sms-login', req.ip, 10, 60);
    await this.assertProviderAllowsIdp('logto');

    if (!body.phone || !body.code) {
      throw new BadRequestException('缺少手机号或验证码');
    }
    const parsedPhone = phoneField.safeParse(body.phone.trim());
    if (!parsedPhone.success) {
      throw new BadRequestException(parsedPhone.error.issues[0].message);
    }
    const phoneCountryCode = normalizeMainlandCountryCode(body.phoneCountryCode);

    const { identity, accessToken, expiresIn } = await this.logtoService.loginByPhoneCode(
      parsedPhone.data,
      body.code,
      phoneCountryCode,
    );
    const { user, tokens } = await this.loginWithDomesticIdp(identity, {
      ip: req.ip,
      ...referralAttributionFromBody(body),
    });
    await this.logtoService.cacheUserAccessToken(user.id, accessToken, expiresIn);
    this.setTokenCookies(res, tokens);

    return { code: 0, message: '登录成功', data: { user } };
  }

  // 手机号注册端点（logto/sms/register-send、logto/sms/register）已移除：
  // 注册收敛为邮箱验证码，手机号经登录验证码 autoRegister 自动建号，避免两套注册路由并存。

  private setTokenCookies(res: FastifyReply, tokens: AuthTokens): void {
    res.setCookie('access_token', tokens.accessToken, {
      ...sessionCookieOptions('/'),
      maxAge: 15 * 60, // 15 min in seconds
    });

    res.setCookie('refresh_token', tokens.refreshToken, {
      ...sessionCookieOptions('/api/auth'),
      maxAge: parseDuration(REFRESH_TOKEN_EXPIRY) / 1000,
    });
  }
}
