import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'crypto';
import { verifySignedAdminContext } from '../common/internal-auth/signed-admin-context';

const DEFAULT_BILLING_INTERNAL_API_VERSION = '2026-05-16';
const BILLING_INTERNAL_API_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_ADMIN_CONTEXT_TTL_SECONDS = 300;

type InternalCaller = 'admin-api' | 'billing-api';

const CALLER_TOKEN_ENV: Record<InternalCaller, string> = {
  'admin-api': 'ADMIN_TO_USER_TOKEN',
  'billing-api': 'BILLING_TO_USER_TOKEN',
};

function firstHeader(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] || null;
  return value || null;
}

function safeTokenEqual(actual: string | null, expected: string | undefined): boolean {
  if (!actual || !expected) return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer);
}

function normalizedPathname(url: string): string {
  try {
    const pathname = new URL(url || '/', 'http://user.internal').pathname;
    const withoutApiPrefix = pathname.startsWith('/api/')
      ? pathname.slice('/api'.length)
      : pathname;
    return withoutApiPrefix.replace(/\/+$/, '') || '/';
  } catch {
    return '/';
  }
}

function internalCaller(value: string | null): InternalCaller | null {
  return value === 'admin-api' || value === 'billing-api' ? value : null;
}

function methodOf(request: FastifyRequest): string {
  return String(request.method || 'GET').toUpperCase();
}

function callerCanAccessRoute(caller: InternalCaller, method: string, url: string): boolean {
  const pathname = normalizedPathname(url);
  if (caller === 'admin-api') {
    return pathname === '/internal/user/admin' ||
      pathname.startsWith('/internal/user/admin/');
  }
  if (method !== 'POST') return false;
  const purchaseEligibilityV1 =
    /^\/internal\/user\/admin\/users\/[^/]+\/purchase-eligibility\/assert$/;
  const purchaseEligibilityV2 =
    /^\/internal\/user\/admin\/users\/[^/]+\/purchase-eligibility\/assert-v2$/;
  return purchaseEligibilityV1.test(pathname)
    || purchaseEligibilityV2.test(pathname)
    || pathname === '/internal/user/admin/users/finance-search-ids'
    || pathname === '/internal/user/admin/users/finance-contacts-by-ids';
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * 服务间 internal API 守卫：绑定调用方身份、调用方专属 token 与路由范围。
 * admin-api 请求还必须携带短 TTL 的签名管理员上下文。
 */
@Injectable()
export class InternalTokenGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const caller = internalCaller(firstHeader(request.headers['x-internal-caller'])?.trim() || null);
    if (!caller) {
      throw new UnauthorizedException('Invalid internal caller');
    }

    const expectedEnv = CALLER_TOKEN_ENV[caller];
    const expected = this.config.get<string>(expectedEnv)?.trim();
    if (!expected) {
      throw new UnauthorizedException(`${expectedEnv} is not configured`);
    }

    const actual = firstHeader(request.headers['x-internal-token']);
    if (!safeTokenEqual(actual, expected)) {
      throw new UnauthorizedException('Invalid internal token');
    }

    this.ensureApiVersion(request);
    if (!callerCanAccessRoute(caller, methodOf(request), String(request.url || ''))) {
      throw new UnauthorizedException('Internal caller is not allowed for this route');
    }
    (request as any).internalCaller = caller;
    if (caller === 'admin-api') {
      const adminContext = verifySignedAdminContext(
        request.headers as Record<string, string | string[] | undefined>,
        this.config.get<string>('ADMIN_TO_USER_CONTEXT_SECRET'),
        { ttlSeconds: positiveInt(
          this.config.get<string>('INTERNAL_ADMIN_CONTEXT_TTL_SECONDS'),
          DEFAULT_ADMIN_CONTEXT_TTL_SECONDS,
        ) },
      );
      (request as any).adminContext = adminContext;
      (request as any).user = {
        id: adminContext.adminId,
        presetRole: adminContext.presetRole,
        adminPermissions: adminContext.permissions,
      };
    }
    return true;
  }

  private ensureApiVersion(request: FastifyRequest): void {
    const accepted = this.acceptedApiVersions();
    const actual = firstHeader(request.headers['x-billing-api-version']);
    if (!actual || !accepted.includes(actual)) {
      throw new BadRequestException('Unsupported billing internal API version');
    }
  }

  private acceptedApiVersions(): string[] {
    const primary =
      this.config.get<string>('BILLING_INTERNAL_API_VERSION')?.trim() ||
      DEFAULT_BILLING_INTERNAL_API_VERSION;
    const extra = (this.config.get<string>('BILLING_INTERNAL_ACCEPTED_API_VERSIONS') || '')
      .split(',')
      .map((version) => version.trim())
      .filter(Boolean);
    const versions = [...new Set([primary, ...extra])];
    for (const version of versions) {
      if (!BILLING_INTERNAL_API_VERSION_PATTERN.test(version)) {
        throw new Error('BILLING_INTERNAL_API_VERSION must use YYYY-MM-DD format');
      }
    }
    return versions;
  }
}
