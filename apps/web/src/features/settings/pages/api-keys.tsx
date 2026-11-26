import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { api } from "@/lib/api-client";
import { currencySymbol, formatCurrencyCents, formatCurrencyDetail } from "@/lib/format";
import { resolveBillingProduct, resolveCurrentPaygProduct } from "@/lib/product-context";
import {
  resolveConfiguredModelDisplayName,
  resolveModelDisplayName,
} from "@/features/models/model-aliases";
import { getPublicApiBaseUrl, getPublicGatewayBaseUrl } from "@/features/auth/auth-config";
import { handleRealnameRequired } from "@/lib/verification";
import {
  buildApiKeyUsageGuideSample,
  type ApiKeyUsageProtocol,
  type ApiKeyUsageShell,
} from "@/features/subscription/api-key-usage-guide";
import type { ApiKey } from "@ruidong/shared";
import {
  Calendar,
  Copy,
  CopyCheck,
  Gauge,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Search,
  SlidersHorizontal,
  TerminalSquare,
  Trash2,
  X,
} from "lucide-react";

interface ModelOption {
  label: string;
  value: string;
  inputPrice?: number;
  outputPrice?: number;
  baseInputPrice?: number;
  baseOutputPrice?: number;
}

type StatusFilter = "all" | "active" | "inactive";
type AccessFilter = "all" | "unrestricted" | "restricted" | "budgeted";
type ApiKeyProvisioningStatus = NonNullable<ApiKey["provisioningStatus"]>;
type BadgeVariant = "default" | "success" | "warning" | "destructive" | "info" | "outline";

const provisioningBadgeVariants: Record<ApiKeyProvisioningStatus, BadgeVariant> = {
  PROVISIONING: "warning",
  ACTIVE: "success",
  SUSPENDED: "default",
  FAILED: "destructive",
  REVOKED: "outline",
};

const provisioningLabelKeys: Record<ApiKeyProvisioningStatus, string> = {
  PROVISIONING: "apiKeys.row.statusProvisioning",
  ACTIVE: "apiKeys.row.statusActive",
  SUSPENDED: "apiKeys.row.statusSuspended",
  FAILED: "apiKeys.row.statusFailed",
  REVOKED: "apiKeys.row.statusRevoked",
};

function resolveProvisioningStatus(apiKey: ApiKey): ApiKeyProvisioningStatus {
  return apiKey.provisioningStatus ?? (apiKey.isActive ? "ACTIVE" : "SUSPENDED");
}

function formatDateTime(value: string | null, locale: string, t: (key: string) => string) {
  if (!value) return t("apiKeys.row.neverUsed");
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatMoney(cents: number | null | undefined, t: (key: string) => string) {
  if (cents === null || cents === undefined) return t("apiKeys.row.unlimited");
  return formatCurrencyCents(cents);
}

function formatUsageMoney(apiKey: ApiKey) {
  const usageAmount =
    typeof apiKey.usageUsd === "number" && Number.isFinite(apiKey.usageUsd)
      ? apiKey.usageUsd
      : (apiKey.usageCents ?? 0) / 100;
  const abs = Math.abs(usageAmount);
  return `${currencySymbol()}${usageAmount.toLocaleString("en-US", {
    minimumFractionDigits: abs > 0 && abs < 0.01 ? 4 : 2,
    maximumFractionDigits: abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6,
  })}`;
}

function formatPricePerM(value: number | null | undefined) {
  if (value === null || value === undefined) return "-";
  return formatCurrencyDetail(value);
}

function parseAmountToCents(value: string) {
  const normalized = value.trim().replace(/,/g, "");
  if (!normalized) return null;
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return Math.round(amount * 100);
}

function centsToAmountInput(cents: number | null | undefined) {
  if (cents === null || cents === undefined) return "";
  return String(cents / 100).replace(/\.0+$/, "");
}

function optionalNumberInput(value: number | null | undefined) {
  return value === null || value === undefined ? "" : String(value);
}

function dateInputFromIso(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

function parseOptionalPositiveInt(value: string, label: string, t: (key: string, options?: Record<string, unknown>) => string) {
  const normalized = value.trim().replace(/,/g, "");
  if (!normalized) return null;
  const parsed = Number(normalized);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(t("apiKeys.errors.positiveInteger", { label }));
  }
  return parsed;
}

function parseIpWhitelist(value: string) {
  const items = value
    .split(/[\s,，]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? Array.from(new Set(items)) : null;
}

function toEndOfDayIso(value: string) {
  if (!value) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day, 23, 59, 59, 999).toISOString();
}

function shortId(value: string) {
  if (value.length <= 14) return value;
  return `${value.slice(0, 8)}...${value.slice(-4)}`;
}

function priceLabel(model: ModelOption, t: (key: string, options?: Record<string, unknown>) => string) {
  if (model.inputPrice === undefined && model.outputPrice === undefined) return t("apiKeys.row.unpriced");
  const input = model.inputPrice !== undefined ? formatPricePerM(model.inputPrice) : "-";
  const output = model.outputPrice !== undefined ? formatPricePerM(model.outputPrice) : "-";
  return t("apiKeys.row.price", { input, output });
}

function apiBaseUrl() {
  // 公网网关 Base URL（运行时下发 → env → 默认，带 /v1）。
  return getPublicApiBaseUrl();
}

function apiKeyBundle(baseUrl: string, key: string) {
  return `Base URL: ${baseUrl}\nAPI Key: ${key}`;
}

export default function ApiKeysPage() {
  const { t, i18n } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [accessFilter, setAccessFilter] = useState<AccessFilter>("all");

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingKey, setEditingKey] = useState<ApiKey | null>(null);
  const [newKeyName, setNewKeyName] = useState("");
  const [creating, setCreating] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [newPlainKey, setNewPlainKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [allowAllModels, setAllowAllModels] = useState(true);
  const [selectedModels, setSelectedModels] = useState<Set<string>>(new Set());
  const [availableModels, setAvailableModels] = useState<ModelOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelKeyword, setModelKeyword] = useState("");
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set());
  const [budgetEnabled, setBudgetEnabled] = useState(false);
  const [budgetAmount, setBudgetAmount] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [ipWhitelistRaw, setIpWhitelistRaw] = useState("");
  const [rateLimitRpm, setRateLimitRpm] = useState("60");
  const [rateLimitTpm, setRateLimitTpm] = useState("");
  const [concurrencyLimit, setConcurrencyLimit] = useState("");
  const [sseConcurrency, setSseConcurrency] = useState("");
  const [maxTokensPerCall, setMaxTokensPerCall] = useState("");
  const [maxMessages, setMaxMessages] = useState("");
  const [usageGuideKey, setUsageGuideKey] = useState<ApiKey | null>(null);
  const [usageGuidePlainKey, setUsageGuidePlainKey] = useState<string | null>(null);
  const [usageGuideLoading, setUsageGuideLoading] = useState(false);
  const [usageGuideError, setUsageGuideError] = useState<string | null>(null);
  const [usageGuideProtocol, setUsageGuideProtocol] = useState<ApiKeyUsageProtocol>("anthropic");
  const [usageGuideShell, setUsageGuideShell] = useState<ApiKeyUsageShell>("posix");
  const baseUrl = useMemo(() => apiBaseUrl(), []);
  const gatewayBaseUrl = useMemo(() => getPublicGatewayBaseUrl(), []);
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";
  const requestedProductId = searchParams.get("productId")?.trim() || "";
  const requestedProductSlug = searchParams.get("productSlug")?.trim() || "";
  const hasRequestedProduct = Boolean(requestedProductId || requestedProductSlug);
  const statusOptions = useMemo<Array<{ label: string; value: StatusFilter }>>(
    () => [
      { label: t("apiKeys.filters.all"), value: "all" },
      { label: t("apiKeys.filters.active"), value: "active" },
      { label: t("apiKeys.filters.inactive"), value: "inactive" },
    ],
    [t],
  );
  const accessOptions = useMemo<Array<{ label: string; value: AccessFilter }>>(
    () => [
      { label: t("apiKeys.filters.allAccess"), value: "all" },
      { label: t("apiKeys.filters.allModels"), value: "unrestricted" },
      { label: t("apiKeys.filters.specificModels"), value: "restricted" },
      { label: t("apiKeys.filters.budgeted"), value: "budgeted" },
    ],
    [t],
  );

  const resolveCreateProduct = useCallback(async () => {
    if (hasRequestedProduct) {
      // 计费分界：通用 API Keys 页只能开按量(PAY_AS_YOU_GO) key；CODING_PLAN 套餐 key 须从套餐页专属区块创建。
      return resolveBillingProduct({
        productId: requestedProductId,
        productSlug: requestedProductSlug,
        billingModes: ["PAY_AS_YOU_GO"],
      });
    }
    return resolveCurrentPaygProduct();
  }, [hasRequestedProduct, requestedProductId, requestedProductSlug]);

  const fetchModels = useCallback(async (): Promise<ModelOption[]> => {
    if (availableModels.length > 0) return availableModels;
    setLoadingModels(true);
    try {
      const product = await resolveCreateProduct();
      const productQuery = product?.id ? `?productId=${encodeURIComponent(product.id)}` : "";
      const data = await api.get<ModelOption[]>(`/api-platform/api-keys/models${productQuery}`);
      const models = (data ?? []).map((model) => ({
        ...model,
        label: resolveConfiguredModelDisplayName(model.value, model.label),
      }));
      setAvailableModels(models);
      return models;
    } catch {
      setAvailableModels([]);
      return [];
    } finally {
      setLoadingModels(false);
    }
  }, [availableModels.length, resolveCreateProduct]);

  const loadKeys = useCallback(async (options: { silent?: boolean } = {}) => {
    const silent = options.silent === true;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const product = await resolveCreateProduct();
      if (!product) {
        throw new Error(t("apiKeys.errors.productNotFound"));
      }
      const data = await api.get<ApiKey[]>(`/api-platform/api-keys?productId=${encodeURIComponent(product.id)}`);
      setKeys(data ?? []);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : t("apiKeys.errors.loadFailed"));
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [resolveCreateProduct, t]);

  useEffect(() => {
    loadKeys();
  }, [loadKeys]);

  useEffect(() => {
    void fetchModels();
  }, [fetchModels]);

  useEffect(() => {
    if (!keys.some((key) => resolveProvisioningStatus(key) === "PROVISIONING")) return;

    const timer = window.setInterval(() => {
      void loadKeys({ silent: true });
    }, 2500);

    return () => window.clearInterval(timer);
  }, [keys, loadKeys]);

  useEffect(() => {
    const createMode = searchParams.get("create");
    if (!createMode) return;

    openCreateModal(createMode === "restricted");

    const next = new URLSearchParams(searchParams);
    next.delete("create");
    setSearchParams(next, { replace: true });
  }, [fetchModels, searchParams, setSearchParams]);

  const filteredKeys = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return keys.filter((key) => {
      if (statusFilter === "active" && !key.isActive) return false;
      if (statusFilter === "inactive" && key.isActive) return false;
      if (accessFilter === "unrestricted" && key.allowedModels !== null) return false;
      if (accessFilter === "restricted" && key.allowedModels === null) return false;
      if (accessFilter === "budgeted" && key.budgetCents === null) return false;
      if (!q) return true;
      return [
        key.name,
        key.id,
        key.prefix,
        ...(key.allowedModels ?? []),
      ].some((item) => item.toLowerCase().includes(q));
    });
  }, [accessFilter, keys, keyword, statusFilter]);

  const filteredModels = useMemo(() => {
    const q = modelKeyword.trim().toLowerCase();
    if (!q) return availableModels;
    return availableModels.filter((model) =>
      [model.label, model.value].some((value) => value.toLowerCase().includes(q)),
    );
  }, [availableModels, modelKeyword]);
  const modelDisplayNameByValue = useMemo(
    () => new Map(availableModels.map((model) => [model.value, model.label])),
    [availableModels],
  );

  function openCreateModal(restricted = false) {
    setEditingKey(null);
    setShowCreateModal(true);
    setNewPlainKey(null);
    setNewKeyName(requestedProductSlug ? `${requestedProductSlug} API Key` : "");
    setAllowAllModels(!restricted);
    setSelectedModels(new Set());
    setModelKeyword("");
    setBudgetEnabled(false);
    setBudgetAmount("");
    setExpiresOn("");
    setIpWhitelistRaw("");
    setRateLimitRpm("60");
    setRateLimitTpm("");
    setConcurrencyLimit("");
    setSseConcurrency("");
    setMaxTokensPerCall("");
    setMaxMessages("");
    if (restricted) fetchModels();
  }

  function openEditModal(apiKey: ApiKey) {
    setEditingKey(apiKey);
    setShowCreateModal(true);
    setNewPlainKey(null);
    setNewKeyName(apiKey.name);
    setAllowAllModels(apiKey.allowedModels === null);
    setSelectedModels(new Set(apiKey.allowedModels ?? []));
    setModelKeyword("");
    setBudgetEnabled(apiKey.budgetCents !== null);
    setBudgetAmount(centsToAmountInput(apiKey.budgetCents));
    setExpiresOn(dateInputFromIso(apiKey.expiresAt));
    setIpWhitelistRaw((apiKey.ipWhitelist ?? []).join(", "));
    setRateLimitRpm(optionalNumberInput(apiKey.rateLimitRpm));
    setRateLimitTpm(optionalNumberInput(apiKey.rateLimitTpm));
    setConcurrencyLimit(optionalNumberInput(apiKey.concurrencyLimit));
    setSseConcurrency(optionalNumberInput(apiKey.sseConcurrency));
    setMaxTokensPerCall(optionalNumberInput(apiKey.maxTokensPerCall));
    setMaxMessages(optionalNumberInput(apiKey.maxMessages));
    if (apiKey.allowedModels !== null) fetchModels();
  }

  function closeKeyModal() {
    if (creating || savingEdit) return;
    setShowCreateModal(false);
    setEditingKey(null);
    setNewPlainKey(null);
  }

  async function copyToClipboard(text: string) {
    try {
      if (window.isSecureContext && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall back below for HTTP/IP test environments where Clipboard API is blocked.
    }

    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      textarea.style.top = "0";
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, textarea.value.length);
      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }

  async function handleCopy(text: string, id: string) {
    const copied = await copyToClipboard(text);
    if (!copied) {
      alert(t("apiKeys.errors.copyFailed"));
      return;
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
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
      alert(t("apiKeys.row.fullKeyUnavailable"));
      return;
    }

    setUsageGuideKey(apiKey);
    setUsageGuidePlainKey(plainKey ?? null);
    setUsageGuideLoading(true);
    setUsageGuideError(null);
    setUsageGuideProtocol("anthropic");
    setUsageGuideShell("posix");
    setCopiedId(null);
    const models = await fetchModels();
    if (models.length === 0) {
      setUsageGuideError(t("apiKeys.usageGuide.modelsUnavailable"));
      setUsageGuideLoading(false);
      return;
    }

    if (plainKey) {
      setUsageGuideLoading(false);
      return;
    }

    try {
      const result = await api.get<{ plainKey: string }>(`/api-platform/api-keys/${encodeURIComponent(apiKey.id)}/reveal`);
      setUsageGuidePlainKey(result.plainKey);
    } catch (err) {
      setUsageGuideError(err instanceof Error ? err.message : t("apiKeys.usageGuide.loadFailed"));
    } finally {
      setUsageGuideLoading(false);
    }
  }

  async function handleCreate() {
    if (!newKeyName.trim() || creating) return;
    if (!allowAllModels && selectedModels.size === 0) {
      alert(t("apiKeys.errors.selectModel"));
      return;
    }

    const budgetCents = budgetEnabled ? parseAmountToCents(budgetAmount) : null;
    if (budgetEnabled && !budgetCents) {
      alert(t("apiKeys.errors.budgetRequired"));
      return;
    }

    let gatewayLimits: {
      expiresAt: string | null;
      ipWhitelist: string[] | null;
      rateLimitRpm: number | null;
      rateLimitTpm: number | null;
      concurrencyLimit: number | null;
      sseConcurrency: number | null;
      maxTokensPerCall: number | null;
      maxMessages: number | null;
      allowTools: boolean;
      allowVision: boolean;
    };
    try {
      gatewayLimits = {
        expiresAt: toEndOfDayIso(expiresOn),
        ipWhitelist: parseIpWhitelist(ipWhitelistRaw),
        rateLimitRpm: parseOptionalPositiveInt(rateLimitRpm, "RPM", t),
        rateLimitTpm: parseOptionalPositiveInt(rateLimitTpm, "TPM", t),
        concurrencyLimit: parseOptionalPositiveInt(concurrencyLimit, t("apiKeys.createModal.summaryConcurrency", { value: "" }).replace(/[:：]\s*$/, ""), t),
        sseConcurrency: parseOptionalPositiveInt(sseConcurrency, "SSE", t),
        maxTokensPerCall: parseOptionalPositiveInt(maxTokensPerCall, t("apiKeys.createModal.maxTokens"), t),
        maxMessages: parseOptionalPositiveInt(maxMessages, t("apiKeys.createModal.maxMessages"), t),
        allowTools: true,
        allowVision: true,
      };
    } catch (err) {
      alert(err instanceof Error ? err.message : t("apiKeys.errors.gatewayInvalid"));
      return;
    }

    setCreating(true);
    try {
      const product = await resolveCreateProduct();
      if (hasRequestedProduct && !product) {
        throw new Error(t("apiKeys.errors.productNotFound"));
      }
      const body: {
        name: string;
        productId?: string;
        allowedModels?: string[];
        budgetCents?: number | null;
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
      } = {
        name: newKeyName.trim(),
        ...(product?.id ? { productId: product.id } : {}),
        budgetCents,
        ...gatewayLimits,
      };
      if (!allowAllModels) {
        body.allowedModels = Array.from(selectedModels);
      }
      const result = await api.post<{ key: ApiKey; plainKey: string }>("/api-platform/api-keys", body);
      setKeys((prev) => [result.key, ...prev]);
      setNewPlainKey(result.plainKey);
    } catch (err) {
      // 服务端兜底实名硬拦（前端 RealnameGate 之外的直调/状态过期场景）→ 跳实名引导页。
      if (handleRealnameRequired(err, window.location.pathname)) return;
      alert(err instanceof Error ? err.message : t("apiKeys.errors.createFailed"));
    } finally {
      setCreating(false);
    }
  }

  async function handleUpdate() {
    const apiKey = editingKey;
    if (!apiKey || !newKeyName.trim() || savingEdit) return;
    if (!allowAllModels && selectedModels.size === 0) {
      alert(t("apiKeys.errors.selectModel"));
      return;
    }

    const budgetCents = budgetEnabled ? parseAmountToCents(budgetAmount) : null;
    if (budgetEnabled && !budgetCents) {
      alert(t("apiKeys.errors.budgetRequired"));
      return;
    }

    let gatewayLimits: {
      expiresAt: string | null;
      ipWhitelist: string[] | null;
      rateLimitRpm: number | null;
      rateLimitTpm: number | null;
      concurrencyLimit: number | null;
      sseConcurrency: number | null;
      maxTokensPerCall: number | null;
      maxMessages: number | null;
      allowTools: boolean;
      allowVision: boolean;
    };
    try {
      gatewayLimits = {
        expiresAt: toEndOfDayIso(expiresOn),
        ipWhitelist: parseIpWhitelist(ipWhitelistRaw),
        rateLimitRpm: parseOptionalPositiveInt(rateLimitRpm, "RPM", t),
        rateLimitTpm: parseOptionalPositiveInt(rateLimitTpm, "TPM", t),
        concurrencyLimit: parseOptionalPositiveInt(concurrencyLimit, t("apiKeys.createModal.summaryConcurrency", { value: "" }).replace(/[:：]\s*$/, ""), t),
        sseConcurrency: parseOptionalPositiveInt(sseConcurrency, "SSE", t),
        maxTokensPerCall: parseOptionalPositiveInt(maxTokensPerCall, t("apiKeys.createModal.maxTokens"), t),
        maxMessages: parseOptionalPositiveInt(maxMessages, t("apiKeys.createModal.maxMessages"), t),
        allowTools: apiKey.allowTools ?? true,
        allowVision: apiKey.allowVision ?? true,
      };
    } catch (err) {
      alert(err instanceof Error ? err.message : t("apiKeys.errors.gatewayInvalid"));
      return;
    }

    setSavingEdit(true);
    try {
      const body = {
        name: newKeyName.trim(),
        allowedModels: allowAllModels ? null : Array.from(selectedModels),
        budgetCents,
        ...gatewayLimits,
      };
      const updated = await api.patch<ApiKey>(`/api-platform/api-keys/${encodeURIComponent(apiKey.id)}`, body);
      setKeys((prev) => prev.map((key) => (key.id === apiKey.id ? updated : key)));
      setShowCreateModal(false);
      setEditingKey(null);
      setNewPlainKey(null);
    } catch (err) {
      alert(err instanceof Error ? err.message : t("apiKeys.errors.updateFailed"));
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDelete(id: string) {
    if (!confirm(t("apiKeys.confirmDelete"))) return;
    try {
      await api.delete(`/api-platform/api-keys/${id}`);
      setKeys((prev) => prev.filter((key) => key.id !== id));
      if (usageGuideKey?.id === id) handleCloseUsageGuide();
      if (editingKey?.id === id) closeKeyModal();
    } catch (err) {
      alert(err instanceof Error ? err.message : t("apiKeys.errors.deleteFailed"));
    }
  }

  async function handleToggle(id: string, isActive: boolean) {
    if (togglingIds.has(id)) return;
    setTogglingIds((prev) => new Set(prev).add(id));
    try {
      const updated = await api.patch<ApiKey>(`/api-platform/api-keys/${id}/toggle`, {
        isActive: !isActive,
      });
      setKeys((prev) => prev.map((key) => (key.id === id ? updated : key)));
      try {
        const product = await resolveCreateProduct();
        if (!product) return;
        const data = await api.get<ApiKey[]>(`/api-platform/api-keys?productId=${encodeURIComponent(product.id)}`);
        setKeys(data ?? []);
      } catch {
        // Keep the successful toggle result if the follow-up reconciliation fails.
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : t("apiKeys.errors.actionFailed"));
    } finally {
      setTogglingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  function renderUsageGuideDialog() {
    const currentUsageGuideKey = usageGuideKey;
    const currentPlainKey = usageGuidePlainKey;
    if (!currentUsageGuideKey) return null;
    const usageGuideKeyId = currentUsageGuideKey.id;

    const protocolModel = availableModels.find((model) =>
      usageGuideProtocol === "anthropic"
        ? model.value.toLowerCase().includes("claude")
        : !model.value.toLowerCase().includes("claude"),
    ) ?? availableModels[0];
    const sample = currentPlainKey && protocolModel
      ? buildApiKeyUsageGuideSample({
          protocol: usageGuideProtocol,
          shell: usageGuideShell,
          plainKey: currentPlainKey,
          gatewayBaseUrl,
          apiBaseUrl: baseUrl,
          modelName: protocolModel.value,
        })
      : null;
    const protocolOptions: Array<{ value: ApiKeyUsageProtocol; label: string }> = [
      { value: "anthropic", label: t("apiKeys.usageGuide.protocols.anthropic") },
      { value: "openai", label: t("apiKeys.usageGuide.protocols.openai") },
    ];
    const shellOptions: Array<{ value: ApiKeyUsageShell; label: string }> = [
      { value: "posix", label: t("apiKeys.usageGuide.shells.posix") },
      { value: "cmd", label: t("apiKeys.usageGuide.shells.cmd") },
      { value: "powershell", label: t("apiKeys.usageGuide.shells.powershell") },
    ];

    function renderInlineCopyButton(value: string, id: string) {
      const copyId = `usage-${usageGuideKeyId}-${id}`;
      const copied = copiedId === copyId;
      return (
        <button
          type="button"
          className="api-btn px-2 py-1 text-xs"
          onClick={() => void handleCopy(value, copyId)}
        >
          {copied ? <CopyCheck className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? t("apiKeys.usageGuide.copied") : t("apiKeys.usageGuide.copy")}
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
          aria-labelledby="api-key-usage-guide-title"
        >
          <div className="flex items-start justify-between gap-4 border-b border-[#E7E1D7] px-5 py-4">
            <div>
              <h2 id="api-key-usage-guide-title" className="text-base font-semibold text-[#0A0F1A]">
                {t("apiKeys.usageGuide.title")}
              </h2>
              <p className="mt-1 text-xs leading-5 text-[#6B7280]">
                {t("apiKeys.usageGuide.description")}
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
                {t("apiKeys.usageGuide.loading")}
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

                {renderCodeBlock(t("apiKeys.usageGuide.sections.env"), sample.envCommand, `env-${usageGuideProtocol}-${usageGuideShell}`)}
                {renderCodeBlock(t("apiKeys.usageGuide.sections.curl"), sample.curlCommand, `curl-${usageGuideProtocol}`)}

                <p className="text-xs leading-5 text-[#8B94A3]">
                  {t("apiKeys.usageGuide.securityNote")}
                </p>
              </>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <ConsolePage title={t("apiKeys.title")} description={t("apiKeys.loadingDescription")}>
        <SectionPanel>
          <p className="py-10 text-center text-sm text-[#6B7280]">{t("common.loading")}</p>
        </SectionPanel>
      </ConsolePage>
    );
  }

  return (
    <ConsolePage
      title={t("apiKeys.title")}
      description={t("apiKeys.description")}
      actions={
        <button type="button" onClick={() => openCreateModal()} className="api-btn is-on">
          <Plus className="h-4 w-4" />
          {t("apiKeys.actions.create")}
        </button>
      }
    >

      <SectionPanel
        title={t("apiKeys.listTitle")}
        actions={
          <button type="button" className="api-btn" onClick={() => void loadKeys()}>
            <RefreshCw className="h-3.5 w-3.5" />
            {t("apiKeys.actions.refresh")}
          </button>
        }
      >
        <div className="mb-3 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative w-full lg:max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8B94A3]" />
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder={t("apiKeys.searchPlaceholder")}
              className="h-9 w-full rounded-lg border border-[#E0D8CA] bg-white/75 pl-9 pr-3 text-sm text-[#2A2F3A] outline-none transition focus:border-[#0E2A47] focus:ring-2 focus:ring-[#0E2A47]/10"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <SegmentedControl options={statusOptions} value={statusFilter} onChange={setStatusFilter} />
            <SegmentedControl options={accessOptions} value={accessFilter} onChange={setAccessFilter} />
          </div>
        </div>

        {error ? (
          <div className="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/45">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1240px] text-left text-sm">
                <thead className="border-b border-[#E7E1D7] bg-[#F8F6F1]/80 text-xs font-semibold text-[#6B7280]">
                  <tr>
                    <th className="px-4 py-3">{t("apiKeys.columns.name")}</th>
                    <th className="px-4 py-3">{t("apiKeys.columns.key")}</th>
                    <th className="px-4 py-3">{t("apiKeys.columns.models")}</th>
                    <th className="px-4 py-3">{t("apiKeys.columns.budget")}</th>
                    <th className="px-4 py-3">{t("apiKeys.columns.limits")}</th>
                    <th className="px-4 py-3">{t("apiKeys.columns.lastUsed")}</th>
                    <th className="px-4 py-3">{t("apiKeys.columns.status")}</th>
                    <th className="px-4 py-3 text-right">{t("apiKeys.columns.actions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDE6DA]">
                  {filteredKeys.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-sm text-[#6B7280]">
                        {keys.length === 0 ? t("apiKeys.empty.noKeys") : t("apiKeys.empty.noMatch")}
                      </td>
                    </tr>
                  ) : (
                    filteredKeys.map((apiKey) => (
                      <ApiKeyRow
                        key={apiKey.id}
                        apiKey={apiKey}
                        copied={copiedId === `prefix-${apiKey.id}`}
                        isToggling={togglingIds.has(apiKey.id)}
                        isUsageOpening={usageGuideLoading && usageGuideKey?.id === apiKey.id}
                        modelDisplayNameByValue={modelDisplayNameByValue}
                        onCopy={() => void handleCopy(apiKey.prefix, `prefix-${apiKey.id}`)}
                        onUse={() => void handleOpenUsageGuide(apiKey)}
                        onEdit={() => openEditModal(apiKey)}
                        onToggle={() => handleToggle(apiKey.id, apiKey.isActive)}
                        onDelete={() => handleDelete(apiKey.id)}
                        locale={locale}
                      />
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </SectionPanel>

      {renderUsageGuideDialog()}

      {showCreateModal ? (
        <div className="fixed inset-0 z-[240] flex items-center justify-center bg-[#0A0F1A]/45 px-4 py-4">
          <div className="flex max-h-[calc(100svh-2rem)] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#E7E1D7] bg-[#FCFAF6] shadow-2xl">
            {newPlainKey && !editingKey ? (
              <div className="p-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-[#0E2A47]">{t("apiKeys.createModal.createdTitle")}</h2>
                    <p className="mt-1 text-xs leading-5 text-[#6B7280]">{t("apiKeys.createModal.createdDescription")}</p>
                  </div>
                  <Button variant="ghost" size="icon-sm" onClick={closeKeyModal}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>

                <div className="mt-4 rounded-lg border border-[#D6CBB9] bg-white/75 p-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-xs font-semibold text-[#0E2A47]">{t("apiKeys.createModal.connectionInfo")}</p>
                      <p className="mt-1 text-xs text-[#6B7280]">{t("apiKeys.createModal.connectionDescription")}</p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleCopy(apiKeyBundle(baseUrl, newPlainKey), "new-key-bundle")}
                    >
                      {copiedId === "new-key-bundle" ? <CopyCheck className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                      {t("apiKeys.createModal.copyAll")}
                    </Button>
                  </div>

                  <div className="mt-3 space-y-2">
                    <div className="rounded-lg border border-[#E7E1D7] bg-[#FCFAF6] px-3 py-2">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[#6B7280]">Base URL</span>
                        <Button variant="ghost" size="icon-xs" onClick={() => void handleCopy(baseUrl, "new-key-base-url")} title={t("apiKeys.createModal.copyBaseUrl")}>
                          {copiedId === "new-key-base-url" ? <CopyCheck className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        </Button>
                      </div>
                      <code className="block break-all text-sm leading-6 text-[#0A0F1A]">{baseUrl}</code>
                    </div>

                    <div className="rounded-lg border border-[#E7E1D7] bg-[#FCFAF6] px-3 py-2">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[#6B7280]">API Key</span>
                        <Button variant="ghost" size="icon-xs" onClick={() => void handleCopy(newPlainKey, "new-key")} title={t("apiKeys.createModal.copyApiKey")}>
                          {copiedId === "new-key" ? <CopyCheck className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        </Button>
                      </div>
                      <code className="block break-all text-sm leading-6 text-[#0A0F1A]">{newPlainKey}</code>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex justify-end">
                  <Button onClick={closeKeyModal}>
                    {t("apiKeys.createModal.saved")}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[#E7E1D7] px-5 py-4">
                  <div>
                    <h2 className="text-base font-semibold text-[#0E2A47]">
                      {editingKey ? t("apiKeys.createModal.editTitle") : t("apiKeys.createModal.title")}
                    </h2>
                    <p className="mt-1 text-xs leading-5 text-[#6B7280]">
                      {editingKey ? t("apiKeys.createModal.editDescription") : t("apiKeys.createModal.description")}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon-sm" onClick={closeKeyModal}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>

                <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
                  <section className="space-y-4">
                    <div className="text-xs font-semibold text-[#2A2F3A]">{t("apiKeys.createModal.basicInfo")}</div>
                    <label className="block">
                      <span className="text-xs font-semibold text-[#2A2F3A]">{t("apiKeys.createModal.keyName")}</span>
                      <input
                        value={newKeyName}
                        onChange={(event) => setNewKeyName(event.target.value)}
                        placeholder={t("apiKeys.createModal.keyPlaceholder")}
                        className="mt-2 h-9 w-full rounded-lg border border-[#E0D8CA] bg-white px-3 text-sm outline-none transition focus:border-[#0E2A47] focus:ring-2 focus:ring-[#0E2A47]/10"
                        autoFocus
                      />
                    </label>

                    <div>
                      <div className="text-xs font-semibold text-[#2A2F3A]">{t("apiKeys.createModal.budgetLimit")}</div>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setBudgetEnabled(false)}
                          className={`rounded-lg border px-3 py-2 text-left text-sm transition ${
                            !budgetEnabled
                              ? "border-[#0E2A47] bg-[#0E2A47] text-white"
                              : "border-[#E0D8CA] bg-white/65 text-[#2A2F3A]"
                          }`}
                        >
                          {t("apiKeys.createModal.noBudget")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setBudgetEnabled(true)}
                          className={`rounded-lg border px-3 py-2 text-left text-sm transition ${
                            budgetEnabled
                              ? "border-[#0E2A47] bg-[#0E2A47] text-white"
                              : "border-[#E0D8CA] bg-white/65 text-[#2A2F3A]"
                          }`}
                        >
                          {t("apiKeys.createModal.setBudget")}
                        </button>
                      </div>
                      {budgetEnabled ? (
                        <div className="mt-2">
                          <div className="relative">
                            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[#8B94A3]">
                              {currencySymbol()}
                            </span>
                            <input
                              value={budgetAmount}
                              onChange={(event) => setBudgetAmount(event.target.value)}
                              placeholder={t("apiKeys.createModal.budgetPlaceholder")}
                              inputMode="decimal"
                              className="h-9 w-full rounded-lg border border-[#E0D8CA] bg-white pl-12 pr-3 text-sm outline-none transition focus:border-[#0E2A47] focus:ring-2 focus:ring-[#0E2A47]/10"
                            />
                          </div>
                          <p className="mt-1 text-xs leading-5 text-[#6B7280]">{t("apiKeys.createModal.budgetHelp")}</p>
                        </div>
                      ) : null}
                    </div>

                    <label className="block">
                      <span className="flex items-center gap-1.5 text-xs font-semibold text-[#2A2F3A]">
                        <Calendar className="h-3.5 w-3.5 text-[#8B94A3]" />
                        {t("apiKeys.createModal.expiryDate")}
                      </span>
                      <input
                        type="date"
                        value={expiresOn}
                        onChange={(event) => setExpiresOn(event.target.value)}
                        className="mt-2 h-9 w-full rounded-lg border border-[#E0D8CA] bg-white px-3 text-sm outline-none transition focus:border-[#0E2A47] focus:ring-2 focus:ring-[#0E2A47]/10"
                      />
                      <p className="mt-1 text-xs leading-5 text-[#6B7280]">{t("apiKeys.createModal.expiryHelp")}</p>
                    </label>

                  </section>

                  <section className="space-y-3 border-t border-[#E7E1D7] pt-5">
                    <div className="text-xs font-semibold text-[#2A2F3A]">{t("apiKeys.createModal.modelAccess")}</div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setAllowAllModels(true)}
                        className={`rounded-lg border px-3 py-2 text-left text-sm transition ${
                          allowAllModels
                            ? "border-[#0E2A47] bg-[#0E2A47] text-white"
                            : "border-[#E0D8CA] bg-white/65 text-[#2A2F3A]"
                        }`}
                        >
                        {t("apiKeys.createModal.allModels")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAllowAllModels(false);
                          fetchModels();
                        }}
                        className={`rounded-lg border px-3 py-2 text-left text-sm transition ${
                          !allowAllModels
                            ? "border-[#0E2A47] bg-[#0E2A47] text-white"
                            : "border-[#E0D8CA] bg-white/65 text-[#2A2F3A]"
                        }`}
                        >
                        {t("apiKeys.createModal.specificModels")}
                      </button>
                    </div>

                    {!allowAllModels ? (
                      <div className="rounded-lg border border-[#E7E1D7] bg-white/55 p-3">
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8B94A3]" />
                          <input
                            value={modelKeyword}
                            onChange={(event) => setModelKeyword(event.target.value)}
                            placeholder={t("apiKeys.createModal.searchModels")}
                            className="h-8 w-full rounded-lg border border-[#E0D8CA] bg-white pl-9 pr-3 text-sm outline-none"
                          />
                        </div>
                        <div className="mt-3 max-h-60 space-y-2 overflow-y-auto pr-1">
                          {loadingModels ? (
                            <p className="py-5 text-center text-sm text-[#6B7280]">{t("apiKeys.createModal.loadingModels")}</p>
                          ) : filteredModels.length === 0 ? (
                            <p className="py-5 text-center text-sm text-[#6B7280]">{t("apiKeys.empty.noModels")}</p>
                          ) : (
                            filteredModels.map((model) => {
                              const checked = selectedModels.has(model.value);
                              return (
                                <label
                                  key={model.value}
                                  className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 transition ${
                                    checked ? "border-[#0E2A47] bg-[#EFF5FA]" : "border-[#E7E1D7] bg-white/70"
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(event) => {
                                      setSelectedModels((prev) => {
                                        const next = new Set(prev);
                                        if (event.target.checked) next.add(model.value);
                                        else next.delete(model.value);
                                        return next;
                                      });
                                    }}
                                    className="mt-1 h-4 w-4"
                                  />
                                  <span className="min-w-0">
                                    <span className="block truncate text-sm font-medium text-[#2A2F3A]">{model.label}</span>
                                    <span className="block text-xs leading-5 text-[#6B7280]">{priceLabel(model, t)}</span>
                                  </span>
                                </label>
                              );
                            })
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-[#E7E1D7] bg-white/55 px-3 py-3 text-sm leading-6 text-[#6B7280]">
                        {t("apiKeys.createModal.allModelsHelp")}
                      </div>
                    )}
                  </section>

                  <section className="space-y-3 border-t border-[#E7E1D7] pt-5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#2A2F3A]">
                      <Gauge className="h-4 w-4 text-[#0E2A47]" />
                      {t("apiKeys.createModal.rateLimits")}
                    </div>
                    <div className="space-y-3">
                      <LimitInput label="RPM" value={rateLimitRpm} onChange={setRateLimitRpm} placeholder="60" />
                      <LimitInput label="TPM" value={rateLimitTpm} onChange={setRateLimitTpm} placeholder={t("apiKeys.createModal.noLimit")} />
                      <LimitInput label={t("apiKeys.createModal.summaryConcurrency", { value: "" }).replace(/[:：]\s*$/, "")} value={concurrencyLimit} onChange={setConcurrencyLimit} placeholder={t("apiKeys.createModal.noLimit")} />
                      <LimitInput label="SSE" value={sseConcurrency} onChange={setSseConcurrency} placeholder={t("apiKeys.createModal.noLimit")} />
                    </div>
                    <p className="text-xs leading-5 text-[#6B7280]">{t("apiKeys.createModal.rpmHelp")}</p>
                  </section>

                  <section className="space-y-3 border-t border-[#E7E1D7] pt-5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#2A2F3A]">
                      <SlidersHorizontal className="h-4 w-4 text-[#0E2A47]" />
                      {t("apiKeys.createModal.guardrails")}
                    </div>
                    <div className="space-y-3">
                      <LimitInput label={t("apiKeys.createModal.maxTokens")} value={maxTokensPerCall} onChange={setMaxTokensPerCall} placeholder={t("apiKeys.createModal.noLimit")} />
                      <LimitInput label={t("apiKeys.createModal.maxMessages")} value={maxMessages} onChange={setMaxMessages} placeholder={t("apiKeys.createModal.noLimit")} />
                    </div>
                  </section>
                </div>

                <div className="flex shrink-0 flex-col gap-3 border-t border-[#E7E1D7] bg-[#FCFAF6] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="min-w-0 text-xs leading-5 text-[#6B7280]">
                    {allowAllModels ? t("apiKeys.createModal.summaryAllModels") : t("apiKeys.createModal.summarySelectedModels", { count: selectedModels.size })}
                    {" · "}
                    {budgetEnabled ? t("apiKeys.createModal.summaryBudget", { value: formatMoney(parseAmountToCents(budgetAmount) ?? 0, t) }) : t("apiKeys.createModal.summaryNoBudget")}
                    {" · "}
                    {rateLimitRpm.trim() ? t("apiKeys.createModal.summaryRpm", { value: rateLimitRpm.trim() }) : t("apiKeys.createModal.summaryNoRpm")}
                    {concurrencyLimit.trim() ? ` · ${t("apiKeys.createModal.summaryConcurrency", { value: concurrencyLimit.trim() })}` : ""}
                  </p>
                  <div className="flex shrink-0 gap-2">
                    <Button variant="outline" onClick={closeKeyModal}>
                      {t("common.cancel")}
                    </Button>
                    <Button
                      onClick={editingKey ? handleUpdate : handleCreate}
                      disabled={creating || savingEdit || !newKeyName.trim()}
                    >
                      {editingKey
                        ? savingEdit
                          ? t("apiKeys.createModal.saving")
                          : t("common.save")
                        : creating
                          ? t("apiKeys.createModal.creating")
                          : t("apiKeys.createModal.create")}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </ConsolePage>
  );
}

function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ label: string; value: T }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex rounded-lg border border-[#E0D8CA] bg-white/70 p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={`h-7 rounded-md px-2.5 text-xs font-medium transition ${
            value === option.value ? "bg-[#0E2A47] text-white shadow-sm" : "text-[#6B7280] hover:text-[#2A2F3A]"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function LimitInput({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-[#6B7280]">{label}</span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        inputMode="numeric"
        className="mt-1.5 h-9 w-full rounded-lg border border-[#E0D8CA] bg-white px-3 text-sm text-[#2A2F3A] outline-none transition focus:border-[#0E2A47] focus:ring-2 focus:ring-[#0E2A47]/10"
      />
    </label>
  );
}

function ApiKeyRow({
  apiKey,
  copied,
  isToggling,
  isUsageOpening,
  modelDisplayNameByValue,
  onCopy,
  onUse,
  onEdit,
  onToggle,
  onDelete,
  locale,
}: {
  apiKey: ApiKey;
  copied: boolean;
  isToggling: boolean;
  isUsageOpening: boolean;
  modelDisplayNameByValue: ReadonlyMap<string, string>;
  onCopy: () => void;
  onUse: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
  locale: string;
}) {
  const { t } = useTranslation();
  const usageUsd =
    typeof apiKey.usageUsd === "number" && Number.isFinite(apiKey.usageUsd)
      ? apiKey.usageUsd
      : (apiKey.usageCents ?? 0) / 100;
  const budgetPercent = apiKey.budgetCents
    ? Math.min(100, Math.round((usageUsd / (apiKey.budgetCents / 100)) * 100))
    : null;
  const exhausted = budgetPercent !== null && budgetPercent >= 100;
  const provisioningStatus = resolveProvisioningStatus(apiKey);
  const actionDisabled = isToggling || provisioningStatus === "PROVISIONING";
  const canReveal = apiKey.canReveal !== false;

  return (
    <tr className={`${apiKey.isActive ? "" : "bg-[#F8F6F1]/55 text-[#8B94A3]"} transition hover:bg-[#F8F6F1]/70`}>
      <td className="px-4 py-3 align-top">
        <div className="flex items-start gap-2">
          <div className="mt-0.5 flex h-7 w-7 items-center justify-center rounded-lg bg-[#EEF0F3] text-[#0E2A47]">
            <KeyRound className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="truncate font-medium text-[#2A2F3A]">{apiKey.name}</p>
            <p className="mt-1 text-xs text-[#8B94A3]">
              {t("apiKeys.row.createdAt", { date: formatDateTime(apiKey.createdAt, locale, t) })}
            </p>
          </div>
        </div>
      </td>
      <td className="px-4 py-3 align-top">
        <div className="flex items-center gap-2">
          <code className="rounded-md bg-[#F2F0EA] px-2 py-1 text-xs text-[#2A2F3A]">{apiKey.prefix}••••</code>
          <Button variant="ghost" size="icon-xs" onClick={onCopy} title={t("apiKeys.row.copyPrefix")}>
            {copied ? <CopyCheck className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </Button>
        </div>
        <p className="mt-1 text-xs text-[#8B94A3]">ID {shortId(apiKey.id)}</p>
      </td>
      <td className="px-4 py-3 align-top">
        {apiKey.allowedModels === null ? (
          <Badge variant="info">{t("apiKeys.filters.allModels")}</Badge>
        ) : (
          <div className="flex max-w-[260px] flex-wrap gap-1">
            {apiKey.allowedModels.slice(0, 3).map((model) => (
              <Badge key={model} variant="outline" className="max-w-[160px] truncate">
                {modelDisplayNameByValue.get(model) ?? resolveModelDisplayName(model)}
              </Badge>
            ))}
            {apiKey.allowedModels.length > 3 ? (
              <Badge variant="default">+{apiKey.allowedModels.length - 3}</Badge>
            ) : null}
          </div>
        )}
      </td>
      <td className="px-4 py-3 align-top">
        <div className="min-w-[180px]">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-[#6B7280]">
              {formatUsageMoney(apiKey)} / {formatMoney(apiKey.budgetCents, t)}
            </span>
            {exhausted ? <Badge variant="destructive">{t("apiKeys.row.exhausted")}</Badge> : null}
          </div>
          {budgetPercent !== null ? (
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#EEE8DD]">
              <div
                className={`h-full rounded-full ${exhausted ? "bg-red-500" : "bg-[#0E2A47]"}`}
                style={{ width: `${budgetPercent}%` }}
              />
            </div>
          ) : (
            <p className="mt-1 text-xs text-[#8B94A3]">{t("apiKeys.row.noBudgetBlock")}</p>
          )}
        </div>
      </td>
      <td className="px-4 py-3 align-top">
        <GatewayLimitSummary apiKey={apiKey} locale={locale} />
      </td>
      <td className="px-4 py-3 align-top text-[#6B7280]">{formatDateTime(apiKey.lastUsedAt, locale, t)}</td>
      <td className="px-4 py-3 align-top">
        <div className="max-w-[200px] space-y-1">
          <Badge variant={provisioningBadgeVariants[provisioningStatus]}>
            {t(provisioningLabelKeys[provisioningStatus])}
          </Badge>
          {apiKey.provisioningError ? (
            <p className="break-words text-xs leading-4 text-red-600">{apiKey.provisioningError}</p>
          ) : null}
        </div>
      </td>
      <td className="min-w-[360px] px-4 py-3 align-top">
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={onUse}
            disabled={!canReveal || isUsageOpening || provisioningStatus === "PROVISIONING"}
            title={canReveal ? t("apiKeys.row.useKey") : t("apiKeys.row.fullKeyUnavailable")}
          >
            {isUsageOpening ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <TerminalSquare className="h-3.5 w-3.5" />
            )}
            {t("apiKeys.row.useKey")}
          </Button>
          <Button variant="outline" size="sm" onClick={onEdit} disabled={actionDisabled}>
            <Pencil className="h-3.5 w-3.5" />
            {t("common.edit")}
          </Button>
          <Button variant="outline" size="sm" onClick={onToggle} disabled={actionDisabled}>
            {isToggling ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Power className="h-3.5 w-3.5" />}
            {apiKey.isActive ? t("apiKeys.row.disable") : t("apiKeys.row.enable")}
          </Button>
          <Button variant="destructive" size="sm" onClick={onDelete} disabled={actionDisabled}>
            <Trash2 className="h-3.5 w-3.5" />
            {t("apiKeys.row.delete")}
          </Button>
        </div>
      </td>
    </tr>
  );
}

function GatewayLimitSummary({ apiKey, locale }: { apiKey: ApiKey; locale: string }) {
  const { t } = useTranslation();
  const items = [
    apiKey.rateLimitRpm ? `RPM ${apiKey.rateLimitRpm}` : null,
    apiKey.rateLimitTpm ? `TPM ${apiKey.rateLimitTpm}` : null,
    apiKey.concurrencyLimit ? t("apiKeys.row.gateway.concurrency", { value: apiKey.concurrencyLimit }) : null,
    apiKey.sseConcurrency ? t("apiKeys.row.gateway.stream", { value: apiKey.sseConcurrency }) : null,
    apiKey.maxTokensPerCall ? t("apiKeys.row.gateway.tokens", { value: apiKey.maxTokensPerCall }) : null,
    apiKey.expiresAt ? t("apiKeys.row.gateway.expires", { date: new Date(apiKey.expiresAt).toLocaleDateString(locale) }) : null,
    apiKey.ipWhitelist?.length ? t("apiKeys.row.gateway.ip", { count: apiKey.ipWhitelist.length }) : null,
    apiKey.allowTools === false ? t("apiKeys.row.gateway.disableTools") : null,
    apiKey.allowVision === false ? t("apiKeys.row.gateway.disableVision") : null,
  ].filter(Boolean) as string[];

  if (items.length === 0) {
    return <span className="text-xs text-[#8B94A3]">{t("apiKeys.row.defaultLimits")}</span>;
  }

  return (
    <div className="flex max-w-[240px] flex-wrap gap-1">
      {items.slice(0, 5).map((item) => (
        <Badge key={item} variant="outline" className="max-w-[150px] truncate">
          {item}
        </Badge>
      ))}
      {items.length > 5 ? <Badge variant="default">+{items.length - 5}</Badge> : null}
    </div>
  );
}
