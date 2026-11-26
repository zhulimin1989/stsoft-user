import { CaptchaService } from './aliyun-captcha.service';

/**
 * CaptchaService（阿里云验证码 2.0 服务端校验）单测。
 * 通过 mock @alicloud/openapi-client 的 callApi 控制 VerifyResult，验证：
 *   - 配置齐全：VerifyResult true/false 分别返回 true/false；
 *   - 配置齐全但前端未带参数：不调用阿里云、直接 false；
 *   - 未配置（缺 AK/SK 或 SceneId）：降级直接放行返回 true，且不调用阿里云；
 *   - 校验调用异常：fail-closed 返回 false。
 */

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

/** 按 key→value 表构造 ConfigService.get 桩。 */
function buildService(values: Record<string, string | undefined>) {
  const config = { get: jest.fn((key: string) => values[key]) };
  return new CaptchaService(config as any);
}

const CONFIGURED = {
  ALIYUN_CAPTCHA_ACCESS_KEY_ID: 'ak',
  ALIYUN_CAPTCHA_ACCESS_KEY_SECRET: 'sk',
  ALIYUN_CAPTCHA_SCENE_ID: 'scene-1',
};

describe('CaptchaService.verify', () => {
  afterEach(() => jest.clearAllMocks());

  it('配置齐全且 VerifyResult=true：通过', async () => {
    callApiMock.mockResolvedValue({ body: { Result: { VerifyResult: true } } });
    const service = buildService(CONFIGURED);

    await expect(service.verify('param')).resolves.toBe(true);
    expect(callApiMock).toHaveBeenCalledTimes(1);
  });

  it('配置齐全且 VerifyResult=false：不通过', async () => {
    callApiMock.mockResolvedValue({ body: { Result: { VerifyResult: false } } });
    const service = buildService(CONFIGURED);

    await expect(service.verify('param')).resolves.toBe(false);
  });

  it('配置齐全但未带 captchaVerifyParam：直接 false，不调用阿里云', async () => {
    const service = buildService(CONFIGURED);

    await expect(service.verify(undefined)).resolves.toBe(false);
    expect(callApiMock).not.toHaveBeenCalled();
  });

  it('未配置（缺 AK/SK 或 SceneId）：降级放行返回 true，不调用阿里云', async () => {
    const service = buildService({});

    await expect(service.verify('param')).resolves.toBe(true);
    expect(callApiMock).not.toHaveBeenCalled();
  });

  it('校验调用异常：fail-closed 返回 false', async () => {
    callApiMock.mockRejectedValue(new Error('network down'));
    const service = buildService(CONFIGURED);

    await expect(service.verify('param')).resolves.toBe(false);
  });

  it('AK/SK 回退到实名核验的 ALIYUN_VERIFY_*（仅配 SceneId + VERIFY AK/SK）', async () => {
    callApiMock.mockResolvedValue({ body: { Result: { VerifyResult: true } } });
    const service = buildService({
      ALIYUN_VERIFY_ACCESS_KEY_ID: 'verify-ak',
      ALIYUN_VERIFY_ACCESS_KEY_SECRET: 'verify-sk',
      ALIYUN_CAPTCHA_SCENE_ID: 'scene-1',
    });

    await expect(service.verify('param')).resolves.toBe(true);
    expect(callApiMock).toHaveBeenCalledTimes(1);
  });

  it('有 AK/SK 但缺 SceneId：仍判未配置，降级放行（SceneId 无回退）', async () => {
    const service = buildService({
      ALIYUN_VERIFY_ACCESS_KEY_ID: 'verify-ak',
      ALIYUN_VERIFY_ACCESS_KEY_SECRET: 'verify-sk',
    });

    await expect(service.verify('param')).resolves.toBe(true);
    expect(callApiMock).not.toHaveBeenCalled();
  });

  describe('未配置时的 fail-open/closed（按环境）', () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalAppEnv = process.env.APP_ENV;
    afterEach(() => {
      process.env.NODE_ENV = originalNodeEnv;
      process.env.APP_ENV = originalAppEnv;
    });

    it('生产环境未配置且无 bypass：fail-closed 返回 false', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.APP_ENV;
      const service = buildService({});

      await expect(service.verify('param')).resolves.toBe(false);
      expect(callApiMock).not.toHaveBeenCalled();
    });

    it('生产环境未配置但显式 ALIYUN_CAPTCHA_BYPASS=true：放行返回 true', async () => {
      process.env.NODE_ENV = 'production';
      const service = buildService({ ALIYUN_CAPTCHA_BYPASS: 'true' });

      await expect(service.verify('param')).resolves.toBe(true);
      expect(callApiMock).not.toHaveBeenCalled();
    });
  });
});
