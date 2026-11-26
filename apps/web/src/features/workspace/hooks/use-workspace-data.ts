import { useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import type {
  ApiKeyPreview,
  BalanceData,
  RechargePack,
  RecentCall,
  UsageRange,
  WorkspaceData,
} from "../types";
import {
  aggregateApiUsageStats,
  fetchApiUsageItemsForRange,
  getApiUsageTotalTokens,
  type ApiUsageItem,
} from "../api-usage";

const FIELDS = ["balance", "stats", "keys", "recentCalls"] as const;

const DEFAULT_RECHARGE_PACKS: RechargePack[] = [
  { amountCents: 1000 },
  { amountCents: 5000, recommended: true },
  { amountCents: 20000 },
];

function toRecentCalls(
  items: ApiUsageItem[],
  keys: ApiKeyPreview[],
): RecentCall[] {
  const keyName = new Map(keys.map((k) => [k.id, k.name]));
  return items.slice(0, 5).map((item) => ({
    id: item.id,
    timestamp: item.createdAt,
    keyName: item.apiKeyId
      ? keyName.get(item.apiKeyId) ?? `API Key ${item.apiKeyId.slice(0, 8)}`
      : "API Key",
    model: item.model ?? "-",
    totalTokens: getApiUsageTotalTokens(item),
    status: "success" as const,
  }));
}

export function useWorkspaceData(range: UsageRange = "30d"): WorkspaceData {
  const [data, setData] = useState<WorkspaceData>({
    balance: null,
    stats: null,
    keys: [],
    packs: DEFAULT_RECHARGE_PACKS,
    recentCalls: [],
    loading: true,
    errors: {
      balance: false,
      stats: false,
      keys: false,
      recentCalls: false,
    },
  });

  useEffect(() => {
    let active = true;
    (async () => {
      const [balanceR, usageR, keysR] = await Promise.allSettled([
        api.get<BalanceData>("/billing/balance"),
        fetchApiUsageItemsForRange(range, { maxPages: 20 }),
        api.get<ApiKeyPreview[]>("/apikeys?limit=3&includeSpend=false"),
      ]);
      if (!active) return;

      // I-2: dev-time visibility for failed APIs（生产环境 noop）
      if (import.meta.env.DEV) {
        [balanceR, usageR, keysR].forEach((r, i) => {
          if (r.status === "rejected") {
            console.warn(`[useWorkspaceData] ${FIELDS[i]} failed:`, r.reason);
          }
        });
      }

      const keys = keysR.status === "fulfilled" ? keysR.value : [];
      const usageItems = usageR.status === "fulfilled" ? usageR.value : [];
      setData({
        balance: balanceR.status === "fulfilled" ? balanceR.value : null,
        stats: usageR.status === "fulfilled" ? aggregateApiUsageStats(usageItems) : null,
        keys,
        packs: DEFAULT_RECHARGE_PACKS,
        recentCalls: usageR.status === "fulfilled" ? toRecentCalls(usageItems, keys) : [],
        loading: false,
        errors: {
          balance: balanceR.status === "rejected",
          stats: usageR.status === "rejected",
          keys: keysR.status === "rejected",
          recentCalls: usageR.status === "rejected",
        },
      });
    })();
    return () => {
      active = false;
    };
  }, [range]);

  return data;
}
