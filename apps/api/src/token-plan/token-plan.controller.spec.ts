import { BadRequestException } from '@nestjs/common';
import { TokenPlanController } from './token-plan.controller';

function buildController() {
  const tenantService = {
    ensurePersonalTenantForUser: jest.fn(),
  };
  const controller = new TokenPlanController(tenantService as any);
  return { controller, tenantService };
}

describe('TokenPlanController', () => {
  it('returns the personal TokenPlan scope without requiring the current workspace', async () => {
    const { controller, tenantService } = buildController();
    tenantService.ensurePersonalTenantForUser.mockResolvedValue({
      id: 'tenant-personal',
      name: 'Personal Workspace',
    });

    await expect(controller.context('user-1')).resolves.toEqual({
      code: 0,
      message: 'ok',
      data: {
        tenantId: 'tenant-personal',
        scopeType: 'personal',
        displayName: 'Personal Workspace',
      },
    });
    expect(tenantService.ensurePersonalTenantForUser).toHaveBeenCalledWith('user-1');
  });

  it('throws a client error when the personal TokenPlan scope cannot be created', async () => {
    const { controller, tenantService } = buildController();
    tenantService.ensurePersonalTenantForUser.mockResolvedValue(null);

    await expect(controller.context('user-1')).rejects.toBeInstanceOf(BadRequestException);
  });
});
