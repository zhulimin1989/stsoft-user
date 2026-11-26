import { Injectable } from '@nestjs/common';
import {
  BillingInternalClient,
  BillingUserSnapshot,
  BillingWorkspaceBalance,
} from './billing-internal.client';

@Injectable()
export class BillingAccountClient {
  constructor(private readonly internal: BillingInternalClient) {}

  listRecentOrdersForUser(userId: string, limit = 5) {
    return this.internal.requestFromInternalRoot(
      'GET',
      `/account/users/${encodeURIComponent(userId)}/recent-orders`,
      { limit },
    );
  }

  getUserBalance(userId: string) {
    return this.internal.request('GET', `/users/${encodeURIComponent(userId)}/balance`);
  }

  adjustBalance(userId: string, body: {
    amountCents: number;
    description: string;
    user?: BillingUserSnapshot;
    idempotencyKey?: string;
  }) {
    return this.internal.request(
      'POST',
      `/users/${encodeURIComponent(userId)}/adjust-balance`,
      undefined,
      body,
    );
  }

  getUserCreditOverview(userId: string) {
    return this.internal.request('GET', `/users/${encodeURIComponent(userId)}/credit-overview`);
  }

  getWorkspaceBalances(tenantIds: string[]): Promise<BillingWorkspaceBalance[]> {
    return this.internal.request('POST', '/workspaces/balances', undefined, { tenantIds });
  }

  updateWorkspaceAllowance(tenantId: string, allowanceCents: number | null) {
    return this.internal.request(
      'PUT',
      `/workspaces/${encodeURIComponent(tenantId)}/allowance`,
      undefined,
      { allowanceCents },
    );
  }
}

export type { BillingUserSnapshot, BillingWorkspaceBalance };
