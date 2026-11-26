import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { AliyunOssObjectStoreClient } from './aliyun-oss-object-store.client';
import { LocalObjectStoreClient } from './local-object-store.client';
import { S3ObjectStoreClient } from './s3-object-store.client';
import type {
  ObjectStoreClient,
  ObjectStoreConfig,
  ObjectStoreProvider,
} from './object-store.types';

/**
 * 企业实名对象存储 factory。独立 ENTERPRISE_VERIFY_* env（不复用发票/gateway 桶）。
 * 远端 provider 配置不完整时直接失败，避免营业执照误落 local。
 */
@Injectable()
export class ObjectStoreFactory {
  private readonly clients = new Map<string, ObjectStoreClient>();

  constructor(private readonly config: ConfigService) {}

  private env(key: string): string | undefined {
    const raw = this.config.get<string>(key);
    const trimmed = raw?.trim();
    return trimmed ? trimmed : undefined;
  }

  resolveConfig(): ObjectStoreConfig {
    const provider = this.resolveProvider();
    const bucket = this.env('ENTERPRISE_VERIFY_STORAGE_BUCKET');
    const accessKeyId = this.env('ENTERPRISE_VERIFY_STORAGE_ACCESS_KEY_ID');
    const secret = this.env('ENTERPRISE_VERIFY_STORAGE_SECRET');
    const keyPrefix = this.env('ENTERPRISE_VERIFY_STORAGE_PREFIX') || 'enterprise-verifications';

    if (provider === 'local') {
      return {
        provider,
        bucket: bucket || 'enterprise-verify-local',
        region: this.env('ENTERPRISE_VERIFY_STORAGE_REGION') || 'local',
        endpoint: this.env('ENTERPRISE_VERIFY_STORAGE_ENDPOINT'),
        keyPrefix,
        forcePathStyle: this.env('ENTERPRISE_VERIFY_STORAGE_FORCE_PATH_STYLE') === 'true',
        localRoot: this.env('ENTERPRISE_VERIFY_STORAGE_LOCAL_ROOT'),
      };
    }

    if (!bucket) {
      throw new Error(`ENTERPRISE_VERIFY_STORAGE_BUCKET is required for provider=${provider}`);
    }

    const region = this.env('ENTERPRISE_VERIFY_STORAGE_REGION');
    if (!region) {
      throw new Error(`ENTERPRISE_VERIFY_STORAGE_REGION is required for provider=${provider}`);
    }

    const hasAccessKeyId = Boolean(accessKeyId);
    const hasSecret = Boolean(secret);
    if (hasAccessKeyId !== hasSecret) {
      throw new Error(
        'ENTERPRISE_VERIFY_STORAGE_ACCESS_KEY_ID and ENTERPRISE_VERIFY_STORAGE_SECRET must be configured together',
      );
    }

    if (provider === 'aliyun_oss' && (!accessKeyId || !secret)) {
      throw new Error('aliyun_oss storage requires ENTERPRISE_VERIFY_STORAGE_ACCESS_KEY_ID/SECRET');
    }

    return {
      provider,
      bucket,
      region,
      endpoint: this.env('ENTERPRISE_VERIFY_STORAGE_ENDPOINT'),
      keyPrefix,
      credentials:
        accessKeyId && secret ? { accessKeyId, secretAccessKey: secret } : undefined,
      forcePathStyle: this.env('ENTERPRISE_VERIFY_STORAGE_FORCE_PATH_STYLE') === 'true',
      localRoot: this.env('ENTERPRISE_VERIFY_STORAGE_LOCAL_ROOT'),
    };
  }

  create(config?: ObjectStoreConfig): ObjectStoreClient {
    const resolved = config ?? this.resolveConfig();
    const cacheKey = this.cacheKey(resolved);
    const cached = this.clients.get(cacheKey);
    if (cached) return cached;

    let client: ObjectStoreClient;
    if (resolved.provider === 'aliyun_oss') client = new AliyunOssObjectStoreClient(resolved);
    else if (resolved.provider === 's3') client = new S3ObjectStoreClient(resolved);
    else client = new LocalObjectStoreClient(resolved);

    this.clients.set(cacheKey, client);
    return client;
  }

  private cacheKey(config: ObjectStoreConfig): string {
    return [
      config.provider,
      config.bucket,
      config.region,
      config.endpoint ?? '',
      config.keyPrefix ?? '',
      config.credentials?.accessKeyId ?? '',
      config.credentials?.secretAccessKey
        ? createHash('sha256').update(config.credentials.secretAccessKey).digest('hex')
        : '',
      config.forcePathStyle === undefined ? '' : String(config.forcePathStyle),
      config.localRoot ?? '',
    ].join('|');
  }

  private resolveProvider(): ObjectStoreProvider {
    const provider = this.env('ENTERPRISE_VERIFY_STORAGE_PROVIDER') || 'aliyun_oss';
    if (provider === 'aliyun_oss' || provider === 's3' || provider === 'local') {
      return provider;
    }
    throw new Error(`unsupported ENTERPRISE_VERIFY_STORAGE_PROVIDER=${provider}`);
  }
}
