import {
type DeploymentBrandingConfig,
  type DeploymentConfigSnapshot,
  type DeploymentOAuthPublicConfig,
} from "@stsoft/shared";
import { resolveApiBase, withAppBasePath } from "@/lib/api-base";
import { Sentry } from "@/lib/sentry";
import i18n from "@/i18n";

export type AuthProvider = DeploymentConfigSnapshot["provider"];
export type AppLanguage = "en" | "zh";
export type RealnameMode = "fake" | "aliyun";
export type OAuthParams = DeploymentOAuthPublicConfig;
export type PlatformBrandingConfig = DeploymentBrandingConfig;

export interface PlatformRuntimeConfig {
  region?: DeploymentConfigSnapshot["region"];
  currency?: string;
  defaultLanguage?: AppLanguage;
}

export interface AuthConfig {
  version: string;
  provider: AuthProvider;
  showAuth0: boolean;
  showLogto: boolean;
  passwordViaLogto: boolean;
  locale: AppLanguage;
  oauth: OAuthParams;
  branding: PlatformBrandingConfig;
  auth0Configured: boolean;
  overseasLogto: boolean;
  logtoConfigured: boolean;
  smsEnabled: boolean;
  realnameMode: RealnameMode;
  phoneMemberInvitesEnabled: boolean;
}

export type AuthConfigLoadResult =
  | { ok: true; version: string }
  | { ok: false; reason: "timeout" | "network" | "http" | "invalid"; message: string };

export interface AuthConfigLoadOptions {
  attempts?: number;
  timeoutMs?: number;
  retryDelaysMs?: number[];
}

const OAUTH_KEYS: (keyof OAuthParams)[] = [
  "auth0Domain",
  "auth0ClientId",
  "auth0DbConnection",
  "logtoAppHost",
  "logtoAppId",
  "logtoWechatConnectorId",
];

// 构建期身份源仅用于 Vite 本地开发。生产构建必须通过同源 /auth/config 获取；
// 这样同一个静态镜像可安全部署到国内和海外，且不会烘焙错误租户作为隐式兜底。
const DEV_OAUTH: OAuthParams = import.meta.env.DEV
  ? {
      auth0Domain: import.meta.env.VITE_AUTH0_DOMAIN?.trim() || undefined,
      auth0ClientId: import.meta.env.VITE_AUTH0_CLIENT_ID?.trim() || undefined,
      auth0DbConnection:
        import.meta.env.VITE_AUTH0_DB_CONNECTION?.trim() || "Username-Password-Authentication",
      logtoAppHost: import.meta.env.VITE_LOGTO_APP_HOST?.trim() || undefined,
      logtoAppId: import.meta.env.VITE_LOGTO_APP_ID?.trim() || undefined,
      logtoWechatConnectorId: import.meta.env.VITE_LOGTO_WECHAT_CONNECTOR_ID?.trim() || undefined,
    }
  : {};

const DEV_PLATFORM: PlatformRuntimeConfig = import.meta.env.DEV
  ? {
      region: normalizeRegion(import.meta.env.VITE_PLATFORM_REGION),
      currency:
        import.meta.env.VITE_PLATFORM_CURRENCY?.trim() ||
        import.meta.env.VITE_BILLING_CURRENCY?.trim() ||
        import.meta.env.VITE_CURRENCY?.trim() ||
        undefined,
      defaultLanguage: normalizeLanguage(
        import.meta.env.VITE_PLATFORM_DEFAULT_LANGUAGE ?? import.meta.env.VITE_DEFAULT_LANGUAGE,
      ),
    }
  : {};

const DEFAULT_PUBLIC_GATEWAY_BASE_URL = "https://api.stsoft.ai";
const DEV_PUBLIC_GATEWAY_BASE_URL = import.meta.env.DEV
  ? import.meta.env.VITE_GATEWAY_BASE_URL?.trim() || undefined
  : undefined;

let currentVersion = "0";
let currentProvider: AuthProvider | null = import.meta.env.DEV ? devDefaultProvider() : null;
let pushedOauth: OAuthParams = {};
let currentRealnameMode: RealnameMode = "fake";
let currentSmsEnabled = false;
let currentPhoneMemberInvitesEnabled = import.meta.env.DEV;
let pushedPlatform: PlatformRuntimeConfig = {};
let pushedBranding: PlatformBrandingConfig = {};
let pushedPublicGatewayBaseUrl: string | undefined;

export function getPublicGatewayBaseUrl(): string {
  return (
    pushedPublicGatewayBaseUrl ||
    DEV_PUBLIC_GATEWAY_BASE_URL ||
    DEFAULT_PUBLIC_GATEWAY_BASE_URL
  ).replace(/\/+$/, "");
}

export function getPublicApiBaseUrl(): string {
  const base = getPublicGatewayBaseUrl();
  return base.endsWith("/v1") ? base : `${base}/v1`;
}

export function getAuthConfig(): AuthConfig {
  if (!currentProvider) {
    throw new Error("登录配置尚未加载");
  }
  const oauth = resolvedOauth();
  const platform = getRuntimePlatformConfig();
  const branding = getPlatformBranding();
  return {
    version: currentVersion,
    provider: currentProvider,
    showAuth0: !isDomesticDeployment(),
    showLogto: isDomesticDeployment(),
    passwordViaLogto: isDomesticDeployment(),
    locale: platform.defaultLanguage ?? (isDomesticDeployment() ? "zh" : "en"),
    oauth,
    branding,
    auth0Configured: Boolean(oauth.auth0Domain && oauth.auth0ClientId),
    logtoConfigured: Boolean(
      oauth.logtoAppHost && oauth.logtoAppId,
    ),
    overseasLogto: !isDomesticDeployment() && currentProvider === "logto",
    smsEnabled: currentSmsEnabled,
    realnameMode: currentRealnameMode,
    phoneMemberInvitesEnabled: currentPhoneMemberInvitesEnabled,
  };
}

export function getRuntimePlatformConfig(): PlatformRuntimeConfig {
  const platform = { ...DEV_PLATFORM, ...pushedPlatform };
  return {
    ...platform,
    currency: platform.currency ?? currencyForRegion(platform.region),
  };
}

export function isDomesticDeployment(): boolean {
  const region = getRuntimePlatformConfig().region;
  if (region) return region === "domestic";
  return false;
}

export function isPhoneMemberInviteEnabled(): boolean {
  return isDomesticDeployment() && currentPhoneMemberInvitesEnabled;
}

/** 平台对外品牌名。region 在渲染期已就绪，调用可靠。 */
export function platformBrandName(): string {
  return getPlatformBranding().siteName ?? "STSoft";
}

export function getPlatformBranding(): PlatformBrandingConfig {
  const domestic = isDomesticDeployment();
  const defaults: PlatformBrandingConfig = domestic
    ? {
        siteName: "STSoft",
        logoUrl: "/stsoft-logo-full.svg",
        themeColor: "#E8B464",
        faviconUrl: "/stsoft-kites-favicon.png?v=1",
        homeUrl: "https://istsoft.com",
      }
    : {
        siteName: "STSoft",
        logoUrl: "/stsoft-logo-full.svg",
        themeColor: "#E8B464",
        faviconUrl: "/stsoft-kites-favicon.png?v=1",
        homeUrl: "https://stsoft.ai",
      };
  const branding = { ...defaults, ...pushedBranding };
  // 国内版本沿用英文 STSoft 品牌，避免历史 basicInfo 覆盖登录页和导航 Logo。
  if (domestic) {
    branding.siteName = "STSoft";
    branding.logoUrl = "/stsoft-logo-full.svg";
    branding.faviconUrl = "/stsoft-kites-favicon.png?v=1";
  }
  return branding;
}

export function platformLogoUrl(): string {
  return resolveBrandAsset(
    getPlatformBranding().logoUrl,
    "/stsoft-logo-full.svg",
  );
}

export function platformFaviconUrl(): string {
  return resolveBrandAsset(
    getPlatformBranding().faviconUrl,
    "/stsoft-kites-favicon.png?v=1",
  );
}

export function platformHomeUrl(): string {
  return getPlatformBranding().homeUrl ?? (isDomesticDeployment() ? "https://istsoft.com" : "https://stsoft.ai");
}

export function platformThemeColor(): string {
  return getPlatformBranding().themeColor ?? "#0E2A47";
}

/** 在首屏渲染前把 Admin 下发的品牌同步到浏览器元数据。 */
export function applyPlatformMetadata(): void {
  document.title = i18n.t("platform.documentTitle");

  let favicon = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!favicon) {
    favicon = document.createElement("link");
    favicon.rel = "icon";
    document.head.appendChild(favicon);
  }
  favicon.type = "image/png";
  favicon.href = platformFaviconUrl();

  let themeColor = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!themeColor) {
    themeColor = document.createElement("meta");
    themeColor.name = "theme-color";
    document.head.appendChild(themeColor);
  }
  themeColor.content = platformThemeColor();
}

function resolveBrandAsset(value: string | undefined, fallback: string): string {
  const asset = value?.trim() || fallback;
  return /^https?:\/\//i.test(asset) ? asset : withAppBasePath(asset);
}

/** 把中文字面量里的 {{brand}} 占位替换为当前部署的品牌名（用于不走 i18n 的模块级常量）。 */
export function applyBrand(text: string): string {
  const brand = platformBrandName();
  return text.replace(/\{\{brand\}\}/g, brand);
}

export function applyAuthConfig(value: unknown): void {
  const root = asRecord(value);
  const version = normalizeVersion(root.version);
  const provider = normalizeProvider(root.provider);
  const platformSource = asRecord(root.platform);
  const region = normalizeRegion(platformSource.region);
  const currency = normalizeCurrency(platformSource.currency);
  const defaultLanguage = normalizeLanguage(platformSource.defaultLanguage);

  if (!version || !provider || !region || !currency) {
    throw new Error("运行时登录配置字段不完整");
  }
  if (provider === "auth0" && region === "domestic") {
    throw new Error(`登录身份源与部署区域不一致: ${region}/${provider}`);
  }

  const oauth = normalizeOAuth(root.oauth);
  const branding = normalizeBranding(root.branding);
  const realnameMode = normalizeRealnameMode(root.realnameMode);
  const gateway = normalizeGatewayBase(root.publicGatewayBaseUrl);
  const features = asRecord(root.features);

  currentVersion = version;
  currentProvider = provider;
  pushedOauth = oauth;
  pushedBranding = branding;
  pushedPlatform = {
    region,
    currency,
    ...(defaultLanguage ? { defaultLanguage } : {}),
  };
  if (realnameMode) currentRealnameMode = realnameMode;
  currentPhoneMemberInvitesEnabled = features.phoneMemberInvites === true;
  currentSmsEnabled = features.logtoSmsEnabled === true;
  if (gateway) pushedPublicGatewayBaseUrl = gateway;
}

/**
 * 启动前加载安全关键配置。生产环境不允许身份源 env fallback：重试仍失败时返回错误，
 * 调用方必须渲染 fail-closed 页面，不能挂载登录路由。
 */
export async function loadAuthConfig(
  options: AuthConfigLoadOptions = {},
): Promise<AuthConfigLoadResult> {
  const attempts = Math.max(1, Math.min(options.attempts ?? 3, 5));
  const timeoutMs = Math.max(250, options.timeoutMs ?? 3000);
  const retryDelays = options.retryDelaysMs ?? [300, 900];
  let lastFailure: Exclude<AuthConfigLoadResult, { ok: true }> = {
    ok: false,
    reason: "network",
    message: "登录配置加载失败",
  };

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const result = await loadAuthConfigOnce(timeoutMs);
    if (result.ok) return result;
    lastFailure = result;
    if (attempt < attempts - 1) {
      await delay(retryDelays[Math.min(attempt, retryDelays.length - 1)] ?? 900);
    }
  }

  Sentry.captureMessage("auth_config_bootstrap_failed", {
    level: "error",
    tags: { reason: lastFailure.reason },
    extra: { message: lastFailure.message, attempts },
  });
  return lastFailure;
}

async function loadAuthConfigOnce(timeoutMs: number): Promise<AuthConfigLoadResult> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${resolveApiBase()}/auth/config`, {
      credentials: "include",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      return { ok: false, reason: "http", message: `登录配置请求失败 (${response.status})` };
    }
    const body = (await response.json().catch(() => null)) as { data?: unknown } | null;
    if (!body?.data) {
      return { ok: false, reason: "invalid", message: "登录配置响应为空" };
    }
    try {
      applyAuthConfig(body.data);
      return { ok: true, version: currentVersion };
    } catch (error) {
      return {
        ok: false,
        reason: "invalid",
        message: error instanceof Error ? error.message : "登录配置无效",
      };
    }
  } catch (error) {
    const timeout = error instanceof DOMException && error.name === "AbortError";
    return {
      ok: false,
      reason: timeout ? "timeout" : "network",
      message: timeout ? "登录配置请求超时" : "无法连接登录配置服务",
    };
  } finally {
    window.clearTimeout(timer);
  }
}

function devDefaultProvider(): AuthProvider {
  const raw = import.meta.env.VITE_AUTH_PROVIDER?.trim();
  const configured = normalizeProvider(raw);
  if (configured) return configured;
  const logtoConfigured = Boolean(DEV_OAUTH.logtoAppHost && DEV_OAUTH.logtoAppId);
  const auth0Configured = Boolean(DEV_OAUTH.auth0Domain && DEV_OAUTH.auth0ClientId);
  return logtoConfigured && !auth0Configured ? "logto" : "auth0";
}

function resolvedOauth(): OAuthParams {
  const result: OAuthParams = {};
  for (const key of OAUTH_KEYS) result[key] = pushedOauth[key] ?? DEV_OAUTH[key];
  return result;
}

function normalizeOAuth(value: unknown): OAuthParams {
  const source = asRecord(value);
  const result: OAuthParams = {};
  for (const key of OAUTH_KEYS) {
    const raw = source[key];
    if (typeof raw === "string" && raw.trim()) result[key] = raw.trim();
  }
  return result;
}

function normalizeBranding(value: unknown): PlatformBrandingConfig {
  const src = asRecord(value);
  const output: PlatformBrandingConfig = {};
  for (const key of ["siteName", "logoUrl", "themeColor", "faviconUrl", "homeUrl"] as const) {
    const raw = src[key];
    if (typeof raw === "string" && raw.trim()) output[key] = raw.trim();
  }
  return output;
}

function normalizeGatewayBase(value: unknown): string | undefined {
  const normalized = String(value ?? "").trim();
  if (!/^https?:\/\//i.test(normalized)) return undefined;
  return normalized.replace(/\/+$/, "");
}

function normalizeProvider(value: unknown): AuthProvider | undefined {
  return value === "auth0" || value === "logto" ? value : undefined;
}

function normalizeRealnameMode(value: unknown): RealnameMode | undefined {
  return value === "fake" || value === "aliyun" ? value : undefined;
}

function normalizeVersion(value: unknown): string | undefined {
  const normalized = String(value ?? "").trim();
  return /^\d+$/.test(normalized) ? normalized : undefined;
}

function normalizeCurrency(value: unknown): string | undefined {
  const normalized = String(value ?? "").trim().toLowerCase();
  return /^[a-z]{3}$/.test(normalized) ? normalized : undefined;
}

function normalizeLanguage(value: unknown): AppLanguage | undefined {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "zh" || normalized === "zh-cn") return "zh";
  if (normalized === "en" || normalized === "en-us") return "en";
  return undefined;
}

function normalizeRegion(value: unknown): PlatformRuntimeConfig["region"] | undefined {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "domestic" || normalized === "cn" || normalized === "china") return "domestic";
  if (
    normalized === "overseas" ||
    normalized === "global" ||
    normalized === "intl" ||
    normalized === "international"
  ) {
    return "overseas";
  }
  return undefined;
}

function currencyForRegion(region: PlatformRuntimeConfig["region"] | undefined): string | undefined {
  if (region === "domestic") return "cny";
  if (region === "overseas") return "usd";
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, Math.max(0, ms)));
}
