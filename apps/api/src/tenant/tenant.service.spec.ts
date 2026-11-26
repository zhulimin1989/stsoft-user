import { BadRequestException } from '@nestjs/common';
import type { BillingWorkspaceBalance } from '../billing/billing-account.client';
import { TenantService } from './tenant.service';
import { TenantRepository } from './tenant.repository';
import { normalizeMainlandPhone } from '@ruidong/shared';

type RepoMock = {
  findMembership: jest.Mock;
  getTenantDeletionBlockers: jest.Mock;
  softDeleteTenant: jest.Mock;
  findEnterpriseBillingAccountId: jest.Mock;
  resolveEnterpriseRootTenantIds: jest.Mock;
};

function makePhoneLookup() {
  const keyFor = (phone?: string | null) => {
    const canonical = normalizeMainlandPhone(phone);
    return canonical ? `lookup:${canonical}` : null;
  };
  return {
    keyFor: jest.fn(keyFor),
    keyForStoredPhone: jest.fn(keyFor),
    maskStoredPhone: jest.fn((phone?: string | null) => {
      const canonical = normalizeMainlandPhone(phone);
      return canonical ? `${canonical.slice(0, 3)}****${canonical.slice(-4)}` : null;
    }),
  };
}

function buildService(
  blockers = { apiKeyCount: 0 },
  tenantType = 'team',
  billingBalance: BillingWorkspaceBalance = {
    tenantId: 'tenant-1',
    balanceCents: 0,
    balanceUsd: 0,
  },
  platformCurrency = 'cny',
  tenantExtras: { slug?: string | null; billingAccountId?: string | null } = {},
) {
  const repo: RepoMock = {
    findMembership: jest.fn().mockResolvedValue({
      role: 'owner',
      status: 'active',
      tenant: {
        id: 'tenant-1',
        type: tenantType,
        status: 'active',
        ownerUserId: 'user-1',
        slug: tenantExtras.slug ?? null,
        billingAccountId: tenantExtras.billingAccountId ?? null,
      },
    }),
    getTenantDeletionBlockers: jest.fn().mockResolvedValue(blockers),
    softDeleteTenant: jest.fn().mockResolvedValue({ id: 'tenant-1' }),
    findEnterpriseBillingAccountId: jest.fn().mockResolvedValue(
      tenantExtras.billingAccountId ?? null,
    ),
    resolveEnterpriseRootTenantIds: jest.fn().mockResolvedValue(new Map()),
  };
  const billingClient = {
    getWorkspaceBalances: jest.fn().mockResolvedValue([billingBalance]),
  };
  const runtimeConfig = {
    phoneMemberInvitesEnabled: jest.fn().mockReturnValue(true),
    getPlatformConfig: jest.fn().mockResolvedValue({
      currency: platformCurrency,
      region: 'domestic',
    }),
  };

  return {
    repo,
    billingClient,
    runtimeConfig,
    service: new TenantService(
      repo as unknown as TenantRepository,
      runtimeConfig as any,
      makePhoneLookup() as any,
      billingClient as any,
      undefined,
      undefined,
      undefined,
      undefined,
    ),
  };
}

describe('TenantService.deleteTenant', () => {
  it('soft deletes a team workspace when it has no API keys or balance', async () => {
    const { repo, service } = buildService();

    await expect(service.deleteTenant('user-1', 'tenant-1')).resolves.toBeUndefined();

    expect(repo.getTenantDeletionBlockers).toHaveBeenCalledWith('tenant-1');
    expect(repo.softDeleteTenant).toHaveBeenCalledWith('tenant-1', 'user-1');
  });

  it('keeps personal workspaces protected', async () => {
    const { repo, service } = buildService(undefined, 'personal');

    await expect(service.deleteTenant('user-1', 'tenant-1')).rejects.toThrow(
      BadRequestException,
    );

    expect(repo.getTenantDeletionBlockers).not.toHaveBeenCalled();
    expect(repo.softDeleteTenant).not.toHaveBeenCalled();
  });

  it('rejects deletion when the workspace still has API keys', async () => {
    const { repo, service } = buildService({
      apiKeyCount: 2,
    });

    await expect(service.deleteTenant('user-1', 'tenant-1')).rejects.toThrow(
      '不能删除该 Workspace：还有 2 个 API Key。请先删除 API Key 并处理余额。',
    );

    expect(repo.softDeleteTenant).not.toHaveBeenCalled();
  });

  it('rejects deletion when the workspace still has a balance', async () => {
    const { repo, service } = buildService(
      { apiKeyCount: 0 },
      'team',
      { tenantId: 'tenant-1', balanceCents: 1234, balanceUsd: 12.34 },
    );

    await expect(service.deleteTenant('user-1', 'tenant-1')).rejects.toThrow(
      '不能删除该 Workspace：还有余额 ¥12.34。请先删除 API Key 并处理余额。',
    );

    expect(repo.softDeleteTenant).not.toHaveBeenCalled();
  });

  it('prefers the currency metadata returned by Billing', async () => {
    const { repo, runtimeConfig, service } = buildService(
      { apiKeyCount: 0 },
      'team',
      {
        tenantId: 'tenant-1',
        balanceCents: 1234,
        balanceUsd: 12.34,
        currency: 'sgd',
        currencySymbol: 'S$',
      },
      'cny',
    );

    await expect(service.deleteTenant('user-1', 'tenant-1')).rejects.toThrow(
      '不能删除该 Workspace：还有余额 S$12.34。请先删除 API Key 并处理余额。',
    );

    expect(runtimeConfig.getPlatformConfig).not.toHaveBeenCalled();
    expect(repo.softDeleteTenant).not.toHaveBeenCalled();
  });

  it('rejects delete when billing balance verification is unavailable', async () => {
    const { repo, billingClient, service } = buildService();
    billingClient.getWorkspaceBalances.mockRejectedValue(new Error('billing down'));

    await expect(service.deleteTenant('user-1', 'tenant-1')).rejects.toThrow(
      '暂时无法验证 Workspace 余额，请稍后再试',
    );

    expect(repo.softDeleteTenant).not.toHaveBeenCalled();
  });

  it('rejects deleting the enterprise root workspace', async () => {
    const { repo, service } = buildService(
      { apiKeyCount: 0 },
      'enterprise',
      { tenantId: 'tenant-1', balanceCents: 0, balanceUsd: 0 },
      'cny',
      { slug: 'enterprise-bf9659e2' },
    );

    await expect(service.deleteTenant('user-1', 'tenant-1')).rejects.toThrow(
      '企业开通主区不能删除，如需交接请转让企业管理员',
    );

    expect(repo.getTenantDeletionBlockers).not.toHaveBeenCalled();
    expect(repo.softDeleteTenant).not.toHaveBeenCalled();
  });

  it('rejects deleting the enterprise root even when its slug looks like a department', async () => {
    const { repo, service } = buildService(
      { apiKeyCount: 0 },
      'enterprise',
      { tenantId: 'tenant-1', balanceCents: 0, balanceUsd: 0 },
      'cny',
      { slug: 'enterprise-ws-root', billingAccountId: 'ba-1' },
    );
    repo.resolveEnterpriseRootTenantIds.mockResolvedValue(new Map([['ba-1', 'tenant-1']]));

    await expect(service.deleteTenant('user-1', 'tenant-1')).rejects.toThrow(
      '企业开通主区不能删除，如需交接请转让企业管理员',
    );

    expect(repo.softDeleteTenant).not.toHaveBeenCalled();
  });

  it('allows deleting a department workspace', async () => {
    const { repo, service } = buildService(
      { apiKeyCount: 0 },
      'enterprise',
      { tenantId: 'tenant-1', balanceCents: 0, balanceUsd: 0 },
      'cny',
      { slug: 'enterprise-ws-1af14a4b9039', billingAccountId: 'ba-1' },
    );
    repo.resolveEnterpriseRootTenantIds.mockResolvedValue(new Map([['ba-1', 'root-1']]));

    await expect(service.deleteTenant('user-1', 'tenant-1')).resolves.toBeUndefined();

    expect(repo.softDeleteTenant).toHaveBeenCalledWith('tenant-1', 'user-1');
  });
});

describe('TenantService workspace member lifecycle', () => {
  const now = new Date('2026-06-01T00:00:00.000Z');

  function makeTenant() {
    return {
      id: 'tenant-1',
      name: 'Team',
      slug: 'team',
      type: 'team',
      status: 'active',
      ownerUserId: 'owner-1',
      billingAccountId: null as string | null,
      createdAt: now,
      updatedAt: now,
    };
  }

  function makeUser(id = 'owner-1') {
    return {
      id,
      email: `${id}@example.com`,
      phone: null,
      nickname: id,
      avatar: null,
      role: 'user',
      isActive: true,
      currentTenantId: 'tenant-1',
      createdAt: now,
      updatedAt: now,
    };
  }

  function buildWorkspaceService(
    overrides: Record<string, jest.Mock> = {},
    workspaceMirrorOutbox?: {
      buildCreateData: jest.Mock;
      buildEnterpriseOwnerTransferCreateData?: jest.Mock;
      processDue: jest.Mock;
    },
    platformRegion: 'domestic' | 'overseas' = 'domestic',
    phoneInvitesEnabled = true,
  ) {
    const tenant = makeTenant();
    const owner = makeUser('owner-1');
    const repo = {
      findUserById: jest.fn().mockResolvedValue(owner),
      findPersonalTenant: jest.fn().mockResolvedValue(tenant),
      listMemberships: jest.fn().mockResolvedValue([
        {
          tenantId: 'tenant-1',
          role: 'owner',
          status: 'active',
          tenant,
        },
      ]),
      resolveEnterpriseSubjectNames: jest.fn().mockResolvedValue(new Map()),
      resolveEnterpriseRootTenantIds: jest.fn().mockResolvedValue(new Map()),
      findActiveEnterpriseTenantByName: jest.fn().mockResolvedValue(null),
      setCurrentTenant: jest.fn(),
      findMembership: jest.fn().mockResolvedValue({
        role: 'owner',
        status: 'active',
        tenant,
      }),
      findUserByEmail: jest.fn().mockResolvedValue(null),
      findUserByPhone: jest.fn().mockResolvedValue(null),
      findPendingInviteByTenantAndEmail: jest.fn().mockResolvedValue(null),
      findPendingInviteByTenantAndPhone: jest.fn().mockResolvedValue(null),
      findPendingInvitesByVerifiedContacts: jest.fn().mockResolvedValue([]),
      listMembers: jest.fn().mockResolvedValue([]),
      listPendingInvites: jest.fn().mockResolvedValue([]),
      createPendingInvite: jest.fn(async (data) => {
        const { phone, ...stored } = data;
        return {
          id: 'invite-1',
          ...stored,
          email: data.email ?? null,
          ...(phone
            ? {
              phoneLookupKey: `lookup:${phone}`,
              phoneMasked: `${phone.slice(0, 3)}****${phone.slice(-4)}`,
            }
            : { phoneLookupKey: null, phoneMasked: null }),
          status: 'pending',
          createdAt: now,
        };
      }),
      updatePendingInvite: jest.fn(),
      findMemberByTenantAndUser: jest.fn(),
      activateInvitedMember: jest.fn(),
      revokeInvite: jest.fn(),
      revokePendingInviteAsCurrentOwner: jest.fn().mockResolvedValue(true),
      findMemberById: jest.fn(),
      updateMemberAsCurrentOwner: jest.fn(),
      removeMemberAndSoftDeleteApiKeys: jest.fn(),
      ...overrides,
    };
    const billingClient = {
      mirrorWorkspace: jest.fn().mockResolvedValue(null),
      revokeApiKey: jest.fn().mockResolvedValue(null),
      getWorkspaceBalances: jest.fn().mockResolvedValue([]),
      updateWorkspaceAllowance: jest.fn().mockResolvedValue({
        tenantId: 'tenant-1',
        balanceCents: 0,
        balanceUsd: 0,
        accountBalanceCents: 0,
        accountBalanceUsd: 0,
        allowanceCents: null,
        allowanceUsd: null,
        allowanceUsedCents: 0,
        allowanceUsedUsd: 0,
        allowanceRemainingCents: null,
        allowanceRemainingUsd: null,
        totalTokens: 0,
        costUsd: 0,
      }),
    };
    const billingEnterprise = {
      attachEnterpriseTenant: jest.fn().mockResolvedValue({}),
      reconcileEnterpriseProvisioning: jest.fn().mockResolvedValue({
        tombstoned: false,
        tombstonedAt: null,
        accountCount: 1,
        accounts: [],
        aggregate: {
          allBindingsCleared: false,
          totalActiveMembers: 1,
          anyAccountActive: true,
          anyAccountSuspended: false,
          anyAccountQuarantined: false,
          minBalanceUsd: '0',
        },
      }),
    };
    const redis = {
      del: jest.fn().mockResolvedValue(1),
    };
    return {
      repo,
      billingClient,
      billingEnterprise,
      redis,
      service: new TenantService(
        repo as unknown as TenantRepository,
        {
          phoneMemberInvitesEnabled: jest.fn().mockReturnValue(phoneInvitesEnabled),
          getPlatformConfig: jest.fn().mockResolvedValue({
            currency: platformRegion === 'domestic' ? 'cny' : 'usd',
            region: platformRegion,
          }),
        } as any,
        makePhoneLookup() as any,
        billingClient as any,
        billingClient as any,
        billingEnterprise as any,
        redis as any,
        workspaceMirrorOutbox as any,
      ),
    };
  }

  it('keeps the selected personal tenant after enterprise identity is active', async () => {
    const personalTenant = { ...makeTenant(), id: 'personal-1', slug: 'personal-owner-1', type: 'personal' };
    const enterpriseTenant = { ...makeTenant(), id: 'enterprise-1', slug: 'enterprise-v1', type: 'enterprise' };
    const owner = { ...makeUser('owner-1'), currentTenantId: personalTenant.id };
    const { service, repo } = buildWorkspaceService({
      findUserById: jest.fn().mockResolvedValue(owner),
      findPersonalTenant: jest.fn().mockResolvedValue(personalTenant),
      listMemberships: jest.fn().mockResolvedValue([
        {
          tenantId: personalTenant.id,
          role: 'owner',
          status: 'active',
          tenant: personalTenant,
        },
        {
          tenantId: enterpriseTenant.id,
          role: 'owner',
          status: 'active',
          tenant: enterpriseTenant,
        },
      ]),
    });

    const context = await service.getContext('owner-1');

    expect(context.currentTenant.id).toBe(personalTenant.id);
    expect(repo.setCurrentTenant).not.toHaveBeenCalledWith('owner-1', enterpriseTenant.id);
  });

  it('annotates department enterprise tenants with the enterprise account subject name', async () => {
    const personalTenant = {
      ...makeTenant(),
      id: 'personal-1',
      slug: 'personal-member-1',
      type: 'personal',
      ownerUserId: 'member-1',
    };
    const departmentTenant = {
      ...makeTenant(),
      id: 'dept-1',
      name: 'SSG团队',
      slug: 'enterprise-ws-ssg',
      type: 'enterprise',
      billingAccountId: 'ba-ent-1',
      ownerUserId: 'owner-1',
    };
    const member = { ...makeUser('member-1'), currentTenantId: departmentTenant.id };
    const { service } = buildWorkspaceService({
      findUserById: jest.fn().mockResolvedValue(member),
      findPersonalTenant: jest.fn().mockResolvedValue(personalTenant),
      listMemberships: jest.fn().mockResolvedValue([
        { tenantId: personalTenant.id, role: 'owner', status: 'active', tenant: personalTenant },
        { tenantId: departmentTenant.id, role: 'member', status: 'active', tenant: departmentTenant },
      ]),
      resolveEnterpriseSubjectNames: jest.fn().mockResolvedValue(
        new Map([['ba-ent-1', '上海石棠科技有限公司']]),
      ),
      resolveEnterpriseRootTenantIds: jest.fn().mockResolvedValue(
        new Map([['ba-ent-1', 'root-1']]),
      ),
    });

    const context = await service.getContext('member-1');

    expect(context.currentTenant.id).toBe(departmentTenant.id);
    expect(context.currentTenant.name).toBe('SSG团队');
    expect(context.currentTenant.accountSubjectName).toBe('上海石棠科技有限公司');
    expect(context.currentTenant.enterpriseRootTenantId).toBe('root-1');
    expect(
      context.tenants.find((tenant) => tenant.id === departmentTenant.id)?.accountSubjectName,
    ).toBe('上海石棠科技有限公司');
  });

  it('falls back to the personal tenant when there is no current tenant', async () => {
    const personalTenant = { ...makeTenant(), id: 'personal-1', slug: 'personal-owner-1', type: 'personal' };
    const enterpriseA = { ...makeTenant(), id: 'enterprise-a', slug: 'ent-a', type: 'enterprise' };
    const enterpriseB = { ...makeTenant(), id: 'enterprise-b', slug: 'ent-b', type: 'enterprise' };
    const owner = { ...makeUser('owner-1'), currentTenantId: null };
    const { service, repo } = buildWorkspaceService({
      findUserById: jest.fn().mockResolvedValue(owner),
      findPersonalTenant: jest.fn().mockResolvedValue(personalTenant),
      listMemberships: jest.fn().mockResolvedValue([
        { tenantId: personalTenant.id, role: 'owner', status: 'active', tenant: personalTenant },
        { tenantId: enterpriseA.id, role: 'owner', status: 'active', tenant: enterpriseA },
        { tenantId: enterpriseB.id, role: 'owner', status: 'active', tenant: enterpriseB },
      ]),
    });

    const context = await service.getContext('owner-1');

    expect(context.currentTenant.id).toBe(personalTenant.id);
    expect(repo.setCurrentTenant).toHaveBeenCalledWith('owner-1', personalTenant.id);
  });

  it('rejects self-service enterprise tenant creation outside the enterprise subject', async () => {
    const createTenant = jest.fn();
    const { service } = buildWorkspaceService({ createTenant });

    await expect(
      service.createTenant('owner-1', { name: 'Enterprise', type: 'enterprise' }),
    ).rejects.toThrow('企业工作区只能通过企业认证开通');

    expect(createTenant).not.toHaveBeenCalled();
  });

  it('creates an enterprise workspace under the active enterprise subject for owners', async () => {
    const created = {
      ...makeTenant(),
      id: 'enterprise-2',
      slug: 'dept-a',
      type: 'enterprise',
      name: 'Dept A',
      billingAccountId: 'billing-enterprise-1',
    };
    const createTenant = jest.fn().mockResolvedValue(created);
    const personalTenant = {
      ...makeTenant(),
      id: 'personal-1',
      slug: 'personal-owner-1',
      type: 'personal',
    };
    const enterpriseTenant = {
      ...makeTenant(),
      id: 'enterprise-1',
      slug: 'enterprise-v1',
      type: 'enterprise',
      billingAccountId: 'billing-enterprise-1',
    };
    const owner = { ...makeUser('owner-1'), currentTenantId: enterpriseTenant.id };
    const { service, billingClient, billingEnterprise } = buildWorkspaceService({
      createTenant,
      findUserById: jest.fn().mockResolvedValue(owner),
      findPersonalTenant: jest.fn().mockResolvedValue(personalTenant),
      findEnterpriseBillingAccountId: jest.fn().mockResolvedValue('billing-enterprise-1'),
      findActiveEnterpriseProvisioningByBillingAccountId: jest.fn().mockResolvedValue({
        verificationId: 'ver-1',
        billingAccountId: 'billing-enterprise-1',
        tenantId: 'enterprise-1',
        status: 'ACTIVE',
      }),
      listMemberships: jest.fn().mockResolvedValue([
        { tenantId: personalTenant.id, role: 'owner', status: 'active', tenant: personalTenant },
        { tenantId: enterpriseTenant.id, role: 'owner', status: 'active', tenant: enterpriseTenant },
      ]),
    });

    const result = await service.createTenant(
      'owner-1',
      { name: 'Dept A', slug: 'dept-a' },
      enterpriseTenant.id,
    );

    expect(createTenant).toHaveBeenCalledWith({
      ownerUserId: 'owner-1',
      name: 'Dept A',
      slug: expect.stringMatching(/^enterprise-ws-[a-f0-9]{12}$/),
      type: 'enterprise',
      billingAccountId: 'billing-enterprise-1',
    });
    expect(billingClient.mirrorWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant: expect.objectContaining({
          id: 'enterprise-2',
          type: 'enterprise',
        }),
        membership: expect.objectContaining({ userId: 'owner-1', role: 'owner' }),
      }),
    );
    expect(billingEnterprise.attachEnterpriseTenant).toHaveBeenCalledWith(
      'billing-enterprise-1',
      expect.objectContaining({
        tenantId: 'enterprise-2',
        userId: 'owner-1',
      }),
    );
    expect(result.type).toBe('enterprise');
    expect(result.billingAccountId).toBe('billing-enterprise-1');
  });

  it('rejects enterprise department create when the name already exists under the same billing account', async () => {
    const createTenant = jest.fn();
    const personalTenant = { ...makeTenant(), id: 'personal-1', slug: 'personal-owner-1', type: 'personal' };
    const enterpriseTenant = {
      ...makeTenant(),
      id: 'enterprise-1',
      slug: 'enterprise-v1',
      type: 'enterprise',
      billingAccountId: 'billing-enterprise-1',
    };
    const owner = { ...makeUser('owner-1'), currentTenantId: enterpriseTenant.id };
    const { service } = buildWorkspaceService({
      createTenant,
      findUserById: jest.fn().mockResolvedValue(owner),
      findPersonalTenant: jest.fn().mockResolvedValue(personalTenant),
      findEnterpriseBillingAccountId: jest.fn().mockResolvedValue('billing-enterprise-1'),
      findActiveEnterpriseProvisioningByBillingAccountId: jest.fn().mockResolvedValue({
        verificationId: 'ver-1',
        billingAccountId: 'billing-enterprise-1',
        tenantId: 'enterprise-1',
        status: 'ACTIVE',
      }),
      findActiveEnterpriseTenantByName: jest.fn().mockResolvedValue({
        id: 'enterprise-existing',
        name: 'Dept A',
      }),
      listMemberships: jest.fn().mockResolvedValue([
        { tenantId: personalTenant.id, role: 'owner', status: 'active', tenant: personalTenant },
        { tenantId: enterpriseTenant.id, role: 'owner', status: 'active', tenant: enterpriseTenant },
      ]),
    });

    await expect(
      service.createTenant('owner-1', { name: '  Dept A  ' }, enterpriseTenant.id),
    ).rejects.toThrow('同一企业下已存在同名工作区');
    expect(createTenant).not.toHaveBeenCalled();
  });

  it('rejects enterprise department create when current workspace is not the provisioning root', async () => {
    const createTenant = jest.fn();
    const rootTenant = {
      ...makeTenant(),
      id: 'enterprise-1',
      slug: 'enterprise-v1',
      type: 'enterprise',
      billingAccountId: 'billing-enterprise-1',
    };
    const deptTenant = {
      ...makeTenant(),
      id: 'enterprise-dept',
      slug: 'enterprise-ws-x',
      type: 'enterprise',
      billingAccountId: 'billing-enterprise-1',
    };
    const owner = { ...makeUser('owner-1'), currentTenantId: deptTenant.id };
    const { service } = buildWorkspaceService({
      createTenant,
      findUserById: jest.fn().mockResolvedValue(owner),
      findPersonalTenant: jest.fn().mockResolvedValue(null),
      createPersonalTenant: jest.fn().mockResolvedValue({
        ...makeTenant(),
        id: 'personal-1',
        type: 'personal',
      }),
      findEnterpriseBillingAccountId: jest.fn().mockResolvedValue('billing-enterprise-1'),
      findActiveEnterpriseProvisioningByBillingAccountId: jest.fn().mockResolvedValue({
        verificationId: 'ver-1',
        billingAccountId: 'billing-enterprise-1',
        tenantId: rootTenant.id,
        status: 'ACTIVE',
      }),
      listMemberships: jest.fn().mockResolvedValue([
        { tenantId: rootTenant.id, role: 'owner', status: 'active', tenant: rootTenant },
        { tenantId: deptTenant.id, role: 'owner', status: 'active', tenant: deptTenant },
      ]),
    });

    await expect(
      service.createTenant('owner-1', { name: 'Another Dept' }, deptTenant.id),
    ).rejects.toThrow('请先切换到企业开通主区再创建部门工作区');
    expect(createTenant).not.toHaveBeenCalled();
  });

  it('rejects enterprise workspace create when billing reconcile is not ready', async () => {
    const createTenant = jest.fn();
    const enterpriseTenant = {
      ...makeTenant(),
      id: 'enterprise-1',
      slug: 'enterprise-v1',
      type: 'enterprise',
      billingAccountId: 'billing-seed-shitang',
    };
    const owner = { ...makeUser('owner-1'), currentTenantId: enterpriseTenant.id };
    const { service, billingEnterprise } = buildWorkspaceService({
      createTenant,
      findUserById: jest.fn().mockResolvedValue(owner),
      findPersonalTenant: jest.fn().mockResolvedValue(null),
      createPersonalTenant: jest.fn().mockResolvedValue({
        ...makeTenant(),
        id: 'personal-1',
        type: 'personal',
      }),
      findEnterpriseBillingAccountId: jest.fn().mockResolvedValue('billing-seed-shitang'),
      findActiveEnterpriseProvisioningByBillingAccountId: jest.fn().mockResolvedValue({
        verificationId: 'ver-seed',
        billingAccountId: 'billing-seed-shitang',
        tenantId: 'enterprise-1',
        status: 'ACTIVE',
      }),
      listMemberships: jest.fn().mockResolvedValue([
        { tenantId: enterpriseTenant.id, role: 'owner', status: 'active', tenant: enterpriseTenant },
      ]),
    });
    billingEnterprise.reconcileEnterpriseProvisioning.mockResolvedValue({
      tombstoned: false,
      tombstonedAt: null,
      accountCount: 0,
      accounts: [],
      aggregate: {
        allBindingsCleared: true,
        totalActiveMembers: 0,
        anyAccountActive: false,
        anyAccountSuspended: false,
        anyAccountQuarantined: false,
        minBalanceUsd: null,
      },
    });

    await expect(
      service.createTenant(
        'owner-1',
        { name: 'Local Dept', slug: 'local-dept' },
        enterpriseTenant.id,
      ),
    ).rejects.toThrow('当前企业账户状态异常，暂时无法创建新的工作区。请联系管理员恢复账户状态后再试。');

    expect(createTenant).not.toHaveBeenCalled();
    expect(billingEnterprise.attachEnterpriseTenant).not.toHaveBeenCalled();
  });

  it('rejects enterprise workspace creation for enterprise members', async () => {
    const createTenant = jest.fn();
    const personalTenant = {
      ...makeTenant(),
      id: 'personal-1',
      slug: 'personal-member-1',
      type: 'personal',
      ownerUserId: 'member-1',
    };
    const enterpriseTenant = {
      ...makeTenant(),
      id: 'enterprise-1',
      slug: 'enterprise-v1',
      type: 'enterprise',
      billingAccountId: 'billing-enterprise-1',
      ownerUserId: 'owner-1',
    };
    const member = { ...makeUser('member-1'), currentTenantId: enterpriseTenant.id };
    const { service } = buildWorkspaceService({
      createTenant,
      findUserById: jest.fn().mockResolvedValue(member),
      findPersonalTenant: jest.fn().mockResolvedValue(personalTenant),
      listMemberships: jest.fn().mockResolvedValue([
        { tenantId: personalTenant.id, role: 'owner', status: 'active', tenant: personalTenant },
        { tenantId: enterpriseTenant.id, role: 'member', status: 'active', tenant: enterpriseTenant },
      ]),
    });

    await expect(
      service.createTenant('member-1', { name: 'Dept A' }, enterpriseTenant.id),
    ).rejects.toThrow('仅企业管理员可创建工作区');

    expect(createTenant).not.toHaveBeenCalled();
  });

  it('scopes workspace reports to enterprise billing account siblings', async () => {
    const enterpriseA = {
      ...makeTenant(),
      id: 'enterprise-a',
      slug: 'ent-a',
      type: 'enterprise',
      billingAccountId: 'billing-1',
    };
    const enterpriseB = {
      ...makeTenant(),
      id: 'enterprise-b',
      slug: 'ent-b',
      type: 'enterprise',
      billingAccountId: 'billing-1',
    };
    const enterpriseOther = {
      ...makeTenant(),
      id: 'enterprise-other',
      slug: 'ent-other',
      type: 'enterprise',
      billingAccountId: 'billing-2',
    };
    const personalTenant = {
      ...makeTenant(),
      id: 'personal-1',
      slug: 'personal-owner-1',
      type: 'personal',
    };
    const owner = { ...makeUser('owner-1'), currentTenantId: enterpriseA.id };
    const { service } = buildWorkspaceService({
      findUserById: jest.fn().mockResolvedValue(owner),
      findPersonalTenant: jest.fn().mockResolvedValue(personalTenant),
      listMemberships: jest.fn().mockResolvedValue([
        { tenantId: personalTenant.id, role: 'owner', status: 'active', tenant: personalTenant },
        { tenantId: enterpriseA.id, role: 'owner', status: 'active', tenant: enterpriseA },
        { tenantId: enterpriseB.id, role: 'owner', status: 'active', tenant: enterpriseB },
        { tenantId: enterpriseOther.id, role: 'owner', status: 'active', tenant: enterpriseOther },
      ]),
      listWorkspaceReports: jest.fn().mockResolvedValue([
        { tenantId: enterpriseA.id, keyCount: 1, activeKeyCount: 1 },
        { tenantId: enterpriseB.id, keyCount: 2, activeKeyCount: 1 },
        { tenantId: enterpriseOther.id, keyCount: 9, activeKeyCount: 1 },
        { tenantId: personalTenant.id, keyCount: 3, activeKeyCount: 1 },
      ]),
    });

    const reports = await service.getWorkspaceReports('owner-1', enterpriseA.id);
    expect(reports.map((item) => item.tenantId).sort()).toEqual(['enterprise-a', 'enterprise-b']);
  });

  it('scopes workspace reports to the active account subject', async () => {
    const personalTenant = { ...makeTenant(), id: 'personal-1', slug: 'personal-owner-1', type: 'personal' };
    const teamTenant = { ...makeTenant(), id: 'team-1', slug: 'team-1', type: 'team' };
    const enterpriseTenant = { ...makeTenant(), id: 'enterprise-1', slug: 'enterprise-v1', type: 'enterprise' };
    const owner = { ...makeUser('owner-1'), currentTenantId: personalTenant.id };
    const listWorkspaceReports = jest.fn(async (tenantIds: string[]) =>
      tenantIds.map((tenantId) => ({ tenantId, keyCount: 0, activeKeyCount: 0 })),
    );
    const { service, repo, billingClient } = buildWorkspaceService({
      findUserById: jest.fn().mockResolvedValue(owner),
      findPersonalTenant: jest.fn().mockResolvedValue(personalTenant),
      listMemberships: jest.fn().mockResolvedValue([
        { tenantId: personalTenant.id, role: 'owner', status: 'active', tenant: personalTenant },
        { tenantId: teamTenant.id, role: 'owner', status: 'active', tenant: teamTenant },
        { tenantId: enterpriseTenant.id, role: 'owner', status: 'active', tenant: enterpriseTenant },
      ]),
      listWorkspaceReports,
    });

    const personalReports = await service.getWorkspaceReports('owner-1');

    expect(personalReports.map((report) => report.tenantId)).toEqual(['personal-1', 'team-1']);
    expect(listWorkspaceReports).toHaveBeenLastCalledWith(['personal-1', 'team-1']);
    expect(billingClient.getWorkspaceBalances).toHaveBeenLastCalledWith(['personal-1', 'team-1']);

    const enterpriseReports = await service.getWorkspaceReports('owner-1', enterpriseTenant.id);

    expect(repo.setCurrentTenant).toHaveBeenCalledWith('owner-1', enterpriseTenant.id);
    expect(enterpriseReports.map((report) => report.tenantId)).toEqual(['enterprise-1']);
    expect(listWorkspaceReports).toHaveBeenLastCalledWith(['enterprise-1']);
    expect(billingClient.getWorkspaceBalances).toHaveBeenLastCalledWith(['enterprise-1']);
  });

  it('forwards a positive workspace allowance to billing', async () => {
    const tenant = {
      ...makeTenant(),
      id: 'enterprise-dept-1',
      type: 'enterprise',
      ownerUserId: 'owner-1',
    };
    const owner = { ...makeUser('owner-1'), currentTenantId: tenant.id };
    const { service, billingClient } = buildWorkspaceService({
      findUserById: jest.fn().mockResolvedValue(owner),
      findMembership: jest.fn().mockResolvedValue({
        role: 'owner',
        status: 'active',
        tenant,
      }),
      listWorkspaceReports: jest.fn().mockResolvedValue([
        { tenantId: tenant.id, keyCount: 0, activeKeyCount: 0 },
      ]),
    });
    billingClient.updateWorkspaceAllowance.mockResolvedValue({
      tenantId: tenant.id,
      balanceCents: 10000,
      balanceUsd: 100,
      accountBalanceCents: 10000,
      accountBalanceUsd: 100,
      allowanceCents: 50000,
      allowanceUsd: 500,
      allowanceUsedCents: 0,
      allowanceUsedUsd: 0,
      allowanceRemainingCents: 50000,
      allowanceRemainingUsd: 500,
      totalTokens: 0,
      costUsd: 0,
    });

    const report = await service.updateWorkspaceAllowance('owner-1', tenant.id, {
      allowanceCents: 50000,
    });

    expect(billingClient.updateWorkspaceAllowance).toHaveBeenCalledWith(tenant.id, 50000);
    expect(report.allowanceCents).toBe(50000);
  });

  it('treats zero workspace allowance as unlimited (null) before calling billing', async () => {
    const tenant = {
      ...makeTenant(),
      id: 'enterprise-dept-2',
      type: 'enterprise',
      ownerUserId: 'owner-1',
    };
    const owner = { ...makeUser('owner-1'), currentTenantId: tenant.id };
    const { service, billingClient } = buildWorkspaceService({
      findUserById: jest.fn().mockResolvedValue(owner),
      findMembership: jest.fn().mockResolvedValue({
        role: 'owner',
        status: 'active',
        tenant,
      }),
      listWorkspaceReports: jest.fn().mockResolvedValue([
        { tenantId: tenant.id, keyCount: 0, activeKeyCount: 0 },
      ]),
    });

    await service.updateWorkspaceAllowance('owner-1', tenant.id, { allowanceCents: 0 });

    expect(billingClient.updateWorkspaceAllowance).toHaveBeenCalledWith(tenant.id, null);
  });

  it('keeps invited displayName as the pending member nickname', async () => {
    const { service, repo } = buildWorkspaceService();

    const result = await service.inviteMember(
      'owner-1',
      { email: 'new@example.com', role: 'member', displayName: 'Bob' },
      'tenant-1',
    );

    expect(repo.createPendingInvite).toHaveBeenCalledWith(expect.objectContaining({
      displayName: 'Bob',
    }));
    expect(result.member.nickname).toBe('Bob');
    expect(result.requiresRegistration).toBe(true);
  });

  it('creates a phone invitation without leaking the full phone number', async () => {
    const { service, repo } = buildWorkspaceService();

    const result = await service.inviteMember(
      'owner-1',
      { phone: '13800138000', role: 'member', displayName: '张三' },
      'tenant-1',
    );

    expect(repo.findUserByPhone).toHaveBeenCalledWith('13800138000');
    expect(repo.createPendingInvite).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      phone: '13800138000',
      role: 'member',
      invitedByUserId: 'owner-1',
      displayName: '张三',
    });
    expect(result).toEqual(expect.objectContaining({
      accepted: false,
      requiresRegistration: true,
      member: expect.objectContaining({
        email: '',
        phone: '138****8000',
        nickname: '张三',
      }),
    }));
    expect(JSON.stringify(result)).not.toContain('13800138000');
  });

  it('rejects phone invitations in overseas deployments while preserving email invitations', async () => {
    const overseas = buildWorkspaceService({}, undefined, 'overseas');

    await expect(overseas.service.inviteMember(
      'owner-1',
      { phone: '13800138000', role: 'member' },
      'tenant-1',
    )).rejects.toThrow('海外站仅支持通过邮箱邀请成员');
    expect(overseas.repo.createPendingInvite).not.toHaveBeenCalled();

    await expect(overseas.service.inviteMember(
      'owner-1',
      { email: 'member@example.com', role: 'member' },
      'tenant-1',
    )).resolves.toEqual(expect.objectContaining({ accepted: false }));
  });

  it('keeps phone invitations closed until the production rollout switch is enabled', async () => {
    const gated = buildWorkspaceService({}, undefined, 'domestic', false);

    await expect(gated.service.inviteMember(
      'owner-1',
      { phone: '13800138000', role: 'member' },
      'tenant-1',
    )).rejects.toThrow('手机号邀请功能尚未开放');

    expect(gated.repo.createPendingInvite).not.toHaveBeenCalled();
  });

  it('redacts country codes and formatted phones embedded in invitation display names', async () => {
    const { service } = buildWorkspaceService();

    const result = await service.inviteMember(
      'owner-1',
      {
        phone: '13800138000',
        role: 'member',
        displayName: '联系 +86 138-0013-8000',
      },
      'tenant-1',
    );

    expect(result.member.nickname).toBe('联系 138****8000');
    expect(JSON.stringify(result.member)).not.toContain('+86');
    expect(JSON.stringify(result.member)).not.toContain('138-0013-8000');
  });

  it('serializes active and pending directory contacts without leaking legacy phones', async () => {
    const activeUser = {
      ...makeUser('legacy-phone-user'),
      email: null,
      phone: '+8613800138000',
      nickname: '+86 138 0013 8000',
    };
    const activeMember = {
      id: 'member-legacy-phone',
      tenantId: 'tenant-1',
      userId: activeUser.id,
      role: 'member',
      status: 'active',
      displayName: '成员 138-0013-8000',
      joinedAt: now,
      user: activeUser,
    };
    const pendingInvite = {
      id: 'invite-phone',
      tenantId: 'tenant-1',
      email: null,
      phoneLookupKey: 'lookup:13900139000',
      phoneMasked: '139****9000',
      role: 'member',
      status: 'pending',
      displayName: '待加入 +86 139 0013 9000',
      createdAt: now,
    };
    const { service } = buildWorkspaceService({
      listMembers: jest.fn().mockResolvedValue([activeMember]),
      listPendingInvites: jest.fn().mockResolvedValue([pendingInvite]),
    });

    const result = await service.listMembers('owner-1', 'tenant-1');

    expect(result).toEqual([
      expect.objectContaining({
        id: 'member-legacy-phone',
        phone: '138****8000',
        nickname: '成员 138****8000',
      }),
      expect.objectContaining({
        id: 'invite-phone',
        phone: '139****9000',
        nickname: '待加入 139****9000',
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('13800138000');
    expect(JSON.stringify(result)).not.toContain('13900139000');
    expect(JSON.stringify(result)).not.toContain('+86');
  });

  it('keeps the email invitation request backward compatible and normalized', async () => {
    const { service, repo } = buildWorkspaceService();

    await service.inviteMember(
      'owner-1',
      { email: ' New.Member@Example.COM ', role: 'member' },
      'tenant-1',
    );

    expect(repo.findUserByEmail).toHaveBeenCalledWith('new.member@example.com');
    expect(repo.createPendingInvite).toHaveBeenCalledWith(expect.objectContaining({
      email: 'new.member@example.com',
    }));
  });

  it('preserves immediate membership for an existing email account', async () => {
    const target = makeUser('email-user');
    const activeMember = {
      id: 'member-email-user',
      tenantId: 'tenant-1',
      userId: target.id,
      role: 'member',
      status: 'active',
      displayName: 'Workspace name',
      joinedAt: now,
      user: target,
    };
    const { service, repo } = buildWorkspaceService({
      findUserByEmail: jest.fn().mockResolvedValue(target),
      findMemberByTenantAndUser: jest.fn().mockResolvedValue(null),
      activateInvitedMember: jest.fn().mockResolvedValue(activeMember),
    });

    await expect(service.inviteMember(
      'owner-1',
      { email: target.email, role: 'member', displayName: 'Workspace name' },
      'tenant-1',
    )).resolves.toEqual(expect.objectContaining({
      accepted: true,
      requiresRegistration: false,
      member: expect.objectContaining({
        id: 'member-email-user',
        nickname: 'Workspace name',
      }),
    }));
    expect(repo.activateInvitedMember).toHaveBeenCalledWith(expect.objectContaining({
      userId: target.id,
      pendingInviteId: 'invite-1',
    }));
  });

  it.each([
    [{ role: 'member' }],
    [{ email: 'member@example.com', phone: '13800138000', role: 'member' }],
    [{ phone: '12000138000', role: 'member' }],
  ])('rejects ambiguous or invalid invitation contacts: %p', async (body) => {
    const { service, repo } = buildWorkspaceService();

    await expect(service.inviteMember('owner-1', body, 'tenant-1')).rejects.toThrow();

    expect(repo.createPendingInvite).not.toHaveBeenCalled();
  });

  it('refreshes an existing pending phone invitation instead of duplicating it', async () => {
    const existingInvite = {
      id: 'invite-existing',
      tenantId: 'tenant-1',
      email: null,
      phoneLookupKey: 'lookup:13800138000',
      phoneMasked: '138****8000',
      role: 'member',
      status: 'pending',
      displayName: null,
      createdAt: now,
      expiresAt: new Date('2026-05-01T00:00:00.000Z'),
    };
    const updatePendingInvite = jest.fn(async (_id, data) => ({
      ...existingInvite,
      ...data,
      expiresAt: null,
    }));
    const { service, repo } = buildWorkspaceService({
      findPendingInviteByTenantAndPhone: jest.fn().mockResolvedValue(existingInvite),
      updatePendingInvite,
    });

    await service.inviteMember(
      'owner-1',
      { phone: '13800138000', role: 'member', displayName: '新名称' },
      'tenant-1',
    );

    expect(updatePendingInvite).toHaveBeenCalledWith('invite-existing', {
      role: 'member',
      invitedByUserId: 'owner-1',
      displayName: '新名称',
    });
    expect(repo.createPendingInvite).not.toHaveBeenCalled();
  });

  it('recovers from a concurrent pending phone invitation insert', async () => {
    const concurrentInvite = {
      id: 'invite-concurrent',
      tenantId: 'tenant-1',
      email: null,
      phoneLookupKey: 'lookup:13800138000',
      phoneMasked: '138****8000',
      role: 'member',
      status: 'pending',
      displayName: null,
      createdAt: now,
    };
    const uniqueError = Object.assign(new Error('unique'), { code: 'P2002' });
    const findPendingInviteByTenantAndPhone = jest.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(concurrentInvite);
    const updatePendingInvite = jest.fn(async (_id, data) => ({
      ...concurrentInvite,
      ...data,
    }));
    const { service } = buildWorkspaceService({
      findPendingInviteByTenantAndPhone,
      createPendingInvite: jest.fn().mockRejectedValue(uniqueError),
      updatePendingInvite,
    });

    await expect(service.inviteMember(
      'owner-1',
      { phone: '13800138000', role: 'member' },
      'tenant-1',
    )).resolves.toEqual(expect.objectContaining({ requiresRegistration: true }));

    expect(findPendingInviteByTenantAndPhone).toHaveBeenCalledTimes(2);
    expect(updatePendingInvite).toHaveBeenCalledWith(
      'invite-concurrent',
      expect.objectContaining({ role: 'member' }),
    );
  });

  it('returns the committed member when a verified login claims the invite concurrently', async () => {
    const target = { ...makeUser('phone-user'), email: null, phone: '13800138000' };
    const pendingInvite = {
      id: 'invite-raced',
      tenantId: 'tenant-1',
      email: null,
      phoneLookupKey: 'lookup:13800138000',
      phoneMasked: '138****8000',
      role: 'member',
      status: 'pending',
      displayName: null,
      createdAt: now,
    };
    const activeMember = {
      id: 'member-phone-user',
      tenantId: 'tenant-1',
      userId: target.id,
      role: 'member',
      status: 'active',
      displayName: null,
      joinedAt: now,
      user: target,
    };
    const { service, repo } = buildWorkspaceService({
      findUserByPhone: jest.fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(target),
      findPendingInviteByTenantAndPhone: jest.fn().mockResolvedValue(pendingInvite),
      updatePendingInvite: jest.fn().mockResolvedValue(null),
      findMemberByTenantAndUser: jest.fn().mockResolvedValue(activeMember),
    });

    await expect(service.inviteMember(
      'owner-1',
      { phone: '13800138000', role: 'member' },
      'tenant-1',
    )).resolves.toEqual(expect.objectContaining({
      accepted: true,
      requiresRegistration: false,
      member: expect.objectContaining({ id: 'member-phone-user' }),
    }));

    expect(repo.createPendingInvite).not.toHaveBeenCalled();
  });

  it('immediately adds an existing phone user through the atomic invitation path', async () => {
    const target = {
      ...makeUser('phone-user'),
      email: null,
      phone: '13800138000',
      nickname: '13800138000',
    };
    const activeMember = {
      id: 'member-phone-user',
      tenantId: 'tenant-1',
      userId: target.id,
      role: 'member',
      status: 'active',
      displayName: null,
      joinedAt: now,
      user: target,
    };
    const { service, repo, billingClient } = buildWorkspaceService({
      findUserByPhone: jest.fn().mockResolvedValue(target),
      findMemberByTenantAndUser: jest.fn().mockResolvedValue(null),
      activateInvitedMember: jest.fn().mockResolvedValue(activeMember),
    });

    const result = await service.inviteMember(
      'owner-1',
      { phone: '13800138000', role: 'member' },
      'tenant-1',
    );

    expect(repo.createPendingInvite).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 'tenant-1',
      phone: '13800138000',
      role: 'member',
      invitedByUserId: 'owner-1',
    }));
    expect(result.accepted).toBe(true);
    expect(result.requiresRegistration).toBe(false);
    expect(result.member.phone).toBe('138****8000');
    expect(result.member.email).toBe('');
    expect(result.member.nickname).toBe('138****8000');
    expect(JSON.stringify(result.member)).not.toContain('13800138000');
    expect(repo.activateInvitedMember).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 'tenant-1',
      userId: 'phone-user',
      pendingInviteId: 'invite-1',
    }));
    expect(billingClient.mirrorWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        membership: expect.objectContaining({ userId: 'phone-user' }),
      }),
    );
  });

  it('persists a Billing outbox event when a verified user claims an invitation', async () => {
    const tenant = makeTenant();
    const target = { ...makeUser('phone-user'), phone: '13800138000' };
    const invite = {
      id: 'phone-invite-1',
      tenantId: tenant.id,
      email: null,
      phoneLookupKey: 'lookup:13800138000',
      phoneMasked: '138****8000',
      role: 'member',
      status: 'pending',
      displayName: null,
      createdAt: now,
      tenant,
    };
    const activatedMember = {
      id: 'member-phone-user',
      tenantId: 'tenant-1',
      userId: target.id,
      role: 'member',
      status: 'active',
      joinedAt: now,
      user: target,
    };
    const outboxJob = {
      tenantId: 'tenant-1',
      userId: target.id,
      eventType: 'workspace_member.mirrored',
      idempotencyKey: 'workspace_member.mirrored:test',
      payload: {},
      maxAttempts: 24,
    };
    const workspaceMirrorOutbox = {
      buildCreateData: jest.fn().mockReturnValue(outboxJob),
      processDue: jest.fn().mockResolvedValue({ processed: 1, succeeded: 1, failed: 0 }),
    };
    const activateInvitedMember = jest.fn().mockResolvedValue(activatedMember);
    const { service, billingClient } = buildWorkspaceService(
      {
        findPendingInvitesByVerifiedContacts: jest.fn().mockResolvedValue([invite]),
        activateInvitedMember,
      },
      workspaceMirrorOutbox,
    );

    await service.acceptPendingInvitesForUser(target, { phone: '13800138000' });

    expect(workspaceMirrorOutbox.buildCreateData).toHaveBeenCalledWith(
      expect.objectContaining({
        membership: expect.objectContaining({ userId: target.id, status: 'active' }),
      }),
    );
    expect(activateInvitedMember).toHaveBeenCalledWith(expect.objectContaining({
      workspaceMirrorOutbox: outboxJob,
    }));
    expect(workspaceMirrorOutbox.processDue).toHaveBeenCalledWith(5);
    expect(billingClient.mirrorWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({
        membership: expect.objectContaining({ userId: target.id }),
      }),
    );
  });

  it('reactivates an inactive existing member through the atomic invitation path', async () => {
    const target = { ...makeUser('inactive-user'), phone: '13900139000' };
    const inactiveMember = {
      id: 'member-inactive-user',
      tenantId: 'tenant-1',
      userId: target.id,
      role: 'member',
      status: 'inactive',
      joinedAt: now,
      user: target,
    };
    const { service, repo } = buildWorkspaceService({
      findUserByPhone: jest.fn().mockResolvedValue(target),
      findMemberByTenantAndUser: jest.fn().mockResolvedValue(inactiveMember),
      activateInvitedMember: jest.fn().mockResolvedValue({
        ...inactiveMember,
        status: 'active',
      }),
    });

    await expect(service.inviteMember(
      'owner-1',
      { phone: '13900139000', role: 'member' },
      'tenant-1',
    )).resolves.toEqual(expect.objectContaining({ accepted: true }));

    expect(repo.createPendingInvite).toHaveBeenCalled();
    expect(repo.activateInvitedMember).toHaveBeenCalled();
  });

  it('rejects self-invitation without exposing whether another account is disabled', async () => {
    const owner = { ...makeUser('owner-1'), phone: '13800138000' };
    const self = buildWorkspaceService({
      findUserById: jest.fn().mockResolvedValue(owner),
    });
    await expect(self.service.inviteMember(
      'owner-1',
      { phone: '13800138000', role: 'member' },
      'tenant-1',
    )).rejects.toThrow('不能邀请自己');

    const disabledUser = {
      ...makeUser('disabled-user'),
      phone: '13900139000',
      isActive: false,
    };
    const disabled = buildWorkspaceService({
      findUserByPhone: jest.fn().mockResolvedValue(disabledUser),
    });
    await expect(disabled.service.inviteMember(
      'owner-1',
      { phone: '13900139000', role: 'member' },
      'tenant-1',
    )).resolves.toEqual(expect.objectContaining({
      accepted: false,
      requiresRegistration: false,
    }));
    expect(disabled.repo.createPendingInvite).toHaveBeenCalled();
    expect(disabled.repo.activateInvitedMember).not.toHaveBeenCalled();
  });

  it('claims phone invitations only with an explicitly verified phone', async () => {
    const tenant = makeTenant();
    const phoneUser = {
      ...makeUser('phone-user'),
      email: null,
      phone: '13800138000',
    };
    const invite = {
      id: 'phone-invite-1',
      tenantId: tenant.id,
      email: null,
      phoneLookupKey: 'lookup:13800138000',
      phoneMasked: '138****8000',
      role: 'member',
      status: 'pending',
      displayName: '受邀成员',
      createdAt: now,
      tenant,
    };
    const activateInvitedMember = jest.fn().mockResolvedValue({
      id: 'member-phone-user',
      userId: phoneUser.id,
      role: 'member',
      status: 'active',
    });
    const { service, repo, billingClient } = buildWorkspaceService({
      findPendingInvitesByVerifiedContacts: jest.fn().mockResolvedValue([invite]),
      activateInvitedMember,
    });

    await service.acceptPendingInvitesForUser(phoneUser, {
      phone: '13800138000',
    });

    expect(repo.findPendingInvitesByVerifiedContacts).toHaveBeenCalledWith({
      email: null,
      phone: '13800138000',
    });
    expect(activateInvitedMember).toHaveBeenCalledWith(expect.objectContaining({
      pendingInviteId: 'phone-invite-1',
      userId: 'phone-user',
      expectedOwnerUserId: 'owner-1',
      setCurrentTenant: true,
    }));
    expect(billingClient.mirrorWorkspace).toHaveBeenCalled();
  });

  it('claims an 11-digit invitation for a legacy +86 user after verified sign-in', async () => {
    const legacyUser = {
      ...makeUser('legacy-phone-user'),
      email: null,
      phone: '+8613800138000',
    };
    const { service, repo } = buildWorkspaceService();

    await service.acceptPendingInvitesForUser(legacyUser, {
      phone: '13800138000',
    });

    expect(repo.findPendingInvitesByVerifiedContacts).toHaveBeenCalledWith({
      email: null,
      phone: '13800138000',
    });
  });

  it('does not claim an invitation from an unverified User snapshot', async () => {
    const { service, repo } = buildWorkspaceService();

    await service.acceptPendingInvitesForUser(
      { ...makeUser('unverified-user'), phone: '13800138000' },
      {},
    );

    expect(repo.findPendingInvitesByVerifiedContacts).not.toHaveBeenCalled();
    expect(repo.activateInvitedMember).not.toHaveBeenCalled();
  });

  it('does not claim an invitation when an IdP contact differs from the persisted user contact', async () => {
    const { service, repo } = buildWorkspaceService();

    await service.acceptPendingInvitesForUser(
      {
        ...makeUser('identity-user'),
        email: 'persisted@example.com',
        phone: '13800138000',
      },
      {
        email: 'changed@example.com',
        phone: '13900139000',
      },
    );

    expect(repo.findPendingInvitesByVerifiedContacts).not.toHaveBeenCalled();
    expect(repo.activateInvitedMember).not.toHaveBeenCalled();
  });

  it('only accepts member invitations', async () => {
    const { service, repo } = buildWorkspaceService();

    await expect(service.inviteMember(
      'owner-1',
      { email: 'new@example.com', role: 'admin' },
      'tenant-1',
    )).rejects.toThrow();

    expect(repo.createPendingInvite).not.toHaveBeenCalled();
  });

  it('revokes a pending owner self-invite without downgrading the owner', async () => {
    const tenant = makeTenant();
    const invite = {
      id: 'self-invite-1',
      tenantId: tenant.id,
      email: 'owner-1@example.com',
      role: 'member',
      status: 'pending',
      displayName: null,
      createdAt: now,
      tenant,
    };
    const { service, repo, billingClient } = buildWorkspaceService({
      findPendingInvitesByVerifiedContacts: jest.fn().mockResolvedValue([invite]),
      findMemberByTenantAndUser: jest.fn(),
      revokeInvite: jest.fn().mockResolvedValue({ ...invite, status: 'revoked' }),
    });

    await expect(service.acceptPendingInvitesForUser(
      makeUser('owner-1'),
      { email: 'owner-1@example.com' },
    ))
      .resolves.toBeUndefined();

    expect(repo.revokeInvite).toHaveBeenCalledWith('self-invite-1');
    expect(repo.findMemberByTenantAndUser).not.toHaveBeenCalled();
    expect(repo.activateInvitedMember).not.toHaveBeenCalled();
    expect(repo.setCurrentTenant).not.toHaveBeenCalled();
    expect(billingClient.mirrorWorkspace).not.toHaveBeenCalled();
  });

  it('does not grant legacy admin roles owner permissions', async () => {
    const { service, repo } = buildWorkspaceService({
      findMembership: jest.fn().mockResolvedValue({
        role: 'admin',
        status: 'active',
        tenant: makeTenant(),
      }),
    });

    await expect(service.inviteMember(
      'owner-1',
      { email: 'new@example.com', role: 'member' },
      'tenant-1',
    )).rejects.toThrow('工作区角色数据异常');

    expect(repo.createPendingInvite).not.toHaveBeenCalled();
  });

  it('does not grant owner capabilities to a non-canonical owner membership', async () => {
    const { service, repo } = buildWorkspaceService({
      findMembership: jest.fn().mockResolvedValue({
        role: 'owner',
        status: 'active',
        tenant: {
          ...makeTenant(),
          ownerUserId: 'canonical-owner',
        },
      }),
    });

    await expect(service.inviteMember(
      'owner-1',
      { email: 'new@example.com', role: 'member' },
      'tenant-1',
    )).rejects.toThrow('工作区管理员归属数据异常');

    expect(repo.createPendingInvite).not.toHaveBeenCalled();
  });

  it('does not allow the canonical owner to be downgraded or disabled', async () => {
    const owner = makeUser('owner-1');
    const { service, repo } = buildWorkspaceService({
      findMemberById: jest.fn().mockResolvedValue({
        id: 'owner-member-row',
        userId: 'owner-1',
        role: 'owner',
        status: 'active',
        user: owner,
      }),
    });

    await expect(service.updateMember(
      'owner-1',
      'owner-member-row',
      { role: 'member' },
      'tenant-1',
    )).rejects.toThrow('工作区管理员不能被降级或停用');

    expect(repo.updateMemberAsCurrentOwner).not.toHaveBeenCalled();
  });

  it('does not allow the canonical owner to be removed', async () => {
    const owner = makeUser('owner-1');
    const { service, repo } = buildWorkspaceService({
      findMemberById: jest.fn().mockResolvedValue({
        id: 'owner-member-row',
        userId: 'owner-1',
        role: 'owner',
        status: 'active',
        user: owner,
      }),
    });

    await expect(service.removeMember(
      'owner-1',
      'owner-member-row',
      'tenant-1',
    )).rejects.toThrow('工作区管理员不能被移除');

    expect(repo.removeMemberAndSoftDeleteApiKeys).not.toHaveBeenCalled();
  });

  it('revokes a pending invitation through the current-owner guard', async () => {
    const pendingInvite = { id: 'invite-1', tenantId: 'tenant-1', status: 'pending' };
    const { service, repo } = buildWorkspaceService({
      findMemberById: jest.fn().mockResolvedValue(null),
      findPendingInviteByIdAndTenant: jest.fn().mockResolvedValue(pendingInvite),
      revokePendingInviteAsCurrentOwner: jest.fn().mockResolvedValue(true),
    });

    await expect(service.removeMember(
      'owner-1',
      'invite-1',
      'tenant-1',
    )).resolves.toBeUndefined();

    expect(repo.revokePendingInviteAsCurrentOwner).toHaveBeenCalledWith(
      'invite-1',
      'tenant-1',
      'owner-1',
    );
    expect(repo.revokeInvite).not.toHaveBeenCalled();
  });

  it('soft deletes and queues revoke for removed member API keys', async () => {
    const targetUser = makeUser('member-1');
    const { service, repo, billingClient, redis } = buildWorkspaceService({
      findMemberById: jest.fn().mockResolvedValue({
        id: 'member-row-1',
        userId: 'member-1',
        role: 'member',
        status: 'active',
        user: targetUser,
      }),
      removeMemberAndSoftDeleteApiKeys: jest.fn().mockResolvedValue([
        { id: 'key-1', keyHash: 'hash-1' },
      ]),
    });

    await service.removeMember('owner-1', 'member-row-1', 'tenant-1');

    expect(repo.removeMemberAndSoftDeleteApiKeys).toHaveBeenCalledWith(
      'member-row-1',
      'tenant-1',
      'member-1',
      'owner-1',
    );
    expect(redis.del).toHaveBeenCalledWith('apikey:hash-1');
    expect(billingClient.revokeApiKey).not.toHaveBeenCalled();
  });

  it('queues a workspace mirror outbox event when removing a member', async () => {
    const targetUser = makeUser('member-1');
    const outboxJob = {
      tenantId: 'tenant-1',
      userId: 'member-1',
      eventType: 'workspace_member.removed',
      idempotencyKey: 'workspace_member.removed:tenant-1:member-1:test',
      payload: {},
      maxAttempts: 24,
    };
    const workspaceMirrorOutbox = {
      buildCreateData: jest.fn().mockReturnValue(outboxJob),
      processDue: jest.fn().mockResolvedValue({ processed: 1, succeeded: 1, failed: 0 }),
    };
    const { service, repo, billingClient } = buildWorkspaceService(
      {
        findMemberById: jest.fn().mockResolvedValue({
          id: 'member-row-1',
          userId: 'member-1',
          role: 'member',
          status: 'active',
          user: targetUser,
        }),
        removeMemberAndSoftDeleteApiKeys: jest.fn().mockResolvedValue([]),
      },
      workspaceMirrorOutbox,
    );

    await service.removeMember('owner-1', 'member-row-1', 'tenant-1');

    expect(workspaceMirrorOutbox.buildCreateData).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant: expect.objectContaining({ id: 'tenant-1' }),
        membership: {
          userId: 'member-1',
          role: 'member',
          status: 'inactive',
        },
      }),
      'workspace_member.removed',
    );
    expect(repo.removeMemberAndSoftDeleteApiKeys).toHaveBeenCalledWith(
      'member-row-1',
      'tenant-1',
      'member-1',
      'owner-1',
      outboxJob,
    );
    expect(billingClient.mirrorWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({
        membership: expect.objectContaining({
          userId: 'member-1',
          status: 'inactive',
        }),
      }),
    );
  });

  it('queues a workspace mirror outbox event when disabling a member', async () => {
    const targetUser = makeUser('member-1');
    const updatedMember = {
      id: 'member-row-1',
      userId: 'member-1',
      role: 'member',
      status: 'inactive',
      joinedAt: now,
      user: targetUser,
    };
    const outboxJob = {
      tenantId: 'tenant-1',
      userId: 'member-1',
      eventType: 'workspace_member.updated',
      idempotencyKey: 'workspace_member.updated:tenant-1:member-1:test',
      payload: {},
      maxAttempts: 24,
    };
    const workspaceMirrorOutbox = {
      buildCreateData: jest.fn().mockReturnValue(outboxJob),
      processDue: jest.fn().mockResolvedValue({ processed: 1, succeeded: 1, failed: 0 }),
    };
    const { service, repo, billingClient, redis } = buildWorkspaceService(
      {
        findMemberById: jest.fn().mockResolvedValue({
          id: 'member-row-1',
          userId: 'member-1',
          role: 'member',
          status: 'active',
          user: targetUser,
        }),
        updateMemberAsCurrentOwner: jest.fn().mockResolvedValue({
          member: updatedMember,
          suspendedKeys: [{ id: 'key-1', keyHash: 'hash-1' }],
        }),
      },
      workspaceMirrorOutbox,
    );

    await expect(
      service.updateMember('owner-1', 'member-row-1', { status: 'inactive' }, 'tenant-1'),
    ).resolves.toEqual(expect.objectContaining({ role: 'member' }));

    expect(workspaceMirrorOutbox.buildCreateData).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant: expect.objectContaining({ id: 'tenant-1' }),
        membership: {
          userId: 'member-1',
          role: 'member',
          status: 'inactive',
        },
      }),
      'workspace_member.updated',
    );
    expect(repo.updateMemberAsCurrentOwner).toHaveBeenCalledWith(
      'member-row-1',
      'tenant-1',
      'owner-1',
      { status: 'inactive' },
      outboxJob,
    );
    expect(billingClient.mirrorWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({
        membership: expect.objectContaining({
          userId: 'member-1',
          role: 'member',
        }),
      }),
    );
    expect(redis.del).toHaveBeenCalledWith('apikey:hash-1');
  });

  it('transfers an enterprise owner and enqueues the dedicated billing event', async () => {
    const enterpriseTenant = {
      ...makeTenant(),
      type: 'enterprise',
      enterpriseRootTenantId: 'tenant-1',
    };
    const promotedMember = {
      id: 'member-row-2',
      tenantId: 'tenant-1',
      userId: 'member-2',
      role: 'owner',
      status: 'active',
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
      user: {
        ...makeUser('member-2'),
        phone: '13900139000',
      },
    };
    const outboxJob = {
      tenantId: 'tenant-1',
      userId: 'member-2',
      eventType: 'workspace.owner.transferred',
      idempotencyKey: 'workspace.owner.transferred:tenant-1:owner-1:member-2:test',
      payload: {},
      maxAttempts: 24,
    };
    const workspaceMirrorOutbox = {
      buildCreateData: jest.fn(),
      buildEnterpriseOwnerTransferCreateData: jest.fn().mockReturnValue(outboxJob),
      processDue: jest.fn().mockResolvedValue({ processed: 1, succeeded: 1, failed: 0 }),
    };
    const transferEnterpriseOwner = jest.fn().mockImplementation(async (input) => {
      input.buildOutbox({
        billingAccountId: 'billing-enterprise-1',
        tenantId: 'tenant-1',
        previousOwnerUserId: 'owner-1',
        newOwner: {
          id: 'member-2',
          email: 'member-2@example.com',
          phone: '13900139000',
          nickname: 'member-2',
          isActive: true,
          sourceUpdatedAt: now.toISOString(),
        },
      });
      return { ok: true, member: promotedMember };
    });
    const { service } = buildWorkspaceService(
      { transferEnterpriseOwner },
      workspaceMirrorOutbox,
    );
    jest.spyOn(service, 'resolveCurrentTenant').mockResolvedValue(enterpriseTenant as any);
    jest.spyOn(service, 'assertTenantAccess').mockResolvedValue({} as any);

    await expect(
      service.transferEnterpriseOwner('owner-1', 'member-row-2', 'tenant-1'),
    ).resolves.toEqual(expect.objectContaining({
      id: 'member-row-2',
      userId: 'member-2',
      role: 'owner',
    }));

    expect(transferEnterpriseOwner).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 'tenant-1',
      previousOwnerUserId: 'owner-1',
      targetMemberId: 'member-row-2',
      buildOutbox: expect.any(Function),
    }));
    expect(workspaceMirrorOutbox.buildEnterpriseOwnerTransferCreateData).toHaveBeenCalledWith(
      'billing-enterprise-1',
      expect.objectContaining({
        tenantId: 'tenant-1',
        previousOwnerUserId: 'owner-1',
        newOwner: expect.objectContaining({ id: 'member-2' }),
      }),
    );
    expect(workspaceMirrorOutbox.processDue).toHaveBeenCalledWith(5);
  });

  it('rejects transfer when the target already has an enterprise subject', async () => {
    const enterpriseTenant = {
      ...makeTenant(),
      type: 'enterprise',
      enterpriseRootTenantId: 'tenant-1',
    };
    const workspaceMirrorOutbox = {
      buildCreateData: jest.fn(),
      buildEnterpriseOwnerTransferCreateData: jest.fn(),
      processDue: jest.fn(),
    };
    const { service } = buildWorkspaceService(
      {
        transferEnterpriseOwner: jest.fn().mockResolvedValue({
          ok: false,
          reason: 'TARGET_HAS_ENTERPRISE_SUBJECT',
        }),
      },
      workspaceMirrorOutbox,
    );
    jest.spyOn(service, 'resolveCurrentTenant').mockResolvedValue(enterpriseTenant as any);
    jest.spyOn(service, 'assertTenantAccess').mockResolvedValue({} as any);

    await expect(
      service.transferEnterpriseOwner('owner-1', 'member-row-2', 'tenant-1'),
    ).rejects.toThrow('目标成员已有企业认证主体');

    expect(workspaceMirrorOutbox.processDue).not.toHaveBeenCalled();
  });
});
