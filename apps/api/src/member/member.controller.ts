import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  BadRequestException,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { MemberService } from './member.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CurrentTenantId } from '../common/decorators/current-tenant.decorator';
import { RateLimitService } from '../common/rate-limit/rate-limit.service';
import {
  ApiResponse,
  InviteMemberResult,
  transferEnterpriseOwnerSchema,
  WorkspaceMember,
} from '@ruidong/shared';

@ApiTags('Members')
@Controller('members')
export class MemberController {
  constructor(
    private readonly memberService: MemberService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Get()
  async list(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId?: string,
  ): Promise<ApiResponse<WorkspaceMember[]>> {
    const members = await this.memberService.listMembers(userId, tenantId);
    return { code: 0, message: 'ok', data: members };
  }

  @Post('invite')
  async invite(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Body() body: unknown,
  ): Promise<ApiResponse<InviteMemberResult>> {
    const result = await this.memberService.inviteMember(userId, body, tenantId);
    return { code: 0, message: '邀请成功', data: result };
  }

  @Patch(':id')
  async update(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') memberId: string,
    @Body() body: { role?: string; status?: string },
  ): Promise<ApiResponse<WorkspaceMember>> {
    const member = await this.memberService.updateMember(userId, memberId, body, tenantId);
    return { code: 0, message: '更新成功', data: member };
  }

  @Post(':id/transfer-owner')
  @HttpCode(HttpStatus.OK)
  async transferOwner(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') memberId: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<ApiResponse<WorkspaceMember>> {
    const parsed = transferEnterpriseOwnerSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0].message);
    }
    await this.rateLimit.hit('member:transfer-owner:user', userId, 5, 600);
    await this.rateLimit.hit('member:transfer-owner:ip', req.ip, 10, 600);
    const member = await this.memberService.transferEnterpriseOwner(
      userId,
      memberId,
      parsed.data.code,
      tenantId,
    );
    return { code: 0, message: '企业管理员已转让', data: member };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async remove(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') memberId: string,
  ): Promise<ApiResponse<null>> {
    await this.memberService.removeMember(userId, memberId, tenantId);
    return { code: 0, message: '已移除', data: null };
  }
}
