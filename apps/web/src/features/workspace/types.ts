export type UsageRange = "7d" | "30d" | "90d";

export interface BalanceData {
  balanceCents: number;       // 总额度
  rechargedCents?: number;    // 购买额度（后端 Task 6 未实施前可缺）
  giftedCents?: number;       // 赠送额度（同上）
  accountBalanceCents?: number;
  accountAvailableBalanceCents?: number;
  billingAccountType?: string;
  creditLimitCents?: number;
  creditUsedCents?: number;
  creditRemainingCents?: number;
  creditStatus?: string | null;
  creditTermsDays?: number | null;
  creditExpiresAt?: string | null;
}

export interface UsageStats {
  totalTokens: number;
  totalCostCents: number;
  totalCostUsd?: number;
  totalRequests: number;
  dailyUsage: { date: string; tokens: number; cost: number }[];
  modelUsage: { model: string; tokens: number }[];
}

export interface ApiKeyPreview {
  id: string;
  name: string;
  prefix: string;        // sk-...xxxx 尾 4 位
  lastUsedAt: string | null;
  createdAt: string;
}

export interface RechargePack {
  amountCents: number;
  recommended?: boolean;
}

export interface RecentCall {
  id: string;
  timestamp: string;
  keyName: string;
  model: string;
  totalTokens: number;
  status: "success" | "error";
}

export interface WorkspaceData {
  balance: BalanceData | null;
  stats: UsageStats | null;
  keys: ApiKeyPreview[];
  packs: RechargePack[];
  recentCalls: RecentCall[];
  loading: boolean;
  errors: Record<"balance" | "stats" | "keys" | "recentCalls", boolean>;
}
