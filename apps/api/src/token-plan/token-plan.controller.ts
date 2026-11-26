import { BadRequestException, Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiResponse } from '@ruidong/shared';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { TenantService } from '../tenant/tenant.service';

export interface TokenPlanContext {
  tenantId: string;
  scopeType: 'personal';
  displayName: string;
}

@ApiTags('TokenPlan')
@Controller('token-plan')
export class TokenPlanController {
  constructor(private readonly tenantService: TenantService) {}

  @Get('context')
  async context(@CurrentUser('id') userId: string): Promise<ApiResponse<TokenPlanContext>> {
    const tenant = await this.tenantService.ensurePersonalTenantForUser(userId);
    if (!tenant) {
      throw new BadRequestException('TokenPlan 账户不可用');
    }

    return {
      code: 0,
      message: 'ok',
      data: {
        tenantId: tenant.id,
        scopeType: 'personal',
        displayName: tenant.name,
      },
    };
  }
}
