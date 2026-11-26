import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export const CurrentTenantId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest();
    const value = request.user?.currentTenantId;
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  },
);
