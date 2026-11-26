import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Check, ChevronDown } from "lucide-react";
import { api } from "@/lib/api-client";
import { handleRealnameRequired } from "@/lib/verification";
import {
  PaymentAgreementDialog,
  paymentAgreementVersions,
  requiresPaymentAgreement,
} from "@/components/payment-agreement-dialog";
import { PaymentModal } from "@/components/payment-modal";
import { PaymentMethodSelector } from "@/components/payment-method-selector";
import { formatCurrencyCents, formatCurrencyDetail, getPlatformCurrency } from "@/lib/format";
import {
  fetchPaymentMethods,
  selectPaymentMethod,
  type CheckoutChannel,
  type CheckoutPaymentMethod,
} from "@/lib/payment-methods";
import type { CreateOrderResponse } from "@ruidong/shared";

type BundleOffer = {
  id: string;
  name: string;
  description: string;
  currency: string;
  amountCents: number;
  originalAmountCents: number | null;
  billingPeriod: string;
  items: Array<{
    id: string;
    name: string;
    productName: string;
    billingType: "SUBSCRIPTION" | "ONE_TIME";
    recurringInterval: string | null;
    validityDays: number | null;
  }>;
};

const plans = [
  {
    name: "PAYG",
    label: "按量付费",
    price: null,
    priceLabel: "免月费",
    description: "按实际用量计费，购买额度即用，额度 1 年有效。",
    features: [
      "无月费，用多少付多少",
      "购买额度送 5%",
      "支持所有模型",
      "标准并发限制",
      "标准路由",
      "用量仪表盘",
    ],
    cta: "免费开始",
    to: "/register",
    highlighted: false,
  },
  {
    name: "Pro",
    label: "月度订阅",
    price: 29,
    priceLabel: "$29/月",
    description: "包含 $35 额度，享受优先级路由和更高并发。",
    features: [
      "每月包含 $35 使用额度",
      "优先级路由，更快响应",
      "更高并发限制",
      "支持所有模型",
      "高级用量分析",
      "优先技术支持",
    ],
    cta: "订阅 Pro",
    to: "/register?plan=pro",
    highlighted: true,
  },
];

const modelPricing = [
  { model: "GPT-4o", input: 2.5, output: 10 },
  { model: "Claude Sonnet 4.6", input: 3, output: 15 },
  { model: "Gemini 2.5 Pro", input: 1.25, output: 10 },
  { model: "DeepSeek V3", input: 0.27, output: 1.1 },
  { model: "DeepSeek-R1", input: 0.55, output: 2.19 },
  { model: "Qwen Max", input: 1.6, output: 6.4 },
  { model: "Mistral Large", input: 2, output: 6 },
  { model: "GLM-4", input: 1, output: 4 },
  { model: "文心 4.0", input: 2, output: 8 },
  { model: "Moonshot-v1", input: 1, output: 4 },
];

const faqs = [
  {
    q: "PAYG 和 Pro 可以随时切换吗？",
    a: "可以。您可以随时从 PAYG 升级到 Pro，也可以在当前计费周期结束后降级回 PAYG。升级时立即生效，降级在当月结束后生效。",
  },
  {
    q: "Pro 包含的 $35 额度用完后怎么办？",
    a: "超出包含额度的部分将按 PAYG 费率自动计费，无需手动操作。您不会因为额度用完而被中断服务。",
  },
  {
    q: "额度购买有最低金额限制吗？",
    a: "最低 $5 起。我们支持多种支付方式，额度购买金额无上限。PAYG 用户购买额度即送 5%，额度 1 年有效，请按需购买。",
  },
  {
    q: "如何计算 Token 用量？",
    a: "我们使用与模型供应商一致的 Tokenizer 进行计算。每个请求的 Token 消耗会在控制台实时展示，包含 Prompt Tokens 和 Completion Tokens 的详细拆分。",
  },
];

export function PricingPage() {
  const modelPriceCurrency = getPlatformCurrency().toUpperCase();
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const [bundles, setBundles] = useState<BundleOffer[]>([]);
  const [buyingBundleId, setBuyingBundleId] = useState<string | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<CheckoutPaymentMethod[]>([]);
  const [paymentMethodsLoading, setPaymentMethodsLoading] = useState(true);
  const [paymentChannel, setPaymentChannel] = useState<CheckoutChannel | null>(null);
  const [agreementBundle, setAgreementBundle] = useState<BundleOffer | null>(null);
  const [qrPayment, setQrPayment] = useState<{
    orderId: string;
    payUrl: string;
    channel: CheckoutChannel;
    amountCents: number;
    currency: string;
  } | null>(null);

  useEffect(() => {
    api
      .get<BundleOffer[]>("/billing/bundles", { skipAuthRedirect: true })
      .then(setBundles)
      .catch(() => setBundles([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setPaymentMethodsLoading(true);
    fetchPaymentMethods({ orderType: "BUNDLE" })
      .then((methods) => {
        if (cancelled) return;
        setPaymentMethods(methods);
        setPaymentChannel((current) => selectPaymentMethod(methods, current)?.channel ?? null);
      })
      .catch(() => {
        if (cancelled) return;
        setPaymentMethods([]);
        setPaymentChannel(null);
      })
      .finally(() => {
        if (!cancelled) setPaymentMethodsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function handleBuyBundle(bundle: BundleOffer) {
    if (buyingBundleId) return;
    const selectedPaymentMethod = selectPaymentMethod(paymentMethods, paymentChannel);
    if (!selectedPaymentMethod) {
      alert("当前套餐暂未启用支付方式");
      return;
    }
    if (requiresPaymentAgreement()) {
      setAgreementBundle(bundle);
      return;
    }
    void createBundleOrder(bundle);
  }

  async function createBundleOrder(bundle: BundleOffer) {
    if (buyingBundleId) return;
    const selectedPaymentMethod = selectPaymentMethod(paymentMethods, paymentChannel);
    if (!selectedPaymentMethod) {
      alert("当前套餐暂未启用支付方式");
      return;
    }
    setBuyingBundleId(bundle.id);
    try {
      const origin = window.location.origin;
      const result = await api.post<CreateOrderResponse>("/payment/create", {
        orderType: "BUNDLE",
        bundleSkuId: bundle.id,
        channel: selectedPaymentMethod.channel,
        currency: selectedPaymentMethod.currency,
        billingPeriod: bundle.billingPeriod === "monthly" ? "monthly" : "yearly",
        ...paymentAgreementVersions("BUNDLE"),
        ...(selectedPaymentMethod.mode === "redirect"
          ? {
              successUrl: `${origin}/payment/success`,
              cancelUrl: `${origin}/payment/cancel`,
            }
          : {}),
      });
      if (!result.payUrl) return;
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
      if (handleRealnameRequired(err, window.location.pathname)) return;
      alert(err instanceof Error ? err.message : "组合套餐下单失败");
    } finally {
      setBuyingBundleId(null);
    }
  }

  const selectedPaymentMethod = selectPaymentMethod(paymentMethods, paymentChannel);

  return (
    <>
      {/* Hero */}
      <section className="px-4 py-24 text-center lg:py-32">
        <h1 className="text-gradient text-4xl font-bold tracking-tight md:text-5xl">
          简单透明的定价
        </h1>
        <p className="mt-4 text-muted-foreground">
          按需付费或订阅 Pro，选择最适合你的方案。
        </p>
      </section>

      {bundles.length > 0 && (
        <section className="mx-auto max-w-4xl px-4 pb-12">
          <div className="mb-5 flex items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold text-foreground">限时组合套餐</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                一次付款开通组合权益，后续仅续费可续费产品。
              </p>
            </div>
          </div>
          <div className="grid gap-6 md:grid-cols-2">
            {bundles.map((bundle) => (
              <div key={bundle.id} className="card-glow flex flex-col rounded-xl bg-card p-8">
                <div>
                  <span className="text-sm font-medium text-muted-foreground">
                    {bundle.billingPeriod === "monthly" ? "月付组合" : "年付组合"}
                  </span>
                  <h3 className="mt-1 text-2xl font-bold text-foreground">{bundle.name}</h3>
                  <div className="mt-3 flex items-baseline gap-2">
                    {bundle.originalAmountCents && bundle.originalAmountCents > bundle.amountCents && (
                      <span className="text-sm text-muted-foreground line-through">
                        {formatCurrencyCents(bundle.originalAmountCents, bundle.currency)}
                      </span>
                    )}
                    <span className="text-3xl font-bold text-foreground">
                      {formatCurrencyCents(bundle.amountCents, bundle.currency)}
                    </span>
                  </div>
                  {bundle.description && (
                    <p className="mt-2 text-sm text-muted-foreground">{bundle.description}</p>
                  )}
                </div>
                <ul className="mt-6 flex-1 space-y-3">
                  {bundle.items.map((item) => (
                    <li key={item.id} className="flex items-start gap-2 text-sm text-foreground">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <span>
                        {item.name || item.productName}
                        <span className="ml-2 text-muted-foreground">
                          {item.billingType === "SUBSCRIPTION" ? "自动续费" : "一次性权益"}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
                {paymentMethodsLoading ? (
                  <div className="mt-6 rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-sm text-muted-foreground">
                    支付方式加载中...
                  </div>
                ) : paymentMethods.length > 0 ? (
                  <PaymentMethodSelector
                    methods={paymentMethods}
                    value={paymentChannel}
                    onChange={setPaymentChannel}
                    disabled={buyingBundleId === bundle.id}
                    className="mt-6"
                  />
                ) : (
                  <div className="mt-6 rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-100">
                    当前套餐暂未启用支付方式
                  </div>
                )}
                <Button
                  className="mt-8 w-full bg-white text-black hover:bg-neutral-200"
                  size="lg"
                  disabled={buyingBundleId === bundle.id || paymentMethodsLoading || !selectedPaymentMethod}
                  onClick={() => handleBuyBundle(bundle)}
                >
                  {buyingBundleId === bundle.id ? "处理中..." : "购买组合套餐"}
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Plan Cards */}
      <section className="mx-auto max-w-4xl px-4 pb-24">
        <div className="grid gap-6 md:grid-cols-2">
          {plans.map((plan) => (
            <div
              key={plan.name}
              className={`card-glow flex flex-col rounded-xl bg-card p-8 ${
                plan.highlighted
                  ? "border-purple-500/30 ring-1 ring-purple-500/20"
                  : ""
              }`}
            >
              <div>
                <span className="text-sm font-medium text-muted-foreground">
                  {plan.label}
                </span>
                <h2 className="mt-1 text-3xl font-bold text-foreground">{plan.priceLabel}</h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  {plan.description}
                </p>
              </div>
              <ul className="mt-8 flex-1 space-y-3">
                {plan.features.map((f) => (
                  <li key={f} className="flex items-start gap-2 text-sm text-foreground">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
              <Link to={plan.to} className="mt-8">
                <Button
                  className={`w-full ${plan.highlighted ? "bg-white text-black hover:bg-neutral-200" : "border-white/10 text-foreground hover:bg-white/5"}`}
                  variant={plan.highlighted ? "default" : "outline"}
                  size="lg"
                >
                  {plan.cta}
                </Button>
              </Link>
            </div>
          ))}
        </div>
      </section>

      <PaymentModal
        open={qrPayment !== null}
        orderId={qrPayment?.orderId ?? ""}
        payUrl={qrPayment?.payUrl ?? ""}
        channel={qrPayment?.channel ?? "ALIPAY"}
        amountCents={qrPayment?.amountCents ?? 0}
        currency={qrPayment?.currency}
        onSuccess={() => {
          setQrPayment(null);
          window.location.href = "/payment/success";
        }}
        onClose={() => setQrPayment(null)}
      />
      <PaymentAgreementDialog
        open={agreementBundle !== null}
        loading={agreementBundle !== null && buyingBundleId === agreementBundle.id}
        onCancel={() => setAgreementBundle(null)}
        onConfirm={() => {
          const nextBundle = agreementBundle;
          if (!nextBundle) return;
          setAgreementBundle(null);
          void createBundleOrder(nextBundle);
        }}
      />

      {/* Model Pricing Table */}
      <section className="border-t border-white/[0.06] px-4 py-24">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-gradient text-center text-2xl font-bold md:text-3xl">
            模型定价明细
          </h2>
          <p className="mt-2 text-center text-sm text-muted-foreground">
            以下价格为每百万 Tokens 的费用（{modelPriceCurrency}）
          </p>
          <div className="mt-8 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-white/[0.06]">
                  <th className="pb-3 pr-4 font-medium text-muted-foreground">
                    模型
                  </th>
                  <th className="pb-3 pr-4 text-right font-medium text-muted-foreground">
                    Input / 1M tokens
                  </th>
                  <th className="pb-3 text-right font-medium text-muted-foreground">
                    Output / 1M tokens
                  </th>
                </tr>
              </thead>
              <tbody>
                {modelPricing.map((row) => (
                  <tr
                    key={row.model}
                    className="border-b border-white/[0.04] last:border-0"
                  >
                    <td className="py-3 pr-4 font-medium text-foreground">{row.model}</td>
                    <td className="py-3 pr-4 text-right text-muted-foreground">
                      {formatCurrencyDetail(row.input)}
                    </td>
                    <td className="py-3 text-right text-muted-foreground">
                      {formatCurrencyDetail(row.output)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="px-4 py-24">
        <div className="mx-auto max-w-2xl">
          <h2 className="text-gradient text-center text-2xl font-bold md:text-3xl">
            常见问题
          </h2>
          <div className="mt-10 divide-y divide-white/[0.06]">
            {faqs.map((faq, i) => (
              <div key={i}>
                <button
                  onClick={() => setOpenFaq(openFaq === i ? null : i)}
                  className="flex w-full items-center justify-between py-5 text-left text-sm font-medium text-foreground transition-colors hover:text-muted-foreground"
                >
                  {faq.q}
                  <ChevronDown
                    className={`ml-2 h-4 w-4 shrink-0 text-muted-foreground transition-transform ${
                      openFaq === i ? "rotate-180" : ""
                    }`}
                  />
                </button>
                {openFaq === i && (
                  <p className="pb-5 text-sm leading-relaxed text-muted-foreground">
                    {faq.a}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
