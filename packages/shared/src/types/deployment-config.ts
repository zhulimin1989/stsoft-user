export type DeploymentRegion = 'domestic' | 'overseas';
/** 目标身份源是 Logto。authing / auth0 只作为迁移期遗留值，不能再用来推断区域。 */
export type DeploymentAuthProvider = 'logto' | 'authing' | 'auth0';
export type DeploymentLanguage = 'zh' | 'en';

export interface DeploymentOAuthPublicConfig {
  auth0Domain?: string;
  auth0ClientId?: string;
  auth0DbConnection?: string;
  logtoAppHost?: string;
  logtoAppId?: string;
  logtoWechatConnectorId?: string;
}

/** Admin 下发给用户门户的公开站点品牌配置。 */
export interface DeploymentBrandingConfig {
  siteName?: string;
  logoUrl?: string;
  themeColor?: string;
  faviconUrl?: string;
  homeUrl?: string;
}

/**
 * 跨服务部署配置快照。version 是 admin 数据库生成的单调递增十进制字符串；
 * region 是国内/海外产品形态的唯一真相源。provider 是该区域切到 Logto 之前的默认身份源
 * （国内 authing / 海外 auth0），由 region 派生；某个环境是否已切到 Logto 由各服务的
 * AUTH_IDP=logto 决定，user-api 对外报告的生效值见 RuntimeConfigService.getAuthProvider。
 */
export interface DeploymentConfigSnapshot {
  version: string;
  region: DeploymentRegion;
  provider: DeploymentAuthProvider;
  currency: string;
  defaultLanguage?: DeploymentLanguage;
  oauth: DeploymentOAuthPublicConfig;
  branding?: DeploymentBrandingConfig;
}

/** 该区域切到 Logto 之前的默认身份源。不代表当前环境已生效的身份源。 */
export function authProviderForRegion(region: DeploymentRegion): DeploymentAuthProvider {
  return region === 'domestic' ? 'logto' : 'auth0';
}

export function normalizeAuthProvider(value: unknown): DeploymentAuthProvider | undefined {
  const normalized = String(value ?? '').trim().toLowerCase();
  return normalized === 'logto' || normalized === 'authing' || normalized === 'auth0'
    ? normalized
    : undefined;
}

export function isDomesticRegion(region: DeploymentRegion | string | undefined | null): boolean {
  return region === 'domestic';
}

/** 仅遗留 IdP 名称还能反推区域。Logto 同时服务国内和海外，不能从 provider 推断。 */
export function regionFromLegacyAuthProvider(value: unknown): DeploymentRegion | undefined {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'authing') return 'domestic';
  if (normalized === 'auth0') return 'overseas';
  return undefined;
}

/** 未传 provider 视为兼容；传了就必须是已知值，且遗留值要与 region 一致。 */
export function providerCompatibleWithRegion(
  provider: unknown,
  region: DeploymentRegion,
): boolean {
  if (String(provider ?? '').trim() === '') return true;
  const normalized = normalizeAuthProvider(provider);
  if (!normalized) return false;
  if (normalized === 'logto') return true;
  return regionFromLegacyAuthProvider(normalized) === region;
}
