import {
  Injectable,
  Logger,
  OnModuleInit,
  ForbiddenException,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  HttpException,
  HttpStatus,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnterpriseSubjectClaimService } from '../enterprise-subject/enterprise-subject-claim.service';
import { randomUUID } from 'node:crypto';
import { BillingEnterpriseAccountClient } from '../billing/billing-provisioning.client';
import { createHash, randomBytes } from 'crypto';
import { Prisma, VerificationType, VerificationStatus, AgreementType } from '@prisma/client';
import {
  RECHARGE_AGREEMENT_VERSION,
  REALNAME_CONSENT_VERSION,
  SUBSCRIPTION_AGREEMENT_VERSION,
} from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { VERIFICATION_LIVE_SLOT } from './verification-release-slot';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { AliyunVerifyService } from './aliyun-verify.service';
import { AliyunEnterpriseVerifyProvider } from './aliyun-enterprise-verify.provider';
import { EnterpriseVerificationFileService } from '../enterprise-verify/enterprise-verification-file.service';
import {
  EnterpriseProvisioningService,
  type ProvisioningStatus,
  ProvisioningStateFencedError,
} from './enterprise-provisioning.service';

/** 企业二要素核验错误码（对齐 M0 §10.3）。 */
export const ENTERPRISE_VERIFY_NOT_CONFIGURED = 'enterprise_verify_not_configured';
export const ENTERPRISE_VERIFY_INCONSISTENT = 'enterprise_verify_inconsistent';
export const ENTERPRISE_VERIFY_NOT_FOUND = 'enterprise_verify_not_found';
export const ENTERPRISE_VERIFY_PROVIDER_UNAVAILABLE = 'enterprise_verify_provider_unavailable';
export const ENTERPRISE_VERIFY_PROVIDER_QUOTA_EXHAUSTED =
  'enterprise_verify_provider_quota_exhausted';
export const LICENSE_REQUIRED = 'license_required';
export const ENTERPRISE_PAYMENT_AMOUNT_REQUIRED = 'enterprise_payment_amount_required';
export const PROVISIONING_NOT_RETRYABLE = 'provisioning_not_retryable';
export const PROVISIONING_EXHAUSTED = 'provisioning_exhausted';

/** 企业人工审核相关错误码（方案 §3.1/§4.2）。 */
export const ENTERPRISE_REVIEW_STATE_CONFLICT = 'enterprise_review_state_conflict';
export const ENTERPRISE_APPLICATION_NOT_FOUND = 'enterprise_application_not_found';
export const ENTERPRISE_PAYMENT_PROOF_REQUIRED = 'enterprise_payment_proof_required';
export const ENTERPRISE_PROVISION_RESIDUE = 'enterprise_provision_residue';

/** 审核状态枚举（reviewStatus，方案 §3.1）。 */
export const REVIEW_AWAITING_PAYMENT = 'AWAITING_PAYMENT';
export const REVIEW_PENDING_REVIEW = 'PENDING_REVIEW';
export const REVIEW_APPROVED = 'APPROVED';
export const REVIEW_REJECTED = 'REJECTED';
/** 该审核单的企业主体已被释放（主体已释放（软释放不删行））⇒ 只可读，不可再流转。 */
export const ENTERPRISE_APPLICATION_RELEASED = 'enterprise_application_released';

/**
 * 企业资源回收链路（billing 侧端点）暂不可用。
 *
 * 存在的意义是**消除镜像顺序依赖**：三仓任意顺序上线时，若 user 先上而 billing 的回收端点
 * 还没有，作废退回会以这个码明确失败，而**不会**留下 VOIDING 中间态。
 */
export const ENTERPRISE_VOID_RECYCLING_UNAVAILABLE = 'enterprise_void_recycling_unavailable';

/**
 * 「作废/继续作废」的恢复入口在审核队列里用的筛选状态。
 *
 * 服务端会把它自动拓宽为 `{FAILED_FINAL, VOIDING}` —— 见 listEnterpriseOnboardingApplications
 * 里的说明（拓宽必须在服务端，否则前端传多值会造出新的跨仓上线顺序依赖）。
 */
const VOID_RECOVERY_ENTRY_STATUS = 'FAILED_FINAL';

/** 驳回分类（rejectCategory，方案 §3.1）。 */
export type RejectCategory = 'payment_proof' | 'enterprise_info' | 'provision_conflict';

/** 对公转账账户信息（AWAITING_PAYMENT 引导展示用，来自 env，方案 §6）。 */
export interface CorpTransferInfo {
  accountName: string | null;
  bankName: string | null;
  accountNumber: string | null;
  email: string | null;
  hint: string | null;
}

export type VerificationBadgeStatus = 'VERIFYING' | 'VERIFIED';

/**
 * 企业开通聚合态返回体（GET status / 对外 retry / internal retry 共用，见 M0 §10.2.1）。
 * 人工审核改造后合入 review 维度（reviewStatus 等）与开通维度分开展示（方案 §3.2 G1）。
 * 审核维度字段在 legacy / flag=false（无 application 行）时为 null，前端按 provisioning 维度降级。
 */
export interface EnterpriseAggregateStatus {
  verificationStatus: string;
  provisioningStatus: string;
  verificationBadgeStatus: VerificationBadgeStatus;
  displayStatus: string;
  retryable: boolean;
  tenantId: string | null;
  billingAccountId: string | null;
  lastError: string | null;
  // 旧流程兼容字段：个人/企业账号显式切换后不再驱动自动切 tenant，恒为 false。
  needsTenantSwitch: boolean;
  // review 维度（无审核单时为 null）。
  reviewStatus: string | null;
  rejectCategory: string | null;
  rejectReason: string | null;
  applicationNo: string | null;
  paymentAmount: Prisma.Decimal | null;
  paymentSubmittedAt: Date | null;
  // AWAITING_PAYMENT 时展示对公账户信息（其它态可为 null）。
  corpTransfer: CorpTransferInfo | null;
}

/**
 * 当前企业工作区对普通成员生效的认证状态。只暴露是否由企业管理员维护以及
 * 企业账户是否已完成 ACTIVE provisioning，不返回管理员的认证明细。
 * enterpriseName 取开通主区/认证主体名（非部门工作区名）。
 */
export interface EnterpriseWorkspaceVerificationStatus {
  tenantId: string;
  managedByOwner: true;
  verified: boolean;
  enterpriseName: string | null;
}

export interface EnterpriseVerificationFilePayload {
  body: Buffer;
  contentType: string;
  filename: string;
  size: number;
}

/** 下单被拦截时返回的错误码，前端据此跳转实名引导页。 */
export const REALNAME_REQUIRED = 'REALNAME_REQUIRED';

/** 充值协议未同意 / 版本过期时返回的错误码。 */
export const RECHARGE_AGREEMENT_REQUIRED = 'RECHARGE_AGREEMENT_REQUIRED';

/** 订阅及自动续费协议未同意 / 版本过期时返回的错误码。 */
export const SUBSCRIPTION_AGREEMENT_REQUIRED = 'SUBSCRIPTION_AGREEMENT_REQUIRED';

/** 实名授权同意缺失 / 版本过期时返回的错误码。 */
export const REALNAME_CONSENT_REQUIRED = 'REALNAME_CONSENT_REQUIRED';

/**
 * 实名是否走 fake 直通（REALNAME_FAKE_PASS 开关，仅决定「配置意图」，不含生产兜底）。
 * - 缺省 / 'true'：fake 直通（dev/test 兜底，不阻塞联调）。
 * - 'false'：真实模式，提交经阿里云二要素核验（见 AliyunVerifyService）。
 * 注意：生产环境的 fail-closed 由 resolveRealnameMode / VerificationService.effectiveFakePass 叠加，
 * 不在此函数内——此函数保持纯粹，供两处同源消费。
 */
export function resolveRealnameFakePass(raw: string | undefined): boolean {
  return (raw ?? 'true').trim().toLowerCase() !== 'false';
}

/** 是否生产环境（NODE_ENV / APP_ENV 任一为 production）。 */
export function isProductionEnv(get: (k: string) => string | undefined): boolean {
  return get('NODE_ENV') === 'production' || get('APP_ENV') === 'production';
}

/**
 * 实名生效模式：**生产环境一律 'aliyun'（真实核验，fail-closed）**——即便 REALNAME_FAKE_PASS
 * 漏配/填错（如 '0'、'no'）也绝不静默放行；非生产按 REALNAME_FAKE_PASS。
 * 前端下发口径（auth/config realnameMode）与后端提交校验（VerificationService）须同源消费此函数，
 * 避免「前端以为 fake 不展示同意框、后端却按真实要求 consentVersion」导致提交被拒。
 */
export function resolveRealnameMode(
  fakePassRaw: string | undefined,
  isProduction: boolean,
): 'fake' | 'aliyun' {
  if (isProduction) return 'aliyun';
  return resolveRealnameFakePass(fakePassRaw) ? 'fake' : 'aliyun';
}

/** 姓名脱敏：保留首字，其余以 * 代替。 */
function maskName(name?: string): string | null {
  if (!name) return null;
  if (name.length <= 1) return name;
  return name[0] + '*'.repeat(name.length - 1);
}

/** 证件号脱敏：保留前 4 后 4。 */
function maskIdCard(code?: string): string | null {
  if (!code) return null;
  if (code.length <= 8) return '****';
  return code.slice(0, 4) + '*'.repeat(code.length - 8) + code.slice(-4);
}

/**
 * 实名（主体）认证。权威来源是阿里云二要素核验，本地 UserVerification 表存核验结论 + 脱敏审计。
 * 身份明文不落本地库：个人姓名/证件号脱敏存储，企业名/统一社信码为公开信息可存。
 */
@Injectable()
export class VerificationService implements OnModuleInit {
  private readonly logger = new Logger(VerificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly aliyun: AliyunVerifyService,
    private readonly runtimeConfig: RuntimeConfigService,
    private readonly enterpriseVerify: AliyunEnterpriseVerifyProvider,
    private readonly licenseFiles: EnterpriseVerificationFileService,
    private readonly enterpriseProvisioning: EnterpriseProvisioningService,
    private readonly billingEnterprise: BillingEnterpriseAccountClient,
    private readonly subjects?: EnterpriseSubjectClaimService,
  ) {}

  /**
   * 启动校验（fail-loud）：生产国内版（AUTH_PROVIDER=logto）若解析出 fake 直通，直接 boot 抛错，
   * 逼运维显式 REALNAME_FAKE_PASS=false。即便此处漏判（如 provider 由运行时下发为 logto 而 env 未设），
   * 运行时 effectiveFakePass 在生产仍恒为 false 兜底，绝不静默放行。
   */
  onModuleInit(): void {
    const envRegion = this.config.get<string>('PLATFORM_REGION')?.trim().toLowerCase();
    const looksDomestic =
      envRegion === 'domestic' || envRegion === 'cn' || envRegion === 'china';
    if (
      this.isProduction &&
      looksDomestic &&
      resolveRealnameFakePass(this.config.get<string>('REALNAME_FAKE_PASS'))
    ) {
      throw new Error(
        '生产国内版严禁实名 fake 直通：请设置 REALNAME_FAKE_PASS=false 走阿里云真实核验。',
      );
    }
  }

  /** 是否生产环境。 */
  private get isProduction(): boolean {
    return isProductionEnv((k) => this.config.get<string>(k));
  }

  /**
   * 实名 fake 直通的**生效值**（叠加生产 fail-closed）：生产环境恒为 false（真实核验，
   * 阿里云未配则 AliyunVerifyService 自身抛错）；非生产按 REALNAME_FAKE_PASS。
   */
  private get effectiveFakePass(): boolean {
    return resolveRealnameMode(this.config.get<string>('REALNAME_FAKE_PASS'), this.isProduction) === 'fake';
  }

  /**
   * 企业二要素默认触达 EntElementVerifyV2。
   * 仍保留营业执照、授权留痕、对公打款和运营审核链路。
   */
  private get enterpriseVerifyBypass(): boolean {
    return false;
  }

  /** 对公转账账户信息（AWAITING_PAYMENT 引导用，env 可覆盖收款账户）。 */
  private corpTransferInfo(): CorpTransferInfo {
    const get = (k: string): string | null => {
      const v = this.config.get<string>(k)?.trim();
      return v ? v : null;
    };
    return {
      accountName: get('ENTERPRISE_CORP_TRANSFER_ACCOUNT_NAME') ?? '深圳软通动力信息技术有限公司',
      bankName: get('ENTERPRISE_CORP_TRANSFER_ACCOUNT_BANK') ?? '中国银行股份有限公司深圳福田支行',
      accountNumber: get('ENTERPRISE_CORP_TRANSFER_ACCOUNT_NUMBER') ?? '761467933405',
      email: null,
      hint:
        get('ENTERPRISE_CORP_TRANSFER_HINT') ??
        '请用贵司对公账户向软通动力公户转账任意金额（1 元以内即可），付款方户名须与申请企业名一致（财务对账依据）。转账完成后在本页填写实际打款金额并提交，财务确认到账后由运营审核。',
    };
  }

  /** 生成稳定申请编号 EVR-YYYYMMDD-xxxxxx（方案 §4.1）。 */
  private generateApplicationNo(): string {
    const now = new Date();
    const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    // 40-bit 随机(同日 namespace 下撞号概率可忽略);撞 @unique 由 submit 事务兜底报错。
    const rand = randomBytes(8).toString('hex').slice(0, 10).toUpperCase();
    return `EVR-${ymd}-${rand}`;
  }

  /** 阿里云 Merchant* 字段仅允许字母数字且最长 32 位。 */
  private aliyunMerchantId(prefix: string, raw: string, randomSuffix = false): string {
    const hash = createHash('sha256').update(raw).digest('hex');
    if (!randomSuffix) return `${prefix}${hash}`.slice(0, 32);
    return `${prefix}${hash.slice(0, 16)}${randomBytes(4).toString('hex')}`.slice(0, 32);
  }

  /**
   * 用户是否已开通企业账号：UserIdentityState.currentType==='ENTERPRISE'
   * （= provisioning 已 ACTIVE）。它不代表当前操作主体；账务/购买还必须结合当前 tenant。
   */
  async isActiveEnterprise(userId: string): Promise<boolean> {
    const identity = await this.prisma.userIdentityState.findUnique({
      where: { userId },
    });
    return identity?.currentType === 'ENTERPRISE';
  }

  /**
   * 读取本地实名记录。稳定排序（M0 §10.2.2）：VERIFIED 优先、verifiedAt desc、createdAt desc，
   * 让 admin/前端拿到确定顺序（同 userId 多类型/多次提交时不抖动）。
   */
  async getLocalStatus(userId: string) {
    // ⚠️ 只取活行（评审 P1）：转让后目标用户会同时有「迁入的活实名」与
    // 「自己被释放的旧实名」，两行通常都是 VERIFIED，前端 find() 取第一条
    // 就可能展示历史主体的企业名/USCC。
    const records = await this.prisma.userVerification.findMany({
      where: { userId, releaseSlot: VERIFICATION_LIVE_SLOT },
    });
    return this.sortVerifications(records);
  }

  /**
   * 稳定排序：VERIFIED 优先、verifiedAt desc、createdAt desc。
   * 抽出来是为了让 getLocalStatusForAdmin（要含已释放历史行）与 getLocalStatus（只含活行）
   * 共用同一份顺序定义 —— 两处顺序分叉会让后台列表与前端展示对不上。
   */
  private sortVerifications<T extends {
    status: VerificationStatus;
    verifiedAt: Date | null;
    createdAt: Date;
  }>(records: T[]): T[] {
    return records.sort((a, b) => {
      const av = a.status === VerificationStatus.VERIFIED ? 0 : 1;
      const bv = b.status === VerificationStatus.VERIFIED ? 0 : 1;
      if (av !== bv) return av - bv;
      const at = a.verifiedAt?.getTime() ?? 0;
      const bt = b.verifiedAt?.getTime() ?? 0;
      if (at !== bt) return bt - at;
      return b.createdAt.getTime() - a.createdAt.getTime();
    });
  }

  /**
   * 普通企业成员继承的是当前 tenant 所属企业计费主体资格，而不是 owner 的
   * UserVerification 行。ACTIVE provisioning 挂在开通主区（tenantId=主区），
   * 部门工作区通过同一 billingAccountId 继承；不要用部门 tenantId 直查。
   */
  async getEnterpriseWorkspaceVerificationStatus(
    userId: string,
    tenantId?: string | null,
  ): Promise<EnterpriseWorkspaceVerificationStatus | null> {
    const normalizedTenantId = tenantId?.trim();
    if (!normalizedTenantId) return null;

    const membership = await this.prisma.tenantMember.findFirst({
      where: {
        userId,
        tenantId: normalizedTenantId,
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
          select: {
            ownerUserId: true,
            billingAccountId: true,
          },
        },
      },
    });
    if (!membership || membership.tenant.ownerUserId === userId) return null;

    const billingAccountId = membership.tenant.billingAccountId?.trim() || null;
    const provisioning = await this.prisma.enterpriseAccountProvisioning.findFirst({
      where: {
        status: 'ACTIVE',
        OR: billingAccountId
          ? [{ billingAccountId }, { tenantId: normalizedTenantId }]
          : [{ tenantId: normalizedTenantId }],
      },
      select: {
        id: true,
        tenantId: true,
        verificationId: true,
      },
      orderBy: { updatedAt: 'desc' },
    });

    let enterpriseName: string | null = null;
    if (provisioning?.verificationId) {
      const verification = await this.prisma.userVerification.findUnique({
        where: { id: provisioning.verificationId },
        select: { enterpriseName: true },
      });
      enterpriseName = verification?.enterpriseName?.trim() || null;
    }
    if (!enterpriseName && provisioning?.tenantId) {
      const rootTenant = await this.prisma.tenant.findUnique({
        where: { id: provisioning.tenantId },
        select: { name: true },
      });
      enterpriseName = rootTenant?.name?.trim() || null;
    }

    return {
      tenantId: normalizedTenantId,
      managedByOwner: true,
      verified: Boolean(provisioning),
      enterpriseName,
    };
  }

  /**
   * admin internal 用：稳定排序的实名记录 + 每条附带 provisioning 视图（M0 §10.2.2）。
   * 新增 id / provisioningStatus / provisioningLastError / tenantId / billingAccountId。
   *
   * ⚠️ 这里**必须包含已释放的历史行**（评审 P2）：软释放的全部立论是「行不删 ⇒ 所有引用它的
   * 审计读路径天然照旧」，而这是唯一被破坏的地方 —— 复用只取活行的 getLocalStatus 会让转让后
   * 的用户详情只剩迁入的主体，被释放的那条凭空消失。其它审计路径按 verificationId 直查，不受影响。
   *
   * 同时必须把 releasedAt 投出去：不投的话运营看到的是两条无法区分的 ENTERPRISE 行。
   */
  async getLocalStatusForAdmin(userId: string): Promise<
    Array<{
      id: string;
      type: string;
      status: string;
      realNameMasked: string | null;
      idCardMasked: string | null;
      enterpriseName: string | null;
      uscc: string | null;
      verifiedAt: Date | null;
      provisioningStatus: string | null;
      verificationBadgeStatus: VerificationBadgeStatus;
      reviewStatus: string | null;
      provisioningLastError: string | null;
      tenantId: string | null;
      billingAccountId: string | null;
      /** 非空 = 该行已随企业转让被释放，只可读、不可再流转。 */
      releasedAt: Date | null;
      releaseReason: string | null;
      creationSource: string | null;
      verificationMethod: string | null;
      paymentMode: string | null;
    }>
  > {
    const records = await this.sortVerifications(
      await this.prisma.userVerification.findMany({ where: { userId } }),
    );
    const provisionings = await this.prisma.enterpriseAccountProvisioning.findMany({
      where: { verificationId: { in: records.map((r) => r.id) } },
    });
    const applications = await this.prisma.enterpriseOnboardingApplication.findMany({
      where: { verificationId: { in: records.map((r) => r.id) } },
    });
    const byVerification = new Map(provisionings.map((p) => [p.verificationId, p]));
    const appByVerification = new Map(applications.map((a) => [a.verificationId, a]));
    return records.map((r) => {
      const p = byVerification.get(r.id);
      const application = appByVerification.get(r.id) ?? null;
      return {
        id: r.id,
        type: r.type,
        status: r.status,
        realNameMasked: r.realNameMasked,
        idCardMasked: r.idCardMasked,
        enterpriseName: r.enterpriseName,
        uscc: r.uscc,
        verifiedAt: r.verifiedAt,
        provisioningStatus: p?.status ?? null,
        verificationBadgeStatus:
          r.type === VerificationType.ENTERPRISE
            ? this.verificationBadgeStatus(r.status, p?.status ?? 'NONE', application)
            : r.status === VerificationStatus.VERIFIED
              ? 'VERIFIED'
              : 'VERIFYING',
        reviewStatus: application?.reviewStatus ?? null,
        // 已释放的历史行也在列表里（见方法注释），必须能被区分出来。
        releasedAt: r.releasedAt,
        releaseReason: r.releaseReason,
        creationSource: application?.creationSource ?? null,
        verificationMethod: application?.verifyOutcome === 'admin_offline' ? 'ADMIN_OFFLINE' : null,
        paymentMode: application?.paymentMode ?? null,
        provisioningLastError: p?.lastError ?? null,
        tenantId: p?.tenantId ?? null,
        billingAccountId: p?.billingAccountId ?? null,
      };
    });
  }

  /**
   * admin internal 用：企业营业执照短时效 signed URL（M0 §10.2.2）。
   * 按 verificationId 找 license object key，签发；object key 不外发。
   */
  /**
   * 按 verificationId 解析营业执照文件。
   *
   * 软释放之后实名行**不会被删**（只标记 releasedAt），所以这里不需要任何回退分支 ——
   * 已释放的历史单照样能查到企业名/USCC/执照，运营审计视图天然完整。
   */
  private async resolveEnterpriseLicense(verificationId: string): Promise<{
    objectKey: string;
    contentType?: string | null;
    originalFilename?: string | null;
  } | null> {
    const verification = await this.prisma.userVerification.findUnique({
      where: { id: verificationId },
    });
    if (
      !verification
      || verification.type !== VerificationType.ENTERPRISE
      || !verification.licenseObjectKey
    ) {
      return null;
    }
    const file = verification.licenseFileId
      ? await this.prisma.enterpriseVerificationFile.findUnique({
          where: { id: verification.licenseFileId },
        })
      : null;
    return {
      objectKey: verification.licenseObjectKey,
      contentType: file?.contentType,
      originalFilename: file?.originalFilename,
    };
  }

  async getEnterpriseLicenseUrl(
    verificationId: string,
  ): Promise<{ url: string; expiresInSeconds: number }> {
    const license = await this.resolveEnterpriseLicense(verificationId);
    if (!license) {
      throw new BadRequestException({
        code: 'enterprise_verification_not_found',
        message: '未找到该企业实名的营业执照',
        data: null,
      });
    }
    const url = await this.licenseFiles.signedUrlForKey(license.objectKey);
    return { url, expiresInSeconds: 300 };
  }

  /**
   * admin internal 用：企业营业执照服务端代理读取。
   * 不向浏览器外发对象存储 URL，兼容 S3 / 阿里云 OSS provider。
   */
  async getEnterpriseLicenseFile(verificationId: string): Promise<EnterpriseVerificationFilePayload> {
    const license = await this.resolveEnterpriseLicense(verificationId);
    if (!license) {
      throw new BadRequestException({
        code: 'enterprise_verification_not_found',
        message: '未找到该企业实名的营业执照',
        data: null,
      });
    }
    return this.licenseFiles.readStoredFile(
      license.objectKey,
      license.contentType,
      license.originalFilename,
    );
  }

  /**
   * Internal KYC v1 兼容契约：不接收 tenant，固定按个人主体实名判定。
   * 仅供旧 billing 调用方在 v2 滚动发布期间继续使用，不得从此推断企业主体。
   */
  async assertCanPurchaseLegacy(userId: string): Promise<void> {
    if (!(await this.runtimeConfig.isDomestic())) return;
    await this.assertPersonalVerificationForPurchase(userId);
  }

  /**
   * 下单前置校验：要求当前账号主体已实名；requireEnterprise 时要求企业主体。
   * 本地无通过记录则抛 REALNAME_REQUIRED，前端据此跳转实名引导页。
   *
   * 仅国内版（provider=logto）要求实名；国际版（auth0）直接放行——
   * 与前端 getAuthConfig().showLogto 口径一致。充值 / 买套餐 / 订阅等
   * 购买线都殊途同归走 /payment/create → 此处，故只在这一处按 provider 区分即可。
   */
  async assertCanPurchase(
    userId: string,
    opts: { requireEnterprise?: boolean; tenantId?: string | null } = {},
  ): Promise<void> {
    if (!(await this.runtimeConfig.isDomestic())) return;

    const subject = await this.getPurchaseSubject(userId, opts.tenantId);
    const isEnterpriseSubject = subject.tenant.type === 'enterprise';

    // 企业专享套餐 / 企业账号主体：只有已开通活跃企业放行；
    // 「二要素过但未审核开通」不算企业。个人主体不能借企业认证绕过个人实名。
    if (opts.requireEnterprise || isEnterpriseSubject) {
      if (!isEnterpriseSubject) {
        throw new ForbiddenException({
          code: REALNAME_REQUIRED,
          message: '当前工作区不是企业主体',
          data: null,
        });
      }
      if (subject.role !== 'owner' || subject.tenant.ownerUserId !== userId) {
        throw new ForbiddenException({
          code: 'ENTERPRISE_OWNER_REQUIRED',
          message: '仅企业管理员可执行购买和充值',
          data: null,
        });
      }
      const provisioning = await this.prisma.enterpriseAccountProvisioning.findFirst({
        where: {
          userId,
          tenantId: subject.tenant.id,
          status: 'ACTIVE',
        },
        select: { id: true },
      });
      if (provisioning) return;
      throw new ForbiddenException({
        code: REALNAME_REQUIRED,
        message: '购买该套餐需完成企业实名认证并开通',
        data: null,
      });
    }

    await this.assertPersonalVerificationForPurchase(userId);
  }

  /**
   * API Key 创建前置实名校验（服务端硬拦）。
   *
   * 前端 /api-keys 页有 RealnameGate 引导，但直接调 POST /apikeys、
   * /api-platform/api-keys、/token-plan/entitlements/:id/api-keys 会绕过它，
   * 因此创建 Key 必须在服务端按同一口径再判一次。口径与 GET /verification/status
   * + 前端 useRealnameStatus 保持一致：
   * - 仅国内版（logto）要求实名；国际版（auth0）直接放行；
   * - 个人 / 团队工作区：要求本人个人实名 VERIFIED（企业认证不得借给个人主体）；
   * - 企业工作区普通成员：继承企业主体认证，要求企业账号已 ACTIVE 开通；
   * - 企业工作区 owner：要求企业实名 VERIFIED。
   *
   * 未通过一律抛 REALNAME_REQUIRED，前端据此跳转实名引导页。
   */
  async assertCanCreateApiKey(userId: string, tenantId?: string | null): Promise<void> {
    if (!(await this.runtimeConfig.isDomestic())) return;

    const normalizedTenantId = tenantId?.trim();
    if (!normalizedTenantId) {
      throw new BadRequestException('tenantId 不能为空');
    }

    const membership = await this.prisma.tenantMember.findFirst({
      where: {
        userId,
        tenantId: normalizedTenantId,
        status: 'active',
        tenant: {
          status: 'active',
          deletedAt: null,
        },
      },
      select: {
        role: true,
        tenant: {
          select: {
            type: true,
          },
        },
      },
    });
    if (!membership || !['owner', 'member'].includes(membership.role)) {
      throw new ForbiddenException('当前用户无权在该工作区创建 API Key');
    }

    if (membership.tenant.type !== 'enterprise') {
      await this.assertPersonalVerified(userId, {
        enterpriseReviewing: '企业认证审核中，通过后可创建 API Key',
        missing: '创建 API Key 前需完成实名认证',
      });
      return;
    }

    // 企业工作区普通成员继承企业主体认证；null = 当前用户是该企业的 owner。
    const enterpriseWorkspace = await this.getEnterpriseWorkspaceVerificationStatus(
      userId,
      normalizedTenantId,
    );
    if (enterpriseWorkspace) {
      if (enterpriseWorkspace.verified) return;
      throw new ForbiddenException({
        code: REALNAME_REQUIRED,
        message: '企业认证尚未完成，请联系企业管理员',
        data: null,
      });
    }

    const records = await this.getLocalStatus(userId);
    const hasEnterpriseVerified = records.some(
      (r) => r.type === VerificationType.ENTERPRISE && r.status === VerificationStatus.VERIFIED,
    );
    if (hasEnterpriseVerified) return;
    throw new ForbiddenException({
      code: REALNAME_REQUIRED,
      message: '企业实名认证完成后才能创建 API Key',
      data: null,
    });
  }

  private async assertPersonalVerificationForPurchase(userId: string): Promise<void> {
    await this.assertPersonalVerified(userId, {
      enterpriseReviewing: '企业认证审核中，通过后可购买',
      missing: '购买套餐前需完成实名认证',
    });
  }

  /**
   * 个人主体实名判定：只认个人实名 VERIFIED，企业认证不得借给个人主体。
   * 文案由调用场景传入（购买 / 创建 API Key 等），判定口径保持唯一。
   */
  private async assertPersonalVerified(
    userId: string,
    messages: { enterpriseReviewing: string; missing: string },
  ): Promise<void> {
    const records = await this.getLocalStatus(userId);
    const hasPersonalVerified = records.some(
      (r) => r.type === VerificationType.PERSONAL && r.status === VerificationStatus.VERIFIED,
    );
    if (hasPersonalVerified) return;

    // 有企业 VERIFIED 但未开通 → 提示审核中（区别于完全未实名）。
    const hasEnterpriseVerified = records.some(
      (r) => r.type === VerificationType.ENTERPRISE && r.status === VerificationStatus.VERIFIED,
    );
    throw new ForbiddenException({
      code: REALNAME_REQUIRED,
      message: hasEnterpriseVerified ? messages.enterpriseReviewing : messages.missing,
      data: null,
    });
  }

  private async getPurchaseSubject(
    userId: string,
    tenantId?: string | null,
  ): Promise<{
    role: string;
    tenant: {
      id: string;
      type: string;
      ownerUserId: string;
    };
  }> {
    const normalized = tenantId?.trim();
    if (!normalized) {
      throw new BadRequestException('tenantId 不能为空');
    }
    const membership = await this.prisma.tenantMember.findFirst({
      where: {
        userId,
        tenantId: normalized,
        status: 'active',
        tenant: {
          status: 'active',
          deletedAt: null,
        },
      },
      select: {
        role: true,
        tenant: {
          select: {
            id: true,
            type: true,
            ownerUserId: true,
          },
        },
      },
    });
    if (!membership || !['owner', 'member'].includes(membership.role)) {
      throw new ForbiddenException('当前用户无权使用该工作区购买');
    }
    return membership;
  }

  /**
   * 充值协议前置校验 + 留痕（服务端强制，前端勾选 gate 之外的兜底）。
   *
   * 仅国内版（provider=logto）的 RECHARGE 订单要求：client 必须带上当前版本的
   * rechargeAgreementVersion，缺失或版本不符一律拒单（防止直调 /payment/create、
   * 旧前端或改 JS 绕过勾选）。校验通过则按 (userId, 协议, 版本) upsert 留痕，
   * 记录用户 / 版本 / 时间 / 来源（IP、UA）。非 RECHARGE / 国际版直接放行。
   */
  async assertAndRecordRechargeAgreement(
    userId: string,
    orderType: string,
    version: string | undefined,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<void> {
    if (orderType !== 'RECHARGE') return;
    if (!(await this.runtimeConfig.isDomestic())) return;

    await this.assertAndRecordAgreement(userId, {
      agreement: AgreementType.RECHARGE,
      version,
      expectedVersion: RECHARGE_AGREEMENT_VERSION,
      code: RECHARGE_AGREEMENT_REQUIRED,
      missingMessage: '请先阅读并同意《充值协议》',
      staleMessage: '《充值协议》已更新，请刷新页面后重新阅读并同意',
      meta,
    });
  }

  /**
   * 支付协议前置校验 + 留痕。
   *
   * - RECHARGE：强制《充值协议》。
   * - SUBSCRIPTION / BUNDLE：强制《订阅及自动续费协议》以及《充值协议》（订阅协议内引用充值协议）。
   *
   * 国内版外直接放行。校验通过后以 userId + agreement + version upsert 留痕。
   */
  async assertAndRecordPaymentAgreements(
    userId: string,
    orderType: string,
    versions: {
      rechargeAgreementVersion?: string;
      subscriptionAgreementVersion?: string;
    },
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<void> {
    if (!(await this.runtimeConfig.isDomestic())) return;

    if (orderType === 'RECHARGE') {
      await this.assertAndRecordAgreement(userId, {
        agreement: AgreementType.RECHARGE,
        version: versions.rechargeAgreementVersion,
        expectedVersion: RECHARGE_AGREEMENT_VERSION,
        code: RECHARGE_AGREEMENT_REQUIRED,
        missingMessage: '请先阅读并同意《充值协议》',
        staleMessage: '《充值协议》已更新，请刷新页面后重新阅读并同意',
        meta,
      });
      return;
    }

    // 组合套餐按 admin schema 必含可续费订阅项，购买口径与订阅订单一致。
    if (orderType !== 'SUBSCRIPTION' && orderType !== 'BUNDLE') return;

    const subscriptionVersion = versions.subscriptionAgreementVersion;
    if (!subscriptionVersion) {
      throw new BadRequestException({
        code: SUBSCRIPTION_AGREEMENT_REQUIRED,
        message: '请先阅读并同意《订阅及自动续费协议》',
        data: null,
      });
    }
    if (subscriptionVersion !== SUBSCRIPTION_AGREEMENT_VERSION) {
      throw new BadRequestException({
        code: SUBSCRIPTION_AGREEMENT_REQUIRED,
        message: '《订阅及自动续费协议》已更新，请刷新页面后重新阅读并同意',
        data: null,
      });
    }

    const rechargeVersion = versions.rechargeAgreementVersion;
    if (!rechargeVersion) {
      throw new BadRequestException({
        code: RECHARGE_AGREEMENT_REQUIRED,
        message: '请先阅读并同意《充值协议》',
        data: null,
      });
    }
    if (rechargeVersion !== RECHARGE_AGREEMENT_VERSION) {
      throw new BadRequestException({
        code: RECHARGE_AGREEMENT_REQUIRED,
        message: '《充值协议》已更新，请刷新页面后重新阅读并同意',
        data: null,
      });
    }

    await this.recordAgreement(userId, AgreementType.SUBSCRIPTION, subscriptionVersion, meta);
    await this.recordAgreement(userId, AgreementType.RECHARGE, rechargeVersion, meta);
  }

  private async assertAndRecordAgreement(
    userId: string,
    opts: {
      agreement: AgreementType;
      version: string | undefined;
      expectedVersion: string;
      code: string;
      missingMessage: string;
      staleMessage: string;
      meta?: { ip?: string; userAgent?: string };
    },
  ): Promise<void> {
    const version = opts.version;
    if (!version) {
      throw new BadRequestException({
        code: opts.code,
        message: opts.missingMessage,
        data: null,
      });
    }
    if (version !== opts.expectedVersion) {
      throw new BadRequestException({
        code: opts.code,
        message: opts.staleMessage,
        data: null,
      });
    }

    await this.recordAgreement(userId, opts.agreement, version, opts.meta);
  }

  private async recordAgreement(
    userId: string,
    agreement: AgreementType,
    version: string,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<void> {
    const ip = meta.ip?.slice(0, 64) ?? null;
    const userAgent = meta.userAgent?.slice(0, 512) ?? null;
    await this.prisma.userAgreementConsent.upsert({
      where: {
        userId_agreement_version: {
          userId,
          agreement,
          version,
        },
      },
      create: { userId, agreement, version, ip, userAgent },
      update: { agreedAt: new Date(), ip, userAgent },
    });
  }

  /**
   * 实名授权同意前置校验 + 留痕（真实核验模式服务端强制，前端勾选 gate 之外的兜底）。
   *
   * client 必须带当前版本的 consentVersion，缺失或版本不符一律拒绝真实核验（防直调
   * /verification/submit、旧前端或改 JS 绕过勾选把姓名/证件号送阿里云）。校验通过则按
   * (userId, REALNAME, 版本) upsert 留痕，记录用户 / 版本 / 时间 / 来源（IP、UA）。
   * 与 assertAndRecordRechargeAgreement 同模式（PIPL 告知-同意+留痕）。
   */
  private async assertAndRecordRealnameConsent(
    userId: string,
    version: string | undefined,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<void> {
    if (!version) {
      throw new BadRequestException({
        code: REALNAME_CONSENT_REQUIRED,
        message: '请先阅读并同意《个人信息处理授权》',
        data: null,
      });
    }
    if (version !== REALNAME_CONSENT_VERSION) {
      throw new BadRequestException({
        code: REALNAME_CONSENT_REQUIRED,
        message: '《个人信息处理授权》已更新，请刷新页面后重新阅读并同意',
        data: null,
      });
    }

    const ip = meta.ip?.slice(0, 64) ?? null;
    const userAgent = meta.userAgent?.slice(0, 512) ?? null;
    await this.prisma.userAgreementConsent.upsert({
      where: {
        userId_agreement_version: {
          userId,
          agreement: AgreementType.REALNAME,
          version,
        },
      },
      create: { userId, agreement: AgreementType.REALNAME, version, ip, userAgent },
      update: { agreedAt: new Date(), ip, userAgent },
    });
  }

  /**
   * 提交实名认证。
   * - 真实模式（REALNAME_FAKE_PASS=false）：调阿里云二要素核验（个人=姓名+身份证号，
   *   企业=名称+统一社会信用代码），一致才写 VERIFIED；姓名/证件号仅透传给阿里云、不落明文。
   * - 过渡模式（缺省 true）：不做真实核验，直接通过，便于本地/测试联调。
   */
  async submitVerification(
    userId: string,
    type: VerificationType,
    payload: {
      realName?: string;
      idCard?: string;
      enterpriseName?: string;
      uscc?: string;
      /** 个人证件类型：'MAINLAND'（内地二代身份证，缺省）| 'HMT'（港澳台居民居住证）。 */
      idType?: string;
      /** 个人信息处理授权同意版本（真实核验模式必带，见 REALNAME_CONSENT_VERSION）。 */
      consentVersion?: string;
      /** 企业实名：营业执照文件 id（两阶段上传，见 M0 §10.1.7）。 */
      licenseFileId?: string;
    },
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<{ verified: boolean; type: VerificationType; provisioningStatus?: ProvisioningStatus }> {
    // 企业实名走独立编排（核验 + 营业执照 + 账户开通）；个人分支保持原逻辑逐字节不变（R1-R6）。
    if (type === VerificationType.ENTERPRISE) {
      return this.submitEnterprise(userId, payload, meta);
    }

    const name = payload.realName;
    const code = payload.idCard;
    if (!name || !code) {
      throw new BadRequestException('请填写完整的实名信息');
    }

    if (this.effectiveFakePass) {
      this.logger.warn(
        `实名 fake 通过（REALNAME_FAKE_PASS=true，非生产）: user=${userId} type=${type} idType=${payload.idType ?? 'MAINLAND'}`,
      );
    } else {
      // 真实核验前：服务端强制并留痕用户授权同意（PIPL 告知-同意+留痕），缺失/版本不符即拒，
      // 不把姓名/证件号透传给阿里云。
      await this.assertAndRecordRealnameConsent(userId, payload.consentVersion, meta);
      let passed: boolean;
      if (payload.idType === 'HMT') {
        // 港澳台居民居住证核验（合规口径：回乡证/台胞证等出入境证件不支持商业化核验）。
        passed = await this.aliyun.verifyPersonalHmt(name, code);
      } else {
        passed = await this.aliyun.verifyPersonal(name, code);
      }
      if (!passed) {
        throw new BadRequestException('实名核验未通过：填写信息与权威数据源不一致');
      }
    }

    const masked = this.maskedFields(type, name, code);
    await this.prisma.userVerification.upsert({
      where: {
        userId_type_releaseSlot: { userId, type, releaseSlot: VERIFICATION_LIVE_SLOT },
      },
      create: {
        userId,
        type,
        status: VerificationStatus.VERIFIED,
        ...masked,
        verifiedAt: new Date(),
      },
      update: {
        status: VerificationStatus.VERIFIED,
        ...masked,
        verifiedAt: new Date(),
      },
    });
    return { verified: true, type };
  }

  /**
   * 企业实名提交编排（M0 §8.4/§10.1.5/§10.2.7）：
   * 校验营业执照归属 → 授权留痕 → 企业二要素核验（BizCode 1/2/3 映射错误码）
   * → 一致才写 UserVerification(ENTERPRISE,VERIFIED)+关联营业执照+写事件 → 启动账户开通（同步试一次 + outbox）。
   */
  private async submitEnterprise(
    userId: string,
    payload: {
      enterpriseName?: string;
      uscc?: string;
      consentVersion?: string;
      licenseFileId?: string;
    },
    meta: { ip?: string; userAgent?: string },
  ): Promise<{ verified: boolean; type: VerificationType; provisioningStatus?: ProvisioningStatus }> {
    const name = payload.enterpriseName;
    const code = this.subjects?.enabled && payload.uscc ? this.subjects.canonical(payload.uscc) : payload.uscc;
    if (!name || !code) {
      throw new BadRequestException('请填写完整的实名信息');
    }
    if (!payload.licenseFileId) {
      throw new BadRequestException({ code: LICENSE_REQUIRED, message: '企业实名需上传营业执照', data: null });
    }
    // 营业执照必须属于当前 user + kind=license + active（防借他人 fileId / 转账截图冒充执照，Sec-2）。
    const licenseFile = await this.licenseFiles.assertOwnedActiveFile(
      userId,
      payload.licenseFileId,
      'license',
    );

    // G4 重入语义:先按现有审核单/开通态门控,避免在审核中/已通过/已开通时重新 submit
    // (且避免白白触达阿里云付费核验)。仅 AWAITING_PAYMENT/REJECTED 或首次提交可继续。
    await this.assertResubmittable(userId);

    const subjectPreflight = this.subjects?.enabled ? await this.subjects.prepareSelf(userId, code) : null;

    let verifyOutcome = 'consistent';
    if (this.effectiveFakePass) {
      verifyOutcome = 'fake';
      this.logger.warn(
        `企业实名 fake 通过（REALNAME_FAKE_PASS=true，非生产）: user=${userId}`,
      );
    } else {
      await this.assertAndRecordRealnameConsent(userId, payload.consentVersion, meta);
      if (this.enterpriseVerifyBypass) {
        verifyOutcome = 'bypassed';
        this.logger.warn(
          `企业二要素临时绕过: user=${userId}`,
        );
      } else {
        // merchantBizId/MerchantUserId 需满足阿里云限制：字母数字、最长 32 位。
        const merchantBizId = this.aliyunMerchantId(
          'EV',
          `${userId}:${Date.now()}:${code}`,
          true,
        );
        const merchantUserId = this.aliyunMerchantId('EU', userId);
        const result = await this.enterpriseVerify.verifyEnterprise({
          enterpriseName: name,
          uscc: code,
          merchantBizId,
          merchantUserId,
        });
        switch (result.outcome) {
          case 'consistent':
            break;
          case 'not_configured':
            throw new HttpException(
              {
                code: ENTERPRISE_VERIFY_NOT_CONFIGURED,
                message: '企业核验服务尚未配置，请稍后重试',
                data: null,
              },
              HttpStatus.BAD_GATEWAY,
            );
          case 'inconsistent':
            await this.recordEnterpriseEvent(userId, 'VERIFY_REJECT', result.bizCode, {
              merchantBizId,
              errorCode: ENTERPRISE_VERIFY_INCONSISTENT,
              providerLatencyMs: result.providerLatencyMs,
            });
            throw new UnprocessableEntityException({
              code: ENTERPRISE_VERIFY_INCONSISTENT,
              message: '企业名称与统一社会信用代码不一致',
              data: null,
            });
          case 'not_found':
            await this.recordEnterpriseEvent(userId, 'VERIFY_REJECT', result.bizCode, {
              merchantBizId,
              errorCode: ENTERPRISE_VERIFY_NOT_FOUND,
              providerLatencyMs: result.providerLatencyMs,
            });
            throw new UnprocessableEntityException({
              code: ENTERPRISE_VERIFY_NOT_FOUND,
              message: '未查得该企业主体',
              data: null,
            });
          case 'provider_quota_exhausted':
            throw new HttpException(
              {
                code: ENTERPRISE_VERIFY_PROVIDER_QUOTA_EXHAUSTED,
                message: '企业核验服务额度受限，请稍后重试',
                data: null,
              },
              HttpStatus.BAD_GATEWAY,
            );
          case 'provider_unavailable':
          default:
            throw new HttpException(
              {
                code: ENTERPRISE_VERIFY_PROVIDER_UNAVAILABLE,
                message: '企业核验服务暂不可用，请稍后重试',
                data: null,
              },
              HttpStatus.BAD_GATEWAY,
            );
        }
      }
    }

    // 核验通过：写 UserVerification(ENTERPRISE,VERIFIED)（每类型最新，多次提交历史进事件表）。
    const verifiedAt = new Date();
    const masked = this.maskedFields(VerificationType.ENTERPRISE, name, code);
    const licenseData = {
      licenseFileId: licenseFile.id,
      licenseObjectKey: licenseFile.objectKey,
      licenseFileHash: licenseFile.sha256,
      licenseUploadedAt: licenseFile.uploadedAt,
    };

    // 事务一致性（v5.4）：UserVerification 落 VERIFIED、license link、审核单 upsert/复位、
    // VERIFY_PASS 事件必须同一 user DB 事务，避免「VERIFIED 但无 application」的幽灵态与
    // flag=false/legacy「无 application 合法态」混淆。
    await this.prisma.$transaction(async (tx) => {
      // ⚠️ TOCTOU 闸（评审 P1）：上面的 assertResubmittable 在**外部核验之前**跑，
      // 核验是秒级的网络调用。期间若企业管理员转让完成，本用户名下会凭空多出一条
      // 转入的企业实名，而下面的 upsert(userId_type_releaseSlot) 会直接打到它上面 ——
      // 把别人的企业改成本次提交的企业名/USCC，并把审核单复位成 AWAITING_PAYMENT。
      //
      // 先对本用户的 users 行加锁（与转让侧同一把锁），再**在锁内复查**一次门控。
      if (subjectPreflight) await this.subjects!.lockForAdmission(tx, [subjectPreflight.uscc], [userId]);
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM users
        WHERE id = ${userId}
        FOR UPDATE
      `);
      if (subjectPreflight) await this.subjects!.recheckSelf(tx, userId, subjectPreflight);
      const identityInLock = await tx.userIdentityState.findUnique({
        where: { userId },
        select: { currentType: true },
      });
      if (identityInLock?.currentType === 'ENTERPRISE') {
        throw new ConflictException({
          code: ENTERPRISE_REVIEW_STATE_CONFLICT,
          message: '企业账户已开通，无法重新提交认证',
          data: null,
        });
      }
      const v = await tx.userVerification.upsert({
        where: {
          userId_type_releaseSlot: {
            userId,
            type: VerificationType.ENTERPRISE,
            releaseSlot: VERIFICATION_LIVE_SLOT,
          },
        },
        create: {
          userId,
          type: VerificationType.ENTERPRISE,
          status: VerificationStatus.VERIFIED,
          ...masked,
          verifiedAt,
          ...licenseData,
        },
        update: {
          status: VerificationStatus.VERIFIED,
          ...masked,
          verifiedAt,
          ...licenseData,
        },
      });
      if (subjectPreflight) await this.subjects!.acquire(tx, subjectPreflight.uscc, userId, v.id, { type: 'USER', id: userId });
      // 关联营业执照到 verificationId（不物理移动对象）。
      await tx.enterpriseVerificationFile.update({
        where: { id: licenseFile.id },
        data: { verificationId: v.id },
      });
      await tx.userVerificationEvent.create({
        data: {
          userId,
          type: VerificationType.ENTERPRISE,
          action: 'VERIFY_PASS',
          operatorType: 'USER',
          operatorId: userId,
          detail: { licenseFileId: licenseFile.id, verifyOutcome } as Prisma.InputJsonValue,
        },
      });
      // 人工审核为唯一路径:不自动开通,建/复位审核单 AWAITING_PAYMENT(同事务)。
      await this.upsertApplicationOnSubmit(tx, {
        userId,
        verificationId: v.id,
        verifiedAt,
        verifyOutcome,

      });
      return v;
    });

    // 人工审核为唯一路径:进入待付款态,不启动 provisioning(开通在运营 admin approve 通过后触发)。
    return { verified: true, type: VerificationType.ENTERPRISE, provisioningStatus: 'PENDING' };
  }

  /**
   * G4 重入门控：仅在 flag=true 时调用。以现有审核单（若有）+ provisioning 态判断是否允许重新 submit。
   * 允许：首次提交（无审核单）/ AWAITING_PAYMENT / REJECTED。
   * 拒绝：PENDING_REVIEW（审核中）/ APPROVED（已放行）/ provisioning=ACTIVE（已开通）。
   */
  private async assertResubmittable(userId: string): Promise<void> {
    const verification = await this.prisma.userVerification.findUnique({
      where: {
        userId_type_releaseSlot: {
          userId,
          type: VerificationType.ENTERPRISE,
          releaseSlot: VERIFICATION_LIVE_SLOT,
        },
      },
    });
    if (!verification) return; // 首次提交。
    if (await this.isActiveEnterprise(userId)) {
      throw new ConflictException({
        code: ENTERPRISE_REVIEW_STATE_CONFLICT,
        message: '企业账户已开通，无法重新提交认证',
        data: null,
      });
    }
    // 议题二批一：重提守卫改查 billing 权威账（不看 user 侧回执字段）。
    // 判据顺序即原因码优先级：tombstoned 第一顺位（墓碑是权威屏障，命中即拒、不再看其它字段）。
    const recon = await this.billingEnterprise.reconcileEnterpriseProvisioning(verification.id);
    if (recon.tombstoned) {
      // 已回收过。批一**不提供任何重新开通入口**：安全的 suspended→active 必须排除迟到的旧执行，
      // 而排除它需要 epoch/fence（属批二）。此处一律拒绝，走人工处置队列。
      throw new ConflictException({
        code: ENTERPRISE_REVIEW_STATE_CONFLICT,
        message: '该企业账户已因开通失败被回收，重新开通需平台处理',
        data: { code: 'account_suspended_awaiting_fence' },
      });
    }
    // 原因码**必须按冻结表逐项早返回**（同时命中时结果才确定）：
    // tombstone > quarantine > duplicate > manual_pending > active > suspended > binding > member。
    // 上一版把 duplicate 放在 quarantine 之前，且没有 manual_pending：
    // 「重复账户且 quarantine」会误报 duplicate_account，负余额人工态会被报成 account_active。
    const agg = recon.aggregate;
    const reason = agg.anyAccountQuarantined
      ? 'account_quarantined_awaiting_fence'
      : recon.accountCount > 1
        ? 'duplicate_account'
        // 负余额账户在 reconcile 里是派生分类 active_pending_manual（DB 仍是 active）。
        : recon.accounts.some((a) => a.status === 'active_pending_manual')
          ? 'manual_pending'
          : agg.anyAccountActive
            ? 'account_active'
            : agg.anyAccountSuspended
              ? 'account_suspended_awaiting_fence'
              : !agg.allBindingsCleared
                ? 'binding_not_cleared'
                : agg.totalActiveMembers > 0
                  ? 'active_member_remains'
                  : null;
    if (reason) {
      throw new ConflictException({
        code: ENTERPRISE_REVIEW_STATE_CONFLICT,
        message: '企业账户资源尚未收敛，重新提交需平台处理',
        data: { code: reason },
      });
    }

    const application = await this.prisma.enterpriseOnboardingApplication.findUnique({
      where: { verificationId: verification.id },
    });
    if (!application) return; // legacy（flag 曾为 false 时提交）：允许重新走人工审核。
    if (
      application.reviewStatus === REVIEW_PENDING_REVIEW ||
      application.reviewStatus === REVIEW_APPROVED
    ) {
      throw new ConflictException({
        code: ENTERPRISE_REVIEW_STATE_CONFLICT,
        message:
          application.reviewStatus === REVIEW_PENDING_REVIEW
            ? '企业认证审核中，暂不可重新提交'
            : '企业认证已通过，无法重新提交',
        data: null,
      });
    }
  }

  /**
   * submit 时建/复位审核单（同事务，方案 §4.2 G4）：首次建 AWAITING_PAYMENT；
   * 重入（AWAITING_PAYMENT/REJECTED）复位为 AWAITING_PAYMENT、旧转账截图 superseded、清 paymentProofFileId
   * 与驳回字段，写入最新 verifyOutcome/verifiedAt。
   */
  private async upsertApplicationOnSubmit(
    tx: Prisma.TransactionClient,
    input: { userId: string; verificationId: string; verifiedAt: Date; verifyOutcome: string },
  ): Promise<void> {
    const existing = await tx.enterpriseOnboardingApplication.findUnique({
      where: { verificationId: input.verificationId },
    });
    if (!existing) {
      await tx.enterpriseOnboardingApplication.create({
        data: {
          applicationNo: this.generateApplicationNo(),
          userId: input.userId,
          verificationId: input.verificationId,
          reviewStatus: REVIEW_AWAITING_PAYMENT,
          creationSource: 'SELF_SERVICE',
          paymentMode: 'CUSTOMER_TRANSFER',
          verifyOutcome: input.verifyOutcome,
          verifiedAt: input.verifiedAt,

        },
      });
      return;
    }
    // 旧转账截图作废（不物理删除）。
    if (existing.paymentProofFileId) {
      await tx.enterpriseVerificationFile.updateMany({
        where: { id: existing.paymentProofFileId, status: 'active' },
        data: { status: 'superseded' },
      });
    }
    await tx.enterpriseOnboardingApplication.update({
      where: { verificationId: input.verificationId },
      data: {
        reviewStatus: REVIEW_AWAITING_PAYMENT,
        creationSource: 'SELF_SERVICE',
        paymentMode: 'CUSTOMER_TRANSFER',
        verifyOutcome: input.verifyOutcome,
        verifiedAt: input.verifiedAt,

        paymentProofFileId: null,
        paymentReference: null,
        paymentAmount: null,
        paymentSubmittedAt: null,
        rejectCategory: null,
        rejectReason: null,
        reviewNote: null,
        reviewedBy: null,
        reviewedAt: null,
      },
    });
  }

  private async recordEnterpriseEvent(
    userId: string,
    action: string,
    bizCode?: string,
    detail?: Record<string, unknown>,
    operator?: { operatorType: 'USER' | 'ADMIN' | 'SYSTEM'; operatorId: string | null },
  ): Promise<void> {
    // 默认 USER（用户自助）；admin 补救重试传 { operatorType:'ADMIN', operatorId:<adminId> } 供审计（§10.8-③）。
    const operatorType = operator?.operatorType ?? 'USER';
    const operatorId = operator ? operator.operatorId : userId;
    try {
      await this.prisma.userVerificationEvent.create({
        data: {
          userId,
          type: VerificationType.ENTERPRISE,
          action,
          bizCode: bizCode ?? null,
          operatorType,
          operatorId,
          detail: detail as Prisma.InputJsonValue | undefined,
        },
      });
    } catch (err) {
      this.logger.warn(`failed to write enterprise verification event user=${userId}: ${(err as Error).message}`);
    }
  }

  /**
   * 企业开通聚合态（对外 GET /verification/enterprise/status，M0 §10.2.1）。
   */
  async getEnterpriseStatus(userId: string): Promise<EnterpriseAggregateStatus> {
    const verification = await this.prisma.userVerification.findUnique({
      where: {
        userId_type_releaseSlot: {
          userId,
          type: VerificationType.ENTERPRISE,
          releaseSlot: VERIFICATION_LIVE_SLOT,
        },
      },
    });
    const provisioning = verification
      ? await this.prisma.enterpriseAccountProvisioning.findUnique({
          where: { verificationId: verification.id },
        })
      : null;
    // 读 application 判空（flag=false / legacy 无行 = 合法态，按 verification+provisioning 降级，不报错）。
    const application = verification
      ? await this.prisma.enterpriseOnboardingApplication.findUnique({
          where: { verificationId: verification.id },
        })
      : null;
    return this.toAggregateStatus(verification?.status ?? null, provisioning, application);
  }

  /**
   * 由 verification.status + provisioning + application 拼聚合态（对外/internal retry 共用返回体）。
   * review 维度与 provisioning 维度正交、分开展示（G1）；application 为 null（legacy/flag=false）时
   * review 字段返回 null，按 provisioning 维度降级。
   */
  private toAggregateStatus(
    verificationStatusRaw: string | null,
    provisioning: {
      status: string;
      tenantId: string | null;
      billingAccountId: string | null;
      lastError: string | null;
      tenantSwitchedAt?: Date | null;
    } | null,
    application: {
      reviewStatus: string;
      rejectCategory: string | null;
      rejectReason: string | null;
      applicationNo: string;
      paymentAmount: Prisma.Decimal | null;
      paymentSubmittedAt: Date | null;
    } | null = null,
  ): EnterpriseAggregateStatus {
    const verificationStatus = verificationStatusRaw ?? 'NONE';
    const reviewStatus = application?.reviewStatus ?? null;
    // 审核未通过前（AWAITING_PAYMENT/PENDING_REVIEW/REJECTED）user 侧只看 review 维度。
    // 重提企业认证时可能残留旧 provisioning=FAILED_FINAL 行，不能把 billing 内部错误透给用户。
    //
    // ⚠️ 但**回收两态必须例外保留**（评审 P1）：编排第④步写完 VOIDED 时同时把审核单改成
    // REJECTED ⇒ 若照上面的规则整体置空，对外就变成 provisioningStatus:'NONE'，
    // 那个专门为回收终态写的展示分支在正常路径**根本不可达**，用户看不到「已作废」这个事实。
    // VOIDING 同理（长期停留时用户必须看得到「正在回收」，否则会以为还能付款）。
    const isRecyclingState =
      provisioning?.status === 'VOIDING' || provisioning?.status === 'VOIDED';
    const effectiveProvisioning =
      application && reviewStatus !== REVIEW_APPROVED && !isRecyclingState
        ? null
        : provisioning;
    const provisioningStatus =
      effectiveProvisioning?.status ??
      (application && reviewStatus !== REVIEW_APPROVED
        ? 'NONE'
        : verificationStatusRaw
          ? 'PENDING'
          : 'NONE');
    // ⚠️ 回收中/已回收一律不再展示对公转账账户（评审 P1）。
    //
    // 不排除的后果是**诱导用户为一个正在拆除的账户再打一笔钱**：VOIDING 阶段 reviewStatus 仍是
    // APPROVED（rejectApplicationCore 要到编排第④步才跑）、且 VOIDING !== 'ACTIVE'
    // ⇒ 最后一项判据恒真；而 VOIDING 按设计可以长期停留（等重放/接管）。
    const recycling = provisioningStatus === 'VOIDING' || provisioningStatus === 'VOIDED';
    const showCorpTransfer =
      !recycling && (
        reviewStatus === REVIEW_AWAITING_PAYMENT ||
        reviewStatus === REVIEW_PENDING_REVIEW ||
        (reviewStatus === REVIEW_REJECTED && application?.rejectCategory === 'payment_proof') ||
        (reviewStatus === REVIEW_APPROVED && provisioningStatus !== 'ACTIVE')
      );
    return {
      verificationStatus,
      provisioningStatus,
      verificationBadgeStatus: this.verificationBadgeStatus(
        verificationStatus,
        provisioningStatus,
        application,
      ),
      displayStatus: this.displayStatus(verificationStatus, provisioningStatus, application),
      retryable: provisioningStatus === 'FAILED_RETRYABLE',
      // ⚠️ 回收两态例外保留 provisioning 之后，这三个字段会跟着暴露（复核 P2）：
      // 第④步只写 status/owner/at，**不清** last_error / tenant_id / billing_account_id，
      // 而作废必然从 FAILED_FINAL 起步 ⇒ last_error 恒非空（形如 enterprise_uscc_conflict）。
      // 改动前这三项在 VOIDED+REJECTED 下对外都是 null，例外保留后全都带出来了 ——
      // 正是本文件上面那句「不能把 billing 内部错误透给用户」要防的。
      tenantId: isRecyclingState ? null : (effectiveProvisioning?.tenantId ?? null),
      billingAccountId: isRecyclingState ? null : (effectiveProvisioning?.billingAccountId ?? null),
      lastError: isRecyclingState
        ? null
        : (effectiveProvisioning?.lastError ?? null),
      // 个人账号与企业账号是并存主体；开通完成后由用户在账号菜单显式切换，
      // 聚合态不再驱动前端自动切 tenant。
      needsTenantSwitch: false,
      reviewStatus,
      rejectCategory: application?.rejectCategory ?? null,
      rejectReason: application?.rejectReason ?? null,
      applicationNo: application?.applicationNo ?? null,
      paymentAmount: application?.paymentAmount ?? null,
      paymentSubmittedAt: application?.paymentSubmittedAt ?? null,
      corpTransfer: showCorpTransfer ? this.corpTransferInfo() : null,
    };
  }

  /**
   * 展示态优先级（方案 §4.2 第6点）：REJECTED > review 前置态 > provisioning 各态 > verification 态。
   * FAILED_* 与 REJECTED 文案严格区分（审核已过但开通失败 ≠ 被驳回，G1）。
   */
  private displayStatus(
    verificationStatus: string,
    provisioningStatus: string,
    application?: { reviewStatus: string; rejectCategory: string | null } | null,
  ): string {
    if (verificationStatus !== 'VERIFIED') return verificationStatus === 'NONE' ? '未提交' : '核验中';

    // review 维度（仅 flag=true 存在 application 时）。
    const reviewStatus = application?.reviewStatus ?? null;
    if (reviewStatus === REVIEW_REJECTED) {
      switch (application?.rejectCategory) {
        case 'payment_proof':
          return '未通过：打款信息有误，请重新提交打款金额';
        case 'enterprise_info':
          return '未通过：企业信息有误，请修正后重新提交企业认证';
        case 'provision_conflict':
          // ⚠️ 这一类冲突（如 USCC 已被占用）**不是**用户自己重提能解决的：
          // 冲突的是另一个已存在的企业账户，需要平台侧先释放。
          return '未通过：企业信息冲突（如统一社会信用代码已被占用），请联系平台处理';
        default:
          return '审核未通过';
      }
    }
    if (reviewStatus === REVIEW_AWAITING_PAYMENT) return '企业资料已提交，请完成对公转账';
    if (reviewStatus === REVIEW_PENDING_REVIEW) return '打款金额已提交，等待审核';

    // APPROVED 或 legacy（无 application）：按 provisioning 维度展示。
    const approvedPrefix = reviewStatus === REVIEW_APPROVED ? '审核已通过，' : '';
    switch (provisioningStatus) {
      case 'ACTIVE':
        return '已开通';
      case 'PROVISIONING':
      case 'PENDING':
        return `${approvedPrefix}企业账户开通中`;
      case 'FAILED_RETRYABLE':
        return `${approvedPrefix}开通失败，可重试`;
      case 'FAILED_FINAL':
        return `${approvedPrefix}开通失败，需人工处理`;
      // 议题二批一：新态必须有显式分支。走 default 会显示「企业账户开通中」，
      // 而 VOIDING 阶段 reviewStatus 仍是 APPROVED（rejectApplicationCore 要到编排第 ④ 步才跑）
      // ⇒ 用户会看到「审核已通过，企业账户开通中」，而实际正在拆除。
      case 'VOIDING':
        return `${approvedPrefix}开通失败，正在回收资源`;
      case 'VOIDED':
        // 正常路径下此时 reviewStatus 已是 REJECTED，会走上面 provision_conflict 文案；
        // 但若第 ④ 步因 CAS 0 行回滚，状态会停在 VOIDED/VOIDING ⇒ 本分支是唯一出口，必须存在。
        // ⚠️ 批一之后重提必被**墓碑**拒绝（assertResubmittable 的 tombstone 分支），
        // 所以绝不能提示用户「重新提交」——照着做只会撞 409。
        return '开通已作废并回收企业资源；如需重新开通请联系平台处理';
      default:
        return `${approvedPrefix}企业账户开通中`;
    }
  }

  private verificationBadgeStatus(
    verificationStatus: string,
    provisioningStatus: string,
    application?: { reviewStatus: string; rejectCategory: string | null } | null,
  ): VerificationBadgeStatus {
    if (verificationStatus !== 'VERIFIED') return 'VERIFYING';
    const reviewStatus = application?.reviewStatus ?? null;
    if (reviewStatus && reviewStatus !== REVIEW_APPROVED) return 'VERIFYING';
    return provisioningStatus === 'ACTIVE' ? 'VERIFIED' : 'VERIFYING';
  }

  /**
   * 企业开通重试（对外 POST /verification/enterprise/provision/retry，M0 §10.2.1）。
   * userId 来自会话，定位该用户的企业 verification 后走共用重试核心。
   * 仅 FAILED_RETRYABLE 可重试；幂等键=verificationId。operatorType=USER。
   */
  async retryEnterpriseProvisioning(userId: string): Promise<EnterpriseAggregateStatus> {
    const verification = await this.prisma.userVerification.findUnique({
      where: {
        userId_type_releaseSlot: {
          userId,
          type: VerificationType.ENTERPRISE,
          releaseSlot: VERIFICATION_LIVE_SLOT,
        },
      },
    });
    if (!verification) {
      throw new BadRequestException({
        code: PROVISIONING_NOT_RETRYABLE,
        message: '当前状态不可重试',
        data: null,
      });
    }
    return this.retryProvisioningForVerification(verification, {
      operatorType: 'USER',
      operatorId: userId,
    });
  }

  /**
   * 企业开通重试（internal，admin 补救 POST /internal/user/admin/enterprise-verifications/:verificationId/provision/retry）。
   * 以 verificationId 为权威定位（比 userId 更精确）；若 body 带 expectedUserId 则校验与 provisioning.userId 一致。
   * 与对外 retry **走同一 service 核心**（同门控/同幂等/同返回体），仅 operator 归属不同（ADMIN）。
   */
  async retryEnterpriseProvisioningByVerificationId(
    verificationId: string,
    opts: { expectedUserId?: string; operatorId?: string } = {},
  ): Promise<EnterpriseAggregateStatus> {
    const verification = await this.prisma.userVerification.findUnique({
      where: { id: verificationId },
    });
    if (!verification || verification.type !== VerificationType.ENTERPRISE) {
      throw new BadRequestException({
        code: 'enterprise_verification_not_found',
        message: '未找到该企业实名记录',
        data: null,
      });
    }
    // ⚠️ 已释放的主体不得重试开通（评审 P1）：否则旧任务把 provisioning 写回
    // FAILED_RETRYABLE 后，管理员可以反复把它重新开通。
    if (verification.releasedAt) {
      throw new ConflictException({
        code: ENTERPRISE_APPLICATION_RELEASED,
        message: '该企业认证主体已释放（企业已转让），不可重试开通',
        data: null,
      });
    }
    // 权威定位后校验 body.userId（若带）与该实名归属一致，不一致拒绝（防误定位到他人）。
    if (opts.expectedUserId && opts.expectedUserId !== verification.userId) {
      throw new BadRequestException({
        code: 'enterprise_verification_not_found',
        message: 'userId 与该企业实名记录不匹配',
        data: null,
      });
    }
    return this.retryProvisioningForVerification(verification, {
      operatorType: 'ADMIN',
      operatorId: opts.operatorId ?? null,
    });
  }

  /**
   * 共用重试核心（对外按 userId、internal 按 verificationId 都汇聚到此）：
   * 门控（VERIFIED + provisioning=FAILED_RETRYABLE）→ 写 RETRY 事件 → startProvisioning（幂等）→ 返回聚合态。
   */
  private async retryProvisioningForVerification(
    verification: {
      id: string;
      userId: string;
      status: VerificationStatus;
      enterpriseName: string | null;
      uscc: string | null;
      verifiedAt: Date | null;
    },
    operator: { operatorType: 'USER' | 'ADMIN'; operatorId: string | null },
  ): Promise<EnterpriseAggregateStatus> {
    if (await this.enterpriseProvisioning.requiresAssistedRecovery?.(verification.id)) {
      throw new ConflictException({ code: PROVISIONING_NOT_RETRYABLE, message: '请通过原代办记录重试或恢复', data: null });
    }
    if (verification.status !== VerificationStatus.VERIFIED) {
      throw new BadRequestException({
        code: PROVISIONING_NOT_RETRYABLE,
        message: '当前状态不可重试',
        data: null,
      });
    }
    const provisioning = await this.prisma.enterpriseAccountProvisioning.findUnique({
      where: { verificationId: verification.id },
    });
    if (provisioning?.status === 'FAILED_FINAL') {
      throw new ConflictException({
        code: PROVISIONING_EXHAUSTED,
        message: '开通已终态失败，需人工处理',
        data: null,
      });
    }
    if (!provisioning || provisioning.status !== 'FAILED_RETRYABLE') {
      throw new ConflictException({
        code: PROVISIONING_NOT_RETRYABLE,
        message: '仅开通失败可重试的状态可重试',
        data: null,
      });
    }
    await this.recordEnterpriseEvent(
      verification.userId,
      'RETRY',
      undefined,
      undefined,
      operator,
    );
    await this.enterpriseProvisioning.startProvisioning({
      userId: verification.userId,
      verificationId: verification.id,
      enterpriseName: verification.enterpriseName ?? '',
      uscc: verification.uscc ?? '',
      verifiedAt: (verification.verifiedAt ?? new Date()).toISOString(),
    });
    // 返回最新聚合态（与对外 retry / status 对齐）。
    const latest = await this.prisma.enterpriseAccountProvisioning.findUnique({
      where: { verificationId: verification.id },
    });
    return this.toAggregateStatus(verification.status, latest);
  }

  /**
   * 提交对公打款金额 → 待审核（用户端 POST /verification/enterprise/payment/submit，方案 §4.2）。
   * 金额为人工对账线索，系统只做格式校验，不做到账校验；历史客户端仍可带 paymentProofFileId，
   * 服务端继续校验文件归属并关联，兼容存量上传截图单。
   * 允许 reviewStatus ∈ {AWAITING_PAYMENT, REJECTED} 重提（G2 payment_proof 回路）；置 PENDING_REVIEW，
   * 落 PAYMENT_SUBMITTED 事件。不受 flag 门控（在途单可走完）。
   */
  async submitPaymentProof(
    userId: string,
    body: { paymentProofFileId?: string; paymentReference?: string; paymentAmount?: number | string },
  ): Promise<EnterpriseAggregateStatus> {
    const fileId = body.paymentProofFileId?.trim();
    const paymentAmount = this.parsePaymentAmount(body.paymentAmount);
    if (paymentAmount == null) {
      throw new BadRequestException({
        code: ENTERPRISE_PAYMENT_AMOUNT_REQUIRED,
        message: '请填写打款金额',
        data: null,
      });
    }
    // 文件归属 + kind 双向校验（防他人 fileId / 营业执照冒充转账截图）。新流程不再要求文件。
    const proof = fileId
      ? await this.licenseFiles.assertOwnedActiveFile(userId, fileId, 'payment_proof')
      : null;

    const verification = await this.prisma.userVerification.findUnique({
      where: {
        userId_type_releaseSlot: {
          userId,
          type: VerificationType.ENTERPRISE,
          releaseSlot: VERIFICATION_LIVE_SLOT,
        },
      },
    });
    if (!verification) {
      throw new BadRequestException({
        code: ENTERPRISE_APPLICATION_NOT_FOUND,
        message: '未找到企业认证记录',
        data: null,
      });
    }
    const application = await this.prisma.enterpriseOnboardingApplication.findUnique({
      where: { verificationId: verification.id },
    });
    if (!application) {
      throw new BadRequestException({
        code: ENTERPRISE_APPLICATION_NOT_FOUND,
        message: '未找到企业认证审核单',
        data: null,
      });
    }
    if (
      application.reviewStatus !== REVIEW_AWAITING_PAYMENT &&
      application.reviewStatus !== REVIEW_REJECTED
    ) {
      throw new ConflictException({
        code: ENTERPRISE_REVIEW_STATE_CONFLICT,
        message: '当前状态不可提交转账凭证',
        data: null,
      });
    }
    // G2:仅 payment_proof 类驳回可重传截图回 PENDING_REVIEW;enterprise_info/provision_conflict
    // 须重新发起企业认证(重传截图无用),服务端强制,不能靠前端 gate 兜底。
    if (
      application.reviewStatus === REVIEW_REJECTED &&
      application.rejectCategory !== 'payment_proof'
    ) {
      throw new ConflictException({
        code: ENTERPRISE_REVIEW_STATE_CONFLICT,
        message: '该驳回需重新发起企业认证,不能仅重传转账凭证',
        data: null,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      // ⚠️ 与企业管理员转让互斥（同 submitVerification 的那把锁）：
      // 上面的门控在事务**外**读 verification/application，随后这里会把 REJECTED
      // 翻回 PENDING_REVIEW。若与转让交叠，会把一条已死的审核单复活成「在途」——
      // 那条单既不可审核、企业资料为空，又会被转让守卫当成「存活」而拦住后续转让（幽灵单）。
      // 因此取同一把 users 行锁，并在锁内复查「该用户是否已成为企业主体」与该单是否还在。
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM users
        WHERE id = ${userId}
        FOR UPDATE
      `);
      const identityInLock = await tx.userIdentityState.findUnique({
        where: { userId },
        select: { currentType: true },
      });
      if (identityInLock?.currentType === 'ENTERPRISE') {
        throw new ConflictException({
          code: ENTERPRISE_REVIEW_STATE_CONFLICT,
          message: '企业账户已开通，无法重新提交认证',
          data: null,
        });
      }
      // 锁内复查该实名是否还归本人所有（转让会把它迁走 / 让位会把它标记为已释放）。
      const ownedInLock = await tx.userVerification.findUnique({
        where: { id: verification.id },
        // ⚠️ releasedAt 必须一起读并判（评审 P2）：软释放不改 userId，
        // 所以「已释放但仍属本人」的行在只看 userId 的复查上是放行的。
        select: { userId: true, releasedAt: true },
      });
      if (!ownedInLock || ownedInLock.userId !== userId || ownedInLock.releasedAt) {
        throw new ConflictException({
          code: ENTERPRISE_REVIEW_STATE_CONFLICT,
          message: '企业认证状态已变化，请刷新后重试',
          data: null,
        });
      }

      if (this.subjects?.enabled) await this.subjects.assertClaim(tx, verification.id, userId);
      // 重传：旧转账截图 superseded（若与本次不同）。新流程无截图时清空旧引用。
      if (application.paymentProofFileId && application.paymentProofFileId !== proof?.id) {
        await tx.enterpriseVerificationFile.updateMany({
          where: { id: application.paymentProofFileId, status: 'active' },
          data: { status: 'superseded' },
        });
      }
      if (proof) {
        await tx.enterpriseVerificationFile.update({
          where: { id: proof.id },
          data: { verificationId: verification.id },
        });
      }
      // ⚠️ 精确 CAS 而不是无条件 update（评审 P2）：运营的 approve 可能在本请求读到状态之后、
      // 拿到锁之前就提交完成；此时 identityState 还不是 ENTERPRISE（要等 markActive），
      // 所以锁内那道 identity 复查挡不住 —— 无条件 update 会把刚 APPROVED 的单打回
      // PENDING_REVIEW，等于用户单方面撤销了一次通过。
      const resubmitted = await tx.enterpriseOnboardingApplication.updateMany({
        where: {
          verificationId: verification.id,
          reviewStatus: application.reviewStatus,
        },
        data: {
          reviewStatus: REVIEW_PENDING_REVIEW,
          paymentProofFileId: proof?.id ?? null,
          paymentReference: body.paymentReference?.trim()?.slice(0, 128) || null,
          paymentAmount,
          paymentSubmittedAt: new Date(),
          // 重传即清上一轮驳回原因。
          rejectCategory: null,
          rejectReason: null,
        },
      });
      if (resubmitted.count !== 1) {
        throw new ConflictException({
          code: ENTERPRISE_REVIEW_STATE_CONFLICT,
          message: '企业认证状态已变化，请刷新后重试',
          data: null,
        });
      }
      await tx.userVerificationEvent.create({
        data: {
          userId,
          type: VerificationType.ENTERPRISE,
          action: 'PAYMENT_SUBMITTED',
          operatorType: 'USER',
          operatorId: userId,
          detail: {
            paymentAmount: paymentAmount.toString(),
            ...(proof ? { paymentProofFileId: proof.id } : {}),
          } as Prisma.InputJsonValue,
        },
      });
    });

    return this.getEnterpriseStatus(userId);
  }

  private parsePaymentAmount(value: unknown): Prisma.Decimal | null {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const raw = String(value).trim();
    if (!raw || !/^\d+(\.\d{1,2})?$/.test(raw)) return null;
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    const amount = new Prisma.Decimal(raw);
    if (amount.lte(0)) return null;
    return amount;
  }

  /**
   * 运营审核（internal，方案 §4.2 第3点）：approve（幂等→startProvisioning）/ reject（带分类）/
   * void（仅翻审核态，不碰 billing）。approve 对「APPROVED 但 provisioning≠ACTIVE」的幽灵态允许再次触发（G5）。
   */
  async reviewEnterpriseVerification(
    verificationId: string,
    opts: {
      action: 'approve' | 'reject' | 'void';
      operatorId: string | null;
      rejectCategory?: RejectCategory;
      rejectReason?: string;
      note?: string;
    },
  ): Promise<EnterpriseAggregateStatus> {
    const verification = await this.prisma.userVerification.findUnique({
      where: { id: verificationId },
    });
    if (!verification || verification.type !== VerificationType.ENTERPRISE) {
      throw new BadRequestException({
        code: 'enterprise_verification_not_found',
        message: '未找到该企业实名记录',
        data: null,
      });
    }
    if (verification.releasedAt) {
      // 已释放（企业已转让）：只可读，不可再流转。绝不能把它当普通 REJECTED 再幂等 reject
      // 一次 —— 那会产生新的审核事件与状态，污染已经结案的历史。
      throw new ConflictException({
        code: ENTERPRISE_APPLICATION_RELEASED,
        message: '该企业认证主体已释放（企业已转让），历史单不可再审核',
        data: null,
      });
    }
    const application = await this.prisma.enterpriseOnboardingApplication.findUnique({
      where: { verificationId },
    });
    if (!application) {
      throw new BadRequestException({
        code: ENTERPRISE_APPLICATION_NOT_FOUND,
        message: '未找到企业认证审核单',
        data: null,
      });
    }

    if (opts.action === 'approve') {
      return this.approveApplication(verification, application, opts.operatorId);
    }
    if (opts.action === 'reject') {
      // 态前置(纵深防御):只允许对待付款/待审核单驳回;APPROVED/已开通不可 reject,
      // 否则会产生 reviewStatus=REJECTED 但 currentType=ENTERPRISE 的矛盾幽灵态且无出口。
      if (
        application.reviewStatus !== REVIEW_AWAITING_PAYMENT &&
        application.reviewStatus !== REVIEW_PENDING_REVIEW
      ) {
        throw new ConflictException({
          code: ENTERPRISE_REVIEW_STATE_CONFLICT,
          message: '当前状态不可驳回',
          data: null,
        });
      }
      const category: RejectCategory =
        opts.rejectCategory === 'enterprise_info' ? 'enterprise_info' : 'payment_proof';
      return this.rejectApplication(verification.userId, verificationId, {
        // CAS 的精确期望值 = 本次请求读到的状态。
        expectedReviewStatus: application.reviewStatus,
        rejectCategory: category,
        rejectReason: opts.rejectReason,
        note: opts.note,
        operatorId: opts.operatorId,
      });
    }
    // void（G1 出口）：仅 provisioning=FAILED_FINAL 的申请可作废退回。
    return this.voidApplication(verification.userId, verificationId, {
      note: opts.note,
      operatorId: opts.operatorId,
    });
  }

  private async approveApplication(
    verification: {
      id: string;
      userId: string;
      enterpriseName: string | null;
      uscc: string | null;
      verifiedAt: Date | null;
    },
    application: { reviewStatus: string },
    operatorId: string | null,
  ): Promise<EnterpriseAggregateStatus> {
    const provisioning = await this.prisma.enterpriseAccountProvisioning.findUnique({
      where: { verificationId: verification.id },
    });
    const alreadyActive = provisioning?.status === 'ACTIVE';
    // ⚠️ 回收中/已回收一律不可再审核通过（合并评审 P1）。
    //
    // 不加这道闸的后果不是「多一次尝试」而是 **500 + 假审计**：批一的
    // resetProvisioningForReentry 白名单是 PENDING/VERIFYING/FAILED_RETRYABLE/FAILED_FINAL，
    // 没有 VOIDING/VOIDED ⇒ 0 行 ⇒ ProvisioningStateFencedError；而它在 CAS **之后**才跑
    // （那是为了避免并发 reject 抢先时产生副作用），于是 APPROVED 与 REVIEW_APPROVED 事件已经
    // 提交、reset 才抛错 ⇒ 500。重试时 canApprove 又接受「已 APPROVED 且非 ACTIVE」的补偿态
    // ⇒ 每点一次就多写一条 REVIEW_APPROVED 事件，无上限。
    //
    // 这里**不能**改成「把 VOIDED 加进 reset 白名单」——那会绕过批一的回收栅栏。
    if (provisioning?.status === 'VOIDING' || provisioning?.status === 'VOIDED') {
      throw new ConflictException({
        code: ENTERPRISE_REVIEW_STATE_CONFLICT,
        message: provisioning.status === 'VOIDING'
          ? '该企业开通正在作废回收中，无法审核通过'
          : '该企业开通已作废，无法审核通过；如需重新开通请让用户重新提交认证',
        data: null,
      });
    }
    // 门控：PENDING_REVIEW 首次通过；或补偿态（已 APPROVED 但 provisioning≠ACTIVE，G5）。
    const canApprove =
      application.reviewStatus === REVIEW_PENDING_REVIEW ||
      (application.reviewStatus === REVIEW_APPROVED && !alreadyActive);
    if (!canApprove) {
      throw new ConflictException({
        code: ENTERPRISE_REVIEW_STATE_CONFLICT,
        message: alreadyActive ? '企业账户已开通' : '当前状态不可审核通过',
        data: null,
      });
    }

    const payload = {
      userId: verification.userId,
      verificationId: verification.id,
      enterpriseName: verification.enterpriseName ?? '',
      uscc: verification.uscc ?? '',
      verifiedAt: (verification.verifiedAt ?? new Date()).toISOString(),
    };

    // ⚠️ 残留检查必须**只读**地先做（评审 P1）：它是拒绝审核的理由，不能等 CAS 之后才发现。
    // 真正的复位（会写 provisioning + 重排 outbox）挪到 CAS 成功之后 —— 否则并发 reject 抢先
    // CAS 成功时，approve 虽返回 409，却已经把 provisioning 改回 PENDING 并重排了 outbox，
    // worker 随后仍可能把这条已被驳回（甚至已释放）的主体开通。
    if (provisioning?.status === 'FAILED_FINAL' && provisioning.billingAccountId) {
      throw new ConflictException({
        code: ENTERPRISE_PROVISION_RESIDUE,
        message: '存在历史开通残留账户，请先按运维手册释放后再审核通过',
        data: null,
      });
    }

    // 置 APPROVED + 落事件（同事务）。
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM users
        WHERE id = ${verification.userId}
        FOR UPDATE
      `);
      // ⚠️ 条件更新（评审 P1）：approve 在事务外读状态，期间企业管理员转让可能已完成
      // （写释放标记 + 删掉实名行）。若无条件写 APPROVED，stale approve 会给一条已释放的单
      // 置通过，随后 startProvisioning 为**已删除的** verification 重新建账，
      // 甚至把 UserIdentityState.currentVerificationId 指回已删 id。
      // affected !== 1 即抛错 ⇒ 下面的 startProvisioning 根本不会被调到。
      // ⚠️ 事务内复查主体未释放（评审 P1）：入口那次检查在事务**外**，
      // 期间企业管理员转让可能已完成并把该实名标记为已释放。
      const live = await tx.userVerification.findUnique({
        where: { id: verification.id },
        select: { releasedAt: true },
      });
      if (!live || live.releasedAt) {
        throw new ConflictException({
          code: ENTERPRISE_APPLICATION_RELEASED,
          message: '该企业认证主体已释放（企业已转让），历史单不可再审核',
          data: null,
        });
      }
      if (this.subjects?.enabled) await this.subjects.assertClaim(tx, verification.id, verification.userId);
      // CAS 带本次读到的精确期望状态（不是状态集合）。
      const approved = await tx.enterpriseOnboardingApplication.updateMany({
        where: {
          verificationId: verification.id,
          reviewStatus: application.reviewStatus,
        },
        data: {
          reviewStatus: REVIEW_APPROVED,
          reviewedBy: operatorId,
          reviewedAt: new Date(),
          rejectCategory: null,
          rejectReason: null,
        },
      });
      if (approved.count !== 1) {
        throw new ConflictException({
          code: ENTERPRISE_REVIEW_STATE_CONFLICT,
          message: '企业认证状态已变化，请刷新后重试',
          data: null,
        });
      }
      // ⚠️ 补偿态（本次读到的已经是 APPROVED）不再重复写事件（合并评审 P1）：
      // 审核事件不是幂等写，运营每点一次「审核通过」就会多一条历史上没发生过的 REVIEW_APPROVED。
      if (application.reviewStatus !== REVIEW_APPROVED) {
        await tx.userVerificationEvent.create({
          data: {
            userId: verification.userId,
            type: VerificationType.ENTERPRISE,
            action: 'REVIEW_APPROVED',
            operatorType: 'ADMIN',
            operatorId,
          },
        });
      }
    });

    // CAS 已成功，此刻才允许产生副作用。
    // 受控重入复位（void 后重认证再 approve）：复位同一 provisioning 行 + 同步 tenant 名 + forceRedrive。
    try {
      await this.enterpriseProvisioning.resetProvisioningForReentry(payload);
    } catch (err) {
      // 状态在 CAS 之后被改走（例如并发进入作废）⇒ 409 而不是 500（合并评审 P1）。
      if (err instanceof ProvisioningStateFencedError) {
        throw new ConflictException({
          code: ENTERPRISE_REVIEW_STATE_CONFLICT,
          message: '企业开通状态已变化（可能正在作废回收），请刷新后重试',
          data: null,
        });
      }
      if ((err as Error).message === EnterpriseProvisioningService.PROVISION_RESIDUE) {
        throw new ConflictException({
          code: ENTERPRISE_PROVISION_RESIDUE,
          message: '存在历史开通残留账户，请先按运维手册释放后再审核通过',
          data: null,
        });
      }
      throw err;
    }
    // 触发开通（幂等：upsert PENDING + 幂等键，重复安全，G5）。失败不回滚 APPROVED（provisioning 维度反映）。
    try {
      await this.enterpriseProvisioning.startProvisioning(payload);
    } catch (err) {
      this.logger.warn(
        `enterprise provisioning kickoff after approve failed verificationId=${verification.id}: ${(err as Error).message}`,
      );
    }
    return this.getEnterpriseStatus(verification.userId);
  }

  /**
   * 驳回的事务内核（议题二批一）。
   * ⚠️ 「作废退回」的终态写回必须与本函数在**同一个 tx** 内：
   * 直接调 `rejectApplication()` 会独立提交，出现「审核事件已提交、外层终态 CAS 事务随后回滚」，
   * 而 `userVerificationEvent.create()` **不是幂等写**（无唯一约束）⇒ 恰好一次就失效了。
   */
  /**
   * 驳回的写入本体，被「正常驳回」与「作废退回」两条路径共用。
   *
   * ⚠️ CAS 带**本次读到的精确期望状态**（本分支）：只判「未释放」不够 —— 另一请求先把它改成
   * APPROVED 后，stale reject 仍能改回 REJECTED。
   *
   * ⚠️ 命中 0 行时**返回 false 而不是抛 409**：core 不该决定 HTTP 语义。普通驳回把它映射成
   * 409；作废退回则映射成「整笔回滚 + 走幂等/冲突判定」。
   */
  private async rejectApplicationCore(
    tx: Prisma.TransactionClient,
    userId: string,
    verificationId: string,
    opts: {
      /** 本次请求读到的状态，用作 CAS 的精确期望值。 */
      expectedReviewStatus: string;
      rejectCategory: RejectCategory;
      rejectReason?: string;
      note?: string;
      operatorId: string | null;
    },
  ): Promise<boolean> {
    const rejected = await tx.enterpriseOnboardingApplication.updateMany({
      where: { verificationId, reviewStatus: opts.expectedReviewStatus },
      data: {
        reviewStatus: REVIEW_REJECTED,
        rejectCategory: opts.rejectCategory,
        rejectReason: opts.rejectReason?.slice(0, 500) ?? null,
        reviewNote: opts.note?.slice(0, 500) ?? null,
        reviewedBy: opts.operatorId,
        reviewedAt: new Date(),
      },
    });
    // 0 行 ⇒ 状态已变，事件也不该落（否则历史里会多一条没发生过的驳回）。
    if (rejected.count !== 1) return false;
    await tx.userVerificationEvent.create({
      data: {
        userId,
        type: VerificationType.ENTERPRISE,
        action: 'REVIEW_REJECTED',
        operatorType: 'ADMIN',
        operatorId: opts.operatorId,
        detail: { rejectCategory: opts.rejectCategory } as Prisma.InputJsonValue,
      },
    });
    return true;
  }

  private async rejectApplication(
    userId: string,
    verificationId: string,
    opts: {
      /** 本次请求读到的状态，用作 CAS 的精确期望值。 */
      expectedReviewStatus: string;
      rejectCategory: RejectCategory;
      rejectReason?: string;
      note?: string;
      operatorId: string | null;
    },
  ): Promise<EnterpriseAggregateStatus> {
    // 薄封装：自开事务并调 core，保证两条路径（正常驳回 / 作废退回）语义完全一致。
    await this.prisma.$transaction(async (tx) => {
      // ⚠️ 与转让/提交/审核共享同一把 users 行锁（本分支）：入口那次检查在事务**外**，
      // 期间企业管理员转让可能已完成并把该实名标记为已释放。
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM users
        WHERE id = ${userId}
        FOR UPDATE
      `);
      const live = await tx.userVerification.findUnique({
        where: { id: verificationId },
        select: { releasedAt: true },
      });
      if (!live || live.releasedAt) {
        throw new ConflictException({
          code: ENTERPRISE_APPLICATION_RELEASED,
          message: '该企业认证主体已释放（企业已转让），历史单不可再审核',
          data: null,
        });
      }
      if (this.subjects?.enabled) await this.subjects.assertClaim(tx, verificationId, userId);
      // core 的 CAS 命中 0 行 ⇒ 状态在读之后被人改了。普通驳回把它映射成 409。
      const ok = await this.rejectApplicationCore(tx, userId, verificationId, opts);
      if (!ok) {
        throw new ConflictException({
          code: ENTERPRISE_REVIEW_STATE_CONFLICT,
          message: '企业认证状态已变化，请刷新后重试',
          data: null,
        });
      }
    });
    return this.getEnterpriseStatus(userId);
  }

  /**
   * 「作废退回」/「继续作废」（议题二批一）。设计依据：§2.2b-1。
   *
   * 旧实现只调 `rejectApplication()` 写个 REJECTED，**完全不释放 billing 侧资源**
   * （不 detach tenant、不失活成员、不 suspend 账户）—— 这正是「认证驳回后企业绑定残留」的根因。
   *
   * 四步编排：
   *   ① `FAILED_FINAL → VOIDING` 条件更新（0 行 ⇒ 按统一契约重读状态给 200/409）
   *   ② 抢执行权租约（闸在 user 库 —— 状态在这边）
   *   ③ 调 billing 复合回收（按 verificationId）
   *   ④ 同事务「带 owner CAS 写 VOIDED + 清两列 + rejectApplicationCore」，affected_rows 必须为 1
   */
  /**
   * 进入 VOIDING 之前确认 billing 的回收链路可用（消除镜像顺序依赖）。
   *
   * 用只读的 reconcile 端点探：它与写端点 `void-provisioning` 在**同一批**白名单里，
   * 读得通就说明写也放行了。探针失败**只在能确定 billing 侧不可用时**才拦 ——
   * 其它错误（网络抖动 / 5xx）不该阻止运营做作废，那些交给后面的步骤③ 去处理。
   */
  private async assertVoidRecyclingAvailable(verificationId: string): Promise<void> {
    try {
      await this.billingEnterprise.reconcileEnterpriseProvisioning(verificationId);
    } catch (err) {
      if (this.isDefinitelyNotExecuted(err)) {
        throw new ServiceUnavailableException({
          code: ENTERPRISE_VOID_RECYCLING_UNAVAILABLE,
          message: '企业资源回收服务暂不可用，请稍后重试（未产生任何中间状态）',
          data: null,
        });
      }
      // 其它错误不拦：让步骤③ 去判定，它有更强的证据（真正调过写端点）。
    }
  }

  /**
   * 这个错误是否**确定**意味着 billing 侧没有执行任何写入。
   *
   * 只认 403（未被内部白名单放行）与 404（路由不存在）—— 这两者都发生在**进入业务逻辑之前**。
   * 502/504/超时/其它 5xx 一律**不算**：那时 billing 可能已经提交了不可逆的回收，
   * 按「没执行」处理会造成「资源已释放、状态却说没作废」的更坏的不一致。
   */
  private isDefinitelyNotExecuted(err: unknown): boolean {
    const status = (err as { status?: unknown })?.status;
    return status === 403 || status === 404;
  }

  private async voidApplication(
    userId: string,
    verificationId: string,
    opts: { note?: string; operatorId: string | null },
  ): Promise<EnterpriseAggregateStatus> {
    const execToken = randomUUID();
    const leaseMs = this.voidExecLeaseMs();

    // ① FAILED_FINAL → VOIDING（首次发起）。
    // ⚠️ 时间一律用**数据库 now()**：多实例时钟偏移会造成提前接管，
    // 或把租约写到未来而长时间无法接管。故首次 claim 与抢占都走原生 SQL。
    //
    // ⚠️ EXISTS 那半句是**承重**的（合并评审 P1）：作废退回只对「审核已通过」的单成立，
    // 而这个条件必须放在**这里**、不能放在方法入口。放入口会打坏批一的三分支幂等契约
    // （VOIDED 之后 app 已是 REJECTED，重复点击本该走 VOIDED→200）；而完全不放，则存在一条
    // 无需竞态的确定性路径：app 被「重新提交」改成 AWAITING_PAYMENT 后，
    // 本方法会先提交 FAILED_FINAL→VOIDING、跑完**不可逆**的 billing 复合回收，
    // 再在步骤④ 的 CAS(expected=APPROVED) 上命中 0 行而整笔回滚 ⇒ 状态永久停在 VOIDING，
    // 且每次租约到期都重复执行一遍回收。
    //
    // 放在这里的效果：首次发起时若 app 不是 APPROVED ⇒ started=0 ⇒ 落到下面的租约分支 ⇒
    // 非 VOIDING 行同样 0 行 ⇒ voidConflictOrIdempotent 返回 409 VOID_STATE_CHANGED。
    // 重复点击（状态已 VOIDING/VOIDED）压根走不到这条 SQL 的 WHERE 真值，语义不受影响。
    // ⚠️ 护栏①：进 VOIDING **之前**确认 billing 的回收链路已就绪（评审 P0）。
    //
    // 没有它就存在**镜像顺序依赖**：user 先上、billing 写端点还没有时，步骤① 已经把状态改成
    // VOIDING，随后调 billing 拿到 403（旧白名单不含新路径）⇒ 步骤④ 不执行 ⇒ VOIDING 落库
    // 而没有任何后台推进器，运营只能反复点。
    //
    // 探针用的是**只读**端点（reconcile），它与写端点在同一批白名单里 ——
    // 读得通就说明写也放行了。未就绪时压根不进中间态，返回 503 让运营稍后重试。
    await this.assertVoidRecyclingAvailable(verificationId);

    const started = await this.prisma.$executeRaw`
      UPDATE "enterprise_account_provisionings"
      SET "status" = 'VOIDING', "void_exec_owner" = ${execToken}, "void_exec_at" = now()
      WHERE "verification_id" = ${verificationId} AND "status" = 'FAILED_FINAL'
        AND EXISTS (
          SELECT 1 FROM "enterprise_onboarding_applications"
           WHERE "verification_id" = ${verificationId}
             AND "review_status" = ${REVIEW_APPROVED}
        )
    `;

    if (started === 0) {
      // 不是首次发起：可能是「继续作废」，也可能状态已变。抢执行权租约。
      // 三种可接管情形：owner 空 / at 空（脏行，否则永久不可接管）/ 已过期。
      const claimed = await this.prisma.$executeRaw`
        UPDATE "enterprise_account_provisionings"
        SET "void_exec_owner" = ${execToken}, "void_exec_at" = now()
        WHERE "verification_id" = ${verificationId}
          AND "status" = 'VOIDING'
          AND (
            "void_exec_owner" IS NULL
            OR "void_exec_at" IS NULL
            OR "void_exec_at" < now() - ${`${Math.round(leaseMs / 1000)} seconds`}::interval
          )
      `;
      if (claimed === 0) {
        // 0 行只有两种情形：租约被活跃持有，或状态已变。统一走三分支契约（内部会重读状态）。
        return this.voidConflictOrIdempotent(userId, verificationId);
      }
    }

    // 本次是否由我把状态从 FAILED_FINAL 推进 VOIDING（区别于「继续作废」的接管）。
    // 这个布尔决定 403/404 时能不能回滚 —— 见护栏② 里的说明。
    const enteredVoidingHere = started === 1;

    const provisioning = await this.prisma.enterpriseAccountProvisioning.findUnique({
      where: { verificationId },
    });

    // ③ billing 复合回收。幂等由资源状态条件更新保证；返回的变更计数在重放时为 0，不作判定依据。
    try {
      await this.billingEnterprise.voidEnterpriseProvisioning({
        verificationId,
        reason: `void_application:${opts.operatorId ?? 'system'}`,
      });
    } catch (err) {
      // ⚠️ 护栏②：只对**明确的 403/404** 回滚中间态（评审 P0）。
      //
      // 这两个状态码意味着 billing 侧**确定没有执行**（路由不存在 / 未被白名单放行），
      // 典型场景是滚动发布期「探针命中新实例、POST 命中旧实例」。此时把 VOIDING 用 owner CAS
      // 退回 FAILED_FINAL，运营看到的仍是可作废的原状态，不留中间态。
      //
      // ⚠️ 502/超时/5xx **绝不回滚**：那时 billing 可能已经提交了不可逆的回收，
      // 回滚状态会造成「资源已释放、状态却说没作废」的更坏的不一致。那些错误照常抛出，
      // 靠「继续作废」的幂等重放收敛。
      if (this.isDefinitelyNotExecuted(err)) {
        // ⚠️ 只有 VOIDING 是**本次**写进去的才能回滚（复核 P1）。
        //
        // 403/404 只能证明「本次 HTTP 没执行」，**不能**证明「历史上没执行」。
        // 「继续作废」的接管路径（started=0、claimed=1）意味着上一次可能已经跑完了不可逆回收
        // （墓碑已落、tenant 已解绑、账户已 suspend）而只是没走到第④步。此时把状态退回
        // FAILED_FINAL 就制造出「资源已释放、状态却说没作废」——用户重提被墓碑 409 拒、
        // 且没有后台推进器，正是本文件反复要避免的那种更坏的不一致。
        //
        // 接管路径下只释放租约（status 保持 VOIDING），让下一次点击能立刻重试。
        if (enteredVoidingHere) {
          await this.prisma.$executeRaw`
            UPDATE "enterprise_account_provisionings"
            SET "status" = 'FAILED_FINAL', "void_exec_owner" = NULL, "void_exec_at" = NULL
            WHERE "verification_id" = ${verificationId}
              AND "status" = 'VOIDING'
              AND "void_exec_owner" = ${execToken}
          `;
        } else {
          await this.prisma.$executeRaw`
            UPDATE "enterprise_account_provisionings"
            SET "void_exec_owner" = NULL, "void_exec_at" = NULL
            WHERE "verification_id" = ${verificationId}
              AND "status" = 'VOIDING'
              AND "void_exec_owner" = ${execToken}
          `;
        }
        throw new ServiceUnavailableException({
          code: ENTERPRISE_VOID_RECYCLING_UNAVAILABLE,
          message: enteredVoidingHere
            ? '企业资源回收服务暂不可用，请稍后重试（未产生任何中间状态）'
            : '企业资源回收服务暂不可用；本单仍处于作废中，请稍后点「继续作废」重试',
          data: null,
        });
      }
      throw err;
    }

    // ④ 终态写回 **必须带 owner CAS**：少了它，A 租约过期、B 接管后，迟到的 A 仍能写 VOIDED、
    // 清掉 B 的 owner，并**重复写一遍审核事件**（审核事件不是幂等写）。
    const rejectReason = this.userFacingProvisioningFailure(provisioning?.lastError);
    const settled = await this.prisma.$transaction(async (tx) => {
      const affected = await tx.enterpriseAccountProvisioning.updateMany({
        where: { verificationId, status: 'VOIDING', voidExecOwner: execToken },
        data: { status: 'VOIDED', voidExecOwner: null, voidExecAt: null },
      });
      if (affected.count !== 1) return false;
      // core 的 CAS 期望值：作废退回只对**审核已通过**的单成立（步骤②的门控已确认）。
      // 命中 0 行 ⇒ 审核单在此期间被改走 ⇒ 整笔回滚，交给三分支契约判定，
      // 而不是抛 409 —— 重复点击本该走 VOIDED→200 幂等分支。
      const ok = await this.rejectApplicationCore(tx, userId, verificationId, {
        expectedReviewStatus: REVIEW_APPROVED,
        rejectCategory: 'provision_conflict',
        rejectReason,
        note: opts.note,
        operatorId: opts.operatorId,
      });
      if (!ok) return false;
      return true;
    });

    if (!settled) {
      // 0 行 ⇒ 已被接管或状态已变：整笔回滚（未写审核事件）。
      // 复用与步骤②相同的三分支契约：VOIDED→200 / VOIDING→409 IN_PROGRESS / 其它→409 STATE_CHANGED。
      return this.voidConflictOrIdempotent(userId, verificationId);
    }

    return this.getEnterpriseStatus(userId);
  }

  /**
   * 「继续作废」的统一返回契约（三分支，按**实际状态**区分，不二义）：
   * `VOIDED` ⇒ 幂等成功 200（重复点击）；`VOIDING` ⇒ 409 `VOID_IN_PROGRESS`（并发点击）；
   * 其它 ⇒ 409 `VOID_STATE_CHANGED`（如已被重提改回 PROVISIONING），要求重新巡检。
   * 三者都不产生二次 detach/失活。
   */
  private async voidConflictOrIdempotent(
    userId: string,
    verificationId: string,
  ): Promise<EnterpriseAggregateStatus> {
    const current = await this.prisma.enterpriseAccountProvisioning.findUnique({
      where: { verificationId },
      select: { status: true },
    });
    if (current?.status === 'VOIDED') return this.getEnterpriseStatus(userId);
    throw new ConflictException({
      code: ENTERPRISE_REVIEW_STATE_CONFLICT,
      message:
        current?.status === 'VOIDING'
          ? '作废正在执行中，请稍后重试'
          : '作废状态已变化，请重新查看后再操作',
      data: { code: current?.status === 'VOIDING' ? 'VOID_IN_PROGRESS' : 'VOID_STATE_CHANGED' },
    });
  }

  /** 执行权租约时长。默认 120s（见设计稿【实现期定稿项】矩阵）。 */
  private voidExecLeaseMs(): number {
    const raw = Number.parseInt(this.config?.get<string>('ENTERPRISE_VOID_EXEC_LEASE_MS') ?? '', 10);
    return Number.isFinite(raw) && raw > 0 ? raw : 120_000;
  }

  private userFacingProvisioningFailure(reason?: string | null): string {
    if (reason?.includes('enterprise_uscc_conflict')) {
      return '该统一社会信用代码已绑定其他企业账户，请联系平台运营处理';
    }
    return '企业账户开通失败，请联系平台运营处理';
  }

  /**
   * 审核队列列表（internal，admin 待审核数据源，方案 §4.2 第2点）。approve 前尚无 billing account，
   * 故队列必须来自 user application list。支持 reviewStatus/provisioningStatus/search/userId/分页。
   */
  async listEnterpriseOnboardingApplications(query: {
    reviewStatus?: string;
    provisioningStatus?: string;
    search?: string;
    userId?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: unknown[]; total: number; page: number; pageSize: number }> {
    const page = query.page && query.page > 0 ? query.page : 1;
    const pageSize = query.pageSize && query.pageSize > 0 ? Math.min(query.pageSize, 100) : 20;

    const where: Prisma.EnterpriseOnboardingApplicationWhereInput = {};
    if (query.reviewStatus) where.reviewStatus = query.reviewStatus;
    if (query.userId) where.userId = query.userId;
    if (query.search) {
      where.OR = [
        { applicationNo: { contains: query.search, mode: 'insensitive' } },
        { verificationId: query.search },
        { userId: query.search },
      ];
    }
    // provisioningStatus 过滤必须在分页/计数之前收窄(否则先分页后内存过滤会短页 + total 错乱)。
    // provisioning 行只在 approve 后才有,故先按状态查出命中的 verificationId 再约束 where。
    if (query.provisioningStatus) {
      // 「开通失败(FINAL)」筛选必须同时看到 VOIDING：首次点「作废退回」后状态就变成 VOIDING，
      // 而「继续作废」的入口就在这张列表上；只筛 FAILED_FINAL 会让该单立刻消失，
      // 与验收里「刷新页面后按钮仍可见」直接冲突。
      //
      // ⚠️ 拓宽放在**服务端**而不是让前端传多值（复核 P1）：前端传 CSV 会造出**新的顺序依赖**
      // —— 新 admin 配旧 user-api 时，旧实现按单值等值匹配 'FAILED_FINAL,VOIDING' ⇒ 0 行
      // ⇒ 列表恒空，运营连 FAILED_FINAL 单都看不到，比改动前更差。
      // 放在服务端后四种上线组合都安全：
      //   新 admin + 旧 user ⇒ 只看到 FAILED_FINAL（降级但不空）；
      //   旧 admin + 新 user ⇒ 自动拓宽，行为正确；两新/两旧 ⇒ 各自正确。
      const requested = query.provisioningStatus
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
      const wanted = requested.includes(VOID_RECOVERY_ENTRY_STATUS)
        ? Array.from(new Set([...requested, 'VOIDING']))
        : requested;
      const provRows = await this.prisma.enterpriseAccountProvisioning.findMany({
        // 空输入（如 provisioningStatus=','）不能退化成「不过滤」——那会返回所有有开通记录的单。
        where: { status: { in: wanted } },
        select: { verificationId: true },
      });
      where.verificationId = { in: provRows.length ? provRows.map((p) => p.verificationId) : ['__none__'] };
    }

    const [applications, total] = await this.prisma.$transaction([
      this.prisma.enterpriseOnboardingApplication.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.enterpriseOnboardingApplication.count({ where }),
    ]);

    const verificationIds = applications.map((a) => a.verificationId);
    const [verifications, provisionings] = await Promise.all([
      this.prisma.userVerification.findMany({ where: { id: { in: verificationIds } } }),
      this.prisma.enterpriseAccountProvisioning.findMany({
        where: { verificationId: { in: verificationIds } },
      }),
    ]);
    const vById = new Map(verifications.map((v) => [v.id, v]));
    const pByVerification = new Map(provisionings.map((p) => [p.verificationId, p]));

    const items = applications.map((a) => {
      const v = vById.get(a.verificationId);
      const p = pByVerification.get(a.verificationId);
      return {
        applicationId: a.id,
        applicationNo: a.applicationNo,
        verificationId: a.verificationId,
        userId: a.userId,
        enterpriseName: v?.enterpriseName ?? null,
        uscc: v?.uscc ?? null,
        reviewStatus: a.reviewStatus,
        provisioningStatus: p?.status ?? null,
        paymentAmount: a.paymentAmount,
        paymentSubmittedAt: a.paymentSubmittedAt,
        reviewedAt: a.reviewedAt,
        lastError: p?.lastError ?? null,
        hasPaymentProof: Boolean(a.paymentProofFileId),
        releasedAt: v?.releasedAt ?? null,
        actionable: !v?.releasedAt,
      };
    });

    return { items, total, page, pageSize };
  }

  /** 审核详情（internal，方案 §4.2 第2点）。敏感 URL 不在详情内直接返回（另走 payment-proof-url）。 */
  async getEnterpriseOnboardingApplication(applicationId: string): Promise<unknown> {
    const application = await this.prisma.enterpriseOnboardingApplication.findUnique({
      where: { id: applicationId },
    });
    if (!application) {
      throw new BadRequestException({
        code: ENTERPRISE_APPLICATION_NOT_FOUND,
        message: '未找到企业认证审核单',
        data: null,
      });
    }
    const [verification, provisioning] = await Promise.all([
      this.prisma.userVerification.findUnique({ where: { id: application.verificationId } }),
      this.prisma.enterpriseAccountProvisioning.findUnique({
        where: { verificationId: application.verificationId },
      }),
    ]);
    return {
      applicationId: application.id,
      applicationNo: application.applicationNo,
      verificationId: application.verificationId,
      userId: application.userId,
      // 审核视图有意展示完整（不脱敏）企业名/USCC，供对账（Sec-4，由 forwarded permission 收口 + 审计）。
      // 软释放后实名行不会消失，直接读它即可（不再需要快照兜底）。
      enterpriseName: verification?.enterpriseName ?? null,
      uscc: verification?.uscc ?? null,
      reviewStatus: application.reviewStatus,
      provisioningStatus: provisioning?.status ?? null,
      verifyOutcome: application.verifyOutcome,
      verifiedAt: application.verifiedAt,
      paymentReference: application.paymentReference,
      paymentAmount: application.paymentAmount,
      paymentSubmittedAt: application.paymentSubmittedAt,
      hasPaymentProof: Boolean(application.paymentProofFileId),
      hasLicense: Boolean(verification?.licenseObjectKey),
      // 主体已释放（企业已转让）⇒ 只可读，不可再流转。运营端可据此隐藏审核按钮。
      releasedAt: verification?.releasedAt ?? null,
      releaseReason: verification?.releaseReason ?? null,
      actionable: !verification?.releasedAt,
      rejectCategory: application.rejectCategory,
      rejectReason: application.rejectReason,
      reviewNote: application.reviewNote,
      reviewedBy: application.reviewedBy,
      reviewedAt: application.reviewedAt,
      tenantId: provisioning?.tenantId ?? null,
      billingAccountId: provisioning?.billingAccountId ?? null,
      lastError: provisioning?.lastError ?? null,
    };
  }

  /**
   * 转账凭证短时效签名 URL（internal，方案 §4.2 第3点）。按 verificationId + kind=payment_proof 找 active
   * 文件 object key，签发；object key 不外发。对齐 getEnterpriseLicenseUrl。
   */
  async getEnterprisePaymentProofUrl(
    verificationId: string,
  ): Promise<{ url: string; expiresInSeconds: number }> {
    const objectKey = await this.licenseFiles.findActiveObjectKey(verificationId, 'payment_proof');
    if (!objectKey) {
      throw new BadRequestException({
        code: 'enterprise_payment_proof_not_found',
        message: '未找到该企业认证的转账凭证',
        data: null,
      });
    }
    const url = await this.licenseFiles.signedUrlForKey(objectKey);
    return { url, expiresInSeconds: 300 };
  }

  private maskedFields(
    type: VerificationType,
    name?: string,
    code?: string,
  ): {
    realNameMasked?: string | null;
    idCardMasked?: string | null;
    enterpriseName?: string | null;
    uscc?: string | null;
  } {
    if (type === VerificationType.ENTERPRISE) {
      return { enterpriseName: name ?? null, uscc: code ?? null };
    }
    return { realNameMasked: maskName(name), idCardMasked: maskIdCard(code) };
  }
}
