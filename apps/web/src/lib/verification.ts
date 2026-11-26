import { api, ApiError } from '@/lib/api-client';
import { withAppBasePath } from '@/lib/api-base';

export type VerificationType = 'PERSONAL' | 'ENTERPRISE';
export type VerificationStatusValue = 'PENDING' | 'VERIFIED' | 'REJECTED';
/** 个人证件类型：内地二代身份证 / 港澳台居民居住证。 */
export type PersonalIdType = 'MAINLAND' | 'HMT';

export interface VerificationItem {
  type: VerificationType | string;
  status: VerificationStatusValue | string;
  verifiedAt: string | null;
  /** 脱敏/公开字段，供 profile「认证信息」展示 */
  realNameMasked?: string | null;
  idCardMasked?: string | null;
  enterpriseName?: string | null;
  uscc?: string | null;
}

export function verificationTypeForTenantType(tenantType?: string | null): VerificationType {
  return tenantType === 'enterprise' ? 'ENTERPRISE' : 'PERSONAL';
}

export function findVerifiedVerification(
  items: VerificationItem[] | null | undefined,
  type: VerificationType | string,
): VerificationItem | undefined {
  return items?.find((item) => item.type === type && item.status === 'VERIFIED');
}

export function hasVerifiedVerification(
  items: VerificationItem[] | null | undefined,
  type: VerificationType | string,
): boolean {
  return Boolean(findVerifiedVerification(items, type));
}

/**
 * 企业二要素 VERIFIED 只是进入企业审核流，不代表企业账号已开通。
 * 当前仍在个人主体时，也要暴露待付款/待审核/驳回入口，直到企业账号真正 VERIFIED/ACTIVE。
 */
export function shouldShowEnterpriseOnboardingStatus(params: {
  currentVerificationType: VerificationType | string;
  enterpriseVerification?: VerificationItem | null;
  enterpriseStatus?: Pick<EnterpriseVerificationStatus, 'verificationBadgeStatus'> | null;
}): boolean {
  if (!params.enterpriseVerification) return false;
  if (params.currentVerificationType === 'ENTERPRISE') return true;
  return params.enterpriseStatus?.verificationBadgeStatus !== 'VERIFIED';
}

export interface EnterpriseWorkspaceVerificationStatus {
  tenantId: string;
  managedByOwner: true;
  verified: boolean;
  /** 企业主体展示名（开通认证名/主区名），不是部门工作区名。 */
  enterpriseName?: string | null;
}

export interface VerificationStatusResult {
  items: VerificationItem[];
  enterpriseWorkspace: EnterpriseWorkspaceVerificationStatus | null;
}

/**
 * 查询当前用户自有的实名记录（已脱敏），并按显式 tenant 获取企业成员
 * 的工作区认证状态。tenantId 由调用方在 TenantContext 就绪后传入，避免使用
 * localStorage 中可能残留的旧工作区。
 */
export function getVerificationStatus(tenantId?: string | null) {
  return api.get<VerificationStatusResult>(
    '/verification/status',
    tenantId ? { tenantId } : { skipTenantHeader: true },
  );
}

export interface SubmitVerificationPayload {
  type: VerificationType;
  /** 个人证件类型（type=PERSONAL 时有意义）：缺省 'MAINLAND'。 */
  idType?: PersonalIdType;
  realName?: string;
  idCard?: string;
  enterpriseName?: string;
  uscc?: string;
  /** 个人信息处理授权同意版本（aliyun 真实核验模式必带，见 REALNAME_CONSENT_VERSION）。 */
  consentVersion?: string;
  /** 企业实名：营业执照文件 id（两阶段上传返回，见 M0 §10.1.7）。 */
  licenseFileId?: string;
}

/** 提交实名认证信息（个人 / 企业）。aliyun 模式经二要素核验，fake 模式（仅联调）直通。 */
export function submitVerification(payload: SubmitVerificationPayload) {
  return api.post<{ verified: boolean; type: string; provisioningStatus?: string }>(
    '/verification/submit',
    payload,
  );
}

/**
 * 企业实名：上传营业执照（multipart）。发生在 submit 之前，返回 licenseFileId 供 submit 携带。
 */
export function uploadEnterpriseLicense(file: File) {
  const form = new FormData();
  form.append('file', file);
  return api.post<{ licenseFileId: string }>('/verification/enterprise/license', form);
}

export interface CorpTransferInfo {
  accountName: string | null;
  bankName: string | null;
  accountNumber: string | null;
  email: string | null;
  hint: string | null;
}

export type EnterpriseReviewStatus =
  | 'AWAITING_PAYMENT'
  | 'PENDING_REVIEW'
  | 'APPROVED'
  | 'REJECTED';

export type EnterpriseRejectCategory =
  | 'payment_proof'
  | 'enterprise_info'
  | 'provision_conflict';

export interface EnterpriseVerificationStatus {
  verificationStatus: string;
  provisioningStatus: string;
  verificationBadgeStatus: 'VERIFYING' | 'VERIFIED' | string;
  displayStatus: string;
  retryable: boolean;
  tenantId: string | null;
  billingAccountId: string | null;
  lastError: string | null;
  // 旧流程兼容字段：当前个人/企业主体显式切换，不再驱动前端自动切 tenant。
  needsTenantSwitch?: boolean;
  // review 维度（无审核单/legacy 时为 null，前端按 provisioning 维度降级）。
  reviewStatus: EnterpriseReviewStatus | string | null;
  rejectCategory: EnterpriseRejectCategory | string | null;
  rejectReason: string | null;
  applicationNo: string | null;
  paymentAmount: number | string | null;
  paymentSubmittedAt: string | null;
  corpTransfer: CorpTransferInfo | null;
}

/** 企业开通聚合态（前端轮询用，含 review + provisioning 双维度）。 */
export function getEnterpriseStatus() {
  return api.get<EnterpriseVerificationStatus>('/verification/enterprise/status');
}

/** 企业实名：上传公对公转账截图（multipart）。返回 fileId 供 payment/submit 携带。 */
export function uploadEnterprisePaymentProof(file: File) {
  const form = new FormData();
  form.append('file', file);
  return api.post<{ fileId: string }>('/verification/enterprise/payment-proof', form);
}

/** 企业实名：提交对公打款金额 → 待审核。返回最新聚合态。 */
export function submitEnterprisePayment(payload: {
  paymentAmount: number | string;
  /** 历史截图流程兼容字段；新流程不再要求。 */
  paymentProofFileId?: string;
  paymentReference?: string;
}) {
  return api.post<EnterpriseVerificationStatus>(
    '/verification/enterprise/payment/submit',
    payload,
  );
}

/** 企业开通重试（仅 FAILED_RETRYABLE）。返回最新聚合态（与 status 对齐）。 */
export function retryEnterpriseProvisioning() {
  return api.post<EnterpriseVerificationStatus>('/verification/enterprise/provision/retry', {});
}

/**
 * 下单错误处理：若为后端的 REALNAME_REQUIRED（未实名），跳转实名引导页并返回 true；
 * 否则返回 false 交给调用方按原逻辑处理。
 */
export function handleRealnameRequired(err: unknown, returnTo?: string): boolean {
  if (err instanceof ApiError && err.code === 'REALNAME_REQUIRED') {
    const query = returnTo ? `?redirect=${encodeURIComponent(returnTo)}` : '';
    window.location.href = withAppBasePath(`/verification${query}`);
    return true;
  }
  return false;
}
