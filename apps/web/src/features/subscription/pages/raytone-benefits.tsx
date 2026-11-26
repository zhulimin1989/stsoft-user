import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, CreditCard, RefreshCw } from "lucide-react";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { PaymentModal } from "@/components/payment-modal";
import {
  PaymentAgreementDialog,
  paymentAgreementVersions,
  requiresPaymentAgreement,
} from "@/components/payment-agreement-dialog";
import { api } from "@/lib/api-client";
import { handleRealnameRequired } from "@/lib/verification";
import { useTokenPlanApi } from "@/features/subscription/token-plan-api";
import { useTokenPlanContext } from "@/features/subscription/token-plan-context";
import {
  absolutePaymentResultUrl,
  paymentResultPath,
  TOKEN_PLAN_BENEFITS_RETURN_TO,
  TOKEN_PLAN_QUOTA_RETURN_TO,
} from "@/pages/payment/payment-return";
import {
  fetchPaymentMethods,
  selectPaymentMethod,
  type CheckoutChannel,
  type CheckoutPaymentMethod,
} from "@/lib/payment-methods";
import { resolveCurrentTokenPlanProduct, type BillingProduct } from "@/lib/product-context";
import {
  EMPTY_SUBSCRIPTION,
  WINDOW_SEC,
  creditWindowLimit,
  descriptionLines,
  displayablePlanFeatures,
  formatCents,
  formatCompactNumber,
  periodPrice,
  planBillingOptionForPeriod,
  planPrice,
  planTierRank,
  type BillingPeriod,
  type CurrentSubscription,
} from "@/features/subscription/subscription-utils";
import type { CreateOrderResponse, Plan } from "@ruidong/shared";

const PERIOD_ORDER: BillingPeriod[] = ["monthly", "quarterly", "yearly"];

// 限时活动展示（来自 GET /billing/plans/promotions，仅自营产品、仅已就绪 Stripe Coupon 的命中）。
// 口径与卡片一致：*MonthlyEquivCents 为月均价（分），*TotalCents 为整单价（分）。
// 注：后端 getPlanPromotions 仅对自营 CODING_PLAN 返回命中，转售 plan 自然无 promo，
// 故此页即便展示转售套餐（resale provider line views）也不会误显活动价。
type PlanPromotionHit = {
  campaignId: string;
  campaignName: string;
  originalTotalCents: number;
  campaignTotalCents: number;
  originalMonthlyEquivCents: number;
  campaignMonthlyEquivCents: number;
};
type PlanPromotions = Record<string, Partial<Record<BillingPeriod, PlanPromotionHit>>>;

export default function RaytoneBenefitsPage() {
  const { t } = useTranslation();
  const { loading: contextLoading, error: contextError } = useTokenPlanContext();
  const tokenPlanApi = useTokenPlanApi();
  const [product, setProduct] = useState<BillingProduct | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [subscription, setSubscription] = useState<CurrentSubscription>(EMPTY_SUBSCRIPTION);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState<BillingPeriod>("monthly");
  const [checkoutPlanId, setCheckoutPlanId] = useState<string | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<CheckoutPaymentMethod[]>([]);
  const [paymentMethodsLoading, setPaymentMethodsLoading] = useState(true);
  const [promotions, setPromotions] = useState<PlanPromotions>({});
  const [paymentChannel, setPaymentChannel] = useState<CheckoutChannel | null>(null);
  const [agreementPlan, setAgreementPlan] = useState<Plan | null>(null);
  const [qrPayment, setQrPayment] = useState<{
    orderId: string;
    payUrl: string;
    channel: CheckoutChannel;
    amountCents: number;
    currency: string;
  } | null>(null);

  const isActive = subscription.status === "active";
  const currentPlanId = isActive ? subscription.planId : null;

  const sortedPlans = useMemo(
    () => [...plans].sort((a, b) => a.sortOrder - b.sortOrder || planPrice(a) - planPrice(b)),
    [plans],
  );

  // Only surface billing periods that at least one self-operated plan actually
  // prices (a period with no priced plan would render $0 cards + a failing checkout).
  const availablePeriods = useMemo<BillingPeriod[]>(
    () => PERIOD_ORDER.filter((p) => plans.some((plan) => periodPrice(plan, p) > 0)),
    [plans],
  );
  const effectivePeriod = availablePeriods.includes(period) ? period : (availablePeriods[0] ?? "monthly");

  async function loadData() {
    if (!tokenPlanApi) {
      setLoading(false);
      setPaymentMethodsLoading(false);
      setProduct(null);
      setPlans([]);
      setSubscription(EMPTY_SUBSCRIPTION);
      setPaymentMethods([]);
      setPaymentChannel(null);
      setPromotions({});
      setError(contextError || t("tokenPlan.invoicesPage.tokenPlanAccountMissing"));
      return;
    }

    setLoading(true);
    setPaymentMethodsLoading(true);
    setError(null);
    try {
      const resolved = await resolveCurrentTokenPlanProduct();
      if (!resolved) {
        setProduct(null);
        setPlans([]);
        setSubscription(EMPTY_SUBSCRIPTION);
        setPaymentMethods([]);
        setPaymentChannel(null);
        setPromotions({});
        setError(t("subscription.selfOperated.productMissing"));
        return;
      }
      setProduct(resolved);
      const [plansResult, subscriptionResult, paymentMethodsResult, promotionsResult] =
        await Promise.allSettled([
          api.get<Plan[]>(`/billing/plans?productId=${encodeURIComponent(resolved.id)}`, {
            skipAuthRedirect: true,
            skipTenantHeader: true,
          }),
          tokenPlanApi.billing.getCurrentSubscription<CurrentSubscription>(resolved.id),
          fetchPaymentMethods({ orderType: "SUBSCRIPTION", productId: resolved.id }),
          // 限时活动展示价归属同一 TokenPlan scope；失败时静默回退无活动。
          tokenPlanApi.billing.getPlanPromotions<PlanPromotions>(resolved.id),
        ]);
      setPromotions(promotionsResult.status === "fulfilled" ? promotionsResult.value ?? {} : {});
      setPlans(plansResult.status === "fulfilled" ? plansResult.value ?? [] : []);
      setSubscription(
        subscriptionResult.status === "fulfilled"
          ? subscriptionResult.value ?? EMPTY_SUBSCRIPTION
          : EMPTY_SUBSCRIPTION,
      );
      if (paymentMethodsResult.status === "fulfilled") {
        setPaymentMethods(paymentMethodsResult.value);
        setPaymentChannel((current) => selectPaymentMethod(paymentMethodsResult.value, current)?.channel ?? null);
      } else {
        setPaymentMethods([]);
        setPaymentChannel(null);
      }
    } catch (err) {
      setPaymentMethods([]);
      setPaymentChannel(null);
      setError(err instanceof Error ? err.message : t("subscription.errors.loadFailed"));
    } finally {
      setLoading(false);
      setPaymentMethodsLoading(false);
    }
  }

  useEffect(() => {
    if (contextLoading) return;
    void loadData();
  }, [contextLoading, tokenPlanApi]);

  // A plan with no priced period (e.g. a free/granted plan) can't go through
  // Stripe checkout — the backend rejects subscription orders priced <= 0.
  function isPurchasable(plan: Plan): boolean {
    return planBillingOptionForPeriod(plan, effectivePeriod).monthlyEquivalentCents > 0;
  }

  // SUBSCRIPTION products lock the active plan (single subscription, upsert switch).
  // CODING_PLAN products bind to entitlement instances, so the active plan stays
  // purchasable (re-purchase / top-up), matching the upstream TokenPlan behavior.
  function lockCurrent(plan: Plan): boolean {
    return plan.id === currentPlanId && product?.billingMode !== "CODING_PLAN";
  }

  // 限量售卖：套餐售罄后，仅对「非当前持有者」拦截（同套餐续订不占名额，故当前 plan 不拦）。
  // 后端 soldOut 仅展示提示，准入以下单事务断言为准（售罄兜底靠 ConflictException toast）。
  function isSoldOut(plan: Plan): boolean {
    return Boolean(plan.soldOut) && plan.id !== currentPlanId;
  }

  // 自营套餐不支持降档（fix3 §3）：降档会让旧套餐剩余抵扣额凭空蒸发（如剩余抵扣 ¥200
  // 切到 ¥39 档 → ¥161 蒸发）。故低档 CTA 在前端置灰不可点，后端亦会拒绝兜底。
  // 仅在「已订阅 + 目标非当前 plan + 目标档位低于当前档位」时成立；未订阅时全部可购。
  function isDowngrade(plan: Plan): boolean {
    if (!isActive || !currentPlanId || plan.id === currentPlanId) return false;
    // 当前档位 rank 缺失（数据异常/加载态）时不判定降档，避免与 undefined 比较得到误判。
    if (typeof subscription.monthlyCredits !== "number") return false;
    return planTierRank(plan) < subscription.monthlyCredits;
  }

  async function handleSubscribe(plan: Plan) {
    if (!tokenPlanApi || !product || checkoutPlanId || lockCurrent(plan) || isDowngrade(plan) || !isPurchasable(plan)) return;
    // 异档=不同 plan.id（同档复购走同一 plan，仅周期 toggle 不换 plan）。异档切换（升级/降级）会替换
    // 当前套餐、迁移专属 Key、旧剩余积分叠加首月 → 二次确认；续订（同 plan.id）仅延期，不弹。
    // 锁定/不可购买的 plan 已在上一行提前 return，不会走到这里。
    if (isActive && currentPlanId && plan.id !== currentPlanId) {
      if (!window.confirm(t("subscription.plans.switchConfirm", { plan: plan.name }))) return;
    }
    const selectedPaymentMethod = selectPaymentMethod(paymentMethods, paymentChannel);
    if (!selectedPaymentMethod) {
      alert(t("subscription.errors.paymentUnavailable"));
      return;
    }
    if (requiresPaymentAgreement()) {
      setAgreementPlan(plan);
      return;
    }
    await createSubscriptionOrder(plan);
  }

  async function createSubscriptionOrder(plan: Plan) {
    if (!tokenPlanApi || !product || checkoutPlanId || lockCurrent(plan) || isDowngrade(plan) || !isPurchasable(plan)) return;
    const selectedPaymentMethod = selectPaymentMethod(paymentMethods, paymentChannel);
    if (!selectedPaymentMethod) {
      alert(t("subscription.errors.paymentUnavailable"));
      return;
    }
    const option = planBillingOptionForPeriod(plan, effectivePeriod);
    setCheckoutPlanId(plan.id);
    try {
      const result = await tokenPlanApi.payment.createOrder<CreateOrderResponse>({
        orderType: "SUBSCRIPTION",
        productId: product.id,
        planId: plan.id,
        channel: selectedPaymentMethod.channel,
        currency: selectedPaymentMethod.currency,
        billingPeriod: option.period,
        ...paymentAgreementVersions("SUBSCRIPTION"),
        ...(selectedPaymentMethod.mode === "redirect"
          ? {
              successUrl: absolutePaymentResultUrl(
                window.location.origin,
                "/payment/success",
                TOKEN_PLAN_QUOTA_RETURN_TO,
              ),
              cancelUrl: absolutePaymentResultUrl(
                window.location.origin,
                "/payment/cancel",
                TOKEN_PLAN_BENEFITS_RETURN_TO,
              ),
            }
          : {}),
      });
      if (!result.payUrl) {
        alert(t("subscription.errors.paymentUnavailable"));
        return;
      }
      if (selectedPaymentMethod.mode === "redirect") {
        window.location.href = result.payUrl;
        return;
      }
      setQrPayment({
        orderId: result.order.id,
        payUrl: result.payUrl,
        channel: selectedPaymentMethod.channel,
        amountCents: result.order.amountCents,
        currency: selectedPaymentMethod.currency,
      });
    } catch (err) {
      // 国内版未实名时后端抛 REALNAME_REQUIRED → 跳实名引导页（与充值/买套餐一致）；
      // 国际版（auth0）后端不再抛此错，此分支不触发。
      if (handleRealnameRequired(err, window.location.pathname)) return;
      alert(err instanceof Error ? err.message : t("subscription.errors.checkoutFailed"));
    } finally {
      setCheckoutPlanId(null);
    }
  }

  // The current plan's CTA is always disabled here. We intentionally do NOT
  // offer "change billing period for the current tier": /billing/current-subscription
  // does not return the active billingPeriod, so we cannot tell whether the
  // selected period differs. Tier changes go through the other cards (switch/upgrade).
  function ctaLabel(plan: Plan): string {
    if (lockCurrent(plan)) return t("subscription.plans.currentAction");
    if (checkoutPlanId === plan.id) return t("subscription.plans.redirecting");
    if (isSoldOut(plan)) return t("subscription.plans.soldOut");
    if (!isPurchasable(plan)) return t("subscription.benefits.unavailable");
    if (!isActive) return t("subscription.plans.subscribe");
    // 已订阅自营（fix3 §3）：同档复购=续订（延期）；档位按 monthlyCredits 排序——
    // 高于当前=升级、低于当前=切换（降级）。不用月价比较（促销/年付折扣会让价格排序漂移）。
    if (plan.id === currentPlanId) return t("subscription.plans.renew");
    if (isDowngrade(plan)) return t("subscription.plans.downgradeBlocked");
    return planTierRank(plan) > subscription.monthlyCredits
      ? t("subscription.plans.upgrade")
      : t("subscription.plans.switch");
  }

  if (contextLoading || loading) {
    return (
      <ConsolePage title={t("tokenPlan.benefits.title")} description={t("tokenPlan.benefits.description")}>
        <SectionPanel>
          <p className="py-10 text-center text-sm text-[#6B7280]">{t("common.loading")}</p>
        </SectionPanel>
      </ConsolePage>
    );
  }

  return (
    <ConsolePage
      title={t("tokenPlan.benefits.title")}
      description={t("tokenPlan.benefits.description")}
      actions={
        <div className="flex flex-wrap items-center gap-3">
          {availablePeriods.length > 1 ? (
            <div className="inline-flex rounded-full border border-[#E7E1D7] bg-white/70 p-1">
              {availablePeriods.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPeriod(p)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                    effectivePeriod === p ? "bg-[#0E2A47] text-white" : "text-[#6B7280]"
                  }`}
                >
                  {t(`tokenPlan.benefits.period.${p}`)}
                </button>
              ))}
            </div>
          ) : null}
          <button type="button" className="api-btn" onClick={loadData}>
            <RefreshCw className="h-3.5 w-3.5" />
            {t("common.refresh")}
          </button>
        </div>
      }
    >
      {error ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {error}
        </div>
      ) : null}

      {sortedPlans.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[#E0D8CA] bg-white/45 px-4 py-12 text-center text-lg font-medium text-[#4A5160]">
          {t("subscription.selfOperated.plansEmpty")}
        </div>
      ) : (
        <>
          {/* tier cards */}
          <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-4">
            {sortedPlans.map((plan) => {
              const isCurrent = plan.id === currentPlanId;
              const option = planBillingOptionForPeriod(plan, effectivePeriod);
              const promo = promotions[plan.id]?.[effectivePeriod];
              const features = displayablePlanFeatures(plan);
              return (
                <article
                  key={plan.id}
                  className={`relative flex flex-col rounded-lg border bg-[#FFFEFB] p-5 ${
                    isCurrent
                      ? "border-[#0E2A47]"
                      : plan.badge
                        ? "border-[#E8B464] shadow-[0_14px_30px_rgba(232,180,100,0.18)]"
                        : "border-[#E7E1D7]"
                  }`}
                >
                  {plan.badge ? (
                    <span className="absolute -top-2.5 left-5 rounded-md bg-[#E8B464] px-2.5 py-0.5 text-[11px] font-bold text-[#3a2a08]">
                      {plan.badge}
                    </span>
                  ) : null}
                  <h3 className="text-lg font-bold text-[#0E2A47]">{plan.name}</h3>
                  <div className="mt-4 flex flex-wrap items-baseline gap-1">
                    <span className="text-3xl font-extrabold text-[#0A0F1A]">
                      {formatCents(promo ? promo.campaignMonthlyEquivCents : option.monthlyEquivalentCents)}
                    </span>
                    {promo ? (
                      <span className="text-sm font-semibold text-[#9AA3AF] line-through">
                        {formatCents(promo.originalMonthlyEquivCents)}
                      </span>
                    ) : null}
                    <span className="text-xs text-[#6B7280]">
                      {option.period === "monthly"
                        ? t("subscription.plans.perMonth")
                        : t("subscription.benefits.perMonthEquivalent")}
                    </span>
                    {promo ? (
                      <span className="rounded bg-[#FBEAD2] px-1.5 py-0.5 text-[10px] font-bold text-[#9A5B12]">
                        {t("subscription.benefits.promo.badge")}
                      </span>
                    ) : null}
                  </div>
                  <div className="min-h-[18px] text-xs text-[#8B94A3]">
                    {option.period === "quarterly"
                      ? t("subscription.plans.billedQuarterly", {
                          value: formatCents(promo ? promo.campaignTotalCents : option.chargeCents),
                        })
                      : option.period === "yearly"
                        ? t("subscription.plans.billedYearly", {
                            value: formatCents(promo ? promo.campaignTotalCents : option.chargeCents),
                          })
                        : ""}
                  </div>
                  {promo ? (
                    <div className="text-[11px] leading-4 text-[#A9762E]">
                      {t("subscription.benefits.promo.note")}
                    </div>
                  ) : null}

                  {/* 月/7d/5h 三行固定 → 描述（在其下）→ features → CTA（底部），对齐 fix3 设计稿 §3 */}
                  <PlanCreditRows plan={plan} />
                  <PlanDescriptionLines description={plan.description} />

                  <ul className="mt-3 flex flex-col gap-2">
                    {features.map((feature, idx) => (
                      <li key={idx} className="flex gap-2 text-xs leading-5 text-[#2A2F3A]">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C9943C]" />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>

                  {/* mt-auto：把 CTA 压到卡片底部，各档卡片等高时按钮底对齐 */}
                  <button
                    type="button"
                    className={`api-btn mt-auto w-full justify-center ${lockCurrent(plan) || isDowngrade(plan) || isSoldOut(plan) ? "" : "is-on"}`}
                    disabled={lockCurrent(plan) || isDowngrade(plan) || isSoldOut(plan) || checkoutPlanId === plan.id || !isPurchasable(plan) || paymentMethodsLoading}
                    title={isSoldOut(plan) ? t("subscription.plans.soldOut") : isDowngrade(plan) ? t("subscription.plans.downgradeBlockedHint") : undefined}
                    onClick={() => handleSubscribe(plan)}
                  >
                    <CreditCard className="h-3.5 w-3.5" />
                    {ctaLabel(plan)}
                  </button>
                </article>
              );
            })}
          </div>

          {isActive ? (
            <p className="mt-3 text-xs text-[#8B94A3]">{t("subscription.benefits.prorationNote")}</p>
          ) : null}
        </>
      )}
      <PaymentModal
        open={qrPayment !== null}
        orderId={qrPayment?.orderId ?? ""}
        payUrl={qrPayment?.payUrl ?? ""}
        channel={qrPayment?.channel ?? "ALIPAY"}
        amountCents={qrPayment?.amountCents ?? 0}
        currency={qrPayment?.currency}
        onSuccess={() => {
          setQrPayment(null);
          window.location.href = paymentResultPath("/payment/success", TOKEN_PLAN_QUOTA_RETURN_TO);
        }}
        onClose={() => setQrPayment(null)}
      />
      <PaymentAgreementDialog
        open={agreementPlan !== null}
        loading={agreementPlan !== null && checkoutPlanId === agreementPlan.id}
        onCancel={() => setAgreementPlan(null)}
        onConfirm={() => {
          const nextPlan = agreementPlan;
          if (!nextPlan) return;
          setAgreementPlan(null);
          void createSubscriptionOrder(nextPlan);
        }}
      />
    </ConsolePage>
  );
}

/** plan.description 按 \n 分行展示（空行跳过）；无描述回退默认文案。 */
function PlanDescriptionLines({ description }: { description?: string | null }) {
  const { t } = useTranslation();
  const lines = descriptionLines(description);
  return (
    <div className="mt-1 min-h-[18px] space-y-0.5 text-xs text-[#6B7280]">
      {lines.length > 0 ? (
        lines.map((line, idx) => <p key={`${idx}-${line}`}>{line}</p>)
      ) : (
        <p>{t("subscription.selfOperated.defaultPlanDescription")}</p>
      )}
    </div>
  );
}

/**
 * 档次卡固定 3 行积分额度（fix3 §3）：月度（plan.monthlyCredits）/ 每周（7d CREDITS 规则）/
 * 每 5 小时（5h CREDITS 规则）。三行恒展示；周/5h 无对应 enforced ROLLING 规则时显示「-」（不隐藏）。
 * 配额模板其它维度（REQUESTS/token 等）不在此展示（仅作执行/内部）。
 */
function PlanCreditRows({ plan }: { plan: Plan }) {
  const { t } = useTranslation();
  const week = creditWindowLimit(plan.quotaRules, WINDOW_SEC.week);
  const fiveHour = creditWindowLimit(plan.quotaRules, WINDOW_SEC.fiveHour);
  // 月/7d/5h 三行固定展示（fix3 §3）；7d/5h 从配额模板提取不到时显示「-」，不隐藏整行。
  return (
    <dl className="mt-4 flex flex-col gap-1.5 border-y border-[#E7E1D7]/70 py-3 text-xs text-[#2A2F3A]">
      <CreditRow label={t("subscription.benefits.creditRows.monthly")} value={formatCompactNumber(plan.monthlyCredits)} />
      <CreditRow
        label={t("subscription.benefits.creditRows.week")}
        value={week != null ? formatCompactNumber(week) : "-"}
      />
      <CreditRow
        label={t("subscription.benefits.creditRows.fiveHour")}
        value={fiveHour != null ? formatCompactNumber(fiveHour) : "-"}
      />
    </dl>
  );
}

function CreditRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between">
      <dt className="text-[#6B7280]">{label}</dt>
      <dd className="font-bold text-[#0A0F1A]">{value}</dd>
    </div>
  );
}
