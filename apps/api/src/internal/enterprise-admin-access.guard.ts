import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { EnterpriseAdminAuditService, AuditRequest } from '../enterprise-admin/enterprise-admin-audit.service';
import { InternalTokenGuard } from './internal-token.guard';
import { ForwardedAdminPermissionGuard } from './forwarded-admin-permission.guard';

@Injectable()
export class EnterpriseAdminAccessGuard implements CanActivate {
  constructor(private readonly tokens: InternalTokenGuard, private readonly permissions: ForwardedAdminPermissionGuard,
    private readonly audit: EnterpriseAdminAuditService) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuditRequest & { adminContext?: { adminId: string; requestId?: string } }>();
    let actor = this.audit.context(request);
    try {
      this.tokens.canActivate(context);
      actor = this.audit.context(request, request.adminContext);
      context.switchToHttp().getResponse().header('X-Request-Id', actor.correlationId);
      return this.permissions.canActivate(context);
    } catch (error) { await this.audit.rejected(actor, 'ACCESS_REJECTED', this.audit.errorCode(error)); throw error; }
  }
}
