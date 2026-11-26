import { HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { EnterpriseSubjectClaimService } from '../enterprise-subject/enterprise-subject-claim.service';
import { Prisma } from '@prisma/client';
import { EnterpriseAdminError as E } from '@ruidong/shared';
import { EnterpriseAdminCompletionService, EnterpriseExecution } from '../enterprise-admin/enterprise-admin-completion.service';
import { EnterpriseAdminAuditService } from '../enterprise-admin/enterprise-admin-audit.service';
import { EnterpriseAdminRecoveryPolicyService } from '../enterprise-admin/enterprise-admin-recovery-policy.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  BillingEnterpriseAccountClient,
  BillingProvisioningClient,
} from '../billing/billing-provisioning.client';
import {
  EnterpriseProvisioningOutboxService,
  EnterpriseSubjectInvariantError,
} from './enterprise-provisioning-outbox.service';

/** 业务展示状态（6 态，无 VERIFIED，见 M0 §10.1.4）。 */
export type ProvisioningStatus =
  | 'PENDING'
  | 'VERIFYING'
  | 'PROVISIONING'
  | 'ACTIVE'
  | 'FAILED_RETRYABLE'
  | 'FAILED_FINAL'
  // 议题二批一：作废回收的两阶段。VOIDING 是「回收已开始、尚未收敛」的中间态，
  // 它必须有推进入口（「继续作废」），否则会产出无出口的中间态。
  | 'VOIDING'
  | 'VOIDED';

export interface EnterpriseProvisioningPayload {
  userId: string;
  verificationId: string;
  enterpriseName: string;
  uscc: string;
  verifiedAt: string;
}

/**
 * 议题二批一：**普通 worker 不得把 provisioning 迁出 VOIDING/VOIDED**。
 * 可达时序：旧 worker 已完成 attach 后暂停 → void 完成 billing 回收 → 旧 worker 恢复并写 user
 * ACTIVE ⇒ 形成「user ACTIVE / billing suspended」半态。
 * 因此所有状态写点一律改条件 CAS（允许源状态白名单），0 行即抛本错误、立即终止，
 * 且**不得再写 identity/event**。
 */
export class ProvisioningStateFencedError extends Error {
  constructor(readonly verificationId: string, readonly attempted: string) {
    super(`provisioning state fenced: verification=${verificationId} attempted=${attempted}`);
    this.name = 'ProvisioningStateFencedError';
  }
}

const TENANT_ATTACH_CONFLICT = 'tenant_attach_conflict';
const USCC_CONFLICT = 'enterprise_uscc_conflict';
const TENANT_OWNER_MISMATCH = 'enterprise_tenant_owner_mismatch';

/** billing 结构化业务码里的“终态冲突”集合：命中即 FAILED_FINAL（人工处理，不空烧重试）。 */
const FINAL_CONFLICT_CODES: ReadonlySet<string> = new Set([
  USCC_CONFLICT,
  TENANT_ATTACH_CONFLICT,
  TENANT_OWNER_MISMATCH,
]);
// New assisted records keep known lifecycle/Owner conflicts terminal; legacy taxonomy is unchanged.
const ADMIN_FINAL_CODES: ReadonlySet<string> = new Set([
  'enterprise_account_owner_changed', 'enterprise_provisioning_tombstoned',
  'enterprise_account_suspended', 'enterprise_account_quarantined',
  'internal_caller_forbidden',
]);

/**
 * 企业账户开通编排（M0 §8.4/§10.1.5）。
 *
 * 关键不变量：
 *  - 企业实名 VERIFIED ≠ 企业账号已可用；只有 provision 全流程 ACTIVE 后才记录
 *    UserIdentityState.currentType=ENTERPRISE。当前 tenant 由用户通过账号切换显式选择。
 *  - 专用 tenant 创建路径（§8.4.1）：不经 TenantService.createTenant，不修改 User.currentTenantId；
 *    按 verificationId 幂等（重放不建重复 tenant/owner）。
 *  - 同步试一次，失败写 outbox（step=enterprise_account_provision），对齐现有 SUCCEEDED/EXHAUSTED/redrive 语义。
 */
@Injectable()
export class EnterpriseProvisioningService {
  private readonly logger = new Logger(EnterpriseProvisioningService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly billingProvisioning: BillingProvisioningClient,
    private readonly billingEnterprise: BillingEnterpriseAccountClient,
    private readonly outbox: EnterpriseProvisioningOutboxService,
    private readonly subjects?: EnterpriseSubjectClaimService,
    private readonly completion?: EnterpriseAdminCompletionService,
    private readonly adminAudit?: EnterpriseAdminAuditService,
    @Optional() private readonly recoveryPolicy?: EnterpriseAdminRecoveryPolicyService,
  ) {}
  async requiresAssistedRecovery(verificationId: string) { return Boolean(await this.completion?.request(verificationId)); }
  private async rejectAssistedLegacyMutation(verificationId: string) {
    if (await this.requiresAssistedRecovery(verificationId)) throw new HttpException({ code: E.NOT_RETRYABLE, message: '请按原代办记录恢复，不能重置原任务' }, 409);
  }

  /**
   * 实名通过后启动开通：建/更新 provisioning 行 → 同步试一次 → 失败写 outbox。
   * 幂等：verificationId 唯一。
   */
  async startProvisioning(payload: EnterpriseProvisioningPayload): Promise<ProvisioningStatus> {
    await this.rejectAssistedLegacyMutation(payload.verificationId);
    // ⚠️ 闸门必须在**任何写之前**（评审 P1）：否则会为一条已释放/已改挂/未通过的主体留下
    // 一条 provisioning PENDING 行 + 一条事件 + 一个 outbox 任务。那条幽灵行会让目标用户
    // 在转让守卫里被判为「已有企业主体」，从此永久收不到转让 —— 正是本次要消灭的形态。
    await this.assertProvisionable(payload);

    await this.prisma.enterpriseAccountProvisioning.upsert({
      where: { verificationId: payload.verificationId },
      update: {},
      create: {
        userId: payload.userId,
        verificationId: payload.verificationId,
        status: 'PENDING',
      },
    });

    await this.recordEvent(payload.userId, {
      action: 'PROVISION_START',
      toStatus: 'PENDING',
      detail: { licenseFileId: undefined },
    });

    // 同步试一次。
    const status = await this.runProvision(payload).catch((err) => {
      // ⚠️ 主体不变量类错误是**终态**（评审 P1）：重试永远不会成功，
      // 当成 FAILED_RETRYABLE 会一路烧到 EXHAUSTED，白耗重试配额还制造告警噪音。
      // 判据是**类型**而非 message —— 后者删到只剩一条也没有任何用例会红。
      // 同一个类型继承 EnterpriseFinalError，所以迟到的 outbox 任务也会立刻 EXHAUSTED。
      if (err instanceof EnterpriseSubjectInvariantError) throw err;
      this.logger.warn(
        `enterprise provision sync attempt failed verificationId=${payload.verificationId}: ${(err as Error).message}`,
      );
      return 'FAILED_RETRYABLE' as ProvisioningStatus;
    });

    // 未 ACTIVE 且可重试 → 入 outbox 异步补偿（复用现有 outbox 语义）。
    if (status === 'FAILED_RETRYABLE') {
      await this.outbox.enqueue(payload);
    }
    return status;
  }

  /** 建账后 FINAL 残留（owner_mismatch/attach_conflict）需先走运维手册释放 USCC 的错误码。 */
  static readonly PROVISION_RESIDUE = 'enterprise_provision_residue';

  /**
   * 受控重入复位（方案 §3.3 G1 / §4.2）：void 后用户重认证再 approve 时，同一 verificationId 的旧
   * FAILED_* provisioning 不能阻挡新一轮开通。策略：**更新同一 provisioning 行**（不删除重建）为
   * PENDING，清 billingAccountId/lastError/attempts/nextRetryAt，**保留 tenantId**（稳定 enterprise
   * tenant 可复用），并把 enterprise tenant 名同步为最新企业名；再 forceRedrive outbox 到最新 payload。
   *
   * 安全阀：若旧行是 FAILED_FINAL 且已建 billing 账户（billingAccountId 非空 = owner_mismatch/
   * attach_conflict 类"建账后 FINAL"残留），拒绝自动重跑，提示先走 §7.4 runbook 释放 billing 残留。
   * （uscc_conflict 事务已回滚、无 billingAccountId，可安全复位。）
   */
  async resetProvisioningForReentry(payload: EnterpriseProvisioningPayload): Promise<void> {
    await this.rejectAssistedLegacyMutation(payload.verificationId);
    if (this.subjects?.enabled) await this.assertProvisionable(payload);
    const provisioning = await this.prisma.enterpriseAccountProvisioning.findUnique({
      where: { verificationId: payload.verificationId },
    });
    // 无行或已 ACTIVE：交给 startProvisioning 的 upsert 处理，无需复位。
    if (!provisioning || provisioning.status === 'ACTIVE') return;

    if (provisioning.status === 'FAILED_FINAL' && provisioning.billingAccountId) {
      throw new Error(EnterpriseProvisioningService.PROVISION_RESIDUE);
    }

    // 复位只接受明确白名单：**禁止**从 VOIDING/VOIDED 复位
    // （那意味着资源已被回收，复位会让开通链路在已回收的认证上重新跑）。
    const reset = await this.prisma.enterpriseAccountProvisioning.updateMany({
      where: {
        verificationId: payload.verificationId,
        status: { in: ['PENDING', 'VERIFYING', 'FAILED_RETRYABLE', 'FAILED_FINAL'] },
      },
      data: {
        status: 'PENDING',
        billingAccountId: null,
        lastError: null,
        attempts: 0,
        nextRetryAt: null,
      },
    });
    if (reset.count !== 1) {
      throw new ProvisioningStateFencedError(payload.verificationId, 'PENDING(reentry)');
    }

    // 同步既有 enterprise tenant 名为最新企业名（稳定 slug 复用旧 tenant，避免展示/快照漂移）。
    if (provisioning.tenantId) {
      await this.prisma.tenant.updateMany({
        where: { id: provisioning.tenantId },
        data: { name: payload.enterpriseName.slice(0, 120) },
      });
    }

    // 强制重排既有 outbox（可覆盖 SUCCEEDED/EXHAUSTED 旧行），更新为最新 payload。
    await this.outbox.forceRedrive(payload);
  }

  /**
   * 真正的开通编排（幂等，可被 outbox worker 重复调用）：
   * 建/确认 enterprise tenant（专用路径）→ billing mirror → create enterprise account
   * → owner member → attach → 成功切 ACTIVE + UserIdentityState=ENTERPRISE。
   *
   * 个人账号与企业账号并存：企业开通不吸收 owner 个人账务账户，不迁移个人工作区、
   * 余额或未耗尽 grants。用户通过当前 tenant 在个人账号与企业账号之间切换。
   */
  /**
   * 开通前的主体不变量闸门（评审 P1）。
   *
   * runProvision 是所有开通路径的**唯一**执行入口（start / retry / outbox dispatch 都汇到这里，
   * markActive 也只由它内部调用），闸门放这里就能一次覆盖。
   *
   * 迟到任务必须挡住：企业管理员转让会把目标成员那条已死实名标记为已释放；软释放之后
   * **行还在**，若不校验，已领取的 outbox 任务或被重放的旧 payload 能把它完整开通一遍，
   * 甚至把 UserIdentityState 写回 ENTERPRISE。
   */

  private async assertProvisionable(payload: EnterpriseProvisioningPayload): Promise<void> {
    if (this.subjects?.enabled) {
      try { await this.subjects.assertClaim(this.prisma, payload.verificationId, payload.userId, payload.uscc); }
      catch { throw new EnterpriseSubjectInvariantError('enterprise_provision_claim_invalid'); }
    }
    const verification = await this.prisma.userVerification.findUnique({
      where: { id: payload.verificationId },
      select: { userId: true, releasedAt: true },
    });
    if (!verification) throw new EnterpriseSubjectInvariantError('enterprise_provision_subject_missing');
    if (verification.releasedAt) throw new EnterpriseSubjectInvariantError('enterprise_provision_subject_released');
    // 实名已改挂给别人（转让搬入）⇒ 这份 payload 是旧的。
    if (verification.userId !== payload.userId) {
      throw new EnterpriseSubjectInvariantError('enterprise_provision_subject_reassigned');
    }
    const application = await this.prisma.enterpriseOnboardingApplication.findUnique({
      where: { verificationId: payload.verificationId },
      select: { reviewStatus: true },
    });
    // 无审核单是 legacy 合法态（flag 曾为 false 时提交）；有则必须仍是 APPROVED。
    if (application && application.reviewStatus !== 'APPROVED') {
      throw new EnterpriseSubjectInvariantError('enterprise_provision_not_approved');
    }
  }

  async runProvision(payload: EnterpriseProvisioningPayload, execution?: EnterpriseExecution): Promise<ProvisioningStatus> {
    const { userId, verificationId } = payload;
    // ⚠️ 主体不变量闸门在**任何写之前**（本分支）：已释放 / 已改挂 / 未通过审核一律不得开通。
    // 它与下面批一的状态白名单管的是不同东西，两者叠加。
    const admin = await this.completion?.request(verificationId);
    if (admin) {
      if (!execution) throw new EnterpriseSubjectInvariantError('enterprise_admin_outbox_execution_required');
      if (this.recoveryPolicy) {
        const assessed = await this.recoveryPolicy.assess(await this.recoveryPolicy.snapshot(admin.id), true);
        if (assessed.decision.kind === 'UNKNOWN') throw new HttpException({ code: E.BILLING_UNAVAILABLE, message: '开通依赖暂不可用' }, 503);
        if (!['RETRY', 'QUEUED', 'TAKEOVER', 'SETTLE_ACTIVE', 'NONE', 'PROCESSING'].includes(assessed.decision.kind)) throw new EnterpriseSubjectInvariantError('enterprise_admin_recovery_not_safe');
      }
      await this.adminTx(payload, execution, async tx => {});
      const current = await this.prisma.enterpriseAccountProvisioning.findUnique({ where: { verificationId } });
      if (current?.status === 'ACTIVE') {
        const record = await this.completion!.record(admin.id);
        if (record.publicStatus !== 'SUCCEEDED') throw new EnterpriseSubjectInvariantError('enterprise_admin_active_resources_invalid');
        return 'ACTIVE';
      }
    } else await this.assertProvisionable(payload);
    // 只允许从这几个源状态进入开通中；VOIDING/VOIDED 一律拒绝（回收已开始/已完成）。
    await this.setStatus(verificationId, 'PROVISIONING', [
      'PENDING', 'VERIFYING', 'PROVISIONING', 'FAILED_RETRYABLE',
    ], payload, execution);

    // 1) 专用 enterprise tenant（不触发 TenantService mirror）。幂等 slug。
    const tenant = await this.ensureEnterpriseTenant(payload, execution);
    if (admin) await this.adminTx(payload, execution, async tx => {
      const changed = await tx.enterpriseAccountProvisioning.updateMany({ where: { verificationId, status: 'PROVISIONING' }, data: { tenantId: tenant.id } });
      if (!changed.count) throw new EnterpriseSubjectInvariantError('enterprise_admin_provision_state_fenced');
    }); else await this.prisma.enterpriseAccountProvisioning.update({ where: { verificationId }, data: { tenantId: tenant.id } });

    const user = await this.prisma.user.findUnique({ where: { id: userId } });

    // 2) billing mirror（让 billing 侧认得该 tenant/user；不给 enterprise tenant 挂 personal account，
    //    由 billing 侧 workspace-mirror enterprise special-case 保证——本服务只负责调用）。
    try {
      await this.billingProvisioning.mirrorWorkspace({
        user: {
          id: userId,
          email: user?.email ?? null,
          phone: user?.phone ?? null,
          nickname: user?.nickname ?? null,
          isActive: user?.isActive ?? true,
        },
        tenant: {
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          type: 'enterprise',
          status: tenant.status,
          ownerUserId: tenant.ownerUserId,
        },
        membership: { userId, role: 'owner', status: 'active' },
      });
    } catch (err) {
      return this.failRetryable(payload, `billing mirror failed: ${(err as Error).message}`, execution);
    }

    // 3) create enterprise account（幂等键=ent-acct:<verificationId>；同 uscc 冲突→FAILED_FINAL）。
    let accountId: string;
    try {
      const account = await this.billingEnterprise.createEnterpriseAccount({
        userId,
        tenantId: tenant.id,
        verificationId,
        enterpriseName: payload.enterpriseName,
        uscc: payload.uscc,
        verifiedAt: payload.verifiedAt,
        idempotencyKey: `ent-acct:${verificationId}`,
      });
      accountId = account.id;
      if (admin) await this.adminTx(payload, execution, async tx => {
        const changed = await tx.enterpriseAccountProvisioning.updateMany({ where: { verificationId, status: 'PROVISIONING' }, data: { billingAccountId: accountId } });
        if (!changed.count) throw new EnterpriseSubjectInvariantError('enterprise_admin_provision_state_fenced');
      }); else await this.prisma.enterpriseAccountProvisioning.update({ where: { verificationId }, data: { billingAccountId: accountId } });
    } catch (err) {
      const code = this.errorCode(err);
      if (code && (FINAL_CONFLICT_CODES.has(code) || (admin && ADMIN_FINAL_CODES.has(code)))) {
        return this.failFinal(payload, `create enterprise account conflict [${code}]: ${this.errorMessage(err)}`, execution);
      }
      return this.failRetryable(payload, `create enterprise account failed: ${this.errorMessage(err)}`, execution);
    }

    // 4) owner member（幂等；成员必须是认证提交人本人；owner mismatch = 终态需人工）。
    try {
      await this.billingEnterprise.upsertEnterpriseAccountOwnerMember(accountId, {
        userId,
        idempotencyKey: `ent-owner:${verificationId}`,
      });
    } catch (err) {
      const code = this.errorCode(err);
      if (code && (FINAL_CONFLICT_CODES.has(code) || (admin && ADMIN_FINAL_CODES.has(code)))) {
        return this.failFinal(payload, `owner member conflict [${code}]: ${this.errorMessage(err)}`, execution);
      }
      return this.failRetryable(payload, `owner member failed: ${this.errorMessage(err)}`, execution);
    }

    // 5) attach tenant（幂等；挂他 account / owner mismatch → FAILED_FINAL 需人工）。
    try {
      await this.billingEnterprise.attachEnterpriseTenant(accountId, {
        tenantId: tenant.id,
        userId,
        idempotencyKey: `ent-attach:${verificationId}`,
      });
    } catch (err) {
      const code = this.errorCode(err);
      if (code && (FINAL_CONFLICT_CODES.has(code) || (admin && ADMIN_FINAL_CODES.has(code)))) {
        return this.failFinal(payload, `attach tenant conflict [${code}]: ${this.errorMessage(err)}`, execution);
      }
      return this.failRetryable(payload, `attach tenant failed: ${this.errorMessage(err)}`, execution);
    }

    // 6) 成功：切 ACTIVE + UserIdentityState=ENTERPRISE + 事件。
    // 不切 User.currentTenantId：个人账号与企业账号是并存主体，由用户显式切换。
    try { await this.markActive(payload, tenant.id, accountId, execution); }
    catch (error) {
      if (admin && error instanceof ProvisioningStateFencedError) throw new EnterpriseSubjectInvariantError('enterprise_admin_provision_state_fenced');
      if (error instanceof EnterpriseSubjectInvariantError || error instanceof ProvisioningStateFencedError) throw error;
      if (admin) {
        const code = error instanceof HttpException ? (error.getResponse() as { code?: string }).code : null;
        if (code === E.RESOURCE_INCOMPLETE) return this.failFinal(payload, E.RESOURCE_INCOMPLETE, execution);
        if (code === E.BILLING_UNAVAILABLE) return this.failRetryable(payload, E.BILLING_UNAVAILABLE, execution);
      }
      throw error;
    }
    return 'ACTIVE';
  }

  /**
   * 专用 enterprise tenant 创建（§8.4.1）。幂等 slug=`enterprise-<verificationId>`；
   * 不写 currentTenantId、不调 TenantService。owner member 直接落库。
   */
  private async ensureEnterpriseTenant(payload: EnterpriseProvisioningPayload, execution?: EnterpriseExecution) {
    const slug = `enterprise-${payload.verificationId}`;
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const admin = await this.completion?.request(payload.verificationId, tx);
      if (admin) { await this.completion!.lockOwner(tx, payload.userId); await this.completion!.assertWorker(tx, payload, execution); }
      else if (this.subjects?.enabled) {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = ${payload.userId} FOR UPDATE`);
        await this.subjects.assertClaim(tx, payload.verificationId, payload.userId, payload.uscc);
      }
      const tenant = await tx.tenant.upsert({
        where: { slug },
        update: {},
        create: {
          name: payload.enterpriseName.slice(0, 120),
          slug,
          type: 'enterprise',
          ownerUserId: payload.userId,
        },
      });
      if (admin && (tenant.ownerUserId !== payload.userId || tenant.type !== 'enterprise' || tenant.deletedAt || tenant.status !== 'active')) {
        throw new EnterpriseSubjectInvariantError('enterprise_admin_tenant_invalid');
      }
      await tx.tenantMember.upsert({
        where: { tenantId_userId: { tenantId: tenant.id, userId: payload.userId } },
        update: { role: 'owner', status: 'active' },
        create: { tenantId: tenant.id, userId: payload.userId, role: 'owner', status: 'active' },
      });
      // 主体选择在 ACTIVE 后仍由用户显式切换，避免 provisioning 影响当前工作区。
      return tenant;
    });
  }

  private async markActive(
    payload: EnterpriseProvisioningPayload,
    tenantId: string,
    billingAccountId: string,
    execution?: EnterpriseExecution,
  ): Promise<void> {
    const admin = await this.completion?.request(payload.verificationId);
    const proof = admin ? await this.completion!.proof({ verificationId: payload.verificationId, accountId: billingAccountId, tenantId, ownerUserId: payload.userId }, payload.uscc) : null;
    await this.prisma.$transaction(async (tx) => {
      // ⚠️ 复查之前必须先取**与转让/提交/审核同一把** users 行锁（评审 P1）：
      // 没有它，READ COMMITTED 下复查读可能在转让提交**之前**看到 releasedAt=NULL，
      // 随后照旧写 provisioning=ACTIVE + userIdentityState(currentType=ENTERPRISE)，
      // 而两个事务都写同一行 user_identity_states ⇒ 行锁只能串行、不能重验条件 ⇒ 后写者覆盖，
      // 正是这道复查要防的矛盾终态。转让按 id 排序锁两行、这里只锁一行 ⇒ 无死锁环。
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM users
        WHERE id = ${payload.userId}
        FOR UPDATE
      `);
      if (admin) {
        await this.completion!.assertWorker(tx, payload, execution);
        const view = await this.completion!.local(tx, admin);
        if (!this.completion!.completeLocal(view, billingAccountId, true) || view.prov?.billingAccountId !== billingAccountId) throw new EnterpriseSubjectInvariantError('enterprise_admin_user_resources_invalid');
      }
      // ⚠️ 落 ACTIVE 之前必须在**同一事务内**再复查一次主体不变量（评审 P1）：
      // 入口闸门跑完之后是几秒的 billing 网络调用，这期间企业管理员转让 / 运营驳回都可能完成。
      // 少了这一步就可能产出「审核单 REJECTED，却 provisioning=ACTIVE + identity=ENTERPRISE」
      // 这种自相矛盾的终态。
      const live = await tx.userVerification.findUnique({
        where: { id: payload.verificationId },
        select: { userId: true, releasedAt: true },
      });
      if (!live) throw new EnterpriseSubjectInvariantError('enterprise_provision_subject_missing');
      if (live.releasedAt) throw new EnterpriseSubjectInvariantError('enterprise_provision_subject_released');
      if (live.userId !== payload.userId) {
        throw new EnterpriseSubjectInvariantError('enterprise_provision_subject_reassigned');
      }
      if (this.subjects?.enabled) await this.subjects.assertClaim(tx, payload.verificationId, payload.userId, payload.uscc);
      const application = await tx.enterpriseOnboardingApplication.findUnique({
        where: { verificationId: payload.verificationId },
        select: { reviewStatus: true },
      });
      if (application && application.reviewStatus !== 'APPROVED') {
        throw new EnterpriseSubjectInvariantError('enterprise_provision_not_approved');
      }

      // 状态 fencing（批一）：只有仍在 PROVISIONING 才能切 ACTIVE，
      // 否则过期 worker 会把已作废（VOIDING/VOIDED）的记录改回 ACTIVE。
      const affected = await tx.enterpriseAccountProvisioning.updateMany({
        where: { verificationId: payload.verificationId, status: 'PROVISIONING' },
        data: {
          status: 'ACTIVE',
          tenantId,
          billingAccountId,
          lastError: null,
          ...(proof ? { completionVerifiedAt: new Date(), completionProof: this.completion!.receipt(payload, proof) } : {}),
        },
      });
      if (affected.count !== 1) {
        // 0 行 ⇒ 已被作废（VOIDING/VOIDED）或状态已变。**必须在写 identity 之前抛**，
        // 否则会把已回收的认证写成 ENTERPRISE 身份。整笔事务回滚。
        throw new ProvisioningStateFencedError(payload.verificationId, 'ACTIVE');
      }
      await tx.tenant.update({
        where: { id: tenantId },
        data: { billingAccountId },
      });
      await tx.userIdentityState.upsert({
        where: { userId: payload.userId },
        update: {
          currentType: 'ENTERPRISE',
          currentVerificationId: payload.verificationId,
          changedAt: new Date(),
        },
        create: {
          userId: payload.userId,
          currentType: 'ENTERPRISE',
          currentVerificationId: payload.verificationId,
          changedAt: new Date(),
        },
      });
      if (admin) await this.adminAudit!.provisioningStateWithTx(tx, payload.verificationId, this.transition(execution, 'ACTIVE'));
    });
    await this.recordEvent(payload.userId, {
      action: 'PROVISION_ACTIVE',
      toStatus: 'ACTIVE',
    });
    this.logger.log(
      `enterprise account active user=${payload.userId} verificationId=${payload.verificationId} tenant=${tenantId} account=${billingAccountId}`,
    );
  }

  /**
   * 状态迁移一律走**条件 CAS**：`where` 带允许的源状态白名单，0 行即抛
   * `ProvisioningStateFencedError`，调用方必须立即终止（不写 identity/event）。
   */
  private async setStatus(
    verificationId: string,
    status: ProvisioningStatus,
    allowedFrom: readonly string[],
    payload?: EnterpriseProvisioningPayload,
    execution?: EnterpriseExecution,
  ): Promise<void> {
    if (payload && await this.completion?.request(verificationId)) {
      await this.adminTx(payload, execution, async tx => {
        const changed = await tx.enterpriseAccountProvisioning.updateMany({ where: { verificationId, status: { in: [...allowedFrom] } }, data: { status } });
        if (!changed.count) throw new EnterpriseSubjectInvariantError('enterprise_admin_provision_state_fenced');
        await this.adminAudit!.provisioningStateWithTx(tx, verificationId, this.transition(execution, status));
      }); return;
    }
    const affected = await this.prisma.enterpriseAccountProvisioning.updateMany({
      where: { verificationId, status: { in: [...allowedFrom] } },
      data: { status },
    });
    if (affected.count !== 1) {
      // 0 行的唯一可能：状态已不在白名单内（含被作废改成 VOIDING/VOIDED）。
      throw new ProvisioningStateFencedError(verificationId, status);
    }
  }

  private async failRetryable(
    payload: EnterpriseProvisioningPayload,
    reason: string,
    execution?: EnterpriseExecution,
  ): Promise<ProvisioningStatus> {
    if (await this.completion?.request(payload.verificationId)) {
      const safe = Object.values(E).includes(reason as typeof E[keyof typeof E]) ? reason : (reason.includes('conflict') ? E.RESOURCE_INCOMPLETE : E.BILLING_UNAVAILABLE);
      await this.adminTx(payload, execution, async tx => {
        const changed = await tx.enterpriseAccountProvisioning.updateMany({ where: { verificationId: payload.verificationId, status: { in: ['PENDING', 'VERIFYING', 'PROVISIONING', 'FAILED_RETRYABLE', 'FAILED_FINAL'] } }, data: { status: 'FAILED_RETRYABLE', lastError: safe } });
        if (!changed.count) throw new ProvisioningStateFencedError(payload.verificationId, 'FAILED_RETRYABLE');
        await this.adminAudit!.provisioningStateWithTx(tx, payload.verificationId, this.transition(execution, 'FAILED_RETRYABLE'), safe);
      }); return 'FAILED_RETRYABLE';
    }
    // 只有仍在开通链路中才能写失败态：不得覆盖 VOIDING/VOIDED。
    const affected = await this.prisma.enterpriseAccountProvisioning.updateMany({
      where: {
        verificationId: payload.verificationId,
        status: { in: ['PENDING', 'VERIFYING', 'PROVISIONING', 'FAILED_RETRYABLE'] },
      },
      data: { status: 'FAILED_RETRYABLE', lastError: reason.slice(0, 500) },
    });
    if (affected.count !== 1) {
      throw new ProvisioningStateFencedError(payload.verificationId, 'FAILED_RETRYABLE');
    }
    await this.recordEvent(payload.userId, {
      action: 'PROVISION_FAIL',
      toStatus: 'FAILED_RETRYABLE',
      detail: { errorCode: reason.slice(0, 120) },
    });
    return 'FAILED_RETRYABLE';
  }

  private async failFinal(
    payload: EnterpriseProvisioningPayload,
    reason: string,
    execution?: EnterpriseExecution,
  ): Promise<ProvisioningStatus> {
    if (await this.completion?.request(payload.verificationId)) {
      const safe = Object.values(E).includes(reason as typeof E[keyof typeof E]) ? reason : (reason.includes('conflict') ? E.RESOURCE_INCOMPLETE : E.BILLING_UNAVAILABLE);
      await this.adminTx(payload, execution, async tx => {
        const changed = await tx.enterpriseAccountProvisioning.updateMany({ where: { verificationId: payload.verificationId, status: { in: ['PENDING', 'VERIFYING', 'PROVISIONING', 'FAILED_RETRYABLE', 'FAILED_FINAL'] } }, data: { status: 'FAILED_FINAL', lastError: safe } });
        if (!changed.count) throw new ProvisioningStateFencedError(payload.verificationId, 'FAILED_FINAL');
        await this.adminAudit!.provisioningStateWithTx(tx, payload.verificationId, this.transition(execution, 'FAILED_FINAL'), safe);
      }); return 'FAILED_FINAL';
    }
    // 同上：FAILED_FINAL 也不得覆盖作废两态（作废本身就是从 FAILED_FINAL 出发的）。
    const affected = await this.prisma.enterpriseAccountProvisioning.updateMany({
      where: {
        verificationId: payload.verificationId,
        status: { in: ['PENDING', 'VERIFYING', 'PROVISIONING', 'FAILED_RETRYABLE', 'FAILED_FINAL'] },
      },
      data: { status: 'FAILED_FINAL', lastError: reason.slice(0, 500) },
    });
    if (affected.count !== 1) {
      throw new ProvisioningStateFencedError(payload.verificationId, 'FAILED_FINAL');
    }
    await this.recordEvent(payload.userId, {
      action: 'PROVISION_FAIL',
      toStatus: 'FAILED_FINAL',
      detail: { errorCode: reason.slice(0, 120) },
    });
    return 'FAILED_FINAL';
  }

  private transition(execution: EnterpriseExecution | undefined, state: string) {
    return JSON.stringify([execution?.jobId ?? 'sync', execution?.claimToken ?? 'sync', state]);
  }
  private async adminTx<T>(payload: EnterpriseProvisioningPayload, execution: EnterpriseExecution | undefined, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.prisma.$transaction(async tx => {
      await this.completion!.lockOwner(tx, payload.userId);
      await this.completion!.assertWorker(tx, payload, execution);
      return work(tx);
    });
  }

  private async recordEvent(
    userId: string,
    e: {
      action: string;
      fromStatus?: string;
      toStatus?: string;
      bizCode?: string;
      detail?: Record<string, unknown>;
    },
  ): Promise<void> {
    try {
      await this.prisma.userVerificationEvent.create({
        data: {
          userId,
          type: 'ENTERPRISE',
          action: e.action,
          fromStatus: e.fromStatus ?? null,
          toStatus: e.toStatus ?? null,
          bizCode: e.bizCode ?? null,
          operatorType: 'SYSTEM',
          operatorId: null,
          detail: (e.detail ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
    } catch (err) {
      this.logger.warn(`failed to write verification event user=${userId}: ${(err as Error).message}`);
    }
  }

  /**
   * 解析 billing 错误的业务码。**优先读结构化 `code`**（BillingInternalClient 已把非 2xx body 的
   * {code,message} 透到 HttpException 的 response.code）——billing 侧保证返回结构化 code。
   * 仅当拿不到结构化 code 时，才用 message 子串匹配兜底，且兜底命中冲突码时打 warn（提示 billing 未返回 code）。
   */
  private errorCode(err: unknown): string | null {
    const response = (err as { getResponse?: () => unknown })?.getResponse?.();
    if (response && typeof response === 'object' && 'code' in response) {
      const code = (response as { code?: unknown }).code;
      if (typeof code === 'string' && code) return code;
    }
    // 兜底：结构化 code 缺失时按 message 子串匹配（脆弱，仅防退化，命中即告警）。
    const msg = this.errorMessage(err);
    for (const code of FINAL_CONFLICT_CODES) {
      if (msg.includes(code)) {
        this.logger.warn(
          `billing 未返回结构化 code，按 message 兜底判定为终态冲突 [${code}]；请确认 billing 返回 {code,message}`,
        );
        return code;
      }
    }
    return null;
  }

  private errorMessage(err: unknown): string {
    if (err instanceof Error) return err.message;
    return String(err);
  }
}
