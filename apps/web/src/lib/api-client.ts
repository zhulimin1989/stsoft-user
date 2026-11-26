import type { ApiResponse } from '@ruidong/shared';
import { resolveApiBase, toRoutePathname, withAppBasePath } from '@/lib/api-base';

const BASE = resolveApiBase();
const TENANT_STORAGE_KEY = "raytone.currentTenantId";

/** 业务错误：保留后端返回的 code（如 'REALNAME_REQUIRED'）与 HTTP status，供调用方判断。 */
export class ApiError extends Error {
  readonly code: number | string;
  readonly status: number;
  constructor(message: string, code: number | string, status: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

function isSessionOptionalPath(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/register") ||
    pathname.startsWith("/auth-callback") ||
    pathname.startsWith("/sso/authorize") ||
    pathname.startsWith("/payment/") ||
    pathname.startsWith("/models") ||
    pathname.startsWith("/docs")
  );
}

function getStoredTenantId(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TENANT_STORAGE_KEY);
}

function buildHeaders(
  baseHeaders: HeadersInit | undefined,
  hasBody: boolean,
  includeTenant: boolean,
  jsonBody: boolean,
  tenantOverride?: string | null,
): HeadersInit {
  // FormData（jsonBody=false）时不设 Content-Type，交给浏览器带 multipart boundary。
  const headers: Record<string, string> = hasBody && jsonBody
    ? { "Content-Type": "application/json" }
    : {};
  // skipTenantHeader(includeTenant=false) 绝对禁止发送 tenant 头（即使传了 override）。
  // 否则：显式 tenantId override（如 TokenPlan 账单/发票寻址个人工作区）优先于 localStorage 当前工作区；
  // 仅在非空字符串时覆盖，避免把 ''/undefined 写进头。BFF 仍会校验该 tenant 的成员权限。
  const override = tenantOverride?.trim();
  const tenantId = includeTenant ? (override || getStoredTenantId()) : null;
  if (tenantId) headers["X-Tenant-Id"] = tenantId;
  return { ...headers, ...baseHeaders };
}

let isRefreshing = false;
let refreshPromise: Promise<boolean> | null = null;

async function request<T>(
  path: string,
  options?: RequestInit & { skipAuthRedirect?: boolean; skipTenantHeader?: boolean; tenantId?: string },
): Promise<T> {
  const { skipAuthRedirect, skipTenantHeader, tenantId: tenantOverride, ...fetchOptions } = options ?? {};

  const hasBody = fetchOptions?.body != null;
  const isFormData =
    typeof FormData !== 'undefined' && fetchOptions?.body instanceof FormData;
  const headers = buildHeaders(fetchOptions?.headers, hasBody, !skipTenantHeader, !isFormData, tenantOverride);

  const res = await fetch(`${BASE}${path}`, {
    credentials: 'include',
    headers,
    ...fetchOptions,
  });

  if (res.status === 401) {
    // 防止并发刷新：复用同一个 refresh promise
    if (!isRefreshing) {
      isRefreshing = true;
      refreshPromise = refreshToken().finally(() => {
        isRefreshing = false;
        refreshPromise = null;
      });
    }

    const refreshed = await (refreshPromise ?? Promise.resolve(false));
    if (refreshed) {
      const retry = await fetch(`${BASE}${path}`, {
        credentials: 'include',
        headers,
        ...fetchOptions,
      });
      if (retry.ok) {
        const data = (await retry.json()) as ApiResponse<T>;
        return data.data;
      }
    }
    if (
      !skipAuthRedirect &&
      typeof window !== 'undefined' &&
      !isSessionOptionalPath(toRoutePathname(window.location.pathname))
    ) {
      window.location.href = withAppBasePath('/login');
    }
    throw new Error('未登录');
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    const text = await res.text();
    const preview = text.trim().slice(0, 80);
    throw new Error(
      preview.startsWith("<")
        ? "API 网关返回了页面内容，请检查 /api 反向代理配置"
        : preview || "API 返回格式不是 JSON",
    );
  }

  const data = (await res.json()) as ApiResponse<T>;
  if (!res.ok || data.code !== 0) {
    throw new ApiError(data.message || '请求失败', data.code, res.status);
  }
  return data.data;
}

async function refreshToken(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface BlobDownload {
  blob: Blob;
  /** 从 Content-Disposition 解析出的文件名（若有）。 */
  filename: string | null;
}

function parseContentDispositionFilename(disposition: string | null): string | null {
  if (!disposition) return null;
  // 优先 RFC 5987 的 filename*=UTF-8''xxx
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(disposition);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].replace(/^"|"$/g, ""));
    } catch {
      /* 解码失败则回退普通 filename */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  return plain?.[1] ?? null;
}

/**
 * 二进制下载：带 cookie + 租户头（同 request），命中 401 走一次刷新重试。
 * 非 2xx 时尽量解析后端 {code,message} 信封并抛 ApiError。
 */
async function requestBlob(
  path: string,
  options?: { skipTenantHeader?: boolean; tenantId?: string },
): Promise<BlobDownload> {
  const { skipTenantHeader, tenantId: tenantOverride } = options ?? {};
  const headers = buildHeaders(undefined, false, !skipTenantHeader, false, tenantOverride);

  const doFetch = () => fetch(`${BASE}${path}`, { credentials: "include", headers });

  let res = await doFetch();
  if (res.status === 401) {
    if (!isRefreshing) {
      isRefreshing = true;
      refreshPromise = refreshToken().finally(() => {
        isRefreshing = false;
        refreshPromise = null;
      });
    }
    const refreshed = await (refreshPromise ?? Promise.resolve(false));
    if (refreshed) res = await doFetch();
  }

  if (!res.ok) {
    let message = `下载失败（${res.status}）`;
    let code: number | string = res.status;
    try {
      const data = (await res.json()) as ApiResponse<unknown>;
      if (data?.message) message = data.message;
      if (data?.code !== undefined) code = data.code;
    } catch {
      /* 非 JSON 响应,沿用默认 message */
    }
    throw new ApiError(message, code, res.status);
  }

  const blob = await res.blob();
  const filename = parseContentDispositionFilename(res.headers.get("content-disposition"));
  return { blob, filename };
}

export const api = {
  get: <T>(path: string, opts?: { skipAuthRedirect?: boolean; skipTenantHeader?: boolean; tenantId?: string }) =>
    request<T>(path, opts),
  post: <T>(path: string, body?: unknown, opts?: { skipTenantHeader?: boolean; tenantId?: string }) =>
    request<T>(path, {
      method: 'POST',
      body:
        body instanceof FormData
          ? body
          : body
            ? JSON.stringify(body)
            : undefined,
      ...opts,
    }),
  patch: <T>(path: string, body?: unknown, opts?: { tenantId?: string }) =>
    request<T>(path, { method: 'PATCH', body: body ? JSON.stringify(body) : undefined, ...opts }),
  put: <T>(path: string, body?: unknown, opts?: { tenantId?: string }) =>
    request<T>(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined, ...opts }),
  delete: <T>(path: string, opts?: { tenantId?: string }) => request<T>(path, { method: 'DELETE', ...opts }),
  getBlob: (path: string, opts?: { skipTenantHeader?: boolean; tenantId?: string }) =>
    requestBlob(path, opts),
  getTenantId: getStoredTenantId,
  setTenantId: (tenantId: string | null) => {
    if (typeof window === "undefined") return;
    if (tenantId) window.localStorage.setItem(TENANT_STORAGE_KEY, tenantId);
    else window.localStorage.removeItem(TENANT_STORAGE_KEY);
  },
};
