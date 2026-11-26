import { Body, Controller, Get, HttpCode, Optional, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ENTERPRISE_ADMIN_PERMISSION, EnterpriseAdminError as E,
  enterpriseAdminOwnerLookupSchema, enterpriseAdminCheckSchema, enterpriseAdminEmptySchema, enterpriseAdminCreationSchema,
  enterpriseAdminResolveSchema, enterpriseAdminListSchema, enterpriseAdminRecoveryScanSchema, enterpriseAdminHistorySchema } from '@ruidong/shared';
import { Public } from '../common/decorators/public.decorator';
import { subjectFailure } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { EnterpriseAdminAccessGuard } from './enterprise-admin-access.guard';
import { EnterpriseAdminAuditService, AuditRequest } from '../enterprise-admin/enterprise-admin-audit.service';
import { EnterpriseAdminUploadService } from '../enterprise-admin/enterprise-admin-upload.service';
import { parseStrictLicenseMultipart } from '../enterprise-verify/strict-license-multipart';
import { RequireForwardedAdminPermission } from './forwarded-admin-permission.decorator';
import { EnterpriseAdminCreationInternalService } from './enterprise-admin-creation-internal.service';
import { EnterpriseAdminAdmissionService } from './enterprise-admin-admission.service';
import { EnterpriseAdminCompletionService } from '../enterprise-admin/enterprise-admin-completion.service';
import { EnterpriseAdminRecoveryService } from './enterprise-admin-recovery.service';
import { VerificationService } from '../verification/verification.service';

function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) subjectFailure(E.INVALID_INPUT, '请求字段或格式不正确', 400);
  return result.data;
}

@Controller('internal/user/admin/enterprise-admin-creations')
@Public()
@UseGuards(EnterpriseAdminAccessGuard)
@RequireForwardedAdminPermission(ENTERPRISE_ADMIN_PERMISSION)
export class EnterpriseAdminCreationInternalController {
  constructor(private readonly service: EnterpriseAdminCreationInternalService, private readonly uploads: EnterpriseAdminUploadService,
    private readonly audit: EnterpriseAdminAuditService, @Optional() private readonly admission?: EnterpriseAdminAdmissionService,
    @Optional() private readonly completion?: EnterpriseAdminCompletionService,
    @Optional() private readonly recovery?: EnterpriseAdminRecoveryService,
    @Optional() private readonly verification?: VerificationService) {}
  @Get(':requestId/license-file') async acceptedLicense(@Param('requestId') id: string, @Req() req: FastifyRequest & AuditRequest, @Res() reply: FastifyReply) {
    const file = await this.audit.attempt(this.audit.context(req), 'LICENSE_READ_REJECTED', async () => {
      parse(z.string().uuid(), id);
      if (!this.completion || !this.verification) subjectFailure(E.DISABLED, '文件读取未就绪', 503);
      return this.verification.getEnterpriseLicenseFile(await this.completion.licenseVerificationId(id));
    });
    const name = file.filename.replace(/[^\w.\-一-龥]/g, '_').slice(0, 128);
    return reply.header('Content-Type', file.contentType).header('Content-Length', String(file.size)).header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff').header('Content-Security-Policy', 'sandbox')
      .header('Content-Disposition', `inline; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`).send(file.body);
  }
  @Post(':requestId/retry') @HttpCode(202) async retry(@Param('requestId') id: string, @Body() body: unknown, @Req() req: FastifyRequest & AuditRequest) {
    const ctx = this.audit.context(req);
    return this.audit.attempt(ctx, 'RETRY_REJECTED', async () => {
      parse(z.string().uuid(), id); parse(enterpriseAdminEmptySchema, body);
      if (!this.recovery) subjectFailure(E.DISABLED, '重试服务未就绪', 503);
      return { code: 0, message: 'ok', data: await this.recovery.retry(ctx, id) };
    });
  }
  @Post(':requestId/recover') @HttpCode(202) async recover(@Param('requestId') id: string, @Body() body: unknown, @Req() req: FastifyRequest & AuditRequest) {
    const ctx = this.audit.context(req);
    return this.audit.attempt(ctx, 'RECOVERY_REJECTED', async () => {
      parse(z.string().uuid(), id); parse(enterpriseAdminEmptySchema, body);
      if (!this.recovery) subjectFailure(E.DISABLED, '恢复服务未就绪', 503);
      return { code: 0, message: 'ok', data: await this.recovery.recover(ctx, id) };
    });
  }
  @Get(':requestId/recovery') async recoveryReport(@Param('requestId') id: string, @Req() req: FastifyRequest & AuditRequest) {
    return this.audit.attempt(this.audit.context(req), 'RECORD_READ_REJECTED', async () => {
      if (!this.recovery) subjectFailure(E.DISABLED, '巡检服务未就绪', 503);
      return { code: 0, message: 'ok', data: await this.recovery.inspect(parse(z.string().uuid(), id)) };
    });
  }
  @Get('recovery-inspection') async recoveryInspection(@Query() query: unknown, @Req() req: FastifyRequest & AuditRequest) {
    return this.audit.attempt(this.audit.context(req), 'RECORD_READ_REJECTED', async () => {
      if (!this.recovery) subjectFailure(E.DISABLED, '巡检服务未就绪', 503);
      return { code: 0, message: 'ok', data: await this.recovery.scan(parse(enterpriseAdminRecoveryScanSchema, query)) };
    });
  }
  @Post() @HttpCode(202) async create(@Body() body: unknown, @Req() req: FastifyRequest & AuditRequest) {
    const ctx = this.audit.context(req);
    const detail: Record<string, unknown> = {};
    return this.audit.attempt(ctx, 'ADMISSION_REJECTED', async () => {
      const input = parse(enterpriseAdminCreationSchema, body);
      ctx.idempotencyKey = input.idempotencyKey;
      Object.assign(detail, this.audit.subjectDetail(input.uscc), { ownerUserId: input.ownerUserId, sessionId: input.uploadSessionId, uploadId: input.licenseUploadId });
      if (!this.admission) subjectFailure(E.DISABLED, '受理服务未就绪', 503);
      return { code: 0, message: 'ok', data: await this.admission.admit(ctx, input) };
    }, detail);
  }
  @Post('resolve') async resolve(@Body() body: unknown, @Req() req: FastifyRequest & AuditRequest) {
    const ctx = this.audit.context(req);
    return this.audit.attempt(ctx, 'RECORD_READ_REJECTED', async () => {
      if (!this.completion || !ctx.operatorId) subjectFailure(E.DISABLED, '记录查询未就绪', 503);
      return { code: 0, message: 'ok', data: await this.completion.resolve(ctx.operatorId, parse(enterpriseAdminResolveSchema, body).idempotencyKey) };
    });
  }
  @Get() async list(@Query() query: unknown, @Req() req: FastifyRequest & AuditRequest) {
    return this.audit.attempt(this.audit.context(req), 'RECORD_READ_REJECTED', async () => {
      if (!this.completion) subjectFailure(E.DISABLED, '记录查询未就绪', 503);
      return { code: 0, message: 'ok', data: await this.completion.list(parse(enterpriseAdminListSchema, query)) };
    });
  }
  @Get(':requestId') async record(@Param('requestId') id: string, @Req() req: FastifyRequest & AuditRequest) {
    return this.audit.attempt(this.audit.context(req), 'RECORD_READ_REJECTED', async () => {
      if (!this.completion) subjectFailure(E.DISABLED, '记录查询未就绪', 503);
      return { code: 0, message: 'ok', data: await this.completion.record(parse(z.string().uuid(), id)) };
    });
  }
  @Get(':requestId/history') async history(@Param('requestId') id: string, @Query() query: unknown, @Req() req: FastifyRequest & AuditRequest) {
    return this.audit.attempt(this.audit.context(req), 'RECORD_READ_REJECTED', async () => {
      if (!this.completion) subjectFailure(E.DISABLED, '记录查询未就绪', 503);
      return {code:0,message:'ok',data:await this.completion.history(parse(z.string().uuid(),id),parse(enterpriseAdminHistorySchema,query))};
    });
  }
  @Get('capabilities') async capabilities() { return { code: 0, message: 'ok', data: await this.service.capabilities() }; }
  @Post('owner-lookup') async ownerLookup(@Body() body: unknown, @Req() req: FastifyRequest & AuditRequest) {
    const ctx = this.audit.context(req);
    return this.audit.attempt(ctx, 'LOOKUP_REJECTED', async () => {
      const input = parse(enterpriseAdminOwnerLookupSchema, body);
      const data = await this.service.ownerLookup(input.phone);
      if (!data.eligible && data.reasonCode) await this.audit.rejected(ctx, 'LOOKUP_REJECTED', data.reasonCode,
        data.owner ? { ownerUserId: data.owner.userId } : {});
      return { code: 0, message: 'ok', data };
    });
  }
  @Post('check') async check(@Body() body: unknown, @Req() req: FastifyRequest & AuditRequest) {
    const detail: Record<string, unknown> = {};
    const ctx = this.audit.context(req);
    return this.audit.attempt(ctx, 'CHECK_REJECTED', async () => {
      const input = parse(enterpriseAdminCheckSchema, body); Object.assign(detail, this.audit.subjectDetail(input.uscc));
      return { code: 0, message: 'ok', data: await this.service.check(ctx, input) };
    }, detail);
  }
  @Post('upload-sessions') async createUploadSession(@Body() body: unknown, @Req() req: FastifyRequest & AuditRequest) {
    const ctx = this.audit.context(req);
    return this.audit.attempt(ctx, 'UPLOAD_REJECTED', async () => {
      await this.service.requireEnabled(); parse(enterpriseAdminEmptySchema, body);
      return { code: 0, message: 'ok', data: await this.uploads.createSession(ctx) };
    });
  }
  @Post('upload-sessions/:sessionId/license') async uploadLicense(@Param('sessionId') sessionId: string, @Req() req: FastifyRequest & AuditRequest) {
    const ctx = this.audit.context(req);
    const detail: Record<string, unknown> = {};
    return this.audit.attempt(ctx, 'UPLOAD_REJECTED', async () => {
      await this.service.requireEnabled(); parse(z.string().uuid(), sessionId);
      detail.sessionId = sessionId;
      return { code: 0, message: 'ok', data: await this.uploads.upload(ctx, sessionId, parseStrictLicenseMultipart(req)) };
    }, detail);
  }
  @Get('upload-sessions/:sessionId/license/:uploadId/file') async readLicense(@Param('sessionId') sessionId: string,
    @Param('uploadId') uploadId: string, @Req() req: FastifyRequest & AuditRequest, @Res() reply: FastifyReply) {
    const ctx = this.audit.context(req);
    const detail: Record<string, unknown> = {};
    const file = await this.audit.attempt(ctx, 'LICENSE_READ_REJECTED', async () => {
      parse(z.string().uuid(), sessionId); parse(z.string().uuid(), uploadId);
      Object.assign(detail, { sessionId, uploadId });
      return this.uploads.read(ctx, sessionId, uploadId);
    }, detail);
    const ascii = file.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff').header('Content-Security-Policy', 'sandbox')
      .header('Content-Type', file.contentType).header('Content-Disposition', `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`)
      .send(file.body);
  }
}
