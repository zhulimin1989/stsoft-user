import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, CopyCheck, KeyRound, Plus, Power, Trash2 } from "lucide-react";
import { SectionPanel } from "@/components/layout/page-shell";
import { copyToClipboard } from "@/lib/clipboard";
import { formatDateTime } from "@/features/subscription/subscription-utils";
import { ApiKeyCreatedPanel } from "@/features/subscription/components/api-key-created-panel";
import { useTokenPlanApi } from "@/features/subscription/token-plan-api";
import type { ApiKey } from "@ruidong/shared";

interface CodingPlanKeySectionProps {
  /** 套餐对应的 billing productId（用于 TokenPlan 专属 API Key 创建与过滤）。 */
  productId: string;
  /** 当前套餐 entitlement（current-subscription.codingPlanEntitlementId，单一事实源）。 */
  entitlementId: string;
  /** 套餐名，用于默认 key 命名。 */
  planName: string;
}

function shortId(value: string) {
  if (value.length <= 18) return value;
  return `${value.slice(0, 8)}...${value.slice(-6)}`;
}

/**
 * 套餐额度页的「专属 API Key」区块：购买后开 key 的入口。
 * - key 绑定 current-subscription.codingPlanEntitlementId（单一事实源）；
 * - 创建时必须显式传 rateLimitRpm/Tpm/maxTokensPerCall = null —— 限额由套餐配额池承担，
 *   不挂 key 级缺省限流（后端对自营 entitlement 亦做豁免，双保险）；
 * - 同一 entitlement 多把 key 共享套餐配额池（工作区共享语义）。
 */
export function CodingPlanKeySection({ productId, entitlementId, planName }: CodingPlanKeySectionProps) {
  const { t, i18n } = useTranslation();
  const tokenPlanApi = useTokenPlanApi();
  const locale = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en-US" : "zh-CN";
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newPlainKey, setNewPlainKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set());

  const loadKeys = useCallback(async () => {
    if (!tokenPlanApi) {
      setKeys([]);
      return;
    }
    setError(null);
    try {
      const data = await tokenPlanApi.keys.listByEntitlement(entitlementId, productId);
      setKeys(data ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("subscription.quota.keys.loadFailed"));
    }
  }, [productId, entitlementId, t, tokenPlanApi]);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  async function handleCopy(text: string, id: string) {
    // 用公用 copyToClipboard（HTTP/非安全上下文降级 execCommand），成功才显「已复制」，失败明确提示。
    const ok = await copyToClipboard(text);
    if (!ok) {
      alert(t("subscription.quota.keys.copyFailed"));
      return;
    }
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1800);
  }

  async function handleCreateKey() {
    if (!tokenPlanApi || creating) return;
    setCreating(true);
    try {
      const result = await tokenPlanApi.keys.createForEntitlement<{ key: ApiKey; plainKey: string }>(entitlementId, {
        name: t("subscription.quota.keys.defaultName", { plan: planName }),
        productId,
        budgetCents: null,
        // 必须显式传 null：避免后端把 undefined 落成 key 级缺省 RPM，限额全部由套餐配额池承担。
        rateLimitRpm: null,
        rateLimitTpm: null,
        maxTokensPerCall: null,
      });
      const key = {
        ...result.key,
        codingPlanEntitlementId: result.key.codingPlanEntitlementId ?? entitlementId,
      };
      setKeys((prev) => [key, ...prev]);
      setNewPlainKey(result.plainKey);
    } catch (err) {
      alert(err instanceof Error ? err.message : t("subscription.quota.keys.createFailed"));
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleKey(key: ApiKey) {
    if (!tokenPlanApi || togglingIds.has(key.id)) return;
    setTogglingIds((prev) => new Set(prev).add(key.id));
    try {
      const updated = await tokenPlanApi.keys.toggle(key.id, !key.isActive);
      setKeys((prev) => prev.map((item) => (item.id === key.id ? updated : item)));
    } catch (err) {
      alert(err instanceof Error ? err.message : t("subscription.quota.keys.actionFailed"));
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
    if (!confirm(t("subscription.quota.keys.confirmDelete"))) return;
    try {
      await tokenPlanApi.keys.delete(key.id);
      setKeys((prev) => prev.filter((item) => item.id !== key.id));
    } catch (err) {
      alert(err instanceof Error ? err.message : t("subscription.quota.keys.deleteFailed"));
    }
  }

  return (
    <SectionPanel
      title={t("subscription.quota.keys.title")}
      description={t("subscription.quota.keys.description")}
      actions={
        <button type="button" className="api-btn is-on" onClick={handleCreateKey} disabled={creating}>
          <Plus className="h-3.5 w-3.5" />
          {creating ? t("subscription.quota.keys.creating") : t("subscription.quota.keys.create")}
        </button>
      }
    >
      {error ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {error}
        </div>
      ) : null}

      {newPlainKey ? (
        <ApiKeyCreatedPanel
          plainKey={newPlainKey}
          title={t("subscription.quota.keys.createdTitle")}
          description={t("subscription.quota.keys.createdDescription")}
          copyLabel={t("subscription.quota.keys.copyAll")}
          copied={copiedId === "new-key-bundle"}
          onCopy={(bundle) => void handleCopy(bundle, "new-key-bundle")}
        />
      ) : null}

      <div className="overflow-hidden rounded-lg border border-[#E7E1D7] bg-white/45">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b border-[#E7E1D7] bg-[#F8F6F1]/80 text-xs font-semibold text-[#6B7280]">
              <tr>
                <th className="px-4 py-3">{t("subscription.quota.keys.columns.id")}</th>
                <th className="px-4 py-3">{t("subscription.quota.keys.columns.name")}</th>
                <th className="px-4 py-3">{t("subscription.quota.keys.columns.createdAt")}</th>
                <th className="px-4 py-3">{t("subscription.quota.keys.columns.key")}</th>
                <th className="px-4 py-3">{t("subscription.quota.keys.columns.status")}</th>
                <th className="px-4 py-3 text-right">{t("subscription.quota.keys.columns.actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EDE6DA]">
              {keys.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-[#6B7280]">
                    {t("subscription.quota.keys.empty")}
                  </td>
                </tr>
              ) : (
                keys.map((apiKey) => (
                  <tr
                    key={apiKey.id}
                    className={`${apiKey.isActive ? "" : "bg-[#F8F6F1]/55 text-[#8B94A3]"} hover:bg-[#F8F6F1]/70`}
                  >
                    <td className="px-4 py-3 align-top font-mono text-xs text-[#2A2F3A]">{shortId(apiKey.id)}</td>
                    <td className="px-4 py-3 align-top">
                      <div className="flex items-center gap-2">
                        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#EEF0F3] text-[#0E2A47]">
                          <KeyRound className="h-4 w-4" />
                        </span>
                        <span className="font-medium text-[#2A2F3A]">{apiKey.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 align-top text-[#6B7280]">
                      {formatDateTime(apiKey.createdAt, locale, "-")}
                    </td>
                    <td className="px-4 py-3 align-top">
                      <div className="flex items-center gap-2">
                        <code className="rounded-md bg-[#F2F0EA] px-2 py-1 text-xs text-[#2A2F3A]">
                          {apiKey.prefix}...
                        </code>
                        <button
                          type="button"
                          className="rounded-md p-1.5 text-[#6B7280] hover:bg-[#EEF0F3] hover:text-[#0E2A47]"
                          onClick={() => void handleCopy(apiKey.prefix, `prefix-${apiKey.id}`)}
                          title={t("subscription.quota.keys.copyPrefix")}
                        >
                          {copiedId === `prefix-${apiKey.id}` ? (
                            <CopyCheck className="h-3.5 w-3.5" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="px-4 py-3 align-top">
                      <span
                        className={`rounded-md px-2 py-1 text-xs font-semibold ${
                          apiKey.isActive ? "bg-emerald-50 text-emerald-700" : "bg-[#EEF0F3] text-[#6B7280]"
                        }`}
                      >
                        {apiKey.isActive
                          ? t("subscription.quota.keys.active")
                          : t("subscription.quota.keys.inactive")}
                      </span>
                    </td>
                    <td className="px-4 py-3 align-top">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          className="rounded-md border border-[#E0D8CA] bg-white px-2 py-1.5 text-[#2A2F3A] hover:border-[#0E2A47]"
                          onClick={() => handleToggleKey(apiKey)}
                          disabled={togglingIds.has(apiKey.id)}
                          title={
                            apiKey.isActive
                              ? t("subscription.quota.keys.disable")
                              : t("subscription.quota.keys.enable")
                          }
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
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <p className="mt-3 text-xs leading-5 text-[#8B94A3]">{t("subscription.quota.keys.boundaryNote")}</p>
    </SectionPanel>
  );
}
