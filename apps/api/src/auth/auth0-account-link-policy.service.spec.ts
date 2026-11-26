import { Auth0AccountLinkPolicyService } from './auth0-account-link-policy.service';

function buildPolicy(configValues: Record<string, string | undefined> = {}) {
  const config = {
    get: jest.fn((key: string) => configValues[key]),
  };
  const prisma = {
    userVerification: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    tenant: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  const service = new Auth0AccountLinkPolicyService(config as any, prisma as any);
  return { service, config, prisma };
}

describe('Auth0AccountLinkPolicyService', () => {
  const user = { id: 'user-1', role: 'USER' };

  it('denies existing-account email auto-link by default', async () => {
    const { service, prisma } = buildPolicy();

    await expect(service.canAutoLinkExistingUser({
      user,
      profile: {
        email: 'user@example.com',
        emailVerified: true,
        connection: 'Username-Password-Authentication',
      },
    })).resolves.toEqual({
      allowed: false,
      reason: 'email_auto_link_disabled',
    });

    expect(prisma.userVerification.findFirst).not.toHaveBeenCalled();
    expect(prisma.tenant.findFirst).not.toHaveBeenCalled();
  });

  it('requires an explicit connection allowlist when auto-link is enabled', async () => {
    const { service } = buildPolicy({
      AUTH0_EMAIL_AUTO_LINK_ENABLED: 'true',
    });

    await expect(service.canAutoLinkExistingUser({
      user,
      profile: {
        email: 'user@example.com',
        emailVerified: true,
        connection: 'Username-Password-Authentication',
      },
    })).resolves.toEqual({
      allowed: false,
      reason: 'connection_allowlist_empty',
    });
  });

  it('allows only configured connection and domain combinations', async () => {
    const { service } = buildPolicy({
      AUTH0_EMAIL_AUTO_LINK_ENABLED: 'true',
      AUTH0_EMAIL_AUTO_LINK_ALLOWED_CONNECTIONS: 'Username-Password-Authentication',
      AUTH0_EMAIL_AUTO_LINK_ALLOWED_DOMAINS: 'example.com',
    });

    await expect(service.canAutoLinkExistingUser({
      user,
      profile: {
        email: 'User@Example.com',
        emailVerified: true,
        connection: 'username-password-authentication',
      },
    })).resolves.toEqual({ allowed: true });
  });

  it('denies unallowlisted social or enterprise connections', async () => {
    const { service } = buildPolicy({
      AUTH0_EMAIL_AUTO_LINK_ENABLED: 'true',
      AUTH0_EMAIL_AUTO_LINK_ALLOWED_CONNECTIONS: 'Username-Password-Authentication',
    });

    await expect(service.canAutoLinkExistingUser({
      user,
      profile: {
        email: 'user@example.com',
        emailVerified: true,
        connection: 'google-oauth2',
      },
    })).resolves.toEqual({
      allowed: false,
      reason: 'connection_not_allowed',
    });
  });

  it('denies emails outside the configured domain allowlist', async () => {
    const { service } = buildPolicy({
      AUTH0_EMAIL_AUTO_LINK_ENABLED: 'true',
      AUTH0_EMAIL_AUTO_LINK_ALLOWED_CONNECTIONS: 'Username-Password-Authentication',
      AUTH0_EMAIL_AUTO_LINK_ALLOWED_DOMAINS: 'example.com',
    });

    await expect(service.canAutoLinkExistingUser({
      user,
      profile: {
        email: 'user@other.com',
        emailVerified: true,
        connection: 'Username-Password-Authentication',
      },
    })).resolves.toEqual({
      allowed: false,
      reason: 'email_domain_not_allowed',
    });
  });

  it('blocks admin accounts even when connection and domain are allowlisted', async () => {
    const { service, prisma } = buildPolicy({
      AUTH0_EMAIL_AUTO_LINK_ENABLED: 'true',
      AUTH0_EMAIL_AUTO_LINK_ALLOWED_CONNECTIONS: 'Username-Password-Authentication',
    });

    await expect(service.canAutoLinkExistingUser({
      user: { id: 'admin-1', role: 'ADMIN' },
      profile: {
        email: 'admin@example.com',
        emailVerified: true,
        connection: 'Username-Password-Authentication',
      },
    })).resolves.toEqual({
      allowed: false,
      reason: 'high_value_account_requires_explicit_link',
    });

    expect(prisma.userVerification.findFirst).not.toHaveBeenCalled();
    expect(prisma.tenant.findFirst).not.toHaveBeenCalled();
  });

  it('blocks enterprise-verified accounts', async () => {
    const { service, prisma } = buildPolicy({
      AUTH0_EMAIL_AUTO_LINK_ENABLED: 'true',
      AUTH0_EMAIL_AUTO_LINK_ALLOWED_CONNECTIONS: 'Username-Password-Authentication',
    });
    prisma.userVerification.findFirst.mockResolvedValue({ id: 'verification-1' });

    await expect(service.canAutoLinkExistingUser({
      user,
      profile: {
        email: 'user@example.com',
        emailVerified: true,
        connection: 'Username-Password-Authentication',
      },
    })).resolves.toEqual({
      allowed: false,
      reason: 'high_value_account_requires_explicit_link',
    });
  });

  it('已释放的企业实名不再算高价值账户（否则转出企业的用户永远无法自动关联）', async () => {
    // ⚠️ mock 必须按 where 过滤，否则删掉生产代码里的 `releasedAt: null` 测试照旧全绿（评审 P1）。
    const { service, prisma } = buildPolicy({
      AUTH0_EMAIL_AUTO_LINK_ENABLED: 'true',
      AUTH0_EMAIL_AUTO_LINK_ALLOWED_CONNECTIONS: 'Username-Password-Authentication',
    });
    // 库里只有一条**已释放**的企业实名。
    prisma.userVerification.findFirst.mockImplementation(async (args: any) => (
      args?.where?.releasedAt === null
        ? null
        : { id: 'verification-released' }
    ));
    prisma.tenant.findFirst.mockResolvedValue(null);

    await expect(service.canAutoLinkExistingUser({
      user,
      profile: {
        email: 'user@example.com',
        emailVerified: true,
        connection: 'Username-Password-Authentication',
      },
    })).resolves.toMatchObject({ allowed: true });
    expect(prisma.userVerification.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ releasedAt: null }),
      }),
    );
  });

  it('blocks owners of active non-personal tenants', async () => {
    const { service, prisma } = buildPolicy({
      AUTH0_EMAIL_AUTO_LINK_ENABLED: 'true',
      AUTH0_EMAIL_AUTO_LINK_ALLOWED_CONNECTIONS: 'Username-Password-Authentication',
    });
    prisma.tenant.findFirst.mockResolvedValue({ id: 'tenant-1' });

    await expect(service.canAutoLinkExistingUser({
      user,
      profile: {
        email: 'owner@example.com',
        emailVerified: true,
        connection: 'Username-Password-Authentication',
      },
    })).resolves.toEqual({
      allowed: false,
      reason: 'high_value_account_requires_explicit_link',
    });
  });
});
