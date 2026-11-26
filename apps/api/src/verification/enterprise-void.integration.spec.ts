import { PrismaClient } from '@prisma/client';
import { VerificationService } from './verification.service';

/**
 * 议题二批一「作废退回 / 继续作废」编排的**真 PostgreSQL** 集成测试。
 *
 * 为什么必须用真库：这套东西的全部内容就是**状态机 + 条件 CAS + 执行权租约**——
 *   · 状态跃迁靠 `$executeRaw` 的 WHERE 条件（mock 里 `$executeRaw` 恒返回 1，等于没测）；
 *   · 租约接管靠 `now() - interval` 与数据库时钟（mock 里时间是假的）；
 *   · owner fencing 靠 `void_exec_owner = $token` 的 CAS（mock 的 updateMany 恒返回 count:1，
 *     所以「命中 0 行」这条分支在单测里**一次都没被执行过**）。
 * 评审的结论是「void 编排零测试」，这个文件补的就是这一块。
 *
 * billing 侧是独立服务，这里 mock 它的 HTTP 客户端 —— 但**状态全部落真库**，
 * 断言也全部读真库。这样既覆盖了跨仓失败注入（403/502），又不需要起 billing。
 *
 * 需要 USER_DB_TEST_URL；CI 上缺它直接失败（见 enterprise-transfer.integration.spec.ts 的同款判据）。
 */
const DB_URL = process.env.USER_DB_TEST_URL;
if (!DB_URL && process.env.CI) {
  throw new Error(
    'CI 上必须提供 USER_DB_TEST_URL：批一 void 编排的状态机/CAS/租约只有真库能验证。',
  );
}
const d = DB_URL ? describe : describe.skip;

const IDS = {
  user: 'vint-user-1',
  verif: 'vint-verif-1',
  app: 'vint-app-1',
  prov: 'vint-prov-1',
};

function httpError(status: number) {
  const err: Error & { status?: number } = new Error(`billing responded ${status}`);
  err.status = status;
  return err;
}

d('批一 void 编排（真实 PostgreSQL）', () => {
  let prisma: PrismaClient;
  let service: VerificationService;
  let billingEnterprise: {
    voidEnterpriseProvisioning: jest.Mock;
    reconcileEnterpriseProvisioning: jest.Mock;
  };

  const RECONCILE_OK = {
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
  };

  beforeAll(() => {
    const name = new URL(DB_URL as string).pathname.replace(/^\//, '');
    if (!/test/i.test(name)) {
      throw new Error(`USER_DB_TEST_URL 指向的库名不含 test（${name}）：本组会删数据，拒绝执行`);
    }
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
  });

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  async function cleanup(): Promise<void> {
    for (const sql of [
      `DELETE FROM enterprise_account_provisionings WHERE id LIKE 'vint-%'`,
      `DELETE FROM enterprise_onboarding_applications WHERE id LIKE 'vint-%'`,
      `DELETE FROM user_verification_events WHERE user_id LIKE 'vint-%'`,
      `DELETE FROM user_verifications WHERE id LIKE 'vint-%'`,
      `DELETE FROM users WHERE id LIKE 'vint-%'`,
    ]) {
      await prisma.$executeRawUnsafe(sql);
    }
  }

  /** 造出「approve 过、开通失败到 FAILED_FINAL」这个唯一能作废的形态。 */
  async function seedFailedFinal(): Promise<void> {
    await cleanup();
    await prisma.$executeRawUnsafe(
      `INSERT INTO users (id, password, nickname, role, is_active, created_at, updated_at)
       VALUES ($1, 'x', 'VoidCase', 'USER', true, now(), now())`, IDS.user);
    await prisma.$executeRawUnsafe(
      `INSERT INTO user_verifications
         (id, user_id, type, status, enterprise_name, uscc, release_slot, created_at, updated_at)
       VALUES ($1, $2, 'ENTERPRISE', 'VERIFIED', '待作废公司', '91110000CCCCCCCCCC',
               'live', now(), now())`, IDS.verif, IDS.user);
    await prisma.$executeRawUnsafe(
      `INSERT INTO enterprise_onboarding_applications
         (id, application_no, verification_id, user_id, review_status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'APPROVED', now(), now())`,
      IDS.app, 'EVR-VINT-1', IDS.verif, IDS.user);
    await prisma.$executeRawUnsafe(
      `INSERT INTO enterprise_account_provisionings
         (id, user_id, verification_id, status, last_error, created_at, updated_at)
       VALUES ($1, $2, $3, 'FAILED_FINAL', 'enterprise_uscc_conflict', now(), now())`,
      IDS.prov, IDS.user, IDS.verif);
  }

  async function provisioningRow(): Promise<Record<string, unknown>> {
    const rows = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT status, void_exec_owner, void_exec_at FROM enterprise_account_provisionings
        WHERE id = $1`, IDS.prov);
    return rows[0];
  }

  async function reviewStatus(): Promise<string> {
    const rows = await prisma.$queryRawUnsafe<Array<{ review_status: string }>>(
      `SELECT review_status FROM enterprise_onboarding_applications WHERE id = $1`, IDS.app);
    return rows[0].review_status;
  }

  async function eventCount(action: string): Promise<number> {
    const rows = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*)::bigint AS n FROM user_verification_events
        WHERE user_id = $1 AND action = $2`, IDS.user, action);
    return Number(rows[0].n);
  }

  beforeEach(async () => {
    billingEnterprise = {
      voidEnterpriseProvisioning: jest.fn().mockResolvedValue({ accountCount: 0, accounts: [] }),
      reconcileEnterpriseProvisioning: jest.fn().mockResolvedValue(RECONCILE_OK),
    };
    service = new VerificationService(
      prisma as never,
      { get: jest.fn(() => undefined) } as never,
      {} as never,
      { getAuthProvider: jest.fn().mockResolvedValue('logto') } as never,
      {} as never,
      {} as never,
      { startProvisioning: jest.fn(), resetProvisioningForReentry: jest.fn() } as never,
      billingEnterprise as never,
    );
    await seedFailedFinal();
  });

  it('顺序无关：探针拿到 403（billing 未上）⇒ 真库里状态**仍是 FAILED_FINAL**，不留中间态', async () => {
    billingEnterprise.reconcileEnterpriseProvisioning.mockRejectedValue(httpError(403));

    await expect(
      service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-1' }),
    ).rejects.toMatchObject({ response: { code: 'enterprise_void_recycling_unavailable' } });

    const row = await provisioningRow();
    expect(row.status).toBe('FAILED_FINAL');
    expect(row.void_exec_owner).toBeNull();
    expect(billingEnterprise.voidEnterpriseProvisioning).not.toHaveBeenCalled();
  });

  it('滚动窗口：探针通过但写端点 403 ⇒ VOIDING 被 owner CAS 退回 FAILED_FINAL（真库确认）', async () => {
    billingEnterprise.voidEnterpriseProvisioning.mockRejectedValue(httpError(403));

    await expect(
      service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-1' }),
    ).rejects.toMatchObject({ response: { code: 'enterprise_void_recycling_unavailable' } });

    const row = await provisioningRow();
    expect(row.status).toBe('FAILED_FINAL');
    expect(row.void_exec_owner).toBeNull();
    expect(row.void_exec_at).toBeNull();
    // 审核单不得被动（回收没发生）。
    expect(await reviewStatus()).toBe('APPROVED');
  });

  it('「继续作废」的接管路径遇到 403 ⇒ **不得**退回 FAILED_FINAL，只释放租约', async () => {
    // ⚠️ 复核 P1：403/404 只能证明「本次 HTTP 没执行」，不能证明「历史上没执行」。
    // 这个现场就是「上一次已跑完不可逆回收（墓碑已落、tenant 已解绑），只是没走到第④步」。
    // 若照第一次进入 VOIDING 那样回滚，就会造出「资源已释放、状态却说没作废」——
    // 用户重提被墓碑 409 拒且无后台推进器，比留一个 VOIDING 更坏。
    await prisma.$executeRawUnsafe(
      `UPDATE enterprise_account_provisionings
          SET status = 'VOIDING', void_exec_owner = 'previous-owner',
              void_exec_at = now() - interval '10 minutes'
        WHERE id = $1`, IDS.prov);
    billingEnterprise.voidEnterpriseProvisioning.mockRejectedValue(httpError(403));

    await expect(
      service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-2' }),
    ).rejects.toMatchObject({ response: { code: 'enterprise_void_recycling_unavailable' } });

    const row = await provisioningRow();
    // 状态必须仍是 VOIDING（不能退回 FAILED_FINAL）。
    expect(row.status).toBe('VOIDING');
    // 但租约要释放掉，好让下一次点击能立刻重试而不用再等 120s。
    expect(row.void_exec_owner).toBeNull();
    expect(row.void_exec_at).toBeNull();
  });

  it('502 ⇒ **绝不回滚**：状态留在 VOIDING（billing 可能已提交不可逆回收）', async () => {
    billingEnterprise.voidEnterpriseProvisioning.mockRejectedValue(httpError(502));

    await expect(
      service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-1' }),
    ).rejects.toMatchObject({ status: 502 });

    const row = await provisioningRow();
    expect(row.status).toBe('VOIDING');
    // 租约仍握在本次执行者手里，等它过期后才允许接管重放。
    expect(row.void_exec_owner).not.toBeNull();
  });

  it('完整编排：FAILED_FINAL → VOIDING → VOIDED，审核单转 REJECTED，owner 清空，事件恰好一条', async () => {
    await service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-1' });

    const row = await provisioningRow();
    expect(row.status).toBe('VOIDED');
    expect(row.void_exec_owner).toBeNull();
    expect(row.void_exec_at).toBeNull();
    expect(await reviewStatus()).toBe('REJECTED');
    // 审核事件不是幂等写，必须恰好一条。
    expect(await eventCount('REVIEW_REJECTED')).toBe(1);
    expect(billingEnterprise.voidEnterpriseProvisioning).toHaveBeenCalledTimes(1);
  });

  it('重复点击（已 VOIDED）⇒ 幂等成功，且**不重复**调 billing、不重复写事件', async () => {
    await service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-1' });
    billingEnterprise.voidEnterpriseProvisioning.mockClear();

    await expect(
      service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-2' }),
    ).resolves.toBeDefined();

    expect(await eventCount('REVIEW_REJECTED')).toBe(1);
    expect(billingEnterprise.voidEnterpriseProvisioning).not.toHaveBeenCalled();
    expect((await provisioningRow()).status).toBe('VOIDED');
  });

  it('租约仍被活跃持有 ⇒ 409 VOID_IN_PROGRESS，且不重复调 billing（真库租约判定）', async () => {
    // 手工造出「有人正在作废、租约未过期」的现场。
    await prisma.$executeRawUnsafe(
      `UPDATE enterprise_account_provisionings
          SET status = 'VOIDING', void_exec_owner = 'someone-else', void_exec_at = now()
        WHERE id = $1`, IDS.prov);

    await expect(
      service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-2' }),
    ).rejects.toMatchObject({
      response: {
        // 三分支契约是**两层**的：外层统一 enterprise_review_state_conflict，
        // 具体分支放在 data.code（VOID_IN_PROGRESS / VOID_STATE_CHANGED）。
        code: 'enterprise_review_state_conflict',
        data: { code: 'VOID_IN_PROGRESS' },
      },
    });

    expect(billingEnterprise.voidEnterpriseProvisioning).not.toHaveBeenCalled();
    const row = await provisioningRow();
    expect(row.status).toBe('VOIDING');
    // 租约没被抢走。
    expect(row.void_exec_owner).toBe('someone-else');
  });

  it('状态已变（既非 VOIDED 也非 VOIDING）⇒ 409 VOID_STATE_CHANGED（三分支的第三支）', async () => {
    // 例如运营点作废的同时开通重试成功了。
    await prisma.$executeRawUnsafe(
      `UPDATE enterprise_account_provisionings SET status = 'ACTIVE' WHERE id = $1`, IDS.prov);

    await expect(
      service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-2' }),
    ).rejects.toMatchObject({
      response: {
        code: 'enterprise_review_state_conflict',
        data: { code: 'VOID_STATE_CHANGED' },
      },
    });
    expect(billingEnterprise.voidEnterpriseProvisioning).not.toHaveBeenCalled();
    expect((await provisioningRow()).status).toBe('ACTIVE');
  });

  it('租约已过期 ⇒ 可以接管并把编排推完（这是「继续作废」的唯一出口）', async () => {
    await prisma.$executeRawUnsafe(
      `UPDATE enterprise_account_provisionings
          SET status = 'VOIDING', void_exec_owner = 'stale-owner',
              void_exec_at = now() - interval '10 minutes'
        WHERE id = $1`, IDS.prov);

    await service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-3' });

    const row = await provisioningRow();
    expect(row.status).toBe('VOIDED');
    expect(row.void_exec_owner).toBeNull();
    expect(await reviewStatus()).toBe('REJECTED');
  });

  it('真并发双击（租约设为 1ms 让接管必定发生）⇒ 恰好一次成功、审核事件恰好一条', async () => {
    // ⚠️ 这条是**真并发**：两个调用同时打同一行，靠数据库的原子性分出胜负。
    // mock 级单测做不到 —— 那里 $executeRaw 恒返回 1，两个调用都会「成功」。
    //
    // 租约压到 1ms：第二个调用的 claim 必定成功（否则要等 120s 才能接管），
    // 于是两者都进入了执行路径 —— 正是 owner fencing 要处理的形态。
    const fastLease = new VerificationService(
      prisma as never,
      { get: jest.fn((k: string) => (k === 'ENTERPRISE_VOID_EXEC_LEASE_MS' ? '1' : undefined)) } as never,
      {} as never,
      { getAuthProvider: jest.fn().mockResolvedValue('logto') } as never,
      {} as never,
      {} as never,
      { startProvisioning: jest.fn(), resetProvisioningForReentry: jest.fn() } as never,
      billingEnterprise as never,
    );

    const results = await Promise.allSettled([
      fastLease.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-a' }),
      fastLease.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-b' }),
    ]);

    // 终态必须收敛，且审核事件**恰好一条** —— 审核事件不是幂等写，多一条就是伪造历史。
    expect((await provisioningRow()).status).toBe('VOIDED');
    expect(await reviewStatus()).toBe('REJECTED');
    expect(await eventCount('REVIEW_REJECTED')).toBe(1);
    // 至少一个成功；另一个要么幂等成功、要么 409，绝不能两个都写终态。
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
  });

  it('审核单不是 APPROVED（用户已重新提交）⇒ 不进 VOIDING，也不调 billing', async () => {
    // 这是合并评审 P1-M1 的真库版：不加 EXISTS 条件时，这里会先跑完不可逆回收、
    // 再在第④步 CAS 上命中 0 行整笔回滚 ⇒ 状态永久卡 VOIDING。
    await prisma.$executeRawUnsafe(
      `UPDATE enterprise_onboarding_applications SET review_status = 'AWAITING_PAYMENT'
        WHERE id = $1`, IDS.app);

    await expect(
      service.reviewEnterpriseVerification(IDS.verif, { action: 'void', operatorId: 'op-1' }),
    ).rejects.toBeDefined();

    expect((await provisioningRow()).status).toBe('FAILED_FINAL');
    expect(billingEnterprise.voidEnterpriseProvisioning).not.toHaveBeenCalled();
  });
});
