import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiResponse, type DeploymentConfigSnapshot } from '@ruidong/shared';
import { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../common/decorators/public.decorator';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { VerificationService } from '../verification/verification.service';
import {
  NoForwardedAdminPermissionRequired,
  RequireForwardedAdminPermission,
} from './forwarded-admin-permission.decorator';
import { BillingAccountClient } from '../billing/billing-account.client';
import { ForwardedAdminPermissionGuard } from './forwarded-admin-permission.guard';
import { InternalTokenGuard } from './internal-token.guard';
import { UserAdminInternalService } from './user-admin-internal.service';
import type { SubscriptionIdentityTargetInput } from './user-admin-internal.service';
import { AnnouncementService } from '../announcements/announcement.service';

type InternalAdminRequest = FastifyRequest & {
  adminContext?: {
    adminId?: string;
  };
};

function adminActor(req: InternalAdminRequest): string {
  const adminId = req.adminContext?.adminId?.trim();
  if (!adminId) throw new BadRequestException('缺少管理员上下文');
  return adminId;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function contentDispositionInline(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'license';
  return `inline; filename="${fallback}"; filename*=UTF-8''${encodeRFC5987(filename)}`;
}

function encodeRFC5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * 供 admin 控制台与 billing 服务调用的 internal API（caller 绑定 + 专属 token 鉴权）。
 * 边界约定：admin 不直连 user 库，对用户域数据的读写一律经此入口；
 * 本控制器暴露用户身份管理、运行时配置下发与实名状态只读，不暴露实名明文。
 */
@ApiTags('User Admin Internal')
@Controller('internal/user/admin')
@Public()
@UseGuards(InternalTokenGuard, ForwardedAdminPermissionGuard)
export class UserAdminInternalController {
  constructor(
    private readonly runtimeConfig: RuntimeConfigService,
    private readonly verificationService: VerificationService,
    private readonly userAdmin: UserAdminInternalService,
    private readonly billingAccount: BillingAccountClient,
    private readonly announcements: AnnouncementService,
  ) {}

  @RequireForwardedAdminPermission('admin.page.users.view')
  @Get('users')
  async listUsers(@Query() query: { page?: string; pageSize?: string }): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.userAdmin.listUsers(
        parsePositiveInt(query.page, 1),
        parsePositiveInt(query.pageSize, 20),
      ),
    };
  }

  @RequireForwardedAdminPermission('admin.page.dashboard.view')
  @Get('users/stats')
  async getUserStats(): Promise<ApiResponse<unknown>> {
    return { code: 0, message: 'ok', data: await this.userAdmin.getUserStats() };
  }

  // 按 id 批量取联系方式。用 POST 而非 GET：id 列表可能到 200 个,放 query 会撑爆 URL。
  @RequireForwardedAdminPermission('admin.page.users.view')
  @Post('users/contacts-by-ids')
  async getContactsByIds(@Body() body: { ids?: unknown }): Promise<ApiResponse<unknown>> {
    const ids = Array.isArray(body?.ids)
      ? body.ids.filter((id): id is string => typeof id === 'string')
      : null;
    if (!ids) throw new BadRequestException('ids 必须是字符串数组');
    return { code: 0, message: 'ok', data: await this.userAdmin.getContactsByIds(ids) };
  }

  @RequireForwardedAdminPermission('admin.page.subscription_accounts.view')
  @Post('users/subscription-identity-targets')
  async resolveSubscriptionIdentityTargets(
    @Body() body: { accounts?: unknown },
  ): Promise<ApiResponse<unknown>> {
    if (!Array.isArray(body?.accounts)) {
      throw new BadRequestException('accounts 必须是数组');
    }
    const accounts: SubscriptionIdentityTargetInput[] = body.accounts.map((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new BadRequestException('accounts 项必须是对象');
      }
      const item = raw as Record<string, unknown>;
      if (typeof item.key !== 'string' || typeof item.creatorUserId !== 'string') {
        throw new BadRequestException('accounts 项缺少 key 或 creatorUserId');
      }
      const optionalString = (key: string): string | null =>
        typeof item[key] === 'string' ? item[key].trim() || null : null;
      return {
        key: item.key,
        creatorUserId: item.creatorUserId,
        tenantId: optionalString('tenantId'),
        tenantType: optionalString('tenantType'),
        accountName: optionalString('accountName'),
        billingAccountId: optionalString('billingAccountId'),
      };
    });
    return {
      code: 0,
      message: 'ok',
      data: await this.userAdmin.resolveSubscriptionIdentityTargets(accounts),
    };
  }

  @NoForwardedAdminPermissionRequired()
  @Post('users/finance-contacts-by-ids')
  async getFinanceContactsByIds(@Body() body: { ids?: unknown }): Promise<ApiResponse<unknown>> {
    const ids = Array.isArray(body?.ids)
      ? body.ids.filter((id): id is string => typeof id === 'string')
      : null;
    if (!ids) throw new BadRequestException('ids 必须是字符串数组');
    return { code: 0, message: 'ok', data: await this.userAdmin.getContactsByIds(ids) };
  }

  @NoForwardedAdminPermissionRequired()
  @Post('users/finance-search-ids')
  async findFinanceUserIdsByContact(
    @Body() body: { value?: unknown },
  ): Promise<ApiResponse<{ ids: string[] }>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.userAdmin.findFinanceUserIdsByContact(body?.value),
    };
  }

  @RequireForwardedAdminPermission('admin.page.users.view')
  @Get('users/search')
  async searchUsers(@Query() query: {
    search?: string;
    status?: string;
    role?: string;
    provider?: string;
    page?: string;
    pageSize?: string;
  }): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.userAdmin.searchUsers({
        search: query.search,
        status: query.status,
        role: query.role,
        provider: query.provider,
        page: parsePositiveInt(query.page, 1),
        pageSize: parsePositiveInt(query.pageSize, 20),
      }),
    };
  }

  @RequireForwardedAdminPermission('admin.page.users.view')
  @Get('users/:id/overview')
  async getUserOverview(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    return { code: 0, message: 'ok', data: await this.userAdmin.getUserOverview(id) };
  }

  @RequireForwardedAdminPermission('admin.page.users.view')
  @Get('users/:id/subscriptions')
  async getUserSubscriptions(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    return { code: 0, message: 'ok', data: await this.userAdmin.getUserSubscriptions(id) };
  }

  @RequireForwardedAdminPermission('admin.page.users.view')
  @Get('users/:id/api-keys')
  async getUserApiKeys(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    return { code: 0, message: 'ok', data: await this.userAdmin.getUserApiKeys(id) };
  }

  @RequireForwardedAdminPermission('admin.page.users.view')
  @Get('users/:id/audit-logs')
  async getUserAuditLogs(
    @Param('id') id: string,
    @Query() query: { page?: string; pageSize?: string },
  ): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.userAdmin.getUserAuditLogs(
        id,
        parsePositiveInt(query.page, 1),
        parsePositiveInt(query.pageSize, 20),
      ),
    };
  }

  @RequireForwardedAdminPermission('admin.page.users.manage')
  @Post('users')
  async createUser(
    @Body() body: {
      email?: string;
      nickname?: string;
      phone?: string;
      role?: string;
    },
    @Req() req: InternalAdminRequest,
  ): Promise<ApiResponse<unknown>> {
    const data = { ...(body as typeof body & { performedBy?: string }) };
    delete data.performedBy;
    return {
      code: 0,
      message: '身份已创建',
      data: await this.userAdmin.createUser(data, adminActor(req)),
    };
  }

  @RequireForwardedAdminPermission('admin.page.users.manage')
  @Put('users/:id')
  async updateUser(
    @Param('id') id: string,
    @Body() body: {
      email?: string;
      nickname?: string;
      phone?: string;
      role?: string;
      isActive?: boolean;
    },
    @Req() req: InternalAdminRequest,
  ): Promise<ApiResponse<unknown>> {
    const data = { ...(body as typeof body & { performedBy?: string }) };
    delete data.performedBy;
    return {
      code: 0,
      message: '用户已更新',
      data: await this.userAdmin.updateUser(id, data, adminActor(req)),
    };
  }

  @RequireForwardedAdminPermission('admin.page.users.manage')
  @Post('users/:id/adjust-balance')
  async adjustBalance(
    @Param('id') userId: string,
    @Body() body: { amountCents?: number; description?: string; idempotencyKey?: string },
  ): Promise<ApiResponse<unknown>> {
    if (typeof body.amountCents !== 'number' || !Number.isInteger(body.amountCents)) {
      throw new BadRequestException('amountCents 必须为整数分值');
    }
    const idempotencyKey = body.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new BadRequestException('idempotencyKey 必填');
    }
    const user = await this.userAdmin.getUser(userId) as {
      id?: string;
      email?: string | null;
      phone?: string | null;
      nickname?: string | null;
      isActive?: boolean | null;
    };
    const data = await this.billingAccount.adjustBalance(userId, {
      amountCents: body.amountCents,
      description: body.description?.trim() || '管理员调额',
      idempotencyKey,
      user: {
        id: user.id ?? userId,
        email: user.email ?? null,
        phone: user.phone ?? null,
        nickname: user.nickname ?? null,
        isActive: user.isActive ?? null,
      },
    });
    return { code: 0, message: '调额成功', data };
  }

  @RequireForwardedAdminPermission('admin.page.users.manage')
  @Post('users/:id/toggle-status')
  async toggleUserStatus(
    @Param('id') id: string,
    @Req() req: InternalAdminRequest,
  ): Promise<ApiResponse<unknown>> {
    const result = await this.userAdmin.toggleUserStatus(id, adminActor(req));
    return { code: 0, message: result.message, data: result.data };
  }

  @RequireForwardedAdminPermission('admin.page.users.manage')
  @Post('users/:id/reset-password')
  async resetUserPassword(
    @Param('id') id: string,
    @Req() req: InternalAdminRequest,
  ): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: '密码已重置',
      data: await this.userAdmin.resetUserPassword(id, adminActor(req)),
    };
  }

  @RequireForwardedAdminPermission('admin.page.users.manage')
  @Post('users/:id/ban')
  async banUser(
    @Param('id') userId: string,
    @Body() body: { reason?: string },
    @Req() req: InternalAdminRequest,
  ): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: '用户已封禁',
      data: await this.userAdmin.banUser(
        userId,
        body.reason,
        adminActor(req),
      ),
    };
  }

  @RequireForwardedAdminPermission('admin.page.users.manage')
  @Post('users/:id/unban')
  async unbanUser(
    @Param('id') userId: string,
    @Req() req: InternalAdminRequest,
  ): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: '用户已解封',
      data: await this.userAdmin.unbanUser(userId, adminActor(req)),
    };
  }

  @RequireForwardedAdminPermission('admin.page.system_config.manage')
  @Post('provisioning/api-key-outbox/:id/redrive')
  async redriveApiKeyProvisioningJob(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: '任务已重置',
      data: await this.userAdmin.redriveApiKeyProvisioningJob(id),
    };
  }

  @RequireForwardedAdminPermission('admin.page.system_config.manage')
  @Post('provisioning/onboarding-outbox/:id/redrive')
  async redriveOnboardingProvisioningJob(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: '任务已重置',
      data: await this.userAdmin.redriveOnboardingProvisioningJob(id),
    };
  }

  @RequireForwardedAdminPermission('admin.page.system_config.manage')
  @Post('provisioning/user-mirror-outbox/:id/redrive')
  async redriveUserMirrorJob(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: '任务已重置',
      data: await this.userAdmin.redriveUserMirrorJob(id),
    };
  }

  @RequireForwardedAdminPermission('admin.page.system_config.manage')
  @Post('backfill-users')
  async backfillUsers(
    @Body() body: { users?: Array<{ email: string; externalId: string; nickname?: string }> },
  ): Promise<ApiResponse<unknown>> {
    if (!Array.isArray(body.users) || body.users.length === 0) {
      throw new BadRequestException('users 数组不能为空');
    }
    if (body.users.length > 500) {
      throw new BadRequestException('单次最多导入 500 个用户');
    }
    return { code: 0, message: 'ok', data: await this.userAdmin.backfillUsers(body.users) };
  }

  @RequireForwardedAdminPermission('admin.page.api_keys.view')
  @Get('api-keys')
  async listApiKeys(@Query() query: {
    page?: string;
    pageSize?: string;
    search?: string;
    email?: string;
    status?: string;
  }): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.userAdmin.listApiKeys({
        page: parsePositiveInt(query.page, 1),
        pageSize: parsePositiveInt(query.pageSize, 20),
        search: query.search,
        email: query.email,
        status: query.status,
      }),
    };
  }

  @RequireForwardedAdminPermission('admin.page.api_keys.manage')
  @Patch('api-keys/:id/status')
  async updateApiKeyStatus(
    @Param('id') id: string,
    @Body() body: { isActive?: boolean },
  ): Promise<ApiResponse<unknown>> {
    if (typeof body.isActive !== 'boolean') {
      throw new BadRequestException('isActive 必须是 boolean');
    }
    const data = await this.userAdmin.updateApiKeyStatus(id, body.isActive);
    return { code: 0, message: body.isActive ? '已启用' : '已停用', data };
  }

  @RequireForwardedAdminPermission('admin.page.api_keys.manage')
  @Delete('api-keys/:id')
  async revokeApiKey(@Param('id') id: string): Promise<ApiResponse<null>> {
    await this.userAdmin.revokeApiKey(id);
    return { code: 0, message: '已吊销', data: null };
  }

  @RequireForwardedAdminPermission('admin.page.system_config.manage')
  @Put('deployment-config')
  async syncDeploymentConfig(
    @Body() body: unknown,
  ): Promise<ApiResponse<DeploymentConfigSnapshot>> {
    const config = await this.runtimeConfig.applyDeploymentConfig(body);
    return { code: 0, message: '部署配置已同步', data: config };
  }

  /**
   * 实名状态只读查询（admin 查看 / billing 兜底校验用）。
   * 只返回状态与脱敏字段，身份明文本就不落库，更不会经此外泄。
   */
  @RequireForwardedAdminPermission('admin.data.user_verifications.view')
  @Get('users/:id/verifications')
  async getUserVerifications(@Param('id') userId: string): Promise<
    ApiResponse<
      Array<{
        id: string;
        type: string;
        status: string;
        realNameMasked: string | null;
        idCardMasked: string | null;
        enterpriseName: string | null;
        uscc: string | null;
        verifiedAt: Date | null;
        provisioningStatus: string | null;
        verificationBadgeStatus: string;
        reviewStatus: string | null;
        provisioningLastError: string | null;
        tenantId: string | null;
        billingAccountId: string | null;
      }>
    >
  > {
    // 稳定排序（VERIFIED 优先、verifiedAt desc、createdAt desc）+ 附 provisioning 视图（M0 §10.2.2）。
    const data = await this.verificationService.getLocalStatusForAdmin(userId);
    return { code: 0, message: 'ok', data };
  }

  /**
   * 企业认证人工审核队列列表（admin 待审核数据源，方案 §4.2）。approve 前尚无 billing account，
   * 故队列必须来自 user application list，不能依赖 billing 企业账户列表。
   * 非敏感字段（不含证照/凭证 URL），forwarded permission 用 admin.page.users.view。
   * 注意：静态列表路由声明在 `:id` 详情路由之前，避免被动态路由吞掉。
   */
  @RequireForwardedAdminPermission('admin.page.enterprise_accounts.view')
  @Get('enterprise-onboarding-applications')
  async listEnterpriseOnboardingApplications(
    @Query() query: {
      reviewStatus?: string;
      provisioningStatus?: string;
      search?: string;
      userId?: string;
      page?: string;
      pageSize?: string;
    },
  ): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.verificationService.listEnterpriseOnboardingApplications({
        reviewStatus: query.reviewStatus,
        provisioningStatus: query.provisioningStatus,
        search: query.search,
        userId: query.userId,
        page: parsePositiveInt(query.page, 1),
        pageSize: parsePositiveInt(query.pageSize, 20),
      }),
    };
  }

  /**
   * 企业认证人工审核详情（admin 审核抽屉数据源，方案 §4.2）。聚合实名、review、provisioning、凭证元数据；
   * 敏感 URL 不在详情内直接返回（另走 payment-proof-url / license-url）。
   */
  @RequireForwardedAdminPermission('admin.page.enterprise_accounts.view')
  @Get('enterprise-onboarding-applications/:id')
  async getEnterpriseOnboardingApplication(
    @Param('id') id: string,
  ): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.verificationService.getEnterpriseOnboardingApplication(id),
    };
  }

  /**
   * 企业营业执照短时效 signed URL（admin 查看；object key 不外发，M0 §10.2.2）。
   * 权限收紧（v5.6/v5.7）：营业执照属敏感凭证，从泛 admin.page.users.view 提到 admin.page.enterprise_accounts.review 级
   * （发布需「权限先行」：先给运营角色补 review 权限再让收紧生效，见方案 §7.1）。
   */
  @RequireForwardedAdminPermission('admin.page.enterprise_accounts.review')
  @Get('enterprise-verifications/:verificationId/license-url')
  async getEnterpriseLicenseUrl(
    @Param('verificationId') verificationId: string,
  ): Promise<ApiResponse<{ url: string; expiresInSeconds: number }>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.verificationService.getEnterpriseLicenseUrl(verificationId),
    };
  }

  /**
   * 企业营业执照二进制代理（admin 查看）：服务端读取对象存储并返回文件流。
   * 兼容 S3 / 阿里云 OSS，避免浏览器直连对象存储 signed URL 被 bucket policy 拒绝。
   */
  @RequireForwardedAdminPermission('admin.page.enterprise_accounts.review')
  @Get('enterprise-verifications/:verificationId/license-file')
  async getEnterpriseLicenseFile(
    @Param('verificationId') verificationId: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const file = await this.verificationService.getEnterpriseLicenseFile(verificationId);
    reply
      .header('Content-Type', file.contentType)
      .header('Content-Length', String(file.size))
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', contentDispositionInline(file.filename));
    await reply.send(file.body);
  }

  /**
   * 企业转账凭证短时效 signed URL（admin 审核查看；object key 不外发，方案 §4.2）。
   * 敏感财务凭证，forwarded permission=admin.page.enterprise_accounts.review。
   */
  @RequireForwardedAdminPermission('admin.page.enterprise_accounts.review')
  @Get('enterprise-verifications/:verificationId/payment-proof-url')
  async getEnterprisePaymentProofUrl(
    @Param('verificationId') verificationId: string,
  ): Promise<ApiResponse<{ url: string; expiresInSeconds: number }>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.verificationService.getEnterprisePaymentProofUrl(verificationId),
    };
  }

  /**
   * 企业认证人工审核动作（方案 §4.2 第3点）：approve（幂等→startProvisioning）/ reject（带分类）/
   * void（仅翻审核态，不碰 billing）。forwarded permission=admin.page.enterprise_accounts.review。
   */
  @RequireForwardedAdminPermission('admin.page.enterprise_accounts.review')
  @Post('enterprise-verifications/:verificationId/review')
  async reviewEnterpriseVerification(
    @Param('verificationId') verificationId: string,
    @Body() body: {
      action?: 'approve' | 'reject' | 'void';
      rejectCategory?: 'payment_proof' | 'enterprise_info';
      rejectReason?: string;
      note?: string;
    },
    @Req() req: InternalAdminRequest,
  ): Promise<ApiResponse<unknown>> {
    const action = body?.action;
    if (action !== 'approve' && action !== 'reject' && action !== 'void') {
      throw new BadRequestException('action 必须是 approve | reject | void 之一');
    }
    if (action === 'reject' && !body.rejectReason?.trim()) {
      throw new BadRequestException('驳回需填写原因');
    }
    return {
      code: 0,
      message: 'ok',
      data: await this.verificationService.reviewEnterpriseVerification(verificationId, {
        action,
        operatorId: adminActor(req),
        rejectCategory: body.rejectCategory,
        rejectReason: body.rejectReason,
        note: body.note,
      }),
    };
  }

  /**
   * 企业开通补救重试（admin 从详情页点重试；权威定位按 verificationId，M0 §10.2.6 provisioning retry）。
   * 权限点对齐 admin.page.users.manage（与 admin-api proxy / 企业账户页一致）；detach 这类系统级动作才用
   * system.manage。body 可带 userId：与该 provisioning 归属不一致则拒绝（更精确定位）。
   * 与对外 retry 复用同一 service 核心（同门控/同幂等/同聚合返回体），
   * operatorType=ADMIN 供审计。
   */
  @RequireForwardedAdminPermission('admin.page.enterprise_accounts.manage')
  @Post('enterprise-verifications/:verificationId/provision/retry')
  async retryEnterpriseProvisioning(
    @Param('verificationId') verificationId: string,
    @Body() body: { userId?: string; idempotencyKey?: string },
    @Req() req: InternalAdminRequest,
  ): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.verificationService.retryEnterpriseProvisioningByVerificationId(
        verificationId,
        {
          expectedUserId: body?.userId?.trim() || undefined,
          operatorId: adminActor(req),
        },
      ),
    };
  }

  @NoForwardedAdminPermissionRequired()
  @Post('users/:id/purchase-eligibility/assert')
  async assertUserCanPurchase(
    @Param('id') userId: string,
  ): Promise<ApiResponse<{ allowed: true }>> {
    await this.verificationService.assertCanPurchaseLegacy(userId);
    return {
      code: 0,
      message: 'ok',
      data: { allowed: true },
    };
  }

  @NoForwardedAdminPermissionRequired()
  @Post('users/:id/purchase-eligibility/assert-v2')
  async assertUserCanPurchaseV2(
    @Param('id') userId: string,
    @Body() body: { tenantId?: unknown },
  ): Promise<ApiResponse<{ allowed: true }>> {
    const tenantId = typeof body?.tenantId === 'string' ? body.tenantId.trim() : '';
    if (!tenantId) {
      throw new BadRequestException('tenantId 不能为空');
    }
    await this.verificationService.assertCanPurchase(userId, { tenantId });
    return {
      code: 0,
      message: 'ok',
      data: { allowed: true },
    };
  }


  @RequireForwardedAdminPermission('admin.page.announcements.manage')
  @Put('announcements/sync')
  async syncPortalAnnouncements(@Body() body: { items?: unknown; version?: unknown; validateOnly?: boolean }): Promise<ApiResponse<unknown>> {
    return {
      code: 0,
      message: 'ok',
      data: await this.announcements.replaceAll(body),
    };
  }

  @RequireForwardedAdminPermission('admin.page.announcements.view')
  @Post('announcements/read-counts')
  async getPortalAnnouncementReadCounts(@Body() body: { ids?: unknown }): Promise<ApiResponse<unknown>> {
    if (!Array.isArray(body?.ids) || body.ids.some((id) => typeof id !== 'string')) {
      throw new BadRequestException('ids 必须是字符串数组');
    }
    if (body.ids.length > 200) throw new BadRequestException('公告 id 数量不能超过 200');
    return {
      code: 0,
      message: 'ok',
      data: await this.announcements.readCounts(body.ids),
    };
  }

  @RequireForwardedAdminPermission('admin.page.users.view')
  @Get('users/:id')
  async getUser(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    return { code: 0, message: 'ok', data: await this.userAdmin.getUser(id) };
  }
}
