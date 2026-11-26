import { BillingProxyController } from './billing-proxy.controller';
import { projectPublicCreditsSummaryEnvelope } from './billing-public-projection';

function makeRequest() {
  return {
    headers: {
      authorization: 'Bearer token',
      'user-agent': 'jest',
    },
    user: {
      currentTenantId: 'tenant-1',
    },
  };
}

describe('BillingProxyController usage visibility', () => {
  it.each([
    ['getTokenUsage', '/billing/token-usage'],
    ['getTokenUsageSummary', '/billing/token-usage-summary'],
    ['getTokenUsagePeriodSummary', '/billing/token-usage-period-summary'],
    ['getTokenUsagePeriodSummaryV2', '/billing/token-usage-period-summary-v2'],
  ] as const)('preserves Billing filtered rows, totals and scope through %s', async (method, path) => {
    const envelope = { code: 0, message: 'ok', data: {
      items: [{ id: 'charged-zero', totalTokens: 0, costAmount: '0.000000000001' }],
      total: 1, totalPages: 1,
    } };
    const billingPortal = { requestEnvelope: jest.fn().mockResolvedValue(envelope) };
    const controller = new BillingProxyController(billingPortal as never);
    const query = { startDate: '2026-10-01', endDate: '2026-10-01', apiKeyId: 'key-1', productId: 'payg', page: '1', pageSize: '20' };
    expect(await controller[method](query, makeRequest() as never)).toBe(envelope);
    expect(billingPortal.requestEnvelope).toHaveBeenCalledWith(
      'GET', path, query, undefined,
      expect.objectContaining({ authorization: 'Bearer token', 'x-tenant-id': 'tenant-1' }),
    );
  });
});

describe('BillingProxyController credits summary', () => {
  it('keeps customer financial state while removing provider evidence fields', async () => {
    const billingPortal = {
      requestEnvelope: jest.fn().mockResolvedValue({
        code: 0,
        message: 'ok',
        data: {
          balanceCents: -375,
          openDebtCents: 375,
          pendingUsageCount: 2,
          pendingHoldCents: 125,
          pendingHoldUsd: 1.25,
          pendingHoldAmount: '1.25',
          pendingExposureCents: 50,
          pendingExposureUsd: 0.5,
          pendingExposureAmount: '0.50',
          accessStatus: 'RESTRICTED',
          creditPolicy: {
            status: 'DEBT_OPEN',
            action: 'FAIL_CLOSED',
            reason: 'internal_ledger_reason',
          },
        },
      }),
    };
    const controller = new BillingProxyController(billingPortal as never);

    const response = await controller.getCreditsSummary(makeRequest() as never);

    expect(response).toEqual({
      code: 0,
      message: 'ok',
      data: {
        balanceCents: -375,
        openDebtCents: 375,
        accessStatus: 'RESTRICTED',
        creditPolicy: {
          status: 'DEBT_OPEN',
          action: 'FAIL_CLOSED',
        },
      },
    });
    expect(billingPortal.requestEnvelope).toHaveBeenCalledWith(
      'GET',
      '/billing/credits-summary',
      undefined,
      undefined,
      expect.objectContaining({
        authorization: 'Bearer token',
        'x-tenant-id': 'tenant-1',
      }),
    );
  });

  it('removes evidence-only policy state without hiding real access restrictions', () => {
    const evidenceOnly = projectPublicCreditsSummaryEnvelope({
      code: 0,
      data: {
        balanceCents: 1000,
        accessStatus: 'EVIDENCE_PENDING',
        creditPolicy: { status: 'EVIDENCE_PENDING', action: 'FAIL_CLOSED' },
      },
    }) as { data: Record<string, unknown> };
    const restricted = projectPublicCreditsSummaryEnvelope({
      code: 0,
      data: {
        balanceCents: -100,
        accessStatus: 'RESTRICTED',
        creditPolicy: { status: 'DEBT_OPEN', action: 'FAIL_CLOSED' },
      },
    }) as { data: Record<string, unknown> };
    const quarantinedAccess = projectPublicCreditsSummaryEnvelope({
      code: 0,
      data: {
        balanceCents: 1000,
        accessStatus: 'QUARANTINED',
        creditPolicy: {
          status: 'QUARANTINED',
          action: 'FAIL_CLOSED',
          reason: 'internal_quarantine_reason',
        },
      },
    }) as { data: Record<string, unknown> };

    expect(evidenceOnly.data).toEqual({ balanceCents: 1000 });
    expect(restricted.data).toMatchObject({
      accessStatus: 'RESTRICTED',
      creditPolicy: { status: 'DEBT_OPEN', action: 'FAIL_CLOSED' },
    });
    expect(quarantinedAccess.data).toMatchObject({
      accessStatus: 'QUARANTINED',
      creditPolicy: { status: 'QUARANTINED', action: 'FAIL_CLOSED' },
    });
    expect(quarantinedAccess.data.creditPolicy).not.toHaveProperty('reason');
  });
});

describe('BillingProxyController referral code', () => {
  it('forwards to the billing user namespace, not /billing', async () => {
    const billingPortal = {
      requestEnvelope: jest.fn().mockResolvedValue({
        code: 0,
        message: 'ok',
        data: { code: 'A2BC4DEF', programId: 'prog-1' },
      }),
    };
    const controller = new BillingProxyController(billingPortal as never);

    const result = await controller.getMyReferralCode({}, makeRequest() as never);

    // 目标路径刻意不带 /billing 前缀 —— billing 侧该接口在 user 命名空间下。
    // 写错前缀会 404,而 404 会被当成「没有可用的邀请活动」,症状极易误判。
    expect(billingPortal.requestEnvelope).toHaveBeenCalledWith(
      'GET',
      '/user/referral-code',
      {},
      undefined,
      expect.objectContaining({ authorization: 'Bearer token' }),
    );
    expect(result).toEqual({
      code: 0,
      message: 'ok',
      data: { code: 'A2BC4DEF', programId: 'prog-1' },
    });
  });

  it('passes programId through so a user can target a specific program', async () => {
    const billingPortal = { requestEnvelope: jest.fn().mockResolvedValue({ code: 0, message: 'ok', data: {} }) };
    const controller = new BillingProxyController(billingPortal as never);

    await controller.getMyReferralCode({ programId: 'prog-9' }, makeRequest() as never);

    expect(billingPortal.requestEnvelope).toHaveBeenCalledWith(
      'GET',
      '/user/referral-code',
      { programId: 'prog-9' },
      undefined,
      expect.anything(),
    );
  });
});

describe('BillingProxyController period summary', () => {
  it('forwards the bounded period aggregation query to Billing', async () => {
    const billingPortal = { requestEnvelope: jest.fn().mockResolvedValue({ code: 0, data: { items: [] } }) };
    const controller = new BillingProxyController(billingPortal as never);
    const query = {
      startDate: '2026-05-01',
      endDate: '2026-10-31',
      granularity: 'month',
    };

    await controller.getTokenUsagePeriodSummary(query, makeRequest() as never);

    expect(billingPortal.requestEnvelope).toHaveBeenCalledWith(
      'GET',
      '/billing/token-usage-period-summary',
      query,
      undefined,
      expect.objectContaining({ authorization: 'Bearer token' }),
    );
  });

  it('forwards the v2 period aggregation query to Billing', async () => {
    const billingPortal = { requestEnvelope: jest.fn().mockResolvedValue({ code: 0, data: { items: [] } }) };
    const controller = new BillingProxyController(billingPortal as never);
    const query = {
      startDate: '2026-05-01',
      endDate: '2026-10-31',
      granularity: 'month',
      productId: 'payg',
    };

    await controller.getTokenUsagePeriodSummaryV2(query, makeRequest() as never);

    expect(billingPortal.requestEnvelope).toHaveBeenCalledWith(
      'GET',
      '/billing/token-usage-period-summary-v2',
      query,
      undefined,
      expect.objectContaining({ authorization: 'Bearer token' }),
    );
  });
});
