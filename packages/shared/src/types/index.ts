// ============================
// 枚举
// ============================

import type { DeploymentLanguage } from './deployment-config';

export * from './deployment-config';

export enum UserRole {
  USER = 'USER',
  ADMIN = 'ADMIN',
}

export enum OrderStatus {
  PENDING = 'PENDING',
  PAID = 'PAID',
  FULFILLING = 'FULFILLING',
  COMPLETED = 'COMPLETED',
  EXPIRED = 'EXPIRED',
  CANCELLED = 'CANCELLED',
  FAILED = 'FAILED',
  REFUNDING = 'REFUNDING',
  REFUNDED = 'REFUNDED',
  REFUND_FAILED = 'REFUND_FAILED',
}

export enum PaymentChannel {
  WECHAT = 'WECHAT',
  ALIPAY = 'ALIPAY',
  STRIPE = 'STRIPE',
  BALANCE = 'BALANCE',
}

export enum TransactionType {
  RECHARGE = 'RECHARGE',
  CONSUME = 'CONSUME',
  ADJUST = 'ADJUST',
  REFUND = 'REFUND',
}

export enum OrderType {
  SUBSCRIPTION = 'SUBSCRIPTION',
  BOOSTER_PACK = 'BOOSTER_PACK',
  RECHARGE = 'RECHARGE',
  BUNDLE = 'BUNDLE',
}

export enum BundleItemBillingType {
  SUBSCRIPTION = 'SUBSCRIPTION',
  ONE_TIME = 'ONE_TIME',
}

export enum OrderItemStatus {
  PENDING = 'PENDING',
  FULFILLED = 'FULFILLED',
  FAILED = 'FAILED',
  REFUNDED = 'REFUNDED',
}

export type BillingPeriod = 'monthly' | 'quarterly' | 'yearly';

export enum CreditTxType {
  QUOTA_GRANT = 'QUOTA_GRANT',
  QUOTA_RESET = 'QUOTA_RESET',
  BONUS_PURCHASE = 'BONUS_PURCHASE',
  CONSUME = 'CONSUME',
  REFUND = 'REFUND',
  GRANT = 'GRANT',
  EXPIRE = 'EXPIRE',
}

// ============================
// 实体类型
// ============================

export interface Product {
  id: string;
  name: string;
  slug: string;
  description: string;
  icon: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface BoosterPack {
  id: string;
  productId: string | null;
  name: string;
  description: string;
  creditsAmount: number;
  priceCents: number;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface BundleSkuItem {
  id: string;
  bundleSkuId: string;
  productId: string;
  planId: string | null;
  boosterPackId: string | null;
  billingType: BundleItemBillingType;
  name: string;
  unitAmountCents: number;
  originalUnitAmountCents: number | null;
  quantity: number;
  recurringInterval: 'month' | 'year' | null;
  validityDays: number | null;
  sortOrder: number;
  product?: Pick<Product, 'id' | 'name' | 'slug'> | null;
  plan?: Pick<Plan, 'id' | 'name' | 'monthlyCredits' | 'validityDays'> | null;
  boosterPack?: Pick<BoosterPack, 'id' | 'name' | 'creditsAmount'> | null;
}

export interface BundleSku {
  id: string;
  code: string;
  name: string;
  description: string;
  currency: string;
  billingPeriod: BillingPeriod;
  amountCents: number;
  originalAmountCents: number | null;
  startAt: string | null;
  endAt: string | null;
  maxUsesPerUser: number;
  maxUsesTotal: number;
  isActive: boolean;
  sortOrder: number;
  usedCount?: number;
  revenueCents?: number;
  createdAt: string;
  updatedAt: string;
  items: BundleSkuItem[];
}

export interface CreditTransaction {
  id: string;
  userId: string;
  type: CreditTxType;
  creditsAmount: number;
  source: string;
  quotaAfter: number;
  bonusAfter: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  requestId?: string;
  createdAt: string;
}

export interface CreditsSummaryV2 {
  quotaCredits: number;       // 套餐月度积分余量
  bonusCredits: number;       // 加油包积分余量
  grantCredits?: number;      // 用户级奖励积分余量
  totalCredits: number;       // 合计
  usedThisMonth: number;      // 本月消耗
  usedThisCycle?: number;     // 当前订阅周期消耗
  billingCycleStart?: string | null;
}

export interface User {
  id: string;
  email: string | null;
  phone: string | null;
  nickname: string;
  avatar: string | null;
  preferredLanguage?: DeploymentLanguage | null;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type TenantRole = 'owner' | 'member';
export type TenantType = 'personal' | 'team' | 'enterprise';
export type TenantStatus = 'active' | 'suspended' | 'deleted';
export type TenantEntitlementStatus = 'trialing' | 'active' | 'suspended' | 'expired';

export interface TenantProductEntitlement {
  id: string;
  tenantId: string;
  productId: string;
  planId: string | null;
  status: TenantEntitlementStatus;
  source: string;
  startedAt: string;
  expiresAt: string | null;
  product?: Pick<Product, 'id' | 'name' | 'slug' | 'isActive'> | null;
}

export interface Tenant {
  id: string;
  name: string;
  slug: string | null;
  type: TenantType;
  status: TenantStatus;
  ownerUserId: string;
      /** Enterprise subject grouping key; null for personal/team. */
  billingAccountId?: string | null;
  /**
   * Display name for the enterprise Account Subject (verification / root workspace).
   * Department workspaces keep their own `name` but share this subject label.
   */
  accountSubjectName?: string | null;
  /**
   * ACTIVE provisioning 指向的开通主区 tenant id（同 billingAccountId 共享）。
   * 部门工作区与主区 type 均为 enterprise；用此字段区分根，而非 slug/最早创建兜底。
   */
  enterpriseRootTenantId?: string | null;
  role?: TenantRole;
  memberStatus?: string;
  createdAt: string;
  updatedAt: string;
  products?: TenantProductEntitlement[];
}

export interface TenantContext {
  user: User;
  currentTenant: Tenant;
  tenants: Tenant[];
}

/**
 * 套餐配额模板规则视图（自营 CodingPlan 专用，billing 解析 PlanQuotaTemplate.rules 合并去重后下发）。
 * enforced=true 表示按当前网关下发口径会真实执行；用户端只渲染 enforced 规则。
 * 形状与 codesphere-billing 仓 @ruidong/shared 的同名类型保持一致。
 */
export interface PlanQuotaRuleView {
  metric: 'REQUESTS' | 'INPUT_TOKENS' | 'OUTPUT_TOKENS' | 'TOTAL_TOKENS' | 'CREDITS';
  windowType: 'ROLLING' | 'FIXED_PERIOD' | 'CUMULATIVE';
  durationSec: number;
  durationLabel: string;
  limitValue: number;
  enforced: boolean;
}

export interface Plan {
  id: string;
  productId: string | null;
  name: string;
  description: string;
  // 限量售卖：仅自营套餐达到最大可售份数时为 true（对外只暴露售罄布尔，不含份数/剩余）。
  soldOut?: boolean;

  // 类型与计费
  planType: string;          // individual / team / enterprise
  monthlyPrice: number;      // USD cents
  quarterlyPrice: number;    // USD cents, quarterly monthly-equivalent price
  yearlyPrice: number;       // USD cents, yearly monthly-equivalent price
  billingPeriod: string;     // monthly / yearly / quarterly

  // 用量配额
  monthlyCredits: number;
  creditsRollover: boolean;
  rolloverMaxMonths: number;

  // 速率限制（自营 CodingPlan 已弃用三散字段：保存归 0，展示走 quotaRules；
  // 转售/通用套餐继续使用，字段保留兼容）
  rateLimitRpm: number;
  rateLimitTpm: number;
  maxContextWindow: number;

  // 配额模板规则（仅自营 CodingPlan 套餐返回；其余套餐不附带）
  quotaRules?: PlanQuotaRuleView[];

  // 超额策略
  overageEnabled: boolean;
  usageMultiplier: number;

  // 模型访问（已迁移至 model_access 表，此字段废弃）
  availableModels?: string[];

  // 团队
  memberLimit: number;
  minimumSeats: number;

  // 安全与合规
  dataTraining: string;      // opt_in / opt_out / never
  supportTier: string;       // community / standard / priority / dedicated
  ssoEnabled: boolean;
  priorityAccess: boolean;

  // 展示
  badge: string | null;
  trialDays: number;
  validityDays: number;
  features: string[];
  isActive: boolean;
  isLegacy: boolean;
  sortOrder: number;

  createdAt: string;
  updatedAt: string;
}

export interface Order {
  id: string;
  userId: string;
  tenantId?: string | null;
  orderType: OrderType;
  bundleSkuId?: string | null;
  productId?: string | null;
  planId: string | null;
  boosterPackId: string | null;
  amountCents: number;
  rechargeTierId?: string | null;
  bonusCents?: number;
  totalGrantedCents?: number;
  billingPeriod?: BillingPeriod | null;
  prorationCreditCents?: number | null;
  status: OrderStatus;
  channel: PaymentChannel | null;
  tradeNo: string | null;
  paidAt: string | null;
  refundedAt: string | null;
  refundReason: string | null;
  createdAt: string;
}

export interface ApiKey {
  id: string;
  userId: string;
  tenantId?: string | null;
  productId?: string | null;
  codingPlanEntitlementId?: string | null;
  productName?: string | null;
  name: string;
  prefix: string;
  canReveal?: boolean;
  isActive: boolean;
  provisioningStatus?: 'PROVISIONING' | 'ACTIVE' | 'SUSPENDED' | 'FAILED' | 'REVOKED';
  provisioningError?: string | null;
  allowedModels: string[] | null;
  budgetCents: number | null;
  usageCents: number;
  budgetUsd?: number | null;
  usageUsd?: number;
  expiresAt?: string | null;
  ipWhitelist?: string[] | null;
  rateLimitRpm?: number | null;
  rateLimitTpm?: number | null;
  concurrencyLimit?: number | null;
  sseConcurrency?: number | null;
  maxTokensPerCall?: number | null;
  maxMessages?: number | null;
  allowTools?: boolean;
  allowVision?: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface BalanceTransaction {
  id: string;
  userId: string;
  tenantId?: string | null;
  productId?: string | null;
  productName?: string | null;
  type: TransactionType;
  amountCents: number;
  balanceAfterCents: number;
  amountUsd?: number;
  balanceAfterUsd?: number;
  tokenUsageId?: string;
  description: string;
  createdAt: string;
}

export type CreditDetailStatus = 'ACTIVE' | 'USED_UP' | 'EXPIRED';

export interface CreditDetailItem {
  id: string;
  grantId: string;
  orderId: string | null;
  productId: string | null;
  source: string;
  amountCents: number;
  remainingCents: number;
  status: CreditDetailStatus;
  validFrom: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface VoucherDetailItem {
  id: string;
  grantId: string;
  orderId: string | null;
  productId: string | null;
  source: string;
  amountCents: number;
  remainingCents: number;
  status: CreditDetailStatus;
  validFrom: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface CreditDetailsResult {
  credits: PaginatedResult<CreditDetailItem>;
  vouchers: PaginatedResult<VoucherDetailItem>;
}

// ============================
// Billing purchases (subscription/credit purchases pending invoice issuance)
// ============================

export interface BillingPurchase {
  id: string;
  planName: string;
  amountCents: number;
  currency: string;
  purchasedAt: string;
  invoiceIssued: boolean;
}

// ============================
// Invoice (real API model)
// ============================

export type InvoiceApplicationStatus =
  | "PENDING_REVIEW"
  | "APPROVED_ISSUING"
  | "ISSUED"
  | "REJECTED"
  | "CANCELLED"
  | "FAILED"
  | "VOIDED"
  | "RED_OFFSET";

export type InvoiceProfileKind = "PERSONAL" | "ENTERPRISE";

export type InvoiceType = "VAT_NORMAL" | "VAT_SPECIAL" | "COMMERCIAL_HK";

export type InvoiceLineDescription = "RAYTONE_API" | "TOKEN_PLAN";

export interface InvoiceProfile {
  id: string;
  userId: string;
  tenantId: string | null;
  kind: InvoiceProfileKind;
  invoiceType: InvoiceType;
  title: string;
  taxNo: string | null;
  bankName: string | null;
  bankAccount: string | null;
  registeredAddress: string | null;
  registeredPhone: string | null;
  recipientName: string | null;
  recipientEmail: string | null;
  recipientPhone: string | null;
  recipientAddress: string | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface InvoiceablePurchase {
  orderId: string;
  orderType: OrderType | string;
  paidAt: string | null;
  paidAmountCents: number;
  bonusCents: number;
  consumedPrincipalCents: number;
  occupiedInvoiceCents: number;
  invoiceableCents: number;
  currency: string;
  productId: string | null;
  productName: string | null;
  description: InvoiceLineDescription;
  status: string;
}

export interface InvoiceablePeriod {
  period: string;
  serviceStart: string;
  serviceEnd: string;
  consumedPrincipalCents: number;
  occupiedInvoiceCents: number;
  invoiceableCents: number;
  currency: string;
  recordCount: number;
  productName: string | null;
  status: 'invoiceable' | 'not_invoiceable' | 'unclosed';
}

export interface InvoiceApplicationItem {
  id: string;
  applicationId: string;
  orderId: string;
  principalCents: number;
  description: InvoiceLineDescription;
  productName: string | null;
  serviceStart: string | null;
  serviceEnd: string | null;
  poNumber: string | null;
  invoiceNumber?: string | null;
  issuingEntity?: string | null;
  issueDate?: string | null;
  issuedAt?: string | null;
  pdfUrl?: string | null;
  ofdUrl?: string | null;
  psaFormNo?: string | null;
  createdAt: string;
}

export interface InvoiceProfileSnapshot {
  id?: string;
  kind?: InvoiceProfileKind;
  invoiceType?: InvoiceType;
  title?: string;
  taxNo?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  registeredAddress?: string | null;
  registeredPhone?: string | null;
  recipientName?: string | null;
  recipientEmail?: string | null;
  recipientPhone?: string | null;
  recipientAddress?: string | null;
}

export interface InvoiceApplication {
  id: string;
  applicationNo: string;
  userId: string;
  tenantId: string | null;
  profileId: string | null;
  profileSnapshot: InvoiceProfileSnapshot;
  currency: string;
  subtotalCents: number;
  taxAmountCents: number;
  totalCents: number;
  status: InvoiceApplicationStatus;
  issuingEntity: string | null;
  invoiceNumber: string | null;
  issueDate: string | null;
  dueDate: string | null;
  issuedAt: string | null;
  pdfUrl: string | null;
  ofdUrl: string | null;
  rejectReason: string | null;
  voidReason: string | null;
  failedReason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
  items: InvoiceApplicationItem[];
}

export interface InvoiceApplicationsListResult {
  items: InvoiceApplication[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// ============================
// Chat Studio
// ============================

export interface Conversation {
  id: string;
  userId: string;
  title: string;
  model: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  createdAt: string;
}

export interface ConversationWithMessages extends Conversation {
  messages: ChatMessage[];
}

// ============================
// 支付响应类型
// ============================

export interface CreateOrderResponse {
  order: Order;
  payUrl: string | null;
}

export type PaymentMethodChannel = 'ALIPAY' | 'STRIPE';

export interface AvailablePaymentMethod {
  channel: PaymentMethodChannel;
  label: string;
  currency: string;
  mode: 'qr' | 'redirect';
}

export interface PaymentMethodsResponse {
  methods: AvailablePaymentMethod[];
}

// ============================
// 成员管理
// ============================

export enum MemberRole {
  OWNER = 'owner',
  MEMBER = 'member',
}

export enum MemberStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
  PENDING = 'pending',
}

export interface WorkspaceMember {
  id: string;
  userId: string;
  email: string;
  /** 成员目录中的脱敏手机号（例如 138****8000）；旧服务可能不返回。 */
  phone?: string | null;
  nickname: string;
  role: MemberRole;
  status: MemberStatus;
  joinedAt: string;
  lastActiveAt: string | null;
}

export type InviteMemberInput = {
  role: MemberRole.MEMBER;
  displayName?: string;
} & (
  | { email: string; phone?: never }
  | { email?: never; phone: string }
);

export interface InviteMemberResult {
  member: WorkspaceMember;
  accepted: boolean;
  /**
   * True when the contact does not yet belong to a platform account. Existing
   * usable accounts are accepted immediately; an existing but unavailable
   * account can remain pending with this flag set to false.
   */
  requiresRegistration: boolean;
}

// ============================
// 用量统计（扩展）
// ============================

export interface UsageOverview {
  totalTokens: number;
  totalCostCents: number;
  totalCostUsd?: number;
  totalRequests: number;
  monthlyCredits: number;
  memberCount: number;
  memberLimit: number;
  dailyUsage: { date: string; tokens: number; cost: number }[];
  modelUsage: { model: string; tokens: number }[];
}

// ============================
// 订阅信息
// ============================

export interface SubscriptionInfo {
  currentPlan: {
    id: string;
    name: string;
    monthlyPrice: number;
    status: string;
    billingCycleStart: string | null;
  } | null;
  plans: PlanDetail[];
}

export interface PlanDetail {
  id: string;
  name: string;
  description: string;
  monthlyPrice: number;
  quarterlyPrice: number;
  yearlyPrice: number;
  monthlyCredits: number;
  memberLimit: number;
  features: string[];
  isActive: boolean;
}

// ============================
// 额度汇总
// ============================

export interface CreditsSummary {
  balanceCents: number;
  usedThisMonthCents: number;
  totalGrantedCents: number;
  balanceUsd?: number;
  balanceAmount?: string;
  accountBalanceCents?: number;
  accountBalanceUsd?: number;
  accountBalanceAmount?: string;
  accountAvailableBalanceCents?: number;
  accountAvailableBalanceUsd?: number;
  accountAvailableBalanceAmount?: string;
  billingAccountType?: string;
  creditLimitCents?: number;
  creditLimitUsd?: number;
  creditLimitAmount?: string;
  creditUsedCents?: number;
  creditUsedUsd?: number;
  creditUsedAmount?: string;
  creditRemainingCents?: number;
  creditRemainingUsd?: number;
  creditRemainingAmount?: string;
  creditStatus?: string | null;
  creditTermsDays?: number | null;
  creditEffectiveAt?: string | null;
  creditExpiresAt?: string | null;
  /** Workspace budget cap; null means unlimited. */
  allowanceCents?: number | null;
  allowanceUsd?: number | null;
  allowanceUsedCents?: number;
  allowanceUsedUsd?: number;
  allowanceRemainingCents?: number | null;
  allowanceRemainingUsd?: number | null;
  /** Frozen, unpaid enterprise usage that was approved under occurrence-time credit terms. */
  approvedReceivableOutstandingCents?: number;
  approvedReceivableOutstandingUsd?: number;
  approvedReceivableOutstandingAmount?: string;
  /** Frozen, unpaid enterprise usage outside any approved credit line. */
  unapprovedDebtOutstandingCents?: number;
  unapprovedDebtOutstandingUsd?: number;
  unapprovedDebtOutstandingAmount?: string;
  /** False means legacy open allocations exist whose funding classification is not provable. */
  enterpriseFundingClassificationComplete?: boolean;
  /** Authoritative, settled usage that has not yet been funded. */
  openDebtCents?: number;
  openDebtUsd?: number;
  openDebtAmount?: string;
  /** Account-level admission state for balance-billed API traffic. */
  accessStatus?: string | null;
  /** Public-safe policy outcome. Internal evidence and approval reasons stay in Admin. */
  creditPolicy?: {
    status?: string | null;
    action?: string | null;
  } | null;
  usedThisMonthUsd?: number;
  usedThisMonthAmount?: string;
  totalGrantedUsd?: number;
  totalGrantedAmount?: string;
  totalRechargeCents?: number;
  totalRechargeUsd?: number;
  totalRechargeAmount?: string;
  totalBonusGrantedCents?: number;
  totalBonusGrantedUsd?: number;
  totalBonusGrantedAmount?: string;
  currency?: string;
  currencyCode?: string;
  currencySymbol?: string;
  subject?: {
    tenantId: string;
    billingAccountId: string;
    accountType: 'personal' | 'enterprise' | string;
    accountName: string;
    canRecharge?: boolean;
  };
}

// ============================
// 管理端权限
// ============================

export type AdminPermissionAtom =
  | 'admin.dashboard'
  | 'admin.users.view'
  | 'admin.users.manage'
  | 'admin.orders.view'
  | 'admin.orders.manage'
  | 'admin.transactions.view'
  | 'admin.revenue.view'
  | 'admin.plans.view'
  | 'admin.plans.manage'
  | 'admin.channels.view'
  | 'admin.channels.manage'
  | 'admin.promo.manage'
  | 'admin.monitoring.view'
  | 'admin.announcements.manage'
  | 'admin.audit.view'
  | 'admin.audit.manage'
  | 'admin.system.manage'
  | 'admin.members.manage'
  | 'admin.tickets.view'
  | 'admin.tickets.manage';

export type AdminPresetRole = 'super_admin' | 'admin' | 'operator' | 'finance' | 'viewer';

// ============================
// 管理端权限解析
// ============================

export const ADMIN_PRESET_ROLE_PERMISSIONS: Record<AdminPresetRole, AdminPermissionAtom[]> = {
  super_admin: [
    'admin.dashboard', 'admin.users.view', 'admin.users.manage',
    'admin.orders.view', 'admin.orders.manage', 'admin.transactions.view', 'admin.revenue.view',
    'admin.plans.view', 'admin.plans.manage', 'admin.channels.view',
    'admin.channels.manage', 'admin.promo.manage', 'admin.monitoring.view',
    'admin.announcements.manage', 'admin.audit.view', 'admin.audit.manage',
    'admin.system.manage', 'admin.members.manage',
    'admin.tickets.view', 'admin.tickets.manage',
  ],
  admin: [
    'admin.dashboard', 'admin.users.view', 'admin.users.manage',
    'admin.orders.view', 'admin.orders.manage', 'admin.transactions.view', 'admin.revenue.view',
    'admin.plans.view', 'admin.plans.manage', 'admin.channels.view',
    'admin.channels.manage', 'admin.promo.manage', 'admin.monitoring.view',
    'admin.announcements.manage', 'admin.audit.view', 'admin.audit.manage',
    'admin.system.manage',
    'admin.tickets.view', 'admin.tickets.manage',
  ],
  operator: [
    'admin.dashboard', 'admin.users.view', 'admin.users.manage',
    'admin.orders.view', 'admin.orders.manage', 'admin.channels.view', 'admin.channels.manage',
    'admin.promo.manage', 'admin.monitoring.view', 'admin.announcements.manage',
    'admin.audit.view',
    'admin.tickets.view', 'admin.tickets.manage',
  ],
  finance: [
    'admin.dashboard', 'admin.users.view', 'admin.orders.view',
    'admin.transactions.view', 'admin.revenue.view', 'admin.plans.view',
    'admin.tickets.view',
  ],
  viewer: [
    'admin.dashboard', 'admin.users.view', 'admin.orders.view',
    'admin.transactions.view', 'admin.revenue.view', 'admin.monitoring.view',
    'admin.audit.view',
    'admin.tickets.view',
  ],
};

export function resolveAdminPermissions(
  presetRole: AdminPresetRole,
  overrides?: Partial<Record<AdminPermissionAtom, boolean>>,
): AdminPermissionAtom[] {
  const base = new Set(ADMIN_PRESET_ROLE_PERMISSIONS[presetRole] ?? []);
  if (overrides) {
    for (const [perm, value] of Object.entries(overrides)) {
      if (value === true) base.add(perm as AdminPermissionAtom);
      else if (value === false) base.delete(perm as AdminPermissionAtom);
    }
  }
  const MANAGE_IMPLIES_VIEW: Record<string, string> = {
    'admin.users.manage': 'admin.users.view',
    'admin.orders.manage': 'admin.orders.view',
    'admin.plans.manage': 'admin.plans.view',
    'admin.channels.manage': 'admin.channels.view',
    'admin.audit.manage': 'admin.audit.view',
    'admin.tickets.manage': 'admin.tickets.view',
  };
  for (const [manage, view] of Object.entries(MANAGE_IMPLIES_VIEW)) {
    if (base.has(manage as AdminPermissionAtom)) base.add(view as AdminPermissionAtom);
  }
  return Array.from(base);
}

// ============================
// API 通用类型
// ============================

export interface ApiResponse<T = unknown> {
  code: number;
  message: string;
  data: T;
}

export interface PaginationQuery {
  page: number;
  pageSize: number;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// ============================
// 认证
// ============================

export interface AuthResult {
  user: User;
}
