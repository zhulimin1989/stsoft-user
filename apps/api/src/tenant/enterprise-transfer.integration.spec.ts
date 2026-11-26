import { PrismaClient } from '@prisma/client';
import { TenantRepository } from './tenant.repository';

/**
 * 真实 PostgreSQL 集成测试（企业管理员转让 / 让位 / 并发）。
 *
 * ⚠️ 为什么必须用真库而不是 Prisma mock：
 * 本修复的两个核心事实**只在真库里成立**——
 *   ① `user_verifications` 的 UNIQUE(user_id, type, release_slot)：不腾槽位就撞 P2002 回滚。
 *      桩里要靠手写 Set 模拟，一旦模拟得不对，测试就是假绿。
 *   ② 转让与「重新提交 / 重传打款凭证」的竞态：需要**两个独立连接 + 真实行锁**才能证明
 *      锁序与可见性。单连接的桩只能证明「某个 mock 被调用过」，证明不了互斥。
 *
 * 需要 USER_DB_TEST_URL 才运行。本机未设置时整组跳过；
 * 但**在 CI 上缺这个变量会直接失败** —— 唯一键切换与真实行锁只有这一组能验证，
 * 静默 skip 等于让它悄悄失效（评审 P2）。
 */
const DB_URL = process.env.USER_DB_TEST_URL;
if (!DB_URL && process.env.CI) {
  throw new Error(
    'CI 上必须提供 USER_DB_TEST_URL：软释放的唯一键切换与行锁只有本组集成测试能验证，'
    + '静默 skip 会让它悄悄失效。',
  );
}
const describeIfDb = DB_URL ? describe : describe.skip;

/**
 * TRUNCATE 十张表的破坏力足够大，跑之前先确认目标库名带 test —— 防 env 被误指向共享库。
 */
function assertScratchDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!/test/i.test(name)) {
    throw new Error(`USER_DB_TEST_URL 指向的库名不含 test（${name}）：本组会 TRUNCATE 十张表，拒绝执行`);
  }
}

describeIfDb('企业管理员转让（真实 PostgreSQL）', () => {
  let prisma: PrismaClient;
  let repository: TenantRepository;

  const phoneLookup = {
    findUser: jest.fn().mockResolvedValue(null),
    findUserByKey: jest.fn().mockResolvedValue(null),
    keyFor: jest.fn(),
    keyForStoredPhone: jest.fn(),
    inviteData: jest.fn(),
  };

  const IDS = {
    userA: 'it-user-a',
    userB: 'it-user-b',
    tenantEnt: 'it-tenant-ent',
    tenantPersonalA: 'it-tenant-personal-a',
    verifEntA: 'it-verif-ent-a',
    verifEntB: 'it-verif-ent-b',
    verifPersonalB: 'it-verif-personal-b',
    appA: 'it-app-a',
    appB: 'it-app-b',
    licenseFileA: 'it-file-license-a',
    proofFileA: 'it-file-proof-a',
    memberA: 'it-member-a',
    memberB: 'it-member-b',
    provisioningB: 'it-prov-b',
    billingAccount: 'it-billing-ent',
  };

  beforeAll(async () => {
    assertScratchDatabase(DB_URL as string);
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    repository = new TenantRepository(prisma as never, phoneLookup as never);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  /**
   * 只清本组自己造的行（全部以 `it-` 开头），**不再 TRUNCATE 全表**。
   *
   * 换掉 TRUNCATE 的两个理由：
   *   ① jest 默认并行跑测试文件，另一组真库 spec（enterprise-void.integration）在同一个库上，
   *      TRUNCATE 会把它的种子数据从中间抹掉 —— 实测正是这样红了 3 条；
   *   ② TRUNCATE 十张表的破坏力远超本组需要，env 一旦被误指向共享库就是灾难
   *      （库名白名单只是最后一道防线，不该依赖它）。
   */
  async function truncateAll(): Promise<void> {
    for (const sql of [
      `DELETE FROM workspace_mirror_outbox WHERE tenant_id LIKE 'it-%'`,
      `DELETE FROM user_verification_events WHERE user_id LIKE 'it-%'`,
      `DELETE FROM enterprise_verification_files WHERE id LIKE 'it-%'`,
      `DELETE FROM enterprise_onboarding_applications WHERE id LIKE 'it-%'`,
      `DELETE FROM enterprise_account_provisionings WHERE id LIKE 'it-%'`,
      `DELETE FROM user_identity_states WHERE user_id LIKE 'it-%'`,
      `DELETE FROM user_verifications WHERE id LIKE 'it-%'`,
      `DELETE FROM tenant_members WHERE id LIKE 'it-%'`,
      `DELETE FROM tenants WHERE id LIKE 'it-%'`,
      `DELETE FROM users WHERE id LIKE 'it-%'`,
    ]) {
      await prisma.$executeRawUnsafe(sql);
    }
  }

  /**
   * 造出 43 环境实测到的那个形态：
   *   A（尾号 3149）是企业的 active member，其企业认证已被驳回（application=REJECTED），
   *   但 user_verifications 那行仍是 VERIFIED（rejectApplicationCore 从不碰它）。
   *   A 名下还留着营业执照与转账凭证两个文件。
   *   B（尾号 7108）是该企业的 owner。
   */
  async function seedRejectedTargetScenario(): Promise<void> {
    await truncateAll();
    await prisma.user.createMany({
      data: [
        { id: IDS.userB, phone: '13870067108', password: 'x', isActive: true },
        { id: IDS.userA, phone: '13870063149', password: 'x', isActive: true },
      ],
    });
    await prisma.tenant.createMany({
      data: [
        {
          id: IDS.tenantEnt,
          name: '北京一手店食品有限公司',
          type: 'enterprise',
          status: 'active',
          ownerUserId: IDS.userB,
        },
        {
          id: IDS.tenantPersonalA,
          name: '13870063149',
          type: 'personal',
          status: 'active',
          ownerUserId: IDS.userA,
        },
      ],
    });
    await prisma.tenantMember.createMany({
      data: [
        { id: IDS.memberB, tenantId: IDS.tenantEnt, userId: IDS.userB, role: 'owner', status: 'active' },
        { id: IDS.memberA, tenantId: IDS.tenantEnt, userId: IDS.userA, role: 'member', status: 'active' },
      ],
    });
    await prisma.userVerification.createMany({
      data: [
        {
          id: IDS.verifEntB,
          userId: IDS.userB,
          type: 'ENTERPRISE',
          status: 'VERIFIED',
          enterpriseName: '北京一手店食品有限公司',
          uscc: '91110000BBBBBBBBBB',
        },
        { id: IDS.verifPersonalB, userId: IDS.userB, type: 'PERSONAL', status: 'VERIFIED' },
        {
          id: IDS.verifEntA,
          userId: IDS.userA,
          type: 'ENTERPRISE',
          // ⚠️ 驳回后它**仍然是 VERIFIED** —— 这正是旧守卫被误导的地方。
          status: 'VERIFIED',
          enterpriseName: '甲方公司',
          uscc: '91110000AAAAAAAAAA',
          licenseFileId: IDS.licenseFileA,
          licenseObjectKey: 'license/a.jpg',
        },
      ],
    });
    await prisma.enterpriseVerificationFile.createMany({
      data: [
        {
          id: IDS.licenseFileA,
          userId: IDS.userA,
          verificationId: IDS.verifEntA,
          kind: 'license',
          objectKey: 'license/a.jpg',
          status: 'active',
          sha256: 'a'.repeat(64),
          contentType: 'image/jpeg',
          size: 1024,
          originalFilename: 'license-a.jpg',
        },
        {
          id: IDS.proofFileA,
          userId: IDS.userA,
          verificationId: IDS.verifEntA,
          kind: 'payment_proof',
          objectKey: 'proof/a.jpg',
          status: 'active',
          sha256: 'b'.repeat(64),
          contentType: 'image/jpeg',
          size: 2048,
          originalFilename: 'proof-a.jpg',
        },
      ],
    });
    await prisma.enterpriseOnboardingApplication.createMany({
      data: [
        {
          id: IDS.appA,
          applicationNo: 'EVR-20260827-AAAAAA',
          userId: IDS.userA,
          verificationId: IDS.verifEntA,
          reviewStatus: 'REJECTED',
          rejectCategory: 'enterprise_info',
          rejectReason: '企业信息不一致',
          paymentAmount: '0.10',
          paymentProofFileId: IDS.proofFileA,
          reviewedBy: 'op-1',
          reviewedAt: new Date('2026-08-27T02:21:17.528Z'),
        },
        {
          id: IDS.appB,
          applicationNo: 'EVR-20260801-BBBBBB',
          userId: IDS.userB,
          verificationId: IDS.verifEntB,
          reviewStatus: 'APPROVED',
        },
      ],
    });
    await prisma.enterpriseAccountProvisioning.create({
      data: {
        id: IDS.provisioningB,
        userId: IDS.userB,
        verificationId: IDS.verifEntB,
        tenantId: IDS.tenantEnt,
        billingAccountId: IDS.billingAccount,
        status: 'ACTIVE',
      },
    });
    await prisma.userIdentityState.createMany({
      data: [
        { userId: IDS.userB, currentType: 'ENTERPRISE', currentVerificationId: IDS.verifEntB },
        { userId: IDS.userA, currentType: 'PERSONAL' },
      ],
    });
  }

  const buildOutbox = () => ({
    tenantId: IDS.tenantEnt,
    userId: IDS.userA,
    eventType: 'workspace.owner.transferred' as const,
    idempotencyKey: `workspace.owner.transferred:${IDS.tenantEnt}:${IDS.userA}`,
    payload: {},
    maxAttempts: 24,
  });

  const transfer = () => repository.transferEnterpriseOwner({
    tenantId: IDS.tenantEnt,
    previousOwnerUserId: IDS.userB,
    targetMemberId: IDS.memberA,
    buildOutbox,
  });

  it('目标有已驳回的企业认证 ⇒ 转让成功，且不撞 UNIQUE(user_id,type)', async () => {
    await seedRejectedTargetScenario();

    // 旧实现在这里会撞 P2002 回滚（守卫放行之后）。真库才能钉住这一点。
    await expect(transfer()).resolves.toMatchObject({ ok: true });

    // 源企业实名已归目标所有。
    const moved = await prisma.userVerification.findUnique({ where: { id: IDS.verifEntB } });
    expect(moved?.userId).toBe(IDS.userA);
    // 目标那条已死实名行**没有被删**，只是标记释放并腾出槽位 ——
    // 这正是软释放的要点：所有引用它的读路径（审核单/文件/管理视图/执照接口）天然照旧。
    const released = await prisma.userVerification.findUniqueOrThrow({
      where: { id: IDS.verifEntA },
    });
    expect(released.releasedAt).not.toBeNull();
    expect(released.releaseReason).toBe('enterprise_owner_transfer');
    expect(released.releaseSlot).toBe(IDS.verifEntA);
    // 企业名/USCC/执照引用都还在（审计视图不残缺）。
    expect(released.enterpriseName).toBe('甲方公司');
    expect(released.licenseFileId).toBe(IDS.licenseFileA);
    // 活行恰好一条，且是搬入的那条 —— 唯一键语义未被破坏。
    const live = await prisma.userVerification.findMany({
      where: { userId: IDS.userA, type: 'ENTERPRISE', releaseSlot: 'live' },
    });
    expect(live.map((r) => r.id)).toEqual([IDS.verifEntB]);
    // 工作区归属已转移。
    const tenant = await prisma.tenant.findUnique({ where: { id: IDS.tenantEnt } });
    expect(tenant?.ownerUserId).toBe(IDS.userA);
  });

  it('让位完全不改动审核单（软释放后连快照都不需要）', async () => {
    await seedRejectedTargetScenario();
    const before = await prisma.enterpriseOnboardingApplication.findUniqueOrThrow({
      where: { id: IDS.appA },
    });

    await expect(transfer()).resolves.toMatchObject({ ok: true });

    const after = await prisma.enterpriseOnboardingApplication.findUniqueOrThrow({
      where: { id: IDS.appA },
    });
    // 逐字段比对财务/审核原值 —— 这些是 payment_proof 类驳回的真实审计数据。
    expect(after.applicationNo).toBe(before.applicationNo);
    expect(String(after.paymentAmount)).toBe(String(before.paymentAmount));
    expect(after.paymentProofFileId).toBe(before.paymentProofFileId);
    expect(after.rejectReason).toBe(before.rejectReason);
    expect(after.rejectCategory).toBe(before.rejectCategory);
    expect(after.reviewedBy).toBe(before.reviewedBy);
    expect(after.reviewedAt?.toISOString()).toBe(before.reviewedAt?.toISOString());
    expect(after.reviewStatus).toBe('REJECTED');
    // 软释放后审核单**一个字段都不用改** —— 不再需要快照列，审计原值天然完整。
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());

    // 文件行必须原样保留（执照 + 转账凭证都还要能看）。
    const files = await prisma.enterpriseVerificationFile.findMany({
      where: { verificationId: IDS.verifEntA },
      orderBy: { id: 'asc' },
    });
    expect(files.map((f) => [f.id, f.status, f.objectKey])).toEqual([
      [IDS.licenseFileA, 'active', 'license/a.jpg'],
      [IDS.proofFileA, 'active', 'proof/a.jpg'],
    ]);
  });

  // ⚠️ 这是**终态**用例，不是并发证明：转让已完全提交后才跑后半段。
  // 它证明「转让完成后，打款重传的锁内复查会拒绝」这个终态，
  // **不**证明两者真实交叠时的互斥 —— 互斥由下面「生产代码真持锁」那条负责。
  it('终态：转让完成后，打款重传的锁内复查必须拒绝，不得把已死审核单翻回 PENDING_REVIEW', async () => {
    await seedRejectedTargetScenario();
    // 把 A 的驳回改成 payment_proof 类，使「仅重传凭证」在门控上是允许的。
    await prisma.enterpriseOnboardingApplication.update({
      where: { id: IDS.appA },
      data: { rejectCategory: 'payment_proof' },
    });

    // 转让先提交。
    await expect(transfer()).resolves.toMatchObject({ ok: true });

    // 模拟 submitPaymentProof 的写事务：先取同一把 users 行锁，锁内复查。
    const second = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    try {
      const outcome = await second.$transaction(async (tx) => {
        await tx.$queryRawUnsafe('SELECT id FROM users WHERE id = $1 FOR UPDATE', IDS.userA);
        const owned = await tx.userVerification.findUnique({
          where: { id: IDS.verifEntA },
          select: { userId: true, releasedAt: true },
        });
        // 实名行仍在，但已被标记释放 ⇒ 必须拒绝，绝不能更新审核单。
        if (!owned || owned.releasedAt) return 'rejected_subject_released';
        await tx.enterpriseOnboardingApplication.update({
          where: { verificationId: IDS.verifEntA },
          data: { reviewStatus: 'PENDING_REVIEW' },
        });
        return 'updated';
      });
      expect(outcome).toBe('rejected_subject_released');
    } finally {
      await second.$disconnect();
    }

    const app = await prisma.enterpriseOnboardingApplication.findUniqueOrThrow({
      where: { id: IDS.appA },
    });
    expect(app.reviewStatus).toBe('REJECTED');
    const v = await prisma.userVerification.findUniqueOrThrow({ where: { id: IDS.verifEntA } });
    expect(v.releasedAt).not.toBeNull();
  });

  // ⚠️ 同上，这是**终态**用例：先把审核单改成 PENDING_REVIEW，再调转让。
  it('终态：目标主体回到在途后，转让必须被守卫拦住', async () => {
    await seedRejectedTargetScenario();
    // 打款重传先提交：把 A 的驳回单翻回 PENDING_REVIEW。
    await prisma.enterpriseOnboardingApplication.update({
      where: { id: IDS.appA },
      data: { reviewStatus: 'PENDING_REVIEW', rejectCategory: null },
    });

    await expect(transfer()).resolves.toEqual({
      ok: false,
      reason: 'TARGET_HAS_ENTERPRISE_SUBJECT',
    });

    // 拦住之后，一切必须原样：owner 未变、源实名未迁走、目标实名未被删。
    const tenant = await prisma.tenant.findUnique({ where: { id: IDS.tenantEnt } });
    expect(tenant?.ownerUserId).toBe(IDS.userB);
    const source = await prisma.userVerification.findUnique({ where: { id: IDS.verifEntB } });
    expect(source?.userId).toBe(IDS.userB);
    const untouched = await prisma.userVerification.findUniqueOrThrow({
      where: { id: IDS.verifEntA },
    });
    expect(untouched.releasedAt).toBeNull();
    const v = await prisma.userVerification.findUniqueOrThrow({ where: { id: IDS.verifEntA } });
    expect(v.releasedAt).toBeNull();
    expect(v.releaseSlot).toBe('live');
  });

  it('生产代码真持锁：另一连接占住目标 users 行时，生产转让必须被挡住', async () => {
    // ⚠️ 这条才是互斥证明。上一版是我手工发两条 FOR UPDATE —— 那只证明 PostgreSQL 行锁有效，
    // 没让生产代码持锁，把生产里的 users 锁删掉照样通过（真·假绿）。
    // 现在改为：外部连接先占住目标用户的 users 行，然后调用**生产** transferEnterpriseOwner。
    // 若生产路径确实要取这把锁，它就会被挡住（这里用短 lock_timeout 让它快速失败）。
    await seedRejectedTargetScenario();
    const holder = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    let released: () => void = () => undefined;
    const heldUntil = new Promise<void>((resolve) => { released = resolve; });
    // ⚠️ 探针必须持 **FOR KEY SHARE**，不能持 FOR UPDATE。
    //
    // 转让会写 user_verifications / user_identity_states / tenants / tenant_members，
    // 这些表都有指向 users 的外键，写入时 PostgreSQL 会对该 users 行取 **FOR KEY SHARE**。
    // 若探针持 FOR UPDATE，那些 FK 锁就会与它冲突 ⇒ **即使删掉生产里的显式锁，转让照样被挡**，
    // 测试无法区分「生产真的取了锁」与「只是被 FK 锁挡住」（我上一版就栽在这里）。
    //
    // FOR KEY SHARE 只与 FOR UPDATE 冲突、与 FK 的 KEY SHARE 兼容 ⇒
    // 被挡住就只能是因为生产路径显式取了 FOR UPDATE。
    // ⚠️ 探针必须按 **holder 自己的 PID** 判定（评审 P2）：只数 users 表上任意 RowShareLock
    // 会把别的连接（甚至 FK 引发的锁）算进来 ⇒ 探针提前返回、holder 其实还没拿到锁 ⇒
    // 转让顺利跑完 ⇒ outcome='not_blocked' ⇒ 偶发**假失败**。
    let holderPid = 0;
    const holding = holder.$transaction(async (tx) => {
      const pid = await tx.$queryRawUnsafe<Array<{ pid: number }>>(
        'SELECT pg_backend_pid()::int AS pid',
      );
      holderPid = Number(pid[0].pid);
      await tx.$queryRawUnsafe('SELECT id FROM users WHERE id = $1 FOR KEY SHARE', IDS.userA);
      await heldUntil;
    }, { timeout: 30000 });
    // 等锁真的被拿到：FOR KEY SHARE 在表级体现为 RowShareLock（轮询比 sleep 更确定）。
    let acquired = false;
    for (let i = 0; i < 150; i += 1) {
      if (holderPid) {
        const held = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`
          SELECT count(*)::bigint AS n FROM pg_locks l
            JOIN pg_class c ON c.oid = l.relation
           WHERE c.relname = 'users' AND l.mode = 'RowShareLock' AND l.pid = ${holderPid}
             AND l.granted`);
        if (Number(held[0].n) > 0) { acquired = true; break; }
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    // 没拿到锁就没什么可测的了 —— 显式失败，而不是让下面的断言给出误导性的结果。
    expect(acquired).toBe(true);

    // ⚠️ lock_timeout 必须写进**连接串**：Prisma 走连接池，SET 只作用于当次借到的连接，
    // 不保证是生产事务用的那条。这里用专用客户端跑**生产** repository。
    const blocked = new PrismaClient({
      datasources: { db: { url: `${DB_URL}?options=-c%20lock_timeout%3D1500` } },
    });
    const blockedRepo = new TenantRepository(blocked as never, phoneLookup as never);
    let outcome = 'not_blocked';
    try {
      await blockedRepo.transferEnterpriseOwner({
        tenantId: IDS.tenantEnt,
        previousOwnerUserId: IDS.userB,
        targetMemberId: IDS.memberA,
        buildOutbox,
      });
    } catch (err) {
      outcome = /lock timeout|canceling statement/i.test(String((err as Error).message))
        ? 'blocked'
        : `other:${String((err as Error).message).slice(0, 80)}`;
    } finally {
      released();
      await holding.catch(() => undefined);
      await holder.$disconnect();
      await blocked.$disconnect();
    }
    // 若得到 not_blocked，说明生产转让**没有**取目标用户的 users 行锁 ——
    // 那么它与 submit / 打款重传之间的互斥根本不成立。
    expect(outcome).toBe('blocked');

    // 被锁挡住后必须什么都没改。
    const tenant = await prisma.tenant.findUnique({ where: { id: IDS.tenantEnt } });
    expect(tenant?.ownerUserId).toBe(IDS.userB);
    const untouched = await prisma.userVerification.findUniqueOrThrow({
      where: { id: IDS.verifEntA },
    });
    expect(untouched.releasedAt).toBeNull();
  }, 30000);
});
