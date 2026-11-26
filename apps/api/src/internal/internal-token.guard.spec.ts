import { BadRequestException, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FastifyRequest } from 'fastify';
import { createHmac } from 'crypto';
import { InternalTokenGuard } from './internal-token.guard';

function config(values: Record<string, string | undefined>): ConfigService {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

function context(
  headers: Record<string, string>,
  url = '/internal/user/admin/users',
  method = 'GET',
): ExecutionContext {
  const request = { headers, url, method } as unknown as FastifyRequest;
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

function adminContextHeaders(overrides: Record<string, unknown> = {}): Record<string, string> {
  const payload = Buffer.from(JSON.stringify({
    version: 1,
    adminId: 'admin-1',
    presetRole: 'operator',
    permissions: ['admin.users.manage'],
    requestId: 'req-admin-1',
    issuedAt: new Date().toISOString(),
    ...overrides,
  }), 'utf8').toString('base64url');
  return {
    'x-admin-context': payload,
    'x-admin-context-signature': createHmac('sha256', 'admin-user-context-secret')
      .update(payload)
      .digest('hex'),
  };
}

describe('InternalTokenGuard', () => {
  function build(values: Record<string, string | undefined> = {}) {
    return new InternalTokenGuard(config({
      ADMIN_TO_USER_TOKEN: 'admin-user-secret',
      ADMIN_TO_USER_CONTEXT_SECRET: 'admin-user-context-secret',
      BILLING_TO_USER_TOKEN: 'billing-user-secret',
      ...values,
    }));
  }

  it('accepts admin-api with a signed admin context', () => {
    const guard = build();
    const ctx = context({
      'x-internal-caller': 'admin-api',
      'x-internal-token': 'admin-user-secret',
      'x-billing-api-version': '2026-05-16',
      ...adminContextHeaders(),
    });

    expect(guard.canActivate(ctx)).toBe(true);
    const req = ctx.switchToHttp().getRequest() as any;
    expect(req.user).toEqual({
      id: 'admin-1',
      presetRole: 'operator',
      adminPermissions: ['admin.users.manage'],
    });
  });

  it('rejects admin-api without a signed admin context', () => {
    const guard = build();

    expect(() => guard.canActivate(context({
      'x-internal-caller': 'admin-api',
      'x-internal-token': 'admin-user-secret',
      'x-billing-api-version': '2026-05-16',
    }))).toThrow(UnauthorizedException);
  });

  it('allows billing-api for purchase assertions and exact finance contact lookup only', () => {
    const guard = build();

    expect(guard.canActivate(context({
      'x-internal-caller': 'billing-api',
      'x-internal-token': 'billing-user-secret',
      'x-billing-api-version': '2026-05-16',
    }, '/api/internal/user/admin/users/user-1/purchase-eligibility/assert', 'POST'))).toBe(true);

    expect(guard.canActivate(context({
      'x-internal-caller': 'billing-api',
      'x-internal-token': 'billing-user-secret',
      'x-billing-api-version': '2026-05-16',
    }, '/api/internal/user/admin/users/user-1/purchase-eligibility/assert-v2', 'POST'))).toBe(true);

    expect(guard.canActivate(context({
      'x-internal-caller': 'billing-api',
      'x-internal-token': 'billing-user-secret',
      'x-billing-api-version': '2026-05-16',
    }, '/api/internal/user/admin/users/finance-search-ids', 'POST'))).toBe(true);

    expect(guard.canActivate(context({
      'x-internal-caller': 'billing-api',
      'x-internal-token': 'billing-user-secret',
      'x-billing-api-version': '2026-05-16',
    }, '/api/internal/user/admin/users/finance-contacts-by-ids', 'POST'))).toBe(true);

    expect(() => guard.canActivate(context({
      'x-internal-caller': 'billing-api',
      'x-internal-token': 'billing-user-secret',
      'x-billing-api-version': '2026-05-16',
    }, '/api/internal/user/admin/users/finance-search-ids', 'GET')))
      .toThrow(UnauthorizedException);

    expect(() => guard.canActivate(context({
      'x-internal-caller': 'billing-api',
      'x-internal-token': 'billing-user-secret',
      'x-billing-api-version': '2026-05-16',
    }, '/api/internal/user/admin/users/finance-contacts-by-ids', 'GET')))
      .toThrow(UnauthorizedException);

    expect(() => guard.canActivate(context({
      'x-internal-caller': 'billing-api',
      'x-internal-token': 'billing-user-secret',
      'x-billing-api-version': '2026-05-16',
    }, '/api/internal/user/admin/users/user-1/purchase-eligibility/assert-v3', 'POST')))
      .toThrow(UnauthorizedException);

    expect(() => guard.canActivate(context({
      'x-internal-caller': 'billing-api',
      'x-internal-token': 'billing-user-secret',
      'x-billing-api-version': '2026-05-16',
    }, '/api/internal/user/admin/users', 'GET'))).toThrow(UnauthorizedException);
  });

  it('rejects old shared token fallback values', () => {
    const guard = build({ BILLING_INTERNAL_TOKEN: 'legacy-secret' });

    expect(() => guard.canActivate(context({
      'x-internal-caller': 'admin-api',
      'x-internal-token': 'legacy-secret',
      'x-billing-api-version': '2026-05-16',
      ...adminContextHeaders(),
    }))).toThrow(UnauthorizedException);
  });

  it('rejects a missing API version', () => {
    const guard = build();

    expect(() => guard.canActivate(context({
      'x-internal-caller': 'admin-api',
      'x-internal-token': 'admin-user-secret',
      ...adminContextHeaders(),
    }))).toThrow(BadRequestException);
  });
});
