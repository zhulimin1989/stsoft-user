import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtStrategy, extractAccessTokenFromCookie } from './jwt.strategy';
import { PrismaService } from '../prisma/prisma.service';

describe('JwtStrategy', () => {
  function buildStrategy() {
    const prisma = {
      user: { findUnique: jest.fn() },
      tenantMember: { findFirst: jest.fn() },
    };
    const config = {
      getOrThrow: jest.fn().mockReturnValue('test-jwt-secret'),
    };
    return {
      strategy: new JwtStrategy(
        config as unknown as ConfigService,
        prisma as unknown as PrismaService,
      ),
      prisma,
    };
  }

  it('extracts only the user access_token cookie', () => {
    expect(
      extractAccessTokenFromCookie({
        cookies: {
          admin_access_token: 'admin-token',
        },
      } as any),
    ).toBeNull();
    expect(
      extractAccessTokenFromCookie({
        cookies: {
          access_token: 'user-token',
          admin_access_token: 'admin-token',
        },
      } as any),
    ).toBe('user-token');
  });

  it('rejects admin JWT payloads in the user auth strategy', async () => {
    const { strategy, prisma } = buildStrategy();

    await expect(
      strategy.validate({ headers: {} } as any, {
        sub: 'admin-1',
        adminId: 'admin-1',
        presetRole: 'operator',
      }),
    ).rejects.toThrow(UnauthorizedException);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });
});
