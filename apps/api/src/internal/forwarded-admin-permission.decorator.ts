import { SetMetadata } from '@nestjs/common';

export const FORWARDED_ADMIN_PERMISSION_KEY = 'forwarded_admin_permissions';
export const FORWARDED_ADMIN_NO_PERMISSION_REQUIRED_KEY =
  'forwarded_admin_no_permission_required';

export const RequireForwardedAdminPermission = (...permissions: string[]) =>
  SetMetadata(FORWARDED_ADMIN_PERMISSION_KEY, permissions);

export const NoForwardedAdminPermissionRequired = () =>
  SetMetadata(FORWARDED_ADMIN_NO_PERMISSION_REQUIRED_KEY, true);
