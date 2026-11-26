import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-jwt';
import { FastifyRequest } from 'fastify';
import { PrismaService } from '../prisma/prisma.service';

export function extractAccessTokenFromCookie(req: FastifyRequest): string | null {
  const cookies = req.cookies as Record<string, string>;
  return cookies?.access_token ?? null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: extractAccessTokenFromCookie,
      ignoreExpiration: false,
      passReqToCallback: true,
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(
    req: FastifyRequest,
    payload: { sub: string; role?: string; adminId?: string; presetRole?: string },
  ) {
    if (payload.adminId) {
      throw new UnauthorizedException('无效的用户端 Token');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, role: true, isActive: true, currentTenantId: true },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedException('用户不存在或已禁用');
    }
    const currentTenantId = await this.resolveTenantForRequest(
      user.id,
      req,
      user.currentTenantId,
    );
    return {
      id: user.id,
      role: user.role,
      currentTenantId: currentTenantId ?? undefined,
    };
  }

  private async resolveTenantForRequest(
    userId: string,
    req: FastifyRequest,
    fallbackTenantId?: string | null,
  ): Promise<string | null> {
    const headerTenantId = this.firstHeader(req.headers?.['x-tenant-id']);
    const requestedTenantId = headerTenantId ?? fallbackTenantId?.trim() ?? null;
    if (!requestedTenantId) return null;

    const membership = await this.prisma.tenantMember.findFirst({
      where: {
        userId,
        tenantId: requestedTenantId,
        status: 'active',
        tenant: {
          status: 'active',
          deletedAt: null,
        },
      },
      select: { id: true },
    });
    if (!membership) {
      if (headerTenantId) {
        throw new ForbiddenException('无权访问该团队');
      }
      return null;
    }
    return requestedTenantId;
  }

  private firstHeader(value: string | string[] | undefined): string | null {
    if (Array.isArray(value)) return value[0]?.trim() || null;
    return value?.trim() || null;
  }
}
