import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Building2, Check, CreditCard, RefreshCw, Sparkles } from "lucide-react";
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
  TOKEN_PLAN_VENDOR_MARKET_RETURN_TO,
  TOKEN_PLAN_VENDOR_PURCHASED_RETURN_TO,
} from "@/pages/payment/payment-return";
import {
  fetchPaymentMethods,
  selectPaymentMethod,
  type CheckoutChannel,
  type CheckoutPaymentMethod,
} from "@/lib/payment-methods";
import { resolveCurrentTokenPlanResaleProduct, type BillingProduct } from "@/lib/product-context";
import {
  descriptionLines,
  displayablePlanFeatures,
  formatCents,
  formatCompactNumber,
  formatDate,
  resolvePlanBillingOption,
  type BillingPeriod,
} from "@/features/subscription/subscription-utils";
import { providerDisplayName } from "@/features/subscription/provider-display";
import type { CreateOrderResponse, Plan } from "@ruidong/shared";

interface VendorPlan {
  id: string;
  vendorName: string;
  name: string;
  summary: string;
  monthlyPriceCents: number;
  chargeCents: number;
  billingPeriod: BillingPeriod;
  monthlyCredits: number;
  model: string;
  features: string[];
  plan: Plan;
}

interface CodingPlanEntitlement {
  id: string;
  planId: string;
  fulfillmentMode: string;
  status: string;
  expiresAt: string | null;
  plan: {
    id: string;
  } | null;
}

function vendorModelLabel(plan: Plan, providerName: string) {
  if (plan.maxContextWindow > 0) return `${formatCompactNumber(plan.maxContextWindow)} context`;
  return providerName;
}

function planToVendorPlan(plan: Plan, product: BillingProduct, defaultSummary: string): VendorPlan {
  const vendorName = providerDisplayName({ fallback: product.name });
  const description = descriptionLines(plan.description);
  const option = resolvePlanBillingOption(plan);
  const featureSet = new Set<string>();
  for (const feature of description.slice(1)) featureSet.add(feature);
  for (const feature of displayablePlanFeatures(plan)) featureSet.add(feature);
  if (plan.rateLimitRpm > 0) featureSet.add(`${formatCompactNumber(plan.rateLimitRpm)} RPM`);
  if (plan.rateLimitTpm > 0) featureSet.add(`${formatCompactNumber(plan.rateLimitTpm)} TPM`);

  return {
    id: plan.id,
    vendorName,
    name: plan.name,
    summary: description[0] || defaultSummary,
    monthlyPriceCents: option.monthlyEquivalentCents,
    chargeCents: option.chargeCents,
    billingPeriod: option.period,
    monthlyCredits: plan.monthlyCredits,
    model: vendorModelLabel(plan, plan.name || product.name),
    features: [...featureSet],
    plan,
  };
}

function isActiveProviderResaleEntitlement(entitlement: CodingPlanEntitlement) {
  if (entitlement.fulfillmentMode.toLowerCase() !== "provider_resale") return false;
  if (entitlement.status.toLowerCase() !== "active") return false;
  if (!entitlement.expiresAt) return true;
  const expiresAt = new Date(entitlement.expiresAt);
  return Number.isNaN(expiresAt.getTime()) || expiresAt > new Date();
}

export default function VendorMarketPage() {
  const { t, i18n } = useTranslation();
  const { loading: contextLoading, error: contextError } = useTokenPlanContext();
  const tokenPlanApi = useTokenPlanApi();
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";
  const [product, setProduct] = useState<BillingProduct | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [entitlements, setEntitlements] = useState<CodingPlanEntitlement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [checkoutPlanId, setCheckoutPlanId] = useState<string | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<CheckoutPaymentMethod[]>([]);
  const [paymentMethodsLoading, setPaymentMethodsLoading] = useState(true);
  const [paymentChannel, setPaymentChannel] = useState<CheckoutChannel | null>(null);
  const [agreementPlan, setAgreementPlan] = useState<VendorPlan | null>(null);
  const [qrPayment, setQrPayment] = useState<{
    orderId: string;
    payUrl: string;
    channel: CheckoutChannel;
    amountCents: number;
    currency: string;
  } | null>(null);

  const displayPlans = useMemo(() => {
    if (!product) return [];
    return plans.map((plan) => planToVendorPlan(plan, product, t("subscription.resale.defaultPlanDescription")));
  }, [plans, product, t]);

  const activeEntitlementByPlanId = useMemo(() => {
    const result = new Map<string, CodingPlanEntitlement>();
    for (const entitlement of entitlements) {
      if (!isActiveProviderResaleEntitlement(entitlement)) continue;
      const planId = entitlement.planId || entitlement.plan?.id;
      if (planId && !result.has(planId)) result.set(planId, entitlement);
    }
    return result;
  }, [entitlements]);

  function periodLabel(period: BillingPeriod) {
    return t(`tokenPlan.benefits.period.${period}`);
  }

  function priceCycleText(item: VendorPlan) {
    if (item.billingPeriod === "monthly") return t("subscription.plans.perMonth");
    return t("subscription.benefits.perMonthEquivalent");
  }

  function billingNote(item: VendorPlan) {
    if (item.billingPeriod === "monthly") return t("subscription.plans.billedMonthly");
    if (item.billingPeriod === "quarterly") {
      return t("subscription.plans.billedQuarterly", { value: formatCents(item.chargeCents) });
    }
    return t("subscription.plans.billedYearly", { value: formatCents(item.chargeCents) });
  }

  async function loadData() {
    if (!tokenPlanApi) {
      setLoading(false);
      setPaymentMethodsLoading(false);
      setProduct(null);
      setPlans([]);
      setEntitlements([]);
      setPaymentMethods([]);
      setPaymentChannel(null);
      setError(contextError || t("tokenPlan.invoicesPage.tokenPlanAccountMissing"));
      return;
    }

    setLoading(true);
    setPaymentMethodsLoading(true);
    setError(null);
    try {
      const nextProduct = await resolveCurrentTokenPlanResaleProduct();
      setProduct(nextProduct);
      if (!nextProduct) {
        setPlans([]);
        setEntitlements([]);
        setPaymentMethods([]);
        setPaymentChannel(null);
        setError(t("subscription.resale.productMissing"));
        return;
      }
      const [plansResult, entitlementsResult, paymentMethodsResult] = await Promise.allSettled([
        api.get<Plan[]>(
          `/billing/plans?productId=${encodeURIComponent(nextProduct.id)}`,
          { skipAuthRedirect: true, skipTenantHeader: true },
        ),
        tokenPlanApi.billing.listCodingPlanEntitlements<CodingPlanEntitlement>(nextProduct.id),
        fetchPaymentMethods({ orderType: "SUBSCRIPTION", productId: nextProduct.id }),
      ]);
      setPlans(plansResult.status === "fulfilled" ? plansResult.value ?? [] : []);
      setEntitlements(entitlementsResult.status === "fulfilled" ? entitlementsResult.value ?? [] : []);
      if (paymentMethodsResult.status === "fulfilled") {
        setPaymentMethods(paymentMethodsResult.value);
        setPaymentChannel((current) => selectPaymentMethod(paymentMethodsResult.value, current)?.channel ?? null);
      } else {
        setPaymentMethods([]);
        setPaymentChannel(null);
      }
    } catch (err) {
      setPlans([]);
      setEntitlements([]);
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

  function handleSubscribe(item: VendorPlan) {
    if (!tokenPlanApi || !product || checkoutPlanId) return;
    if (activeEntitlementByPlanId.has(item.plan.id)) return;
    const selectedPaymentMethod = selectPaymentMethod(paymentMethods, paymentChannel);
    if (!selectedPaymentMethod) {
      alert(t("subscription.errors.paymentUnavailable"));
      return;
    }
    if (requiresPaymentAgreement()) {
      setAgreementPlan(item);
      return;
    }
    void createSubscriptionOrder(item);
  }

  async function createSubscriptionOrder(item: VendorPlan) {
    if (!tokenPlanApi || !product || checkoutPlanId) return;
    if (activeEntitlementByPlanId.has(item.plan.id)) return;
    const selectedPaymentMethod = selectPaymentMethod(paymentMethods, paymentChannel);
    if (!selectedPaymentMethod) {
      alert(t("subscription.errors.paymentUnavailable"));
      return;
    }
    setCheckoutPlanId(item.plan.id);
    try {
      const result = await tokenPlanApi.payment.createOrder<CreateOrderResponse>({
        orderType: "SUBSCRIPTION",
        productId: product.id,
        planId: item.plan.id,
        channel: selectedPaymentMethod.channel,
        currency: selectedPaymentMethod.currency,
        billingPeriod: item.billingPeriod,
        ...paymentAgreementVersions("SUBSCRIPTION"),
        ...(selectedPaymentMethod.mode === "redirect"
          ? {
              successUrl: absolutePaymentResultUrl(
                window.location.origin,
                "/payment/success",
                TOKEN_PLAN_VENDOR_PURCHASED_RETURN_TO,
              ),
              cancelUrl: absolutePaymentResultUrl(
                window.location.origin,
                "/payment/cancel",
                TOKEN_PLAN_VENDOR_MARKET_RETURN_TO,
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

  return (
    <ConsolePage
      title={t("tokenPlan.market.title")}
      description={t("tokenPlan.market.description")}
      actions={
        <div className="flex flex-wrap items-center gap-3">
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

      <SectionPanel title={t("tokenPlan.market.catalogTitle")}>
        {contextLoading || loading ? (
          <p className="py-10 text-center text-sm text-[#6B7280]">{t("common.loading")}</p>
        ) : displayPlans.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#E0D8CA] bg-white/45 px-4 py-10 text-center text-sm text-[#6B7280]">
            {t("subscription.resale.plansEmpty")}
          </div>
        ) : (
          <div className="grid gap-5 [grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),420px))]">
            {displayPlans.map((item) => {
              const activeEntitlement = activeEntitlementByPlanId.get(item.plan.id) ?? null;
              const purchaseLocked = Boolean(activeEntitlement);
              return (
                <article
                  key={item.id}
                  className={`group relative flex min-h-[520px] flex-col overflow-hidden rounded-lg border bg-[#FFFEFB] p-6 shadow-[0_14px_34px_rgba(14,42,71,0.05)] transition duration-200 ${
                    purchaseLocked
                      ? "border-[#D8C39B]"
                      : "border-[#E7E1D7] hover:-translate-y-0.5 hover:border-[#D8C39B] hover:shadow-[0_18px_42px_rgba(14,42,71,0.09)]"
                  }`}
                >
                <div className="absolute inset-x-0 top-0 h-24 bg-[linear-gradient(180deg,rgba(232,180,100,0.16),rgba(255,254,251,0))]" />
                <div className="relative flex items-start justify-between gap-4">
                  <h3 className="min-w-0 text-2xl font-bold tracking-normal text-[#0A0F1A]">{item.name}</h3>
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#E7D8B8] bg-[#FFF8EA] px-3 py-1 text-xs font-semibold text-[#805B16]">
                    <Building2 className="h-3.5 w-3.5" />
                    {item.vendorName}
                  </span>
                </div>

                <p className="relative mt-7 text-sm font-semibold text-[#0E2A47]">
                  {periodLabel(item.billingPeriod)}
                </p>
                <div className="relative mt-3 flex items-end gap-1.5">
                  <span className="text-4xl font-extrabold leading-none text-[#0A0F1A]">
                    {formatCents(item.monthlyPriceCents)}
                  </span>
                  <span className="pb-1 text-sm font-semibold text-[#2A2F3A]">{priceCycleText(item)}</span>
                </div>
                <p className="relative mt-3 min-h-5 text-sm font-medium text-[#8B94A3]">
                  {purchaseLocked
                    ? t("tokenPlan.market.activeUntil", {
                        date: formatDate(
                          activeEntitlement?.expiresAt ?? null,
                          locale,
                          t("subscription.status.noExpiry"),
                        ),
                      })
                    : billingNote(item)}
                </p>

                <button
                  type="button"
                  className="api-btn is-on relative mt-8 w-full justify-center py-3 text-sm"
                  disabled={!product || purchaseLocked || checkoutPlanId === item.id || paymentMethodsLoading}
                  onClick={() => handleSubscribe(item)}
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  {purchaseLocked
                    ? t("tokenPlan.market.activeAction")
                    : checkoutPlanId === item.id
                      ? t("subscription.plans.redirecting")
                      : t("tokenPlan.market.purchaseAction")}
                </button>

                <div className="relative mt-8 flex items-start gap-3">
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#C9943C]" />
                  <p className="text-base font-bold leading-6 text-[#0A0F1A]">{item.summary}</p>
                </div>

                <div className="relative mt-5 flex flex-col gap-3 text-sm leading-6 text-[#4B5563]">
                  {item.features.length > 0 ? (
                    item.features.map((feature) => (
                      <p key={feature} className="flex items-start gap-3">
                        <Check className="mt-1 h-4 w-4 shrink-0 text-[#8A6A2E]" />
                        <span>{feature}</span>
                      </p>
                    ))
                  ) : (
                    <p className="flex items-start gap-3">
                      <Check className="mt-1 h-4 w-4 shrink-0 text-[#8A6A2E]" />
                      <span>{t("tokenPlan.purchased.upstreamPackageDescription")}</span>
                    </p>
                  )}
                </div>

                <div className="relative mt-auto flex flex-wrap gap-2 pt-6">
                  <span className="rounded-full border border-[#E7E1D7] bg-white/70 px-3 py-1 text-xs font-semibold text-[#6B7280]">
                    {item.model}
                  </span>
                  {item.monthlyCredits > 0 ? (
                    <span className="rounded-full border border-[#E7E1D7] bg-white/70 px-3 py-1 text-xs font-semibold text-[#6B7280]">
                      {t("tokenPlan.market.credits", { value: formatCompactNumber(item.monthlyCredits) })}
                    </span>
                  ) : null}
                </div>
                </article>
              );
            })}
          </div>
        )}
      </SectionPanel>
      <PaymentModal
        open={qrPayment !== null}
        orderId={qrPayment?.orderId ?? ""}
        payUrl={qrPayment?.payUrl ?? ""}
        channel={qrPayment?.channel ?? "ALIPAY"}
        amountCents={qrPayment?.amountCents ?? 0}
        currency={qrPayment?.currency}
        onSuccess={() => {
          setQrPayment(null);
          window.location.href = paymentResultPath("/payment/success", TOKEN_PLAN_VENDOR_PURCHASED_RETURN_TO);
        }}
        onClose={() => setQrPayment(null)}
      />
      <PaymentAgreementDialog
        open={agreementPlan !== null}
        loading={agreementPlan !== null && checkoutPlanId === agreementPlan.plan.id}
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
