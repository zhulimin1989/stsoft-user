import { BadRequestException } from '@nestjs/common';
import { ErrorCode } from '@ruidong/shared';
import { LogtoAccountNotFoundError, LogtoService } from './logto.service';

describe('LogtoService', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function memoryRedis() {
    const store = new Map<string, { value: string; expires: number }>();
    const get = (key: string) => {
      const entry = store.get(key);
      if (!entry || entry.expires <= Date.now()) { store.delete(key); return null; }
      return entry.value;
    };
    return {
      get: jest.fn(async (key: string) => get(key)),
      set: jest.fn(async (key: string, value: string, _ex: string, ttl: number, nx?: string) => {
        if (nx === 'NX' && get(key) !== null) return null;
        store.set(key, { value, expires: Date.now() + ttl * 1000 });
        return 'OK';
      }),
      del: jest.fn(async (key: string) => Number(store.delete(key))),
      eval: jest.fn(async (_script: string, _count: number, key: string, token: string) => {
        if (get(key) !== token) return 0;
        return Number(store.delete(key));
      }),
    };
  }

  function buildService(overrides: Record<string, string> = {}, runtimeConfig?: any, redis: any = memoryRedis()) {
    const config = {
      get: jest.fn((key: string) => {
        const values: Record<string, string> = {
          LOGTO_ENDPOINT: 'http://localhost:3001',
          LOGTO_ADMIN_ENDPOINT: 'http://localhost:3002',
          LOGTO_MANAGEMENT_RESOURCE: 'https://default.logto.app/api',
          LOGTO_M2M_APP_ID: 'm-default',
          LOGTO_M2M_APP_SECRET: 'secret',
          LOGTO_SMS_ENABLED: 'true',
        };
        return overrides[key] ?? values[key];
      }),
    };
    return new LogtoService(config as never, runtimeConfig, redis);
  }

  function mockFetch(handler: (url: string, init?: RequestInit) => { status: number; json: unknown }) {
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const result = url.endsWith('/verification-codes')
        ? { status: 204, json: null } : handler(url, init);
      return {
        ok: result.status >= 200 && result.status < 300,
        status: result.status,
        text: async () => JSON.stringify(result.json),
      } as Response;
    }) as typeof fetch;
  }

  it('signs in by SMS, auto-registers a Logto user, and returns a logto: token', async () => {
    const service = buildService();
    mockFetch((url) => {
      if (url.endsWith('/oidc/token')) {
        return { status: 200, json: { access_token: 'm2m', expires_in: 3600 } };
      }
      if (url.endsWith('/verification-codes/verify')) {
        return { status: 204, json: null };
      }
      if (url.includes('/users?search=')) {
        return { status: 200, json: [] };
      }
      if (url.endsWith('/users') && !url.includes('search')) {
        return { status: 200, json: { id: 'logto-user-1', primaryPhone: '8613800138000' } };
      }
      throw new Error(`unexpected ${url}`);
    });

    await service.sendLoginSms('13800138000');
    const result = await service.loginByPhoneCode('13800138000', '123456');
    expect(result.identity).toEqual({
      sub: 'logto-user-1',
      email: undefined,
      emailVerified: false,
      phone: '13800138000',
      phoneVerified: true,
    });
    expect(result.accessToken).toBe('logto:logto-user-1');
  });

  it('asks password users without a Logto password to reset instead of failing as wrong password', async () => {
    const service = buildService();
    mockFetch((url) => {
      if (url.endsWith('/oidc/token')) {
        return { status: 200, json: { access_token: 'm2m', expires_in: 3600 } };
      }
      if (url.includes('/users?search=')) {
        return { status: 200, json: [{ id: 'logto-user-1', primaryPhone: '8613800138000' }] };
      }
      if (url.endsWith('/has-password')) {
        return { status: 200, json: { hasPassword: false } };
      }
      throw new Error(`unexpected ${url}`);
    });

    await expect(service.loginByAccountPassword('13800138000', 'old-password')).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: ErrorCode.PASSWORD_MIGRATION_REQUIRED }),
    });
  });

  it('rejects a non-mainland country code before calling Logto', async () => {
    const service = buildService();
    global.fetch = jest.fn() as typeof fetch;
    await expect(service.loginByPhoneCode('13800138000', '123456', '+55')).rejects.toThrow(
      BadRequestException,
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('does not treat a missing Logto account as a wrong password', async () => {
    const service = buildService();
    mockFetch((url) => {
      if (url.endsWith('/oidc/token')) {
        return { status: 200, json: { access_token: 'm2m', expires_in: 3600 } };
      }
      if (url.includes('/users?search=')) {
        return { status: 200, json: [] };
      }
      throw new Error(`unexpected ${url}`);
    });

    await expect(service.loginByAccountPassword('13800138000', 'old-password')).rejects.toBeInstanceOf(
      LogtoAccountNotFoundError,
    );
  });

  it('creates a Logto user during SMS password reset when the shadow import missed them', async () => {
    const service = buildService();
    const created: string[] = [];
    mockFetch((url, init) => {
      if (url.endsWith('/oidc/token')) {
        return { status: 200, json: { access_token: 'm2m', expires_in: 3600 } };
      }
      if (url.endsWith('/verification-codes/verify')) {
        return { status: 204, json: null };
      }
      if (url.includes('/users?search=')) {
        return { status: 200, json: [] };
      }
      if (url.endsWith('/users') && init?.method === 'POST') {
        created.push('user');
        return { status: 200, json: { id: 'logto-user-new', primaryPhone: '8613800138000' } };
      }
      if (url.endsWith('/password') && init?.method === 'PATCH') {
        return { status: 200, json: { id: 'logto-user-new' } };
      }
      throw new Error(`unexpected ${url}`);
    });

    await service.sendResetPasswordSms('13800138000');
    await service.resetPasswordBySms('13800138000', '123456', 'new-password-1');
    expect(created).toEqual(['user']);
  });
  it('uses the pushed application endpoint and ID for OIDC, then caches a subject marker', async () => {
    const redis = { set: jest.fn(), get: jest.fn(), del: jest.fn() };
    const runtime = { getOAuthConfig: jest.fn().mockResolvedValue({ logtoAppHost: 'https://pushed.example.com', logtoAppId: 'pushed-app' }) };
    const service = buildService({ LOGTO_APP_SECRET: 'app-secret', LOGTO_REDIRECT_URI: 'https://portal.example.com/auth-callback/logto' }, runtime, redis);
    mockFetch((url, init) => {
      if (url === 'https://pushed.example.com/oidc/token') {
        expect(String(init?.body)).toContain('client_id=pushed-app');
        return { status: 200, json: { access_token: 'opaque-access-token' } };
      }
      if (url === 'https://pushed.example.com/oidc/me') return { status: 200, json: { sub: 'social-user', email: 'user@example.com', email_verified: true } };
      throw new Error(`unexpected ${url}`);
    });
    const result = await service.exchangeCode('authorization-code');
    expect(result.accessToken).toBe('logto:social-user');
    await service.cacheUserAccessToken('local-user', result.accessToken, result.expiresIn);
    expect(redis.set).toHaveBeenCalledWith('logto:subject:local-user', 'logto:social-user', 'EX', 1209600);
  });

  it('rejects missing or failed OIDC userinfo before creating a platform identity', async () => {
    const service = buildService({ LOGTO_APP_ID: 'app', LOGTO_APP_SECRET: 'secret', LOGTO_REDIRECT_URI: 'https://portal.example.com/auth-callback/logto' });
    mockFetch((url) => url.endsWith('/oidc/token')
      ? { status: 200, json: { access_token: 'opaque' } }
      : { status: 401, json: {} });
    await expect(service.exchangeCode('code')).rejects.toThrow('Logto 用户身份获取失败');
  });

  it('recovers an email-only migrated account without changing its Logto ID', async () => {
    const service = buildService();
    mockFetch((url, init) => {
      if (url.endsWith('/oidc/token')) return { status: 200, json: { access_token: 'm2m' } };
      if (url.endsWith('/verification-codes/verify')) return { status: 204, json: null };
      if (url.includes('/users?search=')) return { status: 200, json: [{ id: 'legacy-email-user', primaryEmail: 'user@example.com' }] };
      if (url.endsWith('/users/legacy-email-user/password')) {
        expect(init?.method).toBe('PATCH');
        expect(JSON.parse(String(init?.body))).toEqual({ password: 'new-password-1' });
        return { status: 204, json: null };
      }
      throw new Error(`unexpected ${url}`);
    });
    await service.sendResetPasswordEmail('user@example.com');
    await service.resetPasswordByEmail('User@Example.com', '123456', 'new-password-1');
  });

  it('rejects contact changes that target another Logto user despite verified codes', async () => {
    const service = buildService();
    mockFetch((url, init) => {
      if (url.endsWith('/oidc/token')) return { status: 200, json: { access_token: 'm2m' } };
      if (url.endsWith('/verification-codes/verify')) return { status: 204, json: null };
      if (url.endsWith('/users/actual-user') && init?.method === 'GET') return { status: 200, json: { primaryPhone: '8613900138000' } };
      throw new Error(`unexpected mutation ${url}`);
    });
    await service.sendUnbindPhoneSms('logto:actual-user', '13800138000');
    await service.sendBindPhoneSms('logto:actual-user', '13700138000');
    await expect(service.updatePhoneByCurrentVerify('logto:actual-user', '13800138000', '123456', '13700138000', '654321')).rejects.toThrow('账号联系方式已变化');
  });

  it('does not treat a failed user lookup as a missing migrated account', async () => {
    const service = buildService();
    mockFetch((url) => url.endsWith('/oidc/token')
      ? { status: 200, json: { access_token: 'm2m' } }
      : { status: 503, json: {} });
    await expect(service.loginByAccountPassword('13800138000', 'password')).rejects.toThrow('Logto 用户查询失败');
  });

  function managementMock(user = { id: 'user-1', primaryPhone: '8613800138000', primaryEmail: 'user@example.com' }) {
    mockFetch((url, init) => {
      if (url.endsWith('/oidc/token')) return { status: 200, json: { access_token: 'm2m' } };
      if (url.endsWith('/verification-codes/verify')) return { status: 204, json: null };
      if (url.endsWith('/has-password')) return { status: 200, json: { hasPassword: true } };
      if (url.endsWith('/password/verify')) return { status: 204, json: null };
      if (url.includes('/users?')) return { status: 200, json: [user] };
      if (url.endsWith(`/users/${user.id}`) && init?.method === 'GET') return { status: 200, json: user };
      if (init?.method === 'PATCH' || init?.method === 'DELETE') return { status: 204, json: null };
      throw new Error(`unexpected ${url}`);
    });
  }

  const verificationCalls = () => (global.fetch as jest.Mock).mock.calls
    .filter(([url]) => String(url).endsWith('/verification-codes/verify'));

  it('rejects a login code used for password reset before forwarding verification', async () => {
    managementMock();
    const service = buildService();
    await service.sendLoginSms('13800138000');
    await expect(service.resetPasswordBySms('13800138000', '123456', 'Password123!')).rejects.toThrow('用途不匹配');
    expect(verificationCalls()).toHaveLength(0);
  });

  it('rejects password-change codes for account deletion even for the same actor', async () => {
    managementMock();
    const service = buildService();
    await service.sendResetPasswordSms('13800138000', undefined, 'logto:user-1');
    await expect(service.deleteAccountByPhoneCode('logto:user-1', '13800138000', '123456')).rejects.toThrow('用途不匹配');
    expect(verificationCalls()).toHaveLength(0);
  });

  it('rejects a binding code issued to a different authenticated actor', async () => {
    managementMock();
    const service = buildService();
    await service.sendBindEmailCode('logto:owner-a', 'new@example.com');
    await expect(service.bindEmail('logto:owner-b', 'new@example.com', '123456')).rejects.toThrow('用途不匹配');
    expect(verificationCalls()).toHaveLength(0);
  });

  it('keeps public recovery codes separate from authenticated password changes', async () => {
    managementMock();
    const service = buildService();
    await service.sendResetPasswordSms('13800138000');
    await expect(service.resetPasswordBySms('13800138000', '123456', 'Password123!', undefined, 'logto:user-1')).rejects.toThrow('用途不匹配');
    expect(verificationCalls()).toHaveLength(0);
  });

  it('expires operation bindings even if the upstream code remains valid', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    managementMock();
    const service = buildService();
    await service.sendResetPasswordEmail('user@example.com');
    now += 301_000;
    await expect(service.resetPasswordByEmail('user@example.com', '123456', 'Password123!')).rejects.toThrow('已过期');
    expect(verificationCalls()).toHaveLength(0);
  });

  it('invalidates the previous purpose when another operation sends a new code', async () => {
    managementMock();
    const service = buildService();
    await service.sendResetPasswordSms('13800138000');
    await service.sendLoginSms('13800138000');
    await expect(service.resetPasswordBySms('13800138000', '123456', 'Password123!')).rejects.toThrow('用途不匹配');
    expect(verificationCalls()).toHaveLength(0);
  });

  it('does not restore old authorization when the replacement send fails', async () => {
    managementMock();
    const service = buildService();
    await service.sendResetPasswordSms('13800138000');
    (global.fetch as jest.Mock).mockImplementationOnce(async () => new Response('{}', { status: 503 }));
    await expect(service.sendLoginSms('13800138000')).rejects.toThrow('验证码发送失败');
    await expect(service.resetPasswordBySms('13800138000', '123456', 'Password123!')).rejects.toThrow('用途不匹配');
    expect(verificationCalls()).toHaveLength(0);
  });

  it('consumes an operation binding once across different replicas sharing Redis', async () => {
    managementMock();
    const redis = memoryRedis();
    const first = buildService({}, undefined, redis);
    const second = buildService({}, undefined, redis);
    await first.sendResetPasswordEmail('User@Example.com');
    await second.resetPasswordByEmail('user@example.com', '123456', 'Password123!');
    await expect(first.resetPasswordByEmail('user@example.com', '123456', 'Password123!')).rejects.toThrow('用途不匹配');
    expect(verificationCalls()).toHaveLength(1);
  });

  it('serializes concurrent verification across replicas before the upstream call', async () => {
    managementMock();
    const redis = memoryRedis();
    const first = buildService({}, undefined, redis);
    const second = buildService({}, undefined, redis);
    await first.sendResetPasswordEmail('user@example.com');
    const results = await Promise.allSettled([
      first.resetPasswordByEmail('user@example.com', '123456', 'Password123!'),
      second.resetPasswordByEmail('user@example.com', '123456', 'Password123!'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(verificationCalls()).toHaveLength(1);
  });

  it('fails closed when Redis is unavailable instead of sending an unbound code', async () => {
    global.fetch = jest.fn();
    const service = buildService({}, undefined, null);
    await expect(service.sendResetPasswordEmail('user@example.com')).rejects.toThrow('存储未配置');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('does not accept login OTP as an enterprise-owner transfer challenge', async () => {
    managementMock();
    const service = buildService();
    await service.sendLoginSms('13800138000');
    await expect(service.verifyExistingPhoneCode('13800138000', '123456', 'owner-1')).rejects.toThrow('用途不匹配');
    expect(verificationCalls()).toHaveLength(0);
  });

  it('allows the separately scoped owner-transfer verification without creating a new user', async () => {
    managementMock();
    const service = buildService();
    await service.sendOwnerTransferSms('owner-1', '13800138000');
    const result = await service.verifyExistingPhoneCode('13800138000', '123456', 'owner-1');
    expect(result.identity.sub).toBe('user-1');
    expect((global.fetch as jest.Mock).mock.calls.filter(([, options]) => options?.method === 'POST' && String(options?.body).includes('primaryPhone'))).toHaveLength(0);
  });

  it('rejects unlinking the only login identifier before consuming the code', async () => {
    managementMock({ id: 'user-1', primaryPhone: '', primaryEmail: 'user@example.com' });
    const service = buildService();
    await service.sendUnbindEmailCode('logto:user-1', 'user@example.com');
    await expect(service.unbindEmail('logto:user-1', '123456')).rejects.toThrow('可用于登录的手机号');
    expect(verificationCalls()).toHaveLength(0);
    expect((global.fetch as jest.Mock).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });

  it('keeps the email if phone login has neither SMS nor a password', async () => {
    managementMock();
    const original = global.fetch;
    global.fetch = jest.fn(async (url, init) => String(url).endsWith('/has-password')
      ? new Response(JSON.stringify({ hasPassword: false }), { status: 200 }) : original(url, init));
    const service = buildService({ LOGTO_SMS_ENABLED: 'false' });
    await expect(service.unbindEmail('logto:user-1', '123456')).rejects.toThrow('可用于登录的手机号');
    expect(verificationCalls()).toHaveLength(0);
  });

  it('can unlink an email when a supported phone login remains', async () => {
    managementMock();
    const service = buildService();
    await service.sendUnbindEmailCode('logto:user-1', 'user@example.com');
    await service.unbindEmail('logto:user-1', '123456');
    expect((global.fetch as jest.Mock).mock.calls).toEqual(expect.arrayContaining([
      [expect.stringContaining('/users/user-1'), expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ primaryEmail: null }) })],
    ]));
  });

  it('requires current email and new phone proof to bind the first phone number', async () => {
    managementMock({ id: 'user-1', primaryPhone: '', primaryEmail: 'user@example.com' });
    const service = buildService();
    await service.sendPhoneBindingEmail('logto:user-1', 'user@example.com');
    await service.sendBindPhoneSms('logto:user-1', '13800138000');
    await service.bindPhoneByEmailVerify('logto:user-1', 'user@example.com', '123456', '13800138000', '654321');
    expect(verificationCalls()).toHaveLength(2);
    expect((global.fetch as jest.Mock).mock.calls).toEqual(expect.arrayContaining([
      [expect.stringContaining('/users/user-1'), expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ primaryPhone: '8613800138000' }) })],
    ]));
  });

  it('finds an exact account match on a later search page before verifying the password', async () => {
    mockFetch((url) => {
      if (url.endsWith('/oidc/token')) return { status: 200, json: { access_token: 'm2m' } };
      if (url.includes('/users?')) return { status: 200, json: new URL(url).searchParams.get('page') === '1'
        ? Array.from({ length: 100 }, (_, i) => ({ id: `other-${i}`, primaryEmail: `other-${i}@example.com`, name: 'user@example.com' }))
        : [{ id: 'exact-user', primaryEmail: 'user@example.com' }] };
      if (url.endsWith('/has-password')) return { status: 200, json: { hasPassword: true } };
      if (url.endsWith('/password/verify')) return { status: 204, json: null };
      throw new Error(`unexpected ${url}`);
    });
    const result = await buildService().loginByAccountPassword('user@example.com', 'Password123!');
    expect(result.identity.sub).toBe('exact-user');
    expect((global.fetch as jest.Mock).mock.calls.some(([url]) => String(url).includes('page=2'))).toBe(true);
  });

  it('stops searching as soon as the exact account is found on a full page', async () => {
    managementMock();
    const fallback = global.fetch;
    global.fetch = jest.fn(async (url, init) => {
      if (String(url).includes('/users?')) {
        expect(new URL(String(url)).searchParams.get('page')).toBe('1');
        return new Response(JSON.stringify([
          { id: 'user-1', primaryEmail: 'user@example.com' },
          ...Array.from({ length: 99 }, (_, i) => ({ id: `other-${i}`, primaryEmail: `other-${i}@example.com` })),
        ]), { status: 200 });
      }
      return fallback(url, init);
    });
    const result = await buildService().loginByAccountPassword('user@example.com', 'Password123!');
    expect(result.identity.sub).toBe('user-1');
  });

  describe('application access control', () => {
    const emptyRules = { userIds: [], userRoleIds: [], organizationIds: [], organizationRoleRules: [] };
    function accessService(rules: any = emptyRules, options: any = {}, extra?: (url: URL) => any) {
      mockFetch((url) => {
        const u = new URL(url);
        if (u.pathname === '/oidc/token') return { status: 200, json: { access_token: 'm2m' } };
        if (u.pathname === '/api/applications/portal') return { status: 200, json: { appLevelAccessControlEnabled: options.enabled ?? true } };
        if (u.pathname === '/api/applications/portal/access-control') return { status: options.rulesStatus ?? 200, json: rules };
        if (u.pathname === '/api/users/u') return { status: 200, json: { id: 'u', isSuspended: options.suspended ?? false } };
        if (extra) return extra(u);
        throw new Error(`unexpected ${url}`);
      });
      return buildService({ LOGTO_APP_ID: 'portal' });
    }
    it('allows an explicitly assigned historical user', async () => {
      await expect(accessService({ ...emptyRules, userIds: ['u'] }).assertApplicationAccess('u')).resolves.toBeUndefined();
    });
    it('allows new users through their default user role', async () => {
      const service = accessService({ ...emptyRules, userRoleIds: ['default'] }, {}, () => ({ status: 200, json: [{ id: 'default' }] }));
      await expect(service.assertApplicationAccess('u')).resolves.toBeUndefined();
    });
    it('finds matching user roles beyond the first page', async () => {
      const service = accessService({ ...emptyRules, userRoleIds: ['allowed'] }, {}, (u) => ({ status: 200, json: u.searchParams.get('page') === '1' ? Array.from({ length: 100 }, (_, i) => ({ id: `r-${i}` })) : [{ id: 'allowed' }] }));
      await expect(service.assertApplicationAccess('u')).resolves.toBeUndefined();
    });
    it('allows an organization member without paginating the organizations endpoint', async () => {
      const service = accessService({ ...emptyRules, organizationIds: ['org'] }, {}, (u) => {
        expect(u.search).toBe('');
        return { status: 200, json: [{ id: 'org' }] };
      });
      await expect(service.assertApplicationAccess('u')).resolves.toBeUndefined();
    });
    it('requires both organization membership and a matching organization role', async () => {
      const service = accessService({ ...emptyRules, organizationRoleRules: [{ organizationId: 'org', organizationRoleIds: ['org-role'] }] }, {}, (u) => ({ status: 200, json: [{ id: u.pathname.endsWith('/organizations') ? 'org' : 'org-role' }] }));
      await expect(service.assertApplicationAccess('u')).resolves.toBeUndefined();
    });
    it('rejects a user outside the allow rules', async () => {
      await expect(accessService().assertApplicationAccess('u')).rejects.toMatchObject({ status: 403 });
    });
    it('rejects a suspended Logto user even if application access control is disabled', async () => {
      await expect(accessService(emptyRules, { suspended: true, enabled: false }).assertApplicationAccess('u')).rejects.toMatchObject({ status: 403 });
    });
    it('permits active users when the application rules are disabled', async () => {
      await expect(accessService(emptyRules, { enabled: false }).assertApplicationAccess('u')).resolves.toBeUndefined();
    });
    it('fails closed when the rules API is unavailable', async () => {
      await expect(accessService({}, { rulesStatus: 503 }).assertApplicationAccess('u')).rejects.toMatchObject({ status: 503 });
    });
    it('fails closed on malformed role responses', async () => {
      const service = accessService({ ...emptyRules, userRoleIds: ['role'] }, {}, () => ({ status: 200, json: {} }));
      await expect(service.assertApplicationAccess('u')).rejects.toMatchObject({ status: 503 });
    });
    it('requires old platform sessions to authenticate with Logto before renewal', async () => {
      await expect(buildService().assertSessionApplicationAccess('local')).rejects.toMatchObject({ status: 401 });
    });
    it('checks current application access when a cached Logto session is renewed', async () => {
      const service = accessService(emptyRules);
      await service.cacheUserAccessToken('local', 'logto:u');
      await expect(service.assertSessionApplicationAccess('local')).rejects.toMatchObject({ status: 403 });
    });
  });

});
