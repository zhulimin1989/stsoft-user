import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { RuntimeConfigService } from './runtime-config.service';

const overseasRow = {
  key: 'deploymentConfig',
  value: JSON.stringify({
    region: 'overseas',
    currency: 'usd',
    defaultLanguage: 'en',
    oauth: { auth0Domain: 'tenant.auth0.com' },
  }),
  version: 4n,
};

function buildService(options: {
  row?: typeof overseasRow | null;
  legacyRows?: Array<{ key: string; value: string; version?: bigint }>;
  env?: Record<string, string | undefined>;
} = {}) {
  const prisma = {
    runtimeConfig: {
      findUnique: jest.fn().mockResolvedValue(options.row ?? null),
      findMany: jest.fn().mockResolvedValue(options.legacyRows ?? []),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue(undefined),
    },
  };
  const config = {
    get: jest.fn((key: string) => options.env?.[key]),
  };
  return {
    service: new RuntimeConfigService(prisma as any, config as any),
    prisma,
  };
}

describe('RuntimeConfigService deployment snapshot', () => {
  it('keeps phone member invitations closed by default in production', () => {
    const { service } = buildService({ env: { NODE_ENV: 'production' } });

    expect(service.phoneMemberInvitesEnabled()).toBe(false);
  });

  it('opens phone member invitations only when the rollout switch is explicit', () => {
    const { service } = buildService({
      env: {
        NODE_ENV: 'production',
        TENANT_PHONE_INVITES_ENABLED: 'true',
        PHONE_LOOKUP_HMAC_KEY: '11'.repeat(32),
      },
    });

    expect(service.phoneMemberInvitesEnabled()).toBe(true);
  });

  it('keeps phone invitations closed when the blind-index key is missing', () => {
    const { service } = buildService({
      env: {
        NODE_ENV: 'production',
        TENANT_PHONE_INVITES_ENABLED: 'true',
      },
    });

    expect(service.phoneMemberInvitesEnabled()).toBe(false);
  });

  it('keeps phone invitations closed when lookup and encryption reuse one key', () => {
    const reused = '22'.repeat(32);
    const { service } = buildService({
      env: {
        NODE_ENV: 'production',
        TENANT_PHONE_INVITES_ENABLED: 'true',
        PHONE_LOOKUP_HMAC_KEY: reused,
        EMAIL_PHONE_ENCRYPTION_KEY: reused,
      },
    });

    expect(service.phoneMemberInvitesEnabled()).toBe(false);
  });

  it('derives provider exclusively from region', async () => {
    const row = {
      ...overseasRow,
      value: JSON.stringify({
        region: 'domestic',
        provider: 'auth0',
        currency: 'cny',
        defaultLanguage: 'zh',
        oauth: {},
      }),
    };
    const { service } = buildService({ row });

    await expect(service.getDeploymentConfig()).resolves.toEqual({
      version: '4',
      region: 'domestic',
      provider: 'logto',
      currency: 'cny',
      defaultLanguage: 'zh',
      oauth: {},
    });
  });

  it('reads the database on every call instead of keeping process-local state', async () => {
    const { service, prisma } = buildService({ row: overseasRow });
    prisma.runtimeConfig.findUnique
      .mockResolvedValueOnce(overseasRow)
      .mockResolvedValueOnce({
        ...overseasRow,
        version: 5n,
        value: JSON.stringify({ region: 'domestic', currency: 'cny', oauth: {} }),
      });

    await expect(service.getAuthProvider()).resolves.toBe('auth0');
    await expect(service.getAuthProvider()).resolves.toBe('logto');
    expect(prisma.runtimeConfig.findUnique).toHaveBeenCalledTimes(2);
  });

  it('migrates legacy provider to region when the unified row is not present', async () => {
    const { service } = buildService({
      legacyRows: [
        { key: 'authConfig', value: JSON.stringify({ provider: 'authing' }) },
        { key: 'oauthConfig', value: JSON.stringify({ authingAppId: 'app-id' }) },
      ],
    });

    await expect(service.getDeploymentConfig()).resolves.toEqual({
      version: '0',
      region: 'domestic',
      provider: 'logto',
      currency: 'cny',
      defaultLanguage: 'zh',
      oauth: {},
    });
  });

  it('uses PLATFORM_REGION as the production-safe fallback', async () => {
    const { service } = buildService({
      env: { NODE_ENV: 'production', PLATFORM_REGION: 'domestic' },
    });

    await expect(service.getDeploymentConfig()).resolves.toMatchObject({
      region: 'domestic',
      provider: 'logto',
      currency: 'cny',
    });
  });

  it('reports logto as the effective provider only when AUTH_IDP=logto', async () => {
    const switched = buildService({ row: overseasRow, env: { AUTH_IDP: 'logto' } }).service;
    await expect(switched.getAuthProvider()).resolves.toBe('logto');
    await expect(switched.getDeploymentConfig()).resolves.toMatchObject({ provider: 'auth0' });

    const notSwitched = buildService({ row: overseasRow }).service;
    await expect(notSwitched.getAuthProvider()).resolves.toBe('auth0');
  });

  it('fails closed in production when neither snapshot nor region exists', async () => {
    const { service } = buildService({ env: { NODE_ENV: 'production' } });
    await expect(service.getDeploymentConfig()).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });
});

describe('RuntimeConfigService.applyDeploymentConfig', () => {
  const incoming = {
    version: '9',
    region: 'domestic',
    provider: 'logto',
    currency: 'cny',
    defaultLanguage: 'zh',
    oauth: { logtoAppHost: 'https://logto.example.com' },
  };

  it('atomically updates only rows with an older version', async () => {
    const appliedRow = {
      key: 'deploymentConfig',
      version: 9n,
      value: JSON.stringify({
        region: 'domestic',
        currency: 'cny',
        defaultLanguage: 'zh',
        oauth: incoming.oauth,
      }),
    };
    const { service, prisma } = buildService({ row: appliedRow as any });

    await expect(service.applyDeploymentConfig(incoming)).resolves.toEqual(incoming);
    expect(prisma.runtimeConfig.updateMany).toHaveBeenCalledWith({
      where: { key: 'deploymentConfig', version: { lt: 9n } },
      data: {
        value: JSON.stringify({
          region: 'domestic',
          currency: 'cny',
          defaultLanguage: 'zh',
          oauth: incoming.oauth,
        }),
        version: 9n,
      },
    });
  });

  it('does not allow a delayed snapshot to roll back a newer version', async () => {
    const newer = { ...overseasRow, version: 10n };
    const { service, prisma } = buildService({ row: newer });
    prisma.runtimeConfig.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.applyDeploymentConfig(incoming)).resolves.toMatchObject({
      version: '10',
      region: 'overseas',
      provider: 'auth0',
    });
    expect(prisma.runtimeConfig.create).not.toHaveBeenCalled();
  });

  it('accepts logto in either region but rejects unknown provider values', async () => {
    const { service, prisma } = buildService();
    await expect(
      service.applyDeploymentConfig({ ...incoming, provider: 'auht0' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.applyDeploymentConfig({ ...incoming, provider: 'logto' }),
    ).resolves.toBeDefined();
    await expect(
      service.applyDeploymentConfig({ ...incoming, region: 'overseas', currency: 'usd', provider: 'logto' }),
    ).resolves.toBeDefined();
    expect(prisma.runtimeConfig.updateMany).toHaveBeenCalledTimes(2);
  });

  it('rejects a provider that conflicts with region', async () => {
    const { service, prisma } = buildService();
    await expect(
      service.applyDeploymentConfig({ ...incoming, provider: 'auth0' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.runtimeConfig.updateMany).not.toHaveBeenCalled();
  });
});
