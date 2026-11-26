import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

jest.mock('jwks-rsa', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    getSigningKey: jest.fn(),
  })),
}));

import { AuthController } from './auth.controller';
import { RateLimitService } from '../common/rate-limit/rate-limit.service';

const mockUser = {
  id: 'user-1',
  email: 'user@test.com',
  phone: null,
  nickname: 'user',
  avatar: null,
  role: 'USER',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function buildController(configOverrides: Record<string, string | undefined> = {}) {
  const authService = {
    refresh: jest.fn().mockResolvedValue({ user: mockUser, tokens: { accessToken: 'access-token', refreshToken: 'refresh-token' } }),
    hasLocalAccount: jest.fn().mockResolvedValue(true),
    register: jest.fn().mockResolvedValue({
      user: mockUser,
      tokens: { accessToken: 'access-token', refreshToken: 'refresh-token' },
    }),
    login: jest.fn().mockResolvedValue({
      user: mockUser,
      tokens: { accessToken: 'access-token', refreshToken: 'refresh-token' },
    }),
    loginWithAuth0: jest.fn().mockResolvedValue({
      user: mockUser,
      tokens: { accessToken: 'access-token', refreshToken: 'refresh-token' },
    }),
    rememberPendingReferralAttribution: jest.fn().mockResolvedValue(undefined),
    loginWithLogto: jest.fn().mockResolvedValue({
      user: mockUser,
      tokens: { accessToken: 'access-token', refreshToken: 'refresh-token' },
    }),
  };
  const auth0Verifier = {
    verify: jest.fn(),
  };
  const logtoService = {
    assertApplicationAccess: jest.fn().mockResolvedValue(undefined),
    assertSessionApplicationAccess: jest.fn().mockResolvedValue(undefined),
    exchangeCode: jest.fn(),
    sendResetPasswordEmail: jest.fn().mockResolvedValue(undefined),
    resetPasswordByEmail: jest.fn().mockResolvedValue(undefined),
    resetPasswordBySms: jest.fn().mockResolvedValue(undefined),
    sendRegisterEmail: jest.fn().mockResolvedValue(undefined),
    sendLoginSms: jest.fn().mockResolvedValue(undefined),
    registerByEmailCode: jest.fn().mockResolvedValue({
      identity: {
        sub: 'logto|new',
        email: 'new@test.com',
        emailVerified: true,
      },
      accessToken: 'logto-at',
      expiresIn: 3600,
    }),
    identityProvider: jest.fn().mockReturnValue('logto'),
    // 各登录入口成功后缓存 Logto access_token（供注销复用）
    cacheUserAccessToken: jest.fn().mockResolvedValue(undefined),
    clearUserAccessToken: jest.fn().mockResolvedValue(undefined),
    loginByAccountPassword: jest.fn().mockResolvedValue({
      identity: { sub: 'auth0|migrated', email: 'user@test.com', emailVerified: true },
      accessToken: 'logto:auth0|migrated',
      expiresIn: 3600,
    }),
    exchangeOverseasCode: jest.fn().mockResolvedValue({
      sub: 'google-oauth2|1234',
      email: 'user@test.com',
      emailVerified: true,
      connection: 'google-oauth2',
    }),
    registerOverseasByEmailCode: jest.fn().mockResolvedValue({
      identity: { sub: 'logtoNew01', email: 'new@test.com', emailVerified: true },
      accessToken: 'logto:logtoNew01',
      expiresIn: 3600,
    }),
  };
  const runtimeConfig = {
    getAuthProvider: jest.fn().mockResolvedValue('auth0'),
    effectiveProvider: jest.fn((regionDefault: string) => regionDefault),
    getRegion: jest.fn().mockResolvedValue('overseas'),
    isDomestic: jest.fn().mockResolvedValue(false),
    phoneMemberInvitesEnabled: jest.fn().mockReturnValue(true),
    getDeploymentConfig: jest.fn().mockResolvedValue({
      version: '1',
      region: 'overseas',
      provider: 'auth0',
      currency: 'usd',
      defaultLanguage: 'en',
      oauth: {},
    }),
  };
  const redis = {
    eval: jest.fn().mockResolvedValue(1),
  };
  // RateLimitService 包裹同一个 redis mock：控制器经其限流，redis.eval 调用次数断言不变。
  const rateLimit = new RateLimitService(redis as any);
  // 阿里云验证码：默认放行（未配置/通过），sms/send 用例不关心人机验证细节
  const captcha = {
    verify: jest.fn().mockResolvedValue(true),
  };
  const config = {
    get: jest.fn((key: string) => {
      const values: Record<string, string> = {
        AUTH0_DOMAIN: 'tenant.auth0.com',
        AUTH0_CLIENT_ID: 'client-id',
        AUTH0_CLIENT_SECRET: 'client-secret',
        AUTH0_DB_CONNECTION: 'Username-Password-Authentication',
        ...Object.fromEntries(
          Object.entries(configOverrides).filter((entry): entry is [string, string] => entry[1] !== undefined),
        ),
      };
      return values[key];
    }),
  };

  const phoneLookup = { findUser: jest.fn() };

  const controller = new AuthController(
    authService as any,
    auth0Verifier as any,
    logtoService as any,
    runtimeConfig as any,
    rateLimit as any,
    config as any,
    captcha as any,
    phoneLookup as any,
  );

  return {
    controller,
    authService,
    auth0Verifier,
    logtoService,
    runtimeConfig,
    redis,
    rateLimit,
    config,
    captcha,
    phoneLookup,
  };
}

function mockReq() {
  return {
    ip: '203.0.113.8',
    headers: { origin: 'http://localhost:5173' },
    cookies: {},
  } as any;
}

function mockRes() {
  return {
    setCookie: jest.fn(),
    clearCookie: jest.fn(),
  } as any;
}

describe('AuthController runtime feature config', () => {
  it('publishes the phone invitation rollout switch to the web app', async () => {
    const { controller, runtimeConfig } = buildController();

    await expect(controller.getRuntimeConfig()).resolves.toEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          features: { phoneMemberInvites: true, logtoSmsEnabled: false },
        }),
      }),
    );
    expect(runtimeConfig.phoneMemberInvitesEnabled).toHaveBeenCalled();
  });

});

describe('AuthController canonical phone recovery lookup', () => {
  it('checks registration through the privacy-safe phone lookup', async () => {
    const { controller, runtimeConfig, phoneLookup } = buildController();
    runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    runtimeConfig.isDomestic.mockResolvedValue(true);
    phoneLookup.findUser.mockResolvedValue({
      id: 'legacy-user',
      phone: '+86 138-0013-8000',
    });

    await expect(controller.logtoForgotPasswordCheckPhone(
      { phone: '13800138000' },
      mockReq(),
    )).resolves.toEqual({ code: 0, message: 'ok', data: null });

    expect(phoneLookup.findUser).toHaveBeenCalledWith('13800138000');
  });
});

describe('AuthController auth0Callback', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    (global as any).fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('rejects Auth0 identities whose email is not verified', async () => {
    const { controller, authService, auth0Verifier } = buildController();
    auth0Verifier.verify.mockResolvedValue({
      sub: 'auth0|unverified',
      email: 'unverified@test.com',
      emailVerified: false,
    });
    const res = mockRes();

    await expect(
      controller.auth0Callback({ token: 'id-token' }, mockReq(), res),
    ).rejects.toThrow(UnauthorizedException);

    expect(authService.loginWithAuth0).not.toHaveBeenCalled();
    expect(res.setCookie).not.toHaveBeenCalled();
  });

  it('logs in and sets cookies when Auth0 email is verified', async () => {
    const { controller, authService, auth0Verifier } = buildController();
    auth0Verifier.verify.mockResolvedValue({
      sub: 'auth0|verified',
      email: 'verified@test.com',
      emailVerified: true,
    });
    const res = mockRes();

    const result = await controller.auth0Callback({ token: 'id-token' }, mockReq(), res);

    expect(result).toEqual({ code: 0, message: 'Signed in successfully', data: { user: mockUser } });
    expect(authService.loginWithAuth0).toHaveBeenCalledWith(
      'auth0|verified',
      expect.objectContaining({
        sub: 'auth0|verified',
        email: 'verified@test.com',
        emailVerified: true,
      }),
      { ip: '203.0.113.8' },
    );
    expect(res.setCookie).toHaveBeenCalledWith(
      'access_token',
      'access-token',
      expect.objectContaining({ httpOnly: true, path: '/' }),
    );
    expect(res.setCookie).toHaveBeenCalledWith(
      'refresh_token',
      'refresh-token',
      expect.objectContaining({ httpOnly: true, path: '/api/auth' }),
    );
  });

  it('prefers id_token over access_token when exchanging an Auth0 authorization code', async () => {
    const { controller, auth0Verifier } = buildController();
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: 'access-token-from-auth0',
        id_token: 'id-token-from-auth0',
      }),
    });
    auth0Verifier.verify.mockResolvedValue({
      sub: 'auth0|verified',
      email: 'verified@test.com',
      emailVerified: true,
    });

    await controller.auth0Callback({ code: 'auth-code' }, mockReq(), mockRes());

    expect(auth0Verifier.verify).toHaveBeenCalledTimes(1);
    expect(auth0Verifier.verify).toHaveBeenCalledWith('id-token-from-auth0');
    const tokenBody = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(tokenBody.redirect_uri).toBe('http://localhost:5173/auth-callback');
  });

  it('rejects authorization-code redirectUri values outside the server allowlist', async () => {
    const { controller, auth0Verifier } = buildController({
      AUTH0_CALLBACK_REDIRECT_URIS: 'https://app.example.com/auth-callback',
    });
    (global as any).fetch = jest.fn();

    await expect(
      controller.auth0Callback(
        { code: 'auth-code', redirectUri: 'https://evil.example.com/auth-callback' },
        mockReq(),
        mockRes(),
      ),
    ).rejects.toThrow(BadRequestException);

    expect(global.fetch).not.toHaveBeenCalled();
    expect(auth0Verifier.verify).not.toHaveBeenCalled();
  });

  it('does not allow default localhost callback redirects in production', async () => {
    const { controller, auth0Verifier } = buildController({
      APP_ENV: 'production',
      CORS_ORIGINS: 'https://app.example.com',
    });
    (global as any).fetch = jest.fn();

    await expect(
      controller.auth0Callback({ code: 'auth-code' }, mockReq(), mockRes()),
    ).rejects.toThrow(BadRequestException);

    expect(global.fetch).not.toHaveBeenCalled();
    expect(auth0Verifier.verify).not.toHaveBeenCalled();
  });
});

describe('AuthController auth0Register', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    (global as any).fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('proxies embedded signup to Auth0 without issuing local cookies', async () => {
    const { controller } = buildController();
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({ email: 'new@test.com', email_verified: false }),
      text: async () => '',
    });

    const result = await controller.auth0Register(
      { email: 'new@test.com', password: 'Password123!', nickname: 'New User' },
      mockReq(),
    );

    expect(result).toEqual({
      code: 0,
      message: 'Registration successful. Please verify your email before signing in.',
      data: { email: 'new@test.com' },
    });
    expect(global.fetch).toHaveBeenCalledWith(
      'https://tenant.auth0.com/dbconnections/signup',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: expect.stringContaining('"client_id":"client-id"'),
      }),
    );
    const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(body).toMatchObject({
      client_id: 'client-id',
      connection: 'Username-Password-Authentication',
      email: 'new@test.com',
      password: 'Password123!',
      nickname: 'New User',
      user_metadata: { nickname: 'New User' },
    });
  });

  it('remembers referral attribution after successful Auth0 signup', async () => {
    const { controller, authService } = buildController();
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({ email: 'new@test.com', email_verified: false }),
      text: async () => '',
    });

    await controller.auth0Register(
      {
        email: 'new@test.com',
        password: 'Password123!',
        referralCode: 'CODE1234',
        deviceId: 'device-1',
        utmSource: 'zai',
        landingUrl: 'https://app.example.com/register?ref=CODE1234',
      },
      mockReq(),
    );

    expect(authService.rememberPendingReferralAttribution).toHaveBeenCalledWith(
      'new@test.com',
      {
        ip: '203.0.113.8',
        referralCode: 'CODE1234',
        deviceId: 'device-1',
        utmSource: 'zai',
        landingUrl: 'https://app.example.com/register?ref=CODE1234',
      },
    );
  });

  it('maps Auth0 duplicate-user signup errors to ConflictException', async () => {
    const { controller } = buildController();
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: false,
      headers: { get: () => 'application/json' },
      json: async () => ({ error_description: 'The user already exists.' }),
      text: async () => '',
    });

    await expect(
      controller.auth0Register(
        { email: 'exists@test.com', password: 'Password123!' },
        mockReq(),
      ),
    ).rejects.toThrow(ConflictException);
  });
});

describe('AuthController provider 边界（auth0 端点）', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('provider=logto 时 auth0-login 被拒（服务端兜底，不止前端隐藏入口）', async () => {
    const { controller, runtimeConfig } = buildController();
    runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    runtimeConfig.isDomestic.mockResolvedValue(true);

    await expect(
      controller.auth0Login(
        { email: 'user@test.com', password: 'Password123!' },
        mockReq(),
        mockRes(),
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('provider=logto 时 auth0-register 被拒', async () => {
    const { controller, runtimeConfig } = buildController();
    runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    runtimeConfig.isDomestic.mockResolvedValue(true);

    await expect(
      controller.auth0Register(
        { email: 'user@test.com', password: 'Password123!' },
        mockReq(),
      ),
    ).rejects.toThrow(ForbiddenException);
  });

});

describe('AuthController register（本地注册的 provider 边界）', () => {
  afterEach(() => jest.clearAllMocks());

  it('provider=logto 时 /auth/register 被拒，不创建本地账号、不下发 cookie', async () => {
    const { controller, authService, runtimeConfig } = buildController();
    runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    runtimeConfig.isDomestic.mockResolvedValue(true);
    const res = mockRes();

    await expect(
      controller.register({ email: 'a@test.com', password: 'Password123' }, mockReq(), res),
    ).rejects.toThrow(ForbiddenException);

    expect(authService.register).not.toHaveBeenCalled();
    expect(res.setCookie).not.toHaveBeenCalled();
  });

  it('provider=auth0 时 /auth/register 正常创建并下发 cookie', async () => {
    const { controller, authService } = buildController(); // 默认 provider auth0
    const res = mockRes();

    const result = await controller.register(
      { email: 'a@test.com', password: 'Password123' },
      mockReq(),
      res,
    );

    expect(result).toEqual({ code: 0, message: '注册成功', data: { user: mockUser } });
    expect(authService.register).toHaveBeenCalledTimes(1);
    expect(res.setCookie).toHaveBeenCalled();
  });
});

describe('AuthController login（账号维度限流）', () => {
  afterEach(() => jest.clearAllMocks());

  it('本地登录在 IP 维度之外叠加规范化账号维度限流', async () => {
    const { controller, redis } = buildController(); // provider auth0
    await controller.login({ email: 'User@Test.com', password: 'pw' }, mockReq(), mockRes());

    // RateLimitService.hit 第 3 个 eval 参数是 redisKey；断言命中了账号维度键（已 lowercase）。
    const redisKeys = redis.eval.mock.calls.map((c: unknown[]) => c[2]);
    expect(redisKeys).toEqual(
      expect.arrayContaining([expect.stringContaining('rl:auth:login:acct:user@test.com')]),
    );
  });

  it('旧测试开关不能重新开启国内本地密码登录', async () => {
    const { controller, authService, runtimeConfig } = buildController({
      AUTHING_LOCAL_PASSWORD_LOGIN_ENABLED: 'true',
    });
    runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    runtimeConfig.isDomestic.mockResolvedValue(true);

    await expect(
      controller.login({ email: 'user@test.com', password: 'pw' }, mockReq(), mockRes()),
    ).rejects.toThrow(ForbiddenException);
    expect(authService.login).not.toHaveBeenCalled();
  });

  it('生产环境同样拒绝国内本地密码登录', async () => {
    const { controller, authService, runtimeConfig } = buildController({
      APP_ENV: 'production',
      AUTHING_LOCAL_PASSWORD_LOGIN_ENABLED: 'true',
    });
    runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    runtimeConfig.isDomestic.mockResolvedValue(true);

    await expect(
      controller.login({ email: 'user@test.com', password: 'pw' }, mockReq(), mockRes()),
    ).rejects.toThrow(ForbiddenException);
    expect(authService.login).not.toHaveBeenCalled();
  });
});

describe('AuthController logtoEmailRegister 国内版关闭邮箱注册', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  function buildLogtoController() {
    const built = buildController();
    built.runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    built.runtimeConfig.getRegion.mockResolvedValue('domestic');
    built.runtimeConfig.isDomestic.mockResolvedValue(true);
    return built;
  }

  it('邮箱验证码注册在 provider=logto 时固定拒绝，且不触达 Logto', async () => {
    const { controller, logtoService } = buildLogtoController();

    await expect(
      controller.logtoEmailRegister(
        { email: 'user@test.com', code: '123456', password: 'Password123!' },
        mockReq(),
        mockRes(),
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(logtoService.registerByEmailCode).not.toHaveBeenCalled();
  });

  it('邮箱验证码注册入参非法时也优先命中国内版关闭闸', async () => {
    const { controller, logtoService } = buildLogtoController();

    await expect(
      controller.logtoEmailRegister(
        { email: 'not-an-email', code: 'abcd', password: 'x'.repeat(65) },
        mockReq(),
        mockRes(),
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(logtoService.registerByEmailCode).not.toHaveBeenCalled();
  });

  it('发码接口在 provider=logto 时固定拒绝，且不触达 Logto', async () => {
    const { controller, logtoService } = buildLogtoController();

    await expect(
      controller.logtoEmailRegisterSend({ email: 'user@test.com' }, mockReq()),
    ).rejects.toThrow(ForbiddenException);
    expect(logtoService.sendRegisterEmail).not.toHaveBeenCalled();
  });
});

describe('AuthController auth0Login', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    (global as any).fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('exchanges email/password with Auth0 and sets local cookies for verified email', async () => {
    const { controller, authService, auth0Verifier } = buildController();
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({
        id_token: 'verified-id-token',
        access_token: 'access-token-from-auth0',
      }),
      text: async () => '',
    });
    auth0Verifier.verify.mockResolvedValue({
      sub: 'auth0|verified',
      email: 'verified@test.com',
      emailVerified: true,
    });
    const res = mockRes();

    const result = await controller.auth0Login(
      { email: 'verified@test.com', password: 'Password123!' },
      mockReq(),
      res,
    );

    expect(result).toEqual({ code: 0, message: 'Signed in successfully', data: { user: mockUser } });
    const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(body).toMatchObject({
      grant_type: 'http://auth0.com/oauth/grant-type/password-realm',
      client_id: 'client-id',
      client_secret: 'client-secret',
      username: 'verified@test.com',
      password: 'Password123!',
      realm: 'Username-Password-Authentication',
      scope: 'openid profile email',
    });
    expect(auth0Verifier.verify).toHaveBeenCalledWith('verified-id-token');
    expect(authService.loginWithAuth0).toHaveBeenCalledWith(
      'auth0|verified',
      expect.objectContaining({
        sub: 'auth0|verified',
        email: 'verified@test.com',
        emailVerified: true,
        connection: 'Username-Password-Authentication',
      }),
      { ip: '203.0.113.8' },
    );
    expect(res.setCookie).toHaveBeenCalledWith(
      'access_token',
      'access-token',
      expect.objectContaining({ httpOnly: true, path: '/' }),
    );
  });

  it('rejects Auth0 password login when email is not verified', async () => {
    const { controller, authService, auth0Verifier } = buildController();
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({ id_token: 'unverified-id-token' }),
      text: async () => '',
    });
    auth0Verifier.verify.mockResolvedValue({
      sub: 'auth0|unverified',
      email: 'unverified@test.com',
      emailVerified: false,
    });
    const res = mockRes();

    await expect(
      controller.auth0Login(
        { email: 'unverified@test.com', password: 'Password123!' },
        mockReq(),
        res,
      ),
    ).rejects.toThrow(UnauthorizedException);

    expect(authService.loginWithAuth0).not.toHaveBeenCalled();
    expect(res.setCookie).not.toHaveBeenCalled();
  });

  it('surfaces disabled Auth0 password grant as a support/configuration error', async () => {
    const { controller } = buildController();
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: false,
      headers: { get: () => 'application/json' },
      json: async () => ({
        error: 'unauthorized_client',
        error_description: 'Grant type not allowed for this client.',
      }),
      text: async () => '',
    });

    await expect(
      controller.auth0Login(
        { email: 'user@test.com', password: 'Password123!' },
        mockReq(),
        mockRes(),
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('AuthController logtoSmsSend（发码前人机验证门控）', () => {
  afterEach(() => jest.clearAllMocks());

  it('人机验证未通过：不调用 Logto 发短信、不消耗手机号维度限流，返回 captchaVerifyResult=false', async () => {
    const { controller, logtoService, runtimeConfig, redis, captcha } = buildController();
    runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    runtimeConfig.isDomestic.mockResolvedValue(true);
    captcha.verify.mockResolvedValue(false);

    const result = await controller.logtoSmsSend({ phone: '13800138000' }, mockReq());

    expect(result).toEqual({
      code: 0,
      message: '人机验证未通过',
      data: { captchaVerifyResult: false, bizResult: false },
    });
    expect(logtoService.sendLoginSms).not.toHaveBeenCalled();
    // 仅消耗 IP 维度限流（1 次 eval）；手机号维度限流在校验通过后才走，此处未被消耗
    expect(redis.eval).toHaveBeenCalledTimes(1);
  });

  it('人机验证通过：发短信并消耗 IP + 手机号两道限流，返回 captchaVerifyResult=true', async () => {
    const { controller, logtoService, runtimeConfig, redis, captcha } = buildController();
    runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    runtimeConfig.isDomestic.mockResolvedValue(true);
    captcha.verify.mockResolvedValue(true);

    const result = await controller.logtoSmsSend(
      { phone: '13800138000', phoneCountryCode: '+86', captchaVerifyParam: 'param' },
      mockReq(),
    );

    expect(result).toEqual({
      code: 0,
      message: '验证码已发送',
      data: { captchaVerifyResult: true, bizResult: true },
    });
    expect(captcha.verify).toHaveBeenCalledWith('param');
    expect(logtoService.sendLoginSms).toHaveBeenCalledWith('13800138000', '+86');
    expect(redis.eval).toHaveBeenCalledTimes(2);
  });

  it('缺手机号：抛 BadRequestException，不校验人机、不发短信', async () => {
    const { controller, logtoService, runtimeConfig, captcha } = buildController();
    runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    runtimeConfig.isDomestic.mockResolvedValue(true);

    await expect(controller.logtoSmsSend({}, mockReq())).rejects.toThrow(BadRequestException);
    expect(captcha.verify).not.toHaveBeenCalled();
    expect(logtoService.sendLoginSms).not.toHaveBeenCalled();
  });

  it('无效手机号格式：抛 BadRequestException，不校验人机、不发短信', async () => {
    const { controller, logtoService, runtimeConfig, captcha } = buildController();
    runtimeConfig.getAuthProvider.mockResolvedValue('logto');
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    runtimeConfig.isDomestic.mockResolvedValue(true);

    await expect(
      controller.logtoSmsSend({ phone: '12345' }, mockReq()),
    ).rejects.toThrow(BadRequestException);
    expect(captcha.verify).not.toHaveBeenCalled();
    expect(logtoService.sendLoginSms).not.toHaveBeenCalled();
  });
});

describe('Logto email-only migration recovery', () => {
  it('does not send recovery mail when the CAPTCHA fails', async () => {
    const { controller, runtimeConfig, captcha, logtoService } = buildController();
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    captcha.verify.mockResolvedValue(false);
    await expect(controller.logtoForgotEmailSend({ email: 'user@test.com' }, mockReq())).resolves.toMatchObject({ data: { bizResult: false } });
    expect(logtoService.sendResetPasswordEmail).not.toHaveBeenCalled();
  });
  it('routes a validated email password reset to Logto', async () => {
    const { controller, runtimeConfig, logtoService } = buildController();
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    await controller.logtoForgotEmailReset({ email: 'User@Test.com', code: '123456', newPassword: 'new-password-1' }, mockReq());
    expect(logtoService.resetPasswordByEmail).toHaveBeenCalledWith('user@test.com', '123456', 'new-password-1');
  });
  it('denies direct password login before creating a platform session when the app rejects the user', async () => {
    const { controller, runtimeConfig, logtoService, authService } = buildController();
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    logtoService.loginByAccountPassword.mockResolvedValue({ identity: { sub: 'subject' }, accessToken: 'logto:subject' });
    logtoService.assertApplicationAccess.mockRejectedValue(new ForbiddenException('no app access'));
    const reply = { setCookie: jest.fn() } as any;
    await expect(controller.logtoEmailLogin({ account: 'u@example.com', password: 'password' }, mockReq(), reply)).rejects.toThrow(ForbiddenException);
    expect(authService.loginWithLogto).not.toHaveBeenCalled();
    expect(reply.setCookie).not.toHaveBeenCalled();
  });
  it('passes application revalidation into domestic platform refresh', async () => {
    const { controller, runtimeConfig, logtoService, authService } = buildController();
    runtimeConfig.isDomestic.mockResolvedValue(true);
    const req = { ...mockReq(), cookies: { refresh_token: 'refresh' } };
    await controller.refresh(req, { setCookie: jest.fn() } as any);
    const validator = authService.refresh.mock.calls[0][1] as unknown as (id: string) => Promise<void>;
    await validator('local-user');
    expect(logtoService.assertSessionApplicationAccess).toHaveBeenCalledWith('local-user');
  });
  it('leaves overseas session refresh on its existing authentication flow', async () => {
    const { controller, authService } = buildController();
    await controller.refresh({ ...mockReq(), cookies: { refresh_token: 'refresh' } }, { setCookie: jest.fn() } as any);
    expect(authService.refresh).toHaveBeenCalledWith('refresh', undefined);
  });

});

describe('AuthController overseas Logto channel', () => {
  it('keeps the Logto endpoints closed when AUTH_IDP is not logto', async () => {
    const { controller, logtoService } = buildController();
    await expect(
      controller.logtoSendEmailCode({ email: 'new@test.com', scene: 'register' }, mockReq()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(logtoService.sendRegisterEmail).not.toHaveBeenCalled();
  });

  it('keeps the Logto endpoints closed in the domestic region', async () => {
    const { controller, runtimeConfig, logtoService } = buildController({ AUTH_IDP: 'logto' });
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    await expect(
      controller.logtoRegister(
        { email: 'new@test.com', code: '123456', password: 'Passw0rd!x' },
        mockReq(),
        mockRes(),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(logtoService.registerOverseasByEmailCode).not.toHaveBeenCalled();
  });

  it('signs in with email/password through Logto and persists as provider=logto', async () => {
    const { controller, authService, logtoService } = buildController({ AUTH_IDP: 'logto' });
    const res = mockRes();
    await controller.auth0Login({ email: 'user@test.com', password: 'secret-pass' }, mockReq(), res);

    expect(logtoService.loginByAccountPassword).toHaveBeenCalledWith('user@test.com', 'secret-pass');
    expect(authService.loginWithAuth0).toHaveBeenCalledWith(
      'auth0|migrated',
      expect.objectContaining({ email: 'user@test.com', emailVerified: true, connection: 'Username-Password-Authentication' }),
      expect.any(Object),
      'logto',
    );
    expect(authService.loginWithLogto).not.toHaveBeenCalled();
    expect(res.setCookie).toHaveBeenCalled();
  });

  it('exchanges the social callback code with Logto using the allow-listed redirect URI', async () => {
    const { controller, authService, logtoService, auth0Verifier } = buildController({ AUTH_IDP: 'logto' });
    await controller.auth0Callback(
      { code: 'auth-code', redirectUri: 'http://localhost:5173/auth-callback' },
      mockReq(),
      mockRes(),
    );

    expect(logtoService.exchangeOverseasCode).toHaveBeenCalledWith('auth-code', 'http://localhost:5173/auth-callback');
    expect(auth0Verifier.verify).not.toHaveBeenCalled();
    expect(authService.loginWithAuth0).toHaveBeenCalledWith(
      'google-oauth2|1234',
      expect.objectContaining({ connection: 'google-oauth2', emailVerified: true }),
      expect.any(Object),
      'logto',
    );
  });

  it('rejects a social callback whose email is not verified', async () => {
    const { controller, authService, logtoService } = buildController({ AUTH_IDP: 'logto' });
    logtoService.exchangeOverseasCode.mockResolvedValueOnce({
      sub: 'github|1', email: 'x@test.com', emailVerified: false, connection: 'github',
    });
    await expect(
      controller.auth0Callback({ code: 'c', redirectUri: 'http://localhost:5173/auth-callback' }, mockReq(), mockRes()),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(authService.loginWithAuth0).not.toHaveBeenCalled();
  });

  it('registers with an email code and signs the user in', async () => {
    const { controller, authService, logtoService } = buildController({ AUTH_IDP: 'logto' });
    const res = mockRes();
    await controller.logtoRegister(
      { email: 'New@Test.com', code: '123456', password: 'Passw0rd!x', nickname: 'Neo' },
      mockReq(),
      res,
    );
    expect(logtoService.registerOverseasByEmailCode).toHaveBeenCalledWith('new@test.com', '123456', 'Passw0rd!x', 'Neo');
    expect(authService.loginWithAuth0).toHaveBeenCalledWith(
      'logtoNew01', expect.objectContaining({ email: 'new@test.com' }), expect.any(Object), 'logto',
    );
    expect(res.setCookie).toHaveBeenCalled();
  });

  it('routes the reset scene to the non-enumerating reset sender', async () => {
    const { controller, logtoService } = buildController({ AUTH_IDP: 'logto' });
    await controller.logtoSendEmailCode({ email: 'user@test.com', scene: 'reset' }, mockReq());
    expect(logtoService.sendResetPasswordEmail).toHaveBeenCalledWith('user@test.com');
    expect(logtoService.sendRegisterEmail).not.toHaveBeenCalled();
  });

  it('keeps the shared password reset URL working for overseas email accounts', async () => {
    const { controller, logtoService } = buildController({ AUTH_IDP: 'logto' });
    await controller.logtoForgotPasswordReset(
      { email: 'user@test.com', code: '123456', newPassword: 'new-password-1' },
      mockReq(),
    );
    expect(logtoService.resetPasswordByEmail).toHaveBeenCalledWith('user@test.com', '123456', 'new-password-1');
    expect(logtoService.resetPasswordBySms).not.toHaveBeenCalled();
  });

  it('routes domestic password resets through phone verification', async () => {
    const { controller, logtoService, runtimeConfig } = buildController({ AUTH_IDP: 'logto' });
    runtimeConfig.getRegion.mockResolvedValue('domestic');
    await controller.logtoForgotPasswordReset(
      { phone: '13800138000', code: '123456', newPassword: 'new-password-1' },
      mockReq(),
    );
    expect(logtoService.resetPasswordBySms).toHaveBeenCalledWith('13800138000', '123456', 'new-password-1');
    expect(logtoService.resetPasswordByEmail).not.toHaveBeenCalled();
  });

  it('refuses the Auth0 password sign-up once Logto is enabled', async () => {
    const { controller } = buildController({ AUTH_IDP: 'logto' });
    await expect(
      controller.auth0Register({ email: 'new@test.com', password: 'Passw0rd!x' }, mockReq()),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('AuthController route registration', () => {
  it('registers every method and path only once so Fastify can start', () => {
    const routes = new Set<string>();
    for (const name of Object.getOwnPropertyNames(AuthController.prototype)) {
      if (name === 'constructor') continue;
      const method = (AuthController.prototype as any)[name];
      const path = Reflect.getMetadata(PATH_METADATA, method);
      const verb = Reflect.getMetadata(METHOD_METADATA, method);
      if (path === undefined || verb === undefined) continue;
      const key = `${verb}:${path}`;
      expect(routes.has(key)).toBe(false);
      routes.add(key);
    }
  });
});
