function trimTrailingSlash(value: string) {
  return value.replace(/\/+$/, "");
}

function defaultApiBase() {
  const basePath = resolveAppBasePath();
  return basePath ? `${basePath}/api` : "/api";
}

export function resolveApiBase() {
  const configured =
    import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_BASE || "";
  const trimmed = configured.trim();
  return trimmed ? trimTrailingSlash(trimmed) : defaultApiBase();
}

export function resolveAppBasePath() {
  const basePath = trimTrailingSlash(import.meta.env.BASE_URL || "/");
  return basePath && basePath !== "/" ? basePath : "";
}

export function toRoutePathname(pathname: string) {
  const basePath = resolveAppBasePath();
  if (basePath && (pathname === basePath || pathname.startsWith(`${basePath}/`))) {
    return pathname.slice(basePath.length) || "/";
  }
  return pathname;
}

export function withAppBasePath(pathname: string) {
  const basePath = resolveAppBasePath();
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  return `${basePath}${normalized}`;
}
