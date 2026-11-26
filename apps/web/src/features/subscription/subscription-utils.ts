import type { Plan, PlanQuotaRuleView } from "@ruidong/shared";
import { formatCurrencyCents } from "@/lib/format";

export type SubscriptionStatus = "active" | "expired" | "none" | string;
export type BillingPeriod = "monthly" | "quarterly" | "yearly";

export interface CurrentSubscription {
  productId?: string | null;
  billingMode?: string | null;
  planId: string | null;
  planName: string;
  monthlyPrice: number;
  monthlyCredits: number;
  rateLimitRpm: number;
  rateLimitTpm: number;
  maxContextWindow: number;
  /** 自营 CodingPlan 的配额模板规则视图（其余套餐不返回）。 */
  quotaRules?: PlanQuotaRuleView[];
  /** 自营 CodingPlan 当前 ACTIVE 且未过期的 entitlement id（专属 Key 区块的单一事实源）。 */
  codingPlanEntitlementId?: string | null;
  /** CodingPlan 履约方式：platform_model_package / provider_resale。 */
  fulfillmentMode?: string | null;
  /** 自营 CodingPlan 用量概览（fix3 §1，其余套餐不返回）：month=月度累计池(CONSUME 自周期起/预算=monthlyCredits/reset=至到期，
   *  非滚动窗口)；week(7d)/fiveHour(5h)=滚动窗口的 已用/预算/重置倒计时(秒)。 */
  usageWindows?: {
    month?: { usedCredits: number; budgetCredits: number; resetInSec: number | null };
    week?: { usedCredits: number; budgetCredits: number; resetInSec: number | null };
    fiveHour?: { usedCredits: number; budgetCredits: number; resetInSec: number | null };
  };
  features: string[];
  status: SubscriptionStatus;
  expiresAt: string | null;
}

export const EMPTY_SUBSCRIPTION: CurrentSubscription = {
  productId: null,
  billingMode: null,
  planId: null,
  planName: "No plan",
  monthlyPrice: 0,
  monthlyCredits: 0,
  rateLimitRpm: 0,
  rateLimitTpm: 0,
  maxContextWindow: 0,
  quotaRules: [],
  codingPlanEntitlementId: null,
  fulfillmentMode: null,
  features: [],
  status: "none",
  expiresAt: null,
};

export function formatCents(cents: number, currency?: string) {
  return formatCurrencyCents(cents, currency);
}

export function formatCompactNumber(value: number) {
  return Math.round(value).toLocaleString("en-US");
}

export function formatDate(value: string | null, locale: string, fallback: string) {
  if (!value) return fallback;
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

export function formatDateTime(value: string | null, locale: string, fallback: string) {
  if (!value) return fallback;
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export function positiveOrNull(value: number | null | undefined) {
  return value && value > 0 ? value : null;
}

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

/**
 * 用户端只渲染会被网关真实执行的规则（enforced），避免「承诺了不执行」的误导；
 * 7d 等暂未下发的窗口待网关口径放行后 enforced 自动变 true，前端零改动跟进。
 */
export function enforcedQuotaRules(rules: PlanQuotaRuleView[] | undefined): PlanQuotaRuleView[] {
  return (rules ?? []).filter((rule) => rule.enforced);
}

/** 窗口文案：每 6 小时 / 每 7 天 / 每 30 分钟（durationSec 优先按天、小时、分钟取整）。 */
export function quotaRuleWindowText(rule: PlanQuotaRuleView, t: TranslateFn): string {
  const sec = rule.durationSec;
  if (sec % 86400 === 0) return t("subscription.quota.rule.window.days", { n: sec / 86400 });
  if (sec % 3600 === 0) return t("subscription.quota.rule.window.hours", { n: sec / 3600 });
  if (sec % 60 === 0) return t("subscription.quota.rule.window.minutes", { n: sec / 60 });
  return t("subscription.quota.rule.window.seconds", { n: sec });
}

/** 指标文案：次请求 / Tokens / 输入 Tokens / 输出 Tokens / 积分。 */
export function quotaRuleMetricText(rule: PlanQuotaRuleView, t: TranslateFn): string {
  return t(`subscription.quota.rule.metric.${rule.metric}`);
}

/** 配额页 InlineStat / 对比表行的标签：「每 6 小时次请求（每个 Key）」。 */
export function quotaRuleStatLabel(rule: PlanQuotaRuleView, t: TranslateFn): string {
  return t("subscription.quota.rule.statLabel", {
    window: quotaRuleWindowText(rule, t),
    metric: quotaRuleMetricText(rule, t),
  });
}

/** 规则在列表/对比中的稳定 key。 */
export function quotaRuleKey(rule: PlanQuotaRuleView): string {
  return `${rule.metric}:${rule.windowType}:${rule.durationSec}`;
}

/** 滚动窗口秒数常量（与配额模板规则 durationSec 对齐）。 */
export const WINDOW_SEC = { week: 604800, fiveHour: 18000 } as const;

/**
 * benefits 选购/展示专用：取套餐配额模板里「CREDITS · ROLLING」规则在指定窗口的 limitValue
 * （月/7d/5h 积分额度）。周=604800s、5h=18000s；无对应规则返回 null。
 *
 * **不依赖 enforced**：展示的是套餐模板配置的积分额度（fix3 §3「取自配额模板」），与运行时滚动配额
 * 开关 BILLING_ROLLING_QUOTA_GATE_ENABLED 无关（gate 关时后端把 quotaRules 全标 enforced=false，
 * 但规则仍在响应里）。**勿用于「当前限流/执行态/可用额度」展示**——那类用后端 usageWindows。
 */
export function creditWindowLimit(
  rules: PlanQuotaRuleView[] | undefined,
  durationSec: number,
): number | null {
  const match = (rules ?? []).find(
    (r) => r.metric === "CREDITS" && r.windowType === "ROLLING" && r.durationSec === durationSec,
  );
  return match ? match.limitValue : null;
}

/**
 * 本周用量 / 频限明细两卡的三态（fix3 §1）——口径：月度 quota 耗尽 ≠ 不可用。
 * - normal（quotaCredits>0）：正常显 %/重置倒计时。
 * - sustaining（quotaCredits≤0 && totalCredits>0）：月额度用尽、靠加油包/赠送维持，仍显实际 %/倒计时 + 小字提示。
 * - depleted（totalCredits≤0）：余额总池耗尽，置灰、显「等待月额度重置」。
 */
export type QuotaWindowState = "normal" | "sustaining" | "depleted";

export function quotaWindowState(
  quotaCredits: number | null | undefined,
  totalCredits: number | null | undefined,
): QuotaWindowState {
  // 保守：仅当字段「确实存在」才下结论。缺字段/未加载/老接口回退一律按 normal，
  // 避免把「没拿到 credits」误判成总池耗尽而错误置灰「等待月额度重置」。
  if (totalCredits != null && totalCredits <= 0) return "depleted";
  if (totalCredits != null && totalCredits > 0 && quotaCredits != null && quotaCredits <= 0) {
    return "sustaining";
  }
  return "normal";
}

/**
 * 滚动窗口是否「自身已耗尽」（已用 ≥ 预算）。预算非法（≤0）视为未耗尽（不渲染该卡/不约束）。
 * 用于窗口级联：窄窗口(5h)可用量受更宽窗口(7d/月)封顶——7d 耗尽时 5h 即便自身有余量也不可用。
 */
export function isRollingWindowExhausted(
  win: { usedCredits: number; budgetCredits: number } | null | undefined,
): boolean {
  return !!win && win.budgetCredits > 0 && win.usedCredits >= win.budgetCredits;
}

/**
 * 滚动窗口重置倒计时文案（fix3 §1）：
 * - null（窗口内无消耗）→ 「额度充足」(emptyKey)；
 * - unit='minutes'（5h 窗口）→「{N} 分钟后重置」；unit='hours'（7d 窗口，默认）→「{N} 小时后重置」。
 * 均向上取整、至少 1；刻意不换算成天，避免「7 天」掩盖真实剩余。
 */
export function formatResetCountdown(
  resetInSec: number | null | undefined,
  t: TranslateFn,
  emptyKey = "subscription.quota.cards.window.ample",
  unit: "hours" | "minutes" = "hours",
): string {
  if (resetInSec == null) return t(emptyKey);
  const sec = Math.max(0, resetInSec);
  if (unit === "minutes") {
    return t("subscription.quota.cards.window.resetInMinutes", { n: Math.max(1, Math.ceil(sec / 60)) });
  }
  return t("subscription.quota.cards.window.resetInHours", { n: Math.max(1, Math.ceil(sec / 3600)) });
}

/** plan.description 按 \n 分行（空行跳过），用于 benefits 档次卡按行展示。 */
export function descriptionLines(description: string | null | undefined): string[] {
  if (!description) return [];
  return description
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function isInternalPlanFeatureMarker(value: string): boolean {
  return /^provider_(resale|product):/i.test(value);
}

/** 用户侧套餐卡片可展示权益；过滤历史迁移/路由选择用的内部 marker。 */
export function displayablePlanFeatures(plan: Pick<Plan, "features">): string[] {
  return (plan.features ?? [])
    .filter((feature): feature is string => typeof feature === "string")
    .map((feature) => feature.trim())
    .filter((feature) => feature.length > 0 && !isInternalPlanFeatureMarker(feature));
}

/**
 * 档位高低比较口径（fix3 §3 CTA）：固定按 monthlyCredits 排序判档，
 * 不用月价（促销/年付折扣会让价格排序漂移），不依赖名字。
 */
export function planTierRank(plan: Plan): number {
  return plan.monthlyCredits ?? 0;
}

/**
 * 旧散字段（RPM/TPM/上下文）是否允许出场：仅当该套餐没有任何 enforced 规则
 * 且字段值 > 0（回退序：enforced 规则 > 散字段(>0) > 隐藏）。
 * 有规则的存量套餐即使散字段残留旧值（如 200000 上下文）也不再展示，避免误导。
 */
export function showsLegacyScalar(
  quotaRules: PlanQuotaRuleView[] | undefined,
  value: number,
): boolean {
  return enforcedQuotaRules(quotaRules).length === 0 && value > 0;
}

export interface PlanBillingOption {
  period: BillingPeriod;
  monthlyEquivalentCents: number;
  chargeCents: number;
}

export function isBillingPeriod(value: string | null | undefined): value is BillingPeriod {
  return value === "monthly" || value === "quarterly" || value === "yearly";
}

export function periodPrice(plan: Plan, period: BillingPeriod) {
  if (period === "quarterly") return plan.quarterlyPrice || 0;
  if (period === "yearly") return plan.yearlyPrice || 0;
  return plan.monthlyPrice || 0;
}

export function periodMonths(period: BillingPeriod) {
  if (period === "quarterly") return 3;
  if (period === "yearly") return 12;
  return 1;
}

/** Resolve the plan's preferred billing option (preferred period, else first priced). */
export function resolvePlanBillingOption(plan: Plan): PlanBillingOption {
  const preferred = isBillingPeriod(plan.billingPeriod) ? plan.billingPeriod : "monthly";
  const periods: BillingPeriod[] = [
    preferred,
    ...(["monthly", "quarterly", "yearly"] as BillingPeriod[]).filter((period) => period !== preferred),
  ];
  const period = periods.find((candidate) => periodPrice(plan, candidate) > 0) ?? preferred;
  const monthlyEquivalentCents = periodPrice(plan, period);
  return {
    period,
    monthlyEquivalentCents,
    chargeCents: monthlyEquivalentCents * periodMonths(period),
  };
}

/**
 * Billing option for a specific requested period; falls back to the plan's
 * preferred priced option when the requested period has no price.
 */
export function planBillingOptionForPeriod(plan: Plan, period: BillingPeriod): PlanBillingOption {
  const priced = periodPrice(plan, period);
  if (priced > 0) {
    return { period, monthlyEquivalentCents: priced, chargeCents: priced * periodMonths(period) };
  }
  return resolvePlanBillingOption(plan);
}

export function planPrice(plan: Plan) {
  return resolvePlanBillingOption(plan).monthlyEquivalentCents;
}
