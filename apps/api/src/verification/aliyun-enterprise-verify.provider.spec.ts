import { AliyunEnterpriseVerifyProvider } from './aliyun-enterprise-verify.provider';

const callApiMock = jest.fn();

jest.mock('@alicloud/openapi-client', () => {
  class Params {
    constructor(o: unknown) {
      Object.assign(this, o);
    }
  }
  class OpenApiRequest {
    constructor(o: unknown) {
      Object.assign(this, o);
    }
  }
  class Config {
    endpoint?: string;
    constructor(o: unknown) {
      Object.assign(this, o);
    }
  }
  class OpenApi {
    callApi = callApiMock;
  }
  return { __esModule: true, default: OpenApi, Params, OpenApiRequest, Config };
});

jest.mock('@alicloud/tea-util', () => {
  class RuntimeOptions {
    constructor(o: unknown) {
      Object.assign(this, o);
    }
  }
  return { RuntimeOptions };
});

function buildProvider(values: Record<string, string | undefined>) {
  const config = { get: jest.fn((key: string) => values[key]) };
  return new AliyunEnterpriseVerifyProvider(config as any);
}

const INPUT = {
  enterpriseName: '测试科技有限公司',
  uscc: '91110000123456789X',
  merchantBizId: 'EV1234567890abcdef',
  merchantUserId: 'EU1234567890abcdef',
};

describe('AliyunEnterpriseVerifyProvider', () => {
  afterEach(() => jest.clearAllMocks());

  it('未显式开启 mock 且缺 SceneCode：fail-closed，不调用阿里云也不假通过', async () => {
    const provider = buildProvider({
      ALIYUN_VERIFY_ACCESS_KEY_ID: 'ak',
      ALIYUN_VERIFY_ACCESS_KEY_SECRET: 'sk',
    });

    await expect(provider.verifyEnterprise(INPUT)).resolves.toMatchObject({
      outcome: 'not_configured',
      merchantBizId: INPUT.merchantBizId,
    });
    expect(callApiMock).not.toHaveBeenCalled();
  });

  it('显式 ENTERPRISE_VERIFY_MOCK=true 时才允许 mock consistent', async () => {
    const provider = buildProvider({ ENTERPRISE_VERIFY_MOCK: 'true' });

    await expect(provider.verifyEnterprise(INPUT)).resolves.toMatchObject({
      outcome: 'consistent',
      bizCode: '1',
    });
    expect(callApiMock).not.toHaveBeenCalled();
  });

  it('AK/SK + SceneCode 齐备即可按默认 EntElementVerifyV2 调真实接口', async () => {
    callApiMock.mockResolvedValue({ body: { Code: 'Success', Result: { BizCode: '1' } } });
    const provider = buildProvider({
      ALIYUN_VERIFY_ACCESS_KEY_ID: 'ak',
      ALIYUN_VERIFY_ACCESS_KEY_SECRET: 'sk',
      ALIYUN_VERIFY_ENTERPRISE_SCENE_CODE: 'enterprise_verify_user_submit',
    });

    await expect(provider.verifyEnterprise(INPUT)).resolves.toMatchObject({
      outcome: 'consistent',
      bizCode: '1',
    });

    expect(callApiMock).toHaveBeenCalledTimes(1);
    expect(callApiMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'EntElementVerifyV2',
        version: '2022-11-25',
        method: 'POST',
      }),
      expect.objectContaining({
        query: {
          SceneCode: 'enterprise_verify_user_submit',
          MerchantBizId: INPUT.merchantBizId,
          MerchantUserId: INPUT.merchantUserId,
          UserAuthorization: '1',
          InfoVerifyType: 'ENT_2META',
          EntName: INPUT.enterpriseName,
          LicenseNo: INPUT.uscc,
        },
      }),
      expect.any(Object),
    );
  });
});
