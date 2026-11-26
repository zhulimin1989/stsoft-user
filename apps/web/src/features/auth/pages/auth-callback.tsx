import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { resolveApiBase } from "@/lib/api-base";
import { api } from "@/lib/api-client";
import { getStoredAttributionForRequest } from "@/lib/attribution";
import { getSafeAuthRedirect, isExternalAuthRedirect } from "@/features/auth/auth-redirect";
import { useAuthStore } from "@/stores/auth-store";

const BASE = resolveApiBase();
const AUTH0_CODE_KEY = "auth0_callback_code";
const AUTH0_STATUS_KEY = "auth0_callback_status";
const AUTH0_REDIRECT_KEY = "auth0_callback_redirect";
const AUTH0_STATE_KEY = "auth0_login_state";
const AUTH0_STATE_TTL_MS = 10 * 60 * 1000;

interface StoredAuth0State {
  state: string;
  redirect: string;
  createdAt: number;
}

function consumeAuth0State(value: string | null) {
  const raw = sessionStorage.getItem(AUTH0_STATE_KEY);
  sessionStorage.removeItem(AUTH0_STATE_KEY);
  if (!value || !raw) {
    return null;
  }

  try {
    const payload = JSON.parse(raw) as StoredAuth0State;
    const isFresh = Date.now() - payload.createdAt <= AUTH0_STATE_TTL_MS;
    if (payload.state !== value || !isFresh) {
      return null;
    }
    return getSafeAuthRedirect(payload.redirect);
  } catch {
    return null;
  }
}

function clearCallbackStorage() {
  sessionStorage.removeItem(AUTH0_CODE_KEY);
  sessionStorage.removeItem(AUTH0_STATUS_KEY);
  sessionStorage.removeItem(AUTH0_REDIRECT_KEY);
  sessionStorage.removeItem(AUTH0_STATE_KEY);
}

export function AuthCallbackPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const refresh = useAuthStore((s) => s.refresh);
  const [error, setError] = useState("");

  useEffect(() => {
    const authError = searchParams.get("error");
    const authErrorDescription = searchParams.get("error_description");
    const codeFromUrl = searchParams.get("code");
    const stateFromUrl = searchParams.get("state");

    if (authError) {
      clearCallbackStorage();
      setError(authErrorDescription || authError);
      return;
    }

    if (codeFromUrl) {
      const redirect = consumeAuth0State(stateFromUrl);
      if (!redirect) {
        clearCallbackStorage();
        setError("登录状态已失效，请重新登录");
        return;
      }
      sessionStorage.setItem(AUTH0_CODE_KEY, codeFromUrl);
      sessionStorage.setItem(AUTH0_REDIRECT_KEY, redirect);
      window.history.replaceState(
        window.history.state,
        document.title,
        `${window.location.origin}${window.location.pathname}`,
      );
    }

    const code = codeFromUrl || sessionStorage.getItem(AUTH0_CODE_KEY);
    const redirect = sessionStorage.getItem(AUTH0_REDIRECT_KEY);
    if (!code) {
      setError("缺少授权码");
      return;
    }
    if (!redirect) {
      setError("登录状态已失效，请重新登录");
      return;
    }

    const status = sessionStorage.getItem(AUTH0_STATUS_KEY);
    if (status === code || status === `pending:${code}`) {
      return;
    }
    sessionStorage.setItem(AUTH0_STATUS_KEY, `pending:${code}`);

    (async () => {
      try {
        const res = await fetch(`${BASE}/auth/auth0-callback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            code,
            redirectUri: `${window.location.origin}${window.location.pathname}`,
            ...getStoredAttributionForRequest(),
          }),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.message || `登录失败 (${res.status})`);
        }

        await refresh();
        api.setTenantId(null);
        sessionStorage.setItem(AUTH0_STATUS_KEY, code);
        sessionStorage.removeItem(AUTH0_CODE_KEY);
        sessionStorage.removeItem(AUTH0_REDIRECT_KEY);
        const safeRedirect = getSafeAuthRedirect(redirect);
        if (isExternalAuthRedirect(safeRedirect)) {
          window.location.replace(safeRedirect);
        } else {
          navigate(safeRedirect, { replace: true });
        }
      } catch (err) {
        clearCallbackStorage();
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
