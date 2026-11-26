import 'reflect-metadata';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FastifyRequest } from 'fastify';
import {
  FORWARDED_ADMIN_NO_PERMISSION_REQUIRED_KEY,
  FORWARDED_ADMIN_PERMISSION_KEY,
} from './forwarded-admin-permission.decorator';
import { ForwardedAdminPermissionGuard } from './forwarded-admin-permission.guard';

function makeContext(input: {
  handler?: Function;
  target?: Function;
  request?: Partial<FastifyRequest> & Record<string, unknown>;
} = {}): ExecutionContext {
  const handler = input.handler ?? (() => undefined);
  const target = input.target ?? class TestController {};
  const request = input.request ?? {};
  return {
    getHandler: () => handler,
    getClass: () => target,
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

function withRequiredPermissions(...permissions: string[]): Function {
  const handler = () => undefined;
  Reflect.defineMetadata(FORWARDED_ADMIN_PERMISSION_KEY, permissions, handler);
  return handler;
}

function withNoPermissionRequired(): Function {
  const handler = () => undefined;
  Reflect.defineMetadata(FORWARDED_ADMIN_NO_PERMISSION_REQUIRED_KEY, true, handler);
  return handler;
}

describe('ForwardedAdminPermissionGuard', () => {
  function guard() {
    return new ForwardedAdminPermissionGuard(new Reflector());
  }

  it('allows admin-api when forwarded permissions include every required permission', () => {
    const ctx = makeContext({
      handler: withRequiredPermissions('admin.users.manage'),
      request: {
        internalCaller: 'admin-api',
        user: { adminPermissions: ['admin.users.view', 'admin.users.manage'] },
      },
    });

    expect(guard().canActivate(ctx)).toBe(true);
  });

  it('falls back to signed adminContext permissions', () => {
    const ctx = makeContext({
      handler: withRequiredPermissions('admin.users.view'),
      request: {
        internalCaller: 'admin-api',
        adminContext: { permissions: ['admin.users.view'] },
      },
    });

    expect(guard().canActivate(ctx)).toBe(true);
  });

  it('denies admin-api when forwarded permissions are missing a required permission', () => {
    const ctx = makeContext({
      handler: withRequiredPermissions('admin.users.manage'),
      request: {
        internalCaller: 'admin-api',
        user: { adminPermissions: ['admin.users.view'] },
      },
    });

    expect(() => guard().canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('denies admin-api routes that do not declare forwarded permission metadata', () => {
    const ctx = makeContext({
      request: {
        internalCaller: 'admin-api',
        user: { adminPermissions: ['admin.users.manage'] },
      },
    });

    expect(() => guard().canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('allows non-admin callers only on explicitly exempt routes', () => {
    const ctx = makeContext({
      handler: withNoPermissionRequired(),
      request: { internalCaller: 'billing-api' },
    });

    expect(guard().canActivate(ctx)).toBe(true);
  });

  it('denies non-admin callers on routes requiring admin permissions', () => {
    const ctx = makeContext({
      handler: withRequiredPermissions('admin.users.view'),
      request: { internalCaller: 'billing-api' },
    });

    expect(() => guard().canActivate(ctx)).toThrow(ForbiddenException);
  });
});
