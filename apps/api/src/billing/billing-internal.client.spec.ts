import { InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BillingAccountClient } from './billing-account.client';
import { BillingInternalClient } from './billing-internal.client';
import { BillingProvisioningClient } from './billing-provisioning.client';
import { BillingUsageClient } from './billing-usage.client';

function config(values: Record<string, string | undefined>): ConfigService {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

function internalClient() {
  return new BillingInternalClient(config({
    BILLING_SERVICE_URL: 'https://billing.internal/api/internal/billing/admin',
    USER_TO_BILLING_TOKEN: 'user-billing-token',
    BILLING_INTERNAL_API_VERSION: '2026-05-16',
  }));
}

describe('BillingInternalClient', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('sends billing token and API version headers', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: 0, data: { ok: true } }),
    } as Response);

    await expect(
      internalClient().request('GET', '/api-keys/mirror', { apiKeyIds: 'key-1' }),
    ).resolves.toEqual({ ok: true });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://billing.internal/api/internal/billing/admin/api-keys/mirror?apiKeyIds=key-1',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          'x-internal-caller': 'user-api',
          'x-internal-token': 'user-billing-token',
          'x-billing-api-version': '2026-05-16',
        }),
      }),
    );
  });

  it('does not fall back to SYNC_TOKEN', async () => {
    const client = new BillingInternalClient(config({
      BILLING_SERVICE_URL: 'https://billing.internal/api/internal/billing/admin',
      BILLING_INTERNAL_TOKEN: 'legacy-token',
      SYNC_TOKEN: 'sync-token',
    }));

    await expect(client.request('GET', '/api-keys/mirror')).rejects.toThrow(InternalServerErrorException);
  });

  it('does not send a JSON content-type header for empty DELETE requests', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: 0, data: null }),
    } as Response);

    await expect(
      internalClient().request('DELETE', '/api-keys/key-1/mirror'),
    ).resolves.toBeNull();

    expect(fetchMock).toHaveBeenCalledWith(
      'https://billing.internal/api/internal/billing/admin/api-keys/key-1/mirror',
      expect.objectContaining({
        method: 'DELETE',
        body: undefined,
        headers: expect.not.objectContaining({
          'content-type': 'application/json',
        }),
      }),
    );
  });

  it('can request non-admin internal billing routes from the billing root', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: 0, data: { items: [] } }),
    } as Response);

    await expect(
      internalClient().requestFromInternalRoot(
        'GET',
        '/account/users/user-1/recent-orders',
        { limit: 5 },
      ),
    ).resolves.toEqual({ items: [] });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://billing.internal/api/internal/billing/account/users/user-1/recent-orders?limit=5',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          'x-internal-caller': 'user-api',
          'x-internal-token': 'user-billing-token',
          'x-billing-api-version': '2026-05-16',
        }),
      }),
    );
  });

  it('rejects invalid billing internal API version formats', () => {
    expect(() => new BillingInternalClient(config({
      BILLING_SERVICE_URL: 'https://billing.internal/api/internal/billing/admin',
      USER_TO_BILLING_TOKEN: 'user-billing-token',
      BILLING_INTERNAL_API_VERSION: 'next',
    }))).toThrow('BILLING_INTERNAL_API_VERSION must use YYYY-MM-DD format');
  });
});

describe('narrow billing clients', () => {
  let internal: { request: jest.Mock; requestFromInternalRoot: jest.Mock };

  beforeEach(() => {
    internal = {
      request: jest.fn().mockResolvedValue({ ok: true }),
      requestFromInternalRoot: jest.fn().mockResolvedValue({ ok: true }),
    };
  });

  it('BillingProvisioningClient mirrors API keys through the provisioning endpoint', async () => {
    const client = new BillingProvisioningClient(internal as unknown as BillingInternalClient);
    await client.mirrorApiKey({
      id: 'key-1',
      userId: 'u1',
      tenantId: 't1',
      name: 'key',
      prefix: 'rk-123',
      keyHash: 'hash',
      isActive: true,
    });

    expect(internal.request).toHaveBeenCalledWith(
      'PUT',
      '/api-keys/key-1/mirror',
      undefined,
      expect.objectContaining({ id: 'key-1', tenantId: 't1' }),
    );
  });

  it('BillingUsageClient reads token usage through usage endpoints', async () => {
    const client = new BillingUsageClient(internal as unknown as BillingInternalClient);
    await client.listTokenUsage({ apiKeyIds: ['key-1'], tenantId: 't1' });

    expect(internal.request).toHaveBeenCalledWith(
      'POST',
      '/usage/token-usage',
      undefined,
      { apiKeyIds: ['key-1'], tenantId: 't1' },
    );
  });

  it('BillingAccountClient reads workspace balances through account endpoints', async () => {
    const client = new BillingAccountClient(internal as unknown as BillingInternalClient);
    await client.getWorkspaceBalances(['tenant-1']);

    expect(internal.request).toHaveBeenCalledWith(
      'POST',
      '/workspaces/balances',
      undefined,
      { tenantIds: ['tenant-1'] },
    );
  });

  it('BillingAccountClient forwards balance adjustment idempotency keys', async () => {
    const client = new BillingAccountClient(internal as unknown as BillingInternalClient);
    await client.adjustBalance('user-1', {
      amountCents: 1000,
      description: 'manual',
      idempotencyKey: 'adjust-key-1',
    });

    expect(internal.request).toHaveBeenCalledWith(
      'POST',
      '/users/user-1/adjust-balance',
      undefined,
      {
        amountCents: 1000,
        description: 'manual',
        idempotencyKey: 'adjust-key-1',
      },
    );
  });

  it('BillingAccountClient reads recent orders through the account context endpoint', async () => {
    const client = new BillingAccountClient(internal as unknown as BillingInternalClient);
    await client.listRecentOrdersForUser('user-1', 5);

    expect(internal.requestFromInternalRoot).toHaveBeenCalledWith(
      'GET',
      '/account/users/user-1/recent-orders',
      { limit: 5 },
    );
  });
});
