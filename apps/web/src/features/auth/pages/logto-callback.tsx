import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { resolveApiBase } from "@/lib/api-base";
import { api } from "@/lib/api-client";
import { getStoredAttributionForRequest } from "@/lib/attribution";
import { getSafeAuthRedirect, isExternalAuthRedirect } from "@/features/auth/auth-redirect";
import { useAuthStore } from "@/stores/auth-store";

const BASE = resolveApiBase();
const LOGTO_STATE_KEY = "logto_login_state";
const LOGTO_STATUS_KEY = "logto_callback_status";
const LOGTO_STATE_TTL_MS = 10 * 60 * 1000;

interface StoredLogtoState {
  state: string;
  redirect: string;
  createdAt: number;
}

// 校验回调 state（CSRF），通过则返回安全重定向地址，否则 null。
function consumeLogtoState(value: string | null): string | null {
  const raw = sessionStorage.getItem(LOGTO_STATE_KEY);
  sessionStorage.removeItem(LOGTO_STATE_KEY);
  if (!value || !raw) return null;
  try {
    const payload = JSON.parse(raw) as StoredLogtoState;
    const isFresh = Date.now() - payload.createdAt <= LOGTO_STATE_TTL_MS;
    if (payload.state !== value || !isFresh) return null;
    return getSafeAuthRedirect(payload.redirect);
  } catch {
    return null;
  }
}

/**
 * Logto 微信扫码登录回调页（OIDC 授权码流）。
 * 路由 /auth-callback/logto，复用 startsWith("/auth-callback") 的公开路径白名单。
 */
export function LogtoCallbackPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const refresh = useAuthStore((s) => s.refresh);
  const [error, setError] = useState("");

  useEffect(() => {
    const authError = searchParams.get("error");
    const authErrorDescription = searchParams.get("error_description");
    const code = searchParams.get("code");
    const stateFromUrl = searchParams.get("state");

    if (authError) {
      setError(authErrorDescription || authError);
      return;
    }
    if (!code) {
      setError("缺少授权码");
      return;
    }

    const redirect = consumeLogtoState(stateFromUrl);
    if (!redirect) {
      setError("登录状态已失效，请重新登录");
      return;
    }

    // 防重复提交（React 严格模式下 effect 可能执行两次）
    if (sessionStorage.getItem(LOGTO_STATUS_KEY) === `pending:${code}`) return;
    sessionStorage.setItem(LOGTO_STATUS_KEY, `pending:${code}`);

    (async () => {
      try {
        const res = await fetch(`${BASE}/auth/logto-callback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ code, ...getStoredAttributionForRequest() }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.message || `登录失败 (${res.status})`);
        }
        await refresh();
        api.setTenantId(null);
        sessionStorage.removeItem(LOGTO_STATUS_KEY);
        if (isExternalAuthRedirect(redirect)) {
          window.location.replace(redirect);
        } else {
          navigate(redirect, { replace: true });
        }
      } catch (err) {
        sessionStorage.removeItem(LOGTO_STATUS_KEY);
        setError(err instanceof Error ? err.message : "登录失败");
      }
    })();
  }, [searchParams, navigate, refresh]);

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-neutral-50 px-4">
        <div className="w-full max-w-sm text-center">
          <h1 className="text-2xl font-bold">登录失败</h1>
          <p className="mt-4 text-red-600">{error}</p>
          <button
            onClick={() => navigate("/login")}
            className="mt-6 rounded-md bg-neutral-900 px-6 py-2 text-white"
          >
            返回登录
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-neutral-50">
      <div className="text-center">
        <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-neutral-300 border-t-neutral-900" />
        <p className="mt-4 text-sm text-neutral-500">正在登录...</p>
      </div>
    </div>
  );
}
