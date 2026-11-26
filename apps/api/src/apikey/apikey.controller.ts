import {
  Controller,
  Post,
  Get,
  Delete,
  Patch,
  Param,
  Query,
  Body,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiKeyService } from './apikey.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CurrentTenantId } from '../common/decorators/current-tenant.decorator';
import { Public } from '../common/decorators/public.decorator';
import { ApiResponse, ApiKey, createApiKeySchema, updateApiKeySchema } from '@ruidong/shared';

function parseCreateApiKeyBody(body: unknown) {
  const parsed = createApiKeySchema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException(parsed.error.issues[0].message);
  }
  return parsed.data;
}

function parseUpdateApiKeyBody(body: unknown) {
  const parsed = updateApiKeySchema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException(parsed.error.issues[0].message);
  }
  return parsed.data;
}

function gatewayLimitsFrom(data: ReturnType<typeof parseCreateApiKeyBody> | ReturnType<typeof parseUpdateApiKeyBody>) {
  return {
    expiresAt: data.expiresAt,
    ipWhitelist: data.ipWhitelist,
    rateLimitRpm: data.rateLimitRpm,
    rateLimitTpm: data.rateLimitTpm,
    concurrencyLimit: data.concurrencyLimit,
    sseConcurrency: data.sseConcurrency,
    maxTokensPerCall: data.maxTokensPerCall,
    maxMessages: data.maxMessages,
    allowTools: data.allowTools,
    allowVision: data.allowVision,
  };
}

function parseLimit(limit?: string): number | undefined {
  if (limit == null || limit === '') return undefined;
  const value = Number.parseInt(limit, 10);
  if (!Number.isFinite(value) || value <= 0) {
    throw new BadRequestException('limit 必须是正整数');
  }
  return Math.min(value, 100);
}

function assertApiPlatformCreateBody(data: ReturnType<typeof parseCreateApiKeyBody>): void {
  if (data.codingPlanEntitlementId) {
    throw new BadRequestException('TokenPlan 套餐 Key 请使用 TokenPlan 专属接口创建');
  }
}

function listOptions(limit?: string, includeSpend?: string, productId?: string) {
  return {
    includeSpend: includeSpend !== 'false',
    limit: parseLimit(limit),
    productId: productId?.trim() || undefined,
  };
}

async function createApiPlatformKeyResponse(
  apiKeyService: ApiKeyService,
  userId: string,
  tenantId: string | undefined,
  body: unknown,
): Promise<ApiResponse<{ key: ApiKey; plainKey: string }>> {
  const data = parseCreateApiKeyBody(body);
  assertApiPlatformCreateBody(data);
  const result = await apiKeyService.createApiPlatformKey(
    userId,
    data.name,
    data.allowedModels,
    data.budgetCents ?? null,
    data.productId ?? null,
    tenantId ?? null,
    gatewayLimitsFrom(data),
  );
  return { code: 0, message: '创建成功，请妥善保存 Key（仅显示一次）', data: result };
}

async function updateApiPlatformKeyResponse(
  apiKeyService: ApiKeyService,
  keyId: string,
  userId: string,
  tenantId: string | undefined,
  body: unknown,
): Promise<ApiResponse<ApiKey>> {
  const data = parseUpdateApiKeyBody(body);
  const key = await apiKeyService.updateApiPlatformKey(
    keyId,
    userId,
    tenantId ?? null,
    {
      name: data.name,
      allowedModels: data.allowedModels,
      budgetCents: data.budgetCents,
      ...gatewayLimitsFrom(data),
    },
  );
  return { code: 0, message: '已更新', data: key };
}

@ApiTags('API Keys')
@Controller('apikeys')
export class ApiKeyController {
  constructor(
    private readonly apiKeyService: ApiKeyService,
  ) {}

  @Public()
  @Get('models')
  async getApiModels(@Query('productId') productId?: string) {
    const data = await this.apiKeyService.listAvailableModels(productId?.trim() || undefined);
    return { code: 0, message: 'ok', data };
  }

  @Post()
  async createKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Body() body: unknown,
  ): Promise<ApiResponse<{ key: ApiKey; plainKey: string }>> {
    return createApiPlatformKeyResponse(this.apiKeyService, userId, tenantId, body);
  }

  @Get()
  async getUserKeys(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Query('limit') limit?: string,
    @Query('includeSpend') includeSpend?: string,
    @Query('productId') productId?: string,
  ): Promise<ApiResponse<ApiKey[]>> {
    const keys = await this.apiKeyService.getApiPlatformKeys(
      userId,
      tenantId,
      listOptions(limit, includeSpend, productId),
    );
    return { code: 0, message: 'ok', data: keys };
  }

  @Get(':id/reveal')
  async revealKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') keyId: string,
  ): Promise<ApiResponse<{ plainKey: string }>> {
    const result = await this.apiKeyService.revealApiPlatformKey(keyId, userId, tenantId);
    return { code: 0, message: 'ok', data: result };
  }

  @Delete(':id')
  async deleteKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') keyId: string,
  ): Promise<ApiResponse<null>> {
    await this.apiKeyService.deleteApiPlatformKey(keyId, userId, tenantId);
    return { code: 0, message: '删除成功', data: null };
  }

  @Patch(':id')
  async updateKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') keyId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<ApiKey>> {
    return updateApiPlatformKeyResponse(this.apiKeyService, keyId, userId, tenantId, body);
  }

  @Patch(':id/toggle')
  async toggleKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') keyId: string,
    @Body('isActive') isActive: boolean,
  ): Promise<ApiResponse<ApiKey>> {
    const key = await this.apiKeyService.toggleApiPlatformKey(keyId, userId, isActive, tenantId);
    return { code: 0, message: isActive ? '已启用' : '已停用', data: key };
  }
}

@ApiTags('API Platform API Keys')
@Controller('api-platform/api-keys')
export class ApiPlatformApiKeyController {
  constructor(
    private readonly apiKeyService: ApiKeyService,
  ) {}

  @Public()
  @Get('models')
  async getApiModels(@Query('productId') productId?: string) {
    const data = await this.apiKeyService.listAvailableModels(productId?.trim() || undefined);
    return { code: 0, message: 'ok', data };
  }

  @Post()
  async createKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Body() body: unknown,
  ): Promise<ApiResponse<{ key: ApiKey; plainKey: string }>> {
    return createApiPlatformKeyResponse(this.apiKeyService, userId, tenantId, body);
  }

  @Get()
  async getUserKeys(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Query('limit') limit?: string,
    @Query('includeSpend') includeSpend?: string,
    @Query('productId') productId?: string,
  ): Promise<ApiResponse<ApiKey[]>> {
    const keys = await this.apiKeyService.getApiPlatformKeys(
      userId,
      tenantId,
      listOptions(limit, includeSpend, productId),
    );
    return { code: 0, message: 'ok', data: keys };
  }

  @Get(':id/reveal')
  async revealKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') keyId: string,
  ): Promise<ApiResponse<{ plainKey: string }>> {
    const result = await this.apiKeyService.revealApiPlatformKey(keyId, userId, tenantId);
    return { code: 0, message: 'ok', data: result };
  }

  @Delete(':id')
  async deleteKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') keyId: string,
  ): Promise<ApiResponse<null>> {
    await this.apiKeyService.deleteApiPlatformKey(keyId, userId, tenantId);
    return { code: 0, message: '删除成功', data: null };
  }

  @Patch(':id')
  async updateKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') keyId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<ApiKey>> {
    return updateApiPlatformKeyResponse(this.apiKeyService, keyId, userId, tenantId, body);
  }

  @Patch(':id/toggle')
  async toggleKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('id') keyId: string,
    @Body('isActive') isActive: boolean,
  ): Promise<ApiResponse<ApiKey>> {
    const key = await this.apiKeyService.toggleApiPlatformKey(keyId, userId, isActive, tenantId);
    return { code: 0, message: isActive ? '已启用' : '已停用', data: key };
  }
}

@ApiTags('TokenPlan API Keys')
@Controller('token-plan')
export class TokenPlanApiKeyController {
  constructor(
    private readonly apiKeyService: ApiKeyService,
  ) {}

  @Get('api-keys')
  async getProductKeys(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Query('limit') limit?: string,
    @Query('includeSpend') includeSpend?: string,
    @Query('productId') productId?: string,
  ): Promise<ApiResponse<ApiKey[]>> {
    const keys = await this.apiKeyService.getTokenPlanKeys(
      userId,
      tenantId,
      listOptions(limit, includeSpend, productId),
    );
    return { code: 0, message: 'ok', data: keys };
  }

  @Get('entitlements/:entitlementId/api-keys')
  async getEntitlementKeys(
    @CurrentUser('id') userId: string,
    @Param('entitlementId') entitlementId: string,
    @Query('limit') limit?: string,
    @Query('includeSpend') includeSpend?: string,
    @Query('productId') productId?: string,
  ): Promise<ApiResponse<ApiKey[]>> {
    const keys = await this.apiKeyService.getTokenPlanEntitlementKeys(
      userId,
      entitlementId,
      listOptions(limit, includeSpend, productId),
    );
    return { code: 0, message: 'ok', data: keys };
  }

  @Post('entitlements/:entitlementId/api-keys')
  async createEntitlementKey(
    @CurrentUser('id') userId: string,
    @CurrentTenantId() tenantId: string | undefined,
    @Param('entitlementId') entitlementId: string,
    @Body() body: unknown,
  ): Promise<ApiResponse<{ key: ApiKey; plainKey: string }>> {
    const data = parseCreateApiKeyBody(body);
    if (data.codingPlanEntitlementId && data.codingPlanEntitlementId !== entitlementId) {
      throw new BadRequestException('请求路径和 body 中的 CodingPlan 权益 ID 不一致');
    }
    const result = await this.apiKeyService.createTokenPlanKey(
      userId,
      entitlementId,
      data.name,
      data.allowedModels,
      data.budgetCents ?? null,
      data.productId ?? null,
      tenantId ?? null,
      gatewayLimitsFrom(data),
    );
    return { code: 0, message: '创建成功，请妥善保存 Key（仅显示一次）', data: result };
  }

  @Get('api-keys/:id/reveal')
  async revealKey(
    @CurrentUser('id') userId: string,
    @Param('id') keyId: string,
  ): Promise<ApiResponse<{ plainKey: string }>> {
    const result = await this.apiKeyService.revealTokenPlanKey(keyId, userId);
    return { code: 0, message: 'ok', data: result };
  }

  @Delete('api-keys/:id')
  async deleteKey(
    @CurrentUser('id') userId: string,
    @Param('id') keyId: string,
  ): Promise<ApiResponse<null>> {
    await this.apiKeyService.deleteTokenPlanKey(keyId, userId);
    return { code: 0, message: '删除成功', data: null };
  }

  @Patch('api-keys/:id/toggle')
  async toggleKey(
    @CurrentUser('id') userId: string,
    @Param('id') keyId: string,
    @Body('isActive') isActive: boolean,
  ): Promise<ApiResponse<ApiKey>> {
    const key = await this.apiKeyService.toggleTokenPlanKey(keyId, userId, isActive);
    return { code: 0, message: isActive ? '已启用' : '已停用', data: key };
  }
}
