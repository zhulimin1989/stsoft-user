import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FastifyRequest } from 'fastify';
import {
  FORWARDED_ADMIN_NO_PERMISSION_REQUIRED_KEY,
  FORWARDED_ADMIN_PERMISSION_KEY,
} from './forwarded-admin-permission.decorator';

type InternalCaller = 'admin-api' | 'billing-api';

type ForwardedAdminRequest = FastifyRequest & {
  internalCaller?: InternalCaller;
  user?: {
    adminPermissions?: string[];
  };
  adminContext?: {
    permissions?: string[];
  };
};

@Injectable()
export class ForwardedAdminPermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      FORWARDED_ADMIN_PERMISSION_KEY,
      targets,
    );
    const noPermissionRequired = this.reflector.getAllAndOverride<boolean>(
      FORWARDED_ADMIN_NO_PERMISSION_REQUIRED_KEY,
      targets,
    );

    const request = context.switchToHttp().getRequest<ForwardedAdminRequest>();
    if (request.internalCaller !== 'admin-api') {
      if (noPermissionRequired) return true;
      if (requiredPermissions?.length) {
        throw new ForbiddenException('非 admin 调用方不能访问需要管理员权限的接口');
      }
      throw new ForbiddenException('User internal admin 接口缺少权限配置');
    }

    if (
      (!requiredPermissions || requiredPermissions.length === 0) &&
      !noPermissionRequired
    ) {
      throw new ForbiddenException('User internal admin 接口缺少权限配置');
    }

    if (!requiredPermissions || requiredPermissions.length === 0) {
      return true;
    }

    const forwardedPermissions =
      request.user?.adminPermissions ?? request.adminContext?.permissions;
    if (!Array.isArray(forwardedPermissions)) {
      throw new ForbiddenException('缺少管理员权限上下文');
    }

    const permissionSet = new Set(forwardedPermissions);
    const hasAll = requiredPermissions.every((permission) =>
      permissionSet.has(permission),
    );
    if (!hasAll) {
      throw new ForbiddenException('权限不足');
    }

    return true;
  }
}
