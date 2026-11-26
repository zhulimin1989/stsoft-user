/** 企业二要素核验结果（内部规范化，见 M0 §10.2.7 返回映射）。 */
export type EnterpriseVerifyOutcome =
  | 'consistent' // BizCode=1：一致 → 写 VERIFIED
  | 'inconsistent' // BizCode=2：不一致
  | 'not_found' // BizCode=3：未查得
  | 'not_configured' // 真实核验配置缺失（fail-closed，不自动 mock）
  | 'provider_unavailable' // 服务异常/超时（可重试）
  | 'provider_quota_exhausted'; // 欠费/限流（可重试 + 告警）

export interface EnterpriseVerifyResult {
  outcome: EnterpriseVerifyOutcome;
  /** 阿里云 Result.BizCode（1/2/3），审计用；异常时可为空。 */
  bizCode?: string;
  /** 服务端生成的商户流水号（可追溯，脱敏审计允许存）。 */
  merchantBizId?: string;
  /** provider 调用耗时（ms），脱敏审计允许存。 */
  providerLatencyMs?: number;
}

export interface EnterpriseVerifyInput {
  enterpriseName: string;
  uscc: string;
  /** 服务端生成，建议 = verificationId 或 provisioning 幂等 id。 */
  merchantBizId: string;
  /** 便于 provider 侧幂等/审计的用户标识。 */
  merchantUserId: string;
}

/** 企业二要素核验 provider 抽象（真实=阿里云 EntElementVerifyV2；mock=可控返回）。 */
export interface EnterpriseVerifyProvider {
  /** 管理入口用于 fail-closed capability；实现未声明时视为未就绪。 */
  readonly ready?: boolean;
  verifyEnterprise(input: EnterpriseVerifyInput): Promise<EnterpriseVerifyResult>;
}

export const ENTERPRISE_VERIFY_PROVIDER = Symbol('ENTERPRISE_VERIFY_PROVIDER');
