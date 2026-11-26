import { type FormEvent, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  BadgeCheck,
  CalendarDays,
  Copy,
  CopyCheck,
  Gauge,
  Info,
  KeyRound,
  Loader2,
  PackageCheck,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  TerminalSquare,
  Trash2,
  WalletCards,
  X,
} from "lucide-react";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { getPublicApiBaseUrl, getPublicGatewayBaseUrl, isDomesticDeployment } from "@/features/auth/auth-config";
import { resolveCurrentTokenPlanResaleProduct, type BillingProduct } from "@/lib/product-context";
import { useTokenPlanApi } from "@/features/subscription/token-plan-api";
import { useTokenPlanContext } from "@/features/subscription/token-plan-context";
import {
  buildApiKeyUsageGuideSample,
  type ApiKeyUsageProtocol,
  type ApiKeyUsageShell,
} from "@/features/subscription/api-key-usage-guide";
import {
  formatCompactNumber,
  formatDate,
  formatDateTime,
  positiveOrNull,
} from "@/features/subscription/subscription-utils";
import { productDisplayName, providerDisplayName } from "@/features/subscription/provider-display";
import type { ApiKey, CreditsSummaryV2 } from "@ruidong/shared";

interface PageData {
  product: BillingProduct | null;
  entitlements: CodingPlanEntitlement[];
  keys: ApiKey[];
}

interface CodingPlanProviderKeyReveal {
  providerEntitlementId: string;
  provider: string;
  upstreamProductId: string;
  credentialFormat: string;
  apiKey: string;
  secretKey: string;
  combinedKey: string;
  upstreamApiKeyPrefix: string | null;
  upstreamSecretKeyPrefix: string | null;
  expiresAt: string | null;
}

interface CodingPlanEntitlement {
  id: string;
  orderId: string;
  productId: string;
  planId: string;
  providerEntitlementId: string | null;
  providerLineId: string | null;
  providerLineCode: string | null;
  providerCode: string | null;
  adapterType: string | null;
  upstreamProductId: string | null;
  fulfillmentMode: string;
  billingPeriod: string;
  status: string;
  startedAt: string;
  expiresAt: string | null;
  lastError: string | null;
  credits?: CreditsSummaryV2 | null;
  providerUsage?: CodingPlanProviderUsage | null;
  product: {
    id: string;
    name: string;
    slug: string;
    billingMode: string;
  } | null;
  plan: {
    id: string;
    name: string;
    description: string;
    monthlyCredits: number;
    rateLimitRpm: number;
    rateLimitTpm: number;
    maxContextWindow: number;
    features: string[];
  } | null;
  providerEntitlement: {
    id: string;
    provider: string;
    providerLineId: string;
    providerLineCode: string | null;
    providerCode: string | null;
    adapterType: string | null;
    upstreamProductId: string;
    upstreamApiKeyPrefix: string | null;
    status: string;
    productStartTime: string | null;
    productEndTime: string | null;
    activatedAt: string | null;
    lastError: string | null;
  } | null;
}

interface ProviderUsageWindow {
  progressPercent: number | null;
  resetAt: string | null;
}

interface CodingPlanProviderUsage {
  status: "available" | "not_applicable" | "not_supported" | "unavailable";
  level: string | null;
  quotaProgress: {
    models: {
      fiveHour: ProviderUsageWindow | null;
      weekly: ProviderUsageWindow | null;
    } | null;
    tools: {
      monthly: ProviderUsageWindow | null;
    } | null;
  } | null;
  usageSummary: ProviderUsageSummary | null;
  updatedAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
}

interface ProviderUsageModelItem {
  modelCode: string | null;
  usage: number | null;
}

interface ProviderUsageToolItem {
  toolCode: string | null;
  toolName: string | null;
  usage: number | null;
}

interface ProviderUsageSummaryBucket {
  models: {
    total: number | null;
    items: ProviderUsageModelItem[];
  } | null;
  tools: {
    total: number | null;
    items: ProviderUsageToolItem[];
  } | null;
}

interface ProviderUsageSummary {
  day: ProviderUsageSummaryBucket | null;
  last7Days: ProviderUsageSummaryBucket | null;
  last30Days: ProviderUsageSummaryBucket | null;
}

interface CodingPlanUsageTrendPoint {
  time: string;
  totalTokens: number;
  calls: number;
}

interface CodingPlanUsageTrendSeries {
  model: string;
  totalTokens: number;
  calls: number;
  points: CodingPlanUsageTrendPoint[];
}

interface CodingPlanUsageTrend {
  range: ProviderUsageRange;
  bucket: "hour" | "day";
  timezone: string;
  startAt: string;
  endAt: string;
  updatedAt: string;
  buckets: string[];
  totalTokens: number;
  totalCalls: number;
  models: Array<{ model: string; totalTokens: number; calls: number }>;
  series: CodingPlanUsageTrendSeries[];
}

interface PurchasedPackage {
  id: string;
  entitlement: CodingPlanEntitlement;
  vendorName: string;
  planName: string;
  productName: string;
  description: string;
  status: string;
  expiresAt: string | null;
  monthlyCredits: number;
  usedCredits: number;
  remainingCredits: number;
  rateLimitRpm: number;
  rateLimitTpm: number;
  maxContextWindow: number;
  upstreamIncluded: boolean;
  providerUsage: CodingPlanProviderUsage | null;
}

function shortId(value: string) {
  if (value.length <= 18) return value;
  return `${value.slice(0, 8)}...${value.slice(-6)}`;
}

const VENDOR_PACKAGE_API_KEY_LIMIT = 5;
const VENDOR_PACKAGE_API_KEY_NAME_MAX_LENGTH = 80;
const ZHIPU_DOMESTIC_ANTHROPIC_BASE_URL = "https://open.bigmodel.cn/api/anthropic";
const ZHIPU_DOMESTIC_OPENAI_CHAT_BASE_URL = "https://open.bigmodel.cn/api/coding/paas/v4";
const ZHIPU_OVERSEAS_ANTHROPIC_BASE_URL = "https://api.z.ai/api/anthropic";
const ZHIPU_OVERSEAS_OPENAI_CHAT_BASE_URL = "https://api.z.ai/api/coding/paas/v4";

function isActiveEntitlement(value: string) {
  return value.toLowerCase() === "active";
}

function defaultApiKeyName(selectedPackage: PurchasedPackage) {
  return `${selectedPackage.vendorName} ${selectedPackage.planName} API Key`;
}

function formatPackageValidity(selectedPackage: PurchasedPackage, locale: string, t: TranslateFn) {
  const startAt = selectedPackage.entitlement.providerEntitlement?.productStartTime
    ?? selectedPackage.entitlement.startedAt;
  const endAt = selectedPackage.entitlement.providerEntitlement?.productEndTime
    ?? selectedPackage.expiresAt;
  if (startAt && endAt) {
    return `${formatDate(startAt, locale, "-")} - ${formatDate(endAt, locale, "-")}`;
  }
  if (endAt) return formatDate(endAt, locale, "-");
  return t("tokenPlan.purchased.apiKeys.validityOpenEnded");
}

export default function VendorPurchasedPage() {
  const { t, i18n } = useTranslation();
  const { loading: contextLoading, error: contextError } = useTokenPlanContext();
  const tokenPlanApi = useTokenPlanApi();
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";
  const [data, setData] = useState<PageData>({
    product: null,
    entitlements: [],
    keys: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedPackageId, setSelectedPackageId] = useState<string | null>(null);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyNameError, setNewKeyNameError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealingIds, setRevealingIds] = useState<Set<string>>(new Set());
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set());
  const [usageRefreshing, setUsageRefreshing] = useState(false);
  const [usageGuideKey, setUsageGuideKey] = useState<ApiKey | null>(null);
  const [usageGuidePlainKey, setUsageGuidePlainKey] = useState<string | null>(null);
  const [usageGuideLoading, setUsageGuideLoading] = useState(false);
  const [usageGuideError, setUsageGuideError] = useState<string | null>(null);
  const [usageGuideProtocol, setUsageGuideProtocol] = useState<ApiKeyUsageProtocol>("anthropic");
  const [usageGuideShell, setUsageGuideShell] = useState<ApiKeyUsageShell>("posix");
  const [upstreamKeyDialogOpen, setUpstreamKeyDialogOpen] = useState(false);
  const [upstreamKey, setUpstreamKey] = useState<CodingPlanProviderKeyReveal | null>(null);
  const [upstreamKeyLoading, setUpstreamKeyLoading] = useState(false);
  const [upstreamKeyError, setUpstreamKeyError] = useState<string | null>(null);

  const purchasedPackages = useMemo<PurchasedPackage[]>(() => {
    if (!data.product) return [];
    return data.entitlements.map((entitlement) => {
      const plan = entitlement.plan;
      const credits = entitlement.credits;
      const vendorName = providerDisplayName({
        provider: entitlement.providerEntitlement?.provider,
        providerCode: entitlement.providerEntitlement?.providerCode ?? entitlement.providerCode,
        providerLineCode: entitlement.providerEntitlement?.providerLineCode ?? entitlement.providerLineCode,
        upstreamProductId: entitlement.providerEntitlement?.upstreamProductId ?? entitlement.upstreamProductId,
        fallback: entitlement.product?.name ?? data.product?.name,
      });
      const usedCredits = credits?.usedThisCycle ?? credits?.usedThisMonth ?? 0;
      const remainingCredits = credits?.totalCredits ?? plan?.monthlyCredits ?? 0;
      const monthlyCredits = plan?.monthlyCredits || usedCredits + remainingCredits;
      const upstreamIncluded = entitlement.fulfillmentMode === "provider_resale" && monthlyCredits <= 0;
      return {
        id: entitlement.id,
        entitlement,
        vendorName,
        planName: productDisplayName(plan?.name, t("subscription.status.noPlan")),
        productName: productDisplayName(entitlement.product?.name ?? data.product?.name, "TokenPlan"),
        description: upstreamIncluded
          ? t("tokenPlan.purchased.upstreamPackageDescription")
          : t("tokenPlan.purchased.packageDescription", {
              credits: formatCompactNumber(monthlyCredits),
              rpm: formatCompactNumber(plan?.rateLimitRpm ?? 0),
            }),
        status: entitlement.status,
        expiresAt: entitlement.expiresAt,
        monthlyCredits,
        usedCredits,
        remainingCredits,
        rateLimitRpm: plan?.rateLimitRpm ?? 0,
        rateLimitTpm: plan?.rateLimitTpm ?? 0,
        maxContextWindow: plan?.maxContextWindow ?? 0,
        upstreamIncluded,
        providerUsage: entitlement.providerUsage ?? null,
      };
    });
  }, [data.entitlements, data.product, t]);

  const selectedPackage = useMemo(
    () => purchasedPackages.find((item) => item.id === selectedPackageId) ?? purchasedPackages[0] ?? null,
    [purchasedPackages, selectedPackageId],
  );

  const selectedKeys = useMemo(() => {
    if (!selectedPackage) return [];
    return data.keys.filter((key) => key.codingPlanEntitlementId === selectedPackage.id);
  }, [data.keys, selectedPackage]);

  const usedCredits = selectedPackage?.usedCredits ?? 0;
  const remainingCredits = selectedPackage?.remainingCredits ?? 0;
  const monthlyCredits = selectedPackage?.monthlyCredits ?? 0;
  const usagePercent = monthlyCredits > 0 ? Math.min(100, Math.round((usedCredits / monthlyCredits) * 100)) : 0;
  const limitPercent = selectedPackage && selectedPackage.rateLimitRpm > 0
    ? Math.min(100, Math.max(8, Math.round(selectedPackage.rateLimitRpm / 10)))
    : 0;
  const selectedIsActive = selectedPackage ? isActiveEntitlement(selectedPackage.status) : false;
  const apiKeyLimitReached = selectedKeys.length >= VENDOR_PACKAGE_API_KEY_LIMIT;

  async function loadData() {
    if (!tokenPlanApi) {
      setLoading(false);
      setData({ product: null, entitlements: [], keys: [] });
      setError(contextError || t("tokenPlan.invoicesPage.tokenPlanAccountMissing"));
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const product = await resolveCurrentTokenPlanResaleProduct();
      if (!product) {
        setData({ product: null, entitlements: [], keys: [] });
        setError(t("subscription.resale.productMissing"));
        return;
      }

      // TokenPlan client 已固定到独立 personal scope；key 仍按 entitlement 拉取，
      // 避免回到 workspace 维度列表造成 entitlement 归属不清。
      let nextEntitlements: CodingPlanEntitlement[] = [];
      let entitlementsError: unknown = null;
      try {
        const entitlements = await tokenPlanApi.billing.listCodingPlanEntitlements<CodingPlanEntitlement>(product.id);
        nextEntitlements = [...(entitlements ?? [])].sort((a, b) => {
          if (isActiveEntitlement(a.status) !== isActiveEntitlement(b.status)) {
            return isActiveEntitlement(a.status) ? -1 : 1;
          }
          return new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime();
        });
      } catch (err) {
        entitlementsError = err;
      }

      const keyResults = await Promise.allSettled(
        nextEntitlements.map((entitlement) =>
          tokenPlanApi.keys.listByEntitlement(entitlement.id, product.id),
        ),
      );
      const nextKeys = keyResults
        .flatMap((result) => (result.status === "fulfilled" ? result.value ?? [] : []))
        .filter((key) => !key.productId || key.productId === product.id);

      setData({
        product,
        entitlements: nextEntitlements,
        keys: nextKeys,
      });
      setSelectedPackageId((current) =>
        current && nextEntitlements.some((item) => item.id === current)
          ? current
          : nextEntitlements[0]?.id ?? null,
      );
      if (entitlementsError) {
        setError(entitlementsError instanceof Error
          ? entitlementsError.message
          : t("subscription.errors.loadFailed"));
      }
    } catch (err) {
      setData({ product: null, entitlements: [], keys: [] });
      setError(err instanceof Error ? err.message : t("subscription.errors.loadFailed"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (contextLoading) return;
    void loadData();
  }, [contextLoading, tokenPlanApi]);

  useEffect(() => {
    setUpstreamKeyDialogOpen(false);
    setUpstreamKey(null);
    setUpstreamKeyError(null);
  }, [selectedPackageId]);

  async function copyToClipboard(text: string) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall back below for non-secure origins such as HTTP test environments.
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.top = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    try {
      return document.execCommand("copy");
    } finally {
      document.body.removeChild(textarea);
    }
  }

  async function handleCopy(text: string, id: string) {
    const copied = await copyToClipboard(text);
    if (!copied) {
      alert(t("tokenPlan.purchased.apiKeys.copyFailed"));
      return;
    }
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1800);
  }

  async function refreshSelectedUsage() {
    if (!tokenPlanApi || !data.product || !selectedPackage || usageRefreshing) return;
    const entitlementId = selectedPackage.id;
    setUsageRefreshing(true);
    try {
      const entitlements = await tokenPlanApi.billing.listCodingPlanEntitlements<CodingPlanEntitlement>(data.product.id);
      const refreshed = entitlements.find((item) => item.id === entitlementId);
      if (!refreshed) return;
      setData((prev) => ({
        ...prev,
        entitlements: prev.entitlements.map((item) =>
          item.id === entitlementId
            ? { ...item, providerUsage: refreshed.providerUsage ?? null }
            : item,
        ),
      }));
    } catch (err) {
      alert(err instanceof Error ? err.message : t("subscription.errors.loadFailed"));
    } finally {
      setUsageRefreshing(false);
    }
  }

  async function handleOpenUpstreamKeyDialog() {
    if (!tokenPlanApi || !data.product || !selectedPackage || upstreamKeyLoading) return;
    setUpstreamKeyDialogOpen(true);
    setUpstreamKey(null);
    setUpstreamKeyError(null);
    setUpstreamKeyLoading(true);
    try {
      const result = await tokenPlanApi.billing.revealCodingPlanProviderKey<CodingPlanProviderKeyReveal>(
        selectedPackage.id,
        data.product.id,
      );
      setUpstreamKey(result);
    } catch (err) {
      setUpstreamKeyError(err instanceof Error ? err.message : t("tokenPlan.purchased.apiKeys.upstreamKeyUnavailable"));
    } finally {
      setUpstreamKeyLoading(false);
    }
  }

  function handleCloseUpstreamKeyDialog() {
    if (upstreamKeyLoading) return;
    setUpstreamKeyDialogOpen(false);
    setUpstreamKey(null);
    setUpstreamKeyError(null);
  }

  function handleCloseUsageGuide() {
    if (usageGuideLoading) return;
    setUsageGuideKey(null);
    setUsageGuidePlainKey(null);
    setUsageGuideError(null);
    setCopiedId(null);
  }

  async function handleOpenUsageGuide(apiKey: ApiKey, plainKey?: string) {
    if (!plainKey && apiKey.canReveal === false) {
      alert(t("tokenPlan.purchased.apiKeys.fullKeyUnavailable"));
      return;
    }

    setUsageGuideKey(apiKey);
    setUsageGuidePlainKey(plainKey ?? null);
    setUsageGuideLoading(false);
    setUsageGuideError(null);
    setUsageGuideProtocol("anthropic");
    setUsageGuideShell("posix");
    setCopiedId(null);

    if (plainKey) return;
    if (!tokenPlanApi) {
      setUsageGuideError(t("tokenPlan.purchased.apiKeys.integrationGuide.loadFailed"));
      return;
    }

    setUsageGuideLoading(true);
    try {
      const result = await tokenPlanApi.keys.reveal(apiKey.id);
      setUsageGuidePlainKey(result.plainKey);
    } catch (err) {
      setUsageGuideError(err instanceof Error ? err.message : t("tokenPlan.purchased.apiKeys.integrationGuide.loadFailed"));
    } finally {
      setUsageGuideLoading(false);
    }
  }

  async function handleCopyApiKey(apiKey: ApiKey) {
    if (!tokenPlanApi || apiKey.canReveal === false || revealingIds.has(apiKey.id)) return;

    setRevealingIds((prev) => new Set(prev).add(apiKey.id));
    try {
      const result = await tokenPlanApi.keys.reveal(apiKey.id);
      await handleCopy(result.plainKey, `key-${apiKey.id}`);
    } catch (err) {
      alert(err instanceof Error ? err.message : t("tokenPlan.purchased.apiKeys.copyFailed"));
    } finally {
      setRevealingIds((prev) => {
        const next = new Set(prev);
        next.delete(apiKey.id);
        return next;
      });
    }
  }

  function handleSelectPackage(id: string | null) {
    setSelectedPackageId(id);
    setCreateDialogOpen(false);
    setUsageGuideKey(null);
    setUsageGuidePlainKey(null);
    setUsageGuideError(null);
    setNewKeyName("");
    setNewKeyNameError(null);
    setCopiedId(null);
  }

  function handleOpenCreateKeyDialog() {
    if (!tokenPlanApi || !data.product || !selectedPackage || creating || !selectedIsActive) return;
    if (apiKeyLimitReached) {
      alert(t("tokenPlan.purchased.apiKeys.limitReached", { limit: VENDOR_PACKAGE_API_KEY_LIMIT }));
      return;
    }
    setNewKeyName(defaultApiKeyName(selectedPackage));
    setNewKeyNameError(null);
    setCreateDialogOpen(true);
  }

  function handleCloseCreateKeyDialog() {
    if (creating) return;
    setCreateDialogOpen(false);
    setNewKeyNameError(null);
  }

  async function handleCreateKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const scopedApi = tokenPlanApi;
    if (!scopedApi || !data.product || !selectedPackage || creating || !selectedIsActive) return;
    if (apiKeyLimitReached) {
      alert(t("tokenPlan.purchased.apiKeys.limitReached", { limit: VENDOR_PACKAGE_API_KEY_LIMIT }));
      return;
    }
    const keyName = newKeyName.trim();
    if (!keyName) {
      setNewKeyNameError(t("tokenPlan.purchased.apiKeys.createDialog.nameRequired"));
      return;
    }
    if (keyName.length > VENDOR_PACKAGE_API_KEY_NAME_MAX_LENGTH) {
      setNewKeyNameError(t("tokenPlan.purchased.apiKeys.createDialog.nameTooLong", {
        limit: VENDOR_PACKAGE_API_KEY_NAME_MAX_LENGTH,
      }));
      return;
    }
    setCreating(true);
    setNewKeyNameError(null);
    try {
      const result = await scopedApi.keys.createForEntitlement<{ key: ApiKey; plainKey: string }>(
        selectedPackage.id,
        {
          name: keyName,
          productId: data.product.id,
          budgetCents: null,
          rateLimitRpm: positiveOrNull(selectedPackage.rateLimitRpm),
          rateLimitTpm: positiveOrNull(selectedPackage.rateLimitTpm),
          maxTokensPerCall: positiveOrNull(selectedPackage.maxContextWindow),
        },
      );
      const key = {
        ...result.key,
        codingPlanEntitlementId: result.key.codingPlanEntitlementId ?? selectedPackage.id,
      };
      setData((prev) => ({ ...prev, keys: [key, ...prev.keys] }));
      setCreateDialogOpen(false);
      setNewKeyName("");
      void handleOpenUsageGuide(key, result.plainKey);
    } catch (err) {
      alert(err instanceof Error ? err.message : t("tokenPlan.purchased.apiKeys.createFailed"));
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleKey(key: ApiKey) {
    if (!tokenPlanApi || togglingIds.has(key.id)) return;
    setTogglingIds((prev) => new Set(prev).add(key.id));
    try {
      const updated = await tokenPlanApi.keys.toggle(key.id, !key.isActive);
      setData((prev) => ({
        ...prev,
        keys: prev.keys.map((item) => (item.id === key.id ? updated : item)),
      }));
    } catch (err) {
      alert(err instanceof Error ? err.message : t("tokenPlan.purchased.apiKeys.actionFailed"));
    } finally {
      setTogglingIds((prev) => {
        const next = new Set(prev);
        next.delete(key.id);
        return next;
      });
    }
  }

  async function handleDeleteKey(key: ApiKey) {
    if (!tokenPlanApi) return;
    if (!confirm(t("tokenPlan.purchased.apiKeys.confirmDelete"))) return;
    try {
      await tokenPlanApi.keys.delete(key.id);
      setData((prev) => ({ ...prev, keys: prev.keys.filter((item) => item.id !== key.id) }));
      if (usageGuideKey?.id === key.id) handleCloseUsageGuide();
    } catch (err) {
      alert(err instanceof Error ? err.message : t("tokenPlan.purchased.apiKeys.deleteFailed"));
    }
  }

  function renderApiKeysSection() {
    if (!selectedPackage) return null;
    const createDisabled = creating || !selectedIsActive || apiKeyLimitReached;
    return (
      <SectionPanel
        title={t("tokenPlan.purchased.apiKeys.title")}
        description={t("tokenPlan.purchased.apiKeys.description", { limit: VENDOR_PACKAGE_API_KEY_LIMIT })}
        actions={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              className="api-btn is-on"
              onClick={handleOpenCreateKeyDialog}
              disabled={createDisabled}
              title={apiKeyLimitReached
                ? t("tokenPlan.purchased.apiKeys.limitReached", { limit: VENDOR_PACKAGE_API_KEY_LIMIT })
                : undefined}
            >
              <Plus className="h-3.5 w-3.5" />
              {creating ? t("tokenPlan.purchased.apiKeys.creating") : t("tokenPlan.purchased.apiKeys.create")}
            </button>
          </div>
        }
      >
        <div className="overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/45">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-left text-xs">
              <thead className="border-b border-[#E7E1D7] bg-[#F8F6F1]/80 text-xs font-semibold text-[#6B7280]">
                <tr>
                  <th className="px-4 py-3">{t("tokenPlan.purchased.apiKeys.columns.id")}</th>
                  <th className="px-4 py-3">{t("tokenPlan.purchased.apiKeys.columns.name")}</th>
                  <th className="px-4 py-3">{t("tokenPlan.purchased.apiKeys.columns.createdAt")}</th>
                  <th className="px-4 py-3">{t("tokenPlan.purchased.apiKeys.columns.key")}</th>
                  <th className="px-4 py-3">{t("tokenPlan.purchased.apiKeys.columns.status")}</th>
                  <th className="px-4 py-3 text-right">{t("tokenPlan.purchased.apiKeys.columns.actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EDE6DA] font-mono text-xs text-[#2A2F3A]">
                {selectedKeys.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-sm text-[#6B7280]">
                      {t("tokenPlan.purchased.apiKeys.emptyForPackage")}
                    </td>
                  </tr>
                ) : (
                  selectedKeys.map((apiKey) => {
                    const revealing = revealingIds.has(apiKey.id);
                    const canReveal = apiKey.canReveal !== false;
                    const usageGuideOpening = usageGuideLoading && usageGuideKey?.id === apiKey.id;
                    const keyDisplay = `${apiKey.prefix}...`;
                    return (
                      <tr key={apiKey.id} className={`${apiKey.isActive ? "" : "bg-[#F8F6F1]/55"} hover:bg-[#F8F6F1]/70`}>
                        <td className="px-4 py-3 align-middle">{shortId(apiKey.id)}</td>
                        <td className="px-4 py-3 align-middle">
                          <span className="text-[#2A2F3A]">{apiKey.name}</span>
                        </td>
                        <td className="px-4 py-3 align-middle text-[#2A2F3A]">
                          {formatDateTime(apiKey.createdAt, locale, "-")}
                        </td>
                        <td className="px-4 py-3 align-middle">
                          <div className="flex items-center gap-2">
                            <code className="max-w-[420px] truncate rounded-md bg-[#F2F0EA] px-2 py-1 text-xs text-[#2A2F3A]">
                              {keyDisplay}
                            </code>
                            <button
                              type="button"
                              className={`rounded-md p-1.5 ${
                                canReveal
                                  ? "text-[#6B7280] hover:bg-[#EEF0F3] hover:text-[#0E2A47]"
                                  : "cursor-not-allowed text-[#B8BEC8]"
                              }`}
                              onClick={() => void handleCopyApiKey(apiKey)}
                              disabled={revealing || !canReveal}
                              aria-disabled={revealing || !canReveal}
                              title={canReveal
                                ? t("tokenPlan.purchased.apiKeys.copyFullKey")
                                : t("tokenPlan.purchased.apiKeys.fullKeyUnavailable")}
                            >
                              {revealing ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : copiedId === `key-${apiKey.id}` ? (
                                <CopyCheck className="h-3.5 w-3.5" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        </td>
                        <td className="px-4 py-3 align-middle">
                          <span className={`rounded-md px-2 py-1 text-xs font-semibold ${
                            apiKey.isActive ? "bg-emerald-50 text-emerald-700" : "bg-[#EEF0F3] text-[#6B7280]"
                          }`}>
                            {apiKey.isActive
                              ? t("tokenPlan.purchased.apiKeys.active")
                              : t("tokenPlan.purchased.apiKeys.inactive")}
                          </span>
                        </td>
                        <td className="px-4 py-3 align-middle">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              className={`api-btn whitespace-nowrap px-2 py-1.5 text-xs ${
                                canReveal
                                  ? ""
                                  : "cursor-not-allowed border-[#E0D8CA] bg-[#F8F6F1] text-[#B8BEC8]"
                              }`}
                              onClick={() => void handleOpenUsageGuide(apiKey)}
                              disabled={!canReveal || usageGuideOpening}
                              title={canReveal
                                ? t("tokenPlan.purchased.apiKeys.integrationGuide.open")
                                : t("tokenPlan.purchased.apiKeys.fullKeyUnavailable")}
                            >
                              {usageGuideOpening ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <TerminalSquare className="h-3.5 w-3.5" />
                              )}
                              {t("tokenPlan.purchased.apiKeys.integrationGuide.open")}
                            </button>
                            <button
                              type="button"
                              className="rounded-md border border-[#E0D8CA] bg-white px-2 py-1.5 text-[#2A2F3A] hover:border-[#0E2A47]"
                              onClick={() => handleToggleKey(apiKey)}
                              disabled={togglingIds.has(apiKey.id)}
                              title={apiKey.isActive
                                ? t("tokenPlan.purchased.apiKeys.disable")
                                : t("tokenPlan.purchased.apiKeys.enable")}
                            >
                              <Power className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              className="rounded-md border border-red-200 bg-white px-2 py-1.5 text-red-600 hover:bg-red-50"
                              onClick={() => handleDeleteKey(apiKey)}
                              disabled={togglingIds.has(apiKey.id)}
                              title={t("common.delete")}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </SectionPanel>
    );
  }

  function renderUsageGuideDialog() {
    const currentUsageGuideKey = usageGuideKey;
    const currentPlainKey = usageGuidePlainKey;
    if (!currentUsageGuideKey) return null;
    const usageGuideCopyPrefix = currentUsageGuideKey.id;
    const sample = currentPlainKey
      ? buildApiKeyUsageGuideSample({
          protocol: usageGuideProtocol,
          shell: usageGuideShell,
          plainKey: currentPlainKey,
          gatewayBaseUrl: getPublicGatewayBaseUrl(),
          apiBaseUrl: getPublicApiBaseUrl(),
          modelName: "glm-5.2",
        })
      : null;
    const protocolOptions: Array<{ value: ApiKeyUsageProtocol; label: string }> = [
      {
        value: "anthropic",
        label: t("tokenPlan.purchased.apiKeys.integrationGuide.protocols.anthropic"),
      },
      {
        value: "openai",
        label: t("tokenPlan.purchased.apiKeys.integrationGuide.protocols.openai"),
      },
    ];
    const shellOptions: Array<{ value: ApiKeyUsageShell; label: string }> = [
      { value: "posix", label: t("tokenPlan.purchased.apiKeys.integrationGuide.shells.posix") },
      { value: "cmd", label: t("tokenPlan.purchased.apiKeys.integrationGuide.shells.cmd") },
      { value: "powershell", label: t("tokenPlan.purchased.apiKeys.integrationGuide.shells.powershell") },
    ];
    function renderInlineCopyButton(value: string, id: string) {
      const copyId = `usage-${usageGuideCopyPrefix}-${id}`;
      const copied = copiedId === copyId;
      return (
        <button
          type="button"
          className="api-btn px-2 py-1 text-xs"
          onClick={() => void handleCopy(value, copyId)}
        >
          {copied ? <CopyCheck className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied
            ? t("tokenPlan.purchased.apiKeys.integrationGuide.copied")
            : t("tokenPlan.purchased.apiKeys.integrationGuide.copy")}
        </button>
      );
    }

    function renderCodeBlock(title: string, value: string, id: string) {
      return (
        <div className="overflow-hidden rounded-xl border border-[#273244] bg-[#111827]">
          <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-white/[0.04] px-4 py-2">
            <span className="text-xs font-semibold text-[#B8C0CC]">{title}</span>
            {renderInlineCopyButton(value, id)}
          </div>
          <pre className="max-h-72 overflow-auto px-4 py-4 text-xs leading-5 text-[#E5E7EB]">
            <code>{value}</code>
          </pre>
        </div>
      );
    }

    return (
      <div
        className="fixed inset-0 z-[1000] flex items-center justify-center bg-[#0A0F1A]/45 px-4 py-6"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) handleCloseUsageGuide();
        }}
      >
        <div
          className="max-h-[calc(100vh-48px)] w-full max-w-[820px] overflow-hidden rounded-xl border border-[#E7E1D7] bg-[#FFFEFA] shadow-[0_24px_80px_rgba(10,15,26,0.22)]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vendor-integration-guide-title"
        >
          <div className="flex items-start justify-between gap-4 border-b border-[#E7E1D7] px-5 py-4">
            <div>
              <h2 id="vendor-integration-guide-title" className="text-base font-semibold text-[#0A0F1A]">
                {t("tokenPlan.purchased.apiKeys.integrationGuide.title")}
              </h2>
              <p className="mt-1 text-xs leading-5 text-[#6B7280]">
                {t("tokenPlan.purchased.apiKeys.integrationGuide.description")}
              </p>
            </div>
            <button
              type="button"
              className="rounded-md p-1.5 text-[#8B94A3] hover:bg-[#F2F0EA] hover:text-[#0E2A47]"
              onClick={handleCloseUsageGuide}
              disabled={usageGuideLoading}
              aria-label={t("common.close")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="max-h-[calc(100vh-142px)] space-y-4 overflow-y-auto px-5 py-5">
            {usageGuideLoading ? (
              <div className="flex items-center gap-2 rounded-lg border border-[#E7E1D7] bg-[#F8F6F1]/70 px-4 py-5 text-sm text-[#6B7280]">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("tokenPlan.purchased.apiKeys.integrationGuide.loading")}
              </div>
            ) : usageGuideError ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                {usageGuideError}
              </div>
            ) : sample ? (
              <>
                <div className="border-b border-[#E7E1D7]" role="tablist">
                  <div className="-mb-px flex flex-wrap gap-6">
                    {protocolOptions.map((option) => {
                      const active = usageGuideProtocol === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          className={`border-b-2 px-1 pb-3 pt-1 text-sm font-semibold transition ${
                            active
                              ? "border-[#0E2A47] text-[#0E2A47]"
                              : "border-transparent text-[#8B94A3] hover:border-[#D6CBB9] hover:text-[#2A2F3A]"
                          }`}
                          onClick={() => setUsageGuideProtocol(option.value)}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2" role="tablist">
                  {shellOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      role="tab"
                      aria-selected={usageGuideShell === option.value}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                        usageGuideShell === option.value
                          ? "border-[#0EA5A3] bg-[#E8FBF8] text-[#057A75]"
                          : "border-[#E0D8CA] bg-white text-[#6B7280] hover:border-[#0EA5A3]"
                      }`}
                      onClick={() => setUsageGuideShell(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>

                {renderCodeBlock(
                  t("tokenPlan.purchased.apiKeys.integrationGuide.sections.env"),
                  sample.envCommand,
                  `env-${usageGuideProtocol}-${usageGuideShell}`,
                )}
                {renderCodeBlock(
                  t("tokenPlan.purchased.apiKeys.integrationGuide.sections.curl"),
                  sample.curlCommand,
                  `curl-${usageGuideProtocol}`,
                )}

                <p className="text-xs leading-5 text-[#8B94A3]">
                  {t("tokenPlan.purchased.apiKeys.integrationGuide.securityNote")}
                </p>
              </>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  function renderCreateKeyDialog() {
    if (!createDialogOpen || !selectedPackage) return null;
    return (
      <div
        className="fixed inset-0 z-[1000] flex items-center justify-center bg-[#0A0F1A]/45 px-4 py-6"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) handleCloseCreateKeyDialog();
        }}
      >
        <form
          className="w-full max-w-[480px] overflow-hidden rounded-xl border border-[#E7E1D7] bg-[#FFFEFA] shadow-[0_24px_80px_rgba(10,15,26,0.22)]"
          onSubmit={handleCreateKey}
          role="dialog"
          aria-modal="true"
          aria-labelledby="vendor-api-key-create-title"
        >
          <div className="flex items-start justify-between gap-4 border-b border-[#E7E1D7] px-5 py-4">
            <div>
              <h2 id="vendor-api-key-create-title" className="text-base font-semibold text-[#0A0F1A]">
                {t("tokenPlan.purchased.apiKeys.createDialog.title")}
              </h2>
              <p className="mt-1 text-xs leading-5 text-[#6B7280]">
                {t("tokenPlan.purchased.apiKeys.createDialog.description")}
              </p>
            </div>
            <button
              type="button"
              className="rounded-md p-1.5 text-[#8B94A3] hover:bg-[#F2F0EA] hover:text-[#0E2A47]"
              onClick={handleCloseCreateKeyDialog}
              disabled={creating}
              aria-label={t("common.close")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-4 px-5 py-5">
            <div className="rounded-lg border border-[#E7E1D7] bg-[#F8F6F1]/70 px-3 py-2">
              <p className="text-xs font-semibold text-[#8B94A3]">
                {t("tokenPlan.purchased.apiKeys.createDialog.packageLabel")}
              </p>
              <p className="mt-1 truncate text-sm font-semibold text-[#2A2F3A]">
                {selectedPackage.vendorName} · {selectedPackage.planName}
              </p>
            </div>

            <label className="block">
              <span className="text-sm font-semibold text-[#2A2F3A]">
                {t("tokenPlan.purchased.apiKeys.createDialog.nameLabel")}
              </span>
              <input
                className="mt-2 h-10 w-full rounded-lg border border-[#D6CBB9] bg-white px-3 text-sm text-[#0A0F1A] outline-none transition placeholder:text-[#B8BEC8] focus:border-[#0E2A47] focus:ring-2 focus:ring-[#0E2A47]/15"
                value={newKeyName}
                onChange={(event) => {
                  setNewKeyName(event.target.value);
                  if (newKeyNameError) setNewKeyNameError(null);
                }}
                maxLength={VENDOR_PACKAGE_API_KEY_NAME_MAX_LENGTH}
                placeholder={t("tokenPlan.purchased.apiKeys.createDialog.namePlaceholder")}
                autoFocus
              />
              {newKeyNameError ? (
                <span className="mt-1 block text-xs text-red-600">{newKeyNameError}</span>
              ) : null}
            </label>
          </div>

          <div className="flex justify-end gap-2 border-t border-[#E7E1D7] bg-[#F8F6F1]/70 px-5 py-4">
            <button
              type="button"
              className="api-btn"
              onClick={handleCloseCreateKeyDialog}
              disabled={creating}
            >
              {t("tokenPlan.purchased.apiKeys.createDialog.cancel")}
            </button>
            <button type="submit" className="api-btn is-on" disabled={creating}>
              <Plus className="h-3.5 w-3.5" />
              {creating
                ? t("tokenPlan.purchased.apiKeys.createDialog.creating")
                : t("tokenPlan.purchased.apiKeys.createDialog.submit")}
            </button>
          </div>
        </form>
      </div>
    );
  }

  function renderUpstreamKeyDialog() {
    if (!upstreamKeyDialogOpen || !selectedPackage) return null;
    const zhipuBaseUrls = isDomesticDeployment()
      ? {
          anthropic: ZHIPU_DOMESTIC_ANTHROPIC_BASE_URL,
          openaiChat: ZHIPU_DOMESTIC_OPENAI_CHAT_BASE_URL,
        }
      : {
          anthropic: ZHIPU_OVERSEAS_ANTHROPIC_BASE_URL,
          openaiChat: ZHIPU_OVERSEAS_OPENAI_CHAT_BASE_URL,
        };
    const zhipuBaseUrlRows = [
      {
        id: "zhipu-anthropic-base-url",
        label: t("tokenPlan.purchased.apiKeys.upstreamBaseUrls.anthropicMessage"),
        value: zhipuBaseUrls.anthropic,
      },
      {
        id: "zhipu-openai-chat-base-url",
        label: t("tokenPlan.purchased.apiKeys.upstreamBaseUrls.openaiChatCompletion"),
        value: zhipuBaseUrls.openaiChat,
      },
    ];
    return (
      <div
        className="fixed inset-0 z-[1000] flex items-center justify-center bg-[#0A0F1A]/45 px-4 py-6"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) handleCloseUpstreamKeyDialog();
        }}
      >
        <div
          className="max-h-[calc(100vh-48px)] w-full max-w-[620px] overflow-hidden rounded-xl border border-[#E7E1D7] bg-[#FFFEFA] shadow-[0_24px_80px_rgba(10,15,26,0.22)]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vendor-upstream-key-title"
        >
          <div className="flex items-start justify-between gap-4 border-b border-[#E7E1D7] px-5 py-4">
            <div>
              <h2 id="vendor-upstream-key-title" className="text-base font-semibold text-[#0A0F1A]">
                {t("tokenPlan.purchased.apiKeys.upstreamKeyTitle")}
              </h2>
              <p className="mt-1 text-xs leading-5 text-[#6B7280]">
                {selectedPackage.vendorName} · {selectedPackage.planName}
              </p>
            </div>
            <button
              type="button"
              className="rounded-md p-1.5 text-[#8B94A3] hover:bg-[#F2F0EA] hover:text-[#0E2A47]"
              onClick={handleCloseUpstreamKeyDialog}
              disabled={upstreamKeyLoading}
              aria-label={t("common.close")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="max-h-[calc(100vh-156px)] space-y-4 overflow-y-auto px-5 py-5">
            {upstreamKeyLoading ? (
              <div className="flex items-center gap-2 rounded-lg border border-[#E7E1D7] bg-[#F8F6F1]/70 px-4 py-5 text-sm text-[#6B7280]">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("tokenPlan.purchased.apiKeys.upstreamKeyLoading")}
              </div>
            ) : upstreamKeyError ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                {upstreamKeyError}
              </div>
            ) : upstreamKey ? (
              <>
                <div className="rounded-lg border border-[#E7E1D7] bg-[#F8F6F1]/70 px-3 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs font-semibold text-[#8B94A3]">
                      {t("tokenPlan.purchased.apiKeys.upstreamKeyCombined")}
                    </p>
                    <button
                      type="button"
                      className="api-btn px-2 py-1 text-xs"
                      onClick={() => void handleCopy(upstreamKey.combinedKey, "upstream-combined")}
                    >
                      {copiedId === "upstream-combined" ? (
                        <CopyCheck className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {t("tokenPlan.purchased.apiKeys.copyUpstreamKey")}
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs leading-5 text-[#B45309]">
                    {t("tokenPlan.purchased.apiKeys.upstreamKeyNoResetHint")}
                  </p>
                  <code className="mt-2 block max-h-28 overflow-auto break-all rounded-md bg-white px-3 py-2 font-mono text-xs leading-5 text-[#2A2F3A]">
                    {upstreamKey.combinedKey}
                  </code>
                </div>

                <div className="rounded-lg border border-[#E7E1D7] bg-[#F8F6F1]/70 px-3 py-3">
                  <p className="text-xs font-semibold text-[#8B94A3]">
                    {t("tokenPlan.purchased.apiKeys.upstreamBaseUrls.title")}
                  </p>
                  <div className="mt-3 space-y-2">
                    {zhipuBaseUrlRows.map((row) => (
                      <div key={row.id} className="rounded-md bg-white px-3 py-2">
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-xs font-semibold text-[#6B7280]">{row.label}</span>
                          <button
                            type="button"
                            className="api-btn px-2 py-1 text-xs"
                            onClick={() => void handleCopy(row.value, row.id)}
                          >
                            {copiedId === row.id ? (
                              <CopyCheck className="h-3.5 w-3.5" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {t("tokenPlan.purchased.apiKeys.copyUpstreamKey")}
                          </button>
                        </div>
                        <code className="mt-2 block break-all font-mono text-xs leading-5 text-[#2A2F3A]">
                          {row.value}
                        </code>
                      </div>
                    ))}
                  </div>
                </div>

                <p className="text-xs leading-5 text-[#8B94A3]">
                  {t("tokenPlan.purchased.apiKeys.upstreamKeyExpires", {
                    date: upstreamKey.expiresAt ? formatDateTime(upstreamKey.expiresAt, locale, "-") : "-",
                  })}
                </p>
              </>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  function renderPackageValidityText() {
    if (!selectedPackage) return null;
    return (
      <div className="flex justify-end px-1 text-sm font-medium leading-5 text-[#8B94A3]">
        {t("tokenPlan.purchased.apiKeys.validity", {
          range: formatPackageValidity(selectedPackage, locale, t),
        })}
      </div>
    );
  }

  function renderHeaderActions() {
    const upstreamKeyDisabled = !selectedPackage?.entitlement.providerEntitlement?.id || upstreamKeyLoading;
    return (
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!loading && purchasedPackages.length > 0 ? (
          <label className="w-[260px] max-w-full">
            <span className="sr-only">{t("tokenPlan.purchased.packagesTitle")}</span>
            <select
              className="h-9 w-full rounded-lg border border-[#D6CBB9] bg-white px-3 text-sm font-medium text-[#0A0F1A] shadow-sm outline-none transition focus:border-[#0E2A47] focus:ring-2 focus:ring-[#0E2A47]/15"
              value={selectedPackage?.id ?? ""}
              onChange={(event) => handleSelectPackage(event.target.value || null)}
            >
              {purchasedPackages.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.vendorName} · {item.planName}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button
          type="button"
          className="flex h-7 w-7 items-center justify-center rounded-md bg-[#EEF0F3] text-[#0E2A47] transition hover:bg-[#E3E7ED] disabled:cursor-not-allowed disabled:text-[#B8BEC8]"
          onClick={() => void handleOpenUpstreamKeyDialog()}
          disabled={upstreamKeyDisabled}
          title={t("tokenPlan.purchased.apiKeys.showUpstreamKey")}
          aria-label={t("tokenPlan.purchased.apiKeys.showUpstreamKey")}
        >
          {upstreamKeyLoading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <KeyRound className="h-4 w-4" />
          )}
        </button>
      </div>
    );
  }

  return (
    <ConsolePage
      title={t("tokenPlan.purchased.title")}
      description={t("tokenPlan.purchased.description")}
      actions={renderHeaderActions()}
    >
      {error ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {error}
        </div>
      ) : null}

      {contextLoading || loading ? (
        <SectionPanel>
          <p className="py-10 text-center text-sm text-[#6B7280]">{t("common.loading")}</p>
        </SectionPanel>
      ) : purchasedPackages.length === 0 ? (
        <SectionPanel className="border-dashed bg-white/45 py-10 text-center">
          <PackageCheck className="mx-auto h-9 w-9 text-[#8B94A3]" />
          <p className="mt-3 text-sm font-semibold text-[#2A2F3A]">{t("tokenPlan.purchased.emptyTitle")}</p>
          <p className="mt-1 text-xs leading-5 text-[#6B7280]">{t("tokenPlan.purchased.emptyDescription")}</p>
          <Link to="/subscription/vendor/market" className="api-btn is-on mx-auto mt-4 w-fit">
            {t("tokenPlan.nav.market")}
          </Link>
        </SectionPanel>
      ) : (
        <div className="space-y-4">
          {renderPackageValidityText()}
          {renderApiKeysSection()}

          {selectedPackage ? (
            <>
              {selectedPackage.upstreamIncluded ? (
                <ProviderQuotaProgressPanel
                  usage={selectedPackage.providerUsage}
                  locale={locale}
                  t={t}
                  loading={usageRefreshing}
                  onRefresh={refreshSelectedUsage}
                />
              ) : (
                <div className="grid gap-3 xl:grid-cols-4 md:grid-cols-2">
                  <UsageCard
                    icon={<WalletCards className="h-4 w-4" />}
                    label={t("tokenPlan.purchased.usage.monthly")}
                    value={`${usagePercent}%`}
                    hint={t("tokenPlan.purchased.usage.remaining", {
                      value: formatCompactNumber(remainingCredits),
                    })}
                    progress={usagePercent}
                  />
                  <UsageCard
                    icon={<Gauge className="h-4 w-4" />}
                    label={t("tokenPlan.purchased.usage.rate")}
                    value={`${formatCompactNumber(selectedPackage.rateLimitRpm)} RPM`}
                    hint={`${formatCompactNumber(selectedPackage.rateLimitTpm)} TPM`}
                    progress={limitPercent}
                  />
                  <UsageCard
                    icon={<BadgeCheck className="h-4 w-4" />}
                    label={t("tokenPlan.purchased.usage.benefit")}
                    value={selectedPackage.planName}
                    hint={selectedPackage.vendorName}
                  />
                  <UsageCard
                    icon={<ShieldCheck className="h-4 w-4" />}
                    label={t("tokenPlan.purchased.usage.model")}
                    value={formatCompactNumber(selectedPackage.maxContextWindow)}
                    hint={t("subscription.limits.context")}
                  />
                </div>
              )}

              {selectedPackage.upstreamIncluded ? (
                <ProviderUsageSummaryPanel
                  entitlementId={selectedPackage.id}
                  productId={data.product?.id ?? selectedPackage.entitlement.productId}
                  locale={locale}
                  t={t}
                />
              ) : null}
            </>
          ) : null}
        </div>
      )}
      {renderUsageGuideDialog()}
      {renderCreateKeyDialog()}
      {renderUpstreamKeyDialog()}
    </ConsolePage>
  );
}

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;
type ProviderUsageRange = keyof ProviderUsageSummary;

const TOKEN_TOTAL_SERIES_KEY = "__tokenTotal";
const PROVIDER_USAGE_COLORS = ["#3B82F6", "#F97316", "#A855F7", "#06B6D4", "#FBBF24", "#10B981"];
const PROVIDER_USAGE_RANGE_OPTIONS: Array<{ value: ProviderUsageRange; labelKey: string }> = [
  { value: "day", labelKey: "tokenPlan.purchased.usage.summaryDay" },
  { value: "last7Days", labelKey: "tokenPlan.purchased.usage.summaryLast7Days" },
  { value: "last30Days", labelKey: "tokenPlan.purchased.usage.summaryLast30Days" },
];

function ProviderQuotaProgressPanel({
  usage,
  locale,
  t,
  loading,
  onRefresh,
}: {
  usage: CodingPlanProviderUsage | null;
  locale: string;
  t: TranslateFn;
  loading: boolean;
  onRefresh: () => void | Promise<void>;
}) {
  const unavailable = !usage || usage.status !== "available";
  const updatedAt = usage?.updatedAt ?? usage?.lastSyncedAt ?? null;
  const windows = [
    {
      key: "fiveHour",
      label: t("tokenPlan.purchased.usage.fiveHour"),
      help: t("tokenPlan.purchased.usage.fiveHourHelp"),
      value: usage?.quotaProgress?.models?.fiveHour ?? null,
    },
    {
      key: "weekly",
      label: t("tokenPlan.purchased.usage.weekly"),
      help: t("tokenPlan.purchased.usage.weeklyHelp"),
      value: usage?.quotaProgress?.models?.weekly ?? null,
    },
    {
      key: "toolsMonthly",
      label: t("tokenPlan.purchased.usage.toolsMonthly"),
      help: t("tokenPlan.purchased.usage.toolsMonthlyHelp"),
      value: usage?.quotaProgress?.tools?.monthly ?? null,
    },
  ];

  return (
    <section className="overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/55 shadow-[0_8px_18px_rgba(14,42,71,0.035)]">
      <div className="flex flex-col gap-2 border-b border-[#E7E1D7] px-4 py-3 md:flex-row md:items-center md:justify-between">
        <h2 className="text-sm font-semibold leading-5 text-[#2A2F3A]">
          {t("tokenPlan.purchased.usage.statsTitle")}
        </h2>
        <div className="flex flex-wrap items-center gap-3 text-sm text-[#8B94A3]">
          <span>
            {t("tokenPlan.purchased.usage.lastUpdated", {
              date: updatedAt ? formatDateTime(updatedAt, locale, "-") : "-",
            })}
          </span>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#1E63FF] hover:text-[#0E2A47]"
            onClick={onRefresh}
            disabled={loading}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            {t("common.refresh")}
          </button>
        </div>
      </div>

      {unavailable ? (
        <div className="mx-4 mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {usage?.lastError || t("tokenPlan.purchased.usage.summaryUnavailable")}
        </div>
      ) : null}

      <div className="grid gap-4 p-4 lg:grid-cols-3">
        {windows.map((item) => (
          <QuotaProgressCard
            key={item.key}
            label={item.label}
            help={item.help}
            window={item.value}
            unavailable={unavailable}
            locale={locale}
            t={t}
          />
        ))}
      </div>
    </section>
  );
}

function QuotaProgressCard({
  label,
  help,
  window,
  unavailable,
  locale,
  t,
}: {
  label: string;
  help: string;
  window: ProviderUsageWindow | null;
  unavailable: boolean;
  locale: string;
  t: TranslateFn;
}) {
  const percent = !unavailable && typeof window?.progressPercent === "number"
    ? Math.max(0, Math.min(100, window.progressPercent))
    : null;
  const valueText = unavailable
    ? t("tokenPlan.purchased.usage.unavailable")
    : percent === null
      ? t("tokenPlan.purchased.usage.notLimited")
      : String(percent);
  const resetText = !unavailable && window?.resetAt
    ? formatQuotaResetAt(window.resetAt, locale)
    : "-";

  return (
    <section className="min-h-[168px] rounded-lg border border-[#E8EAF0] bg-white/70 p-5">
      <div className="flex items-center gap-2">
        <p className="text-sm font-semibold leading-5 text-[#2A2F3A]">{label}</p>
        <Info className="h-3.5 w-3.5 text-[#8B94A3]" aria-label={help} />
      </div>
      <div className="mt-8 flex items-end gap-1.5">
        {percent === null ? (
          <span className="text-2xl font-semibold leading-none text-[#0A0F1A]">{valueText}</span>
        ) : (
          <>
            <span className="text-3xl font-semibold leading-none text-[#0A0F1A]">{valueText}</span>
            <span className="pb-0.5 text-base font-semibold text-[#0A0F1A]">%</span>
            <span className="pb-0.5 text-sm text-[#8B94A3]">{t("tokenPlan.purchased.usage.usedSuffix")}</span>
          </>
        )}
      </div>
      <div className="mt-7 h-1.5 overflow-hidden rounded-full bg-[#F0F2F6]">
        <div
          className="h-full rounded-full bg-[#1E63FF]"
          style={{ width: `${percent ?? 0}%` }}
        />
      </div>
      <p className="mt-5 text-sm text-[#8B94A3]">
        {t("tokenPlan.purchased.usage.resetAt", { date: resetText })}
      </p>
    </section>
  );
}

function formatQuotaResetAt(value: string, locale: string) {
  const resetAt = new Date(value);
  if (Number.isNaN(resetAt.getTime())) return value;
  const diffMs = resetAt.getTime() - Date.now();
  if (diffMs > 0 && diffMs < 24 * 60 * 60 * 1000) {
    const totalMinutes = Math.max(0, Math.round(diffMs / 60_000));
    const hours = Math.floor(totalMinutes / 60).toString().padStart(2, "0");
    const minutes = (totalMinutes % 60).toString().padStart(2, "0");
    return `${hours}:${minutes}`;
  }
  return formatDateTime(value, locale, "-");
}

function ProviderUsageSummaryPanel({
  entitlementId,
  productId,
  locale,
  t,
}: {
  entitlementId: string;
  productId: string;
  locale: string;
  t: TranslateFn;
}) {
  const tokenPlanApi = useTokenPlanApi();
  const [usageRange, setUsageRange] = useState<ProviderUsageRange>("last7Days");
  const [trend, setTrend] = useState<CodingPlanUsageTrend | null>(null);
  const [trendLoading, setTrendLoading] = useState(false);
  const [trendError, setTrendError] = useState<string | null>(null);
  const updatedAt = trend?.updatedAt ?? null;
  const totalUsage = trend?.totalTokens ?? 0;
  const modelRows = trend?.models ?? [];
  const allSeries = trend?.series ?? [];
  const lineSeries = allSeries.slice(0, 5);
  const chartRows = useMemo(
    () => buildTrendChartRows(allSeries, lineSeries, trend?.buckets ?? []),
    [allSeries, lineSeries, trend?.buckets],
  );
  const metricRows = [
    {
      key: "total",
      label: t("tokenPlan.purchased.usage.tokenTotal"),
      value: totalUsage,
      color: PROVIDER_USAGE_COLORS[0],
    },
    ...modelRows.slice(0, 4).map((item, index) => ({
      ...item,
      key: item.model,
      label: t("tokenPlan.purchased.usage.modelConsumption", { name: item.model }),
      value: item.totalTokens,
      color: PROVIDER_USAGE_COLORS[index + 1] ?? PROVIDER_USAGE_COLORS[0],
    })),
  ];

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({
      productId,
      range: usageRange,
    });
    if (!tokenPlanApi) {
      setTrend(null);
      setTrendError(t("tokenPlan.purchased.usage.summaryUnavailable"));
      setTrendLoading(false);
      return () => {
        active = false;
      };
    }
    setTrendLoading(true);
    setTrendError(null);
    tokenPlanApi.billing
      .getCodingPlanUsageTrend<CodingPlanUsageTrend>(entitlementId, query)
      .then((nextTrend) => {
        if (!active) return;
        setTrend(nextTrend);
      })
      .catch((_err) => {
        if (!active) return;
        setTrend(null);
        setTrendError(t("tokenPlan.purchased.usage.summaryUnavailable"));
      })
      .finally(() => {
        if (active) setTrendLoading(false);
      });
    return () => {
      active = false;
    };
  }, [entitlementId, productId, t, tokenPlanApi, usageRange]);

  return (
    <SectionPanel
      title={t("tokenPlan.purchased.usage.summaryTitle")}
      description={updatedAt
        ? t("tokenPlan.purchased.usage.lastUpdated", { date: formatDateTime(updatedAt, locale, "-") })
        : t("tokenPlan.purchased.usage.summaryDescription")}
    >
      {trendError ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {trendError || t("tokenPlan.purchased.usage.summaryUnavailable")}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-end">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-[#E7E1D7] bg-[#F5F6FA] p-1">
                {PROVIDER_USAGE_RANGE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setUsageRange(option.value)}
                    className={`h-9 rounded-md px-3 text-sm font-semibold transition ${
                      usageRange === option.value
                        ? "bg-white text-[#1E63FF] shadow-sm"
                        : "text-[#6B7280] hover:text-[#0E2A47]"
                    }`}
                  >
                    {t(option.labelKey)}
                  </button>
                ))}
              </div>
              <div className="inline-flex h-11 items-center gap-2 rounded-lg border border-[#E7E1D7] bg-white px-3 text-sm text-[#6B7280]">
                <CalendarDays className="h-4 w-4 text-[#8B94A3]" />
                {formatUsageRangeText(usageRange, updatedAt, locale)}
              </div>
            </div>
          </div>

          <section className="rounded-lg border border-[#E8EAF0] bg-white/70 p-4">
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
              {metricRows.map((item, index) => (
                <div
                  key={item.key}
                  className={`min-w-0 ${index > 0 ? "md:border-l md:border-[#E8EAF0] md:pl-4" : ""}`}
                >
                  <p className="flex items-center gap-1.5 truncate text-sm text-[#6B7280]">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ background: item.color }}
                    />
                    <span className="truncate">{item.label}</span>
                  </p>
                  <p className="mt-2 truncate text-3xl font-semibold leading-none text-[#2A2F3A]">
                    {formatUsageMetric(item.value)}
                  </p>
                </div>
              ))}
            </div>

            <div className="mt-6 h-[280px] rounded-lg bg-[#F7F8FA] px-3 py-4">
              {trendLoading ? (
                <p className="flex h-full items-center justify-center gap-2 text-sm text-[#8B94A3]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t("common.loading")}
                </p>
              ) : chartRows.length === 0 || totalUsage <= 0 ? (
                <p className="flex h-full items-center justify-center text-sm text-[#8B94A3]">
                  {t("tokenPlan.purchased.usage.chartEmpty")}
                </p>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartRows} margin={{ top: 6, right: 18, bottom: 8, left: 8 }}>
                    <CartesianGrid stroke="rgba(14,42,71,0.08)" vertical={false} />
                    <XAxis
                      dataKey="time"
                      minTickGap={26}
                      tick={{ fontSize: 11, fill: "#8B94A3" }}
                      tickFormatter={(value: string) => formatTrendTick(value, usageRange)}
                      tickLine={false}
                      axisLine={false}
                    />
                    <YAxis
                      width={56}
                      tick={{ fontSize: 11, fill: "#8B94A3" }}
                      tickFormatter={(value: number) => formatUsageMetric(value)}
                      tickLine={false}
                      axisLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        background: "white",
                        border: "1px solid #E7E1D7",
                        borderRadius: 8,
                        fontSize: 12,
                        boxShadow: "0 12px 28px rgba(14,42,71,0.12)",
                      }}
                      formatter={(value, name) => [
                        formatUsageNumber(Number(value)),
                        String(name),
                      ]}
                      labelFormatter={(label: string) => formatTrendTooltipLabel(label, locale)}
                    />
                    <Line
                      key={TOKEN_TOTAL_SERIES_KEY}
                      type="monotone"
                      dataKey={TOKEN_TOTAL_SERIES_KEY}
                      name={t("tokenPlan.purchased.usage.tokenTotal")}
                      stroke={PROVIDER_USAGE_COLORS[0]}
                      strokeWidth={2.25}
                      dot={false}
                      activeDot={{ r: 4 }}
                      connectNulls
                    />
                    {lineSeries.map((item, index) => (
                      <Line
                        key={item.model}
                        type="monotone"
                        dataKey={item.model}
                        name={item.model}
                        stroke={PROVIDER_USAGE_COLORS[(index + 1) % PROVIDER_USAGE_COLORS.length]}
                        strokeWidth={2}
                        dot={false}
                        activeDot={{ r: 4 }}
                        connectNulls
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </section>
        </div>
      )}
    </SectionPanel>
  );
}

type TrendChartRow = {
  time: string;
  [model: string]: string | number | null;
};

function buildTrendChartRows(
  allSeries: CodingPlanUsageTrendSeries[],
  visibleSeries: CodingPlanUsageTrendSeries[],
  buckets: string[],
): TrendChartRow[] {
  const rowsByTime = new Map<string, TrendChartRow>(
    buckets.map((time) => [time, { time, [TOKEN_TOTAL_SERIES_KEY]: 0 }]),
  );
  const visibleModels = new Set(visibleSeries.map((item) => item.model));
  for (const item of allSeries) {
    for (const point of item.points) {
      const row = rowsByTime.get(point.time) ?? { time: point.time, [TOKEN_TOTAL_SERIES_KEY]: 0 };
      row[TOKEN_TOTAL_SERIES_KEY] = Number(row[TOKEN_TOTAL_SERIES_KEY] ?? 0) + point.totalTokens;
      if (visibleModels.has(item.model)) {
        row[item.model] = point.totalTokens;
      }
      rowsByTime.set(point.time, row);
    }
  }
  return Array.from(rowsByTime.values()).sort((a, b) => a.time.localeCompare(b.time));
}

function formatTrendTick(value: string, range: ProviderUsageRange) {
  if (range === "day") return value.includes(" ") ? value.slice(11) : value;
  if (range === "last30Days") return value.slice(5);
  return value.includes(" ") ? value.slice(5, 16) : value.slice(5);
}

function formatTrendTooltipLabel(value: string, locale: string) {
  const normalized = value.includes(" ") ? value.replace(" ", "T") : `${value}T00:00`;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return value;
  return value.includes(" ")
    ? new Intl.DateTimeFormat(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }).format(parsed)
    : new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(parsed);
}

function formatUsageRangeText(range: ProviderUsageRange, updatedAt: string | null, locale: string) {
  const end = updatedAt ? new Date(updatedAt) : new Date();
  const safeEnd = Number.isNaN(end.getTime()) ? new Date() : end;
  const start = new Date(safeEnd);
  if (range === "last7Days") start.setDate(safeEnd.getDate() - 6);
  if (range === "last30Days") start.setDate(safeEnd.getDate() - 29);
  const startText = formatUsageRangeDate(start, locale);
  const endText = formatUsageRangeDate(safeEnd, locale);
  return startText === endText ? endText : `${startText} ~ ${endText}`;
}

function formatUsageRangeDate(value: Date, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}

function formatUsageMetric(value: number | null | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "-";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${trimMetric(value / 1_000_000)}M`;
  if (abs >= 1_000) return `${trimMetric(value / 1_000)}K`;
  return Math.round(value).toLocaleString("en-US");
}

function trimMetric(value: number) {
  return value.toFixed(value >= 10 ? 1 : 2).replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1");
}

function formatUsageNumber(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? formatCompactNumber(value) : "-";
}

function UsageCard({
  icon,
  label,
  value,
  hint,
  progress,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint: string;
  progress?: number;
}) {
  return (
    <section className="min-h-[126px] rounded-lg border border-[#E7E1D7] bg-white/60 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[#6B7280]">{label}</p>
          <p className="mt-3 truncate text-2xl font-semibold leading-none text-[#0A0F1A]">{value}</p>
        </div>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[#EEF0F3] text-[#0E2A47]">
          {icon}
        </span>
      </div>
      <p className="mt-2 truncate text-xs text-[#8B94A3]">{hint}</p>
      {progress !== undefined ? (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#EEE8DD]">
          <div className="h-full rounded-full bg-[#0A0F1A]" style={{ width: `${progress}%` }} />
        </div>
      ) : null}
    </section>
  );
}
