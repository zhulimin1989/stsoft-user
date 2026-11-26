import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  RECHARGE_AGREEMENT_VERSION,
  REALNAME_CONSENT_VERSION,
  SUBSCRIPTION_AGREEMENT_VERSION,
} from '@ruidong/shared';
import {
  VerificationService,
  REALNAME_REQUIRED,
  RECHARGE_AGREEMENT_REQUIRED,
  SUBSCRIPTION_AGREEMENT_REQUIRED,
  REALNAME_CONSENT_REQUIRED,
} from './verification.service';

/**
 * assertCanPurchase 的 provider 门控：
 * 仅国内版（provider=logto）要求实名，国际版（auth0）一律放行——
 * 与前端 getAuthConfig().showLogto 口径一致。充值/买套餐/订阅都走
 * /payment/create → assertCanPurchase，故只在这一处区分。
 */
function buildService(
  provider: 'auth0' | 'logto',
  configMap: Record<string, string | undefined> = {},
) {
  const prisma = {
    userVerification: {
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    userAgreementConsent: { upsert: jest.fn().mockResolvedValue({}) },
    userVerificationEvent: { create: jest.fn().mockResolvedValue({}) },
    enterpriseAccountProvisioning: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    tenantMember: {
      findFirst: jest.fn().mockResolvedValue({
        role: 'owner',
        tenant: {
          id: 'tenant-personal',
          type: 'personal',
          ownerUserId: 'user-1',
        },
      }),
    },
    tenant: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    // 企业账号开通态读 UserIdentityState.currentType（默认非企业）。
    userIdentityState: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
    enterpriseOnboardingApplication: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      // 审核动作改为条件 updateMany（已释放的单不得被改动）。
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    enterpriseVerificationFile: {
      // 执照回退（方案 A）按 fileId 读文件并校验 verificationId/kind/status。
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    // 批一的作废编排走原生 SQL（步骤① / 租约抢占），这里要能观察到发出的语句。
    $executeRaw: jest.fn().mockResolvedValue(0),
    // submit 的写事务里对 users 行取 FOR UPDATE（与企业管理员转让互斥，见 TOCTOU 闸）。
    // ⚠️ 这个 $queryRaw 属于**事务句柄**，不是根 client —— 见下面 txPrisma 的注释。
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  // ⚠️ tx 必须是**另一个对象**（评审 P1）：先前 `txPrisma = prisma` 让两者同一，
  // 于是把四处 `tx.$queryRaw(... FOR UPDATE ...)` 全改成 `this.prisma.$queryRaw`（等价于
  // 在另一条连接上取锁并立刻释放、互斥彻底失效）后，54 条用例照旧全绿 —— 本次修复的核心
  // 「锁 + 锁内复查」在测试里一条都没被验证。
  //
  // 折中：模型级 mock 继续共用（否则既有断言全废、噪音极大），只把 $queryRaw 分成两个，
  // 根 client 上那个直接抛 —— 行锁必须发生在事务里，这一点由它钉死。
  const txPrisma = {
    ...prisma,
    $queryRaw: prisma.$queryRaw,
  };
  const prismaWithTransaction = {
    ...prisma,
    $queryRaw: jest.fn(() => {
      throw new Error('行锁必须在事务内取：不要用根 client 的 $queryRaw');
    }),
    // ⚠️ 审核单的写方法同样必须在事务内（评审 P1）：拆 $queryRaw 只钉住了「锁」，
    // 模型级写方法从根 client 调用（脱离事务、与事件写非原子、不受行锁保护）此前无人发现 ——
    // 实测把 approve/reject 的 CAS 改成根 client 后 58/58 全绿。
    enterpriseOnboardingApplication: {
      ...prisma.enterpriseOnboardingApplication,
      updateMany: jest.fn(() => {
        throw new Error('审核单 CAS 必须在事务内：不要用根 client 的 updateMany');
      }),
      update: jest.fn(() => {
        throw new Error('审核单写入必须在事务内：不要用根 client 的 update');
      }),
    },
    $transaction: jest.fn(async (arg: ((tx: any) => unknown) | unknown[]) =>
      Array.isArray(arg) ? Promise.all(arg) : arg(txPrisma),
    ),
  };
  const config = { get: jest.fn((k: string) => configMap[k]) };
  const aliyun = {
    verifyPersonal: jest.fn().mockResolvedValue(true),
    verifyPersonalHmt: jest.fn().mockResolvedValue(true),
    verifyEnterprise: jest.fn().mockResolvedValue(true),
  };
  const runtimeConfig = {
    getAuthProvider: jest.fn().mockResolvedValue(provider),
    getRegion: jest.fn().mockResolvedValue(provider === 'logto' ? 'domestic' : 'overseas'),
    isDomestic: jest.fn().mockResolvedValue(provider === 'logto'),
  };
  // 企业相关依赖 mock（个人分支测试不触达它们）。
  const enterpriseVerify = {
    verifyEnterprise: jest.fn().mockResolvedValue({ outcome: 'consistent', bizCode: '1' }),
  };
  const licenseFiles = {
    assertOwnedActiveFile: jest.fn().mockResolvedValue({
      id: 'license-file-1',
      objectKey: 'enterprise/license-file-1.png',
      sha256: 'hash-1',
      uploadedAt: new Date('2026-07-06T00:00:00.000Z'),
    }),
    linkFileToVerification: jest.fn().mockResolvedValue(undefined),
    signedUrlForKey: jest.fn().mockResolvedValue('local://x'),
  };
  const enterpriseProvisioning = {
    startProvisioning: jest.fn().mockResolvedValue('PENDING'),
    // ⚠️ 缺这个 mock 会让 approve 成功路径一走到就 TypeError（评审 P1）：
    // 于是「CAS 命中 0 行 ⇒ 不产生副作用」「副作用在 CAS 之后」两项修复此前一条测试都没有。
    resetProvisioningForReentry: jest.fn().mockResolvedValue(undefined),
  };
  // 议题二批一：作废退回要调 billing 复合回收。
  const billingEnterprise = {
    voidEnterpriseProvisioning: jest.fn().mockResolvedValue({ accountCount: 0, accounts: [] }),
    reconcileEnterpriseProvisioning: jest.fn().mockResolvedValue({
      tombstoned: false, tombstonedAt: null, accountCount: 0, accounts: [],
      aggregate: {
        allBindingsCleared: true, totalActiveMembers: 0, anyAccountActive: false,
        anyAccountSuspended: false, anyAccountQuarantined: false, minBalanceUsd: null,
      },
    }),
  };
  const service = new VerificationService(
    prismaWithTransaction as any,
    config as any,
    aliyun as any,
    runtimeConfig as any,
    enterpriseVerify as any,
    licenseFiles as any,
    enterpriseProvisioning as any,
    billingEnterprise as any,
  );
  // ⚠️ 断言/配置用的句柄故意**不是**传给 service 的那个：后者的根 client 写方法会一调即抛，
  // 而用例需要在**原始** mock 上排 mockResolvedValueOnce（事务句柄转发到它）。
  const assertPrisma = {
    ...prisma,
    $queryRaw: prismaWithTransaction.$queryRaw,
    $executeRaw: prisma.$executeRaw,
    $transaction: prismaWithTransaction.$transaction,
  };
  return {
    service,
    prisma: assertPrisma,
    // 事务句柄上的 $queryRaw：行锁断言看这个。
    txQueryRaw: prisma.$queryRaw,
    runtimeConfig,
    aliyun,
    config,
    enterpriseVerify,
    licenseFiles,
    enterpriseProvisioning,
    billingEnterprise,
  };
}

describe('VerificationService.getEnterpriseWorkspaceVerificationStatus', () => {
  afterEach(() => jest.clearAllMocks());

  it('returns the current tenant ACTIVE provisioning state to an enterprise member', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      tenant: { ownerUserId: 'owner-1', billingAccountId: 'ba-1' },
    });
    prisma.enterpriseAccountProvisioning.findFirst.mockResolvedValue({
      id: 'provisioning-1',
      tenantId: 'tenant-root',
      verificationId: 'ver-1',
    });
    prisma.userVerification.findUnique.mockResolvedValue({
      enterpriseName: '上海石棠科技有限公司',
    });

    await expect(
      service.getEnterpriseWorkspaceVerificationStatus('member-1', 'tenant-enterprise'),
    ).resolves.toEqual({
      tenantId: 'tenant-enterprise',
      managedByOwner: true,
      verified: true,
      enterpriseName: '上海石棠科技有限公司',
    });
    expect(prisma.tenantMember.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'member-1',
        tenantId: 'tenant-enterprise',
        role: 'member',
        status: 'active',
        tenant: {
          type: 'enterprise',
          status: 'active',
          deletedAt: null,
        },
      },
      select: {
        tenant: {
          select: { ownerUserId: true, billingAccountId: true },
        },
      },
    });
    expect(prisma.enterpriseAccountProvisioning.findFirst).toHaveBeenCalledWith({
      where: {
        status: 'ACTIVE',
        OR: [{ billingAccountId: 'ba-1' }, { tenantId: 'tenant-enterprise' }],
      },
      select: { id: true, tenantId: true, verificationId: true },
      orderBy: { updatedAt: 'desc' },
    });
  });

  it('inherits ACTIVE provisioning for department workspace members via billingAccountId', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      tenant: { ownerUserId: 'owner-1', billingAccountId: 'ba-ent' },
    });
    prisma.enterpriseAccountProvisioning.findFirst.mockResolvedValue({
      id: 'provisioning-1',
      tenantId: 'tenant-root',
      verificationId: 'ver-1',
    });
    prisma.userVerification.findUnique.mockResolvedValue({
      enterpriseName: '上海石棠科技有限公司',
    });

    await expect(
      service.getEnterpriseWorkspaceVerificationStatus('member-1', 'tenant-dept'),
    ).resolves.toEqual({
      tenantId: 'tenant-dept',
      managedByOwner: true,
      verified: true,
      enterpriseName: '上海石棠科技有限公司',
    });
  });

  it('keeps an enterprise member owner-managed but unverified before ACTIVE provisioning', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      tenant: { ownerUserId: 'owner-1', billingAccountId: 'ba-1' },
    });
    prisma.enterpriseAccountProvisioning.findFirst.mockResolvedValue(null);

    await expect(
      service.getEnterpriseWorkspaceVerificationStatus('member-1', 'tenant-enterprise'),
    ).resolves.toEqual({
      tenantId: 'tenant-enterprise',
      managedByOwner: true,
      verified: false,
      enterpriseName: null,
    });
  });

  it('does not replace the enterprise owner verification flow', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      tenant: { ownerUserId: 'owner-1' },
    });

    await expect(
      service.getEnterpriseWorkspaceVerificationStatus('owner-1', 'tenant-enterprise'),
    ).resolves.toBeNull();
    expect(prisma.enterpriseAccountProvisioning.findFirst).not.toHaveBeenCalled();
  });

  it('does not inherit without an active enterprise membership or tenant context', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue(null);

    await expect(
      service.getEnterpriseWorkspaceVerificationStatus('member-1', 'tenant-personal'),
    ).resolves.toBeNull();
    await expect(
      service.getEnterpriseWorkspaceVerificationStatus('member-1', undefined),
    ).resolves.toBeNull();
    expect(prisma.enterpriseAccountProvisioning.findFirst).not.toHaveBeenCalled();
  });
});

describe('VerificationService.assertCanPurchase（按 provider 区分实名）', () => {
  afterEach(() => jest.clearAllMocks());

  it('国际版（auth0）直接放行，且不查实名表', async () => {
    const { service, prisma } = buildService('auth0');

    await expect(service.assertCanPurchase('user-1')).resolves.toBeUndefined();
    expect(prisma.userVerification.findMany).not.toHaveBeenCalled();
  });

  it('v1 兼容契约在国内版只认个人实名', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findMany.mockResolvedValue([
      { type: 'ENTERPRISE', status: 'VERIFIED' },
    ]);
    prisma.userIdentityState.findUnique.mockResolvedValue({ currentType: 'ENTERPRISE' });

    await expect(service.assertCanPurchaseLegacy('user-1')).rejects.toMatchObject({
      response: { code: REALNAME_REQUIRED },
    });
    expect(prisma.tenantMember.findFirst).not.toHaveBeenCalled();

    prisma.userVerification.findMany.mockResolvedValue([
      { type: 'PERSONAL', status: 'VERIFIED' },
    ]);
    await expect(service.assertCanPurchaseLegacy('user-1')).resolves.toBeUndefined();
  });

  it('国内版（logto）未实名时抛 REALNAME_REQUIRED', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findMany.mockResolvedValue([]);

    await expect(
      service.assertCanPurchase('user-1', { tenantId: 'tenant-personal' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.assertCanPurchase('user-1', { tenantId: 'tenant-personal' }),
    ).rejects.toMatchObject({
      response: { code: REALNAME_REQUIRED },
    });
  });

  it('国内版（logto）已通过实名时放行', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findMany.mockResolvedValue([
      { type: 'PERSONAL', status: 'VERIFIED' },
    ]);

    await expect(
      service.assertCanPurchase('user-1', { tenantId: 'tenant-personal' }),
    ).resolves.toBeUndefined();
  });

  it('国内版（logto）要求企业实名，仅个人实名时仍被拦', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findMany.mockResolvedValue([
      { type: 'PERSONAL', status: 'VERIFIED' },
    ]);

    await expect(
      service.assertCanPurchase('user-1', {
        requireEnterprise: true,
        tenantId: 'tenant-personal',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('国内版（logto）个人主体只认个人实名，不借企业开通态放行', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      role: 'owner',
      tenant: {
        id: 'tenant-personal',
        type: 'personal',
        ownerUserId: 'user-1',
      },
    });
    prisma.userIdentityState.findUnique.mockResolvedValue({
      currentType: 'ENTERPRISE',
    });
    prisma.userVerification.findMany.mockResolvedValue([
      { type: 'ENTERPRISE', status: 'VERIFIED' },
    ]);

    await expect(
      service.assertCanPurchase('user-1', { tenantId: 'tenant-personal' }),
    ).rejects.toMatchObject({
      response: { code: REALNAME_REQUIRED },
    });
  });

  it('国内版（logto）企业主体要求企业账号已开通', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      role: 'owner',
      tenant: {
        id: 'tenant-enterprise',
        type: 'enterprise',
        ownerUserId: 'user-1',
      },
    });
    prisma.enterpriseAccountProvisioning.findFirst.mockResolvedValue({ id: 'provisioning-1' });

    await expect(
      service.assertCanPurchase('user-1', { tenantId: 'tenant-enterprise' }),
    ).resolves.toBeUndefined();
    expect(prisma.userVerification.findMany).not.toHaveBeenCalled();
    expect(prisma.enterpriseAccountProvisioning.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        tenantId: 'tenant-enterprise',
        status: 'ACTIVE',
      },
      select: { id: true },
    });
  });

  it('国内版（logto）企业成员不能获得企业购买权限', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      role: 'member',
      tenant: {
        id: 'tenant-enterprise',
        type: 'enterprise',
        ownerUserId: 'owner-1',
      },
    });
    prisma.enterpriseAccountProvisioning.findFirst.mockResolvedValue({ id: 'provisioning-1' });

    await expect(
      service.assertCanPurchase('user-1', { tenantId: 'tenant-enterprise' }),
    ).rejects.toMatchObject({
      response: { code: 'ENTERPRISE_OWNER_REQUIRED' },
    });
    expect(prisma.enterpriseAccountProvisioning.findFirst).not.toHaveBeenCalled();
  });

  it('国内版（logto）旧 admin 角色不能获得企业购买权限', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      role: 'admin',
      tenant: {
        id: 'tenant-enterprise',
        type: 'enterprise',
        ownerUserId: 'user-1',
      },
    });

    await expect(
      service.assertCanPurchase('user-1', { tenantId: 'tenant-enterprise' }),
    ).rejects.toThrow('当前用户无权使用该工作区购买');
    expect(prisma.enterpriseAccountProvisioning.findFirst).not.toHaveBeenCalled();
  });
});

/**
 * API Key 创建的服务端实名硬拦：前端 /api-keys 有 RealnameGate，
 * 但直调 POST /apikeys 等接口必须由服务端兜底（缺陷：未实名用户可直接建 Key）。
 */
describe('VerificationService.assertCanCreateApiKey', () => {
  afterEach(() => jest.clearAllMocks());

  it('国际版（auth0）不要求实名，直接放行且不查库', async () => {
    const { service, prisma } = buildService('auth0');

    await expect(service.assertCanCreateApiKey('user-1', 'tenant-personal')).resolves.toBeUndefined();
    expect(prisma.tenantMember.findFirst).not.toHaveBeenCalled();
    expect(prisma.userVerification.findMany).not.toHaveBeenCalled();
  });

  it('国内版个人工作区未实名时抛 REALNAME_REQUIRED 且不建 Key', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findMany.mockResolvedValue([]);

    await expect(
      service.assertCanCreateApiKey('user-1', 'tenant-personal'),
    ).rejects.toMatchObject({ response: { code: REALNAME_REQUIRED } });
  });

  it('国内版个人工作区已个人实名时放行', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findMany.mockResolvedValue([
      { type: 'PERSONAL', status: 'VERIFIED' },
    ]);

    await expect(service.assertCanCreateApiKey('user-1', 'tenant-personal')).resolves.toBeUndefined();
  });

  it('个人工作区不能借企业实名放行', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findMany.mockResolvedValue([
      { type: 'ENTERPRISE', status: 'VERIFIED' },
    ]);

    await expect(
      service.assertCanCreateApiKey('user-1', 'tenant-personal'),
    ).rejects.toMatchObject({ response: { code: REALNAME_REQUIRED } });
  });

  it('企业工作区成员在企业账号 ACTIVE 后继承放行', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      role: 'member',
      tenant: { type: 'enterprise', ownerUserId: 'owner-1', billingAccountId: 'ba-1' },
    });
    prisma.enterpriseAccountProvisioning.findFirst.mockResolvedValue({
      id: 'provisioning-1',
      tenantId: 'tenant-enterprise',
      verificationId: null,
    });

    await expect(
      service.assertCanCreateApiKey('user-1', 'tenant-enterprise'),
    ).resolves.toBeUndefined();
  });

  it('企业工作区成员在企业账号未开通时被拦', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      role: 'member',
      tenant: { type: 'enterprise', ownerUserId: 'owner-1', billingAccountId: 'ba-1' },
    });
    prisma.enterpriseAccountProvisioning.findFirst.mockResolvedValue(null);

    await expect(
      service.assertCanCreateApiKey('user-1', 'tenant-enterprise'),
    ).rejects.toMatchObject({ response: { code: REALNAME_REQUIRED } });
  });

  it('企业工作区 owner 需企业实名 VERIFIED', async () => {
    const { service, prisma } = buildService('logto');
    prisma.tenantMember.findFirst.mockResolvedValue({
      role: 'owner',
      tenant: { type: 'enterprise', ownerUserId: 'user-1', billingAccountId: null },
    });
    prisma.userVerification.findMany.mockResolvedValue([]);

    await expect(
      service.assertCanCreateApiKey('user-1', 'tenant-enterprise'),
    ).rejects.toMatchObject({ response: { code: REALNAME_REQUIRED } });

    prisma.userVerification.findMany.mockResolvedValue([
      { type: 'ENTERPRISE', status: 'VERIFIED' },
    ]);
    await expect(
      service.assertCanCreateApiKey('user-1', 'tenant-enterprise'),
    ).resolves.toBeUndefined();
  });

  it('缺少 tenantId 时报错，不退化为无主体放行', async () => {
    const { service } = buildService('logto');

    await expect(service.assertCanCreateApiKey('user-1', null)).rejects.toThrow(BadRequestException);
  });
});

describe('VerificationService.assertAndRecordRechargeAgreement（充值协议强制+留痕）', () => {
  afterEach(() => jest.clearAllMocks());

  it('非 RECHARGE 订单（如 SUBSCRIPTION）直接放行，不校验版本、不留痕', async () => {
    const { service, prisma } = buildService('logto');

    await expect(
      service.assertAndRecordRechargeAgreement('user-1', 'SUBSCRIPTION', undefined),
    ).resolves.toBeUndefined();
    expect(prisma.userAgreementConsent.upsert).not.toHaveBeenCalled();
  });

  it('国际版（auth0）RECHARGE 直接放行，不留痕', async () => {
    const { service, prisma } = buildService('auth0');

    await expect(
      service.assertAndRecordRechargeAgreement('user-1', 'RECHARGE', undefined),
    ).resolves.toBeUndefined();
    expect(prisma.userAgreementConsent.upsert).not.toHaveBeenCalled();
  });

  it('国内版 RECHARGE 缺版本时抛 RECHARGE_AGREEMENT_REQUIRED，不留痕', async () => {
    const { service, prisma } = buildService('logto');

    await expect(
      service.assertAndRecordRechargeAgreement('user-1', 'RECHARGE', undefined),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.assertAndRecordRechargeAgreement('user-1', 'RECHARGE', undefined),
    ).rejects.toMatchObject({ response: { code: RECHARGE_AGREEMENT_REQUIRED } });
    expect(prisma.userAgreementConsent.upsert).not.toHaveBeenCalled();
  });

  it('国内版 RECHARGE 版本不符时抛 RECHARGE_AGREEMENT_REQUIRED，不留痕', async () => {
    const { service, prisma } = buildService('logto');

    await expect(
      service.assertAndRecordRechargeAgreement('user-1', 'RECHARGE', '1970-01-01'),
    ).rejects.toMatchObject({ response: { code: RECHARGE_AGREEMENT_REQUIRED } });
    expect(prisma.userAgreementConsent.upsert).not.toHaveBeenCalled();
  });

  it('国内版 RECHARGE 版本正确时 upsert 留痕（含用户/版本/来源）', async () => {
    const { service, prisma } = buildService('logto');

    await expect(
      service.assertAndRecordRechargeAgreement('user-1', 'RECHARGE', RECHARGE_AGREEMENT_VERSION, {
        ip: '203.0.113.7',
        userAgent: 'jest-ua',
      }),
    ).resolves.toBeUndefined();

    expect(prisma.userAgreementConsent.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.userAgreementConsent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId_agreement_version: {
            userId: 'user-1',
            agreement: 'RECHARGE',
            version: RECHARGE_AGREEMENT_VERSION,
          },
        },
        create: expect.objectContaining({
          userId: 'user-1',
          agreement: 'RECHARGE',
          version: RECHARGE_AGREEMENT_VERSION,
          ip: '203.0.113.7',
          userAgent: 'jest-ua',
        }),
      }),
    );
  });
});

describe('VerificationService.assertAndRecordPaymentAgreements（支付协议强制+留痕）', () => {
  afterEach(() => jest.clearAllMocks());

  it('国际版（auth0）订阅订单直接放行，不留痕', async () => {
    const { service, prisma } = buildService('auth0');

    await expect(
      service.assertAndRecordPaymentAgreements('user-1', 'SUBSCRIPTION', {}),
    ).resolves.toBeUndefined();
    expect(prisma.userAgreementConsent.upsert).not.toHaveBeenCalled();
  });

  it('国内版 SUBSCRIPTION 缺订阅协议版本时抛错，不留痕', async () => {
    const { service, prisma } = buildService('logto');

    await expect(
      service.assertAndRecordPaymentAgreements('user-1', 'SUBSCRIPTION', {
        rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
      }),
    ).rejects.toMatchObject({ response: { code: SUBSCRIPTION_AGREEMENT_REQUIRED } });
    expect(prisma.userAgreementConsent.upsert).not.toHaveBeenCalled();
  });

  it('国内版 SUBSCRIPTION 缺充值协议版本时抛错，不留痕', async () => {
    const { service, prisma } = buildService('logto');

    await expect(
      service.assertAndRecordPaymentAgreements('user-1', 'SUBSCRIPTION', {
        subscriptionAgreementVersion: SUBSCRIPTION_AGREEMENT_VERSION,
      }),
    ).rejects.toMatchObject({ response: { code: RECHARGE_AGREEMENT_REQUIRED } });
    expect(prisma.userAgreementConsent.upsert).not.toHaveBeenCalled();
  });

  it('国内版 SUBSCRIPTION 两个协议版本正确时分别 upsert 留痕', async () => {
    const { service, prisma } = buildService('logto');

    await expect(
      service.assertAndRecordPaymentAgreements('user-1', 'SUBSCRIPTION', {
        rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
        subscriptionAgreementVersion: SUBSCRIPTION_AGREEMENT_VERSION,
      }, {
        ip: '203.0.113.9',
        userAgent: 'jest-subscription',
      }),
    ).resolves.toBeUndefined();

    expect(prisma.userAgreementConsent.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.userAgreementConsent.upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          userId_agreement_version: {
            userId: 'user-1',
            agreement: 'SUBSCRIPTION',
            version: SUBSCRIPTION_AGREEMENT_VERSION,
          },
        },
        create: expect.objectContaining({
          agreement: 'SUBSCRIPTION',
          version: SUBSCRIPTION_AGREEMENT_VERSION,
          ip: '203.0.113.9',
          userAgent: 'jest-subscription',
        }),
      }),
    );
    expect(prisma.userAgreementConsent.upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          userId_agreement_version: {
            userId: 'user-1',
            agreement: 'RECHARGE',
            version: RECHARGE_AGREEMENT_VERSION,
          },
        },
      }),
    );
  });

  it('国内版 BUNDLE 缺订阅协议版本时抛错，不留痕', async () => {
    const { service, prisma } = buildService('logto');

    await expect(
      service.assertAndRecordPaymentAgreements('user-1', 'BUNDLE', {
        rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
      }),
    ).rejects.toMatchObject({ response: { code: SUBSCRIPTION_AGREEMENT_REQUIRED } });
    expect(prisma.userAgreementConsent.upsert).not.toHaveBeenCalled();
  });

  it('国内版 BUNDLE 两个协议版本正确时按订阅口径分别 upsert 留痕', async () => {
    const { service, prisma } = buildService('logto');

    await expect(
      service.assertAndRecordPaymentAgreements('user-1', 'BUNDLE', {
        rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
        subscriptionAgreementVersion: SUBSCRIPTION_AGREEMENT_VERSION,
      }),
    ).resolves.toBeUndefined();

    expect(prisma.userAgreementConsent.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.userAgreementConsent.upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          userId_agreement_version: {
            userId: 'user-1',
            agreement: 'SUBSCRIPTION',
            version: SUBSCRIPTION_AGREEMENT_VERSION,
          },
        },
      }),
    );
    expect(prisma.userAgreementConsent.upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          userId_agreement_version: {
            userId: 'user-1',
            agreement: 'RECHARGE',
            version: RECHARGE_AGREEMENT_VERSION,
          },
        },
      }),
    );
  });
});

describe('VerificationService.submitVerification（fakePass 生产 fail-closed）', () => {
  afterEach(() => jest.clearAllMocks());

  it('非生产 + REALNAME_FAKE_PASS=true：fake 直通，不调阿里云、不要求 consent，直接 VERIFIED', async () => {
    const { service, prisma, aliyun } = buildService('logto', { REALNAME_FAKE_PASS: 'true' });

    const result = await service.submitVerification('user-1', 'PERSONAL' as any, {
      realName: '张三',
      idCard: '11010119900307123X',
    });

    expect(result).toEqual({ verified: true, type: 'PERSONAL' });
    expect(aliyun.verifyPersonal).not.toHaveBeenCalled();
    expect(prisma.userAgreementConsent.upsert).not.toHaveBeenCalled();
    expect(prisma.userVerification.upsert).toHaveBeenCalledTimes(1);
  });

  it('生产环境即便 REALNAME_FAKE_PASS=true 也强制真实核验：阿里云不一致则拒、不写 VERIFIED', async () => {
    const { service, prisma, aliyun } = buildService('logto', {
      REALNAME_FAKE_PASS: 'true',
      APP_ENV: 'production',
    });
    aliyun.verifyPersonal.mockResolvedValue(false); // 核验不一致

    await expect(
      service.submitVerification('user-1', 'PERSONAL' as any, {
        realName: '张三',
        idCard: '11010119900307123X',
        consentVersion: REALNAME_CONSENT_VERSION,
      }),
    ).rejects.toThrow(BadRequestException);

    // 生产未走 fake 短路：阿里云被调用，且未静默写入 VERIFIED
    expect(aliyun.verifyPersonal).toHaveBeenCalledTimes(1);
    expect(prisma.userVerification.upsert).not.toHaveBeenCalled();
  });

  it('生产 + 漏配（REALNAME_FAKE_PASS 未设）仍 fail-closed：走真实核验', async () => {
    const { service, aliyun } = buildService('logto', { APP_ENV: 'production' });

    await service.submitVerification('user-1', 'PERSONAL' as any, {
      realName: '张三',
      idCard: '11010119900307123X',
      consentVersion: REALNAME_CONSENT_VERSION,
    });

    expect(aliyun.verifyPersonal).toHaveBeenCalledTimes(1);
  });
});

describe('VerificationService.submitVerification（真实核验前强制 consent + 留痕）', () => {
  afterEach(() => jest.clearAllMocks());

  // 真实核验模式 = REALNAME_FAKE_PASS=false（非生产即可触发）
  const realModeConfig = { REALNAME_FAKE_PASS: 'false' };

  it('缺 consentVersion 时抛 REALNAME_CONSENT_REQUIRED，不调阿里云、不写 VERIFIED', async () => {
    const { service, prisma, aliyun } = buildService('logto', realModeConfig);

    await expect(
      service.submitVerification('user-1', 'PERSONAL' as any, {
        realName: '张三',
        idCard: '11010119900307123X',
      }),
    ).rejects.toMatchObject({ response: { code: REALNAME_CONSENT_REQUIRED } });

    expect(aliyun.verifyPersonal).not.toHaveBeenCalled();
    expect(prisma.userVerification.upsert).not.toHaveBeenCalled();
  });

  it('consentVersion 版本不符时抛 REALNAME_CONSENT_REQUIRED，不留痕、不调阿里云', async () => {
    const { service, prisma, aliyun } = buildService('logto', realModeConfig);

    await expect(
      service.submitVerification('user-1', 'PERSONAL' as any, {
        realName: '张三',
        idCard: '11010119900307123X',
        consentVersion: '1970-01-01',
      }),
    ).rejects.toMatchObject({ response: { code: REALNAME_CONSENT_REQUIRED } });

    expect(prisma.userAgreementConsent.upsert).not.toHaveBeenCalled();
    expect(aliyun.verifyPersonal).not.toHaveBeenCalled();
  });

  it('consentVersion 正确时先 upsert 留痕（REALNAME，含来源），再核验并 VERIFIED', async () => {
    const { service, prisma, aliyun } = buildService('logto', realModeConfig);

    const result = await service.submitVerification(
      'user-1',
      'PERSONAL' as any,
      {
        realName: '张三',
        idCard: '11010119900307123X',
        consentVersion: REALNAME_CONSENT_VERSION,
      },
      { ip: '203.0.113.9', userAgent: 'jest-ua' },
    );

    expect(result).toEqual({ verified: true, type: 'PERSONAL' });
    expect(prisma.userAgreementConsent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId_agreement_version: {
            userId: 'user-1',
            agreement: 'REALNAME',
            version: REALNAME_CONSENT_VERSION,
          },
        },
        create: expect.objectContaining({
          userId: 'user-1',
          agreement: 'REALNAME',
          version: REALNAME_CONSENT_VERSION,
          ip: '203.0.113.9',
          userAgent: 'jest-ua',
        }),
      }),
    );
    expect(aliyun.verifyPersonal).toHaveBeenCalledWith('张三', '11010119900307123X');
    expect(prisma.userVerification.upsert).toHaveBeenCalledTimes(1);
  });
});

describe('VerificationService.submitVerification（企业资料人工审核前置）', () => {
  afterEach(() => jest.clearAllMocks());

  const enterprisePayload = {
    enterpriseName: '测试科技有限公司',
    uscc: '91110000123456789X',
    licenseFileId: 'license-file-1',
    consentVersion: REALNAME_CONSENT_VERSION,
  };

  it('TOCTOU：核验期间企业被转让进来 ⇒ 锁内复查必须拒绝，不得覆盖转入的企业实名', async () => {
    // assertResubmittable 在**外部核验之前**跑（核验是秒级网络调用）。若期间企业管理员
    // 转让完成，本用户名下会凭空多出一条转入的企业实名，而 upsert(userId_type) 会直接
    // 打到它上面 —— 把别人的企业改成本次提交的企业名/USCC 并复位审核单。
    const { service, prisma, txQueryRaw, enterpriseVerify } = buildService('logto', {
      REALNAME_FAKE_PASS: 'false',
    });
    // 如实建模时序：门控时该用户**没有**企业实名 ⇒ assertResubmittable 提前返回、
    // 压根不查 identityState（所以不能靠 mockResolvedValueOnce 造前后差异）；
    // 等到写事务复查时，转让已经完成 ⇒ identityState 已是 ENTERPRISE。
    prisma.userVerification.findUnique.mockResolvedValue(null);
    prisma.userIdentityState.findUnique.mockResolvedValue({ currentType: 'ENTERPRISE' });

    await expect(
      service.submitVerification('user-1', 'ENTERPRISE' as any, enterprisePayload),
    ).rejects.toThrow('企业账户已开通，无法重新提交认证');

    // 外部核验照旧发生（门控当时是放行的），但**绝不能**落到 upsert。
    expect(enterpriseVerify.verifyEnterprise).toHaveBeenCalledTimes(1);
    expect(prisma.userVerification.upsert).not.toHaveBeenCalled();
    // 必须在同一事务里先取到 users 行锁，否则复查仍可能与转让交叠。
    const lockSql = txQueryRaw.mock.calls
      .map((call: any[]) => (call[0]?.strings ?? call[0]?.sql ?? []).join(' '))
      .join(' | ');
    expect(lockSql).toContain('FROM users');
    expect(lockSql).toContain('FOR UPDATE');
    // 且必须是事务句柄发出的 —— 根 client 的 $queryRaw 一旦被用会直接抛。
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
  it('企业二要素默认调用阿里云，一致后仍进入人工审核待付款', async () => {
    const { service, prisma, enterpriseVerify } = buildService('logto', {
      REALNAME_FAKE_PASS: 'false',
    });
    prisma.userVerification.upsert.mockResolvedValueOnce({ id: 'verification-1' });

    await expect(
      service.submitVerification('user-1', 'ENTERPRISE' as any, enterprisePayload),
    ).resolves.toEqual({
      verified: true,
      type: 'ENTERPRISE',
      provisioningStatus: 'PENDING',
    });

    expect(enterpriseVerify.verifyEnterprise).toHaveBeenCalledTimes(1);
    expect(enterpriseVerify.verifyEnterprise).toHaveBeenCalledWith(
      expect.objectContaining({
        enterpriseName: enterprisePayload.enterpriseName,
        uscc: enterprisePayload.uscc,
      }),
    );
    expect(prisma.enterpriseOnboardingApplication.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reviewStatus: 'AWAITING_PAYMENT',
          verifyOutcome: 'consistent',
        }),
      }),
    );
    expect(prisma.userVerificationEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'VERIFY_PASS',
          detail: expect.objectContaining({ verifyOutcome: 'consistent' }),
        }),
      }),
    );
  });

  it('阿里云企业核验入口会生成 MerchantBizId / MerchantUserId', async () => {
    const { service, prisma, enterpriseVerify } = buildService('logto', {
      REALNAME_FAKE_PASS: 'false',
    });
    prisma.userVerification.upsert.mockResolvedValueOnce({ id: 'verification-1' });

    await expect(
      service.submitVerification('user-with-symbols_123', 'ENTERPRISE' as any, enterprisePayload),
    ).resolves.toEqual({
      verified: true,
      type: 'ENTERPRISE',
      provisioningStatus: 'PENDING',
    });

    expect(enterpriseVerify.verifyEnterprise).toHaveBeenCalledTimes(1);
    const input = enterpriseVerify.verifyEnterprise.mock.calls[0][0];
    expect(input).toMatchObject({
      enterpriseName: enterprisePayload.enterpriseName,
      uscc: enterprisePayload.uscc,
    });
    expect(input.merchantBizId).toMatch(/^[A-Za-z0-9]{1,32}$/);
    expect(input.merchantBizId).toHaveLength(26);
    expect(input.merchantUserId).toMatch(/^[A-Za-z0-9]{1,32}$/);
    expect(input.merchantUserId).toHaveLength(32);
  });

  it('企业二要素临时绕过分支保留：覆盖开关后不调阿里云，仍进入人工审核待付款', async () => {
    const { service, prisma, enterpriseVerify } = buildService('logto', {
      REALNAME_FAKE_PASS: 'false',
    });
    Object.defineProperty(service as any, 'enterpriseVerifyBypass', { get: () => true });
    prisma.userVerification.upsert.mockResolvedValueOnce({ id: 'verification-1' });

    await expect(
      service.submitVerification('user-1', 'ENTERPRISE' as any, enterprisePayload),
    ).resolves.toEqual({
      verified: true,
      type: 'ENTERPRISE',
      provisioningStatus: 'PENDING',
    });

    expect(enterpriseVerify.verifyEnterprise).not.toHaveBeenCalled();
    expect(prisma.enterpriseOnboardingApplication.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reviewStatus: 'AWAITING_PAYMENT',
          verifyOutcome: 'bypassed',
        }),
      }),
    );
  });
});

describe('VerificationService.getEnterpriseStatus（企业认证展示态）', () => {
  afterEach(() => jest.clearAllMocks());

  it('企业资料提交后待对公转账时返回认证中徽标、打款文案和默认收款账户', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'verification-1',
      status: 'VERIFIED',
    });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      reviewStatus: 'AWAITING_PAYMENT',
      rejectCategory: null,
      rejectReason: null,
      applicationNo: 'EVR-20260706-ABCDEF',
      paymentAmount: null,
      paymentSubmittedAt: null,
    });

    await expect(service.getEnterpriseStatus('user-1')).resolves.toMatchObject({
      verificationStatus: 'VERIFIED',
      provisioningStatus: 'NONE',
      verificationBadgeStatus: 'VERIFYING',
      displayStatus: '企业资料已提交，请完成对公转账',
      reviewStatus: 'AWAITING_PAYMENT',
      corpTransfer: {
        accountName: '深圳软通动力信息技术有限公司',
        bankName: '中国银行股份有限公司深圳福田支行',
        accountNumber: '761467933405',
        email: null,
      },
    });
  });

  it('待付款状态忽略历史开通失败错误，避免向用户暴露 billing 内部错误', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'verification-1',
      status: 'VERIFIED',
    });
    prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValueOnce({
      status: 'FAILED_FINAL',
      tenantId: 'tenant-old',
      billingAccountId: null,
      lastError:
        'create enterprise account conflict [enterprise_uscc_conflict]: 该统一社会信用代码已存在启用中的企业账户',
    });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      reviewStatus: 'AWAITING_PAYMENT',
      rejectCategory: null,
      rejectReason: null,
      applicationNo: 'EVR-20260706-ABCDEF',
      paymentAmount: null,
      paymentSubmittedAt: null,
    });

    await expect(service.getEnterpriseStatus('user-1')).resolves.toMatchObject({
      provisioningStatus: 'NONE',
      lastError: null,
      tenantId: null,
      billingAccountId: null,
      displayStatus: '企业资料已提交，请完成对公转账',
    });
  });

  it('打款信息被驳回时仍返回默认收款账户供用户重新核对', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'verification-1',
      status: 'VERIFIED',
    });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      reviewStatus: 'REJECTED',
      rejectCategory: 'payment_proof',
      rejectReason: '付款方户名不一致',
      applicationNo: 'EVR-20260706-ABCDEF',
      paymentAmount: '1',
      paymentSubmittedAt: new Date('2026-07-06T00:00:00.000Z'),
    });

    await expect(service.getEnterpriseStatus('user-1')).resolves.toMatchObject({
      verificationStatus: 'VERIFIED',
      provisioningStatus: 'NONE',
      verificationBadgeStatus: 'VERIFYING',
      displayStatus: '未通过：打款信息有误，请重新提交打款金额',
      reviewStatus: 'REJECTED',
      rejectCategory: 'payment_proof',
      rejectReason: '付款方户名不一致',
      corpTransfer: {
        accountName: '深圳软通动力信息技术有限公司',
        bankName: '中国银行股份有限公司深圳福田支行',
        accountNumber: '761467933405',
        email: null,
      },
    });
  });

  it('打款金额提交后等待审核时仍返回默认收款账户和提交信息', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'verification-1',
      status: 'VERIFIED',
    });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      reviewStatus: 'PENDING_REVIEW',
      rejectCategory: null,
      rejectReason: null,
      applicationNo: 'EVR-20260706-ABCDEF',
      paymentAmount: '0.10',
      paymentSubmittedAt: new Date('2026-07-06T00:00:00.000Z'),
    });

    await expect(service.getEnterpriseStatus('user-1')).resolves.toMatchObject({
      verificationStatus: 'VERIFIED',
      provisioningStatus: 'NONE',
      verificationBadgeStatus: 'VERIFYING',
      displayStatus: '打款金额已提交，等待审核',
      reviewStatus: 'PENDING_REVIEW',
      applicationNo: 'EVR-20260706-ABCDEF',
      paymentAmount: '0.10',
      corpTransfer: {
        accountName: '深圳软通动力信息技术有限公司',
        bankName: '中国银行股份有限公司深圳福田支行',
        accountNumber: '761467933405',
        email: null,
      },
    });
  });

  it('审核已通过但企业账号开通失败时仍返回默认收款账户供排查', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'verification-1',
      status: 'VERIFIED',
    });
    prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValueOnce({
      status: 'FAILED_FINAL',
      tenantId: 'tenant-ent-1',
      billingAccountId: null,
      lastError:
        'create enterprise account conflict [enterprise_uscc_conflict]: 该统一社会信用代码已存在启用中的企业账户',
    });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      reviewStatus: 'APPROVED',
      rejectCategory: null,
      rejectReason: null,
      applicationNo: 'EVR-20260706-ABCDEF',
      paymentAmount: '0.10',
      paymentSubmittedAt: new Date('2026-07-06T00:00:00.000Z'),
    });

    await expect(service.getEnterpriseStatus('user-1')).resolves.toMatchObject({
      provisioningStatus: 'FAILED_FINAL',
      displayStatus: '审核已通过，开通失败，需人工处理',
      reviewStatus: 'APPROVED',
      applicationNo: 'EVR-20260706-ABCDEF',
      paymentAmount: '0.10',
      corpTransfer: {
        accountName: '深圳软通动力信息技术有限公司',
        bankName: '中国银行股份有限公司深圳福田支行',
        accountNumber: '761467933405',
        email: null,
      },
    });
  });

  it('开通 ACTIVE 后不再驱动前端自动切企业 tenant', async () => {
    const { service, prisma } = buildService('logto');
    const provisioning = {
      status: 'ACTIVE',
      tenantId: 'tenant-ent-1',
      billingAccountId: 'ba-ent-1',
      lastError: null,
      tenantSwitchedAt: null,
    };
    prisma.userVerification.findUnique.mockResolvedValue({ id: 'verification-1', status: 'VERIFIED' });
    prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValueOnce(provisioning);
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValue({
      reviewStatus: 'APPROVED',
      rejectCategory: null,
      rejectReason: null,
      applicationNo: 'EVR-20260706-ABCDEF',
      paymentAmount: null,
      paymentSubmittedAt: null,
    });

    await expect(service.getEnterpriseStatus('user-1')).resolves.toMatchObject({
      provisioningStatus: 'ACTIVE',
      corpTransfer: null,
      needsTenantSwitch: false,
    });

    prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValueOnce({
      ...provisioning,
      tenantSwitchedAt: new Date(),
    });
    await expect(service.getEnterpriseStatus('user-1')).resolves.toMatchObject({
      needsTenantSwitch: false,
    });
  });

});

describe('VerificationService.submitPaymentProof（打款金额人工审核）', () => {
  afterEach(() => jest.clearAllMocks());

  it('复活竞态：期间企业被转让走 ⇒ 锁内复查拒绝，不得把已死审核单翻回 PENDING_REVIEW', async () => {
    // 门控在事务**外**读 verification/application，之后才把 REJECTED 翻成 PENDING_REVIEW。
    // 若与企业管理员转让交叠，会复活出一条「不可审核、企业资料为空、却被转让守卫视为存活」
    // 的幽灵单，永久拦住后续转让。
    const { service, prisma, txQueryRaw } = buildService('logto');
    // 门控时：payment_proof 类驳回，允许重传。
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'verification-1',
      userId: 'user-1',
      type: 'ENTERPRISE',
      status: 'VERIFIED',
    });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      reviewStatus: 'REJECTED',
      rejectCategory: 'payment_proof',
      paymentProofFileId: null,
    });
    // 锁内复查时：该实名已被转让迁走（不再属于本人）。
    prisma.userVerification.findUnique.mockResolvedValueOnce({ userId: 'other-user' });

    await expect(
      service.submitPaymentProof('user-1', { paymentAmount: '0.10' }),
    ).rejects.toThrow('企业认证状态已变化，请刷新后重试');

    // 关键：状态翻转绝不能发生。
    expect(prisma.enterpriseOnboardingApplication.update).not.toHaveBeenCalled();
    // 必须在同一事务里先取 users 行锁。
    const lockSql = txQueryRaw.mock.calls
      .map((call: any[]) => (call[0]?.strings ?? call[0]?.sql ?? []).join(' '))
      .join(' | ');
    expect(lockSql).toContain('FROM users');
    expect(lockSql).toContain('FOR UPDATE');
    // 且必须是事务句柄发出的 —— 根 client 的 $queryRaw 一旦被用会直接抛。
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('复活竞态：期间本人已成为企业主体 ⇒ 同样拒绝', async () => {
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'verification-1',
      userId: 'user-1',
      type: 'ENTERPRISE',
      status: 'VERIFIED',
    });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      reviewStatus: 'REJECTED',
      rejectCategory: 'payment_proof',
      paymentProofFileId: null,
    });
    // 门控之后、写事务之前，转让把企业给了本人。
    prisma.userIdentityState.findUnique.mockResolvedValue({ currentType: 'ENTERPRISE' });

    await expect(
      service.submitPaymentProof('user-1', { paymentAmount: '0.10' }),
    ).rejects.toThrow('企业账户已开通，无法重新提交认证');
    expect(prisma.enterpriseOnboardingApplication.update).not.toHaveBeenCalled();
  });
  it('缺少打款金额时拒绝，不要求先上传截图', async () => {
    const { service, prisma, licenseFiles } = buildService('logto');

    await expect(service.submitPaymentProof('user-1', {})).rejects.toMatchObject({
      response: { code: 'enterprise_payment_amount_required' },
    });

    expect(licenseFiles.assertOwnedActiveFile).not.toHaveBeenCalled();
    expect(prisma.enterpriseOnboardingApplication.update).not.toHaveBeenCalled();
  });

  it('填写打款金额后进入待审核，可不带转账截图', async () => {
    const { service, prisma, licenseFiles } = buildService('logto');
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'verification-1',
      userId: 'user-1',
      type: 'ENTERPRISE',
      status: 'VERIFIED',
    });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      reviewStatus: 'AWAITING_PAYMENT',
      rejectCategory: null,
      paymentProofFileId: null,
    });
    // 写事务内的归属复查（防与企业管理员转让交叠而复活死单）。
    prisma.userVerification.findUnique.mockResolvedValueOnce({ userId: 'user-1' });
    // submit 完成后 getEnterpriseStatus 再读一次。
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'verification-1',
      status: 'VERIFIED',
    });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      reviewStatus: 'PENDING_REVIEW',
      rejectCategory: null,
      rejectReason: null,
      applicationNo: 'EVR-20260706-ABCDEF',
      paymentAmount: '0.10',
      paymentSubmittedAt: new Date('2026-07-06T00:00:00.000Z'),
    });

    await expect(
      service.submitPaymentProof('user-1', { paymentAmount: '0.10' }),
    ).resolves.toMatchObject({
      reviewStatus: 'PENDING_REVIEW',
      displayStatus: '打款金额已提交，等待审核',
      paymentAmount: '0.10',
    });

    expect(licenseFiles.assertOwnedActiveFile).not.toHaveBeenCalled();
    // 打款重传是精确 CAS（不是无条件 update）：where 必须带本次读到的 reviewStatus，
    // 否则会把运营刚 APPROVED 的单打回 PENDING_REVIEW。
    expect(prisma.enterpriseOnboardingApplication.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          verificationId: 'verification-1',
          reviewStatus: 'AWAITING_PAYMENT',
        }),
        data: expect.objectContaining({
          reviewStatus: 'PENDING_REVIEW',
          paymentProofFileId: null,
          paymentAmount: expect.anything(),
        }),
      }),
    );
    expect(prisma.userVerificationEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'PAYMENT_SUBMITTED',
          detail: expect.objectContaining({ paymentAmount: '0.1' }),
        }),
      }),
    );
  });
});

describe('VerificationService.onModuleInit（生产 fakePass 启动 fail-loud）', () => {
  afterEach(() => jest.clearAllMocks());

  it('生产 + PLATFORM_REGION=domestic + fakePass 解析为 true：boot 抛错', () => {
    const { service } = buildService('logto', {
      APP_ENV: 'production',
      PLATFORM_REGION: 'domestic',
      REALNAME_FAKE_PASS: 'true',
    });
    expect(() => service.onModuleInit()).toThrow(/REALNAME_FAKE_PASS=false/);
  });

  it('生产 + PLATFORM_REGION=domestic + REALNAME_FAKE_PASS=false：boot 通过', () => {
    const { service } = buildService('logto', {
      APP_ENV: 'production',
      PLATFORM_REGION: 'domestic',
      REALNAME_FAKE_PASS: 'false',
    });
    expect(() => service.onModuleInit()).not.toThrow();
  });

  it('非生产即便 fakePass=true 也不阻断启动', () => {
    const { service } = buildService('logto', {
      PLATFORM_REGION: 'domestic',
      REALNAME_FAKE_PASS: 'true',
    });
    expect(() => service.onModuleInit()).not.toThrow();
  });
});

describe('方案 A：审核单快照 / 释放态（企业转让让位后仍要可审计）', () => {
  const enterprisePayload = {
    enterpriseName: '测试科技有限公司',
    uscc: '91110000123456789X',
    licenseFileId: 'license-file-1',
    consentVersion: REALNAME_CONSENT_VERSION,
  };

  // 企业管理员转让会删掉目标成员那条已死实名行（UNIQUE(user_id,type) 决定必须让位）。
  // 以下每条都对应一处「删了实名行之后仍必须成立」的行为。

  it('执照解析：live verification 优先', async () => {
    const { service, prisma, licenseFiles } = buildService('logto');
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'v1', type: 'ENTERPRISE', licenseObjectKey: 'live/key.jpg', licenseFileId: 'f-live',
    });
    prisma.enterpriseVerificationFile.findUnique.mockResolvedValueOnce({
      id: 'f-live', contentType: 'image/jpeg', originalFilename: 'live.jpg',
    });
    await expect(service.getEnterpriseLicenseUrl('v1')).resolves.toMatchObject({
      expiresInSeconds: 300,
    });
    expect(licenseFiles.signedUrlForKey).toHaveBeenCalledWith('live/key.jpg');
    // live 命中时不该去读审核单快照。
    expect(prisma.enterpriseOnboardingApplication.findUnique).not.toHaveBeenCalled();
  });

  it('执照解析：主体已释放后依然可读（软释放不删行 ⇒ 不需要任何回退分支）', async () => {
    const { service, prisma, licenseFiles } = buildService('logto');
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'v1', type: 'ENTERPRISE', licenseObjectKey: 'live/key.jpg', licenseFileId: 'f-live',
      releasedAt: new Date('2026-08-28T06:00:00.000Z'),
    });
    prisma.enterpriseVerificationFile.findUnique.mockResolvedValueOnce({
      id: 'f-live', contentType: 'image/jpeg', originalFilename: 'live.jpg',
    });
    await expect(service.getEnterpriseLicenseUrl('v1')).resolves.toMatchObject({
      expiresInSeconds: 300,
    });
    expect(licenseFiles.signedUrlForKey).toHaveBeenCalledWith('live/key.jpg');
    // 不再需要读审核单快照（那套兜底已随软释放删除）。
    expect(prisma.enterpriseOnboardingApplication.findUnique).not.toHaveBeenCalled();
  });

  it.each([['approve'], ['reject'], ['void']])(
    '已释放的主体执行 %s ⇒ 专用 409，且不产生任何写入',
    async (action) => {
      const { service, prisma } = buildService('logto');
      // 释放标记现在在 **verification** 上（软释放：行还在，只是被标记）。
      prisma.userVerification.findUnique.mockResolvedValueOnce({
        id: 'v1', userId: 'user-1', type: 'ENTERPRISE', status: 'VERIFIED',
        releasedAt: new Date('2026-08-28T06:00:00.000Z'),
        releaseReason: 'enterprise_owner_transfer',
      });

      await expect(
        service.reviewEnterpriseVerification('v1', {
          action: action as 'approve' | 'reject' | 'void',
          operatorId: 'op-1',
          rejectCategory: 'enterprise_info',
        }),
      ).rejects.toMatchObject({
        response: { code: 'enterprise_application_released' },
      });

      // 不能把已释放主体的历史单再流转一次 —— 那会产生新事件污染已结案历史。
      expect(prisma.enterpriseOnboardingApplication.updateMany).not.toHaveBeenCalled();
      expect(prisma.userVerificationEvent.create).not.toHaveBeenCalled();
      // 释放判据在实名行上 ⇒ 压根不需要先读审核单。
      expect(prisma.enterpriseOnboardingApplication.findUnique).not.toHaveBeenCalled();
    },
  );

  /** approve 成功路径的公共桩：门控放行 + 事务内复查未释放。 */
  function primeApprove(prisma: any, opts: { casCount: number }) {
    prisma.userVerification.findUnique
      // 入口权威定位。
      .mockResolvedValueOnce({
        id: 'v1', userId: 'user-1', type: 'ENTERPRISE', status: 'VERIFIED',
        enterpriseName: '甲方公司', uscc: '91110000AAAAAAAAAA',
        verifiedAt: new Date('2026-08-01T00:00:00.000Z'), releasedAt: null,
      })
      // 事务内复查。
      .mockResolvedValueOnce({ releasedAt: null });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      id: 'app-a', reviewStatus: 'PENDING_REVIEW', rejectCategory: null,
    });
    prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValueOnce(null);
    prisma.enterpriseOnboardingApplication.updateMany
      .mockResolvedValueOnce({ count: opts.casCount });
  }

  it('approve 的 CAS 命中 0 行 ⇒ 409，且**一个副作用都不产生**', async () => {
    // ⚠️ 这条钉的是并发 reject 抢先成功的场景：approve 必须两手空空地退出。
    // 若 provisioning 复位/开通触发跑在 CAS 之前，worker 随后仍会把已被驳回的主体开通。
    const { service, prisma, enterpriseProvisioning } = buildService('logto');
    primeApprove(prisma, { casCount: 0 });

    await expect(
      service.reviewEnterpriseVerification('v1', { action: 'approve', operatorId: 'op-1' }),
    ).rejects.toMatchObject({
      response: { code: 'enterprise_review_state_conflict' },
    });

    expect(enterpriseProvisioning.resetProvisioningForReentry).not.toHaveBeenCalled();
    expect(enterpriseProvisioning.startProvisioning).not.toHaveBeenCalled();
    expect(prisma.userVerificationEvent.create).not.toHaveBeenCalled();
  });

  it('approve 的 CAS 命中 1 行 ⇒ 副作用发生，且顺序在 CAS 之后', async () => {
    const { service, prisma, enterpriseProvisioning } = buildService('logto');
    primeApprove(prisma, { casCount: 1 });
    prisma.enterpriseAccountProvisioning.findFirst.mockResolvedValue(null);

    await service.reviewEnterpriseVerification('v1', { action: 'approve', operatorId: 'op-1' });

    expect(enterpriseProvisioning.resetProvisioningForReentry).toHaveBeenCalledTimes(1);
    expect(enterpriseProvisioning.startProvisioning).toHaveBeenCalledTimes(1);
    const casOrder = prisma.enterpriseOnboardingApplication.updateMany
      .mock.invocationCallOrder[0];
    expect(enterpriseProvisioning.resetProvisioningForReentry.mock.invocationCallOrder[0])
      .toBeGreaterThan(casOrder);
    expect(enterpriseProvisioning.startProvisioning.mock.invocationCallOrder[0])
      .toBeGreaterThan(casOrder);
    // CAS 必须带本次读到的精确期望状态。
    expect(prisma.enterpriseOnboardingApplication.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ reviewStatus: 'PENDING_REVIEW' }),
      }),
    );
  });

  it('approve 事务内复查发现已释放 ⇒ 409，且不 CAS、不产生副作用', async () => {
    const { service, prisma, enterpriseProvisioning } = buildService('logto');
    prisma.userVerification.findUnique
      .mockResolvedValueOnce({
        id: 'v1', userId: 'user-1', type: 'ENTERPRISE', status: 'VERIFIED',
        enterpriseName: '甲方公司', uscc: '91110000AAAAAAAAAA',
        verifiedAt: new Date('2026-08-01T00:00:00.000Z'), releasedAt: null,
      })
      // 事务内复查：这一刻转让已完成。
      .mockResolvedValueOnce({ releasedAt: new Date('2026-08-28T06:00:00.000Z') });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      id: 'app-a', reviewStatus: 'PENDING_REVIEW', rejectCategory: null,
    });
    prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValueOnce(null);

    await expect(
      service.reviewEnterpriseVerification('v1', { action: 'approve', operatorId: 'op-1' }),
    ).rejects.toMatchObject({
      response: { code: 'enterprise_application_released' },
    });
    expect(prisma.enterpriseOnboardingApplication.updateMany).not.toHaveBeenCalled();
    expect(enterpriseProvisioning.resetProvisioningForReentry).not.toHaveBeenCalled();
    expect(enterpriseProvisioning.startProvisioning).not.toHaveBeenCalled();
  });

  it('本地实名状态只取活行：已释放的旧实名不得被展示', async () => {
    // ⚠️ mock 按 where 过滤 —— 否则删掉 `releaseSlot: VERIFICATION_LIVE_SLOT` 测试照旧全绿。
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findMany.mockImplementation(async (args: any) => (
      args?.where?.releaseSlot === 'live'
        ? []
        : [{ type: 'ENTERPRISE', status: 'VERIFIED', enterpriseName: '历史主体' }]
    ));

    // 库里只有已释放行 ⇒ 活行查询必须什么都不返回。
    await expect(service.getLocalStatus('user-1')).resolves.toEqual([]);
    expect(prisma.userVerification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ releaseSlot: 'live' }),
      }),
    );
  });

  describe('镜像顺序无关：billing 回收端点未就绪时绝不留下 VOIDING 中间态', () => {
    /** 造一个带 status 的 HTTP 错误（模拟 billing-internal.client 的抛法）。 */
    function httpError(status: number) {
      const err: any = new Error(`billing responded ${status}`);
      err.status = status;
      return err;
    }

    function primeVoid(prisma: any) {
      prisma.userVerification.findUnique.mockResolvedValueOnce({
        id: 'v1', userId: 'user-1', type: 'ENTERPRISE', status: 'VERIFIED', releasedAt: null,
      });
      prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
        id: 'app-a', reviewStatus: 'APPROVED', rejectCategory: null,
      });
      prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValue({
        id: 'prov-1', status: 'FAILED_FINAL', billingAccountId: null, lastError: 'uscc conflict',
      });
    }

    it.each([[403], [404]])(
      '探针拿到 %s（billing 未上或未放行）⇒ 直接 503，且**一条 SQL 都不发**（不进 VOIDING）',
      async (status) => {
        // ⚠️ 这条钉的就是「没有镜像顺序依赖」这个属性本身。
        // 少了探针：步骤① 会先把状态改成 VOIDING，然后调 billing 拿 403 ⇒ 中间态落库
        // 且没有任何后台推进器，运营只能反复点。
        const { service, prisma, billingEnterprise } = buildService('logto');
        primeVoid(prisma);
        billingEnterprise.reconcileEnterpriseProvisioning.mockRejectedValue(httpError(status));

        await expect(
          service.reviewEnterpriseVerification('v1', { action: 'void', operatorId: 'op-1' }),
        ).rejects.toMatchObject({
          response: { code: 'enterprise_void_recycling_unavailable' },
        });

        // 关键：没有任何状态写入 —— 连步骤① 的 UPDATE 都没发。
        expect(prisma.$executeRaw).not.toHaveBeenCalled();
        expect(billingEnterprise.voidEnterpriseProvisioning).not.toHaveBeenCalled();
      });

    it('探针通过、但写端点在滚动窗口里返回 403 ⇒ 用 owner CAS 把 VOIDING 退回 FAILED_FINAL',
      async () => {
        // 滚动发布期的真实形态：探针命中新实例、POST 命中旧实例。
        const { service, prisma, billingEnterprise } = buildService('logto');
        primeVoid(prisma);
        billingEnterprise.reconcileEnterpriseProvisioning.mockResolvedValue({
          tombstoned: false, tombstonedAt: null, accountCount: 0, accounts: [],
          aggregate: {
            allBindingsCleared: true, totalActiveMembers: 0, anyAccountActive: false,
            anyAccountSuspended: false, anyAccountQuarantined: false, minBalanceUsd: null,
          },
        });
        prisma.$executeRaw.mockResolvedValue(1);   // 步骤① 成功进入 VOIDING
        billingEnterprise.voidEnterpriseProvisioning.mockRejectedValue(httpError(403));

        await expect(
          service.reviewEnterpriseVerification('v1', { action: 'void', operatorId: 'op-1' }),
        ).rejects.toMatchObject({
          response: { code: 'enterprise_void_recycling_unavailable' },
        });

        // 必须有一条把 VOIDING 退回 FAILED_FINAL 的 CAS，且带 owner 条件。
        const sqls = prisma.$executeRaw.mock.calls.map((call: any[]) => (
          Array.isArray(call[0]) ? call[0] : (call[0]?.strings ?? [])).join(' ? '));
        // ⚠️ 必须匹配 SET 形式：步骤① 的 WHERE 里本来就有 FAILED_FINAL，
        // 用裸字符串匹配会把它误判成回滚（我第一版就踩了）。
        const rollback = sqls.find(
          (sql: string) => sql.includes(`SET "status" = 'FAILED_FINAL'`));
        expect(rollback).toBeDefined();
        expect(rollback).toContain('void_exec_owner');
        expect(rollback).toContain("'VOIDING'");
      });

    it.each([[502], [504], [500]])(
      '写端点返回 %s（billing 可能已提交不可逆回收）⇒ **绝不回滚**中间态，原样抛出',
      async (status) => {
        // ⚠️ 方向性极强：502/超时下回滚状态会造成「资源已释放、状态却说没作废」——
        // 比留一个 VOIDING 更坏。这类错误交给「继续作废」的幂等重放收敛。
        const { service, prisma, billingEnterprise } = buildService('logto');
        primeVoid(prisma);
        billingEnterprise.reconcileEnterpriseProvisioning.mockResolvedValue({
          tombstoned: false, tombstonedAt: null, accountCount: 0, accounts: [],
          aggregate: {
            allBindingsCleared: true, totalActiveMembers: 0, anyAccountActive: false,
            anyAccountSuspended: false, anyAccountQuarantined: false, minBalanceUsd: null,
          },
        });
        prisma.$executeRaw.mockResolvedValue(1);
        billingEnterprise.voidEnterpriseProvisioning.mockRejectedValue(httpError(status));

        await expect(
          service.reviewEnterpriseVerification('v1', { action: 'void', operatorId: 'op-1' }),
        ).rejects.toMatchObject({ status });

        const sqls = prisma.$executeRaw.mock.calls.map((call: any[]) => (
          Array.isArray(call[0]) ? call[0] : (call[0]?.strings ?? [])).join(' ? '));
        expect(sqls.some(
          (sql: string) => sql.includes(`SET "status" = 'FAILED_FINAL'`))).toBe(false);
      });
  });

  describe('与批一作废编排合并后的两处承重约束', () => {
    it('作废退回的步骤① SQL 必须自带「审核单为 APPROVED」条件（否则会在不可逆回收之后永久卡 VOIDING）',
      async () => {
        // ⚠️ 这条钉的是**位置**：该条件既不能放方法入口（会打坏批一的三分支幂等契约：
        // VOIDED 之后 app 已是 REJECTED，重复点击本该走 VOIDED→200），也不能不放 ——
        // 不放就存在一条无需竞态的确定性路径：app 被「重新提交」改成 AWAITING_PAYMENT 后，
        // 步骤① 先提交 FAILED_FINAL→VOIDING、步骤③ 跑完不可逆的 billing 复合回收，
        // 步骤④ 的 CAS(expected=APPROVED) 再命中 0 行整笔回滚 ⇒ 状态永久停在 VOIDING，
        // 且每次租约到期都重复执行一遍回收。
        const { service, prisma, billingEnterprise } = buildService('logto');
        prisma.userVerification.findUnique.mockResolvedValueOnce({
          id: 'v1', userId: 'user-1', type: 'ENTERPRISE', status: 'VERIFIED', releasedAt: null,
        });
        prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
          id: 'app-a', reviewStatus: 'AWAITING_PAYMENT', rejectCategory: null,
        });
        prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValue({
          id: 'prov-1', status: 'FAILED_FINAL', billingAccountId: null, lastError: 'uscc conflict',
        });
        // 步骤①/租约都返回 0 行 ⇒ 走三分支契约。
        prisma.$executeRaw.mockResolvedValue(0);

        await service.reviewEnterpriseVerification('v1', {
          action: 'void', operatorId: 'op-1',
        }).catch(() => undefined);

        const sqls = prisma.$executeRaw.mock.calls
          // $executeRaw 是标签模板调用 ⇒ 第一个参数**就是**字符串片段数组（不是带 .strings 的对象）。
          .map((call: any[]) => (Array.isArray(call[0]) ? call[0] : (call[0]?.strings ?? []))
            .join(' ? '));
        const step1 = sqls.find((sql: string) => sql.includes("'VOIDING'"));
        expect(step1).toBeDefined();
        // 条件必须在这条 SQL 里，而不是在方法入口。
        expect(step1).toContain('EXISTS');
        expect(step1).toContain('enterprise_onboarding_applications');
        expect(step1).toContain('review_status');
        // 而且**不得**在到达步骤① 之前就调用 billing 的不可逆回收。
        expect(billingEnterprise.voidEnterpriseProvisioning).not.toHaveBeenCalled();
      });

    it.each([['VOIDING'], ['VOIDED']])(
      'provisioning=%s 时审核通过 ⇒ 409（而不是 500），且一个字都不写',
      async (status) => {
        // ⚠️ 没有这道前置闸时的真实后果不是「多一次尝试」而是 500 + 假审计：
        // 批一的 reset 白名单没有 VOIDING/VOIDED ⇒ fenced ⇒ 而 reset 在 CAS **之后**才跑，
        // 于是 APPROVED 与 REVIEW_APPROVED 事件已提交、reset 才抛 ⇒ 500；
        // 重试时补偿态门控又放行 ⇒ 每点一次多一条 REVIEW_APPROVED。
        const { service, prisma, enterpriseProvisioning } = buildService('logto');
        prisma.userVerification.findUnique.mockResolvedValueOnce({
          id: 'v1', userId: 'user-1', type: 'ENTERPRISE', status: 'VERIFIED', releasedAt: null,
          enterpriseName: '甲方公司', uscc: '91110000AAAAAAAAAA',
          verifiedAt: new Date('2026-08-01T00:00:00.000Z'),
        });
        prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
          id: 'app-a', reviewStatus: 'PENDING_REVIEW', rejectCategory: null,
        });
        prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValueOnce({
          id: 'prov-1', status, billingAccountId: 'acct-1',
        });

        await expect(
          service.reviewEnterpriseVerification('v1', { action: 'approve', operatorId: 'op-1' }),
        ).rejects.toMatchObject({
          response: { code: 'enterprise_review_state_conflict' },
        });

        expect(prisma.enterpriseOnboardingApplication.updateMany).not.toHaveBeenCalled();
        expect(prisma.userVerificationEvent.create).not.toHaveBeenCalled();
        expect(enterpriseProvisioning.resetProvisioningForReentry).not.toHaveBeenCalled();
        expect(enterpriseProvisioning.startProvisioning).not.toHaveBeenCalled();
      });

    it('补偿态（本次读到的已是 APPROVED）⇒ 不重复写 REVIEW_APPROVED 事件', async () => {
      const { service, prisma, enterpriseProvisioning } = buildService('logto');
      prisma.userVerification.findUnique
        .mockResolvedValueOnce({
          id: 'v1', userId: 'user-1', type: 'ENTERPRISE', status: 'VERIFIED', releasedAt: null,
          enterpriseName: '甲方公司', uscc: '91110000AAAAAAAAAA',
          verifiedAt: new Date('2026-08-01T00:00:00.000Z'),
        })
        .mockResolvedValueOnce({ releasedAt: null });
      prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
        id: 'app-a', reviewStatus: 'APPROVED', rejectCategory: null,
      });
      prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValueOnce({
        id: 'prov-1', status: 'FAILED_RETRYABLE', billingAccountId: null,
      });
      prisma.enterpriseOnboardingApplication.updateMany.mockResolvedValueOnce({ count: 1 });
      prisma.enterpriseAccountProvisioning.findFirst.mockResolvedValue(null);

      await service.reviewEnterpriseVerification('v1', { action: 'approve', operatorId: 'op-1' });

      // CAS 仍然要跑（补偿态是合法的重入），但事件不能再写一条。
      expect(prisma.enterpriseOnboardingApplication.updateMany).toHaveBeenCalled();
      expect(prisma.userVerificationEvent.create).not.toHaveBeenCalled();
      expect(enterpriseProvisioning.resetProvisioningForReentry).toHaveBeenCalledTimes(1);
    });
  });

  it('stale reject：CAS 带精确期望状态，命中 0 行 ⇒ 冲突退出且不写事件', async () => {
    // ⚠️ 只判「未释放」不够：另一请求先把它改成 APPROVED 后，stale reject 仍能改回 REJECTED。
    // 所以 CAS 必须带**本次读到的**精确 reviewStatus。
    const { service, prisma } = buildService('logto');
    prisma.userVerification.findUnique
      .mockResolvedValueOnce({
        id: 'v1', userId: 'user-1', type: 'ENTERPRISE', status: 'VERIFIED', releasedAt: null,
      })
      // 事务内复查（仍未释放）。
      .mockResolvedValueOnce({ releasedAt: null });
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      id: 'app-a', reviewStatus: 'PENDING_REVIEW', rejectCategory: null,
    });
    prisma.enterpriseOnboardingApplication.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.reviewEnterpriseVerification('v1', {
        action: 'reject', operatorId: 'op-1', rejectCategory: 'enterprise_info',
      }),
    ).rejects.toMatchObject({ response: { code: 'enterprise_review_state_conflict' } });

    expect(prisma.enterpriseOnboardingApplication.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ reviewStatus: 'PENDING_REVIEW' }),
      }),
    );
    expect(prisma.userVerificationEvent.create).not.toHaveBeenCalled();
  });
  it('管理详情：主体已释放后企业名/USCC/hasLicense 照旧可读，actionable=false', async () => {
    const { service, prisma } = buildService('logto');
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValueOnce({
      id: 'app-a', applicationNo: 'EVR-1', verificationId: 'v1', userId: 'user-1',
      reviewStatus: 'REJECTED', paymentAmount: '0.10', paymentProofFileId: 'f-proof',
    });
    // 软释放：行还在，企业资料照旧可读 —— 这就是不再需要快照的原因。
    prisma.userVerification.findUnique.mockResolvedValueOnce({
      id: 'v1', enterpriseName: '甲方公司', uscc: '91110000AAAAAAAAAA',
      licenseObjectKey: 'license/a.jpg',
      releasedAt: new Date('2026-08-28T06:00:00.000Z'),
      releaseReason: 'enterprise_owner_transfer',
    });
    prisma.enterpriseAccountProvisioning.findUnique.mockResolvedValueOnce(null);

    const detail = await service.getEnterpriseOnboardingApplication('app-a') as Record<string, unknown>;
    expect(detail).toMatchObject({
      enterpriseName: '甲方公司',
      uscc: '91110000AAAAAAAAAA',
      hasLicense: true,
      actionable: false,
      releaseReason: 'enterprise_owner_transfer',
    });
    expect(detail.paymentAmount).toBe('0.10');
    expect(detail.hasPaymentProof).toBe(true);
  });

});
