import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiResponse, InviteMemberResult, Tenant, TenantContext, WorkspaceMember } from '@ruidong/shared';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CurrentTenantId } from '../common/decorators/current-tenant.decorator';
import { TenantService, WorkspaceReport } from './tenant.service';

@ApiTags('Tenants')
@Controller('tenants')
export class TenantController {
  constructor(private readonly tenantService: TenantService) {}

  @Get('context')
  async context(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId?: string,
  ): Promise<ApiResponse<TenantContext>> {
    const data = await this.tenantService.getContext(userId, tenantId);
    return { code: 0, message: 'ok', data };
  }

  @Get()
  async list(
    @CurrentUser('id') userId: string,
  ): Promise<ApiResponse<Tenant[]>> {
    const context = await this.tenantService.getContext(userId);
    return { code: 0, message: 'ok', data: context.tenants };
  }

  @Get('reports')
  async reports(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId?: string,
  ): Promise<ApiResponse<WorkspaceReport[]>> {
    const data = await this.tenantService.getWorkspaceReports(userId, tenantId);
    return { code: 0, message: 'ok', data };
  }

  @Post()
  async create(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Body() body: unknown,
  ): Promise<ApiResponse<Tenant>> {
    const data = await this.tenantService.createTenant(userId, body, tenantId);
    return { code: 0, message: '创建成功', data };
  }

  @Post(':tenantId/switch')
  async switch(
    @CurrentUser('id') userId: string,
    @Param('tenantId') tenantId: string,
  ): Promise<ApiResponse<TenantContext>> {
    const data = await this.tenantService.switchTenant(userId, tenantId);
    return { code: 0, message: '已切换团队', data };
  }

  @Patch(':tenantId')
  async update(
    @CurrentUser('id') userId: string,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<Tenant>> {
    const data = await this.tenantService.updateTenant(userId, tenantId, body);
    return { code: 0, message: '更新成功', data };
  }

  @Patch(':tenantId/allowance')
  async updateAllowance(
    @CurrentUser('id') userId: string,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<WorkspaceReport>> {
    const data = await this.tenantService.updateWorkspaceAllowance(userId, tenantId, body);
    return { code: 0, message: '更新成功', data };
  }

  @Delete(':tenantId')
  @HttpCode(HttpStatus.OK)
  async remove(
    @CurrentUser('id') userId: string,
    @Param('tenantId') tenantId: string,
  ): Promise<ApiResponse<null>> {
    await this.tenantService.deleteTenant(userId, tenantId);
    return { code: 0, message: '已删除', data: null };
  }

  @Get(':tenantId/members')
  async listMembers(
    @CurrentUser('id') userId: string,
    @Param('tenantId') tenantId: string,
  ): Promise<ApiResponse<WorkspaceMember[]>> {
    const data = await this.tenantService.listMembers(userId, tenantId);
    return { code: 0, message: 'ok', data };
  }

  @Post(':tenantId/members/invite')
  async inviteMember(
    @CurrentUser('id') userId: string,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<InviteMemberResult>> {
    const data = await this.tenantService.inviteMember(userId, body, tenantId);
    return { code: 0, message: '邀请成功', data };
  }

  @Patch(':tenantId/members/:memberId')
  async updateMember(
    @CurrentUser('id') userId: string,
    @Param('tenantId') tenantId: string,
    @Param('memberId') memberId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<WorkspaceMember>> {
    const data = await this.tenantService.updateMember(userId, memberId, body, tenantId);
    return { code: 0, message: '更新成功', data };
  }

  @Delete(':tenantId/members/:memberId')
  @HttpCode(HttpStatus.OK)
  async removeMember(
    @CurrentUser('id') userId: string,
    @Param('tenantId') tenantId: string,
    @Param('memberId') memberId: string,
  ): Promise<ApiResponse<null>> {
    await this.tenantService.removeMember(userId, memberId, tenantId);
    return { code: 0, message: '已移除', data: null };
  }
}
