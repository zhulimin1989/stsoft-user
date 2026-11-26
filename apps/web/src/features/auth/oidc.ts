// OAuth/OIDC 跳转助手:从 login.tsx 抽出,供国内(logto)/ 国际(auth0)两个登录面板复用。
// state key 与 payload 形状保持不变,回调页(auth-callback / logto-callback)按这些 key 校验。
import { api } from "@/lib/api-client";
import { getAuthConfig } from "@/features/auth/auth-config";

const AUTH0_STATE_KEY = "auth0_login_state";
const LOGTO_STATE_KEY = "logto_login_state";

interface StoredOidcState {
  state: string;
  redirect: string;
  createdAt: number;
}

export type Auth0Connection = "google-oauth2" | "github";
type Auth0Prompt = "login" | "select_account";

// crypto.randomUUID() 仅安全上下文(HTTPS/localhost)可用；测试环境走 http://<IP>:port
// 是非安全上下文,需降级。state 仅为不透明 CSRF 串,随机性足够即可。
function randomState(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    // 落到最终 fallback
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`;
}

function storeState(key: string, appRedirect: string): string {
  const state = randomState();
  const payload: StoredOidcState = { state, redirect: appRedirect, createdAt: Date.now() };
  sessionStorage.setItem(key, JSON.stringify(payload));
  return state;
}

function appBase(): string {
  return window.location.origin + (import.meta.env.BASE_URL || "/").replace(/\/$/, "");
}

export function getAuth0LoginUrl(
  redirectUri: string,
  appRedirect: string,
  options: { connection?: Auth0Connection; prompt?: Auth0Prompt } = {},
): string {
  const { auth0Domain, auth0ClientId } = getAuthConfig().oauth;
  const params = new URLSearchParams({
    response_type: "code",
    client_id: auth0ClientId ?? "",
    redirect_uri: redirectUri,
    scope: "openid profile email",
    state: storeState(AUTH0_STATE_KEY, appRedirect),
  });
  if (options.connection) params.set("connection", options.connection);
  if (options.prompt) params.set("prompt", options.prompt);
  if (options.prompt === "login") params.set("max_age", "0");
  return `https://${auth0Domain}/authorize?${params.toString()}`;
}

/** 海外 Logto 授权地址。direct_sign_in 直接拉起对应社交登录；identities scope 让回调能识别登录方式。 */
export function getOverseasLogtoLoginUrl(
  redirectUri: string,
  appRedirect: string,
  social: "google" | "github",
): string {
  const { logtoAppHost, logtoAppId } = getAuthConfig().oauth;
  const params = new URLSearchParams({
    response_type: "code",
    client_id: logtoAppId ?? "",
    redirect_uri: redirectUri,
    scope: "openid profile email identities",
    // 回调页（auth-callback）按 Auth0 的 state key 校验，Logto 复用同一个，回调页不用分支。
    state: storeState(AUTH0_STATE_KEY, appRedirect),
    direct_sign_in: `social:${social}`,
    prompt: "login",
  });
  return `${(logtoAppHost ?? "").replace(/\/$/, "")}/oidc/auth?${params.toString()}`;
}

export function getLogtoLoginUrl(redirectUri: string, appRedirect: string, social = false): string {
  const { logtoAppHost, logtoAppId, logtoWechatConnectorId } = getAuthConfig().oauth;
  if (!logtoAppHost || !logtoAppId) throw new Error("Logto 登录尚未配置");
  const params = new URLSearchParams({
    response_type: "code",
    client_id: logtoAppId,
    redirect_uri: redirectUri,
    scope: "openid profile email phone",
    state: storeState(LOGTO_STATE_KEY, appRedirect),
  });
  // 拉起微信社会化登录的身份源标识(admin 下发的 logtoWechatConnectorId)
  if (social && logtoWechatConnectorId) params.set("direct_sign_in", `social:${logtoWechatConnectorId}`);
  // Logto v3 OIDC 授权端点
  return `${logtoAppHost}/oidc/auth?${params.toString()}`;
}

/** 跳转到 Auth0 授权页(社会化登录会先登出本地会话)。 */
export async function redirectToAuth0(opts: {
  connection?: Auth0Connection;
  redirect: string;
  logout: () => Promise<void>;
}): Promise<void> {
  if (opts.connection) {
    try {
      await opts.logout();
    } catch {
      // 本地会话已失效也继续跳转 Auth0
    }
    api.setTenantId(null);
  }
  const redirectUri = `${appBase()}/auth-callback`;
  window.location.href = getAuth0LoginUrl(redirectUri, opts.redirect, {
    connection: opts.connection,
    prompt: opts.connection ? "login" : undefined,
  });
}

/** 跳转到海外 Logto 授权页（Google / GitHub），与 redirectToAuth0 一样先登出本地会话。 */
export async function redirectToOverseasLogto(opts: {
  connection: Auth0Connection;
  redirect: string;
  logout: () => Promise<void>;
}): Promise<void> {
  try {
    await opts.logout();
  } catch {
    // 本地会话已失效也继续跳转 Logto
  }
  api.setTenantId(null);
  const redirectUri = `${appBase()}/auth-callback`;
  const social = opts.connection === "github" ? "github" : "google";
  window.location.href = getOverseasLogtoLoginUrl(redirectUri, opts.redirect, social);
}

/** 跳转到 Logto OIDC 授权页(微信扫码)。 */
export async function redirectToLogto(opts: {
  social?: boolean;
  redirect: string;
  logout: () => Promise<void>;
}): Promise<void> {
  try {
    await opts.logout();
  } catch {
    // 本地会话已失效也继续跳转 Logto
  }
  api.setTenantId(null);
  // 复用 startsWith("/auth-callback") 白名单的子路径
  const redirectUri = `${appBase()}/auth-callback/logto`;
  window.location.href = getLogtoLoginUrl(redirectUri, opts.redirect, opts.social);
}

/** Auth0 数据库连接的「忘记密码」:前端直连 Auth0 dbconnections/change_password。 */
export async function requestAuth0PasswordReset(
  email: string,
  fallbackMessage: string,
  configMessage = fallbackMessage,
): Promise<void> {
  const { auth0Domain, auth0ClientId, auth0DbConnection } = getAuthConfig().oauth;
  if (!auth0Domain || !auth0ClientId) {
    throw new Error(configMessage);
  }

  const res = await fetch(`https://${auth0Domain}/dbconnections/change_password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: auth0ClientId,
      email,
      connection: auth0DbConnection ?? "Username-Password-Authentication",
    }),
  });

  const contentType = res.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json")
    ? await res.json().catch(() => null)
    : await res.text().catch(() => "");
  if (!res.ok) {
    const message =
      payload && typeof payload === "object" && "error_description" in payload
        ? String((payload as { error_description?: unknown }).error_description)
        : typeof payload === "string" && payload.trim()
          ? payload
          : fallbackMessage;
    throw new Error(message);
  }
}
