import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SsoBrokerService } from './sso-broker.service';

describe('SsoBrokerService', () => {
  const values: Record<string, string> = {
    SAAS_SSO_ENABLED: 'true',
    SAAS_SSO_ISSUER: 'https://user.example.com/api',
    SAAS_SSO_CLIENT_ID: 'codesphere',
    SAAS_SSO_CLIENT_SECRET: 'client-secret-123',
    SAAS_SSO_REDIRECT_URIS: 'https://codesphere.example.com/oidc/callback',
    JWT_SECRET: 'jwt-secret-123',
  };

  function build() {
    const jwt = new JwtService();
    const prisma = {
      user: { findUnique: jest.fn() },
      tenantMember: { findFirst: jest.fn() },
    };
    const redis = {
      set: jest.fn().mockResolvedValue('OK'),
      get: jest.fn(),
      getdel: jest.fn(),
      del: jest.fn().mockResolvedValue(1),
    };
    const config = {
      get: jest.fn((key: string, fallback?: string) => values[key] ?? fallback),
      getOrThrow: jest.fn((key: string) => values[key]),
    };
    const runtimeConfig = {
      getPlatformConfig: jest.fn().mockResolvedValue({
        region: 'domestic',
        currency: 'cny',
        defaultLanguage: 'zh',
      }),
    };
    return {
      service: new SsoBrokerService(
        config as any,
        jwt,
        prisma as any,
        redis as any,
        runtimeConfig as any,
      ),
      jwt,
      prisma,
      redis,
      runtimeConfig,
    };
  }

  const request = (cookies: Record<string, string> = {}) => ({ cookies, headers: {} }) as any;

  it('redirects an unauthenticated authorization request to the login resume page', async () => {
    const { service, redis } = build();
    const location = await service.authorize(request(), {
      response_type: 'code',
      client_id: 'codesphere',
      redirect_uri: 'https://codesphere.example.com/oidc/callback',
      scope: 'openid profile',
      state: 'state-1',
      nonce: 'nonce-1',
      code_challenge: 'challenge-1',
      code_challenge_method: 'S256',
    });

    expect(location).toContain('/login?redirect=%2Fsso%2Fauthorize%3F');
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('stores a one-time code and exchanges it with PKCE', async () => {
    const { service, jwt, prisma, redis } = build();
    const accessToken = jwt.sign({ sub: 'user-1' }, { secret: values.JWT_SECRET });
    prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'user@example.com',
        phone: null,
        nickname: 'User',
        avatar: null,
        currentTenantId: 'tenant-1',
        isActive: true,
      })
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'user@example.com',
        phone: null,
        nickname: 'User',
        avatar: null,
        preferredLanguage: 'en',
        isActive: true,
        identities: [{
          provider: 'auth0',
          email: 'user@example.com',
          emailVerified: true,
          raw: '{}',
        }],
      });
    prisma.tenantMember.findFirst.mockResolvedValue({
      tenant: { id: 'tenant-1', type: 'team', name: 'Studio Team' },
    });

    const verifier = 'verifier-value';
    const challenge = Buffer.from(
      await import('crypto').then(({ createHash }) => createHash('sha256').update(verifier).digest()),
    ).toString('base64url');
    const callback = await service.authorize(request({ access_token: accessToken }), {
      response_type: 'code',
      client_id: 'codesphere',
      redirect_uri: 'https://codesphere.example.com/oidc/callback',
      scope: 'openid profile email',
      state: 'state-1',
      nonce: 'nonce-1',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    expect(callback).toMatch(/^https:\/\/codesphere\.example\.com\/oidc\/callback\?/);

    const stored = JSON.parse(redis.set.mock.calls[0][1]);
    const code = new URL(callback).searchParams.get('code');
    redis.getdel.mockResolvedValue(JSON.stringify(stored));
    const token = await service.token(request(), {
      grant_type: 'authorization_code',
      client_id: 'codesphere',
      client_secret: values.SAAS_SSO_CLIENT_SECRET,
      code: code ?? undefined,
      redirect_uri: 'https://codesphere.example.com/oidc/callback',
      code_verifier: verifier,
    });

    expect(token).toEqual(expect.objectContaining({ token_type: 'Bearer', expires_in: 300 }));
    const claims = jwt.verify(String(token.id_token), {
      secret: values.SAAS_SSO_CLIENT_SECRET,
    }) as Record<string, unknown>;
    expect(claims.sub).toBe('user-1');
    expect(claims.tenant_id).toBe('tenant-1');
    expect(claims.tenant_type).toBe('team');
    expect(claims.tenant_name).toBe('Studio Team');
    expect(claims.email_verified).toBe(true);
    expect(claims.phone_number_verified).toBe(false);
    expect(claims.locale).toBe('en');
    expect(redis.getdel).toHaveBeenCalledTimes(1);
  });

  it('falls back to the deployment language when the user has no preference', async () => {
    const { service, jwt, prisma, redis, runtimeConfig } = build();
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      phone: null,
      nickname: 'User',
      avatar: null,
      preferredLanguage: null,
      isActive: true,
      identities: [],
    });
    runtimeConfig.getPlatformConfig.mockResolvedValue({
      region: 'overseas',
      currency: 'usd',
      defaultLanguage: 'en',
    });
    const verifier = 'verifier-value';
    const challenge = Buffer.from(
      await import('crypto').then(({ createHash }) => createHash('sha256').update(verifier).digest()),
    ).toString('base64url');
    redis.getdel.mockResolvedValue(JSON.stringify({
      clientId: 'codesphere',
      redirectUri: 'https://codesphere.example.com/oidc/callback',
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      nonce: 'nonce-1',
      scope: 'openid profile',
      userId: 'user-1',
      tenantId: null,
      tenantType: null,
      tenantName: null,
    }));

    const token = await service.token(request(), {
      grant_type: 'authorization_code',
      client_id: 'codesphere',
      client_secret: values.SAAS_SSO_CLIENT_SECRET,
      code: 'code-1',
      redirect_uri: 'https://codesphere.example.com/oidc/callback',
      code_verifier: verifier,
    });
    const claims = jwt.verify(String(token.id_token), {
      secret: values.SAAS_SSO_CLIENT_SECRET,
    }) as Record<string, unknown>;

    expect(claims.locale).toBe('en');
    expect(runtimeConfig.getPlatformConfig).toHaveBeenCalledTimes(1);
  });

  it('marks an Logto phone verified only when its identity raw matches the user phone', async () => {
    const { service, jwt, prisma, redis } = build();
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: null,
      phone: '+86 138-0013-8000',
      nickname: 'User',
      avatar: null,
      preferredLanguage: 'zh',
      isActive: true,
      identities: [{
        provider: 'logto',
        email: null,
        emailVerified: false,
        raw: JSON.stringify({ verifiedPhone: '13800138000' }),
      }],
    });
    const verifier = 'verifier-value';
    const challenge = Buffer.from(
      await import('crypto').then(({ createHash }) => createHash('sha256').update(verifier).digest()),
    ).toString('base64url');
    redis.getdel.mockResolvedValue(JSON.stringify({
      clientId: 'codesphere',
      redirectUri: 'https://codesphere.example.com/oidc/callback',
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      nonce: 'nonce-1',
      scope: 'openid profile phone',
      userId: 'user-1',
      tenantId: null,
      tenantType: null,
      tenantName: null,
    }));

    const token = await service.token(request(), {
      grant_type: 'authorization_code',
      client_id: 'codesphere',
      client_secret: values.SAAS_SSO_CLIENT_SECRET,
      code: 'code-1',
      redirect_uri: 'https://codesphere.example.com/oidc/callback',
      code_verifier: verifier,
    });
    const claims = jwt.verify(String(token.id_token), {
      secret: values.SAAS_SSO_CLIENT_SECRET,
    }) as Record<string, unknown>;

    expect(claims.phone_number_verified).toBe(true);
    expect(claims.email_verified).toBe(false);
  });

  it('rejects non-S256 requests and unlisted callbacks', async () => {
    const { service } = build();
    await expect(service.authorize(request(), {
      response_type: 'code',
      client_id: 'codesphere',
      redirect_uri: 'https://attacker.example/callback',
      state: 'state',
      nonce: 'nonce',
      code_challenge: 'challenge',
      code_challenge_method: 'plain',
    })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.authorize(request(), {
      response_type: 'code',
      client_id: 'codesphere',
      redirect_uri: 'https://codesphere.example.com/oidc/callback',
      state: 'state',
      nonce: 'nonce',
      code_challenge: 'challenge',
      code_challenge_method: 'plain',
    })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('publishes an end-session endpoint and only returns registered product origins', () => {
    const { service } = build();

    expect(service.discovery().end_session_endpoint).toBe(
      'https://user.example.com/api/sso/logout',
    );
    expect(service.logoutLocation({
      client_id: 'codesphere',
      post_logout_redirect_uri: 'https://codesphere.example.com/',
    })).toBe('https://codesphere.example.com/');
    expect(service.logoutLocation({
      client_id: 'codesphere',
      post_logout_redirect_uri: 'https://codesphere.example.com/oidc/callback',
    })).toBe('https://codesphere.example.com/oidc/callback');
  });

  it('rejects logout redirects outside the registered product origin', () => {
    const { service } = build();

    expect(() => service.logoutLocation({
      client_id: 'other',
      post_logout_redirect_uri: 'https://codesphere.example.com/',
    })).toThrow(ForbiddenException);
    expect(() => service.logoutLocation({
      client_id: 'codesphere',
      post_logout_redirect_uri: 'https://attacker.example/',
    })).toThrow(ForbiddenException);
    expect(() => service.logoutLocation({
      client_id: 'codesphere',
      post_logout_redirect_uri: 'https://codesphere.example.com/oidc/callback?next=https://attacker.example',
    })).toThrow(ForbiddenException);
  });
});
