import { ObjectStoreFactory } from './object-store.factory';

function build(env: Record<string, string | undefined>) {
  return new ObjectStoreFactory({
    get: jest.fn((key: string) => env[key]),
  } as any);
}

describe('ObjectStoreFactory', () => {
  it('provider=s3 allows explicit credentials for myfiles bucket', () => {
    const factory = build({
      ENTERPRISE_VERIFY_STORAGE_PROVIDER: 's3',
      ENTERPRISE_VERIFY_STORAGE_BUCKET: 'codesphere-myfiles-saas-nprod',
      ENTERPRISE_VERIFY_STORAGE_REGION: 'cn-north-1',
      ENTERPRISE_VERIFY_STORAGE_PREFIX: 'Enterprise_Certification',
      ENTERPRISE_VERIFY_STORAGE_ACCESS_KEY_ID: 'ak',
      ENTERPRISE_VERIFY_STORAGE_SECRET: 'sk',
    });

    expect(factory.resolveConfig()).toMatchObject({
      provider: 's3',
      bucket: 'codesphere-myfiles-saas-nprod',
      region: 'cn-north-1',
      keyPrefix: 'Enterprise_Certification',
      credentials: { accessKeyId: 'ak', secretAccessKey: 'sk' },
    });
  });

  it('provider=s3 allows missing credentials for IRSA/default credential chain', () => {
    const factory = build({
      ENTERPRISE_VERIFY_STORAGE_PROVIDER: 's3',
      ENTERPRISE_VERIFY_STORAGE_BUCKET: 'codesphere-myfiles-saas-nprod',
      ENTERPRISE_VERIFY_STORAGE_REGION: 'cn-north-1',
    });

    expect(factory.resolveConfig()).toMatchObject({
      provider: 's3',
      bucket: 'codesphere-myfiles-saas-nprod',
      region: 'cn-north-1',
      credentials: undefined,
    });
  });

  it('provider=aliyun_oss requires credentials and keeps internal endpoint', () => {
    const factory = build({
      ENTERPRISE_VERIFY_STORAGE_PROVIDER: 'aliyun_oss',
      ENTERPRISE_VERIFY_STORAGE_BUCKET: 'raytone-uat-sh-myfiles',
      ENTERPRISE_VERIFY_STORAGE_REGION: 'cn-shanghai',
      ENTERPRISE_VERIFY_STORAGE_ENDPOINT: 'https://oss-cn-shanghai-internal.aliyuncs.com',
      ENTERPRISE_VERIFY_STORAGE_PREFIX: 'Enterprise_Certification',
      ENTERPRISE_VERIFY_STORAGE_ACCESS_KEY_ID: 'ak',
      ENTERPRISE_VERIFY_STORAGE_SECRET: 'sk',
    });

    expect(factory.resolveConfig()).toMatchObject({
      provider: 'aliyun_oss',
      bucket: 'raytone-uat-sh-myfiles',
      region: 'cn-shanghai',
      endpoint: 'https://oss-cn-shanghai-internal.aliyuncs.com',
      keyPrefix: 'Enterprise_Certification',
      credentials: { accessKeyId: 'ak', secretAccessKey: 'sk' },
    });
  });

  it('provider=aliyun_oss fails fast when credentials are missing', () => {
    const factory = build({
      ENTERPRISE_VERIFY_STORAGE_PROVIDER: 'aliyun_oss',
      ENTERPRISE_VERIFY_STORAGE_BUCKET: 'raytone-uat-sh-myfiles',
      ENTERPRISE_VERIFY_STORAGE_REGION: 'cn-shanghai',
    });

    expect(() => factory.resolveConfig()).toThrow(
      'aliyun_oss storage requires ENTERPRISE_VERIFY_STORAGE_ACCESS_KEY_ID/SECRET',
    );
  });

  it('remote provider fails fast when bucket or region is missing', () => {
    expect(() =>
      build({
        ENTERPRISE_VERIFY_STORAGE_PROVIDER: 's3',
        ENTERPRISE_VERIFY_STORAGE_REGION: 'cn-north-1',
      }).resolveConfig(),
    ).toThrow('ENTERPRISE_VERIFY_STORAGE_BUCKET is required for provider=s3');

    expect(() =>
      build({
        ENTERPRISE_VERIFY_STORAGE_PROVIDER: 's3',
        ENTERPRISE_VERIFY_STORAGE_BUCKET: 'codesphere-myfiles-saas-nprod',
      }).resolveConfig(),
    ).toThrow('ENTERPRISE_VERIFY_STORAGE_REGION is required for provider=s3');
  });

  it('local provider remains explicit for tests and local development', () => {
    const factory = build({
      ENTERPRISE_VERIFY_STORAGE_PROVIDER: 'local',
      ENTERPRISE_VERIFY_STORAGE_LOCAL_ROOT: '/tmp/enterprise-verify',
    });

    expect(factory.resolveConfig()).toMatchObject({
      provider: 'local',
      bucket: 'enterprise-verify-local',
      region: 'local',
      localRoot: '/tmp/enterprise-verify',
    });
  });

  it('does not silently fallback to local when provider is omitted', () => {
    expect(() => build({}).resolveConfig()).toThrow(
      'ENTERPRISE_VERIFY_STORAGE_BUCKET is required for provider=aliyun_oss',
    );
  });

  it('rejects partial credential configuration', () => {
    expect(() =>
      build({
        ENTERPRISE_VERIFY_STORAGE_PROVIDER: 's3',
        ENTERPRISE_VERIFY_STORAGE_BUCKET: 'codesphere-myfiles-saas-nprod',
        ENTERPRISE_VERIFY_STORAGE_REGION: 'cn-north-1',
        ENTERPRISE_VERIFY_STORAGE_ACCESS_KEY_ID: 'ak',
      }).resolveConfig(),
    ).toThrow(
      'ENTERPRISE_VERIFY_STORAGE_ACCESS_KEY_ID and ENTERPRISE_VERIFY_STORAGE_SECRET must be configured together',
    );
  });
});
