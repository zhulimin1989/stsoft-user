import {
  EnterpriseFinalError,
  EnterpriseProvisioningOutboxService,
  EnterpriseSubjectInvariantError,
} from './enterprise-provisioning-outbox.service';

/**
 * outbox 消费点的终态语义。
 *
 * ⚠️ 这个文件是评审用**变异**逼出来的：把 `recordFailed` 里
 * `const finalFailure = err instanceof EnterpriseFinalError;` 改成 `= false`，
 * 全仓 81/81 用例照旧全绿 —— 也就是说「主体不变量错误是终态、迟到的 outbox 任务必须立刻
 * EXHAUSTED」这整套设计在消费点上**一条断言都没有**，一行翻转即静默失效：
 * 迟到任务会一路退避烧到 maxAttempts（白耗重试配额 + 告警噪音），
 * 而 provisioning 在此期间被 settleExhaustedProvisioning 写成 FAILED_FINAL 的时机也被推迟。
 */
function build(opts: { runProvision: () => Promise<unknown> }) {
  const job = {
    id: 'job-1',
    step: 'enterprise_account_provision',
    status: 'PENDING',
    attempts: 0,
    maxAttempts: 24,
    lockedAt: null,
    claimedBy: null,
    lastError: null,
    nextRunAt: new Date('2020-01-01T00:00:00.000Z'),
    payload: {
      userId: 'u1',
      verificationId: 'v1',
      enterpriseName: 'X',
      uscc: '91110000AAAAAAAAAA',
      verifiedAt: '2026-08-01T00:00:00.000Z',
    },
  };
  const outbox = {
    findUnique: jest.fn().mockResolvedValue(job),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    update: jest.fn().mockImplementation(async ({ data }: any) => ({ ...job, ...data })),
  };
  const provisioning = { updateMany: jest.fn().mockResolvedValue({ count: 1 }) };
  const prisma = {
    onboardingProvisioningOutbox: outbox,
    enterpriseAccountProvisioning: provisioning,
    $transaction: jest.fn(async (fn: any) => fn({
      onboardingProvisioningOutbox: outbox,
      enterpriseAccountProvisioning: provisioning,
    })),
  };
  const moduleRef = {
    get: jest.fn().mockReturnValue({ runProvision: opts.runProvision }),
  };
  const service = new EnterpriseProvisioningOutboxService(
    prisma as never,
    moduleRef as never,
  );
  return { service, outbox, provisioning };
}

describe('EnterpriseProvisioningOutboxService 终态语义', () => {
  afterEach(() => jest.clearAllMocks());

  it.each([
    ['enterprise_provision_subject_released'],
    ['enterprise_provision_subject_reassigned'],
    ['enterprise_provision_subject_missing'],
    ['enterprise_provision_not_approved'],
  ])('迟到任务撞主体不变量闸门（%s）⇒ 立刻 EXHAUSTED，attempts 只 +1，不回 PENDING', async (code) => {
    const { service, outbox } = build({
      runProvision: () => Promise.reject(new EnterpriseSubjectInvariantError(code)),
    });

    await service.processOne('job-1');

    const written = outbox.update.mock.calls.at(-1)?.[0]?.data;
    expect(written).toMatchObject({
      status: 'EXHAUSTED',
      attempts: 1,
      lastError: code,
    });
    // 关键：不得回排。回排就意味着要一路退避烧到 maxAttempts。
    expect(written.status).not.toBe('PENDING');
    expect(written.processedAt).toBeInstanceOf(Date);
  });

  it('FAILED_FINAL 类错误同样立刻 EXHAUSTED（基类语义没被子类破坏）', async () => {
    const { service, outbox } = build({
      runProvision: () => Promise.reject(new EnterpriseFinalError('provisioning final failure')),
    });
    await service.processOne('job-1');
    expect(outbox.update.mock.calls.at(-1)?.[0]?.data).toMatchObject({
      status: 'EXHAUSTED',
      attempts: 1,
    });
  });

  it('普通可重试错误仍然回排 PENDING 并退避（不要把终态判定扩大化）', async () => {
    const { service, outbox } = build({
      runProvision: () => Promise.reject(new Error('ECONNRESET')),
    });
    await service.processOne('job-1');
    const written = outbox.update.mock.calls.at(-1)?.[0]?.data;
    expect(written).toMatchObject({ status: 'PENDING', attempts: 1 });
    // 退避时间必须落在未来，否则等于不退避。
    expect((written.nextRunAt as Date).getTime()).toBeGreaterThan(Date.now());
    expect(written.processedAt).toBeNull();
  });

  it('EnterpriseSubjectInvariantError 必须是 EnterpriseFinalError 的子类（outbox 的唯一判据）', () => {
    expect(new EnterpriseSubjectInvariantError('x')).toBeInstanceOf(EnterpriseFinalError);
  });
});
