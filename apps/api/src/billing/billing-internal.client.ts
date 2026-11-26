import {
  BadGatewayException,
  HttpException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

type QueryValue = string | number | boolean | undefined | null;
type QueryParams = Record<string, QueryValue>;
const DEFAULT_BILLING_INTERNAL_API_VERSION = '2026-05-16';
const BILLING_INTERNAL_API_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_INTERNAL_REQUEST_TIMEOUT_MS = 10_000;

export type BillingUserSnapshot = {
  id?: string;
  email?: string | null;
  phone?: string | null;
  nickname?: string | null;
  isActive?: boolean | null;
  sourceUpdatedAt?: string | Date | null;
  deletedAt?: string | Date | null;
};

export type BillingProduct = {
  id: string;
  name: string;
  slug: string;
  billingMode: 'SUBSCRIPTION' | 'PAY_AS_YOU_GO' | 'CODING_PLAN' | string;
  isActive?: boolean;
};

export type BillingWorkspaceMirrorRequest = {
  user: BillingUserSnapshot & { id: string };
  tenant: {
    id: string;
    name: string;
    slug?: string | null;
    type?: string | null;
    status?: string | null;
    ownerUserId?: string | null;
  };
  membership: {
    userId: string;
    role?: string | null;
    status?: string | null;
  };
};

export type BillingEnterpriseOwnerTransferRequest = {
  tenantId: string;
  previousOwnerUserId: string;
  newOwner: BillingUserSnapshot & { id: string };
};

export type BillingApiKeyMirrorRequest = {
  id: string;
  userId: string;
  tenantId: string;
  productId?: string | null;
  productSlug?: string | null;
  codingPlanEntitlementId?: string | null;
  name: string;
  prefix: string;
  keyHash: string;
  isActive: boolean;
  allowedModels?: string | null;
  budgetUsd?: string | number | null;
  expiresAt?: string | Date | null;
  ipWhitelist?: string | string[] | null;
  rateLimitRpm?: number | null;
  rateLimitTpm?: number | null;
  concurrencyLimit?: number | null;
  sseConcurrency?: number | null;
  maxTokensPerCall?: number | null;
  maxMessages?: number | null;
  allowTools?: boolean | null;
  allowVision?: boolean | null;
  sourceUpdatedAt?: string | Date | null;
  lastUsedAt?: string | Date | null;
  deletedAt?: string | Date | null;
};

export type BillingApiKeyMirrorSummary = {
  id: string;
  userId: string;
  tenantId: string;
  productId?: string | null;
  codingPlanEntitlementId?: string | null;
  productName?: string | null;
  productSlug?: string | null;
  productBillingMode?: string | null;
  name?: string;
  prefix?: string;
  isActive?: boolean;
  provisioningStatus?: 'PROVISIONING' | 'ACTIVE' | 'SUSPENDED' | 'FAILED' | 'REVOKED' | string;
  provisioningError?: string | null;
  allowedModels?: string[] | null;
  budgetCents?: number | null;
  usageCents?: number;
  budgetUsd?: number | null;
  usageUsd?: number;
  expiresAt?: string | null;
  ipWhitelist?: string[] | null;
  rateLimitRpm?: number | null;
  rateLimitTpm?: number | null;
  concurrencyLimit?: number | null;
  sseConcurrency?: number | null;
  maxTokensPerCall?: number | null;
  maxMessages?: number | null;
  allowTools?: boolean | null;
  allowVision?: boolean | null;
  lastUsedAt?: string | null;
  createdAt?: string;
  deletedAt?: string | null;
};

export type BillingCodingPlanEntitlementSummary = {
  id: string;
  userId: string;
  tenantId: string;
  productId: string;
  planId?: string;
  fulfillmentMode?: string;
  billingPeriod?: string;
  status?: string;
  expiresAt?: string | null;
};

export type BillingWorkspaceBalance = {
  tenantId: string;
  balanceCents: number;
  balanceUsd: number;
  accountBalanceCents?: number;
  accountBalanceUsd?: number;
  allowanceCents?: number | null;
  allowanceUsd?: number | null;
  allowanceUsedCents?: number;
  allowanceUsedUsd?: number;
  allowanceRemainingCents?: number | null;
  allowanceRemainingUsd?: number | null;
  totalTokens?: number;
  costUsd?: number;
  currency?: string;
  currencyCode?: string;
  currencySymbol?: string;
};

export type BillingUsageDateFilter = {
  gte?: string | Date;
  lt?: string | Date;
};

export type BillingTokenUsageQuery = {
  apiKeyIds: string[];
  tenantId?: string;
  productId?: string;
  model?: string;
  createdAt?: BillingUsageDateFilter;
  page?: number;
  pageSize?: number;
};

export type BillingApiUsageStatsRequest = {
  apiKeyIds: string[];
  tenantId?: string;
  cutoff?: string | Date;
};

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function deriveBillingInternalRootUrl(value: string): string {
  const adminSuffix = '/internal/billing/admin';
  return value.endsWith(adminSuffix)
    ? value.slice(0, -'/admin'.length)
    : value;
}

function resolveBillingInternalApiVersion(value: string | undefined): string {
  const version = value?.trim() || DEFAULT_BILLING_INTERNAL_API_VERSION;
  if (!BILLING_INTERNAL_API_VERSION_PATTERN.test(version)) {
    throw new Error('BILLING_INTERNAL_API_VERSION must use YYYY-MM-DD format');
  }
  return version;
}

/**
 * 本次请求的实际超时 = clamp(override, 默认值, 租约上界)。
 *
 * 导出是为了让它可被直接断言 —— 之前 90s 这个值**零测试覆盖**，
 * 删掉调用点的实参或不把它下传都能让全套测试照旧全绿。
 */
export function resolveEffectiveTimeoutMs(
  defaultMs: number,
  overrideMs?: number,
): number {
  if (!overrideMs || !Number.isFinite(overrideMs) || overrideMs <= 0) return defaultMs;
  const lowerBounded = Math.max(overrideMs, defaultMs);
  return Math.min(lowerBounded, INTERNAL_REQUEST_TIMEOUT_CEILING_MS);
}

/**
 * 任何单次覆盖的硬上界。
 *
 * 由「必须小于企业作废的执行权租约（默认 120s）」推出，留 20s 余量给提交与网络。
 * 越过它就会出现「HTTP 还在等，而租约已可被别人接管」⇒ 重复执行不可逆回收。
 */
const INTERNAL_REQUEST_TIMEOUT_CEILING_MS = 100_000;

function resolveInternalRequestTimeoutMs(value: string | undefined): number {
  const timeout = Number.parseInt(value || '', 10);
  return Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_INTERNAL_REQUEST_TIMEOUT_MS;
}

@Injectable()
export class BillingInternalClient {
  private readonly baseUrl: string;
  private readonly rootUrl: string;
  private readonly token: string | undefined;
  private readonly apiVersion: string;
  private readonly requestTimeoutMs: number;

  constructor(private readonly config: ConfigService) {
    this.baseUrl = trimTrailingSlash(
      this.config.get<string>('BILLING_SERVICE_URL') ||
        'http://localhost:3010/api/internal/billing/admin',
    );
    this.rootUrl = deriveBillingInternalRootUrl(this.baseUrl);
    this.token = this.config.get<string>('USER_TO_BILLING_TOKEN')?.trim();
    this.apiVersion = resolveBillingInternalApiVersion(
      this.config.get<string>('BILLING_INTERNAL_API_VERSION'),
    );
    this.requestTimeoutMs = resolveInternalRequestTimeoutMs(
      this.config.get<string>('INTERNAL_SERVICE_TIMEOUT_MS'),
    );
  }

  /**
   * @param timeoutMsOverride 仅本次调用生效的超时。
   *
   * ⚠️ 只在**明确知道对端事务比默认超时长**时才传（当前唯一使用者是企业开通的复合回收）。
   * 不要为此放大全局 INTERNAL_SERVICE_TIMEOUT_MS —— 那会让所有内部调用一起变慢失败。
   */
  async request<T = unknown>(
    method: string,
    path: string,
    query?: QueryParams,
    body?: unknown,
    timeoutMsOverride?: number,
  ): Promise<T> {
    return this.performRequest(this.baseUrl, method, path, query, body, timeoutMsOverride);
  }

  async requestFromInternalRoot<T = unknown>(
    method: string,
    path: string,
    query?: QueryParams,
    body?: unknown,
  ): Promise<T> {
    return this.performRequest(this.rootUrl, method, path, query, body);
  }

  private async performRequest<T = unknown>(
    baseUrl: string,
    method: string,
    path: string,
    query?: QueryParams,
    body?: unknown,
    timeoutMsOverride?: number,
  ): Promise<T> {
    if (!this.token) {
      throw new InternalServerErrorException('USER_TO_BILLING_TOKEN is required');
    }

    const url = this.buildUrl(baseUrl, path, query);
    const headers: Record<string, string> = {
      'x-internal-caller': 'user-api',
      'x-internal-token': this.token,
      'x-billing-api-version': this.apiVersion,
    };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        // ⚠️ 区间**钳制**而不是取 max（复核 P1）：
        // 原写法「只在大于默认值时生效」在 INTERNAL_SERVICE_TIMEOUT_MS 被配大（如 120s）时会
        // **静默忽略** override ⇒ HTTP 超时 ≥ 执行租约 ⇒ 活跃请求期间就能被别人接管、重复回收。
        // 钳制之后：下界不低于默认保护，上界不越过租约留出的余量，配置怎么改都不会把不等式配穿。
        signal: AbortSignal.timeout(resolveEffectiveTimeoutMs(
          this.requestTimeoutMs,
          timeoutMsOverride,
        )),
      });
    } catch (err) {
      throw new BadGatewayException(
        `billing service unavailable: ${(err as Error)?.message ?? err}`,
      );
    }

    const payload = await this.parseResponse(response);
    if (!response.ok) {
      const message = this.extractMessage(payload) ?? `billing service returned ${response.status}`;
      // 透出 billing 结构化业务码（billing 侧 businessError(code,message,status) → body {code,message}），
      // 供上游按 code 精确判定（如 enterprise_uscc_conflict → 终态），而非脆弱的 message.includes。
      const code = this.extractCode(payload);
      if (response.status >= 500) {
        throw new BadGatewayException(code ? { code, message } : message);
      }
      throw new HttpException(code ? { code, message } : message, response.status);
    }
    return this.extractData(payload) as T;
  }

  private buildUrl(baseUrl: string, path: string, query?: QueryParams): string {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${baseUrl}${normalizedPath}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private async parseResponse(response: Response): Promise<unknown> {
    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return { message: text };
    }
  }

  private extractMessage(payload: unknown): string | null {
    if (payload && typeof payload === 'object' && 'message' in payload) {
      const value = (payload as { message?: unknown }).message;
      return typeof value === 'string' ? value : null;
    }
    return null;
  }

  /** 从 billing 错误 body 取结构化业务码（形如 {code,message}）；非字符串/缺失返回 null。 */
  private extractCode(payload: unknown): string | null {
    if (payload && typeof payload === 'object' && 'code' in payload) {
      const value = (payload as { code?: unknown }).code;
      return typeof value === 'string' && value ? value : null;
    }
    return null;
  }

  private extractData(payload: unknown): unknown {
    if (payload && typeof payload === 'object' && 'data' in payload) {
      return (payload as { data?: unknown }).data ?? null;
    }
    return payload;
  }
}
