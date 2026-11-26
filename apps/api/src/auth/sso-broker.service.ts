import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { FastifyRequest } from 'fastify';
import * as crypto from 'crypto';
import { normalizeMainlandPhone } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';

const AUTH_CODE_TTL_SECONDS = 120;
const AUTH_CODE_PREFIX = 'sso:authorization-code:';
const DEFAULT_SCOPE = 'openid profile email phone';

export interface SsoAuthorizeQuery {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  scope?: string;
  state?: string;
  nonce?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  tenant_id?: string;
}

export interface SsoLogoutQuery {
  client_id?: string;
  post_logout_redirect_uri?: string;
}

export interface SsoTokenRequest {
  grant_type?: string;
  code?: string;
  redirect_uri?: string;
  client_id?: string;
  client_secret?: string;
  code_verifier?: string;
}

interface StoredAuthorizationCode {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  nonce: string;
  scope: string;
  userId: string;
  tenantId: string | null;
  tenantType: string | null;
  tenantName: string | null;
}

interface SessionUser {
  id: string;
  email: string | null;
  phone: string | null;
  nickname: string;
  avatar: string | null;
  currentTenantId: string | null;
}

interface TenantSubject {
  id: string;
  type: string;
  name: string;
}

@Injectable()
export class SsoBrokerService {
  constructor(
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly runtimeConfig: RuntimeConfigService,
  ) {}

  discovery(): Record<string, unknown> {
    const issuer = this.issuer();
    return {
      issuer,
      authorization_endpoint: `${issuer}/sso/authorize`,
      token_endpoint: `${issuer}/sso/token`,
      end_session_endpoint: `${issuer}/sso/logout`,
      jwks_uri: `${issuer}/sso/jwks.json`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['HS256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      scopes_supported: ['openid', 'profile', 'email', 'phone'],
      claims_supported: [
        'iss',
        'sub',
        'aud',
        'azp',
        'iat',
        'exp',
        'nonce',
        'email',
        'email_verified',
        'phone_number',
        'phone_number_verified',
        'name',
        'preferred_username',
        'picture',
        'locale',
        'tenant_id',
        'tenant_type',
        'tenant_name',
      ],
    };
  }

  async authorize(request: FastifyRequest, query: SsoAuthorizeQuery): Promise<string> {
    this.ensureEnabled();
    const requestData = this.validateAuthorizeQuery(query);
    const sessionUser = await this.getSessionUser(request);
    if (!sessionUser) {
      return this.loginRedirect(requestData);
    }

    const tenant = await this.resolveTenant(sessionUser, requestData.tenantId);
    const code = crypto.randomBytes(32).toString('base64url');
    const record: StoredAuthorizationCode = {
      clientId: requestData.clientId,
      redirectUri: requestData.redirectUri,
      codeChallenge: requestData.codeChallenge,
      codeChallengeMethod: 'S256',
      nonce: requestData.nonce,
      scope: requestData.scope,
      userId: sessionUser.id,
      tenantId: tenant?.id ?? null,
      tenantType: tenant?.type ?? null,
      tenantName: tenant?.name ?? null,
    };

    await this.redis.set(
      `${AUTH_CODE_PREFIX}${code}`,
      JSON.stringify(record),
      'EX',
      AUTH_CODE_TTL_SECONDS,
    );
    const callback = new URL(requestData.redirectUri);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', requestData.state);
    return callback.toString();
  }

  /**
   * RP-Initiated Logout。只接受已登记回调的同源地址，避免把登出做成开放重定向。
   * 调用方负责清 Cookie；这里只校验并返回回跳地址。
   */
  logoutLocation(query: SsoLogoutQuery): string {
    this.ensureEnabled();
    const clientId = query.client_id?.trim();
    const redirectUri = query.post_logout_redirect_uri?.trim();
    if (!clientId || clientId !== this.clientId()) {
      throw new ForbiddenException('client_id 无效');
    }
    if (!redirectUri || !this.isAllowedPostLogoutRedirect(redirectUri)) {
      throw new ForbiddenException('post_logout_redirect_uri 不在白名单');
    }
    return redirectUri;
  }

  async token(request: FastifyRequest, body: SsoTokenRequest): Promise<Record<string, unknown>> {
    this.ensureEnabled();
    const clientId = this.clientIdFromRequest(request, body);
    const clientSecret = this.clientSecretFromRequest(request, body);
    this.assertClient(clientId, clientSecret);

    if (body.grant_type !== 'authorization_code') {
      throw new BadRequestException('不支持的 grant_type');
    }
    if (!body.code || !body.redirect_uri || !body.code_verifier) {
      throw new BadRequestException('缺少 authorization code 参数');
    }

    const key = `${AUTH_CODE_PREFIX}${body.code}`;
    const raw = await this.redis.getdel(key);
    if (!raw) {
      throw new UnauthorizedException('authorization code 无效或已过期');
    }

    let record: StoredAuthorizationCode;
    try {
      record = JSON.parse(raw) as StoredAuthorizationCode;
    } catch {
      throw new UnauthorizedException('authorization code 格式无效');
    }
    if (
      record.clientId !== clientId ||
      record.redirectUri !== body.redirect_uri ||
      record.codeChallengeMethod !== 'S256' ||
      !this.verifyPkce(body.code_verifier, record.codeChallenge)
    ) {
      throw new UnauthorizedException('authorization code 校验失败');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: record.userId },
      select: {
        id: true,
        email: true,
        phone: true,
        nickname: true,
        avatar: true,
        preferredLanguage: true,
        isActive: true,
        identities: {
          select: {
            provider: true,
            email: true,
            emailVerified: true,
            raw: true,
          },
        },
      },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedException('用户不存在或已停用');
    }
    const locale = await this.resolveLocale(user.preferredLanguage);
    const verifiedContacts = this.resolveVerifiedContacts(user);

    const now = Math.floor(Date.now() / 1000);
    const idToken = this.jwt.sign(
      {
        azp: clientId,
        nonce: record.nonce,
        email: user.email ?? undefined,
        email_verified: verifiedContacts.email,
        phone_number: user.phone ?? undefined,
        phone_number_verified: verifiedContacts.phone,
        name: user.nickname || user.email || user.phone || user.id,
        preferred_username: user.nickname || user.email || user.phone || user.id,
        picture: user.avatar ?? undefined,
        locale,
        tenant_id: record.tenantId ?? undefined,
        tenant_type: record.tenantType ?? undefined,
        tenant_name: record.tenantName ?? undefined,
      },
      {
        secret: this.clientSecret(),
        algorithm: 'HS256',
        issuer: this.issuer(),
        audience: clientId,
        subject: user.id,
        expiresIn: 300,
        jwtid: crypto.randomUUID(),
      },
    );

    return {
      token_type: 'Bearer',
      expires_in: 300,
      id_token: idToken,
      scope: record.scope || DEFAULT_SCOPE,
      issued_at: now,
    };
  }

  private validateAuthorizeQuery(query: SsoAuthorizeQuery) {
    const clientId = query.client_id?.trim();
    const redirectUri = query.redirect_uri?.trim();
    const state = query.state?.trim();
    const nonce = query.nonce?.trim();
    const codeChallenge = query.code_challenge?.trim();
    const responseType = query.response_type?.trim();
    const codeChallengeMethod = query.code_challenge_method?.trim();
    const scope = query.scope?.trim() || DEFAULT_SCOPE;

    if (responseType !== 'code') throw new BadRequestException('response_type 必须为 code');
    if (!clientId || clientId !== this.clientId()) throw new ForbiddenException('client_id 无效');
    if (!redirectUri || !this.allowedRedirectUris().has(redirectUri)) {
      throw new ForbiddenException('redirect_uri 不在白名单');
    }
    if (!state || !nonce || !codeChallenge || codeChallengeMethod !== 'S256') {
      throw new BadRequestException('必须使用 state、nonce 和 S256 PKCE');
    }
    if (!scope.split(/\s+/).includes('openid')) {
      throw new BadRequestException('scope 必须包含 openid');
    }

    return {
      clientId,
      redirectUri,
      state,
      nonce,
      codeChallenge,
      codeChallengeMethod: 'S256' as const,
      scope,
      tenantId: query.tenant_id?.trim() || null,
    };
  }

  private async getSessionUser(request: FastifyRequest): Promise<SessionUser | null> {
    const accessToken = request.cookies?.access_token;
    if (!accessToken) return null;
    let payload: { sub?: unknown };
    try {
      payload = this.jwt.verify(accessToken, {
        secret: this.config.getOrThrow<string>('JWT_SECRET'),
      }) as { sub?: unknown };
    } catch {
      return null;
    }
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        phone: true,
        nickname: true,
        avatar: true,
        currentTenantId: true,
        isActive: true,
      },
    });
    if (!user || !user.isActive) return null;
    return user;
  }

  private async resolveTenant(
    user: SessionUser,
    requestedTenantId: string | null,
  ): Promise<TenantSubject | null> {
    const tenantId = requestedTenantId || user.currentTenantId;
    if (tenantId) {
      const membership = await this.prisma.tenantMember.findFirst({
        where: {
          userId: user.id,
          tenantId,
          status: 'active',
          tenant: { status: 'active', deletedAt: null },
        },
        select: { tenant: { select: { id: true, type: true, name: true } } },
      });
      if (!membership) throw new ForbiddenException('无权使用该 SaaS 工作区');
      return membership.tenant;
    }

    const membership = await this.prisma.tenantMember.findFirst({
      where: {
        userId: user.id,
        status: 'active',
        tenant: { status: 'active', deletedAt: null },
      },
      orderBy: { createdAt: 'asc' },
      select: { tenant: { select: { id: true, type: true, name: true } } },
    });
    return membership?.tenant ?? null;
  }

  private resolveVerifiedContacts(user: {
    email: string | null;
    phone: string | null;
    identities?: Array<{
      provider: string;
      email: string | null;
      emailVerified: boolean;
      raw: string;
    }>;
  }): { email: boolean; phone: boolean } {
    const normalizedEmail = user.email?.trim().toLowerCase() || null;
    const normalizedPhone = normalizeMainlandPhone(user.phone) ?? user.phone?.trim() ?? null;
    let email = false;
    let phone = false;

    for (const identity of user.identities ?? []) {
      if (
        normalizedEmail
        && identity.emailVerified === true
        && identity.email?.trim().toLowerCase() === normalizedEmail
      ) {
        email = true;
      }
      if ((identity.provider !== 'authing' && identity.provider !== 'logto') || !normalizedPhone) continue;
      try {
        const raw = JSON.parse(identity.raw || '{}') as Record<string, unknown>;
        const verifiedPhone = typeof raw.verifiedPhone === 'string'
          ? normalizeMainlandPhone(raw.verifiedPhone) ?? raw.verifiedPhone.trim()
          : null;
        if (verifiedPhone === normalizedPhone) phone = true;
      } catch {
        // 历史 raw 可能不是合法 JSON；无可信证据时保持未验证。
      }
    }
    return { email, phone };
  }

  private loginRedirect(requestData: ReturnType<SsoBrokerService['validateAuthorizeQuery']>): string {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: requestData.clientId,
      redirect_uri: requestData.redirectUri,
      scope: requestData.scope,
      state: requestData.state,
      nonce: requestData.nonce,
      code_challenge: requestData.codeChallenge,
      code_challenge_method: requestData.codeChallengeMethod,
    });
    if (requestData.tenantId) params.set('tenant_id', requestData.tenantId);
    const resume = `/sso/authorize?${params.toString()}`;
    const loginUrl = this.config.get<string>('SSO_LOGIN_URL')?.trim()
      || this.config.get<string>('SSO_LOGIN_PATH', '/login')?.trim()
      || '/login';
    const allowInsecureHttp = this.config.get<string>('SSO_ALLOW_INSECURE_HTTP') === 'true';
    const isRelativePath = loginUrl.startsWith('/') && !loginUrl.startsWith('//');
    const isHttpsUrl = /^https:\/\//i.test(loginUrl);
    const isAllowedHttpUrl = allowInsecureHttp && /^http:\/\//i.test(loginUrl);
    if (!isRelativePath && !isHttpsUrl && !isAllowedHttpUrl) {
      throw new Error('SSO_LOGIN_URL 必须是 HTTPS 地址或站内路径');
    }
    const separator = loginUrl.includes('?') ? '&' : '?';
    return `${loginUrl}${separator}redirect=${encodeURIComponent(resume)}`;
  }

  private clientIdFromRequest(request: FastifyRequest, body: SsoTokenRequest): string {
    const basic = this.basicAuth(request.headers.authorization);
    return basic?.clientId || body.client_id?.trim() || '';
  }

  private clientSecretFromRequest(request: FastifyRequest, body: SsoTokenRequest): string {
    const basic = this.basicAuth(request.headers.authorization);
    return basic?.clientSecret || body.client_secret?.trim() || '';
  }

  private basicAuth(value: string | undefined): { clientId: string; clientSecret: string } | null {
    if (!value?.startsWith('Basic ')) return null;
    try {
      const decoded = Buffer.from(value.slice(6), 'base64').toString('utf8');
      const separator = decoded.indexOf(':');
      if (separator < 1) return null;
      return {
        clientId: decoded.slice(0, separator),
        clientSecret: decoded.slice(separator + 1),
      };
    } catch {
      return null;
    }
  }

  private assertClient(clientId: string, secret: string): void {
    if (
      !clientId ||
      clientId !== this.clientId() ||
      !secret ||
      !this.secretsEqual(secret, this.clientSecret())
    ) {
      throw new UnauthorizedException('OIDC client 鉴权失败');
    }
  }

  private verifyPkce(verifier: string, challenge: string): boolean {
    const digest = crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
    return digest.length === challenge.length && crypto.timingSafeEqual(
      Buffer.from(digest),
      Buffer.from(challenge),
    );
  }

  private async resolveLocale(preferredLanguage: string | null): Promise<'zh' | 'en'> {
    if (preferredLanguage === 'zh' || preferredLanguage === 'en') return preferredLanguage;
    const platform = await this.runtimeConfig.getPlatformConfig();
    return platform.defaultLanguage ?? (platform.region === 'domestic' ? 'zh' : 'en');
  }

  private secretsEqual(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length
      && crypto.timingSafeEqual(leftBuffer, rightBuffer);
  }

  private ensureEnabled(): void {
    if (this.config.get<string>('SAAS_SSO_ENABLED') !== 'true') {
      throw new ForbiddenException('SaaS SSO 未启用');
    }
    if (!this.issuer() || !this.clientId() || !this.clientSecret()) {
      throw new ForbiddenException('SaaS SSO 配置不完整');
    }
  }

  private issuer(): string {
    return (this.config.get<string>('SAAS_SSO_ISSUER') || '').trim().replace(/\/$/, '');
  }

  private clientId(): string {
    return (this.config.get<string>('SAAS_SSO_CLIENT_ID') || '').trim();
  }

  private clientSecret(): string {
    return this.config.get<string>('SAAS_SSO_CLIENT_SECRET') || '';
  }

  private allowedRedirectUris(): Set<string> {
    return new Set(
      (this.config.get<string>('SAAS_SSO_REDIRECT_URIS') || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    );
  }

  private isAllowedPostLogoutRedirect(value: string): boolean {
    let candidate: URL;
    try {
      candidate = new URL(value);
    } catch {
      return false;
    }
    if (candidate.username || candidate.password || candidate.search || candidate.hash) return false;
    if (candidate.protocol !== 'https:' && candidate.protocol !== 'http:') return false;

    for (const allowed of this.allowedRedirectUris()) {
      let registered: URL;
      try {
        registered = new URL(allowed);
      } catch {
        continue;
      }
      if (registered.origin !== candidate.origin) continue;
      if (pathCovers(candidate.pathname, registered.pathname)) return true;
    }
    return false;
  }
}

function pathCovers(candidate: string, registered: string): boolean {
  const normalize = (path: string) => {
    if (!path || path === '/') return '/';
    return path.endsWith('/') ? path : `${path}/`;
  };
  return normalize(registered).startsWith(normalize(candidate));
}
