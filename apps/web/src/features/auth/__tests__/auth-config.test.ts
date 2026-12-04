import { afterEach, describe, expect, it, vi } from 'vitest';

function response(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function freshModule() {
  vi.resetModules();
  return import('../auth-config');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('loadAuthConfig', () => {
  it('applies one valid domestic snapshot and derives Logto UI', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({
      data: {
        version: '12',
        provider: 'logto',
        platform: {
          region: 'domestic',
          currency: 'cny',
          defaultLanguage: 'zh',
        },
        oauth: { logtoAppId: 'app-id', logtoAppHost: 'https://tenant.logto.cn' },
        branding: {
          siteName: '石棠',
          logoUrl: '/logo-stsoft.svg',
          faviconUrl: '/stsoft-favicon.svg',
          homeUrl: 'https://istsoft.com',
        },
        realnameMode: 'aliyun',
        features: { phoneMemberInvites: true, logtoSmsEnabled: false },
      },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const authConfig = await freshModule();

    await expect(authConfig.loadAuthConfig({ attempts: 1 })).resolves.toEqual({
      ok: true,
      version: '12',
    });
    expect(authConfig.getAuthConfig()).toMatchObject({
      version: '12',
      provider: 'logto',
      showLogto: true,
      showAuth0: false,
      locale: 'zh',
      phoneMemberInvitesEnabled: true,
      smsEnabled: false,
        branding: {
        siteName: 'STSoft',
        logoUrl: '/stsoft-logo-full.svg',
        faviconUrl: '/stsoft-kites-favicon.png?v=1',
        homeUrl: 'https://istsoft.com',
      },
    });
    authConfig.applyPlatformMetadata();
    expect(authConfig.platformBrandName()).toBe('STSoft');
    expect(authConfig.platformLogoUrl()).toContain('/stsoft-logo-full.svg');
    expect(authConfig.platformHomeUrl()).toBe('https://istsoft.com');
    expect(document.title).toBe('STSoft API Platform');
    expect(document.querySelector('link[rel="icon"]')?.getAttribute('href')).toContain(
      '/stsoft-kites-favicon.png',
    );
    // 用 stringContaining 校验路径：本地 .env.local 会把 API base 注入成绝对地址
    // （http://localhost:3000/api/...），CI 无该文件时为相对 /api/...，两者都应通过。
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/auth/config'), expect.objectContaining({
      cache: 'no-store',
      credentials: 'include',
    }));
  });


  it('accepts logto for both domestic and overseas regions', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      data: {
        version: '20',
        provider: 'logto',
        platform: { region: 'overseas', currency: 'usd', defaultLanguage: 'en' },
        oauth: { logtoAppHost: 'http://localhost:3001', logtoAppId: 'app' },
      },
    })));
    const authConfig = await freshModule();
    await expect(authConfig.loadAuthConfig({ attempts: 1 })).resolves.toEqual({
      ok: true,
      version: '20',
    });
    expect(authConfig.isDomesticDeployment()).toBe(false);
    expect(authConfig.getAuthConfig()).toMatchObject({
      provider: 'logto',
      showAuth0: true,
      overseasLogto: true,
      logtoConfigured: true,
      showLogto: false,
    });
  });

  it('fails closed when provider conflicts with region', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      data: {
        version: '13',
        provider: 'auth0',
        platform: { region: 'domestic', currency: 'cny' },
        oauth: {},
      },
    })));
    const authConfig = await freshModule();

    await expect(authConfig.loadAuthConfig({ attempts: 1 })).resolves.toMatchObject({
      ok: false,
      reason: 'invalid',
    });
  });

  it('applies Admin branding to page metadata and public brand helpers', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      data: {
        version: '15',
        provider: 'auth0',
        platform: { region: 'overseas', currency: 'usd', defaultLanguage: 'en' },
        oauth: {},
        branding: {
          siteName: '石棠企业版',
          logoUrl: 'https://assets.example.com/logo.svg',
          themeColor: '#D97706',
          faviconUrl: 'https://assets.example.com/favicon.svg',
          homeUrl: 'https://portal.example.com',
        },
      },
    })));
    const authConfig = await freshModule();

    await expect(authConfig.loadAuthConfig({ attempts: 1 })).resolves.toEqual({
      ok: true,
      version: '15',
    });
    authConfig.applyPlatformMetadata();

    expect(authConfig.platformBrandName()).toBe('石棠企业版');
    expect(authConfig.platformLogoUrl()).toBe('https://assets.example.com/logo.svg');
    expect(authConfig.platformHomeUrl()).toBe('https://portal.example.com');
    expect(document.title).toBe('STSoft API Platform');
    expect(document.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe(
      'https://assets.example.com/favicon.svg',
    );
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
      '#D97706',
    );
  });

  it('retries transient failures and succeeds with the latest snapshot', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(response({
        data: {
          version: '14',
          provider: 'auth0',
          platform: { region: 'overseas', currency: 'usd', defaultLanguage: 'en' },
          oauth: {},
        },
      }));
    vi.stubGlobal('fetch', fetchMock);
    const authConfig = await freshModule();

    await expect(authConfig.loadAuthConfig({
      attempts: 2,
      retryDelaysMs: [0],
    })).resolves.toEqual({ ok: true, version: '14' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns an error after all HTTP attempts fail', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ message: 'unavailable' }, 503));
    vi.stubGlobal('fetch', fetchMock);
    const authConfig = await freshModule();

    await expect(authConfig.loadAuthConfig({
      attempts: 3,
      retryDelaysMs: [0, 0],
    })).resolves.toEqual({
      ok: false,
      reason: 'http',
      message: '登录配置请求失败 (503)',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
