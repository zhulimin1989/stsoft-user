import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { BillingPortalClient } from './billing-portal.client';
import { Public } from '../common/decorators/public.decorator';
import { paginationSchema } from '@ruidong/shared';
import { projectPublicCreditsSummaryEnvelope } from './billing-public-projection';

@ApiTags('Billing')
@Controller('billing')
export class BillingProxyController {
  constructor(private readonly billingPortal: BillingPortalClient) {}

  @Public()
  @Get('plans')
  getPlans(@Query() query: Record<string, string>, @Req() req: FastifyRequest) {
    return this.billingPortal.requestEnvelope('GET', '/billing/plans', query, undefined, forwardHeaders(req));
  }

  // 限时活动展示价：转发到 billing 的 GET /billing/plans/promotions（需登录，
  // 与 current-subscription 同口径，转发 auth/cookie/tenant 头由 billing 解析用户）。
  @Get('plans/promotions')
  getPlanPromotions(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/plans/promotions', query, undefined, forwardHeaders(req));
  }

  @Public()
  @Get('bundles')
  getBundles(@Req() req: FastifyRequest) {
    return this.billingPortal.requestEnvelope('GET', '/billing/bundles', undefined, undefined, forwardHeaders(req));
  }

  @Get('balance')
  getBalance(@Req() req: FastifyRequest) {
    return this.billingPortal.requestEnvelope('GET', '/billing/balance', undefined, undefined, forwardHeaders(req));
  }

  @Get('current-subscription')
  getCurrentSubscription(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/current-subscription', query, undefined, forwardHeaders(req));
  }

  @Get('coding-plan/entitlements')
  getCodingPlanEntitlements(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/coding-plan/entitlements', query, undefined, forwardHeaders(req));
  }

  @Get('coding-plan/entitlements/:entitlementId/upstream-key')
  revealCodingPlanProviderKey(
    @Param('entitlementId') entitlementId: string,
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope(
      'GET',
      `/billing/coding-plan/entitlements/${encodeURIComponent(entitlementId)}/upstream-key`,
      query,
      undefined,
      forwardHeaders(req),
    );
  }

  @Get('coding-plan/entitlements/:entitlementId/usage-trend')
  getCodingPlanUsageTrend(
    @Param('entitlementId') entitlementId: string,
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope(
      'GET',
      `/billing/coding-plan/entitlements/${encodeURIComponent(entitlementId)}/usage-trend`,
      query,
      undefined,
      forwardHeaders(req),
    );
  }

  @Get('credits-summary')
  async getCreditsSummary(@Req() req: FastifyRequest) {
    const payload = await this.billingPortal.requestEnvelope(
      'GET',
      '/billing/credits-summary',
      undefined,
      undefined,
      forwardHeaders(req),
    );
    return projectPublicCreditsSummaryEnvelope(payload);
  }

  @Get('transactions')
  getTransactions(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = paginationSchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0].message);
    return this.billingPortal.requestEnvelope('GET', '/billing/transactions', query, undefined, forwardHeaders(req));
  }

  @Get('credit-details')
  getCreditDetails(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/credit-details', query, undefined, forwardHeaders(req));
  }

  @Get('credits')
  getCredits(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/credits', query, undefined, forwardHeaders(req));
  }

  // 推介计划:转发到 billing 的 GET /user/referral-code(注意目标不在 /billing 命名空间下)。
  // billing 侧是**懒生成** —— 该用户在当前 active 活动下没有码时,这次 GET 就会创建一个
  // 8 位 BASE32 码并落库,所以前端不需要单独的「生成」动作。
  // 没有 active 活动时 billing 返 404,由 requestEnvelope 原样透传给前端。
  //
  // 活动由运营在 admin 后台创建(billing 的 POST /admin/v2/referrals/programs),
  // 本接口只负责在活动下取/生成该用户的码。
  // ★ 已知取舍:不传 programId 时 billing 取 createdAt 最早的那个 active 活动。
  //   目前按「同时只有一个活动」运营,若将来要并行多活动,这里需要显式选活动
  //   (query 已支持 programId 透传,缺的是前端的活动选择入口)。
  @Get('referral-code')
  getMyReferralCode(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/user/referral-code', query, undefined, forwardHeaders(req));
  }

  @Get('credit-transactions')
  getCreditTransactions(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = paginationSchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0].message);
    return this.billingPortal.requestEnvelope('GET', '/billing/credit-transactions', query, undefined, forwardHeaders(req));
  }

  @Get('token-usage')
  getTokenUsage(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/token-usage', query, undefined, forwardHeaders(req));
  }

  @Get('token-usage-summary')
  getTokenUsageSummary(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/token-usage-summary', query, undefined, forwardHeaders(req));
  }

  @Get('token-usage-period-summary')
  getTokenUsagePeriodSummary(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope(
      'GET',
      '/billing/token-usage-period-summary',
      query,
      undefined,
      forwardHeaders(req),
    );
  }

  /**
   * Token 用量周期汇总 V2：月账单对齐企业账单口径，日账单沿用现有逻辑。
   * v1 路由保留不变，前端按需切换。
   */
  @Get('token-usage-period-summary-v2')
  getTokenUsagePeriodSummaryV2(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope(
      'GET',
      '/billing/token-usage-period-summary-v2',
      query,
      undefined,
      forwardHeaders(req),
    );
  }

  @Public()
  @Get('products')
  getProducts(@Req() req: FastifyRequest) {
    return this.billingPortal.requestEnvelope('GET', '/billing/products', undefined, undefined, forwardHeaders(req));
  }

  @Public()
  @Get('booster-packs')
  getBoosterPacks(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/booster-packs', query, undefined, forwardHeaders(req));
  }

  @Public()
  @Get('recharge-tiers')
  getRechargeTiers(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/recharge-tiers', query, undefined, forwardHeaders(req));
  }

  @Get('daily-summary')
  getDailySummary(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/daily-summary', query, undefined, forwardHeaders(req));
  }

  @Get('monthly-summary')
  getMonthlySummary(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
  ) {
    return this.billingPortal.requestEnvelope('GET', '/billing/monthly-summary', query, undefined, forwardHeaders(req));
  }

  @Get('export')
  async exportBilling(
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const result = await this.billingPortal.requestRaw('GET', '/billing/export', query, undefined, forwardHeaders(req));
    sendRaw(reply, result.status, result.headers, result.body);
  }
}

function forwardHeaders(req: FastifyRequest): Record<string, string | undefined> {
  return {
    authorization: firstHeader(req.headers.authorization),
    cookie: firstHeader(req.headers.cookie),
    origin: firstHeader(req.headers.origin),
    referer: firstHeader(req.headers.referer),
    'user-agent': firstHeader(req.headers['user-agent']),
    'x-tenant-id': currentTenantHeader(req),
    'x-forwarded-for': firstHeader(req.headers['x-forwarded-for']),
    'x-forwarded-host': firstHeader(req.headers['x-forwarded-host']) || firstHeader(req.headers.host),
    'x-forwarded-proto': firstHeader(req.headers['x-forwarded-proto']),
  };
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0] || undefined;
  return value || undefined;
}

function currentTenantHeader(req: FastifyRequest): string | undefined {
  const value = (req as { user?: { currentTenantId?: unknown } }).user?.currentTenantId;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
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
