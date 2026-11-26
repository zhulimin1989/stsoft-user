import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowUpCircle,
  TrendingDown,
  Wallet,
} from "lucide-react";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { BillingAccountStatusNotice } from "@/features/billing/components/billing-account-status-notice";
import { useOptionalTenantContext } from "@/features/tenant/tenant-context";
import { api } from "@/lib/api-client";
import { handleRealnameRequired } from "@/lib/verification";
import { applyBrand, isDomesticDeployment } from "@/features/auth/auth-config";
import {
  getVisibleBalanceCents,
  hasEnterpriseCreditLimitUi,
} from "@/features/billing/enterprise-credit-ui";
import { withAppBasePath } from "@/lib/api-base";
import {
  currencySymbol,
  formatCurrencyBalance,
  formatCurrencyCents,
  getPlatformCurrency,
} from "@/lib/format";
import { resolveCurrentPaygProduct, type BillingProduct } from "@/lib/product-context";
import { RECHARGE_AGREEMENT_VERSION } from "@ruidong/shared";
import type {
  CreateOrderResponse,
  CreditsSummary,
} from "@ruidong/shared";

const RECHARGE_MIN_AMOUNT = 5;
const RECHARGE_MAX_AMOUNT = 25_000;
const RECHARGE_MAX_CENTS = RECHARGE_MAX_AMOUNT * 100;

type RechargeTierOption = {
  id: string;
  productId: string;
  amountCents: number;
  bonusType: "FIXED" | "PERCENT";
  bonusValue: number;
  bonusCents: number;
  badge: string | null;
  sortOrder: number;
};

export default function CreditsPage() {
  const [searchParams] = useSearchParams();
  const { t, i18n } = useTranslation();
  const tenantContext = useOptionalTenantContext();
  const currentTenant = tenantContext?.currentTenant ?? null;
  const tenantId = currentTenant?.id ?? null;
  const tenantReady = tenantContext?.loading === false && Boolean(tenantId);
  const canRecharge = tenantReady && currentTenant?.role === "owner";
  const [summary, setSummary] = useState<CreditsSummary | null>(null);
  const [paygProduct, setPaygProduct] = useState<BillingProduct | null>(null);
  const [rechargeTiers, setRechargeTiers] = useState<RechargeTierOption[]>([]);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [rechargeConfigLoading, setRechargeConfigLoading] = useState(true);
  const [rechargeConfigError, setRechargeConfigError] = useState<string | null>(null);

  const [rechargeAmount, setRechargeAmount] = useState(RECHARGE_MIN_AMOUNT);
  const [selectedTierId, setSelectedTierId] = useState<string | null>(null);
  const [customMode, setCustomMode] = useState(false);
  const [customAmount, setCustomAmount] = useState("");
  const [recharging, setRecharging] = useState(false);
  // 充值协议是国内独有；国内版（logto）必须勾选同意后才能充值，国际版（auth0）不展示。
  const isDomestic = isDomesticDeployment();
  const activeLanguage = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en" : "zh";

  function creditKey(key: string) {
    const domesticKey = `credits.domestic.${key}`;
    return isDomestic && i18n.getResource(activeLanguage, "translation", domesticKey) !== undefined
      ? domesticKey
      : `credits.${key}`;
  }

  function creditText(key: string, options?: Record<string, unknown>) {
    return t(creditKey(key), options);
  }
  const [agreementAccepted, setAgreementAccepted] = useState(false);
  const availableRechargeTiers = useMemo(
    () => rechargeTiers.filter((tier) => isRechargeTierCentsInRange(tier.amountCents, { hasMaximum: !isDomestic })),
    [isDomestic, rechargeTiers],
  );
  const displayCurrency = summary?.currency;

  useEffect(() => {
    const amount = Number(searchParams.get("amount"));
    if (!Number.isFinite(amount) || amount <= 0) {
      if (availableRechargeTiers.length > 0) {
        const first = availableRechargeTiers[0];
        setRechargeAmount(first.amountCents / 100);
        setSelectedTierId(first.id);
        setCustomMode(false);
      }
      return;
    }

    const matchedTier = availableRechargeTiers.find(
      (tier) => tier.amountCents === Math.round(amount * 100),
    );
    if (matchedTier) {
      setRechargeAmount(matchedTier.amountCents / 100);
      setSelectedTierId(matchedTier.id);
      setCustomMode(false);
      return;
    }

    setSelectedTierId(null);
    setCustomMode(true);
    setCustomAmount(Number.isInteger(amount) ? String(amount) : "");
  }, [searchParams, availableRechargeTiers]);

  useEffect(() => {
    let cancelled = false;
    setSummary(null);
    setSummaryLoading(true);
    if (!tenantReady || !tenantId) {
      setSummaryLoading(tenantContext?.loading === true);
      return;
    }
    const requestedTenantId = tenantId;
    const requestedAccountType = currentTenant?.type === "enterprise" ? "enterprise" : "personal";

    async function loadSummary() {
      try {
        const summaryData = await api.get<CreditsSummary>("/billing/credits-summary", {
          tenantId: requestedTenantId,
        });
        if (!isMatchingBillingSubject(summaryData, requestedTenantId, requestedAccountType)) {
          throw new Error(creditText("errors.subjectUnavailable"));
        }
        if (!cancelled) setSummary(summaryData);
      } catch {
        if (!cancelled) setSummary(null);
      } finally {
        if (!cancelled) setSummaryLoading(false);
      }
    }

    void loadSummary();
    return () => {
      cancelled = true;
    };
  }, [currentTenant?.type, tenantContext?.loading, tenantId, tenantReady]);

  useEffect(() => {
    let cancelled = false;
    setRechargeTiers([]);
    setRechargeConfigError(null);
    setAgreementAccepted(false);
    if (!canRecharge || !tenantId) {
      setRechargeConfigLoading(false);
      return;
    }

    async function loadRechargeConfig() {
      setRechargeConfigLoading(true);
      setRechargeConfigError(null);
      try {
        const product = paygProduct ?? (await resolveCurrentPaygProduct());
        if (cancelled) return;
        if (!paygProduct && product) setPaygProduct(product);
        if (!product) {
          setRechargeTiers([]);
          setRechargeConfigError(creditText("errors.missingProduct"));
          return;
        }

        const tierResult = await api.get<{ items: RechargeTierOption[] }>(
          `/billing/recharge-tiers?productId=${encodeURIComponent(product.id)}`,
          { skipAuthRedirect: true, skipTenantHeader: true },
        );
        if (cancelled) return;

        const items = Array.isArray(tierResult.items) ? tierResult.items : [];
        setRechargeTiers(items);
        setRechargeConfigError(items.length > 0 ? null : creditText("errors.tiersUnavailable"));
      } catch {
        if (!cancelled) {
          setRechargeTiers([]);
          setRechargeConfigError(creditText("errors.tiersUnavailable"));
        }
      } finally {
        if (!cancelled) {
          setRechargeConfigLoading(false);
        }
      }
    }

    void loadRechargeConfig();
    return () => {
      cancelled = true;
    };
  }, [canRecharge, tenantId]);

  function selectedAmount() {
    if (!customMode) return selectedTierId ? rechargeAmount : null;
    return parseCustomRechargeAmount(customAmount);
  }

  async function handleRecharge() {
    if (!canRecharge || !currentTenant) {
      alert(creditText("readOnly.message"));
      return;
    }
    const expectedAccountType = currentTenant.type === "enterprise" ? "enterprise" : "personal";
    if (!isConfirmedBillingSubject(summary, currentTenant.id, expectedAccountType)) {
      alert(creditText("errors.subjectUnavailable"));
      return;
    }
    const amount = selectedAmount();
    if (!amount) {
      alert(creditText("errors.invalidAmount"));
      return;
    }
    if (!isDomestic && customMode && amount < RECHARGE_MIN_AMOUNT) {
      alert(t("credits.errors.amountRange", {
        min: formatCurrencyBalance(RECHARGE_MIN_AMOUNT, displayCurrency),
        max: formatCurrencyBalance(RECHARGE_MAX_AMOUNT, displayCurrency),
      }));
      return;
    }
    if (!isDomestic && amount > RECHARGE_MAX_AMOUNT) {
      alert(t("credits.errors.amountRange", {
        min: formatCurrencyBalance(RECHARGE_MIN_AMOUNT, displayCurrency),
        max: formatCurrencyBalance(RECHARGE_MAX_AMOUNT, displayCurrency),
      }));
      return;
    }
    if (recharging) return;
    if (isDomestic && !agreementAccepted) {
      alert(creditText("agreement.required"));
      return;
    }

    setRecharging(true);
    try {
      const product = paygProduct ?? (await resolveCurrentPaygProduct());
      if (!product) {
        throw new Error(creditText("errors.missingProduct"));
      }
      if (!paygProduct) setPaygProduct(product);

      const result = await api.post<CreateOrderResponse>(
        "/payment/create",
        {
          orderType: "RECHARGE",
          productId: product.id,
          ...(!customMode && selectedTierId ? { tierId: selectedTierId } : {}),
          // 国内版充值需带当前充值协议版本，后端据此强制校验并留痕
          ...(isDomestic ? { rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION } : {}),
          channel: resolveRechargeChannel(isDomestic),
          currency: displayCurrency ?? getPlatformCurrency(),
          amountCents: Math.round(amount * 100),
          successUrl: `${window.location.origin}/payment/success`,
          cancelUrl: `${window.location.origin}/payment/cancel`,
        },
        { tenantId: currentTenant.id },
      );

      if (!result.payUrl) {
        alert(t("credits.errors.paymentNotConfigured"));
        return;
      }

      window.location.href = result.payUrl;
    } catch (err) {
      if (handleRealnameRequired(err, window.location.pathname)) return;
      alert(err instanceof Error ? err.message : creditText("errors.createFailed"));
    } finally {
      setRecharging(false);
    }
  }

  const amount = selectedAmount();
  const selectedTier =
    !customMode && selectedTierId
      ? availableRechargeTiers.find((tier) => tier.id === selectedTierId) ?? null
      : null;
  const amountOptions =
    availableRechargeTiers.length > 0
      ? availableRechargeTiers.map((tier) => ({
          key: tier.id,
          amount: tier.amountCents / 100,
          tier,
        }))
      : [];
  const expectedAccountType = currentTenant?.type === "enterprise" ? "enterprise" : "personal";
  const billingSubjectMatches = isMatchingBillingSubject(summary, tenantId, expectedAccountType);
  const billingSubjectConfirmed = isConfirmedBillingSubject(summary, tenantId, expectedAccountType);
  const accountName = billingSubjectMatches
    ? summary.subject.accountName.trim()
    : creditText("accountUnavailable");
  const enterpriseCredit = hasEnterpriseCreditLimitUi(summary, currentTenant);
  const visibleBalanceCents = getVisibleBalanceCents(summary, currentTenant);

  if (tenantContext?.loading === false && !tenantId) {
    return (
      <ConsolePage title={creditText("title")} description={creditText("loadingDescription")}>
        <SectionPanel>
          <p className="py-10 text-center text-sm text-destructive">
            {tenantContext.error || creditText("errors.tenantUnavailable")}
          </p>
        </SectionPanel>
      </ConsolePage>
    );
  }

  if (summaryLoading || (canRecharge && rechargeConfigLoading)) {
    return (
      <ConsolePage title={creditText("title")} description={creditText("loadingDescription")}>
        <SectionPanel>
          <p className="py-10 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
        </SectionPanel>
      </ConsolePage>
    );
  }

  if (!canRecharge) {
    return (
      <ConsolePage title={creditText("title")} description={creditText("readOnly.description")}>
        <BillingAccountStatusNotice summary={summary} className="mb-5" />
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
          <SectionPanel title={creditText("readOnly.title")} className="p-5 sm:p-6">
            <p className="max-w-2xl text-sm leading-6 text-[#4B5563]">
              {creditText("readOnly.message")}
            </p>
          </SectionPanel>
          <SectionPanel title={creditText("balance.title")}>
            <div className="space-y-4">
              <BalanceLine
                icon={Wallet}
                label={creditText("balance.current")}
                value={formatCurrencyCents(visibleBalanceCents, summary?.currency)}
              />
              {enterpriseCredit ? (
                <>
                  <BalanceLine
                    icon={Wallet}
                    label="账户钱包"
                    value={formatCurrencyCents(summary?.accountBalanceCents ?? 0, summary?.currency)}
                  />
                  <BalanceLine
                    icon={ArrowUpCircle}
                    label="企业信用额度"
                    value={formatCurrencyCents(summary?.creditLimitCents ?? 0, summary?.currency)}
                  />
                  <BalanceLine
                    icon={ArrowUpCircle}
                    label="剩余信用"
                    value={formatCurrencyCents(summary?.creditRemainingCents ?? 0, summary?.currency)}
                  />
                </>
              ) : null}
              <BalanceLine
                icon={TrendingDown}
                label={creditText("balance.monthlySpend")}
                value={formatCurrencyCents(summary?.usedThisMonthCents ?? 0, summary?.currency)}
              />
              <BalanceLine
                icon={ArrowUpCircle}
                label={creditText("balance.totalGranted")}
                value={formatCurrencyCents(summary?.totalGrantedCents ?? 0, summary?.currency)}
              />
            </div>
          </SectionPanel>
        </div>
      </ConsolePage>
    );
  }

  return (
    <ConsolePage title={creditText("title")} description={creditText("description")}>
      <BillingAccountStatusNotice summary={summary} className="mb-5" />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <SectionPanel className="p-5 sm:p-6">
          <div>
            <div className="mb-3 text-sm font-semibold text-[#8B94A3]">{creditText("amount")}</div>
            <div className="flex flex-wrap items-center gap-3">
              {rechargeConfigLoading ? (
                <span className="inline-flex min-h-14 items-center rounded-lg bg-[#F2F3F5] px-5 text-sm font-semibold text-[#6B7280]">
                  {t("common.loading")}
                </span>
              ) : null}
              {!rechargeConfigLoading && rechargeConfigError ? (
                <span className="inline-flex min-h-14 items-center rounded-lg border border-[#E5D2A8] bg-[#FFF8EA] px-5 text-sm font-semibold text-[#8A5A00]">
                  {rechargeConfigError}
                </span>
              ) : null}
              {amountOptions.map((option) => {
                const selected = !customMode && (
                  option.tier
                    ? selectedTierId === option.tier.id
                    : rechargeAmount === option.amount
                );
                const bonusLabel = option.tier ? formatTierBonus(option.tier, creditText, displayCurrency) : null;
                return (
                  <button
                    key={option.key}
                    type="button"
                    onClick={() => {
                      setRechargeAmount(option.amount);
                      setSelectedTierId(option.tier?.id ?? null);
                      setCustomMode(false);
                    }}
                    className={`min-h-14 rounded-lg px-5 py-2 text-left transition ${
                      selected
                        ? "bg-[#0A0F1A] text-white"
                        : "bg-[#F2F3F5] text-[#0A0F1A] hover:bg-[#E8EAEE]"
                    }`}
                  >
                    <span className="block text-base font-semibold">
                      {formatCurrencyBalance(option.amount, displayCurrency)}
                    </span>
                    {bonusLabel ? (
                      <span className={`mt-0.5 block text-xs font-medium ${selected ? "text-white/75" : "text-[#6B7280]"}`}>
                        {bonusLabel}
                      </span>
                    ) : null}
                    {option.tier?.badge ? (
                      <span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${selected ? "bg-white/15 text-white" : "bg-white text-[#0E2A47]"}`}>
                        {option.tier.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  setSelectedTierId(null);
                  setCustomMode(true);
                }}
                className={`inline-flex min-h-[58px] items-center rounded-lg px-5 text-base font-semibold transition ${
                  customMode
                    ? "bg-[#0A0F1A] text-white"
                    : "bg-[#F2F3F5] text-[#0A0F1A] hover:bg-[#E8EAEE]"
                }`}
              >
                {creditText("custom")}
              </button>
              <Link to="/models" className="px-2 text-sm font-semibold text-[#0E2A47] hover:underline">
                {creditText("viewPricing")}
              </Link>
            </div>

            {customMode ? (
              <label className="mt-4 block max-w-xs">
                <span className="mb-2 block text-xs font-semibold text-[#6B7280]">{creditText("customAmount")}</span>
                <span className="flex h-11 items-center rounded-lg border border-[#D6CBB9] bg-white px-3 focus-within:border-[#0E2A47] focus-within:ring-2 focus-within:ring-[#0E2A47]/10">
                  <span className="mr-2 text-sm font-semibold text-[#8B94A3]">{currencySymbol(displayCurrency)}</span>
                  <input
                    value={customAmount}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      setCustomAmount((currentValue) => normalizeCustomRechargeAmountInput(nextValue, currentValue));
                    }}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    placeholder={creditText("customAmountPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                  />
                </span>
                <span className="mt-1 block text-xs text-[#8B94A3]">
                  {creditText("customAmountRange", {
                    min: formatCurrencyBalance(RECHARGE_MIN_AMOUNT, displayCurrency),
                    max: formatCurrencyBalance(RECHARGE_MAX_AMOUNT, displayCurrency),
                  })}
                </span>
              </label>
            ) : null}
          </div>

          <div className="mt-8">
            <div className="text-sm font-semibold text-[#8B94A3]">{creditText("total")}</div>
            <div className="mt-1 text-4xl font-semibold tracking-normal text-[#0A0F1A]">
              {amount ? formatCurrencyBalance(amount, displayCurrency) : "--"}
            </div>
            <p className="mt-2 text-sm text-[#8B94A3]">{creditText("paymentNote")}</p>
            {selectedTier && selectedTier.bonusCents > 0 ? (
              <p className="mt-1 text-sm font-medium text-[#0E2A47]">
                {creditText("bonusIncluded", {
                  amount: formatCurrencyCents(selectedTier.bonusCents, displayCurrency),
                })}
              </p>
            ) : null}
          </div>

          {isDomestic ? (
            <label className="mt-6 flex items-start gap-2.5 text-sm leading-5 text-[#4B5563]">
              <input
                type="checkbox"
                checked={agreementAccepted}
                onChange={(event) => setAgreementAccepted(event.target.checked)}
                className="mt-[3px] h-4 w-4 shrink-0 rounded border-[#C9CDD3] text-[#0A0F1A] accent-[#0A0F1A]"
              />
              <span>
                {creditText("agreement.prefix")}
                <a
                  href={withAppBasePath("/docs/recharge-agreement")}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-[#0E2A47] underline underline-offset-2 hover:text-[#19295B]"
                >
                  {creditText("agreement.linkText")}
                </a>
              </span>
            </label>
          ) : null}

          <button
            type="button"
            onClick={handleRecharge}
            disabled={
              recharging ||
              !amount ||
              !billingSubjectConfirmed ||
              rechargeConfigLoading ||
              (isDomestic && !agreementAccepted)
            }
            className="mt-8 flex h-12 w-full items-center justify-center rounded-lg bg-[#0A0F1A] text-sm font-semibold text-white transition hover:bg-[#162033] disabled:cursor-not-allowed disabled:bg-[#B6BEC8]"
          >
            {recharging ? creditText("ordering") : creditText("next")}
          </button>

          <p className="mt-6 text-center text-sm text-[#4B5563]">
            {creditText("creditToAccount", { account: accountName })}
          </p>
        </SectionPanel>

        <aside className="space-y-4">
          <SectionPanel title={creditText("balance.title")}>
            <div className="space-y-4">
              <BalanceLine
                icon={Wallet}
                label={creditText("balance.current")}
                value={summaryLoading && !summary ? t("common.loading") : formatCurrencyCents(visibleBalanceCents, summary?.currency)}
              />
              {enterpriseCredit ? (
                <>
                  <BalanceLine
                    icon={Wallet}
                    label="账户钱包"
                    value={summaryLoading && !summary ? t("common.loading") : formatCurrencyCents(summary?.accountBalanceCents ?? 0, summary?.currency)}
                  />
                  <BalanceLine
                    icon={ArrowUpCircle}
                    label="企业信用额度"
                    value={summaryLoading && !summary ? t("common.loading") : formatCurrencyCents(summary?.creditLimitCents ?? 0, summary?.currency)}
                  />
                  <BalanceLine
                    icon={ArrowUpCircle}
                    label="剩余信用"
                    value={summaryLoading && !summary ? t("common.loading") : formatCurrencyCents(summary?.creditRemainingCents ?? 0, summary?.currency)}
                  />
                </>
              ) : null}
              <BalanceLine
                icon={TrendingDown}
                label={creditText("balance.monthlySpend")}
                value={summaryLoading && !summary ? t("common.loading") : formatCurrencyCents(summary?.usedThisMonthCents ?? 0, summary?.currency)}
              />
              <BalanceLine
                icon={ArrowUpCircle}
                label={creditText("balance.totalGranted")}
                value={summaryLoading && !summary ? t("common.loading") : formatCurrencyCents(summary?.totalGrantedCents ?? 0, summary?.currency)}
              />
            </div>
          </SectionPanel>

          <SectionPanel title={creditText("tips.title")}>
            <ol className="space-y-2 pl-5 text-sm leading-6 text-[#4B5563] [list-style:decimal]">
              {(t(creditKey("tips.items"), { returnObjects: true }) as string[]).map((item) => (
                <li key={item}>{applyBrand(item)}</li>
              ))}
            </ol>
          </SectionPanel>
        </aside>
      </div>
    </ConsolePage>
  );
}

function BalanceLine({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Wallet;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="flex min-w-0 items-center gap-2 text-sm text-[#6B7280]">
        <Icon className="h-4 w-4 shrink-0 text-[#0E2A47]" />
        <span className="truncate">{label}</span>
      </span>
      <span className="shrink-0 text-sm font-semibold text-[#0A0F1A]">{value}</span>
    </div>
  );
}

export function isRechargeTierCentsInRange(
  amountCents: number,
  options: { hasMaximum?: boolean } = {},
) {
  const hasMaximum = options.hasMaximum ?? true;
  return amountCents > 0 && (!hasMaximum || amountCents <= RECHARGE_MAX_CENTS);
}

export function normalizeCustomRechargeAmountInput(value: string, previousValue = "") {
  const trimmed = value.trim();
  return /^\d*$/.test(trimmed) ? trimmed : previousValue;
}

export function parseCustomRechargeAmount(value: string) {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const amount = Number(trimmed);
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  return amount;
}

export function resolveRechargeChannel(isDomestic: boolean) {
  return isDomestic ? "ALIPAY" : "STRIPE";
}

function isConfirmedBillingSubject(
  summary: CreditsSummary | null,
  tenantId: string | null,
  expectedAccountType: "personal" | "enterprise",
): summary is CreditsSummary & { subject: NonNullable<CreditsSummary["subject"]> } {
  return (
    isMatchingBillingSubject(summary, tenantId, expectedAccountType) &&
    summary.subject.canRecharge === true
  );
}

function isMatchingBillingSubject(
  summary: CreditsSummary | null,
  tenantId: string | null,
  expectedAccountType: "personal" | "enterprise",
): summary is CreditsSummary & { subject: NonNullable<CreditsSummary["subject"]> } {
  if (!summary?.subject || !tenantId) return false;
  return (
    summary.subject.tenantId === tenantId &&
    summary.subject.accountType === expectedAccountType &&
    Boolean(summary.subject.billingAccountId.trim()) &&
    Boolean(summary.subject.accountName.trim())
  );
}

function formatTierBonus(
  tier: RechargeTierOption,
  text: (key: string, options?: Record<string, unknown>) => string,
  currency?: string,
) {
  if (tier.bonusCents <= 0) return null;
  if (tier.bonusType === "FIXED") {
    return text("bonusFixed", {
      amount: formatCurrencyCents(tier.bonusCents, currency),
    });
  }
  return text("bonusPercent", {
    percent: tier.bonusValue,
    amount: formatCurrencyCents(tier.bonusCents, currency),
  });
}
