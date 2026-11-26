import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import {
  authProviderForRegion,
  isDomesticRegion,
  providerCompatibleWithRegion,
  regionFromLegacyAuthProvider,
  type DeploymentAuthProvider,
  type DeploymentBrandingConfig,
  type DeploymentConfigSnapshot,
  type DeploymentLanguage,
  type DeploymentOAuthPublicConfig,
  type DeploymentRegion,
} from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';

export type AuthProvider = DeploymentAuthProvider;
export type PlatformRegion = DeploymentRegion;
export type PlatformLanguage = DeploymentLanguage;

export type PlatformRuntimeConfig = Pick<
  DeploymentConfigSnapshot,
  'region' | 'currency' | 'defaultLanguage'
>;

const DEPLOYMENT_CONFIG_KEY = 'deploymentConfig';
const LEGACY_KEYS = ['platformConfig', 'authConfig', 'oauthConfig', 'basicInfo'] as const;

type StoredDeploymentConfig = Omit<DeploymentConfigSnapshot, 'version' | 'provider'> & {
  provider?: unknown;
};

/**
 * 登录、实名与公开运行时配置的唯一读取入口。
 *
 * 认证配置很小且属于安全关键路径，因此不再使用进程内 TTL 缓存：每次读取数据库中的
 * 单条 deploymentConfig 快照。这样多 Pod / cluster worker 会立即看到同一版本。
 */
@Injectable()
export class RuntimeConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async getDeploymentConfig(): Promise<DeploymentConfigSnapshot> {
    const row = await this.prisma.runtimeConfig.findUnique({
      where: { key: DEPLOYMENT_CONFIG_KEY },
    });
    if (row) {
      return normalizeStoredSnapshot(parseStoredValue(row.value), row.version.toString());
    }

    return this.readLegacyOrEnvironmentFallback();
  }

  /**
   * 当前环境生效的身份源：AUTH_IDP=logto 时为 logto，否则为该区域的默认身份源（authing / auth0）。
   * 部署快照里的 provider 只是区域默认值，不知道本环境是否已切到 Logto。
   */
  async getAuthProvider(): Promise<AuthProvider> {
    return this.effectiveProvider((await this.getDeploymentConfig()).provider);
  }

  effectiveProvider(regionDefault: AuthProvider): AuthProvider {
    const idp = this.config.get<string>('AUTH_IDP')?.trim().toLowerCase();
    return idp === 'logto' ? 'logto' : regionDefault;
  }

  async getRegion(): Promise<DeploymentRegion> {
    return (await this.getDeploymentConfig()).region;
  }

  async isDomestic(): Promise<boolean> {
    return isDomesticRegion(await this.getRegion());
  }

  async getPlatformConfig(): Promise<PlatformRuntimeConfig> {
    const snapshot = await this.getDeploymentConfig();
    return {
      region: snapshot.region,
      currency: snapshot.currency,
      ...(snapshot.defaultLanguage ? { defaultLanguage: snapshot.defaultLanguage } : {}),
    };
  }

  async getOAuthConfig(): Promise<DeploymentOAuthPublicConfig> {
    return (await this.getDeploymentConfig()).oauth;
  }

  /**
   * Phone-only tenant rows are unreadable by pre-feature API builds. Production
   * therefore requires an explicit post-rollout switch. Every environment also
   * needs the dedicated blind-index key; without it the public feature contract
   * fails closed even when the rollout switch was accidentally enabled.
   */
  phoneMemberInvitesEnabled(): boolean {
    const lookupKey = this.config.get<string>('PHONE_LOOKUP_HMAC_KEY')?.trim() ?? '';
    if (!/^[0-9a-fA-F]{64}$/.test(lookupKey)) return false;
    const encryptionKey = this.config.get<string>('EMAIL_PHONE_ENCRYPTION_KEY')?.trim() ?? '';
    if (
      /^[0-9a-fA-F]{64}$/.test(encryptionKey)
      && lookupKey.toLowerCase() === encryptionKey.toLowerCase()
    ) {
      return false;
    }

    const configured = this.config.get<string>('TENANT_PHONE_INVITES_ENABLED')
      ?.trim()
      .toLowerCase();
    if (configured === 'true' || configured === '1') return true;
    if (configured === 'false' || configured === '0') return false;
    return !isProduction(this.config);
  }

  /**
   * 幂等应用 admin 下发快照。只允许更高 version 覆盖，避免延迟重试把新配置回滚。
   */
  async applyDeploymentConfig(value: unknown): Promise<DeploymentConfigSnapshot> {
    const incoming = normalizeIncomingSnapshot(value);
    const incomingVersion = BigInt(incoming.version);
    const storedValue = JSON.stringify(toStoredSnapshot(incoming));

    const updated = await this.prisma.runtimeConfig.updateMany({
      where: {
        key: DEPLOYMENT_CONFIG_KEY,
        version: { lt: incomingVersion },
      },
      data: { value: storedValue, version: incomingVersion },
    });

    if (updated.count === 0) {
      const existing = await this.prisma.runtimeConfig.findUnique({
        where: { key: DEPLOYMENT_CONFIG_KEY },
      });
      if (!existing) {
        try {
          await this.prisma.runtimeConfig.create({
            data: {
              key: DEPLOYMENT_CONFIG_KEY,
              value: storedValue,
              version: incomingVersion,
            },
          });
        } catch (error) {
          if (!isUniqueConstraintError(error)) throw error;
          await this.prisma.runtimeConfig.updateMany({
            where: {
              key: DEPLOYMENT_CONFIG_KEY,
              version: { lt: incomingVersion },
            },
            data: { value: storedValue, version: incomingVersion },
          });
        }
      }
    }

    return this.getDeploymentConfig();
  }

  private async readLegacyOrEnvironmentFallback(): Promise<DeploymentConfigSnapshot> {
    const rows = await this.prisma.runtimeConfig.findMany({
      where: { key: { in: [...LEGACY_KEYS] } },
    });
    const legacy = new Map(rows.map((row) => [row.key, parseStoredValue(row.value)]));
    const platform = asRecord(legacy.get('platformConfig'));
    const auth = asRecord(legacy.get('authConfig'));
    const oauth = normalizeOAuth(legacy.get('oauthConfig'));
    const branding = normalizeBranding(legacy.get('basicInfo'));

    const region =
      normalizeRegion(platform.region) ??
      normalizeRegion(this.config.get<string>('PLATFORM_REGION')) ??
      regionFromLegacyAuthProvider(auth.provider) ??
      regionFromLegacyAuthProvider(this.config.get<string>('AUTH_PROVIDER'));

    if (!region && isProduction(this.config)) {
      throw new InternalServerErrorException(
        '部署区域未配置：请下发 deploymentConfig 或设置 PLATFORM_REGION',
      );
    }

    const resolvedRegion = region ?? 'overseas';
    const currency = normalizeCurrency(
      platform.currency ??
        this.config.get<string>('BILLING_PLATFORM_CURRENCY') ??
        this.config.get<string>('PLATFORM_CURRENCY') ??
        this.config.get<string>('BILLING_CURRENCY'),
      resolvedRegion === 'domestic' ? 'cny' : 'usd',
    );
    const defaultLanguage = normalizeLanguage(
      platform.defaultLanguage ??
        this.config.get<string>('PLATFORM_DEFAULT_LANGUAGE') ??
        this.config.get<string>('DEFAULT_LANGUAGE'),
    ) ?? (resolvedRegion === 'domestic' ? 'zh' : 'en');

    return {
      version: '0',
      region: resolvedRegion,
      provider: authProviderForRegion(resolvedRegion),
      currency,
      defaultLanguage,
      oauth,
      ...(Object.keys(branding).length > 0 ? { branding } : {}),
    };
  }
}

function normalizeIncomingSnapshot(value: unknown): DeploymentConfigSnapshot {
  const src = asRecord(value);
  const version = normalizeVersion(src.version);
  const region = normalizeRegion(src.region);
  if (!region) throw new BadRequestException('deploymentConfig.region 非法');
  const expectedProvider = authProviderForRegion(region);
  if (!providerCompatibleWithRegion(src.provider, region)) {
    throw new BadRequestException(
      `deploymentConfig.provider 与 region 冲突: ${String(src.provider ?? '')}/${region}`,
    );
  }
  const currency = normalizeCurrency(src.currency);
  const defaultLanguage = normalizeLanguage(src.defaultLanguage);
  const branding = normalizeBranding(src.branding);
  return {
    version,
    region,
    provider: expectedProvider,
    currency,
    ...(defaultLanguage ? { defaultLanguage } : {}),
    oauth: normalizeOAuth(src.oauth),
    ...(Object.keys(branding).length > 0 ? { branding } : {}),
  };
}

function normalizeStoredSnapshot(value: unknown, version: string): DeploymentConfigSnapshot {
  const src = asRecord(value);
  const region = normalizeRegion(src.region);
  if (!region) throw new InternalServerErrorException('已存 deploymentConfig.region 非法');
  const currency = normalizeCurrency(src.currency, region === 'domestic' ? 'cny' : 'usd');
  const defaultLanguage = normalizeLanguage(src.defaultLanguage) ??
    (region === 'domestic' ? 'zh' : 'en');
  const branding = normalizeBranding(src.branding);
  return {
    version,
    region,
    provider: authProviderForRegion(region),
    currency,
    defaultLanguage,
    oauth: normalizeOAuth(src.oauth),
    ...(Object.keys(branding).length > 0 ? { branding } : {}),
  };
}

function toStoredSnapshot(snapshot: DeploymentConfigSnapshot): StoredDeploymentConfig {
  return {
    region: snapshot.region,
    currency: snapshot.currency,
    ...(snapshot.defaultLanguage ? { defaultLanguage: snapshot.defaultLanguage } : {}),
    oauth: snapshot.oauth,
    ...(snapshot.branding ? { branding: snapshot.branding } : {}),
  };
}

function normalizeVersion(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new BadRequestException('deploymentConfig.version 必须为正整数');
  }
  return BigInt(raw).toString();
}

function normalizeOAuth(value: unknown): DeploymentOAuthPublicConfig {
  const src = asRecord(value);
  const output: DeploymentOAuthPublicConfig = {};
  for (const key of [
    'auth0Domain',
    'auth0ClientId',
    'auth0DbConnection',
    'logtoAppHost',
    'logtoAppId',
    'logtoWechatConnectorId',
  ] as const) {
    const raw = src[key];
    if (typeof raw === 'string' && raw.trim()) output[key] = raw.trim();
  }
  return output;
}

function normalizeBranding(value: unknown): DeploymentBrandingConfig {
  const src = asRecord(value);
  const output: DeploymentBrandingConfig = {};
  for (const key of ['siteName', 'logoUrl', 'themeColor', 'faviconUrl', 'homeUrl'] as const) {
    const raw = src[key];
    if (typeof raw === 'string' && raw.trim()) output[key] = raw.trim();
  }
  return output;
}

function normalizeCurrency(value: unknown, fallback?: string): string {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (/^[a-z]{3}$/.test(normalized)) return normalized;
  if (fallback) return fallback;
  throw new BadRequestException('deploymentConfig.currency 必须为 3 位币种代码');
}

function normalizeLanguage(value: unknown): DeploymentLanguage | undefined {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'zh' || normalized === 'zh-cn') return 'zh';
  if (normalized === 'en' || normalized === 'en-us') return 'en';
  return undefined;
}

function normalizeRegion(value: unknown): DeploymentRegion | undefined {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'domestic' || normalized === 'cn' || normalized === 'china') return 'domestic';
  if (
    normalized === 'overseas' ||
    normalized === 'global' ||
    normalized === 'intl' ||
    normalized === 'international'
  ) {
    return 'overseas';
  }
  return undefined;
}

function parseStoredValue(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function isProduction(config: ConfigService): boolean {
  return config.get<string>('NODE_ENV') === 'production' ||
    config.get<string>('APP_ENV') === 'production';
}
