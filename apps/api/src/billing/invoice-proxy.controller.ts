import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BillingPortalClient } from './billing-portal.client';

const InvoiceProfileKindSchema = z.enum(['PERSONAL', 'ENTERPRISE']);
const InvoiceTypeSchema = z.enum(['VAT_NORMAL', 'VAT_SPECIAL', 'COMMERCIAL_HK']);
const InvoiceLineDescriptionSchema = z.enum(['RAYTONE_API', 'TOKEN_PLAN']);
const InvoiceApplicationStatusSchema = z.enum([
  'PENDING_REVIEW',
  'APPROVED_ISSUING',
  'ISSUED',
  'REJECTED',
  'CANCELLED',
  'FAILED',
  'VOIDED',
  'RED_OFFSET',
]);

const profileBodySchema = z.object({
  kind: InvoiceProfileKindSchema,
  invoiceType: InvoiceTypeSchema,
  title: z.string().min(1).max(200),
  taxNo: z.string().max(64).optional().nullable(),
  bankName: z.string().max(120).optional().nullable(),
  bankAccount: z.string().max(64).optional().nullable(),
  registeredAddress: z.string().max(400).optional().nullable(),
  registeredPhone: z.string().max(40).optional().nullable(),
  recipientName: z.string().max(80).optional().nullable(),
  recipientEmail: z.string().email().max(120).optional().nullable(),
  recipientPhone: z.string().max(40).optional().nullable(),
  recipientAddress: z.string().max(400).optional().nullable(),
  isDefault: z.boolean().optional(),
});

const submitItemSchema = z.object({
  orderId: z.string().min(1),
  description: InvoiceLineDescriptionSchema.optional(),
  poNumber: z.string().max(120).optional().nullable(),
  serviceStart: z.union([z.string(), z.date()]).optional().nullable(),
  serviceEnd: z.union([z.string(), z.date()]).optional().nullable(),
});

const submitBodySchema = z.object({
  profileId: z.string().min(1),
  items: z.array(submitItemSchema).min(1).max(20),
  idempotencyKey: z.string().min(8).max(120),
});

const invoiceablePurchasesQuerySchema = z.object({
  description: InvoiceLineDescriptionSchema.optional(),
});

const listPeriodsQuerySchema = z.object({
  year: z.coerce.number().int().min(2020).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  description: InvoiceLineDescriptionSchema.optional(),
});

const submitPeriodBodySchema = z.object({
  profileId: z.string().min(1),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'period 必须是 YYYY-MM 格式'),
  idempotencyKey: z.string().min(8).max(120),
  description: InvoiceLineDescriptionSchema.optional(),
  poNumber: z.string().max(120).optional().nullable(),
});

const listQuerySchema = z.object({
  status: InvoiceApplicationStatusSchema.optional(),
  description: InvoiceLineDescriptionSchema.optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

@ApiTags('Billing')
@Controller('billing')
export class InvoiceProxyController {
  constructor(private readonly billingPortal: BillingPortalClient) {}

  // ============================
  // 抬头
  // ============================

  @Get('invoice-profiles')
  listProfiles(@Req() req: FastifyRequest) {
    return this.billingPortal.requestEnvelope(
      'GET',
      '/billing/invoices/profiles',
      undefined,
      undefined,
      forwardHeaders(req),
    );
  }

  @Post('invoice-profiles')
  createProfile(@Body() body: unknown, @Req() req: FastifyRequest) {
    const parsed = profileBodySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.billingPortal.requestEnvelope(
      'POST',
      '/billing/invoices/profiles',
      undefined,
      parsed.data,
      forwardHeaders(req),
    );
  }

  @Put('invoice-profiles/:id')
  updateProfile(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const parsed = profileBodySchema.partial().safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.billingPortal.requestEnvelope(
      'PUT',
      `/billing/invoices/profiles/${encodeURIComponent(id)}`,
      undefined,
      parsed.data,
      forwardHeaders(req),
    );
  }

  @Delete('invoice-profiles/:id')
  deleteProfile(@Param('id') id: string, @Req() req: FastifyRequest) {
    return this.billingPortal.requestEnvelope(
      'DELETE',
      `/billing/invoices/profiles/${encodeURIComponent(id)}`,
      undefined,
      undefined,
      forwardHeaders(req),
    );
  }

  // ============================
  // 可开票订单
  // ============================

  @Get('invoiceable-purchases')
  listInvoiceable(@Query() query: Record<string, string>, @Req() req: FastifyRequest) {
    const parsed = invoiceablePurchasesQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.billingPortal.requestEnvelope(
      'GET',
      '/billing/invoices/invoiceable-purchases',
      parsed.data,
      undefined,
      forwardHeaders(req),
    );
  }

  @Get('invoiceable-periods')
  listInvoiceablePeriods(@Query() query: Record<string, string>, @Req() req: FastifyRequest) {
    const parsed = listPeriodsQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.billingPortal.requestEnvelope(
      'GET',
      '/billing/invoices/invoiceable-periods',
      parsed.data as Record<string, string | number | boolean | undefined | null>,
      undefined,
      forwardHeaders(req),
    );
  }

  // ============================
  // 申请
  // ============================

  @Post('invoices')
  submit(@Body() body: unknown, @Req() req: FastifyRequest) {
    const parsed = submitBodySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.billingPortal.requestEnvelope(
      'POST',
      '/billing/invoices',
      undefined,
      parsed.data,
      forwardHeaders(req),
    );
  }

  @Post('invoices/periods')
  submitPeriod(@Body() body: unknown, @Req() req: FastifyRequest) {
    const parsed = submitPeriodBodySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.billingPortal.requestEnvelope(
      'POST',
      '/billing/invoices/periods',
      undefined,
      parsed.data,
      forwardHeaders(req),
    );
  }

  @Get('invoices')
  list(@Query() query: Record<string, string>, @Req() req: FastifyRequest) {
    const parsed = listQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.billingPortal.requestEnvelope(
      'GET',
      '/billing/invoices',
      parsed.data as Record<string, string | number | boolean | undefined | null>,
      undefined,
      forwardHeaders(req),
    );
  }

  @Get('invoices/:id')
  detail(@Param('id') id: string, @Req() req: FastifyRequest) {
    return this.billingPortal.requestEnvelope(
      'GET',
      `/billing/invoices/${encodeURIComponent(id)}`,
      undefined,
      undefined,
      forwardHeaders(req),
    );
  }

  @Post('invoices/:id/cancel')
  cancel(@Param('id') id: string, @Req() req: FastifyRequest) {
    return this.billingPortal.requestEnvelope(
      'POST',
      `/billing/invoices/${encodeURIComponent(id)}/cancel`,
      undefined,
      undefined,
      forwardHeaders(req),
    );
  }

  /**
   * 发票 PDF 字节流代理下载：把 billing 的 /pdf/content 二进制原样转给浏览器。
   * AWS 中国区 S3 拒绝 presigned（query 鉴权）URL（401 UnauthorizedAccess），
   * 故不让浏览器直连对象存储，改由 billing 服务端读字节、本 BFF 代理下发。
   */
  @Get('invoices/:id/pdf/content')
  async downloadPdf(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const result = await this.billingPortal.requestRaw(
      'GET',
      `/billing/invoices/${encodeURIComponent(id)}/pdf/content`,
      undefined,
      undefined,
      forwardHeaders(req),
    );
    for (const [name, value] of Object.entries(result.headers)) {
      reply.header(name, value);
    }
    reply.status(result.status).send(result.body);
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
    'x-forwarded-host':
      firstHeader(req.headers['x-forwarded-host']) || firstHeader(req.headers.host),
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
