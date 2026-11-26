export const API_DEFAULT_PATH = "/activity";

export function isTokenPlanPath(pathname: string): boolean {
  return pathname === "/subscription" || pathname.startsWith("/subscription/");
}

export function shouldShowTokenPlanNavigation(tenantType: string | null | undefined): boolean {
  return tenantType !== "enterprise";
}

export function accountSwitchReplacePath(
  pathname: string,
  targetTenantType: string | null | undefined,
): string | null {
  return targetTenantType === "enterprise" && isTokenPlanPath(pathname)
    ? API_DEFAULT_PATH
    : null;
}
