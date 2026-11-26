import { InvoiceProxyController } from './invoice-proxy.controller';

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

describe('InvoiceProxyController', () => {
  function buildController() {
    const billingPortal = {
      requestEnvelope: jest.fn().mockResolvedValue({ code: 0, data: { items: [] } }),
    };
    const controller = new InvoiceProxyController(billingPortal as any);
    return { controller, billingPortal };
  }

  it('forwards invoiceable purchase description filters to billing', async () => {
    const { controller, billingPortal } = buildController();

    await expect(
      controller.listInvoiceable(
        { description: 'TOKEN_PLAN' },
        makeRequest() as any,
      ),
    ).resolves.toEqual({ code: 0, data: { items: [] } });

    expect(billingPortal.requestEnvelope).toHaveBeenCalledWith(
      'GET',
      '/billing/invoices/invoiceable-purchases',
      { description: 'TOKEN_PLAN' },
      undefined,
      expect.objectContaining({
        authorization: 'Bearer token',
        'x-tenant-id': 'tenant-1',
      }),
    );
  });

  it('forwards invoice list description filters to billing', async () => {
    const { controller, billingPortal } = buildController();

    await expect(
      controller.list(
        { description: 'TOKEN_PLAN', page: '1', pageSize: '100' },
        makeRequest() as any,
      ),
    ).resolves.toEqual({ code: 0, data: { items: [] } });

    expect(billingPortal.requestEnvelope).toHaveBeenCalledWith(
      'GET',
      '/billing/invoices',
      { description: 'TOKEN_PLAN', page: 1, pageSize: 100 },
      undefined,
      expect.objectContaining({
        authorization: 'Bearer token',
        'x-tenant-id': 'tenant-1',
      }),
    );
  });
});
