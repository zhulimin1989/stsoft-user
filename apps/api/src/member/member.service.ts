import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InviteMemberResult, WorkspaceMember } from '@ruidong/shared';
import { LogtoService } from '../auth/logto.service';
import { PrismaService } from '../prisma/prisma.service';
import { TenantService } from '../tenant/tenant.service';

@Injectable()
export class MemberService {
  constructor(
    private readonly tenantService: TenantService,
    private readonly logtoService: LogtoService,
    private readonly prisma: PrismaService,
  ) {}

  async listMembers(
    userId: string,
    tenantId?: string | null,
  ): Promise<WorkspaceMember[]> {
    return this.tenantService.listMembers(userId, tenantId);
  }

  async inviteMember(
    userId: string,
    body: unknown,
    tenantId?: string | null,
  ): Promise<InviteMemberResult> {
    return this.tenantService.inviteMember(userId, body, tenantId);
  }

  async updateMember(
    userId: string,
    memberId: string,
    data: { role?: string; status?: string },
    tenantId?: string | null,
  ): Promise<WorkspaceMember> {
    return this.tenantService.updateMember(userId, memberId, data, tenantId);
  }

  async removeMember(
    userId: string,
    memberId: string,
    tenantId?: string | null,
  ): Promise<void> {
    await this.tenantService.removeMember(userId, memberId, tenantId);
  }

  async transferEnterpriseOwner(
    userId: string,
    memberId: string,
    code: string,
    tenantId?: string | null,
  ): Promise<WorkspaceMember> {
    const owner = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        phone: true,
        isActive: true,
        deletedAt: true,
        identities: {
          where: { provider: { in: ['authing', 'logto'] } },
          select: { subject: true },
        },
      },
    });
    if (!owner || owner.deletedAt || !owner.isActive) {
      throw new NotFoundException('当前管理员账号不存在或已停用');
    }
    if (!owner.phone) {
      throw new BadRequestException('当前管理员账号未绑定手机号，无法完成安全验证');
    }
    if (owner.identities.length === 0) {
      throw new ConflictException('当前管理员账号缺少登录身份，请联系管理员处理');
    }

    const verified = await this.logtoService.verifyExistingPhoneCode(owner.phone, code, userId);
    if (!owner.identities.some((identity) => identity.subject === verified.identity.sub)) {
      throw new ForbiddenException('手机号验证码与当前管理员账号不匹配');
    }

    return this.tenantService.transferEnterpriseOwner(userId, memberId, tenantId);
  }
}
