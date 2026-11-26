jest.mock('../../auth/auth0-verifier.service', () => ({
  Auth0VerifierService: class {},
}));

import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtAuthGuard } from './jwt-auth.guard';
import { Auth0VerifierService } from '../../auth/auth0-verifier.service';
import { PrismaService } from '../../prisma/prisma.service';

describe('JwtAuthGuard', () => {
  let reflector: Reflector;
  let auth0Verifier: { verify: jest.Mock };
  let prisma: {
    user: { findUnique: jest.Mock };
    userIdentity: { findUnique: jest.Mock };
    tenantMember: { findFirst: jest.Mock };
  };
  let guard: JwtAuthGuard;

  beforeEach(() => {
    reflector = new Reflector();
    auth0Verifier = { verify: jest.fn() };
    prisma = {
      user: { findUnique: jest.fn() },
      userIdentity: { findUnique: jest.fn() },
      tenantMember: { findFirst: jest.fn() },
    };
    guard = new JwtAuthGuard(
      reflector,
      auth0Verifier as unknown as Auth0VerifierService,
      prisma as unknown as PrismaService,
    );
  });

  function createContext(request: Record<string, any>): ExecutionContext {
    return {
      getHandler: jest.fn(),
      getClass: jest.fn(),
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    } as unknown as ExecutionContext;
  }

  it('allows public routes without downstream checks', async () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
    const request = { headers: {} };
    const ctx = createContext(request);

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(auth0Verifier.verify).not.toHaveBeenCalled();
    expect(prisma.userIdentity.findUnique).not.toHaveBeenCalled();
  });

  it('accepts Auth0 bearer tokens only when the subject identity is already bound', async () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);
    auth0Verifier.verify.mockResolvedValue({
      sub: 'auth0|bound',
      email: 'bound@example.com',
      emailVerified: true,
    });
    prisma.userIdentity.findUnique.mockResolvedValue({
      user: {
        id: 'user-1',
        role: 'USER',
        isActive: true,
        currentTenantId: null,
      },
    });
    const request: any = { headers: { authorization: 'Bearer auth0-token' } };

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true);

    expect(request.user).toEqual({
      id: 'user-1',
      role: 'USER',
      currentTenantId: undefined,
    });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('does not fall back to local users by Auth0 email when subject identity is missing', async () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);
    auth0Verifier.verify.mockResolvedValue({
      sub: 'auth0|new-subject',
      email: 'existing@example.com',
      emailVerified: true,
    });
    prisma.userIdentity.findUnique.mockResolvedValue(null);
    prisma.user.findUnique.mockResolvedValue({
      id: 'existing-user',
      role: 'USER',
      isActive: true,
      currentTenantId: null,
    });

    await expect(
      guard.canActivate(createContext({ headers: { authorization: 'Bearer auth0-token' } })),
    ).rejects.toThrow(UnauthorizedException);

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('resolves current tenant from user.currentTenantId when membership exists', async () => {
    prisma.tenantMember.findFirst.mockResolvedValue({ id: 'tm-1' });
    const tenantId = await (guard as any).resolveTenantForRequest(
      { headers: {} },
      { id: 'u1', currentTenantId: 'tenant-1' },
    );

    expect(tenantId).toBe('tenant-1');
    expect(prisma.tenantMember.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'u1',
        tenantId: 'tenant-1',
        status: 'active',
        tenant: {
          status: 'active',
          deletedAt: null,
        },
      },
      select: { id: true },
    });
  });

  it('rejects explicit tenant header when membership is missing', async () => {
    prisma.tenantMember.findFirst.mockResolvedValue(null);

    await expect(
      (guard as any).resolveTenantForRequest(
        { headers: { 'x-tenant-id': 'tenant-missing' } },
        { id: 'u1', currentTenantId: null },
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
