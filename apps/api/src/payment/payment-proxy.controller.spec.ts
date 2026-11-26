import { PaymentProxyController } from './payment-proxy.controller';
import {
  RECHARGE_AGREEMENT_VERSION,
  SUBSCRIPTION_AGREEMENT_VERSION,
} from '@ruidong/shared';

const PRODUCT_ID = '11111111-1111-4111-8111-111111111111';
const PLAN_ID = '22222222-2222-4222-8222-222222222222';
const BUNDLE_ID = '33333333-3333-4333-8333-333333333333';

function makeReplyStub() {
  const reply: Record<string, jest.Mock> = {};
  reply.header = jest.fn().mockReturnValue(reply);
  reply.status = jest.fn().mockReturnValue(reply);
  reply.send = jest.fn().mockResolvedValue(undefined);
  return reply;
}

function makeCreateRequest() {
  return {
    headers: {
      authorization: 'Bearer token',
      'x-tenant-id': 'tenant-1',
      'user-agent': 'jest',
    },
    user: {
      id: 'user-1',
      currentTenantId: 'tenant-1',
    },
  };
}

describe('PaymentProxyController createOrder', () => {
  function buildController() {
    const billingPortal = {
      requestEnvelope: jest.fn(),
    };
    const verification = {
      assertCanPurchase: jest.fn().mockResolvedValue(undefined),
      assertAndRecordRechargeAgreement: jest.fn().mockResolvedValue(undefined),
      assertAndRecordPaymentAgreements: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new PaymentProxyController(billingPortal as any, verification as any);
    return { controller, billingPortal, verification };
  }

  it('rejects buying the same active provider resale plan again', async () => {
    const { controller, billingPortal } = buildController();
    billingPortal.requestEnvelope.mockResolvedValueOnce({
      code: 0,
      message: 'ok',
      data: [
        {
          planId: PLAN_ID,
          fulfillmentMode: 'provider_resale',
          status: 'ACTIVE',
          expiresAt: '2099-01-01T00:00:00.000Z',
        },
      ],
    });

    await expect(controller.createOrder({
      orderType: 'SUBSCRIPTION',
      productId: PRODUCT_ID,
      planId: PLAN_ID,
      channel: 'ALIPAY',
      billingPeriod: 'monthly',
    }, makeCreateRequest() as any)).rejects.toThrow('不能重复购买同样的套餐');

    expect(billingPortal.requestEnvelope).toHaveBeenCalledTimes(1);
    expect(billingPortal.requestEnvelope).toHaveBeenCalledWith(
      'GET',
      '/billing/coding-plan/entitlements',
      { productId: PRODUCT_ID },
      undefined,
      expect.objectContaining({ authorization: 'Bearer token' }),
    );
  });

  it('forwards subscription checkout when there is no active duplicate resale entitlement', async () => {
    const { controller, billingPortal, verification } = buildController();
    billingPortal.requestEnvelope
      .mockResolvedValueOnce({
        code: 0,
        message: 'ok',
        data: [
          {
            planId: PLAN_ID,
            fulfillmentMode: 'provider_resale',
            status: 'ACTIVE',
            expiresAt: '2000-01-01T00:00:00.000Z',
          },
        ],
      })
      .mockResolvedValueOnce({ code: 0, message: 'ok', data: { order: { id: 'order-1' } } });

    await expect(controller.createOrder({
      orderType: 'SUBSCRIPTION',
      productId: PRODUCT_ID,
      planId: PLAN_ID,
      channel: 'ALIPAY',
      billingPeriod: 'monthly',
      rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
      subscriptionAgreementVersion: SUBSCRIPTION_AGREEMENT_VERSION,
    }, makeCreateRequest() as any)).resolves.toEqual({
      code: 0,
      message: 'ok',
      data: { order: { id: 'order-1' } },
    });

    expect(verification.assertAndRecordPaymentAgreements).toHaveBeenCalledWith(
      'user-1',
      'SUBSCRIPTION',
      {
        rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
        subscriptionAgreementVersion: SUBSCRIPTION_AGREEMENT_VERSION,
      },
      { ip: undefined, userAgent: 'jest' },
    );
    expect(verification.assertCanPurchase).toHaveBeenCalledWith('user-1', {
      tenantId: 'tenant-1',
    });
    expect(billingPortal.requestEnvelope).toHaveBeenCalledTimes(2);
    const postPayload = billingPortal.requestEnvelope.mock.calls[1][3];
    expect(postPayload).not.toHaveProperty('rechargeAgreementVersion');
    expect(postPayload).not.toHaveProperty('subscriptionAgreementVersion');
    expect(billingPortal.requestEnvelope).toHaveBeenLastCalledWith(
      'POST',
      '/payment/create',
      undefined,
      expect.objectContaining({ planId: PLAN_ID }),
      expect.objectContaining({ authorization: 'Bearer token' }),
    );
  });

  it('records and strips bundle agreement versions before forwarding checkout', async () => {
    const { controller, billingPortal, verification } = buildController();
    billingPortal.requestEnvelope.mockResolvedValueOnce({
      code: 0,
      message: 'ok',
      data: { order: { id: 'order-bundle' } },
    });

    await expect(controller.createOrder({
      orderType: 'BUNDLE',
      bundleSkuId: BUNDLE_ID,
      channel: 'ALIPAY',
      billingPeriod: 'monthly',
      rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
      subscriptionAgreementVersion: SUBSCRIPTION_AGREEMENT_VERSION,
    }, makeCreateRequest() as any)).resolves.toEqual({
      code: 0,
      message: 'ok',
      data: { order: { id: 'order-bundle' } },
    });

    expect(verification.assertAndRecordPaymentAgreements).toHaveBeenCalledWith(
      'user-1',
      'BUNDLE',
      {
        rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
        subscriptionAgreementVersion: SUBSCRIPTION_AGREEMENT_VERSION,
      },
      { ip: undefined, userAgent: 'jest' },
    );
    expect(billingPortal.requestEnvelope).toHaveBeenCalledTimes(1);
    const postPayload = billingPortal.requestEnvelope.mock.calls[0][3];
    expect(postPayload).toEqual(expect.objectContaining({ bundleSkuId: BUNDLE_ID }));
    expect(postPayload).not.toHaveProperty('rechargeAgreementVersion');
    expect(postPayload).not.toHaveProperty('subscriptionAgreementVersion');
  });

  it('forwards whole recharge amount below the overseas minimum', async () => {
    const { controller, billingPortal } = buildController();
    billingPortal.requestEnvelope.mockResolvedValueOnce({
      code: 0,
      message: 'ok',
      data: { order: { id: 'order-recharge' } },
    });

    await expect(controller.createOrder({
      orderType: 'RECHARGE',
      channel: 'ALIPAY',
      amountCents: 100,
      rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
    }, makeCreateRequest() as any)).resolves.toEqual({
      code: 0,
      message: 'ok',
      data: { order: { id: 'order-recharge' } },
    });

    expect(billingPortal.requestEnvelope).toHaveBeenCalledWith(
      'POST',
      '/payment/create',
      undefined,
      expect.objectContaining({ orderType: 'RECHARGE', channel: 'ALIPAY', amountCents: 100 }),
      expect.objectContaining({ authorization: 'Bearer token' }),
    );
  });

  it('rejects custom recharge amount with cents', async () => {
    const { controller, billingPortal } = buildController();

    await expect(controller.createOrder({
      orderType: 'RECHARGE',
      channel: 'ALIPAY',
      amountCents: 150,
      rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
    }, makeCreateRequest() as any)).rejects.toThrow('自定义充值金额必须为整数');

    expect(billingPortal.requestEnvelope).not.toHaveBeenCalled();
  });

  it('rejects create when the explicit tenant header is missing', async () => {
    const { controller, billingPortal, verification } = buildController();
    const request: any = makeCreateRequest();
    delete request.headers['x-tenant-id'];

    await expect(controller.createOrder({
      orderType: 'RECHARGE',
      channel: 'ALIPAY',
      amountCents: 500,
      rechargeAgreementVersion: RECHARGE_AGREEMENT_VERSION,
    }, request as any)).rejects.toThrow('X-Tenant-Id 请求头不能为空');

    expect(verification.assertCanPurchase).not.toHaveBeenCalled();
    expect(billingPortal.requestEnvelope).not.toHaveBeenCalled();
  });
});

describe('PaymentProxyController notifications', () => {
  function buildController() {
    const billingPortal = {
      requestEnvelope: jest.fn(),
      requestRaw: jest.fn().mockResolvedValue({
        status: 200,
        headers: { 'content-type': 'text/plain' },
        body: Buffer.from('ok'),
      }),
    };
    const verification = {
      assertCanPurchase: jest.fn(),
      assertAndRecordRechargeAgreement: jest.fn(),
      assertAndRecordPaymentAgreements: jest.fn(),
    };
    const controller = new PaymentProxyController(billingPortal as any, verification as any);
    return { controller, billingPortal };
  }

  it('fails notification forwarding when rawBody is unavailable', async () => {
    const { controller, billingPortal } = buildController();
    const reply = makeReplyStub();

    await controller.stripeWebhook({
      headers: { 'content-type': 'application/json' },
      body: { b: 2, a: 1 },
    } as any, reply as any);

    expect(reply.status).toHaveBeenCalledWith(500);
    expect(reply.send).toHaveBeenCalledWith({
      code: 500,
      message: 'Payment notification raw body unavailable',
      data: null,
    });
    expect(billingPortal.requestRaw).not.toHaveBeenCalled();
  });

  it('forwards the captured raw bytes without serializing parsed body', async () => {
    const { controller, billingPortal } = buildController();
    const reply = makeReplyStub();
    const raw = Buffer.from('{"b":2,"a":1}');

    await controller.stripeWebhook({
      headers: {
        'content-type': 'application/json',
        'stripe-signature': 'sig',
      },
      rawBody: raw,
      body: { a: 1, b: 2 },
    } as any, reply as any);

    expect(billingPortal.requestRaw).toHaveBeenCalledWith(
      'POST',
      '/payment/notify/stripe',
      undefined,
      raw,
      expect.objectContaining({
        'content-type': 'application/json',
        'stripe-signature': 'sig',
      }),
    );
    expect(reply.status).toHaveBeenCalledWith(200);
    expect(reply.send).toHaveBeenCalledWith(Buffer.from('ok'));
  });
});
