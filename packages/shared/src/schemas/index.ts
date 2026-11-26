import { z } from 'zod';

// 分页参数 schema
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type PaginationInput = z.infer<typeof paginationSchema>;

// 统一密码口径：8-64 位且含字母 + 数字。注册 / 改密 / 短信重置 / 忘记密码全复用此字段，
// 避免出现「注册或改密可设纯数字弱密码、忘记密码却要求复杂度」的不一致登录密码。
export const passwordField = z
  .string()
  .regex(/^(?=.*[A-Za-z])(?=.*\d).{8,64}$/, '密码需 8-64 位，须包含字母和数字，可使用特殊字符');

// 注册 schema
export const registerSchema = z
  .object({
    email: z.string().email('邮箱格式不正确').optional(),
    phone: z
      .string()
      .regex(/^1[3-9]\d{9}$/, '手机号格式不正确')
      .optional(),
    password: passwordField,
    nickname: z.string().min(2, '昵称至少2个字符').max(20, '昵称最多20个字符').optional(),
    // P2-D 邀请裂变(均可选,归因失败注册仍成功)
    referralCode: z.string().max(32, '邀请码最多32字').optional(),
    deviceId: z.string().max(128, 'deviceId 最多128字').optional(),
    utmSource: z.string().max(128, 'utmSource 最多128字').optional(),
    utmMedium: z.string().max(128, 'utmMedium 最多128字').optional(),
    utmCampaign: z.string().max(128, 'utmCampaign 最多128字').optional(),
    utmContent: z.string().max(128, 'utmContent 最多128字').optional(),
    landingUrl: z.string().max(2048, 'landingUrl 最多2048字').optional(),
    capturedAt: z.string().max(64, 'capturedAt 最多64字').optional(),
    referrer: z.string().max(2048, 'referrer 最多2048字').optional(),
  })
  .refine((data) => data.email || data.phone, {
    message: '手机号和邮箱至少填一个',
  });

export type RegisterInput = z.infer<typeof registerSchema>;

// 登录 schema
export const loginSchema = z
  .object({
    email: z.string().email('邮箱格式不正确').optional(),
    phone: z.string().optional(),
    password: z.string().min(1, '请输入密码'),
  })
  .refine((data) => data.email || data.phone, {
    message: '手机号和邮箱至少填一个',
  });

export type LoginInput = z.infer<typeof loginSchema>;

// 更新个人信息 schema
export const updateProfileSchema = z.object({
  nickname: z.string().min(2, '昵称至少2个字符').max(20, '昵称最多20个字符').optional(),
  avatar: z.string().url('头像必须是合法 URL').optional(),
  preferredLanguage: z.enum(['zh', 'en']).nullable().optional(),
});

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

// 修改密码 schema
export const changePasswordSchema = z.object({
  oldPassword: z.string().min(1, '请输入旧密码'),
  newPassword: passwordField,
});

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

// ============================
// 账号安全（国内版手机验证码式：改密 / 换手机 / 注销）
// ============================

export const phoneField = z.string().regex(/^1[3-9]\d{9}$/, '手机号格式不正确');
export const smsCodeField = z.string().regex(/^\d{4,8}$/, '验证码格式不正确');
// 与注册 / 改密同口径：至少 8 位，含字母 + 数字（见 passwordField）
const newPasswordField = passwordField;

// 发送账号安全短信验证码：
//   reset-password        → 当前手机，CHANNEL_RESET_PASSWORD（改登录密码）
//   change-phone-current  → 当前手机，CHANNEL_LOGIN（换手机第一步，授权用）
//   change-phone-new      → 新手机，CHANNEL_BIND_PHONE（换手机第二步，验新号）
//   delete-account        → 当前手机，CHANNEL_DELETE_ACCOUNT（注销 Logto 账号）
//   transfer-enterprise-owner → 当前管理员手机，CHANNEL_LOGIN（企业所有权转让二次确认）
export const securitySendSmsSchema = z
  .object({
    scene: z.enum([
      'reset-password',
      'change-phone-current',
      'change-phone-new',
      'delete-account',
      'transfer-enterprise-owner',
    ]),
    newPhone: phoneField.optional(),
  })
  .refine((d) => d.scene !== 'change-phone-new' || !!d.newPhone, {
    message: '请输入新手机号',
    path: ['newPhone'],
  });

export type SecuritySendSmsInput = z.infer<typeof securitySendSmsSchema>;

// 手机验证码重置登录密码（无需旧密码）
export const resetPasswordBySmsSchema = z.object({
  channel: z.enum(['phone', 'email']).optional(),
  code: smsCodeField,
  newPassword: newPasswordField,
});

export type ResetPasswordBySmsInput = z.infer<typeof resetPasswordBySmsSchema>;

// 换绑手机号：当前号验证码 + 新号 + 新号验证码
export const changePhoneSchema = z.object({
  currentCode: smsCodeField,
  newPhone: phoneField,
  newCode: smsCodeField,
});

export type ChangePhoneInput = z.infer<typeof changePhoneSchema>;

// 注销账号：当前手机验证码 step-up（高危不可逆，持有会话不足以注销）
export const deleteAccountSchema = z.object({
  channel: z.enum(['phone', 'email']).optional(),
  code: smsCodeField,
});

export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;

// ============================
// 账号安全：邮箱验证码绑定 / 换绑（国内版，首次绑定时无旧邮箱）
// ============================

export const emailField = z.string().trim().toLowerCase().email('邮箱格式不正确').max(254);

/** 邮箱验证码 scene：
 * - bind-email            → 首次绑定新邮箱，CHANNEL_BIND_EMAIL
 * - unbind-email          → 解绑当前邮箱，CHANNEL_UNBIND_EMAIL（授权用）
 * - change-email-current  → 换绑旧邮箱，CHANNEL_UNBIND_EMAIL（授权用）
 * - change-email-new      → 换绑新邮箱，CHANNEL_UPDATE_EMAIL（验新邮箱）
 */
export const sendEmailCodeSchema = z
  .object({
    scene: z.enum(['bind-email', 'unbind-email', 'change-email-current', 'change-email-new',
      'reset-password', 'delete-account', 'bind-phone-current']),
    newEmail: emailField.optional(),
  })
  .refine((d) => (d.scene !== 'change-email-new' && d.scene !== 'bind-email') || !!d.newEmail, {
    message: '请输入邮箱',
    path: ['newEmail'],
  });

export type SendEmailCodeInput = z.infer<typeof sendEmailCodeSchema>;

/** 首次绑定邮箱：只需要新邮箱 + 验证码（无旧邮箱）。 */
export const bindEmailSchema = z.object({
  email: emailField,
  code: smsCodeField, // 复用验证码字段（4-8 位数字），Logto 邮件验证码也是数字
});

export type BindEmailInput = z.infer<typeof bindEmailSchema>;

/** 换绑邮箱：需旧邮箱验证码（授权）+ 新邮箱 + 新邮箱验证码。 */
export const changeEmailSchema = z.object({
  currentCode: smsCodeField,
  newEmail: emailField,
  newCode: smsCodeField,
});

export type ChangeEmailInput = z.infer<typeof changeEmailSchema>;

/** 解绑邮箱：当前邮箱验证码 step-up（高危不可逆）。 */
export const unbindEmailSchema = z.object({
  code: smsCodeField,
});

export type UnbindEmailInput = z.infer<typeof unbindEmailSchema>;

// 登录页「忘记密码」（公开/未登录）：发码(含人机验证) + 手机验证码重置 Logto 密码
export const forgotPasswordSendSchema = z.object({
  phone: phoneField,
  captchaVerifyParam: z.string().optional(),
});

export type ForgotPasswordSendInput = z.infer<typeof forgotPasswordSendSchema>;

export const forgotPasswordResetSchema = z.object({
  phone: phoneField,
  code: smsCodeField,
  newPassword: newPasswordField,
});

export type ForgotPasswordResetInput = z.infer<typeof forgotPasswordResetSchema>;

// ============================
// 实名认证提交 schema（个人 / 企业）
// ============================

// 内地二代身份证：17 位数字 + 校验位（数字或 X）。
const mainlandIdCardField = z
  .string()
  .trim()
  .regex(/^\d{17}[\dXx]$/, '身份证号格式不正确');
// 港澳台居民居住证：18 位数字（合规可核验证件，非回乡证/台胞证）。
const hmtCertField = z
  .string()
  .trim()
  .regex(/^\d{18}$/, '港澳台居民居住证号格式不正确');
// 统一社会信用代码：18 位（数字 + 大写字母，排除易混 I/O/S/Z）。
const usccField = z
  .string()
  .trim()
  .regex(/^[0-9A-HJ-NP-RTUWXY]{18}$/, '统一社会信用代码格式不正确');

// 提交实名认证。idCard/uscc 按 type + idType 分支强校验，避免把超长 / 乱格式输入透传给
// 阿里云核验（既防滥用外部付费依赖，也防把核验接口当「姓名↔证件号」配对 oracle 批量试探）。
// consentVersion：真实核验模式（aliyun）必带且须等于当前版本，后端据此强制 + 留痕。
export const verificationSubmitSchema = z
  .object({
    type: z.enum(['PERSONAL', 'ENTERPRISE']).default('PERSONAL'),
    idType: z.enum(['MAINLAND', 'HMT']).optional().default('MAINLAND'),
    realName: z.string().trim().min(2, '姓名至少 2 位').max(64, '姓名过长').optional(),
    idCard: z.string().trim().max(32, '证件号过长').optional(),
    enterpriseName: z.string().trim().min(2, '企业名称至少 2 位').max(128, '企业名称过长').optional(),
    uscc: z.string().trim().max(32, '统一社会信用代码过长').optional(),
    // 个人信息处理授权同意版本（见 REALNAME_CONSENT_VERSION）。
    consentVersion: z.string().max(32).optional(),
    // 企业实名：营业执照文件 id（两阶段上传，type=ENTERPRISE 必带；见 M0 §10.1.7）。
    licenseFileId: z.string().max(64).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.type === 'ENTERPRISE') {
      if (!d.enterpriseName) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请填写企业名称', path: ['enterpriseName'] });
      }
      if (!d.uscc || !usccField.safeParse(d.uscc).success) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '统一社会信用代码格式不正确', path: ['uscc'] });
      }
      return;
    }
    // PERSONAL
    if (!d.realName) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请填写姓名', path: ['realName'] });
    }
    const certSchema = d.idType === 'HMT' ? hmtCertField : mainlandIdCardField;
    if (!d.idCard || !certSchema.safeParse(d.idCard).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: d.idType === 'HMT' ? '港澳台居民居住证号格式不正确' : '身份证号格式不正确',
        path: ['idCard'],
      });
    }
  });

export type VerificationSubmitInput = z.infer<typeof verificationSubmitSchema>;

// ============================
// API Key schema
// ============================

export const createApiKeySchema = z.object({
  name: z.string().min(1, 'Key 名称不能为空').max(50, 'Key 名称最多50字'),
  productId: z.string().uuid('产品 ID 格式不正确').optional(),
  codingPlanEntitlementId: z.string().uuid('CodingPlan 权益 ID 格式不正确').optional(),
  allowedModels: z.array(z.string()).optional(),
  budgetCents: z.number().int().min(1, '限额必须大于 0').max(100_000_000, '限额过大').nullable().optional(),
  expiresAt: z.string().datetime('过期时间格式不正确').nullable().optional(),
  ipWhitelist: z.array(z.string().trim().min(1, 'IP 白名单不能为空')).max(100, 'IP 白名单最多 100 项').nullable().optional(),
  rateLimitRpm: z.number().int().min(1, 'RPM 必须大于 0').max(1_000_000, 'RPM 过大').nullable().optional(),
  rateLimitTpm: z.number().int().min(1, 'TPM 必须大于 0').max(100_000_000, 'TPM 过大').nullable().optional(),
  concurrencyLimit: z.number().int().min(1, '并发数必须大于 0').max(100_000, '并发数过大').nullable().optional(),
  sseConcurrency: z.number().int().min(1, '流式并发必须大于 0').max(100_000, '流式并发过大').nullable().optional(),
  maxTokensPerCall: z.number().int().min(1, '单次最大 Token 必须大于 0').max(10_000_000, '单次最大 Token 过大').nullable().optional(),
  maxMessages: z.number().int().min(1, '消息数上限必须大于 0').max(100_000, '消息数上限过大').nullable().optional(),
  allowTools: z.boolean().optional(),
  allowVision: z.boolean().optional(),
});

export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;

export const updateApiKeySchema = z.object({
  name: z.string().min(1, 'Key 名称不能为空').max(50, 'Key 名称最多50字').optional(),
  allowedModels: z.array(z.string().trim().min(1, '模型不能为空')).min(1, '请至少选择一个模型').nullable().optional(),
  budgetCents: z.number().int().min(1, '限额必须大于 0').max(100_000_000, '限额过大').nullable().optional(),
  expiresAt: z.string().datetime('过期时间格式不正确').nullable().optional(),
  ipWhitelist: z.array(z.string().trim().min(1, 'IP 白名单不能为空')).max(100, 'IP 白名单最多 100 项').nullable().optional(),
  rateLimitRpm: z.number().int().min(1, 'RPM 必须大于 0').max(1_000_000, 'RPM 过大').nullable().optional(),
  rateLimitTpm: z.number().int().min(1, 'TPM 必须大于 0').max(100_000_000, 'TPM 过大').nullable().optional(),
  concurrencyLimit: z.number().int().min(1, '并发数必须大于 0').max(100_000, '并发数过大').nullable().optional(),
  sseConcurrency: z.number().int().min(1, '流式并发必须大于 0').max(100_000, '流式并发过大').nullable().optional(),
  maxTokensPerCall: z.number().int().min(1, '单次最大 Token 必须大于 0').max(10_000_000, '单次最大 Token 过大').nullable().optional(),
  maxMessages: z.number().int().min(1, '消息数上限必须大于 0').max(100_000, '消息数上限过大').nullable().optional(),
  allowTools: z.boolean().optional(),
  allowVision: z.boolean().optional(),
});

export type UpdateApiKeyInput = z.infer<typeof updateApiKeySchema>;

// ============================
// Chat Studio schema
// ============================

export const createConversationSchema = z.object({
  model: z.string().optional(),
});

export type CreateConversationInput = z.infer<typeof createConversationSchema>;

export const updateConversationSchema = z.object({
  title: z.string().max(100, '标题最多100字').optional(),
  model: z.string().optional(),
});

export type UpdateConversationInput = z.infer<typeof updateConversationSchema>;

export const sendMessageSchema = z.object({
  content: z.string().min(1, '消息不能为空').max(32000, '消息过长'),
});

export type SendMessageInput = z.infer<typeof sendMessageSchema>;

// ============================
// 订单 schema
// ============================

export const createOrderSchema = z.object({
  orderType: z.enum(['SUBSCRIPTION', 'BOOSTER_PACK', 'RECHARGE', 'BUNDLE']).default('SUBSCRIPTION'),
  planId: z.string().uuid('套餐 ID 格式不正确').optional(),
  bundleSkuId: z.string().uuid('组合套餐 ID 格式不正确').optional(),
  boosterPackId: z.string().uuid('加油包 ID 格式不正确').optional(),
  amountCents: z.number().int().min(1).optional(),
  // PR0-4: RECHARGE 时携带，用于匹配 RechargeTier 计算赠送金额
  productId: z.string().uuid('产品 ID 格式不正确').optional(),
  // PR0-4: 用户显式选择的 tier（可选，用于强校验）
  tierId: z.string().uuid('面额 ID 格式不正确').optional(),
  idempotencyKey: z.string().max(128).optional(),
  // 充值协议同意版本（国内版 RECHARGE 必带；SUBSCRIPTION 也会随弹窗一并留痕）。
  rechargeAgreementVersion: z.string().max(32).optional(),
  // 订阅及自动续费协议同意版本（国内版 SUBSCRIPTION / BUNDLE 必带）。
  subscriptionAgreementVersion: z.string().max(32).optional(),
  channel: z.enum(['WECHAT', 'ALIPAY', 'STRIPE', 'BALANCE']),
  promoCode: z.string().optional(),
  // 多币种 / 计费周期 / 支付方式（Stripe 场景细分）
  billingPeriod: z.enum(['monthly', 'quarterly', 'yearly']).optional().default('monthly'),
  // ISO 4217 三字母代码，小写存储。前端传什么大小写都接受。
  currency: z
    .string()
    .length(3, '币种代码必须为 3 位')
    .transform((s) => s.toLowerCase())
    .optional(),
  // paymentMethod：历史字段，保留向后兼容。
  // 2026-04 后：Stripe Checkout 页面让用户自选支付方式（card / alipay / link / ...），
  // 后端不再根据该字段分流到 createSubscription vs createCheckoutSession —— 由 orderType 决定。
  // 前端新逻辑一律不传。
  paymentMethod: z.enum(['card', 'alipay']).optional(),
  successUrl: z.string().url().optional(),
  cancelUrl: z.string().url().optional(),
}).refine(
  (data) => {
    if (data.orderType === 'RECHARGE' && !data.amountCents) return false;
    if (data.orderType === 'SUBSCRIPTION' && !data.planId) return false;
    if (data.orderType === 'BUNDLE' && !data.bundleSkuId) return false;
    if (data.orderType === 'BOOSTER_PACK' && !data.boosterPackId) return false;
    return true;
  },
  { message: 'RECHARGE 需要 amountCents，SUBSCRIPTION 需要 planId，BUNDLE 需要 bundleSkuId，BOOSTER_PACK 需要 boosterPackId' },
).refine(
  (data) => data.orderType !== 'RECHARGE' || Boolean(data.productId && data.tierId) || !data.amountCents || data.amountCents % 100 === 0,
  { message: '自定义充值金额必须为整数', path: ['amountCents'] },
);

export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const paymentMethodsQuerySchema = z.object({
  orderType: z.enum(['SUBSCRIPTION', 'BOOSTER_PACK', 'RECHARGE', 'BUNDLE']).default('SUBSCRIPTION'),
  productId: z.string().uuid('产品 ID 格式不正确').optional(),
  currency: z.string().length(3, '币种代码必须为 3 位').transform((s) => s.toLowerCase()).optional(),
});

export type PaymentMethodsQueryInput = z.infer<typeof paymentMethodsQuerySchema>;

// ============================
// 成员管理 schema
// ============================

export const inviteMemberSchema = z
  .object({
    // 国际站继续使用邮箱，国内站使用大陆手机号。两者共用同一协议，
    // 但每个邀请只能锁定一个身份标识，防止接受时产生归属歧义。
    email: emailField.optional(),
    phone: phoneField.optional(),
    role: z.literal('member'),
    displayName: z.string().max(30, '昵称最多30字').optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.email && !data.phone) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '请输入邮箱或手机号',
        path: ['email'],
      });
    } else if (data.email && data.phone) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '邮箱和手机号只能填写一个',
        path: ['phone'],
      });
    }
  });

export type InviteMemberSchemaInput = {
  role: 'member';
  displayName?: string;
} & (
  | { email: string; phone?: never }
  | { email?: never; phone: string }
);

// ============================
// Tenant / Team schema
// ============================

export const createTenantSchema = z.object({
  name: z.string().min(1, '团队名称不能为空').max(80, '团队名称最多80字'),
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/, 'slug 只能包含小写字母、数字和中划线')
    .optional(),
  type: z.enum(['team', 'enterprise']).optional().default('team'),
});

export type CreateTenantInput = z.infer<typeof createTenantSchema>;

export const updateTenantSchema = z.object({
  name: z.string().min(1, '团队名称不能为空').max(80, '团队名称最多80字').optional(),
});

export type UpdateTenantInput = z.infer<typeof updateTenantSchema>;

export const updateTenantMemberSchema = z.object({
  role: z.literal('member').optional(),
  status: z.enum(['active', 'inactive']).optional(),
});

export type UpdateTenantMemberInput = z.infer<typeof updateTenantMemberSchema>;

/** 企业所有权转让属于高风险操作，必须用当前管理员手机号验证码二次确认。 */
export const transferEnterpriseOwnerSchema = z.object({
  code: smsCodeField,
});

export type TransferEnterpriseOwnerInput = z.infer<typeof transferEnterpriseOwnerSchema>;

// ============================
// 用量查询 schema
// ============================

export const usageQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(7),
});

export type UsageQueryInput = z.infer<typeof usageQuerySchema>;

// ============================
// Admin — Channel schemas
// ============================

export const createChannelSchema = z.object({
  name: z.string().min(1),
  provider: z.string().min(1),
  baseUrl: z.string().min(1),
  apiKey: z.string().min(1),
  models: z.string().optional(),
  /** Per-model 配置 JSON，shape 见 api/src/channel/model-configs.ts。后端做严格校验 */
  modelConfigs: z.string().nullable().optional(),
  sdkType: z.string().optional(),
  priority: z.number().int().min(1).max(100).optional(),
  weight: z.number().int().min(1).max(100).optional(),
  maxRpm: z.number().int().optional(),
  maxTpm: z.number().int().optional(),
  remark: z.string().optional(),
});

export type CreateChannelInput = z.infer<typeof createChannelSchema>;

export const updateChannelSchema = createChannelSchema.partial().omit({ name: true, provider: true, baseUrl: true, apiKey: true }).extend({
  name: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  baseUrl: z.string().min(1).optional(),
  apiKey: z.string().min(1).optional(),
  isActive: z.boolean().optional(),
});

export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;

// ============================
// Admin — Product schemas
// ============================

export const createProductSchema = z.object({
  name: z.string().min(1),
  slug: z.string().min(1),
  description: z.string().optional(),
  icon: z.string().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export type CreateProductInput = z.infer<typeof createProductSchema>;

export const updateProductSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  icon: z.string().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export type UpdateProductInput = z.infer<typeof updateProductSchema>;

// ============================
// Admin — BoosterPack schemas
// ============================

export const createBoosterPackSchema = z.object({
  productId: z.string().optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  creditsAmount: z.number().int().min(1),
  priceCents: z.number().int().min(0),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export type CreateBoosterPackInput = z.infer<typeof createBoosterPackSchema>;

export const updateBoosterPackSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  creditsAmount: z.number().int().min(1).optional(),
  priceCents: z.number().int().min(0).optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export type UpdateBoosterPackInput = z.infer<typeof updateBoosterPackSchema>;

// ============================
// Admin — Bundle SKU schemas
// ============================

export const bundleSkuItemSchema = z.object({
  productId: z.string().min(1),
  planId: z.string().min(1).nullable().optional(),
  boosterPackId: z.string().min(1).nullable().optional(),
  billingType: z.enum(['SUBSCRIPTION', 'ONE_TIME']),
  name: z.string().optional(),
  unitAmountCents: z.number().int().min(1),
  originalUnitAmountCents: z.number().int().min(0).nullable().optional(),
  quantity: z.number().int().min(1).optional(),
  recurringInterval: z.enum(['month', 'year']).nullable().optional(),
  validityDays: z.number().int().min(0).nullable().optional(),
  sortOrder: z.number().int().optional(),
}).superRefine((item, ctx) => {
  if (item.billingType === 'SUBSCRIPTION') {
    if (!item.planId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '订阅项必须绑定套餐', path: ['planId'] });
    }
    if (item.boosterPackId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '订阅项不能绑定加油包', path: ['boosterPackId'] });
    }
    if (item.recurringInterval !== 'month' && item.recurringInterval !== 'year') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '订阅项必须配置续费周期', path: ['recurringInterval'] });
    }
  }
  if (item.billingType === 'ONE_TIME') {
    const targets = [item.planId, item.boosterPackId].filter(Boolean);
    if (targets.length !== 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '一次性项必须且只能绑定一个套餐或加油包' });
    }
  }
});

const bundleSkuBaseSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  currency: z.string().length(3).optional(),
  billingPeriod: z.enum(['monthly', 'quarterly', 'yearly']).optional(),
  amountCents: z.number().int().min(1).optional(),
  originalAmountCents: z.number().int().min(0).nullable().optional(),
  startAt: z.string().datetime().nullable().optional(),
  endAt: z.string().datetime().nullable().optional(),
  maxUsesPerUser: z.number().int().min(0).optional(),
  maxUsesTotal: z.number().int().min(0).optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  items: z.array(bundleSkuItemSchema).min(2),
});

export const createBundleSkuSchema = bundleSkuBaseSchema.superRefine((bundle, ctx) => {
  const hasSubscription = bundle.items.some((item) => item.billingType === 'SUBSCRIPTION');
  const hasOneTime = bundle.items.some((item) => item.billingType === 'ONE_TIME');
  if (!hasSubscription || !hasOneTime) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '组合套餐必须同时包含可续费项和一次性权益项', path: ['items'] });
  }
  if (bundle.startAt && bundle.endAt && new Date(bundle.startAt) >= new Date(bundle.endAt)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '开始时间必须早于结束时间', path: ['endAt'] });
  }
});

export type CreateBundleSkuInput = z.infer<typeof createBundleSkuSchema>;

export const updateBundleSkuSchema = bundleSkuBaseSchema.partial().extend({
  items: z.array(bundleSkuItemSchema).min(2).optional(),
}).superRefine((bundle, ctx) => {
  if (bundle.items) {
    const hasSubscription = bundle.items.some((item) => item.billingType === 'SUBSCRIPTION');
    const hasOneTime = bundle.items.some((item) => item.billingType === 'ONE_TIME');
    if (!hasSubscription || !hasOneTime) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '组合套餐必须同时包含可续费项和一次性权益项', path: ['items'] });
    }
  }
  if (bundle.startAt && bundle.endAt && new Date(bundle.startAt) >= new Date(bundle.endAt)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '开始时间必须早于结束时间', path: ['endAt'] });
  }
});

export type UpdateBundleSkuInput = z.infer<typeof updateBundleSkuSchema>;

// ============================
// Admin — Plan schemas
// ============================

export const createPlanSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  planType: z.string().optional(),
  monthlyPrice: z.number().int().min(0).optional(),
  quarterlyPrice: z.number().int().min(0).optional(),
  yearlyPrice: z.number().int().min(0).optional(),
  billingPeriod: z.string().optional(),
  monthlyCredits: z.number().int().min(0).optional(),
  creditsRollover: z.boolean().optional(),
  rolloverMaxMonths: z.number().int().min(0).optional(),
  rateLimitRpm: z.number().int().min(0).optional(),
  rateLimitTpm: z.number().int().min(0).optional(),
  maxContextWindow: z.number().int().min(0).optional(),
  overageEnabled: z.boolean().optional(),
  usageMultiplier: z.number().optional(),
  memberLimit: z.number().int().min(0).optional(),
  minimumSeats: z.number().int().min(0).optional(),
  dataTraining: z.string().optional(),
  supportTier: z.string().optional(),
  ssoEnabled: z.boolean().optional(),
  priorityAccess: z.boolean().optional(),
  badge: z.string().nullable().optional(),
  trialDays: z.number().int().min(0).optional(),
  features: z.unknown().optional(),
  isActive: z.boolean().optional(),
  isLegacy: z.boolean().optional(),
  salesLimit: z.number().int().min(0).optional(),
  sortOrder: z.number().int().optional(),
});

export type CreatePlanInput = z.infer<typeof createPlanSchema>;

// Update plan is PATCH-style: any subset of create fields. Backend
// (billing.admin.service.updatePlan) applies only provided keys.
// Without .partial(), `name` stays required and client calls like
// `planApi.update(id, { isActive: false })` would be type-rejected even
// though the server would accept them.
export const updatePlanSchema = createPlanSchema.omit({ id: true }).partial();
export type UpdatePlanInput = z.infer<typeof updatePlanSchema>;

// ============================
// Admin — Alert schemas
// ============================

export const createAlertSchema = z.object({
  name: z.string().min(1),
  metric: z.string().optional(),
  condition: z.string().min(1),
  threshold: z.number().optional(),
  windowMinutes: z.number().int().min(1).optional(),
});

export type CreateAlertInput = z.infer<typeof createAlertSchema>;

export const updateAlertSchema = createAlertSchema.partial().extend({
  isActive: z.boolean().optional(),
});
export type UpdateAlertInput = z.infer<typeof updateAlertSchema>;

// ============================
// Admin — Announcement schemas
// ============================

export const createAnnouncementSchema = z.object({
  title: z.string().min(1),
  content: z.string().min(1),
  type: z.string().optional(),
  targetAudience: z.string().optional(),
  startAt: z.string().datetime().nullable().optional(),
  endAt: z.string().datetime().nullable().optional(),
});

export type CreateAnnouncementInput = z.infer<typeof createAnnouncementSchema>;

export const updateAnnouncementSchema = createAnnouncementSchema.partial();
export type UpdateAnnouncementInput = z.infer<typeof updateAnnouncementSchema>;

// ============================
// Admin — FeatureFlag schemas
// ============================

export const upsertFeatureFlagSchema = z.object({
  key: z.string().min(1),
  value: z.boolean(),
  description: z.string().optional(),
  scope: z.string().optional(),
  scopeValue: z.string().nullable().optional(),
});

export type UpsertFeatureFlagInput = z.infer<typeof upsertFeatureFlagSchema>;

// ============================
// Admin — SystemPrompt schemas
// ============================

export const upsertSystemPromptSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  key: z.string().optional(),
  content: z.string().min(1),
  description: z.string().optional(),
});

export type UpsertSystemPromptInput = z.infer<typeof upsertSystemPromptSchema>;

// ============================
// Admin — ModelAccess schemas
// ============================

export const modelAccessItemSchema = z.object({
  tierId: z.string().optional(),
  planId: z.string().optional(),
  modelName: z.string().optional(),
  model: z.string().optional(),
  isActive: z.boolean().optional(),
  isAllowed: z.boolean().optional(),
  dailyLimit: z.number().int().optional(),
  creditMultiplier: z.number().optional(),
});

export type ModelAccessItemInput = z.infer<typeof modelAccessItemSchema>;

// ============================
// Admin — Role schemas
// ============================

export const createAdminRoleSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  permissions: z.string().optional(),
  key: z.string().optional(),
  sortOrder: z.number().int().optional(),
});

export type CreateAdminRoleInput = z.infer<typeof createAdminRoleSchema>;

export const updateAdminRoleSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  permissions: z.string().optional(),
  key: z.string().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export type UpdateAdminRoleInput = z.infer<typeof updateAdminRoleSchema>;

// ============================
// Admin — Member schemas
// ============================

export const inviteAdminMemberSchema = z.object({
  email: z.string().email(),
  roleId: z.string().min(1),
  name: z.string().optional(),
  phone: z.string().optional(),
  department: z.string().optional(),
});

export type InviteAdminMemberInput = z.infer<typeof inviteAdminMemberSchema>;

export const updateAdminMemberSchema = z.object({
  presetRole: z.string().optional(),
  permissions: z.record(z.boolean()).optional(),
  isActive: z.boolean().optional(),
  roleId: z.string().optional(),
  name: z.string().optional(),
  phone: z.string().optional(),
  department: z.string().optional(),
});

export type UpdateAdminMemberInput = z.infer<typeof updateAdminMemberSchema>;

// ============================
// Admin — User Update schema
// ============================

export const updateUserSchema = z.object({
  email: z.string().email().optional(),
  nickname: z.string().optional(),
  phone: z.string().optional(),
  role: z.string().optional(),
  isActive: z.boolean().optional(),
});

export type UpdateUserInput = z.infer<typeof updateUserSchema>;
