import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { BadgeCheck, RefreshCw, WalletCards } from "lucide-react";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { CodingPlanKeySection } from "@/features/subscription/components/coding-plan-key-section";
import { useTokenPlanApi } from "@/features/subscription/token-plan-api";
import { useTokenPlanContext } from "@/features/subscription/token-plan-context";
import {
  resolveCurrentTokenPlanResaleProduct,
  resolveCurrentTokenPlanProduct,
  type BillingProduct,
} from "@/lib/product-context";
import {
  EMPTY_SUBSCRIPTION,
  formatCompactNumber,
  formatDate,
  formatResetCountdown,
  isRollingWindowExhausted,
  quotaWindowState,
  type CurrentSubscription,
  type QuotaWindowState,
} from "@/features/subscription/subscription-utils";
import type { CreditsSummaryV2 } from "@ruidong/shared";

type TokenPlanModule = "selfOperated" | "resale";

const BENEFITS_PATH = "/subscription/raytone/benefits";

type UsageWindow = { usedCredits: number; budgetCredits: number; resetInSec: number | null };

interface PageData {
  product: BillingProduct | null;
  subscription: CurrentSubscription | null;
  credits: CreditsSummaryV2 | null;
}

function clampPercent(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(100, Math.round(value));
}

interface TokenPlanSubscriptionPageProps {
  module?: TokenPlanModule;
}

/**
 * Plan quota — focuses on the CURRENT self-operated subscription and how much
 * of its rolling-window quota has been used. Purchasing / upgrading lives on the
 * Plan benefits page. A workspace holds at most one active subscription per
 * self-operated product, so this page always renders a single subscription.
 *
 * Layout (fix3 §1): an at-a-glance row of cards — 本周用量 / 频限明细 (rolling
 * windows, three-state) + 当前权益 + 升级套餐 — followed by the 专属 API Key block.
 */
export function TokenPlanSubscriptionPage({ module = "selfOperated" }: TokenPlanSubscriptionPageProps) {
  const { t, i18n } = useTranslation();
  const { loading: contextLoading, error: contextError } = useTokenPlanContext();
  const tokenPlanApi = useTokenPlanApi();
  const [data, setData] = useState<PageData>({ product: null, subscription: null, credits: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";
  const modulePrefix = module === "resale" ? "subscription.resale" : "subscription.selfOperated";
  const subscription = data.subscription ?? EMPTY_SUBSCRIPTION;
  const isActive = subscription.status === "active";
  const isExpired = subscription.status === "expired";
  const hasSubscription = isActive || isExpired;

  // 三态由总池余额决定（月度 quota 耗尽 ≠ 不可用，仍有 bonus/grant 时滚动 gate 继续生效）。
  const winState = quotaWindowState(data.credits?.quotaCredits, data.credits?.totalCredits);
  const month = subscription.usageWindows?.month;
  const week = subscription.usageWindows?.week;
  const fiveHour = subscription.usageWindows?.fiveHour;
  // 窗口级联：5h 受 7d 封顶——7d 耗尽时 5h 即便自身有余量也不可用，避免「7d 满 / 5h 充足」自相矛盾。
  // （月度约束由上面的 winState depleted/sustaining 统一处理；7d 受月度限制亦经 winState 体现。）
  const weekExhausted = isRollingWindowExhausted(week);

  async function loadData() {
    if (!tokenPlanApi) {
      setLoading(false);
      setData({ product: null, subscription: EMPTY_SUBSCRIPTION, credits: null });
      setError(contextError || t("tokenPlan.invoicesPage.tokenPlanAccountMissing"));
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const product =
        module === "resale"
          ? await resolveCurrentTokenPlanResaleProduct()
          : await resolveCurrentTokenPlanProduct();
      if (!product) {
        setData({ product: null, subscription: EMPTY_SUBSCRIPTION, credits: null });
        setError(t(`${modulePrefix}.productMissing`));
        return;
      }

      const [subscriptionResult, creditsResult] = await Promise.allSettled([
        tokenPlanApi.billing.getCurrentSubscription<CurrentSubscription>(product.id),
        tokenPlanApi.billing.getCredits<CreditsSummaryV2>(product.id),
      ]);
      const currentSubscription =
        subscriptionResult.status === "fulfilled" ? subscriptionResult.value ?? EMPTY_SUBSCRIPTION : EMPTY_SUBSCRIPTION;

      setData({
        product,
        subscription: currentSubscription,
        credits: creditsResult.status === "fulfilled" ? creditsResult.value : null,
      });
      if (subscriptionResult.status === "rejected") {
        setError(
          subscriptionResult.reason instanceof Error
            ? subscriptionResult.reason.message
            : t("subscription.errors.loadFailed"),
        );
      }
    } catch (err) {
      setData({ product: null, subscription: EMPTY_SUBSCRIPTION, credits: null });
      setError(err instanceof Error ? err.message : t("subscription.errors.loadFailed"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (contextLoading) return;
    void loadData();
  }, [contextLoading, tokenPlanApi]);

  if (contextLoading || loading) {
    return (
      <ConsolePage title={t(`${modulePrefix}.title`)} description={t(`${modulePrefix}.loadingDescription`)}>
        <SectionPanel>
          <p className="py-10 text-center text-sm text-[#6B7280]">{t("common.loading")}</p>
        </SectionPanel>
      </ConsolePage>
    );
  }

  return (
    <ConsolePage
      title={t(`${modulePrefix}.title`)}
      description={t("subscription.quota.pageDescription")}
      actions={
        <button type="button" className="api-btn" onClick={loadData}>
          <RefreshCw className="h-3.5 w-3.5" />
          {t("common.refresh")}
        </button>
      }
    >
      {error ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {error}
        </div>
      ) : null}

      {!hasSubscription ? (
        // 未订阅态：仅空态 CTA（免费体验积分入口按需求下线）。
        <SectionPanel>
          <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#EEF0F3] text-[#0E2A47]">
              <WalletCards className="h-5 w-5" />
            </span>
            <h3 className="text-sm font-semibold text-[#2A2F3A]">
              {t("subscription.quota.notSubscribedTitle")}
            </h3>
            <p className="max-w-md text-xs leading-5 text-[#6B7280]">
              {t("subscription.quota.notSubscribedDesc")}
            </p>
            <Link to={BENEFITS_PATH} className="api-btn is-on mt-1 justify-center">
              {t("subscription.quota.browsePlans")}
            </Link>
          </div>
        </SectionPanel>
      ) : (
        <div className="space-y-4">
          {/* 上区块：用量概览卡片（fix3：按窗口从小到大 5 小时 / 本周(7d) / 月度 三张统一用量卡 + 第 4 张「当前套餐」身份+升级）。 */}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {fiveHour && fiveHour.budgetCredits > 0 ? (
              <UsageCard
                title={t("subscription.quota.cards.fiveHourTitle")}
                window={fiveHour}
                state={winState}
                countdownUnit="minutes"
                // 月度池未空(非 depleted)但 7d 已耗尽 → 5h 受 7d 限制：置灰 + 「等待周额度重置」（保留自身%）。
                // depleted（月满）时 constraintLabel=undefined，落入 depleted 分支显「等待月额度重置」，月度优先。
                constraintLabel={
                  winState !== "depleted" && weekExhausted
                    ? t("subscription.quota.cards.window.waitingWeeklyReset")
                    : undefined
                }
              />
            ) : null}
            {week && week.budgetCredits > 0 ? (
              <UsageCard
                title={t("subscription.quota.cards.weekTitle")}
                window={week}
                state={winState}
              />
            ) : null}
            {/* 月度用量（累计池）：与 5h/7d 同结构；重置位显「到期日 <locale 完整日期>」而非倒计时（月度池随套餐周期重置）。
                depleted 态同样显示真实到期日（0801 需求：替代「等待月额度重置」纯文案），底注保留已用/预算。 */}
            {month && month.budgetCredits > 0 ? (
              <UsageCard
                title={t("subscription.quota.cards.monthTitle")}
                window={month}
                state={winState}
                keepUsageNoteWhenDepleted
                // 有到期日才在重置位显「到期日 日期」；无到期(expiresAt=null)留空(走默认——normal 不显倒计时、depleted 回落「等待月额度重置」)。
                resetLabel={
                  subscription.expiresAt
                    ? t("subscription.quota.cards.expiresShort", {
                        date: formatDate(subscription.expiresAt, locale, t("subscription.status.noExpiry")),
                      })
                    : ""
                }
              />
            ) : null}

            {/* 第 4 张「当前套餐」：套餐名 + 会员/到期标记 + 升级入口。到期日与月度额度已在「月度用量」卡，不重复。 */}
            <div className="flex min-h-[136px] flex-col justify-between rounded-lg border border-[#E7E1D7] bg-[linear-gradient(180deg,rgba(255,255,255,0.86),rgba(255,255,255,0.56))] p-3.5 shadow-[0_8px_18px_rgba(14,42,71,0.04)]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#6B7280]">
                  {t("subscription.quota.cards.currentPlanTitle")}
                </span>
                <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#EEF0F3] text-[#0E2A47]">
                  <BadgeCheck className="h-4 w-4" />
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-lg font-bold leading-6 text-[#0E2A47]">{subscription.planName}</p>
                <span
                  className={`inline-block whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                    isActive
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-amber-200 bg-amber-50 text-amber-700"
                  }`}
                >
                  {isActive ? t("subscription.quota.cards.memberTag") : t("subscription.status.expired")}
                </span>
              </div>
              {/* 耗尽态升级引导（fix3 ①b）：额度不够？升级解锁更高每月/每周/5h 积分。 */}
              {winState === "depleted" ? (
                <div className="text-xs leading-4">
                  <span className="font-semibold text-[#0E2A47]">
                    {t("subscription.quota.cards.upsellDepletedTitle")}
                  </span>
                  <span className="ml-1 text-[#8B94A3]">
                    {t("subscription.quota.cards.upsellDepletedDesc")}
                  </span>
                </div>
              ) : null}
              <Link to={BENEFITS_PATH} className="api-btn is-on w-full justify-center">
                {t("subscription.quota.cards.viewPlans")}
              </Link>
            </div>
          </div>

          {/* 下区块：专属 API Key（绑定 entitlement，配额按套餐共享池计数） */}
          {module === "selfOperated" && isActive && data.product?.id && subscription.codingPlanEntitlementId ? (
            <CodingPlanKeySection
              productId={data.product.id}
              entitlementId={subscription.codingPlanEntitlementId}
              planName={subscription.planName}
            />
          ) : null}
        </div>
      )}
    </ConsolePage>
  );
}

export default function SubscriptionPage() {
  return <TokenPlanSubscriptionPage module="selfOperated" />;
}

/**
 * 本周用量 / 频限明细卡片（三态，fix3 §1，耗尽态按 0801 需求对齐 fix3 ①b 原型）：
 * - normal：金色进度条 + 重置倒计时。
 * - sustaining：同上，附小字「月度套餐额度已用尽，正消耗加油包/赠送」。
 * - depleted：置灰、100% 大字 + 满灰条；副文案 5h/周=「等待月额度重置」、
 *   月度卡=真实「到期日 MM/DD」（resetLabel 透传）；底注 5h/周=「额度已用尽」、
 *   月度卡=「已用 X / 预算 Y」真实数字（keepUsageNoteWhenDepleted）。
 */
function UsageCard({
  title,
  window: win,
  state,
  constraintLabel,
  countdownUnit = "hours",
  resetLabel,
  keepUsageNoteWhenDepleted = false,
}: {
  title: string;
  window: UsageWindow;
  state: QuotaWindowState;
  /** 被更宽窗口（7d/月）封顶时的受限文案（如「等待周额度重置」）；置灰、保留自身%、替换倒计时。 */
  constraintLabel?: string;
  /** 倒计时粒度：5h 窗口用 minutes（分钟级），7d 窗口用 hours（默认）。 */
  countdownUnit?: "hours" | "minutes";
  /** 重置位的固定文案覆盖（月度累计池用「到期日 MM/DD」而非倒计时）；depleted 态同样沿用（真实到期日）。 */
  resetLabel?: string;
  /** depleted 态底注保留「已用/预算」真实数字（月度卡用）；默认显示「额度已用尽」。 */
  keepUsageNoteWhenDepleted?: boolean;
}) {
  const { t } = useTranslation();
  // 调用方已保证 budgetCredits > 0（预算非法的窗口不渲染该卡），此处仍做下界保护。
  const percent = clampPercent((win.usedCredits / win.budgetCredits) * 100);
  const depleted = state === "depleted";
  // 受限（被更宽窗口封顶）：仅在非 depleted 时生效；置灰但保留自身%，倒计时位替换为受限文案（不重复显示，宽窗口卡里已有）。
  const constrained = !depleted && !!constraintLabel;
  // 窗口自身用尽（%≥100 但非 depleted/受限）：视觉置灰，文字不变（保留 %/倒计时/已用预算）。
  const selfExhausted = !depleted && !constrained && percent >= 100;
  const grayed = depleted || constrained || selfExhausted;

  return (
    <div
      className={`flex min-h-[136px] flex-col justify-between rounded-lg border p-3.5 shadow-[0_8px_18px_rgba(14,42,71,0.04)] ${
        grayed
          ? "border-[#E7E1D7] bg-[#F4F2EE]"
          : "border-[#E7E1D7] bg-[linear-gradient(180deg,rgba(255,255,255,0.86),rgba(255,255,255,0.56))]"
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-[#6B7280]">{title}</span>
      </div>
      {/* depleted（fix3 ①b 原型）：100% 大字置灰 + 副文案——月度卡显真实「到期日 MM/DD」，5h/周显「等待月额度重置」。 */}
      {depleted ? (
        <div className="flex items-baseline gap-1.5">
          <span className="text-[26px] font-semibold leading-none text-[#9AA3AF]">100%</span>
          <span className="text-[11px] text-[#8B94A3]">
            {resetLabel || t("subscription.quota.cards.window.waitingMonthlyReset")}
          </span>
        </div>
      ) : (
        <div className="flex items-baseline gap-1.5">
          <span className={`text-[26px] font-semibold leading-none ${(constrained || selfExhausted) ? "text-[#9AA3AF]" : "text-[#0A0F1A]"}`}>
            {percent}%
          </span>
          {/* 受限：倒计时位显「等待周额度重置」（不重复显示倒计时，7d 卡里已有）。否则按 countdownUnit 粒度显倒计时。 */}
          <span className="text-[11px] text-[#8B94A3]">
            {constrained
              ? constraintLabel
              : resetLabel ?? formatResetCountdown(win.resetInSec, t, undefined, countdownUnit)}
          </span>
        </div>
      )}
      <div className="h-2.5 overflow-hidden rounded-full bg-[#ECEAE4]">
        <div
          className={`h-full rounded-full ${
            grayed ? "bg-[#CFC9BE]" : "bg-[linear-gradient(90deg,#E8B464,#C9943C)]"
          }`}
          style={{ width: depleted ? "100%" : `${percent}%` }}
        />
      </div>
      {/* depleted 底注（fix3 ①b）：月度卡保留真实「已用/预算」，5h/周显「额度已用尽」。 */}
      {depleted ? (
        <p className="text-[11px] leading-4 text-[#9AA3AF]">
          {keepUsageNoteWhenDepleted
            ? t("subscription.quota.cards.usedOfBudget", {
                used: formatCompactNumber(win.usedCredits),
                budget: formatCompactNumber(win.budgetCredits),
              })
            : t("subscription.quota.cards.window.quotaExhausted")}
        </p>
      ) : state === "sustaining" ? (
        <p className="text-[11px] leading-4 text-amber-700">{t("subscription.quota.cards.sustainingNote")}</p>
      ) : (
        <p className="text-[11px] leading-4 text-[#8B94A3]">
          {t("subscription.quota.cards.usedOfBudget", {
            used: formatCompactNumber(win.usedCredits),
            budget: formatCompactNumber(win.budgetCredits),
          })}
        </p>
      )}
    </div>
  );
}
