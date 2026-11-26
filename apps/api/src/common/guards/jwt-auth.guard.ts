import {
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { Auth0VerifierService } from '../../auth/auth0-verifier.service';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth0Verifier: Auth0VerifierService,
    private readonly prisma: PrismaService,
  ) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest();

    // 1. Try standard Passport JWT verification
    try {
      const result = await (super.canActivate(context) as Promise<boolean>);
      if (result) {
        return true;
      }
    } catch (err) {
      if (err instanceof ForbiddenException) throw err;
      // Passport JWT failed, try Auth0 fallback below
    }

    // 2. Auth0 fallback: extract Bearer token and verify with Auth0
    const token = this.extractBearerToken(request);
    if (!token) {
      throw new UnauthorizedException('未登录或凭证已过期');
    }

    const auth0Payload = await this.auth0Verifier.verify(token);
    if (!auth0Payload) {
      throw new UnauthorizedException('凭证无效或已过期');
    }

    // 3. Auth0 bearer tokens must already be bound to a local identity.
    // First-time account linking belongs to the AuthController login/callback flow,
    // where email verification and explicit cookie issuance are enforced.
    let user: { id: string; role: string; currentTenantId?: string | null } | null = null;

    const identity = await this.prisma.userIdentity.findUnique({
      where: { provider_subject: { provider: 'auth0', subject: auth0Payload.sub } },
      include: { user: { select: { id: true, role: true, isActive: true, currentTenantId: true } } },
    });

    if (identity?.user) {
      if (!identity.user.isActive) {
        throw new UnauthorizedException('账号已停用');
      }
      user = {
        id: identity.user.id,
        role: identity.user.role,
        currentTenantId: identity.user.currentTenantId,
      };
    }

    if (!user) {
      throw new UnauthorizedException('用户不存在');
    }

    request.user = {
      id: user.id,
      role: user.role,
      currentTenantId: await this.resolveTenantForRequest(request, user),
    };
    return true;
  }

  private extractBearerToken(request: any): string | null {
    const authHeader = request.headers?.authorization;
    if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7);
    }
    return null;
  }

  private async resolveTenantForRequest(
    request: any,
    user: { id: string; currentTenantId?: string | null },
  ): Promise<string | undefined> {
    const headerTenantId = this.firstHeader(request.headers?.['x-tenant-id']);
    const requestedTenantId = headerTenantId ?? user.currentTenantId?.trim() ?? null;
    if (!requestedTenantId) return undefined;

    const membership = await this.prisma.tenantMember.findFirst({
      where: {
        userId: user.id,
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
      return undefined;
    }
    return requestedTenantId;
  }

  private firstHeader(value: string | string[] | undefined): string | null {
    if (Array.isArray(value)) return value[0]?.trim() || null;
    return value?.trim() || null;
  }
}
