import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { FastifyRequest } from 'fastify';
import { VerificationType } from '@prisma/client';
import { ApiResponse, verificationSubmitSchema } from '@ruidong/shared';
import { CurrentTenantId } from '../common/decorators/current-tenant.decorator';
import {
  VerificationService,
  type EnterpriseWorkspaceVerificationStatus,
} from './verification.service';
import { RateLimitService } from '../common/rate-limit/rate-limit.service';
import { EnterpriseVerificationFileService } from '../enterprise-verify/enterprise-verification-file.service';
import { parseSingleFileMultipart } from '../enterprise-verify/multipart.util';

interface VerificationItem {
  type: string;
  status: string;
  verifiedAt: Date | null;
  /** 以下为脱敏/公开字段，供 profile「认证信息」展示 */
  realNameMasked: string | null;
  idCardMasked: string | null;
  enterpriseName: string | null;
  uscc: string | null;
}

function currentUserId(req: FastifyRequest): string {
  const id = (req as unknown as { user?: { id?: string } }).user?.id;
  if (!id) throw new UnauthorizedException('未登录');
  return id;
}

@ApiTags('Verification')
@Controller('verification')
export class VerificationController {
  constructor(
    private readonly verification: VerificationService,
    private readonly rateLimit: RateLimitService,
    private readonly licenseFiles: EnterpriseVerificationFileService,
  ) {}

  /** 查询当前用户实名明细，以及当前企业 tenant 对成员生效的认证状态。 */
  @Get('status')
  async status(
    @Req() req: FastifyRequest,
    @CurrentTenantId() tenantId?: string,
  ): Promise<ApiResponse<{
    items: VerificationItem[];
    enterpriseWorkspace: EnterpriseWorkspaceVerificationStatus | null;
  }>> {
    const userId = currentUserId(req);
    const [records, enterpriseWorkspace] = await Promise.all([
      this.verification.getLocalStatus(userId),
      this.verification.getEnterpriseWorkspaceVerificationStatus(userId, tenantId),
    ]);
    const items = records.map((r) => ({
      type: r.type,
      status: r.status,
      verifiedAt: r.verifiedAt,
      realNameMasked: r.realNameMasked,
      idCardMasked: r.idCardMasked,
      enterpriseName: r.enterpriseName,
      uscc: r.uscc,
    }));
    return { code: 0, message: 'ok', data: { items, enterpriseWorkspace } };
  }

  /**
   * 提交实名认证信息（个人 / 企业）。
   * 个人支持 idType：'MAINLAND'（内地二代身份证，缺省）| 'HMT'（港澳台居民居住证）。
   * 真实模式（REALNAME_FAKE_PASS=false）经阿里云核验，一致才通过；
   * 过渡开关 REALNAME_FAKE_PASS=true 时 fake 直通（仅联调）。
   */
  @Post('submit')
  async submit(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<ApiResponse<{ verified: boolean; type: string }>> {
    const userId = currentUserId(req);

    // 限流：userId + IP 双维度（10 次/10 分钟、20 次/10 分钟）。实名提交会触达阿里云付费核验，
    // 不限流可被当作「姓名↔证件号」配对校验 oracle 批量试探，亦防超长输入打外部依赖。
    await this.rateLimit.hit('verification:submit:user', userId, 10, 600);
    await this.rateLimit.hit('verification:submit:ip', req.ip, 20, 600);

    const parsed = verificationSubmitSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }

    const type =
      parsed.data.type === 'ENTERPRISE'
        ? VerificationType.ENTERPRISE
        : VerificationType.PERSONAL;

    const result = await this.verification.submitVerification(
      userId,
      type,
      {
        realName: parsed.data.realName,
        idCard: parsed.data.idCard,
        enterpriseName: parsed.data.enterpriseName,
        uscc: parsed.data.uscc,
        idType: parsed.data.idType,
        consentVersion: parsed.data.consentVersion,
        licenseFileId: parsed.data.licenseFileId,
      },
      { ip: req.ip, userAgent: req.headers['user-agent'] },
    );
    return { code: 0, message: 'ok', data: result };
  }

  /**
   * 企业实名：上传营业执照（multipart）。发生在 /verification/submit 之前（两阶段，M0 §10.1.7）。
   * 服务端转存对象存储，返回 { licenseFileId } 供 submit 携带。
   */
  @Post('enterprise/license')
  async uploadLicense(
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<{ licenseFileId: string }>> {
    const userId = currentUserId(req);
    await this.rateLimit.hit('verification:license:user', userId, 20, 600);
    await this.rateLimit.hit('verification:license:ip', req.ip, 40, 600);

    const parsed = await parseSingleFileMultipart(req);
    const data = await this.licenseFiles.uploadLicense({
      userId,
      filename: parsed.filename,
      contentType: parsed.contentType,
      body: parsed.body,
    });
    return { code: 0, message: 'ok', data };
  }

  /**
   * 企业实名：上传公对公转账截图（multipart）。复用营业执照同款校验（大小/扩展名/magic-byte/sha256），
   * kind=payment_proof。返回 { fileId } 供 payment/submit 携带（方案 §4.2）。
   */
  @Post('enterprise/payment-proof')
  async uploadPaymentProof(
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<{ fileId: string }>> {
    const userId = currentUserId(req);
    await this.rateLimit.hit('verification:payment-proof:user', userId, 20, 600);
    await this.rateLimit.hit('verification:payment-proof:ip', req.ip, 40, 600);

    const parsed = await parseSingleFileMultipart(req);
    const data = await this.licenseFiles.uploadPaymentProof({
      userId,
      filename: parsed.filename,
      contentType: parsed.contentType,
      body: parsed.body,
    });
    return { code: 0, message: 'ok', data };
  }

  /**
   * 企业实名：提交对公打款金额 → 待审核（方案 §4.2）。paymentAmount 必填；
   * paymentProofFileId 仅兼容旧截图流程。置 PENDING_REVIEW，落 PAYMENT_SUBMITTED 事件。
   * 不受 flag 门控（在途单可走完）。限流。
   */
  @Post('enterprise/payment/submit')
  async submitPaymentProof(
    @Req() req: FastifyRequest,
    @Body() body: { paymentProofFileId?: string; paymentReference?: string; paymentAmount?: number | string },
  ): Promise<ApiResponse<unknown>> {
    const userId = currentUserId(req);
    await this.rateLimit.hit('verification:payment-submit:user', userId, 10, 600);
    await this.rateLimit.hit('verification:payment-submit:ip', req.ip, 20, 600);
    return {
      code: 0,
      message: 'ok',
      data: await this.verification.submitPaymentProof(userId, body),
    };
  }

  /** 企业开通聚合态（M0 §10.2.1，人工审核改造后含 review 维度）。 */
  @Get('enterprise/status')
  async enterpriseStatus(@Req() req: FastifyRequest): Promise<ApiResponse<unknown>> {
    const userId = currentUserId(req);
    return { code: 0, message: 'ok', data: await this.verification.getEnterpriseStatus(userId) };
  }

  /** 企业开通重试（仅 FAILED_RETRYABLE，M0 §10.2.1）。 */
  @Post('enterprise/provision/retry')
  async retryProvisioning(@Req() req: FastifyRequest): Promise<ApiResponse<unknown>> {
    const userId = currentUserId(req);
    await this.rateLimit.hit('verification:retry:user', userId, 10, 600);
    return {
      code: 0,
      message: 'ok',
      data: await this.verification.retryEnterpriseProvisioning(userId),
    };
  }

}
