import type { ApiKey } from '@prisma/client';
import type { BillingApiKeyMirrorRequest } from '../billing/billing-internal.client';
import { usdNumber } from '../billing/money';

export type MirrorableApiKey = Pick<
  ApiKey,
  | 'id'
  | 'userId'
  | 'tenantId'
  | 'productId'
  | 'codingPlanEntitlementId'
  | 'name'
  | 'prefix'
  | 'keyHash'
  | 'isActive'
  | 'allowedModels'
  | 'budgetUsd'
  | 'expiresAt'
  | 'ipWhitelist'
  | 'rateLimitRpm'
  | 'rateLimitTpm'
  | 'concurrencyLimit'
  | 'sseConcurrency'
  | 'maxTokensPerCall'
  | 'maxMessages'
  | 'allowTools'
  | 'allowVision'
  | 'lastUsedAt'
  | 'deletedAt'
>;

function normalizeOptionalString(value: string | null | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized || undefined;
}

export function buildApiKeyMirrorPayload(
  key: MirrorableApiKey,
  billingProductId?: string | null,
): BillingApiKeyMirrorRequest {
  return {
    id: key.id,
    userId: key.userId,
    tenantId: key.tenantId,
    productId: normalizeOptionalString(billingProductId) ?? normalizeOptionalString(key.productId),
    codingPlanEntitlementId: key.codingPlanEntitlementId,
    name: key.name,
    prefix: key.prefix,
    keyHash: key.keyHash,
    isActive: key.isActive,
    allowedModels: key.allowedModels,
    budgetUsd: key.budgetUsd == null ? null : String(usdNumber(key.budgetUsd)),
    expiresAt: key.expiresAt?.toISOString() ?? null,
    ipWhitelist: key.ipWhitelist,
    rateLimitRpm: key.rateLimitRpm,
    rateLimitTpm: key.rateLimitTpm,
    concurrencyLimit: key.concurrencyLimit,
    sseConcurrency: key.sseConcurrency,
    maxTokensPerCall: key.maxTokensPerCall,
    maxMessages: key.maxMessages,
    allowTools: key.allowTools,
    allowVision: key.allowVision,
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    deletedAt: key.deletedAt?.toISOString() ?? null,
  };
}
