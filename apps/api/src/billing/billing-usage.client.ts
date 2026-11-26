import { Injectable } from '@nestjs/common';
import {
  BillingApiUsageStatsRequest,
  BillingInternalClient,
  BillingTokenUsageQuery,
} from './billing-internal.client';

@Injectable()
export class BillingUsageClient {
  constructor(private readonly internal: BillingInternalClient) {}

  getApiKeySpend(apiKeyIds: string[]) {
    return this.internal.request('POST', '/api-keys/spend', undefined, { apiKeyIds });
  }

  getApiKeyUsageStats(body: BillingApiUsageStatsRequest) {
    return this.internal.request('POST', '/usage/api-key-stats', undefined, body);
  }

  listTokenUsage(body: BillingTokenUsageQuery) {
    return this.internal.request('POST', '/usage/token-usage', undefined, body);
  }

  getTokenUsageSummary(body: BillingTokenUsageQuery) {
    return this.internal.request('POST', '/usage/token-usage-summary', undefined, body);
  }
}

export type { BillingApiUsageStatsRequest, BillingTokenUsageQuery };
