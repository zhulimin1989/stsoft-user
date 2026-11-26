import { Test } from '@nestjs/testing';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { MemberService } from './member.service';
import { LogtoService } from '../auth/logto.service';
import { PrismaService } from '../prisma/prisma.service';
import { TenantService } from '../tenant/tenant.service';

function makeTenantService() {
  return {
    listMembers: jest.fn(),
    inviteMember: jest.fn(),
    updateMember: jest.fn(),
    removeMember: jest.fn(),
    transferEnterpriseOwner: jest.fn(),
  };
}

async function buildService() {
  const tenantService = makeTenantService();
  const logtoService = {
    verifyExistingPhoneCode: jest.fn().mockResolvedValue({
      identity: { sub: 'logto-owner-1', phone: '13800138000', phoneVerified: true },
      accessToken: 'step-up-token',
    }),
  };
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue({
        phone: '13800138000',
        isActive: true,
        deletedAt: null,
        identities: [{ subject: 'logto-owner-1' }],
      }),
    },
  };
  const m = await Test.createTestingModule({
    providers: [
      MemberService,
      { provide: TenantService, useValue: tenantService },
      { provide: LogtoService, useValue: logtoService },
      { provide: PrismaService, useValue: prisma },
    ],
  }).compile();

  return {
    service: m.get(MemberService) as MemberService,
    tenantService,
    logtoService,
    prisma,
  };
}

describe('MemberService', () => {
  it('delegates listMembers with tenant context', async () => {
    const { service, tenantService } = await buildService();
    const members = [{ id: 'tm-1', userId: 'u1', email: 'a@test.com' }];
    tenantService.listMembers.mockResolvedValue(members);

    await expect(service.listMembers('owner-1', 'tenant-1')).resolves.toBe(members);
    expect(tenantService.listMembers).toHaveBeenCalledWith('owner-1', 'tenant-1');
  });

  it('delegates inviteMember with body and tenant context', async () => {
    const { service, tenantService } = await buildService();
    const body = { email: 'member@test.com', role: 'member' };
    const result = { member: { id: 'tm-1' }, accepted: true, requiresRegistration: false };
    tenantService.inviteMember.mockResolvedValue(result);

    await expect(service.inviteMember('owner-1', body, 'tenant-1')).resolves.toBe(result);
    expect(tenantService.inviteMember).toHaveBeenCalledWith('owner-1', body, 'tenant-1');
  });

  it('delegates updateMember with tenant context', async () => {
    const { service, tenantService } = await buildService();
    const update = { status: 'inactive' };
    const member = { id: 'tm-1', role: 'member', status: 'inactive' };
    tenantService.updateMember.mockResolvedValue(member);

    await expect(service.updateMember('owner-1', 'tm-1', update, 'tenant-1')).resolves.toBe(member);
    expect(tenantService.updateMember).toHaveBeenCalledWith('owner-1', 'tm-1', update, 'tenant-1');
  });

  it('delegates removeMember with tenant context', async () => {
    const { service, tenantService } = await buildService();
    tenantService.removeMember.mockResolvedValue(undefined);

    await expect(service.removeMember('owner-1', 'tm-1', 'tenant-1')).resolves.toBeUndefined();
    expect(tenantService.removeMember).toHaveBeenCalledWith('owner-1', 'tm-1', 'tenant-1');
  });

  it('does not swallow tenant service validation errors', async () => {
    const { service, tenantService } = await buildService();
    tenantService.inviteMember.mockRejectedValue(new BadRequestException('invalid role'));

    await expect(
      service.inviteMember('owner-1', { email: 'member@test.com', role: 'owner' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('verifies the current owner Logto identity before transferring enterprise ownership', async () => {
    const { service, tenantService, logtoService } = await buildService();
    const promoted = { id: 'tm-2', userId: 'member-2', role: 'owner' };
    tenantService.transferEnterpriseOwner.mockResolvedValue(promoted);

    await expect(
      service.transferEnterpriseOwner('owner-1', 'tm-2', '123456', 'tenant-1'),
    ).resolves.toBe(promoted);

    expect(logtoService.verifyExistingPhoneCode).toHaveBeenCalledWith(
      '13800138000',
      '123456',
      'owner-1',
    );
    expect(tenantService.transferEnterpriseOwner).toHaveBeenCalledWith(
      'owner-1',
      'tm-2',
      'tenant-1',
    );
  });

  it('rejects a step-up code that resolves to a different Logto identity', async () => {
    const { service, tenantService, logtoService } = await buildService();
    logtoService.verifyExistingPhoneCode.mockResolvedValue({
      identity: { sub: 'logto-other-user', phoneVerified: true },
      accessToken: 'other-token',
    });

    await expect(
      service.transferEnterpriseOwner('owner-1', 'tm-2', '123456', 'tenant-1'),
    ).rejects.toThrow(ForbiddenException);

    expect(tenantService.transferEnterpriseOwner).not.toHaveBeenCalled();
  });

  it('requires the current owner to have a bound phone before transfer', async () => {
    const { service, tenantService, logtoService, prisma } = await buildService();
    prisma.user.findUnique.mockResolvedValue({
      phone: null,
      isActive: true,
      deletedAt: null,
      identities: [{ subject: 'logto-owner-1' }],
    });

    await expect(
      service.transferEnterpriseOwner('owner-1', 'tm-2', '123456', 'tenant-1'),
    ).rejects.toThrow('当前管理员账号未绑定手机号');

    expect(logtoService.verifyExistingPhoneCode).not.toHaveBeenCalled();
    expect(tenantService.transferEnterpriseOwner).not.toHaveBeenCalled();
  });
});
