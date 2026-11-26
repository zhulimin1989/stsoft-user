import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  BadRequestException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { BillingPortalClient } from '../billing/billing-portal.client';
import { VerificationService } from '../verification/verification.service';
import { Public } from '../common/decorators/public.decorator';
import {
  createOrderSchema,
  paymentMethodsQuerySchema,
  paginationSchema,
} from '@ruidong/shared';

@ApiTags('Payment')
@Controller('payment')
export class PaymentProxyController {
  constructor(
    private readonly billingPortal: BillingPortalClient,
    private readonly verification: VerificationService,
  ) {}

  @Post('create')
  async createOrder(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const parsed = createOrderSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0].message);

    // 购买套餐前置实名校验：未实名抛 REALNAME_REQUIRED，billing 不感知实名逻辑
    const userId = (req as unknown as { user?: { id?: string } }).user?.id;
    if (!userId) throw new UnauthorizedException('未登录');
    const tenantId = requiredTenantHeader(req);
    await this.verification.assertCanPurchase(userId, {
      tenantId,
    });

    // 国内版支付协议校验 + 留痕（前端弹窗/勾选 gate 的服务端兜底，防绕过）
    await this.verification.assertAndRecordPaymentAgreements(
      userId,
      parsed.data.orderType,
      {
        rechargeAgreementVersion: parsed.data.rechargeAgreementVersion,
        subscriptionAgreementVersion: parsed.data.subscriptionAgreementVersion,
      },
      { ip: clientIp(req), userAgent: firstHeader(req.headers['user-agent']) },
    );

    await this.assertNoActiveProviderResaleDuplicate(parsed.data, req);
    const billingPayload = { ...parsed.data };
    delete billingPayload.rechargeAgreementVersion;
    delete billingPayload.subscriptionAgreementVersion;

    return this.billingPortal.requestEnvelope(
      'POST',
      '/payment/create',
      undefined,
      billingPayload,
      forwardHeaders(req, false, tenantId),
    );
  }

  @Public()
  @Get('methods')
  getPaymentMethods(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = paymentMethodsQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0].message);
    return this.billingPortal.requestEnvelope(
      'GET',
      '/payment/methods',
      parsed.data,
      undefined,
      forwardHeaders(req),
    );
  }

  @Get('orders/:id/status')
  getOrderStatus(
    @Param('id') orderId: string,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope(
      'GET',
      `/payment/orders/${encodeURIComponent(orderId)}/status`,
      undefined,
      undefined,
      forwardHeaders(req),
    );
  }

  @Get('orders')
  getUserOrders(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = paginationSchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0].message);
    return this.billingPortal.requestEnvelope(
      'GET',
      '/payment/orders',
      query,
      undefined,
      forwardHeaders(req),
    );
  }

  @Get('orders/:id')
  getOrder(
    @Param('id') orderId: string,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope(
      'GET',
      `/payment/orders/${encodeURIComponent(orderId)}`,
      undefined,
      undefined,
      forwardHeaders(req),
    );
  }

  @Post('orders/:id/cancel')
  cancelOrder(
    @Param('id') orderId: string,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope(
      'POST',
      `/payment/orders/${encodeURIComponent(orderId)}/cancel`,
      undefined,
      {},
      forwardHeaders(req),
    );
  }

  @Public()
  @Post('notify/wechat')
  async wechatNotify(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.forwardNotification('/payment/notify/wechat', req, reply);
  }

  @Public()
  @Post('notify/alipay')
  async alipayNotify(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.forwardNotification('/payment/notify/alipay', req, reply);
  }

  @Public()
  @Post('notify/stripe')
  async stripeWebhook(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.forwardNotification('/payment/notify/stripe', req, reply);
  }

  private async forwardNotification(
    path: string,
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const body = rawBody(req);
    if (!body) {
      await reply.status(500).send({
        code: 500,
        message: 'Payment notification raw body unavailable',
        data: null,
      });
      return;
    }
    const result = await this.billingPortal.requestRaw(
      'POST',
      path,
      undefined,
      body,
      forwardHeaders(req, true),
    );
    sendRaw(reply, result.status, result.headers, result.body);
  }

  private async assertNoActiveProviderResaleDuplicate(
    order: { orderType: string; productId?: string; planId?: string },
    req: FastifyRequest,
  ): Promise<void> {
    if (order.orderType !== 'SUBSCRIPTION' || !order.productId || !order.planId) return;

    let payload: unknown;
    try {
      payload = await this.billingPortal.requestEnvelope(
        'GET',
        '/billing/coding-plan/entitlements',
        { productId: order.productId },
        undefined,
        forwardHeaders(req),
      );
    } catch (err) {
      if (err instanceof HttpException && [400, 404].includes(err.getStatus())) return;
      throw err;
    }
    const entitlements = extractEnvelopeData(payload);
    if (!Array.isArray(entitlements)) return;

    const duplicate = entitlements.some((item) => isActiveProviderResaleEntitlementForPlan(item, order.planId!));
    if (duplicate) {
      throw new BadRequestException('该转售套餐仍在有效期内，不能重复购买同样的套餐');
    }
  }
}

function rawBody(req: FastifyRequest): Buffer | null {
  const raw = (req as unknown as { rawBody?: Buffer | string }).rawBody;
  if (!raw) return null;
  return Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
}

function forwardHeaders(
  req: FastifyRequest,
  includeContentHeaders = false,
  tenantId = currentTenantHeader(req),
): Record<string, string | undefined> {
  return {
    authorization: firstHeader(req.headers.authorization),
    cookie: firstHeader(req.headers.cookie),
    origin: firstHeader(req.headers.origin),
    referer: firstHeader(req.headers.referer),
    'user-agent': firstHeader(req.headers['user-agent']),
    'x-tenant-id': tenantId,
    'x-forwarded-for': firstHeader(req.headers['x-forwarded-for']),
    'x-forwarded-host': firstHeader(req.headers['x-forwarded-host']) || firstHeader(req.headers.host),
    'x-forwarded-proto': firstHeader(req.headers['x-forwarded-proto']),
    ...(includeContentHeaders
      ? {
          'content-type': firstHeader(req.headers['content-type']),
          'wechatpay-signature': firstHeader(req.headers['wechatpay-signature']),
          'wechatpay-timestamp': firstHeader(req.headers['wechatpay-timestamp']),
          'wechatpay-nonce': firstHeader(req.headers['wechatpay-nonce']),
          'wechatpay-serial': firstHeader(req.headers['wechatpay-serial']),
          'stripe-signature': firstHeader(req.headers['stripe-signature']),
        }
      : {}),
  };
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0] || undefined;
  return value || undefined;
}

/** 客户端 IP：优先取 x-forwarded-for 第一跳，回退 Fastify req.ip。 */
function clientIp(req: FastifyRequest): string | undefined {
  const xff = firstHeader(req.headers['x-forwarded-for']);
  const first = xff ? xff.split(',')[0].trim() : undefined;
  return first || req.ip || undefined;
}

function currentTenantHeader(req: FastifyRequest): string | undefined {
  const value = (req as { user?: { currentTenantId?: unknown } }).user?.currentTenantId;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function requiredTenantHeader(req: FastifyRequest): string {
  const value = firstHeader(req.headers['x-tenant-id'])?.trim();
  if (!value) {
    throw new BadRequestException('X-Tenant-Id 请求头不能为空');
  }
  return value;
}

function extractEnvelopeData(payload: unknown): unknown {
  if (payload && typeof payload === 'object' && 'data' in payload) {
    return (payload as { data?: unknown }).data;
  }
  return payload;
}

function isActiveProviderResaleEntitlementForPlan(value: unknown, planId: string): boolean {
  if (!value || typeof value !== 'object') return false;
  const entitlement = value as {
    planId?: unknown;
    fulfillmentMode?: unknown;
    status?: unknown;
    expiresAt?: unknown;
    plan?: { id?: unknown } | null;
  };
  const entitlementPlanId = typeof entitlement.planId === 'string'
    ? entitlement.planId
    : typeof entitlement.plan?.id === 'string'
      ? entitlement.plan.id
      : null;
  if (entitlementPlanId !== planId) return false;
  if (
    typeof entitlement.fulfillmentMode !== 'string' ||
    entitlement.fulfillmentMode.toLowerCase() !== 'provider_resale'
  ) {
    return false;
  }
  if (typeof entitlement.status !== 'string' || entitlement.status.toLowerCase() !== 'active') return false;
  if (typeof entitlement.expiresAt !== 'string' || !entitlement.expiresAt) return true;
  const expiresAt = new Date(entitlement.expiresAt);
  return Number.isNaN(expiresAt.getTime()) || expiresAt > new Date();
}

function sendRaw(
  reply: FastifyReply,
  status: number,
  headers: Record<string, string>,
  body: Buffer,
): void {
  for (const [name, value] of Object.entries(headers)) {
    reply.header(name, value);
  }
  reply.status(status).send(body);
}
