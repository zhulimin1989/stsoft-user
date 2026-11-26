import { HttpException } from '@nestjs/common';
import { EnterpriseProvisioningService } from './enterprise-provisioning.service';
import {
  EnterpriseFinalError,
  EnterpriseSubjectInvariantError,
} from './enterprise-provisioning-outbox.service';

/**
 * 冲突码判定：优先读 billing 结构化 code（HttpException.getResponse().code）→ FAILED_FINAL；
 * 无结构化 code 时按 message 兜底并 warn；既无 code 又不匹配 → FAILED_RETRYABLE（可重试）。
 */
function build() {
  const provisioning = {
    upsert: jest.fn().mockResolvedValue({}),
    update: jest.fn().mockResolvedValue({}),
    // 议题二批一：状态写点全部改为条件 CAS（updateMany + count 断言），
    // 普通 worker 不得把 provisioning 迁出 VOIDING/VOIDED。
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    findUnique: jest.fn().mockResolvedValue(null),
  };
  const txUserUpdate = jest.fn().mockResolvedValue({});
  // markActive 落 ACTIVE 之前会在**事务内**再复查一次主体不变量，所以 tx 桩必须有这两张表。
  const userVerification = {
    findUnique: jest.fn().mockResolvedValue({ userId: 'u1', releasedAt: null }),
  };
  const enterpriseOnboardingApplication = {
    findUnique: jest.fn().mockResolvedValue({ reviewStatus: 'APPROVED' }),
  };
  // 转发到根 mock：实现与 mockResolvedValueOnce 队列共用，但调用记在这一份上。
  const txUserVerification = {
    findUnique: jest.fn((...args: unknown[]) => (userVerification.findUnique as any)(...args)),
  };
  const txQueryRaw = jest.fn().mockResolvedValue([]);
  const txApplication = {
    findUnique: jest.fn(
      (...args: unknown[]) => (enterpriseOnboardingApplication.findUnique as any)(...args),
    ),
  };
  const prisma = {
    enterpriseAccountProvisioning: provisioning,
    user: { findUnique: jest.fn().mockResolvedValue({ id: 'u1', email: null }) },
    userVerificationEvent: { create: jest.fn().mockResolvedValue({}) },
    // runProvision 开头的主体不变量闸门（已释放/已改挂/未 APPROVED 一律不得开通）。
    userVerification,
    enterpriseOnboardingApplication,
    tenant: {},
    tenantMember: {},
    $transaction: jest.fn(async (fn: any) =>
      typeof fn === 'function'
        ? fn({
            tenant: {
              upsert: jest.fn().mockResolvedValue({
                id: 't1',
                name: 'X',
                slug: 'enterprise-v1',
                status: 'active',
                ownerUserId: 'u1',
              }),
              update: jest.fn().mockResolvedValue({}),
            },
            tenantMember: { upsert: jest.fn().mockResolvedValue({}) },
            enterpriseAccountProvisioning: provisioning,
            userIdentityState: { upsert: jest.fn().mockResolvedValue({}) },
            user: { update: txUserUpdate },
            // ⚠️ 事务句柄上的这两份是**独立的 jest.fn**（转发到根 mock，共享实现与队列）。
            // 不这么做就测不出 markActive 的复查是否真在事务内：评审实测把 tx.* 改成
            // this.prisma.* 后 16/16 全绿。
            userVerification: txUserVerification,
            enterpriseOnboardingApplication: txApplication,
            // markActive 先取 users 行锁（与转让/提交/审核同一把）。
            $queryRaw: txQueryRaw,
          })
        : undefined,
    ),
  };
  const billingProvisioning = { mirrorWorkspace: jest.fn().mockResolvedValue({}) };
  const billingEnterprise = {
    createEnterpriseAccount: jest.fn(),
    upsertEnterpriseAccountOwnerMember: jest.fn().mockResolvedValue({}),
    attachEnterpriseTenant: jest.fn().mockResolvedValue({}),
  };
  const outbox = { enqueue: jest.fn().mockResolvedValue({}) };
  const service = new EnterpriseProvisioningService(
    prisma as any,
    billingProvisioning as any,
    billingEnterprise as any,
    outbox as any,
  );
  return {
    service, prisma, billingEnterprise, provisioning, txUserUpdate, outbox,
    userVerification, enterpriseOnboardingApplication,
    txUserVerification, txApplication, txQueryRaw,
  };
}

const payload = {
  userId: 'u1',
  verificationId: 'v1',
  enterpriseName: '北京示例科技有限公司',
  uscc: '91110108MA00XXXXXX',
  verifiedAt: new Date().toISOString(),
};

// 议题二批一后，状态写点从 update 改为条件 CAS（updateMany）；两者都要看，
// 且按调用顺序取"最后一次写入的状态"，测试意图不变。
function lastStatus(provisioning: { update: jest.Mock; updateMany?: jest.Mock }): string | undefined {
  const all = [
    ...provisioning.update.mock.calls,
    ...(provisioning.updateMany?.mock.calls ?? []),
  ];
  for (let i = all.length - 1; i >= 0; i--) {
    const s = all[i][0]?.data?.status;
    if (typeof s === 'string') return s;
  }
  return undefined;
}

describe('EnterpriseProvisioningService 冲突码判定', () => {
  afterEach(() => jest.clearAllMocks());

  it('ACTIVE 后不改当前 tenant，账号切换由用户显式触发', async () => {
    const { service, billingEnterprise, txUserUpdate } = build();
    billingEnterprise.createEnterpriseAccount.mockResolvedValue({ id: 'a1' });

    await expect(service.runProvision(payload)).resolves.toBe('ACTIVE');

    expect(txUserUpdate).not.toHaveBeenCalled();
  });

  it('结构化 code=enterprise_uscc_conflict → FAILED_FINAL（不重试）', async () => {
    const { service, billingEnterprise, provisioning } = build();
    billingEnterprise.createEnterpriseAccount.mockRejectedValue(
      new HttpException({ code: 'enterprise_uscc_conflict', message: '冲突' }, 409),
    );
    const status = await service.runProvision(payload);
    expect(status).toBe('FAILED_FINAL');
    expect(lastStatus(provisioning)).toBe('FAILED_FINAL');
  });

  it('结构化 code=tenant_attach_conflict（attach 阶段）→ FAILED_FINAL', async () => {
    const { service, billingEnterprise } = build();
    billingEnterprise.createEnterpriseAccount.mockResolvedValue({ id: 'a1' });
    billingEnterprise.attachEnterpriseTenant.mockRejectedValue(
      new HttpException({ code: 'tenant_attach_conflict', message: '已挂他 account' }, 409),
    );
    expect(await service.runProvision(payload)).toBe('FAILED_FINAL');
  });

  it('无结构化 code、message 含冲突码 → 兜底判 FAILED_FINAL 并 warn', async () => {
    const { service, billingEnterprise } = build();
    const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
    billingEnterprise.createEnterpriseAccount.mockRejectedValue(
      new HttpException('enterprise_uscc_conflict 之类的裸串', 409),
    );
    expect(await service.runProvision(payload)).toBe('FAILED_FINAL');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('未返回结构化 code'));
  });

  it('无 code 且非冲突（普通 5xx/网络错）→ FAILED_RETRYABLE（可重试，不空烧终态）', async () => {
    const { service, billingEnterprise } = build();
    billingEnterprise.createEnterpriseAccount.mockRejectedValue(new Error('ECONNRESET'));
    expect(await service.runProvision(payload)).toBe('FAILED_RETRYABLE');
  });
});

describe('EnterpriseProvisioningService markActive 落地前的事务内复查', () => {
  afterEach(() => jest.clearAllMocks());

  // ⚠️ 入口闸门只在 runProvision 开头跑一次，之后是几秒的 billing 网络调用。这期间
  // 企业管理员转让 / 运营驳回都可能完成 —— 少了这道复查就会产出
  // 「审核单 REJECTED，却 provisioning=ACTIVE + identity=ENTERPRISE」的矛盾终态。
  it.each([
    ['主体在建账期间被释放（企业已转让）', () => ({
      verification: { userId: 'u1', releasedAt: new Date('2026-08-28T06:00:00.000Z') },
      application: { reviewStatus: 'APPROVED' },
    })],
    ['主体在建账期间被改挂给别人', () => ({
      verification: { userId: 'someone-else', releasedAt: null },
      application: { reviewStatus: 'APPROVED' },
    })],
    ['审核单在建账期间被驳回', () => ({
      verification: { userId: 'u1', releasedAt: null },
      application: { reviewStatus: 'REJECTED' },
    })],
  ])('%s ⇒ 不得落 ACTIVE', async (_label, mk) => {
    const { service, billingEnterprise, provisioning, userVerification,
      enterpriseOnboardingApplication } = build();
    billingEnterprise.createEnterpriseAccount.mockResolvedValue({ id: 'a1' });
    const { verification, application } = mk();
    // 入口闸门那次读放行；事务内那次读返回已变化的状态。
    userVerification.findUnique
      .mockResolvedValueOnce({ userId: 'u1', releasedAt: null })
      .mockResolvedValue(verification);
    enterpriseOnboardingApplication.findUnique
      .mockResolvedValueOnce({ reviewStatus: 'APPROVED' })
      .mockResolvedValue(application);

    // 复查失败会抛错；关键是**没有任何一次 update 把 status 写成 ACTIVE**。
    await service.runProvision(payload).catch(() => undefined);
    // 合并批一后状态写点是条件 CAS（updateMany）；两者都看，避免断言空转。
    const wroteActive = [
      ...provisioning.update.mock.calls,
      ...provisioning.updateMany.mock.calls,
    ]
      .some((call: any[]) => call[0]?.data?.status === 'ACTIVE');
    expect(wroteActive).toBe(false);
  });

  it('复查全部通过 ⇒ 正常落 ACTIVE；且复查与行锁都发生在事务句柄上', async () => {
    const { service, billingEnterprise, provisioning, txUserVerification, txApplication,
      txQueryRaw } = build();
    billingEnterprise.createEnterpriseAccount.mockResolvedValue({ id: 'a1' });
    await expect(service.runProvision(payload)).resolves.toBe('ACTIVE');
    // ⚠️ 这三条断言就是「复查必须在事务内」的全部保证（评审 P1）。
    expect(txUserVerification.findUnique).toHaveBeenCalled();
    expect(txApplication.findUnique).toHaveBeenCalled();
    const lockSql = txQueryRaw.mock.calls
      .map((call: any[]) => (call[0]?.strings ?? call[0]?.sql ?? []).join(' '))
      .join(' | ');
    expect(lockSql).toContain('FROM users');
    expect(lockSql).toContain('FOR UPDATE');
    expect([
      ...provisioning.update.mock.calls,
      ...provisioning.updateMany.mock.calls,
    ].some(
      (call: any[]) => call[0]?.data?.status === 'ACTIVE',
    )).toBe(true);
  });
});

describe('EnterpriseProvisioningService 主体不变量错误的终态语义', () => {
  afterEach(() => jest.clearAllMocks());

  // ⚠️ 判据必须是**类型**：原先用 err.message 字符串比对，把四条常量删到只剩一条，
  // 111 条用例照旧全绿 —— 另外三条对测试完全不可见。
  // 而且必须继承 EnterpriseFinalError：那是 outbox 判「立刻 EXHAUSTED」的唯一判据
  // （`err instanceof EnterpriseFinalError`），不继承就会一路退避烧到 maxAttempts，
  // 与「不入 outbox」的注释正相反 —— 因为迟到的 outbox 任务走的不是同步路径。
  it.each([
    ['主体不存在', () => ({ verification: null, application: { reviewStatus: 'APPROVED' } })],
    ['主体已释放', () => ({
      verification: { userId: 'u1', releasedAt: new Date('2026-08-28T06:00:00.000Z') },
      application: { reviewStatus: 'APPROVED' },
    })],
    ['主体已改挂给别人', () => ({
      verification: { userId: 'someone-else', releasedAt: null },
      application: { reviewStatus: 'APPROVED' },
    })],
    ['审核单未通过', () => ({
      verification: { userId: 'u1', releasedAt: null },
      application: { reviewStatus: 'REJECTED' },
    })],
  ])('%s ⇒ 抛 EnterpriseSubjectInvariantError（且是 EnterpriseFinalError 的子类）',
    async (_label, mk) => {
      const { service, userVerification, enterpriseOnboardingApplication, outbox } = build();
      const { verification, application } = mk();
      userVerification.findUnique.mockResolvedValue(verification);
      enterpriseOnboardingApplication.findUnique.mockResolvedValue(application);

      const err = await service.startProvisioning(payload).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(EnterpriseSubjectInvariantError);
      expect(err).toBeInstanceOf(EnterpriseFinalError);
      // 同步路径同样不得入 outbox。
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });
});

describe('EnterpriseProvisioningService startProvisioning 闸门前置', () => {
  afterEach(() => jest.clearAllMocks());

  it('主体已释放 ⇒ 连 provisioning 行/事件/outbox 任务都不产生', async () => {
    // ⚠️ 闸门若在 upsert 之后，会为一条已死主体留下 PENDING 幽灵行，
    // 那条行会让目标用户在转让守卫里被永久判为「已有企业主体」。
    const { service, provisioning, prisma, outbox, userVerification } = build();
    userVerification.findUnique.mockResolvedValue({
      userId: 'u1', releasedAt: new Date('2026-08-28T06:00:00.000Z'),
    });

    await expect(service.startProvisioning(payload))
      .rejects.toThrow('enterprise_provision_subject_released');

    expect(provisioning.upsert).not.toHaveBeenCalled();
    expect(provisioning.update).not.toHaveBeenCalled();
    expect(prisma.userVerificationEvent.create).not.toHaveBeenCalled();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('主体不变量类错误是终态：不入 outbox（否则一路烧到 EXHAUSTED）', async () => {
    const { service, outbox, userVerification } = build();
    // 入口闸门放行，runProvision 里那次读判定已改挂。
    userVerification.findUnique
      .mockResolvedValueOnce({ userId: 'u1', releasedAt: null })
      .mockResolvedValue({ userId: 'someone-else', releasedAt: null });

    await expect(service.startProvisioning(payload))
      .rejects.toThrow('enterprise_provision_subject_reassigned');
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('普通网络错仍按可重试入 outbox（不要把终态判定扩大化）', async () => {
    const { service, outbox, billingEnterprise } = build();
    billingEnterprise.createEnterpriseAccount.mockRejectedValue(new Error('ECONNRESET'));
    await expect(service.startProvisioning(payload)).resolves.toBe('FAILED_RETRYABLE');
    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
  });
});

describe('EnterpriseProvisioningService 主体不变量闸门', () => {
  // 企业管理员转让会把目标成员那条已死实名标记为已释放。软释放之后**行还在**，
  // 若 runProvision 不校验，已领取的 outbox 任务或被重放的旧 payload 能把它完整开通一遍，
  // 甚至把 UserIdentityState 写回 ENTERPRISE。
  it.each([
    ['已释放', { userId: 'u1', releasedAt: new Date('2026-08-28T06:00:00.000Z') }, null,
      'enterprise_provision_subject_released'],
    ['实名已改挂给别人（转让搬入）', { userId: 'someone-else', releasedAt: null }, null,
      'enterprise_provision_subject_reassigned'],
    ['实名不存在', null, null, 'enterprise_provision_subject_missing'],
    ['审核单已不是 APPROVED', { userId: 'u1', releasedAt: null },
      { reviewStatus: 'REJECTED' }, 'enterprise_provision_not_approved'],
  ])('%s ⇒ runProvision 直接拒绝，不得改任何状态', async (
    _label, verificationRow, applicationRow, expected,
  ) => {
    const { service, prisma } = build();
    prisma.userVerification.findUnique.mockResolvedValue(verificationRow);
    prisma.enterpriseOnboardingApplication.findUnique.mockResolvedValue(
      applicationRow ?? { reviewStatus: 'APPROVED' },
    );

    await expect(service.runProvision(payload)).rejects.toThrow(expected as string);
    // 关键：闸门必须在任何写入之前 —— 连 PROVISIONING 都不能置。
    expect(prisma.enterpriseAccountProvisioning.update).not.toHaveBeenCalled();
  });
});
